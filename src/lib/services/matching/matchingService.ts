// src/lib/services/matching/matchingService.ts
/**
 * Opportunity-to-Student Matching Service (Phase 6 - Chunk 6.1)
 *
 * Rules & Invariants:
 * 1. Hard Eligibility Gates (Non-negotiable invariants):
 *    - Opportunity Status: Strictly ACTIVE opportunities only (never quarantined/closed/expired).
 *    - Graduation Year: Enforces designated graduation cohorts; broad pools tolerate unspecified year with diagnostics.
 *    - Degree & Branch: Bidirectional degree normalization (BTech <-> B.Tech, Bachelor of Technology, Any Graduate).
 *    - Minimum CGPA: Student's confirmed CGPA must satisfy min CGPA threshold when present.
 * 2. If any hard eligibility gate fails: isEligible = false, score = 0, matchBand = 'INELIGIBLE',
 *    with explicit and transparent ineligibilityReasons[].
 * 3. Holistic Scoring (when eligible, 0-100%):
 *    - Confirmed + Project/Experience-Proven Skills Match (up to 40 pts)
 *    - Target Career Role Alignment (or Inferred Role Track) (up to 30 pts)
 *    - Academic Branch & Builder Strength Fit (up to 15 pts)
 *    - Location & Workplace Preferences Fit (up to 15 pts)
 * 4. Off-domain demotion & curation so tech students see real engineering/AI roles, not Finance/Sales noise.
 */

import {
  profileService,
  ProfileService,
  type StudentProfileEntity,
} from "../student/profileService.ts";
import {
  extendedProfileService,
  ExtendedProfileService,
  KNOWN_CANONICAL_SKILLS,
  type StudentSkillDto,
  type CareerInterestDto,
  type StudentPreferenceDto,
} from "../student/extendedProfileService.ts";
import {
  roleCatalogueService,
  RoleCatalogueService,
  normalizeTitleToRole,
  type CareerRoleEntity,
} from "../career-roles/roleCatalogueService.ts";
import {
  opportunityAiAnalyzer,
  doesStudentHaveSkill,
  type AiBagabilityAnalysis,
  type StudentProfileContext,
  type OpportunityContext,
} from "../ai/opportunityAiAnalyzer.ts";
import { inferOpportunityDomain } from "../enrichment/studentEnrichmentQuery.ts";
import { loadUnifiedStudentAiBundle } from "../ai/studentAiContextLoader.ts";
import { opportunityQueryService } from "../opportunities/opportunityQueryService.ts";
import * as fs from "node:fs";
import * as path from "node:path";

export interface EligibilityCriterionCheck {
  criterion: "Opportunity Status" | "Graduation Year" | "Degree & Branch" | "Minimum CGPA";
  requirement: string;
  studentValue: string;
  isMet: boolean;
  notes?: string;
}

export interface SkillMatchSummary {
  matchedRequiredSkills: string[];
  missingRequiredSkills: string[];
  matchedPreferredSkills: string[];
  skillsScore: number;
}

export interface OpportunityMatchResult {
  opportunityId: string;
  title: string;
  employer: string;
  location: string;
  workplaceType: string | null;
  employmentType: string | null;
  applicationUrl: string;
  deadline: string | null;
  verifiedAt: string | null;
  isEligible: boolean;
  overallScore: number;
  matchBand: "STRONG_MATCH" | "MODERATE_MATCH" | "GROWTH_MATCH" | "INELIGIBLE";
  hardEligibility: {
    isFullyEligible: boolean;
    checks: EligibilityCriterionCheck[];
    ineligibilityReasons: string[];
  };
  breakdown: {
    skillsScore: number;
    roleInterestScore: number;
    academicFitScore: number;
    preferencesScore: number;
  };
  skillAnalysis: SkillMatchSummary;
  reasons: string[];
  aiAnalysis?: AiBagabilityAnalysis;
  offDomain?: boolean;
}

export type MatchFeedbackType =
  | "RELEVANT"
  | "NOT_RELEVANT"
  | "ROLE_MISMATCH"
  | "LOCATION_MISMATCH"
  | "ALREADY_APPLIED";

export interface MatchFeedbackEntity {
  id: string;
  userId: string;
  opportunityId: string;
  feedbackType: MatchFeedbackType;
  comment?: string | null;
  createdAt: string;
}

export interface RecommendedFeedOptions {
  minScore?: number;
  workplaceType?: string;
  domain?: string;
  limit?: number;
  offset?: number;
  includeDismissed?: boolean;
  bagFilter?: "ALL" | "READY_TO_BAG" | "STRONG_CONTENDER" | "TARGET_ROLES";
}

export interface RecommendedFeedDiagnostics {
  totalEvaluated: number;
  eligibleCount: number;
  missingFields: string[];
  blockedCounts: {
    graduationYear: number;
    degree: number;
    cgpa: number;
  };
}

export interface RecommendedFeedResponse {
  total: number;
  items: OpportunityMatchResult[];
  studentTargetRoles: string[];
  targetRolesInferred?: boolean;
  diagnostics?: RecommendedFeedDiagnostics;
  summary?: {
    readyToBagCount: number;
    strongContenderCount: number;
    competitiveReachCount: number;
  };
}

interface InternalPrefetchedStudentData {
  profile?: (StudentProfileEntity & { certifications?: any[]; achievements?: any[] }) | null;
  studentSkills?: StudentSkillDto[];
  projectAndExperienceSkills?: string[];
  projects?: Array<{ title?: string; technologies?: string[]; description?: string | null }>;
  experience?: Array<{ title?: string; company?: string; technologies?: string[] }>;
  certifications?: Array<{ name?: string }>;
  achievements?: Array<{ title?: string }>;
  careerInterests?: CareerInterestDto[];
  preferences?: StudentPreferenceDto | null;
}

const ACTIVE_OPPS_SOFT_TTL_MS = 2 * 60 * 1000;
const ACTIVE_OPPS_HARD_TTL_MS = 15 * 60 * 1000;
const USER_SCORED_CACHE_TTL_MS = 10 * 60 * 1000;

const globalForMatching = globalThis as unknown as {
  __clActiveOppsCache?: { data: any[]; softExpiresAt: number; expiresAt: number } | null;
  __clActiveOppsInflight?: Promise<any[]> | null;
  __clUserScoredCache?: Map<
    string,
    {
      eligible: OpportunityMatchResult[];
      studentTargetRoles: string[];
      targetRolesInferred: boolean;
      diagnostics: RecommendedFeedDiagnostics;
      expiresAt: number;
    }
  >;
  __clUserScoredInflight?: Map<
    string,
    Promise<{
      eligible: OpportunityMatchResult[];
      studentTargetRoles: string[];
      targetRolesInferred: boolean;
      diagnostics: RecommendedFeedDiagnostics;
    }>
  >;
};

const userScoredCache =
  globalForMatching.__clUserScoredCache ??
  (globalForMatching.__clUserScoredCache = new Map());
const userScoredInflight =
  globalForMatching.__clUserScoredInflight ??
  (globalForMatching.__clUserScoredInflight = new Map());

export function invalidateRecommendedCache(userId?: string): void {
  if (userId) {
    userScoredCache.delete(userId);
    userScoredInflight.delete(userId);
  } else {
    userScoredCache.clear();
    userScoredInflight.clear();
  }
}

let matchingDbCache: { data: any; mtimeMs: number } | null = null;

