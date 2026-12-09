// src/lib/services/ai/opportunityAiAnalyzer.ts
/**
 * AI Opportunity Analyzer & Bagability Engine
 *
 * Determines which opportunities a student can currently "bag" based on:
 * 1. Explicit + project/experience-proven skill competencies vs required/preferred skills.
 * 2. Target career roles (or inferred profile tracks) & domain alignment.
 * 3. Academic cohort, degree, branch, projects, experience, and achievements.
 */

export interface StudentProfileContext {
  userId: string;
  name?: string;
  college?: string | null;
  degree?: string | null;
  branch?: string | null;
  graduationYear?: number | null;
  cgpa?: number | null;
  verifiedSkills: string[];
  projectSkills?: string[];
  projectTitles?: string[];
  experienceCount?: number;
  certificationsCount?: number;
  achievementsCount?: number;
  targetRoles: string[];
}

export interface OpportunityContext {
  id: string;
  title: string;
  employer: string;
  description?: string;
  location?: string;
  workplaceType?: string | null;
  requiredSkills: string[];
  preferredSkills: string[];
  category?: string;
  offDomain?: boolean;
}

export interface AiBagabilityAnalysis {
  opportunityId: string;
  bagabilityScore: number;
  bagabilityTier: "READY_TO_BAG" | "STRONG_CONTENDER" | "COMPETITIVE_REACH";
  whyYouCanBagThis: string;
  superpowerSkills: string[];
  missingSkillGaps: string[];
  fastTrackAction: string;
  interviewPrepFocus: string[];
  tailoredCoverPitch: string;
  confidencePercent: number;
}

const SYMMETRIC_EQUIVALENCES: Record<string, string[]> = {
  javascript: ["js", "es6", "ecmascript", "javascript"],
  typescript: ["ts", "typescript"],
  python: ["py", "python", "python3"],
  "c++": ["cpp", "c++"],
  postgresql: ["postgres", "postgresql", "psql"],
  mongodb: ["mongo", "mongodb"],
  "node.js": ["node", "nodejs", "node.js"],
  "next.js": ["next", "nextjs", "next.js"],
  react: ["react", "reactjs", "react.js"],
  "tailwind css": ["tailwind", "tailwindcss", "tailwind css"],
  docker: ["docker", "containers", "containerization"],
  kubernetes: ["k8s", "kubernetes"],
  aws: ["aws", "amazon web services"],
  "machine learning": ["ml", "machine learning"],
  "data structures": ["dsa", "data structures", "data structures & algorithms", "algorithms"],
  "rest apis": ["rest", "restful", "rest api", "rest apis", "api"],
  sql: ["sql", "tsql", "pl/sql"],
};

// One-directional specializations: having any listed candidate skill satisfies the target skill,
// without implying a SQL generalist automatically knows specific engines like PostgreSQL.
const TARGET_SPECIALIZATION_SATISFIERS: Record<string, string[]> = {
  sql: ["mysql", "postgresql", "postgres", "psql", "sqlite", "sql server", "mssql"],
};

export function normalizeSkillToken(raw: string): string {
  return raw.toLowerCase().trim().replace(/\.js$/, "");
}