function readDbStore(): any {
  try {
    const dbPath = path.resolve(process.cwd(), "src/data/db.json");
    if (fs.existsSync(dbPath)) {
      const mtimeMs = fs.statSync(dbPath).mtimeMs;
      if (matchingDbCache && matchingDbCache.mtimeMs === mtimeMs) {
        return matchingDbCache.data;
      }
      const data = JSON.parse(fs.readFileSync(dbPath, "utf-8"));
      matchingDbCache = { data, mtimeMs };
      return data;
    }
  } catch (err) {
    console.error("[matchingService] Failed reading db.json", err);
  }
  return {};
}

// Lookup map from skill id -> canonicalName using built-in canonical skills
const SKILL_NAME_BY_ID = new Map<string, string>(
  KNOWN_CANONICAL_SKILLS.map((s) => [s.id, s.canonicalName])
);

const TEXT_EXTRACTION_SKILLS = [
  "TypeScript",
  "JavaScript",
  "Python",
  "Java",
  "C++",
  "Go",
  "Rust",
  "React",
  "Next.js",
  "Vue.js",
  "Angular",
  "Node.js",
  "Express.js",
  "FastAPI",
  "Django",
  "Spring Boot",
  "Tailwind CSS",
  "HTML",
  "CSS",
  "GraphQL",
  "REST APIs",
  "PostgreSQL",
  "MySQL",
  "MongoDB",
  "Redis",
  "SQL",
  "Docker",
  "Kubernetes",
  "AWS",
  "GCP",
  "Azure",
  "Git",
  "PyTorch",
  "TensorFlow",
  "Scikit-learn",
  "Machine Learning",
  "Deep Learning",
  "LangChain",
  "LLM",
  "Data Structures",
];

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizeDegreeStr(raw: string): string {
  return raw.toLowerCase().replace(/\./g, "").replace(/[,()]/g, " ").replace(/\s+/g, " ").trim();
}

const TECH_BACHELORS_PATTERNS = [
  /\bb\s*tech\b/,
  /\bbachelor of technology\b/,
  /\bb\s*e\b/,
  /\bbachelor of engineering\b/,
  /\bb\s*sc\b.*\b(cs|computer|it|information|data|math|software)\b/,
  /\bbs\b.*\b(cs|computer|it|information|data|software)\b/,
  /\bbachelor of science\b.*\b(cs|computer|it|information|data|software)\b/,
  /\bbca\b/,
  /\bbachelor of computer applications?\b/,
  /\bmca\b/,
  /\bm\s*tech\b/,
  /\bmaster of technology\b/,
  /\bdual degree\b/,
];

const MASTER_PATTERNS = [
  /\bm\s*tech\b/,
  /\bmaster of technology\b/,
  /\bm\s*e\b/,
  /\bmaster of engineering\b/,
  /\bm\s*sc\b/,
  /\bmaster of science\b/,
  /\bmca\b/,
  /\bmaster of computer applications?\b/,
  /\bms\b/,
  /\bpostgraduate\b/,
  /\bmaster\b/,
];

function doesStudentDegreeMatch(studentDegreeRaw: string, allowedDegrees: string[]): boolean {
  if (allowedDegrees.length === 0) return true;

  const normalizedAllowed = allowedDegrees.map(normalizeDegreeStr);
  if (
    normalizedAllowed.some((d) =>
      ["all", "any", "any graduate", "any degree", "graduate", "open to all"].includes(d)
    )
  ) {
    return true;
  }

  const normStudent = normalizeDegreeStr(studentDegreeRaw);
  // Missing degree does not hard-reject; flagged in diagnostics instead
  if (!normStudent) return true;

  const studentIsTechBachelors = TECH_BACHELORS_PATTERNS.some((re) => re.test(normStudent));
  const studentIsMasters = MASTER_PATTERNS.some((re) => re.test(normStudent));
  const studentIsAnyBachelors =
    studentIsTechBachelors || /\bbachelor|\bb\s*a\b|\bb\s*com\b|\bb\s*des\b|\bb\s*sc\b|\bbbs\b|\bundergraduate\b/.test(normStudent);

  return normalizedAllowed.some((reqDeg) => {
    if (!reqDeg) return false;
    if (normStudent.includes(reqDeg) || reqDeg.includes(normStudent)) {
      return true;
    }

    // Engineering & CS Bachelor requirements ("B.Tech", "B.E.", "BS in CS")
    if (
      /\bb\s*tech\b|\bbachelor of technology\b/.test(reqDeg) &&
      (/\bb\s*tech\b|\bbachelor of technology\b|\bb\s*e\b|\bbachelor of engineering\b|\bm\s*tech\b|\bbca\b|\bmca\b/.test(
        normStudent
      ) ||
        studentIsTechBachelors)
    ) {
      return true;
    }

    if (
      /\bb\s*e\b|\bbachelor of engineering\b/.test(reqDeg) &&
      (/\bb\s*e\b|\bbachelor of engineering\b|\bb\s*tech\b|\bbachelor of technology\b/.test(normStudent) ||
        studentIsTechBachelors)
    ) {
      return true;
    }

    if (
      /\bbca\b/.test(reqDeg) &&
      (/\bbca\b|\bbachelor of computer\b|\bb\s*tech\b|\bmca\b/.test(normStudent) || studentIsTechBachelors)
    ) {
      return true;
    }

    if (/\bb\s*sc\b|\bbs\b|\bbachelor of science\b/.test(reqDeg)) {
      if (/\bb\s*sc\b|\bbs\b|\bbachelor of science\b|\bb\s*tech\b|\bbca\b/.test(normStudent)) {
        return true;
      }
      if (/computer/.test(reqDeg) && studentIsTechBachelors) return true;
    }

    if (
      /\bm\s*tech\b|\bmaster of technology\b|\bmca\b|\bm\s*sc\b|\bms\b|\bmasters?\b|\bpostgraduate\b/.test(
        reqDeg
      ) &&
      studentIsMasters
    ) {
      return true;
    }

    if (
      /\bbachelors?\b|\bundergraduate\b/.test(reqDeg) &&
      studentIsAnyBachelors
    ) {
      return true;
    }

    if (/\bphd\b|\bdoctorate\b|\bdoctoral\b/.test(reqDeg) && /\bphd\b|\bdoctor/.test(normStudent)) {
      return true;
    }

    return false;
  });
}

function inferOpportunityRequiredSkills(
  opportunity: any,
  oppRole: any
): { required: string[]; preferred: string[]; inferredFromContext: boolean } {
  const explicitReq: string[] = Array.isArray(opportunity.requiredSkills)
    ? opportunity.requiredSkills.filter(Boolean)
    : Array.isArray(opportunity.skills)
    ? opportunity.skills.filter(Boolean)
    : Array.isArray(opportunity.enrichment?.requiredSkills)
    ? opportunity.enrichment.requiredSkills.filter(Boolean)
    : [];
  const explicitPref: string[] = Array.isArray(opportunity.preferredSkills)
    ? opportunity.preferredSkills.filter(Boolean)
    : Array.isArray(opportunity.enrichment?.preferredSkills)
    ? opportunity.enrichment.preferredSkills.filter(Boolean)
    : [];

  if (explicitReq.length > 0) {
    return { required: explicitReq, preferred: explicitPref, inferredFromContext: false };
  }

  const text = `${opportunity.title || ""} ${opportunity.description || ""}`.toLowerCase();
  const extracted: string[] = [];
  for (const sk of TEXT_EXTRACTION_SKILLS) {
    const low = sk.toLowerCase();
    const re =
      low === "c++"
        ? /(?:^|[\s,(/])c\+\+(?:$|[\s,),./])/i
        : new RegExp(`\\b${escapeRegex(low)}\\b`, "i");
    if (re.test(text)) {
      extracted.push(sk);
    }
  }

  if (extracted.length > 0) {
    return {
      required: extracted.slice(0, 6),
      preferred: explicitPref,
      inferredFromContext: true,
    };
  }

  // Fallback to canonical role skill requirements when posting is in a technical engineering role
  const roleReqIds: string[] =
    oppRole && Array.isArray(oppRole.requiredSkillIds) ? oppRole.requiredSkillIds : [];
  const roleSkills = roleReqIds
    .map((id) => SKILL_NAME_BY_ID.get(id))
    .filter((n): n is string => Boolean(n));

  if (roleSkills.length > 0) {
    return {
      required: roleSkills.slice(0, 5),
      preferred: explicitPref,
      inferredFromContext: true,
    };
  }

  return { required: [], preferred: explicitPref, inferredFromContext: false };
}

function inferTargetRolesFromStudentContext(
  allSkillNames: Set<string>,
  branch?: string | null
): string[] {
  const hasFrontend =
    doesStudentHaveSkill(allSkillNames, "React") ||
    doesStudentHaveSkill(allSkillNames, "Next.js") ||
    doesStudentHaveSkill(allSkillNames, "HTML") ||
    doesStudentHaveSkill(allSkillNames, "CSS");
  const hasBackend =
    doesStudentHaveSkill(allSkillNames, "Node.js") ||
    doesStudentHaveSkill(allSkillNames, "FastAPI") ||
    doesStudentHaveSkill(allSkillNames, "Django") ||
    doesStudentHaveSkill(allSkillNames, "Spring Boot") ||
    doesStudentHaveSkill(allSkillNames, "PostgreSQL") ||
    doesStudentHaveSkill(allSkillNames, "MongoDB") ||
    doesStudentHaveSkill(allSkillNames, "Java") ||
    doesStudentHaveSkill(allSkillNames, "Python");
  const hasAiMl =
    doesStudentHaveSkill(allSkillNames, "LangChain") ||
    doesStudentHaveSkill(allSkillNames, "PyTorch") ||
    doesStudentHaveSkill(allSkillNames, "TensorFlow") ||
    doesStudentHaveSkill(allSkillNames, "Scikit-learn") ||
    doesStudentHaveSkill(allSkillNames, "Machine Learning") ||
    doesStudentHaveSkill(allSkillNames, "LLM");
  const hasDevOps =
    doesStudentHaveSkill(allSkillNames, "Docker") &&
    (doesStudentHaveSkill(allSkillNames, "Kubernetes") || doesStudentHaveSkill(allSkillNames, "AWS"));
  const hasTechCore =
    hasFrontend ||
    hasBackend ||
    hasAiMl ||
    doesStudentHaveSkill(allSkillNames, "C++") ||
    doesStudentHaveSkill(allSkillNames, "JavaScript") ||
    doesStudentHaveSkill(allSkillNames, "TypeScript") ||
    Boolean(branch && /\b(computer|software|information|it|cs|ai|data|electronics)\b/i.test(branch));

  const roles: string[] = [];
  if (hasFrontend && hasBackend) roles.push("Fullstack Engineer");
  else if (hasFrontend) roles.push("Frontend Engineer");

  if (hasAiMl) roles.push("Machine Learning & AI Engineer");
  if (hasBackend) roles.push("Backend Engineer");
  if (hasDevOps) roles.push("Cloud & Platform / DevOps Engineer");
  if (hasTechCore && !roles.includes("Software Engineer")) {
    roles.push("Software Engineer");
  }

  return Array.from(new Set(roles)).slice(0, 3);
}

export class MatchingService {
  private prisma: any;
  private profService: ProfileService;
  private extProfService: ExtendedProfileService;
  private catalogueSvc: RoleCatalogueService;
  private customStore?: any;

  constructor(
    prismaClient?: any,
    profileServiceInstance?: ProfileService,
    extProfileServiceInstance?: ExtendedProfileService,
    catalogueServiceInstance?: RoleCatalogueService,
    customStore?: any
  ) {
    this.prisma = prismaClient;
    this.profService = profileServiceInstance || profileService;
    this.extProfService = extProfileServiceInstance || extendedProfileService;
    this.catalogueSvc = catalogueServiceInstance || roleCatalogueService;
    this.customStore = customStore;
  }

  private getStore(): any {
    if (this.customStore) return this.customStore;
    return readDbStore();
  }

  private saveStore(db: any): void {
    if (this.customStore) {
      return;
    }
    try {
      const dbPath = path.resolve(process.cwd(), "src/data/db.json");
      fs.writeFileSync(dbPath, JSON.stringify(db, null, 2), "utf-8");
    } catch (err) {
      console.error("[matchingService] Failed writing feedback to db.json", err);
    }
  }

  private async getPrisma(): Promise<any> {
    if (this.prisma) return this.prisma;
    if (process.env.DATABASE_URL) {
      try {
        const { prisma } = await import("@/lib/prisma");
        return prisma;
      } catch {
        return null;
      }
    }
    return null;
  }