function escapeRegexChars(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function hasWholeTokenMatch(haystack: string, needle: string): boolean {
  if (!haystack || !needle) return false;
  const pattern = new RegExp(
    `(?:^|[^a-z0-9+#.])${escapeRegexChars(needle)}(?:$|[^a-z0-9+#.])`,
    "i"
  );
  return pattern.test(haystack);
}

export function doesStudentHaveSkill(
  candidateSkills: Set<string> | string[],
  targetSkill: string
): boolean {
  const skillCollection =
    candidateSkills instanceof Set ? candidateSkills : new Set(candidateSkills);
  const lower = targetSkill.toLowerCase().trim();
  if (!lower) return false;
  const base = normalizeSkillToken(lower);

  const equivGroup =
    SYMMETRIC_EQUIVALENCES[lower] ||
    SYMMETRIC_EQUIVALENCES[base] ||
    Object.entries(SYMMETRIC_EQUIVALENCES).find(([, syns]) =>
      syns.some((s) => s === lower || normalizeSkillToken(s) === base)
    )?.[1];

  const oneWaySatisfiers =
    TARGET_SPECIALIZATION_SATISFIERS[lower] || TARGET_SPECIALIZATION_SATISFIERS[base];

  for (const rawCs of skillCollection) {
    const cs = rawCs.toLowerCase().trim();
    if (!cs) continue;
    const csBase = normalizeSkillToken(cs);

    if (cs === lower || csBase === base) return true;

    // Boundary-safe containment for compound phrases (e.g. "React Native" contains "React",
    // "PostgreSQL Database" contains "PostgreSQL") while preventing "JavaScript" <-> "Java".
    if (lower.length > 2 && hasWholeTokenMatch(cs, lower)) return true;
    if (cs.length > 2 && cs !== "c" && cs !== "r" && hasWholeTokenMatch(lower, cs)) return true;

    if (equivGroup && equivGroup.some((syn) => cs === syn || csBase === normalizeSkillToken(syn))) {
      return true;
    }

    if (
      oneWaySatisfiers &&
      oneWaySatisfiers.some((sat) => cs === sat || csBase === normalizeSkillToken(sat))
    ) {
      return true;
    }
  }
  return false;
}

export class OpportunityAiAnalyzer {
  public analyzeBagability(
    student: StudentProfileContext,
    opp: OpportunityContext
  ): AiBagabilityAnalysis {
    const combinedSkills = new Set<string>([
      ...(student.verifiedSkills || []).map((s) => s.toLowerCase().trim()).filter(Boolean),
      ...(student.projectSkills || []).map((s) => s.toLowerCase().trim()).filter(Boolean),
    ]);

    const reqSkills = opp.requiredSkills || [];
    const prefSkills = opp.preferredSkills || [];

    // 1. Skill Matching Logic
    const matchedRequired: string[] = [];
    const missingRequired: string[] = [];

    for (const req of reqSkills) {
      if (doesStudentHaveSkill(combinedSkills, req)) {
        matchedRequired.push(req);
      } else {
        missingRequired.push(req);
      }
    }

    const matchedPreferred: string[] = [];
    for (const pref of prefSkills) {
      if (doesStudentHaveSkill(combinedSkills, pref)) {
        matchedPreferred.push(pref);
      }
    }

    // 2. Score Calculation
    let skillsPoints = 0;
    if (reqSkills.length > 0) {
      const reqRatio = matchedRequired.length / reqSkills.length;
      if (reqRatio >= 1.0) skillsPoints = 50;
      else if (reqRatio >= 0.75) skillsPoints = 42;
      else if (reqRatio >= 0.5) skillsPoints = 32;
      else skillsPoints = Math.round(reqRatio * 30);

      if (prefSkills.length > 0 && matchedPreferred.length > 0) {
        skillsPoints += Math.min(5, Math.round((matchedPreferred.length / prefSkills.length) * 5));
      }
    } else {
      skillsPoints = opp.offDomain ? 12 : 30;
    }

    // Role alignment points (up to 25 pts)
    let rolePoints = opp.offDomain ? 4 : 10;
    const oppTitleLower = (opp.title || "").toLowerCase();
    const isDirectRoleMatch = student.targetRoles.some((tr) => {
      const trLower = tr.toLowerCase();
      return oppTitleLower.includes(trLower) || trLower.includes(oppTitleLower);
    });

    if (isDirectRoleMatch) {
      rolePoints = 25;
    } else if (!opp.offDomain) {
      const isTechRole = student.targetRoles.some((tr) =>
        /\b(software|backend|frontend|fullstack|data|machine learning|cloud|security|ai|developer|engineer)\b/i.test(tr)
      );
      if (
        isTechRole &&
        /\b(software|engineer|developer|data|analyst|ml|ai|frontend|backend|fullstack)\b/i.test(oppTitleLower)
      ) {
        rolePoints = 18;
      }
    }

    // Academic & cohort alignment (up to 15 pts)
    let academicPoints = opp.offDomain ? 5 : 10;
    if (student.branch && !opp.offDomain) {
      const branchLower = student.branch.toLowerCase();
      if (/\b(computer|information|software|electrical|electronics|data|ai)\b/i.test(branchLower)) {
        academicPoints = 15;
      }
    }

    // Holistic portfolio strength bonus (skills, projects, experience, certs/awards, CGPA)
    let profileBonus = 0;
    const hasSkillSignal = reqSkills.length === 0 || matchedRequired.length > 0;
    if (hasSkillSignal) {
      if (combinedSkills.size >= 4) profileBonus += 4;
      if ((student.projectTitles?.length || 0) >= 2) profileBonus += 3;
      if ((student.experienceCount || 0) >= 1) profileBonus += 2;
      if ((student.certificationsCount || 0) + (student.achievementsCount || 0) >= 2) profileBonus += 2;
      if (student.cgpa && student.cgpa >= 8.0) profileBonus += 4;
      profileBonus = Math.min(12, profileBonus);
    }

    let rawBagability = skillsPoints + rolePoints + academicPoints + profileBonus;

    // Zero-skill mismatch / off-domain guardrail: prevent inflation into STRONG_CONTENDER
    if (reqSkills.length > 0 && matchedRequired.length === 0) {
      rawBagability = Math.min(rawBagability, 52);
    }
    if (opp.offDomain && matchedRequired.length === 0) {
      rawBagability = Math.min(rawBagability, 36);
    }

    const bagabilityScore = Math.min(100, Math.max(15, rawBagability));

    // 3. Determine Bagability Tier
    let bagabilityTier: AiBagabilityAnalysis["bagabilityTier"];
    if (
      bagabilityScore >= 80 &&
      !opp.offDomain &&
      (reqSkills.length === 0 || matchedRequired.length >= Math.ceil(reqSkills.length * 0.7))
    ) {
      bagabilityTier = "READY_TO_BAG";
    } else if (
      bagabilityScore >= 65 &&
      !opp.offDomain &&
      (reqSkills.length === 0 || matchedRequired.length > 0)
    ) {
      bagabilityTier = "STRONG_CONTENDER";
    } else {
      bagabilityTier = "COMPETITIVE_REACH";
    }

    // 4. Generate Explainable AI Insights backed by actual projects & skills
    const superpowerSkills = Array.from(new Set([...matchedRequired, ...matchedPreferred])).slice(0, 3);
    const topProjectName = student.projectTitles?.[0];

    let whyYouCanBagThis = "";
    if (bagabilityTier === "READY_TO_BAG") {
      whyYouCanBagThis = `You already hold ${
        matchedRequired.length > 0
          ? `${matchedRequired.length}/${reqSkills.length} of ${opp.employer}'s core requirements`
          : "the essential prerequisites"
      } (${superpowerSkills.join(", ") || "core technical stack"}). ${
        topProjectName ? `Backed by your ${topProjectName} project and ` : "Combined with your "
      }${student.branch || "technical"} background, you stand in the top tier for shortlisting.`;
    } else if (bagabilityTier === "STRONG_CONTENDER") {
      whyYouCanBagThis = `Strong competency in ${
        superpowerSkills.join(", ") || "primary domain skills"
      }${topProjectName ? ` demonstrated in ${topProjectName}` : ""}. ${
        missingRequired.length > 0
          ? `A quick ramp-up on ${missingRequired[0]} makes you highly competitive.`
          : "Highlighting your practical project work gives you an edge."
      }`;
    } else {
      whyYouCanBagThis = opp.offDomain
        ? `This role sits outside your primary technical stack; it emphasizes domain skills (${
            missingRequired.slice(0, 2).join(", ") || "specialized business/operations"
          }).`
        : `Growth match aligned with your career trajectory. You bring ${
            superpowerSkills.length > 0 ? superpowerSkills.join(", ") : "core engineering foundations"
          }, while ${missingRequired.slice(0, 2).join(" & ") || "role-specific tools"} will level up your fit.`;
    }

    let fastTrackAction = "";
    if (superpowerSkills.length > 0 && topProjectName) {
      fastTrackAction = `Lead your application with ${topProjectName} highlighting ${superpowerSkills
        .slice(0, 2)
        .join(" and ")}.`;
    } else if (superpowerSkills.length > 0) {
      fastTrackAction = `Emphasize your practical work using ${superpowerSkills[0]}${
        superpowerSkills[1] ? ` and ${superpowerSkills[1]}` : ""
      } in your application note.`;
    } else {
      fastTrackAction = "Highlight your projects, quick ramp-up speed, and relevant coursework.";
    }

    const interviewPrepFocus = this.generateInterviewPrep(opp.title, superpowerSkills, missingRequired);

    const tailoredCoverPitch = `I am applying for the ${opp.title} role at ${opp.employer}. With hands-on experience in ${
      superpowerSkills.join(" and ") || "modern software engineering"
    }${topProjectName ? ` (demonstrated in projects like ${topProjectName})` : ""} and a solid ${
      student.branch ? `${student.branch} ` : ""
    }foundation, I am ready to contribute quickly to ${opp.employer}'s team.`;

    return {
      opportunityId: opp.id,
      bagabilityScore,
      bagabilityTier,
      whyYouCanBagThis,
      superpowerSkills,
      missingSkillGaps: missingRequired,
      fastTrackAction,
      interviewPrepFocus,
      tailoredCoverPitch,
      confidencePercent: Math.min(98, Math.max(70, 68 + superpowerSkills.length * 8)),
    };
  }

  private generateInterviewPrep(title: string, powers: string[], _gaps: string[]): string[] {
    const topics: string[] = [];

    if (powers.some((s) => /python/i.test(s))) {
      topics.push("Python memory management, generators, and async programming");
    }
    if (powers.some((s) => /sql|postgres/i.test(s))) {
      topics.push("Database indexing strategies, query execution plans, and ACID transactions");
    }
    if (powers.some((s) => /react|next/i.test(s))) {
      topics.push("React component lifecycle, server/client components, and state management");
    }
    if (powers.some((s) => /typescript|javascript/i.test(s))) {
      topics.push("TypeScript generics, strict typing, and the JavaScript event loop");
    }
    if (powers.some((s) => /docker|cloud|kubernetes/i.test(s))) {
      topics.push("Container lifecycle, Dockerfile optimization, and microservice networking");
    }
    if (powers.some((s) => /java|c\+\+/i.test(s))) {
      topics.push("Object-oriented design, memory/STL internals, and concurrency primitives");
    }

    if (topics.length < 2) {
      topics.push(`System design & scalable architecture patterns for ${title}`);
      topics.push("Data structures, algorithm complexity, and edge-case handling");
    }

    return topics.slice(0, 3);
  }
}

export const opportunityAiAnalyzer = new OpportunityAiAnalyzer();