  /**
   * Evaluates hard eligibility and holistic matching for a student against a single opportunity.
   */
  async matchOpportunity(
    userId: string,
    opportunity: any,
    catalogue?: CareerRoleEntity[],
    prefetchedData?: InternalPrefetchedStudentData
  ): Promise<OpportunityMatchResult> {
    if (!opportunity) {
      throw new Error("Opportunity payload is required for matching.");
    }

    const activeCatalogue = catalogue || (await this.catalogueSvc.getCatalogue());

    // 1. Retrieve student profile dimensions
    let profile = prefetchedData?.profile ?? null;
    let studentSkills: StudentSkillDto[] = prefetchedData?.studentSkills ?? [];
    let careerInterests: CareerInterestDto[] = prefetchedData?.careerInterests ?? [];
    let preferences: StudentPreferenceDto | null = prefetchedData?.preferences ?? null;

    if (!prefetchedData) {
      try {
        profile = await this.profService.getProfile(userId);
      } catch {
        profile = null;
      }
      try {
        studentSkills = await this.extProfService.getStudentSkills(userId);
      } catch {
        studentSkills = [];
      }
      try {
        careerInterests = await this.extProfService.getCareerInterests(userId);
      } catch {
        careerInterests = [];
      }
      try {
        preferences = await this.extProfService.getPreferences(userId);
      } catch {
        preferences = null;
      }
    }

    const confirmedSkills = studentSkills.filter(
      (s) =>
        s.confirmed === true ||
        s.reviewStatus === "CONFIRMED" ||
        (s.confirmed === undefined && !s.reviewStatus)
    );
    const projectSkills = prefetchedData?.projectAndExperienceSkills || [];
    const studentProjects = prefetchedData?.projects || [];
    const studentExperience = prefetchedData?.experience || [];
    const studentCerts = prefetchedData?.certifications || [];
    const studentAwards = prefetchedData?.achievements || [];

    const combinedStudentSkillSet = new Set<string>([
      ...confirmedSkills.map((s) => s.name.toLowerCase().trim()).filter(Boolean),
      ...projectSkills.map((s) => s.toLowerCase().trim()).filter(Boolean),
    ]);

    // -------------------------------------------------------------
    // HARD ELIGIBILITY GATES
    // -------------------------------------------------------------
    const checks: EligibilityCriterionCheck[] = [];
    const ineligibilityReasons: string[] = [];

    // Gate 1: Status & Freshness Invariant
    const oppStatus = (opportunity.status || opportunity.lifecycleStatus || "ACTIVE").toUpperCase();
    const rawDeadline = opportunity.deadline || opportunity.applicationDeadline;
    const isDeadlinePassed = Boolean(rawDeadline && new Date(rawDeadline).getTime() < Date.now());
    const isQuarantined = Boolean(opportunity.isQuarantined);

    const isStatusEligible = oppStatus === "ACTIVE" && !isDeadlinePassed && !isQuarantined;
    checks.push({
      criterion: "Opportunity Status",
      requirement: "Verified ACTIVE and not expired",
      studentValue: `Opportunity is ${oppStatus}${isDeadlinePassed ? " (Expired)" : ""}`,
      isMet: isStatusEligible,
      notes: isStatusEligible
        ? "Active verified listing"
        : `Opportunity is ${oppStatus.toLowerCase()}${isDeadlinePassed ? " and past deadline" : ""}`,
    });
    if (!isStatusEligible) {
      ineligibilityReasons.push(
        `Opportunity is ${oppStatus.toLowerCase()}${isDeadlinePassed ? " (deadline passed)" : ""}`
      );
    }

    // Gate 2: Graduation Year Gate
    const allowedYears: number[] = [];
    if (Array.isArray(opportunity.eligibility?.graduationYears)) {
      for (const y of opportunity.eligibility.graduationYears) {
        const parsed = parseInt(String(y), 10);
        if (!isNaN(parsed)) allowedYears.push(parsed);
      }
    }
    const titleYearMatch = (opportunity.title || "").match(/\b(202[4-9])\b/);
    if (titleYearMatch && allowedYears.length === 0) {
      allowedYears.push(parseInt(titleYearMatch[1], 10));
    }

    let isGradYearMet = true;
    if (allowedYears.length > 0) {
      const studentGradYear = profile?.graduationYear;
      if (studentGradYear) {
        if (allowedYears.includes(studentGradYear)) {
          isGradYearMet = true;
        } else {
          const maxAllowed = Math.max(...allowedYears);
          const minAllowed = Math.min(...allowedYears);
          const isCategoryInternOrEarly =
            (opportunity.category || "").toLowerCase().includes("intern") ||
            (opportunity.title || "").toLowerCase().includes("intern") ||
            allowedYears.length >= 3;

          if (isCategoryInternOrEarly && studentGradYear >= minAllowed && studentGradYear <= maxAllowed + 2) {
            isGradYearMet = true;
          } else {
            isGradYearMet = false;
          }
        }
      } else {
        // Broad multi-year listings (>= 3 batches) stay open when user hasn't added graduation year yet
        isGradYearMet = allowedYears.length >= 3;
      }

      checks.push({
        criterion: "Graduation Year",
        requirement: `Designated for class of ${allowedYears.join(", ")}`,
        studentValue: profile?.graduationYear ? String(profile.graduationYear) : "Not recorded",
        isMet: isGradYearMet,
        notes: isGradYearMet
          ? profile?.graduationYear
            ? `Matches target batch (${profile.graduationYear})`
            : "Broad graduation pool (add graduation year in Profile to verify exact batch)"
          : profile?.graduationYear
          ? `Profile indicates ${profile.graduationYear}, which does not match ${allowedYears.join(", ")}`
          : "Graduation year missing from student profile",
      });

      if (!isGradYearMet) {
        ineligibilityReasons.push(
          profile?.graduationYear
            ? `Designated for ${allowedYears.join(", ")} graduates (your profile indicates ${profile.graduationYear})`
            : `Designated for ${allowedYears.join(", ")} graduates (graduation year missing in your profile)`
        );
      }
    }

    // Gate 3: Degree & Branch Gate (Bidirectional normalized alias matching)
    const allowedDegrees: string[] = Array.isArray(opportunity.eligibility?.degrees)
      ? opportunity.eligibility.degrees
      : [];
    let isDegreeMet = true;
    const isGenericOpenDegree =
      allowedDegrees.length === 0 ||
      allowedDegrees.some((d) =>
        ["all", "any", "any graduate", "any degree", "graduate", "open to all"].includes(
          normalizeDegreeStr(d)
        )
      );

    if (!isGenericOpenDegree) {
      const studentDegree = profile?.degree || "";
      isDegreeMet = doesStudentDegreeMatch(studentDegree, allowedDegrees);

      checks.push({
        criterion: "Degree & Branch",
        requirement: allowedDegrees.join(", "),
        studentValue: profile?.degree || "Not recorded",
        isMet: isDegreeMet,
        notes: isDegreeMet ? "Degree requirement satisfied" : "Student degree does not match listed requirements",
      });

      if (!isDegreeMet) {
        ineligibilityReasons.push(
          `Requires ${allowedDegrees.join(", ")} degree (your profile indicates ${profile?.degree || "unspecified"})`
        );
      }
    }

    // Gate 4: Minimum CGPA Gate
    const minCgpa = opportunity.eligibility?.minCgpa;
    let isCgpaMet = true;
    if (minCgpa !== undefined && minCgpa !== null) {
      const studentCgpa = profile?.cgpa;
      if (studentCgpa !== undefined && studentCgpa !== null) {
        isCgpaMet = studentCgpa >= minCgpa;
      } else {
        isCgpaMet = false;
      }

      checks.push({
        criterion: "Minimum CGPA",
        requirement: `Minimum ${minCgpa.toFixed(2)} CGPA`,
        studentValue: studentCgpa !== undefined && studentCgpa !== null ? studentCgpa.toFixed(2) : "Not recorded",
        isMet: isCgpaMet,
        notes: isCgpaMet
          ? `CGPA cutoff satisfied (${studentCgpa?.toFixed(2)} >= ${minCgpa.toFixed(2)})`
          : studentCgpa !== undefined && studentCgpa !== null
          ? `CGPA (${studentCgpa.toFixed(2)}) is below the minimum ${minCgpa.toFixed(2)} threshold`
          : "CGPA missing from student profile",
      });

      if (!isCgpaMet) {
        ineligibilityReasons.push(
          studentCgpa !== undefined && studentCgpa !== null
            ? `Requires minimum ${minCgpa.toFixed(2)} CGPA (your CGPA is ${studentCgpa.toFixed(2)})`
            : `Requires minimum ${minCgpa.toFixed(2)} CGPA (not recorded in profile)`
        );
      }
    }

    const isFullyEligible =
      isStatusEligible && isGradYearMet && isDegreeMet && isCgpaMet;

    // -------------------------------------------------------------
    // HOLISTIC SCORING & DOMAIN ALIGNMENT
    // -------------------------------------------------------------
    const reasons: string[] = [];

    const oppRole =
      activeCatalogue.find(
        (r) =>
          r.id === opportunity.careerRoleId ||
          r.canonicalName.toLowerCase() === (opportunity.title || "").toLowerCase()
      ) || (opportunity.title ? normalizeTitleToRole(opportunity.title, activeCatalogue) : null);

    const oppDomain = inferOpportunityDomain(opportunity, opportunity.enrichment);
    const {
      required: oppRequiredSkills,
      preferred: oppPreferredSkills,
    } = inferOpportunityRequiredSkills(opportunity, oppRole);

    const matchedRequired: string[] = [];
    const missingRequired: string[] = [];
    for (const reqSkill of oppRequiredSkills) {
      if (doesStudentHaveSkill(combinedStudentSkillSet, reqSkill)) {
        matchedRequired.push(reqSkill);
      } else {
        missingRequired.push(reqSkill);
      }
    }

    const matchedPreferred: string[] = [];
    for (const prefSkill of oppPreferredSkills) {
      if (doesStudentHaveSkill(combinedStudentSkillSet, prefSkill)) {
        matchedPreferred.push(prefSkill);
      }
    }

    // Determine effective target roles (explicit OR inferred from skills/projects/branch)
    const explicitTargetRoles = careerInterests.map((ci) => ci.targetRole).filter(Boolean);
    const inferredTargetRoles =
      explicitTargetRoles.length === 0
        ? inferTargetRolesFromStudentContext(combinedStudentSkillSet, profile?.branch)
        : [];
    const effectiveTargetRoles =
      explicitTargetRoles.length > 0 ? explicitTargetRoles : inferredTargetRoles;

    const studentHasTechSignal =
      inferredTargetRoles.length > 0 ||
      explicitTargetRoles.some(
        (r) => !/\b(sales|marketing|account|finance|payroll|hr|recruiter|operations)\b/i.test(r)
      ) ||
      combinedStudentSkillSet.size >= 3;
    const studentTargetsBusiness = careerInterests.some(
      (ci) =>
        ci.domain?.toLowerCase() === "business" ||
        /\b(account|sales|finance|payroll|operations|business|marketing|consulting)\b/i.test(
          ci.targetRole
        )
    );
    const offDomain =
      oppDomain === "business" &&
      studentHasTechSignal &&
      !studentTargetsBusiness &&
      matchedRequired.length === 0;

    // A. Skills Match (up to 40 pts)
    const totalRequiredCount = Math.max(1, oppRequiredSkills.length);
    const totalPreferredCount = Math.max(1, oppPreferredSkills.length);

    let skillsScore = 0;
    if (oppRequiredSkills.length > 0) {
      skillsScore = Math.round(
        (matchedRequired.length / totalRequiredCount) * 30 +
          (oppPreferredSkills.length > 0
            ? (matchedPreferred.length / totalPreferredCount) * 10
            : matchedRequired.length > 0
            ? 8
            : 0)
      );
      if (studentProjects.length > 0 && matchedRequired.length > 0) {
        skillsScore = Math.min(40, skillsScore + 3);
      }
    } else {
      skillsScore = offDomain ? 8 : 24;
    }

    if (matchedRequired.length > 0) {
      reasons.push(
        `Matches ${matchedRequired.length} required skill${
          matchedRequired.length === 1 ? "" : "s"
        }: ${matchedRequired.slice(0, 3).join(", ")}`
      );
    }

    // B. Target Career Role Alignment (up to 30 pts)
    let roleInterestScore = 0;
    let matchedTargetRole: string | null = null;

    const oppCanonical = oppRole && "canonicalName" in oppRole ? oppRole.canonicalName : null;
    const oppRoleId =
      oppRole && "id" in oppRole
        ? oppRole.id
        : oppRole && "roleId" in oppRole
        ? oppRole.roleId
        : null;

    for (const ci of careerInterests) {
      const normInterest = normalizeTitleToRole(ci.targetRole, activeCatalogue);
      if (
        (oppRoleId && normInterest.roleId === oppRoleId) ||
        (oppCanonical && ci.targetRole.toLowerCase() === oppCanonical.toLowerCase())
      ) {
        roleInterestScore = 30;
        matchedTargetRole = ci.targetRole;
        break;
      }
      if (
        ci.domain &&
        oppRole &&
        "domain" in oppRole &&
        oppRole.domain &&
        ci.domain.toLowerCase() === oppRole.domain.toLowerCase()
      ) {
        roleInterestScore = Math.max(roleInterestScore, 20);
        matchedTargetRole = ci.domain;
      }
    }

    // Inferred role scoring when explicit targetRoles is empty
    if (careerInterests.length === 0 && !offDomain && inferredTargetRoles.length > 0) {
      for (const infRole of inferredTargetRoles) {
        const normInf = normalizeTitleToRole(infRole, activeCatalogue);
        if (
          (oppRoleId && normInf.roleId === oppRoleId) ||
          (oppCanonical && infRole.toLowerCase() === oppCanonical.toLowerCase())
        ) {
          roleInterestScore = 24;
          matchedTargetRole = infRole;
          break;
        }
        if (oppDomain !== "business") {
          roleInterestScore = Math.max(roleInterestScore, 14);
        }
      }
    }

    if (matchedTargetRole) {
      reasons.push(
        careerInterests.length > 0
          ? `Directly aligns with your target career interest: "${matchedTargetRole}"`
          : `Fits your profile track: "${matchedTargetRole}"`
      );
    }

    // C. Academic & Builder Fit (up to 15 pts)
    let academicFitScore = 0;
    if (profile?.branch && !offDomain) {
      const branchLower = profile.branch.toLowerCase();
      const techBranches = ["computer", "software", "information", "data", "ai", "electrical", "electronics"];
      if (techBranches.some((tb) => branchLower.includes(tb))) {
        academicFitScore = 15;
        reasons.push(`Complements your academic background in ${profile.branch}`);
      } else {
        academicFitScore = 8;
      }
    } else if (!offDomain && (studentProjects.length >= 2 || studentCerts.length >= 1)) {
      academicFitScore = 10;
      if (studentProjects[0]?.title) {
        reasons.push(`Supported by hands-on project "${studentProjects[0].title}"`);
      }
    }

    // D. Location & Workplace Preferences Fit (up to 15 pts)
    let preferencesScore = 0;
    if (preferences) {
      const oppLocation = (opportunity.location || "").toLowerCase();
      const oppWorkMode = (opportunity.workplaceType || "").toLowerCase();

      const workModeMatched = (preferences.preferredWorkModes || []).some(
        (wm) =>
          oppWorkMode &&
          (oppWorkMode.includes(wm.toLowerCase()) || wm.toLowerCase().includes(oppWorkMode))
      );

      const locationMatched = (preferences.preferredLocations || []).some(
        (loc) =>
          oppLocation &&
          (oppLocation.includes(loc.toLowerCase()) || loc.toLowerCase().includes(oppLocation))
      );

      if (workModeMatched) preferencesScore += 8;
      if (locationMatched || preferences.openToRelocation) preferencesScore += 7;

      if (workModeMatched || locationMatched) {
        reasons.push(
          `Matches your preferences (${opportunity.workplaceType || "workplace mode"}${
            locationMatched ? ` in ${opportunity.location}` : ""
          })`
        );
      }
    } else if (!offDomain) {
      preferencesScore = 10;
    }

    // Overall Score Calculation
    let overallScore = 0;
    let matchBand: OpportunityMatchResult["matchBand"] = "INELIGIBLE";

    if (isFullyEligible) {
      let computed = Math.round(skillsScore + roleInterestScore + academicFitScore + preferencesScore);
      if (offDomain) {
        computed = Math.min(35, computed);
      }
      overallScore = Math.min(100, Math.max(10, computed));

      if (overallScore >= 75) {
        matchBand = "STRONG_MATCH";
      } else if (overallScore >= 50) {
        matchBand = "MODERATE_MATCH";
      } else {
        matchBand = "GROWTH_MATCH";
      }
    } else {
      overallScore = 0;
      matchBand = "INELIGIBLE";
      reasons.length = 0;
    }

    let aiAnalysis: AiBagabilityAnalysis | undefined;
    if (isFullyEligible) {
      const studentContext: StudentProfileContext = {
        userId,
        college: profile?.college,
        degree: profile?.degree,
        branch: profile?.branch,
        graduationYear: profile?.graduationYear,
        cgpa: profile?.cgpa,
        verifiedSkills: confirmedSkills.map((s) => s.name),
        projectSkills,
        projectTitles: studentProjects.map((p) => String(p.title || "")).filter(Boolean),
        experienceCount: studentExperience.length,
        certificationsCount: studentCerts.length,
        achievementsCount: studentAwards.length,
        targetRoles: effectiveTargetRoles,
      };

      const oppContext: OpportunityContext = {
        id: opportunity.id,
        title: opportunity.title,
        employer:
          opportunity.employer ||
          opportunity.org ||
          opportunity.company ||
          opportunity.organizationName ||
          "Employer",
        description: opportunity.description,
        location: opportunity.location,
        workplaceType: opportunity.workplaceType || opportunity.workMode,
        requiredSkills: oppRequiredSkills,
        preferredSkills: oppPreferredSkills,
        category: opportunity.category,
        offDomain,
      };

      aiAnalysis = opportunityAiAnalyzer.analyzeBagability(studentContext, oppContext);
    }

    return {
      opportunityId: opportunity.id,
      title: opportunity.title,
      employer:
        opportunity.employer ||
        opportunity.org ||
        opportunity.company ||
        opportunity.organizationName ||
        "Employer",
      location:
        opportunity.location ||
        (opportunity.locationCity
          ? `${opportunity.locationCity}${opportunity.locationState ? `, ${opportunity.locationState}` : ""}`
          : "India"),
      workplaceType: opportunity.workplaceType || opportunity.workMode || null,
      employmentType: opportunity.employmentType || null,
      applicationUrl: opportunity.applicationUrl || opportunity.sourceUrl,
      deadline:
        opportunity.deadline ||
        (opportunity.applicationDeadline ? new Date(opportunity.applicationDeadline).toISOString() : null),
      verifiedAt: opportunity.lastVerifiedAt || opportunity.verifiedAt || null,
      isEligible: isFullyEligible,
      overallScore,
      matchBand,
      hardEligibility: {
        isFullyEligible,
        checks,
        ineligibilityReasons,
      },
      breakdown: {
        skillsScore,
        roleInterestScore,
        academicFitScore,
        preferencesScore,
      },
      skillAnalysis: {
        matchedRequiredSkills: matchedRequired,
        missingRequiredSkills: missingRequired,
        matchedPreferredSkills: matchedPreferred,
        skillsScore,
      },
      reasons,
      aiAnalysis,
      offDomain,
    };
  }

  /**
   * Loads active verified opportunities from opportunityQueryService (sharing description, enrichment,
   * and connector opportunities) or directly from injected mock Prisma in tests.
   */
  private async loadActiveOpportunities(): Promise<any[]> {
    // When unit/isolation tests inject a custom Prisma mock, query it directly
    if (this.prisma?.opportunity) {
      try {
        const rawOpps = await this.prisma.opportunity.findMany({
          where: { lifecycleStatus: "active" },
        });
        if (Array.isArray(rawOpps) && rawOpps.length > 0) {
          return rawOpps.map((o: any) => ({
            ...o,
            company: o.organizationName || o.company,
            employer: o.organizationName || o.employer || o.org,
            org: o.organizationName || o.org,
            deadline:
              o.deadline ||
              (o.applicationDeadline ? new Date(o.applicationDeadline).toISOString() : null),
            workplaceType: o.workplaceType || o.workMode,
            location:
              o.location ||
              (o.locationCity
                ? `${o.locationCity}${o.locationState ? `, ${o.locationState}` : ""}`
                : o.locationCountry || "India"),
            status: o.status || o.lifecycleStatus || "active",
            skills: o.requiredSkills || o.skills || [],
            eligibility: typeof o.eligibility === "string" ? JSON.parse(o.eligibility) : o.eligibility,
          }));
        }
      } catch (err) {
        console.warn("[matchingService] Injected Prisma query error:", err);
      }
      return [];
    }

    const now = Date.now();
    const cached = globalForMatching.__clActiveOppsCache;

    const refresh = async (): Promise<any[]> => {
      if (globalForMatching.__clActiveOppsInflight) {
        return globalForMatching.__clActiveOppsInflight;
      }

      const promise = (async () => {
        const allRaw = await opportunityQueryService.loadAllRawOpportunities().catch(() => []);
        const filtered = (allRaw || [])
          .filter((o: any) => {
            if (!o) return false;
            if (o.isQuarantined) return false;
            const status = String(o.status || o.lifecycleStatus || "active").toLowerCase();
            return status === "active";
          })
          .map((o: any) => ({
            ...o,
            company: o.organizationName || o.company || o.org,
            employer: o.employer || o.organizationName || o.org || o.company || "Employer",
            org: o.org || o.organizationName || o.company || "Employer",
            deadline:
              o.deadline ||
              (o.applicationDeadline ? new Date(o.applicationDeadline).toISOString() : null),
            workplaceType: o.workplaceType || o.workMode,
            location:
              o.location ||
              (o.locationCity
                ? `${o.locationCity}${o.locationState ? `, ${o.locationState}` : ""}`
                : o.locationCountry || "India"),
            status: "active",
            skills: o.requiredSkills || o.skills || [],
            eligibility: typeof o.eligibility === "string" ? JSON.parse(o.eligibility) : o.eligibility,
          }));

        if (filtered.length > 0) {
          const doneNow = Date.now();
          globalForMatching.__clActiveOppsCache = {
            data: filtered,
            softExpiresAt: doneNow + ACTIVE_OPPS_SOFT_TTL_MS,
            expiresAt: doneNow + ACTIVE_OPPS_HARD_TTL_MS,
          };
        }
        return filtered;
      })().finally(() => {
        if (globalForMatching.__clActiveOppsInflight === promise) {
          globalForMatching.__clActiveOppsInflight = null;
        }
      });

      globalForMatching.__clActiveOppsInflight = promise;
      return promise;
    };

    if (cached && cached.expiresAt > now) {
      if (cached.softExpiresAt <= now) {
        refresh().catch(() => {});
      }
      return cached.data;
    }

    return refresh();
  }

  async getRecommendedFeed(
    userId: string,
    options?: RecommendedFeedOptions
  ): Promise<RecommendedFeedResponse> {
    const canUseUserCache = !this.prisma && !options?.includeDismissed;
    const cachedUserEntry = canUseUserCache ? userScoredCache.get(userId) : undefined;

    let eligible: OpportunityMatchResult[];
    let studentTargetRoles: string[];
    let targetRolesInferred = false;
    let diagnostics: RecommendedFeedDiagnostics;

    if (cachedUserEntry && cachedUserEntry.expiresAt > Date.now()) {
      eligible = [...cachedUserEntry.eligible];
      studentTargetRoles = cachedUserEntry.studentTargetRoles;
      targetRolesInferred = cachedUserEntry.targetRolesInferred;
      diagnostics = cachedUserEntry.diagnostics;
    } else {
      const computeUserMatches = async (): Promise<{
        eligible: OpportunityMatchResult[];
        studentTargetRoles: string[];
        targetRolesInferred: boolean;
        diagnostics: RecommendedFeedDiagnostics;
      }> => {
        const useUnifiedBundle =
          !this.prisma &&
          !this.customStore &&
          this.profService === profileService &&
          this.extProfService === extendedProfileService;

        let catalogue: CareerRoleEntity[];
        let opportunities: any[];
        let dismissedIds: Set<string>;
        let prefetched: InternalPrefetchedStudentData;
        let explicitRoles: string[] = [];

        if (useUnifiedBundle) {
          const [cat, oppList, bundle, dismissed] = await Promise.all([
            this.catalogueSvc.getCatalogue(),
            this.loadActiveOpportunities(),
            loadUnifiedStudentAiBundle(userId, { includeResume: false }),
            options?.includeDismissed
              ? Promise.resolve(new Set<string>())
              : this.getUserDismissedOpportunityIds(userId).catch(() => new Set<string>()),
          ]);
          catalogue = cat;
          opportunities = oppList;
          dismissedIds = dismissed;
          explicitRoles = bundle.careerInterests.map((ci) => ci.targetRole).filter(Boolean);
          prefetched = {
            profile: bundle.profile,
            studentSkills: bundle.studentSkills,
            projectAndExperienceSkills: bundle.projectAndExperienceSkills,
            projects: bundle.projects,
            experience: bundle.experience,
            certifications: bundle.certifications,
            achievements: bundle.achievements,
            careerInterests: bundle.careerInterests,
            preferences: bundle.preferences,
          };
        } else if (
          this.prisma?.studentProfile &&
          this.profService === profileService &&
          this.extProfService === extendedProfileService
        ) {
          const [cat, oppList, rawProfile, dismissed] = await Promise.all([
            this.catalogueSvc.getCatalogue(),
            this.loadActiveOpportunities(),
            this.prisma.studentProfile
              .findUnique({
                where: { userId },
                include: {
                  skills: { include: { skill: true } },
                  projects: true,
                  experiences: true,
                  interests: true,
                  preference: true,
                },
              })
              .catch(() => null as any),
            options?.includeDismissed
              ? Promise.resolve(new Set<string>())
              : this.getUserDismissedOpportunityIds(userId).catch(() => new Set<string>()),
          ]);
          catalogue = cat;
          opportunities = oppList;
          dismissedIds = dismissed;

          const ss: StudentSkillDto[] = Array.isArray(rawProfile?.skills)
            ? rawProfile.skills
                .map((s: any) => ({
                  id: s.id || s.skillId || s.skillName || s.rawSkillName || "skill",
                  name:
                    s.skill?.canonicalName ||
                    s.rawSkillName ||
                    s.skillName ||
                    s.skill?.name ||
                    s.name ||
                    "",
                  category: (s.category || s.skill?.category || "technical") as any,
                  verified: Boolean(s.verified),
                  confirmed: s.confirmed !== undefined ? Boolean(s.confirmed) : true,
                  reviewStatus: (s.reviewStatus || "CONFIRMED") as any,
                  proficiency: (s.proficiency || "INTERMEDIATE") as any,
                }))
                .filter((s: StudentSkillDto) => Boolean(s.name))
            : [];

          const ci: CareerInterestDto[] = Array.isArray(rawProfile?.interests)
            ? rawProfile.interests.map((item: any) => ({
                id: item.id || item.targetRole,
                targetRole: item.targetRole,
                domain: item.domain || "engineering",
                priority: item.priority || 1,
              }))
            : [];

          const projectsArr = Array.isArray(rawProfile?.projects) ? rawProfile.projects : [];
          const expArr = Array.isArray(rawProfile?.experiences) ? rawProfile.experiences : [];
          const certsArr = Array.isArray(rawProfile?.certifications) ? rawProfile.certifications : [];
          const achvArr = Array.isArray(rawProfile?.achievements) ? rawProfile.achievements : [];

          const projExpSkills: string[] = [];
          const collectTechs = (val: unknown) => {
            if (Array.isArray(val)) {
              for (const t of val) {
                if (typeof t === "string" && t.trim()) projExpSkills.push(t.trim());
              }
            } else if (typeof val === "string") {
              for (const t of val.split(",")) {
                if (t.trim()) projExpSkills.push(t.trim());
              }
            }
          };
          for (const p of projectsArr) collectTechs(p?.technologies);
          for (const e of expArr) collectTechs(e?.technologies);

          explicitRoles = ci.map((item) => item.targetRole).filter(Boolean);
          prefetched = {
            profile: rawProfile || null,
            studentSkills: ss,
            projectAndExperienceSkills: Array.from(new Set(projExpSkills)),
            projects: projectsArr,
            experience: expArr,
            certifications: certsArr,
            achievements: achvArr,
            careerInterests: ci,
            preferences: rawProfile?.preference || null,
          };
        } else {
          const [cat, ci, oppList, sp, ss, pref, dismissed] = await Promise.all([
            this.catalogueSvc.getCatalogue(),
            this.extProfService.getCareerInterests(userId).catch(() => [] as CareerInterestDto[]),
            this.loadActiveOpportunities(),
            this.profService.getProfile(userId).catch(() => null as StudentProfileEntity | null),
            this.extProfService.getStudentSkills(userId).catch(() => [] as StudentSkillDto[]),
            this.extProfService.getPreferences(userId).catch(() => null as StudentPreferenceDto | null),
            options?.includeDismissed
              ? Promise.resolve(new Set<string>())
              : this.getUserDismissedOpportunityIds(userId).catch(() => new Set<string>()),
          ]);
          catalogue = cat;
          opportunities = oppList;
          dismissedIds = dismissed;
          explicitRoles = ci.map((item) => item.targetRole).filter(Boolean);
          prefetched = {
            profile: sp,
            studentSkills: ss,
            careerInterests: ci,
            preferences: pref,
          };
        }

        const combinedSkillNames = new Set<string>([
          ...(prefetched.studentSkills || []).map((s) => s.name.toLowerCase().trim()),
          ...(prefetched.projectAndExperienceSkills || []).map((s) => s.toLowerCase().trim()),
        ]);

        const inferredRoles =
          explicitRoles.length === 0
            ? inferTargetRolesFromStudentContext(combinedSkillNames, prefetched.profile?.branch)
            : [];
        const rolesToReturn = explicitRoles.length > 0 ? explicitRoles : inferredRoles;
        const usedInferred = explicitRoles.length === 0 && inferredRoles.length > 0;

        // Score and filter eligible opportunities
        const scoredResults = await Promise.all(
          opportunities.map((opp) => this.matchOpportunity(userId, opp, catalogue, prefetched))
        );

        let blockedByYear = 0;
        let blockedByDegree = 0;
        let blockedByCgpa = 0;
        for (const r of scoredResults) {
          if (!r.isEligible) {
            for (const chk of r.hardEligibility.checks) {
              if (!chk.isMet) {
                if (chk.criterion === "Graduation Year") blockedByYear++;
                if (chk.criterion === "Degree & Branch") blockedByDegree++;
                if (chk.criterion === "Minimum CGPA") blockedByCgpa++;
              }
            }
          }
        }

        const missingFields: string[] = [];
        if (!prefetched.profile?.graduationYear) missingFields.push("Graduation Year");
        if (!prefetched.profile?.degree) missingFields.push("Degree");
        if (combinedSkillNames.size === 0) missingFields.push("Skills");

        let matched = scoredResults.filter((r) => r.isEligible);

        if (!options?.includeDismissed && dismissedIds.size > 0) {
          matched = matched.filter((r) => !dismissedIds.has(r.opportunityId));
        }

        const diag: RecommendedFeedDiagnostics = {
          totalEvaluated: opportunities.length,
          eligibleCount: matched.length,
          missingFields,
          blockedCounts: {
            graduationYear: blockedByYear,
            degree: blockedByDegree,
            cgpa: blockedByCgpa,
          },
        };

        // Only cache non-empty matched feeds so updating missing fields takes effect immediately
        if (canUseUserCache && matched.length > 0) {
          userScoredCache.set(userId, {
            eligible: [...matched],
            studentTargetRoles: rolesToReturn,
            targetRolesInferred: usedInferred,
            diagnostics: diag,
            expiresAt: Date.now() + USER_SCORED_CACHE_TTL_MS,
          });
        }

        return {
          eligible: matched,
          studentTargetRoles: rolesToReturn,
          targetRolesInferred: usedInferred,
          diagnostics: diag,
        };
      };

      let computed: {
        eligible: OpportunityMatchResult[];
        studentTargetRoles: string[];
        targetRolesInferred: boolean;
        diagnostics: RecommendedFeedDiagnostics;
      };

      if (canUseUserCache) {
        const inflight = userScoredInflight.get(userId);
        if (inflight) {
          computed = await inflight;
        } else {
          const p = computeUserMatches().finally(() => {
            if (userScoredInflight.get(userId) === p) {
              userScoredInflight.delete(userId);
            }
          });
          userScoredInflight.set(userId, p);
          computed = await p;
        }
      } else {
        computed = await computeUserMatches();
      }

      eligible = [...computed.eligible];
      studentTargetRoles = computed.studentTargetRoles;
      targetRolesInferred = computed.targetRolesInferred;
      diagnostics = computed.diagnostics;
    }

    // Optional filters
    if (options?.minScore) {
      eligible = eligible.filter((r) => r.overallScore >= options.minScore!);
    }

    if (options?.workplaceType && options.workplaceType !== "ALL") {
      eligible = eligible.filter(
        (r) => (r.workplaceType || "").toUpperCase() === options.workplaceType!.toUpperCase()
      );
    }

    // Filter out off-domain non-tech roles whenever aligned roles exist
    const domainAligned = eligible.filter((r) => !r.offDomain);
    if (domainAligned.length > 0) {
      eligible = domainAligned;
    }

    // Curate to high-signal matches when plenty exist, preserving growth roles if small pool
    const curated = eligible.filter((r) => {
      const tier = r.aiAnalysis?.bagabilityTier;
      const hasSkillMatch = (r.skillAnalysis?.matchedRequiredSkills?.length || 0) > 0;
      const hasRoleMatch = (r.breakdown?.roleInterestScore || 0) >= 14;
      return (
        tier === "READY_TO_BAG" ||
        tier === "STRONG_CONTENDER" ||
        (r.overallScore >= 50 && (hasSkillMatch || hasRoleMatch))
      );
    });
    if (curated.length > 0) {
      eligible = curated;
    }

    let readyToBagCount = 0;
    let strongContenderCount = 0;
    let competitiveReachCount = 0;

    for (const item of eligible) {
      const tier = item.aiAnalysis?.bagabilityTier;
      if (tier === "READY_TO_BAG") readyToBagCount++;
      else if (tier === "STRONG_CONTENDER") strongContenderCount++;
      else competitiveReachCount++;
    }

    if (options?.bagFilter === "READY_TO_BAG") {
      eligible = eligible.filter((r) => r.aiAnalysis?.bagabilityTier === "READY_TO_BAG");
    } else if (options?.bagFilter === "STRONG_CONTENDER") {
      eligible = eligible.filter(
        (r) =>
          r.aiAnalysis?.bagabilityTier === "READY_TO_BAG" ||
          r.aiAnalysis?.bagabilityTier === "STRONG_CONTENDER"
      );
    } else if (options?.bagFilter === "TARGET_ROLES") {
      eligible = eligible.filter((r) => r.breakdown.roleInterestScore >= 20);
    }

    // Sort by AI Bagability & overallScore desc, then deadline asc
    eligible.sort((a, b) => {
      const aBag = a.aiAnalysis?.bagabilityScore || a.overallScore;
      const bBag = b.aiAnalysis?.bagabilityScore || b.overallScore;
      if (bBag !== aBag) return bBag - aBag;
      if (b.overallScore !== a.overallScore) return b.overallScore - a.overallScore;
      if (a.deadline && b.deadline) {
        return new Date(a.deadline).getTime() - new Date(b.deadline).getTime();
      }
      return 0;
    });

    const total = eligible.length;
    const offset = options?.offset || 0;
    const limit = options?.limit || 20;
    const paginated = eligible.slice(offset, offset + limit);

    return {
      total,
      items: paginated,
      studentTargetRoles,
      targetRolesInferred,
      diagnostics,
      summary: {
        readyToBagCount,
        strongContenderCount,
        competitiveReachCount,
      },
    };
  }

  /**
   * Retrieves set of opportunity IDs dismissed by user via feedback (NOT_RELEVANT, ALREADY_APPLIED).
   */
  async getUserDismissedOpportunityIds(userId: string): Promise<Set<string>> {
    const db = this.getStore();
    const feedbacks: MatchFeedbackEntity[] = db.matchFeedbacks || [];

    const dismissed = new Set<string>();
    for (const fb of feedbacks) {
      if (fb.userId === userId) {
        if (fb.feedbackType === "NOT_RELEVANT" || fb.feedbackType === "ALREADY_APPLIED") {
          dismissed.add(fb.opportunityId);
        }
      }
    }
    return dismissed;
  }

  /**
   * Records student relevance feedback and updates the recommendation telemetry loop.
   */
  async recordFeedback(
    userId: string,
    opportunityId: string,
    feedbackType: MatchFeedbackType,
    comment?: string | null
  ): Promise<MatchFeedbackEntity> {
    if (!userId || !opportunityId) {
      throw new Error("userId and opportunityId are required to record feedback.");
    }

    const validTypes: MatchFeedbackType[] = [
      "RELEVANT",
      "NOT_RELEVANT",
      "ROLE_MISMATCH",
      "LOCATION_MISMATCH",
      "ALREADY_APPLIED",
    ];

    if (!validTypes.includes(feedbackType)) {
      throw new Error(`Invalid feedbackType '${feedbackType}'. Must be one of: ${validTypes.join(", ")}`);
    }

    const db = this.getStore();
    db.matchFeedbacks = db.matchFeedbacks || [];

    const newFeedback: MatchFeedbackEntity = {
      id: `mfb_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      userId,
      opportunityId,
      feedbackType,
      comment: comment || null,
      createdAt: new Date().toISOString(),
    };

    const existingIndex = db.matchFeedbacks.findIndex(
      (f: any) => f.userId === userId && f.opportunityId === opportunityId
    );

    if (existingIndex > -1) {
      db.matchFeedbacks[existingIndex] = newFeedback;
    } else {
      db.matchFeedbacks.push(newFeedback);
    }

    this.saveStore(db);

    return newFeedback;
  }

  /**
   * Computes feedback telemetry metrics across recommendation interactions.
   */
  async getFeedbackStats(): Promise<{
    totalFeedbacks: number;
    relevantCount: number;
    dismissedCount: number;
    acceptanceRate: number;
    breakdown: Record<MatchFeedbackType, number>;
  }> {
    const db = this.getStore();
    const feedbacks: MatchFeedbackEntity[] = db.matchFeedbacks || [];

    const breakdown: Record<MatchFeedbackType, number> = {
      RELEVANT: 0,
      NOT_RELEVANT: 0,
      ROLE_MISMATCH: 0,
      LOCATION_MISMATCH: 0,
      ALREADY_APPLIED: 0,
    };

    let relevantCount = 0;
    let dismissedCount = 0;

    for (const fb of feedbacks) {
      if (breakdown[fb.feedbackType] !== undefined) {
        breakdown[fb.feedbackType]++;
      }
      if (fb.feedbackType === "RELEVANT") {
        relevantCount++;
      } else {
        dismissedCount++;
      }
    }

    const totalFeedbacks = feedbacks.length;
    const acceptanceRate =
      totalFeedbacks > 0 ? Math.round((relevantCount / totalFeedbacks) * 100) : 100;

    return {
      totalFeedbacks,
      relevantCount,
      dismissedCount,
      acceptanceRate,
      breakdown,
    };
  }
}

export const matchingService = new MatchingService();
