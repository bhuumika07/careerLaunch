import { z } from "zod";
import type { OpportunityMatchResult } from "../matching/matchingService";
import type { GroqFitStudentContext, GroqFitOpportunityContext } from "./groqFitAnalyzer";
import { callSharedGroqJson } from "./groqClient";

const JobRequirementsSchema = z.object({
  requiredSkills: z.array(z.string()).default([]),
  preferredSkills: z.array(z.string()).default([]),
});

const SkillGapActionSchema = z.object({
  title: z.string(),
  type: z.enum(["learn", "project", "resume"]).default("learn"),
  timeframe: z.string().default("1 week"),
  targetSkill: z.string().optional(),
  deliverable: z.string().optional(),
  description: z.string(),
});

const GroqNarrativeSchema = z.object({
  roleInterestScore: z.number().min(0).max(30).optional(),
  strengths: z.array(z.string()).default([]),
  gaps: z.array(z.string()).default([]),
  actionPlan: z.array(SkillGapActionSchema).default([]),
  summary: z.string().default(""),
});

export interface SkillGapAnalysisResult extends OpportunityMatchResult {
  poweredBy: "groq" | "deterministic";
  summary: string;
  missingPreferredSkills: string[];
  resumeDetectedSkills: string[];
  strengths: string[];
  gaps: string[];
  actionPlan: Array<{
    title: string;
    type: "learn" | "project" | "resume";
    timeframe: string;
    targetSkill?: string;
    deliverable?: string;
    description: string;
  }>;
}

interface CachedJobRequirements {
  expiresAt: number;
  requiredSkills: string[];
  preferredSkills: string[];
  poweredBy: "groq" | "deterministic";
}

interface CachedNarrative {
  expiresAt: number;
  roleInterestScore: number;
  strengths: string[];
  gaps: string[];
  actionPlan: SkillGapAnalysisResult["actionPlan"];
  summary: string;
  poweredBy: "groq" | "deterministic";
}

// Cache extracted job requirements & narratives on globalThis so Next.js dev/bundle splits share warm entries.
const globalForSkillGap = globalThis as unknown as {
  __clJobReqsCache?: Map<string, CachedJobRequirements>;
  __clJobReqsInflight?: Map<
    string,
    Promise<{ requiredSkills: string[]; preferredSkills: string[]; poweredBy: "groq" | "deterministic" }>
  >;
  __clNarrativeCache?: Map<string, CachedNarrative>;
  __clNarrativeInflight?: Map<string, Promise<CachedNarrative>>;
};

const JOB_REQUIREMENTS_CACHE =
  globalForSkillGap.__clJobReqsCache ??
  (globalForSkillGap.__clJobReqsCache = new Map<string, CachedJobRequirements>());
const JOB_REQS_INFLIGHT =
  globalForSkillGap.__clJobReqsInflight ??
  (globalForSkillGap.__clJobReqsInflight = new Map());
const NARRATIVE_CACHE =
  globalForSkillGap.__clNarrativeCache ??
  (globalForSkillGap.__clNarrativeCache = new Map<string, CachedNarrative>());
const NARRATIVE_INFLIGHT =
  globalForSkillGap.__clNarrativeInflight ??
  (globalForSkillGap.__clNarrativeInflight = new Map<string, Promise<CachedNarrative>>());
const JOB_CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours
const NARRATIVE_CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour
const FALLBACK_CACHE_TTL_MS = 15 * 1000; // 15 seconds for transient fallbacks

const SKILL_ALIASES: Record<string, string> = {
  dsa: "datastructuresalgorithms",
  datastructures: "datastructuresalgorithms",
  algorithms: "datastructuresalgorithms",
  datastructuresandalgorithms: "datastructuresalgorithms",
  algorithmsanddatastructures: "datastructuresalgorithms",
  algorithmsdatastructures: "datastructuresalgorithms",
  competitiveprogramming: "datastructuresalgorithms",
  js: "javascript",
  ts: "typescript",
  py: "python",
  python3: "python",
  java: "java",
  corejava: "java",
  go: "go",
  golang: "go",
  rust: "rust",
  rustlang: "rust",
  nodejs: "node",
  node: "node",
  express: "express",
  expressjs: "express",
  fastapi: "fastapi",
  django: "django",
  djangorestframework: "django",
  drf: "django",
  spring: "springboot",
  springboot: "springboot",
  graphql: "graphql",
  gql: "graphql",
  nextjs: "nextjs",
  reactjs: "react",
  react: "react",
  vuejs: "vue",
  vue: "vue",
  postgres: "postgresql",
  postgresql: "postgresql",
  psql: "postgresql",
  mysql: "mysql",
  mongo: "mongodb",
  mongodb: "mongodb",
  redis: "redis",
  docker: "docker",
  containerization: "docker",
  kubernetes: "kubernetes",
  k8s: "kubernetes",
  cicd: "cicd",
  continuousintegration: "cicd",
  githubactions: "cicd",
  linux: "linux",
  unix: "linux",
  bash: "linux",
  shellscripting: "linux",
  csharp: "c#",
  dotnet: "net",
  "c++": "cpp",
  html5: "html",
  css3: "css",
  communication: "communication",
  technicalcommunication: "communication",
  englishcommunication: "communication",
  verbalcommunication: "communication",
  writtencommunication: "communication",
  oralwrittencommunication: "communication",
  interpersonalcommunication: "communication",
  technicalwriting: "communication",
  presentation: "communication",
  presentations: "communication",
  communicaiton: "communication",
  communications: "communication",
  problemsolving: "problemsolving",
  analyticalthinking: "problemsolving",
  criticalthinking: "problemsolving",
  teamwork: "teamcollaboration",
  collaboration: "teamcollaboration",
  teamcollaboration: "teamcollaboration",
  crossfunctional: "teamcollaboration",
  crossfunctionalcollaboration: "teamcollaboration",
  teamworkcollaboration: "teamcollaboration",
  collaborationteamwork: "teamcollaboration",
  git: "git",
  github: "git",
  gitlab: "git",
  versioncontrol: "git",
  postman: "postman",
  apitesting: "postman",
  systemdesign: "systemdesign",
  distributedsystems: "systemdesign",
  hlld: "systemdesign",
  lld: "systemdesign",
  restapi: "restapi",
  restfulapi: "restapi",
  restfulapis: "restapi",
  restapis: "restapi",
  restful: "restapi",
  rest: "restapi",
  amazonwebservices: "aws",
  aws: "aws",
  googlecloud: "gcp",
  googlecloudplatform: "gcp",
  ml: "machinelearning",
  machinelearning: "machinelearning",
  scikitlearn: "machinelearning",
  dl: "deeplearning",
  deeplearning: "deeplearning",
  neuralnetworks: "deeplearning",
  pytorch: "pytorch",
  torch: "pytorch",
  genai: "generativeaillms",
  generativeai: "generativeaillms",
  llms: "generativeaillms",
  largelanguagemodels: "generativeaillms",
  promptengineering: "generativeaillms",
  generativeaillms: "generativeaillms",
  ai: "artificialintelligence",
  oop: "objectorientedprogramming",
  oops: "objectorientedprogramming",
  mssql: "sqlserver",
  tailwindcss: "tailwind",
  tailwind: "tailwind",
  agile: "agile",
  agilemethodology: "agile",
  agilemethodologies: "agile",
  scrum: "agile",
};

export function normalizeSkillKey(skill: string): string {
  const base = skill
    .toLowerCase()
    .replace(/[^a-z0-9+#]/g, "")
    .replace(/skills?$/, "");
  return SKILL_ALIASES[base] || base;
}

function hasCandidateSkill(
  rawReqSkill: string,
  key: string,
  candidateSkillMap: Map<string, string>
): boolean {
  if (!key) return false;
  if (candidateSkillMap.has(key)) return true;

  // Split compound phrases like "Git / GitHub", "HTML & CSS", "CI/CD (GitHub Actions)"
  const parts = rawReqSkill
    .split(/[/,&()+]+/)
    .map((p) => p.trim())
    .filter(Boolean);
  for (const part of parts) {
    const partKey = normalizeSkillKey(part);
    if (partKey && candidateSkillMap.has(partKey)) {
      return true;
    }
  }

  // Whole-token match so short skills ("SQL", "Git", "AWS", "Java") match compound phrases
  // like "SQL Queries" or "Core Java" without false positives like "Java" matching "JavaScript"
  const rawTokens = rawReqSkill
    .toLowerCase()
    .replace(/[^a-z0-9+#]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
  for (const token of rawTokens) {
    if (token.length >= 3) {
      const tokKey = normalizeSkillKey(token);
      if (tokKey && candidateSkillMap.has(tokKey)) {
        return true;
      }
    }
  }

  if (key.length >= 6) {
    for (const candKey of candidateSkillMap.keys()) {
      if (candKey.length >= 6 && (candKey.includes(key) || key.includes(candKey))) {
        return true;
      }
    }
  }
  return false;
}

export async function callGroqJson(
  systemPrompt: string,
  userPrompt: string,
  options?: { temperature?: number; maxTokens?: number }
): Promise<string | null> {
  return callSharedGroqJson(systemPrompt, userPrompt, {
    temperature: options?.temperature ?? 0.15,
    maxTokens: options?.maxTokens ?? 1600,
  });
}

const DETERMINISTIC_SKILL_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  { label: "TypeScript", regex: /\btypescript\b/i },
  { label: "JavaScript", regex: /\bjavascript\b|\becmascript\b/i },
  { label: "Python", regex: /\bpython\b/i },
  { label: "Java", regex: /\bjava\b(?!script)/i },
  { label: "C++", regex: /(?:^|[^a-z0-9])c\+\+(?:$|[^a-z0-9])/i },
  { label: "C#", regex: /(?:^|[^a-z0-9])c#(?:$|[^a-z0-9])/i },
  { label: ".NET", regex: /(?:^|[^a-z0-9])\.net\b/i },
  { label: "Go", regex: /\bgolang\b|\bgo\s+(?:services|backend|programming|language)\b/i },
  { label: "Rust", regex: /\brust\b/i },
  { label: "React", regex: /\breact(?:\.js|js)?\b/i },
  { label: "Next.js", regex: /\bnext(?:\.js|js)\b/i },
  { label: "Node.js", regex: /\bnode(?:\.js|js)?\b/i },
  { label: "Express", regex: /\bexpress(?:\.js|js)?\b/i },
  { label: "FastAPI", regex: /\bfastapi\b/i },
  { label: "Django", regex: /\bdjango\b/i },
  { label: "Spring Boot", regex: /\bspring\s*boot\b/i },
  { label: "HTML", regex: /\bhtml5?\b/i },
  { label: "CSS", regex: /\bcss3?\b/i },
  { label: "Tailwind CSS", regex: /\btailwind(?:\s*css)?\b/i },
  { label: "SQL", regex: /\bsql\b(?!\s*server)/i },
  { label: "PostgreSQL", regex: /\bpostgres(?:ql)?\b/i },
  { label: "MySQL", regex: /\bmysql\b/i },
  { label: "SQL Server", regex: /\bsql\s*server\b|\bmssql\b/i },
  { label: "MongoDB", regex: /\bmongodb\b/i },
  { label: "Redis", regex: /\bredis\b/i },
  { label: "GraphQL", regex: /\bgraphql\b/i },
  { label: "REST APIs", regex: /\brest(?:ful)?\s*apis?\b/i },
  { label: "Docker", regex: /\bdocker\b/i },
  { label: "Kubernetes", regex: /\bkubernetes\b|\bk8s\b/i },
  { label: "AWS", regex: /\baws\b|\bamazon web services\b/i },
  { label: "Azure", regex: /\bazure\b/i },
  { label: "GCP", regex: /\bgcp\b|\bgoogle cloud\b/i },
  { label: "CI/CD", regex: /\bci\s*\/\s*cd\b|\bgithub actions\b/i },
  { label: "Git", regex: /\bgit\b|\bgithub\b|\bgitlab\b/i },
  { label: "Linux", regex: /\blinux\b|\bunix\b/i },
  { label: "Data Structures & Algorithms", regex: /\bdata structures\b|\balgorithms\b|\bdsa\b/i },
  { label: "System Design", regex: /\bsystem design\b|\bdistributed systems\b/i },
  { label: "Object-Oriented Programming", regex: /\boop\b|\bobject[- ]oriented\b/i },
  { label: "Machine Learning", regex: /\bmachine learning\b|\bscikit-learn\b/i },
  { label: "Deep Learning", regex: /\bdeep learning\b|\bpytorch\b|\btensorflow\b/i },
  { label: "Generative AI / LLMs", regex: /\bgenerative ai\b|\bllm(?:s)?\b|\bprompt engineering\b|\blangchain\b/i },
  { label: "Automated Testing", regex: /\bunit test(?:ing|s)?\b|\bjest\b|\bplaywright\b|\bintegration test/i },
  { label: "Excel", regex: /\bmicrosoft excel\b|\bexcel\b/i },
  { label: "Power BI", regex: /\bpower\s*bi\b/i },
  { label: "Tableau", regex: /\btableau\b/i },
  { label: "Figma", regex: /\bfigma\b/i },
  { label: "Agile / Scrum", regex: /\bagile\b|\bscrum\b/i },
  { label: "Problem Solving", regex: /\bproblem[- ]solving\b|\banalytical\b/i },
  { label: "Communication", regex: /\bcommunication\b|\bstakeholder\b/i },
];

/**
 * Extracts canonical skill keywords from raw job/resume text in <1ms without any LLM call.
 */
export function extractDeterministicSkillsFromText(text: string): string[] {
  if (!text) return [];
  const found: string[] = [];
  for (const entry of DETERMINISTIC_SKILL_PATTERNS) {
    if (entry.regex.test(text)) {
      found.push(entry.label);
    }
  }
  return dedupeSkills(found);
}

/**
 * Checks whether a single required/preferred skill phrase appears inside extracted resume tokens or text.
 */
export function buildNormalizedResumeTokens(text: string): Set<string> {
  const tokens = new Set<string>();
  const words = text.split(/[\s,;|/()[\]{}]+/).filter(Boolean);
  for (let i = 0; i < words.length; i++) {
    const key = normalizeSkillKey(words[i]);
    if (key) tokens.add(key);
    if (i < words.length - 1) {
      const bigram = normalizeSkillKey(`${words[i]} ${words[i + 1]}`);
      if (bigram) tokens.add(bigram);
    }
    if (i < words.length - 2) {
      const trigram = normalizeSkillKey(`${words[i]} ${words[i + 1]} ${words[i + 2]}`);
      if (trigram) tokens.add(trigram);
    }
  }
  return tokens;
}

export function resumeTextContainsSkill(
  resumeText: string,
  normalizedResumeTokens: Set<string>,
  skill: string
): boolean {
  const trimmed = skill.trim();
  if (!trimmed || !resumeText) return false;
  if (hasCandidateSkill(trimmed, normalizeSkillKey(trimmed), new Map(Array.from(normalizedResumeTokens).map((k) => [k, k])))) {
    return true;
  }
  const lowerResume = resumeText.toLowerCase();
  const lowerSkill = trimmed.toLowerCase();
  if (lowerSkill.length <= 4) {
    const escaped = lowerSkill.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, "i").test(lowerResume);
  }
  return lowerResume.includes(lowerSkill);
}

function dedupeSkills(skills: string[]): string[] {
  const map = new Map<string, string>();
  for (const s of skills) {
    const trimmed = s.trim();
    const key = normalizeSkillKey(trimmed);
    if (key && !map.has(key)) {
      map.set(key, trimmed);
    }
  }
  return Array.from(map.values());
}

/**
 * Extracts and caches the canonical required & preferred skills for a job posting
 * once per opportunityId so subsequent skill additions compare against a fixed baseline.
 */
export async function getFixedJobRequirements(
  opp: GroqFitOpportunityContext,
  baseResult: OpportunityMatchResult | null | undefined,
  cleanDesc: string,
  options?: { fastOnly?: boolean }
): Promise<{ requiredSkills: string[]; preferredSkills: string[]; poweredBy: "groq" | "deterministic" }> {
  const cached = JOB_REQUIREMENTS_CACHE.get(opp.id);
  if (cached && cached.expiresAt > Date.now()) {
    return cached;
  }

  const jdExtracted = extractDeterministicSkillsFromText(`${opp.title} ${cleanDesc}`);
  const fallbackRequired = dedupeSkills([
    ...(opp.requiredSkills || []),
    ...(opp.skills || []),
    ...(baseResult?.skillAnalysis?.matchedRequiredSkills || []),
    ...(baseResult?.skillAnalysis?.missingRequiredSkills || []),
    ...jdExtracted,
  ]).slice(0, 12);

  const reqKeysSet = new Set(fallbackRequired.map(normalizeSkillKey));
  const fallbackPreferred = dedupeSkills([
    ...(opp.preferredSkills || []),
    ...(baseResult?.skillAnalysis?.matchedPreferredSkills || []),
  ])
    .filter((s) => !reqKeysSet.has(normalizeSkillKey(s)))
    .slice(0, 6);

  if (options?.fastOnly) {
    return {
      requiredSkills: fallbackRequired,
      preferredSkills: fallbackPreferred,
      poweredBy: "deterministic",
    };
  }

  // If the listing already carries rich structured enrichment skills + JD scan, skip an extra LLM extraction round-trip
  if ((opp.requiredSkills?.length || 0) >= 3) {
    const entry: CachedJobRequirements = {
      expiresAt: Date.now() + JOB_CACHE_TTL_MS,
      requiredSkills: fallbackRequired,
      preferredSkills: fallbackPreferred,
      poweredBy: "deterministic",
    };
    JOB_REQUIREMENTS_CACHE.set(opp.id, entry);
    return entry;
  }

  const inflight = JOB_REQS_INFLIGHT.get(opp.id);
  if (inflight) {
    return inflight;
  }

  const p = (async () => {
    try {
      const systemPrompt = `Extract concrete technical and professional skills required for this job posting.
Return ONLY valid JSON matching:
{
  "requiredSkills": string[],
  "preferredSkills": string[]
}
Rules:
- Keep skill names concise and canonical (e.g., "React", "TypeScript", "SQL Server", "Data Structures & Algorithms", ".NET", "Docker").
- Put core mandatory skills in requiredSkills (4-10 items) and nice-to-have skills in preferredSkills (0-5 items).
- Do not repeat the same skill in both arrays.`;

      const userPrompt = `JOB POSTING:
- Title: ${opp.title}
- Company: ${opp.employer}
- Tagged Skills: ${(opp.skills || []).join(", ") || "None"}
- Description: ${cleanDesc.slice(0, 2600) || "No detailed description provided."}`;

      const content = await callGroqJson(systemPrompt, userPrompt, { maxTokens: 550 });
      if (content) {
        const parsed = JobRequirementsSchema.parse(JSON.parse(content));
        const requiredSkills = dedupeSkills(
          parsed.requiredSkills.length > 0 ? parsed.requiredSkills : fallbackRequired
        );
        const reqKeys = new Set(requiredSkills.map(normalizeSkillKey));
        const preferredSkills = dedupeSkills(
          parsed.preferredSkills.length > 0 ? parsed.preferredSkills : fallbackPreferred
        ).filter((s) => !reqKeys.has(normalizeSkillKey(s)));

        const entry: CachedJobRequirements = {
          expiresAt: Date.now() + JOB_CACHE_TTL_MS,
          requiredSkills,
          preferredSkills,
          poweredBy: "groq",
        };
        JOB_REQUIREMENTS_CACHE.set(opp.id, entry);
        return entry;
      }
    } catch (err) {
      console.warn("[skillGapAnalyzer] Job requirements extraction failed, using deterministic fallback:", err);
    }

    const fallbackEntry: CachedJobRequirements = {
      expiresAt: Date.now() + JOB_CACHE_TTL_MS,
      requiredSkills: fallbackRequired,
      preferredSkills: fallbackPreferred,
      poweredBy: "deterministic",
    };
    JOB_REQUIREMENTS_CACHE.set(opp.id, fallbackEntry);
    return fallbackEntry;
  })().finally(() => {
    if (JOB_REQS_INFLIGHT.get(opp.id) === p) {
      JOB_REQS_INFLIGHT.delete(opp.id);
    }
  });

  JOB_REQS_INFLIGHT.set(opp.id, p);
  return p;
}

function buildDeterministicNarrative(
  opp: GroqFitOpportunityContext,
  baseResult: OpportunityMatchResult,
  matchedSkills: string[],
  missingRequiredSkills: string[],
  overallScore: number
): Omit<CachedNarrative, "expiresAt"> {
  const strengths: string[] = [];
  if (matchedSkills.length > 0) {
    strengths.push(
      `You already demonstrate ${matchedSkills.slice(0, 4).join(", ")} relevant to ${opp.title}.`
    );
  }
  if (baseResult.hardEligibility?.isFullyEligible) {
    strengths.push("You satisfy the stated academic and eligibility criteria for this role.");
  }
  if (baseResult.reasons?.length > 0) {
    strengths.push(baseResult.reasons[0]);
  }

  const gaps: string[] = [];
  if (!baseResult.isEligible && baseResult.hardEligibility?.ineligibilityReasons?.length) {
    gaps.push(...baseResult.hardEligibility.ineligibilityReasons);
  }
  if (missingRequiredSkills.length > 0) {
    gaps.push(`Missing core skills: ${missingRequiredSkills.slice(0, 5).join(", ")}.`);
  }
  if (matchedSkills.length === 0) {
    gaps.push("No direct skill overlap detected yet — update your profile skills or build a targeted project.");
  }

  const actionPlan: SkillGapAnalysisResult["actionPlan"] = [];
  if (missingRequiredSkills.length > 0) {
    actionPlan.push({
      title: `Bridge core skills: ${missingRequiredSkills.slice(0, 3).join(", ")}`,
      type: "learn",
      timeframe: "1 week",
      targetSkill: missingRequiredSkills.slice(0, 3).join(", "),
      deliverable: `Working code samples or notes covering ${missingRequiredSkills.slice(0, 3).join(", ")}.`,
      description: `Focus on practical fundamentals of ${missingRequiredSkills.slice(0, 3).join(", ")} as applied in ${opp.title} workflows.`,
    });
    actionPlan.push({
      title: `Extend an existing project for ${opp.title}`,
      type: "project",
      timeframe: "1 weekend",
      targetSkill: missingRequiredSkills.slice(0, 2).join(", "),
      deliverable: "Updated GitHub repo + README showing measurable output.",
      description: `Upgrade one of your current projects by integrating ${missingRequiredSkills.slice(0, 2).join(" & ")} alongside ${matchedSkills.slice(0, 2).join(", ") || "your existing stack"}.`,
    });
  }
  actionPlan.push({
    title: "Tailor resume bullets to role keywords",
    type: "resume",
    timeframe: "1-2 days",
    targetSkill: "ATS & Role Alignment",
    deliverable: "2-3 updated resume bullets with metrics matching this job description.",
    description: `Rewrite your top project/internship bullets to highlight concrete metrics and tools aligned with ${opp.title} at ${opp.employer}.`,
  });

  return {
    roleInterestScore: baseResult.breakdown?.roleInterestScore ?? 15,
    strengths,
    gaps,
    actionPlan,
    summary:
      baseResult.isEligible === false
        ? `Hard eligibility criteria are not met for ${opp.title}, though you can still review the skill gaps below.`
        : `Your current profile matches ${overallScore}% of ${opp.title} at ${opp.employer}.`,
    poweredBy: "deterministic",
  };
}

/**
 * Produces a deterministic, consistent Skill Gap Analysis:
 * - In `mode: "fast"`, returns deterministic/enrichment/resume comparison immediately in <20ms.
 * - In `mode: "full"` (default), computes requirements + narrative cleanly with request coalescing.
 */
export async function analyzeSkillGapWithGroq(
  baseResult: OpportunityMatchResult,
  student: GroqFitStudentContext,
  opp: GroqFitOpportunityContext,
  options?: { mode?: "fast" | "full" }
): Promise<SkillGapAnalysisResult> {
  const fastOnly = options?.mode === "fast";
  const cleanDesc = (opp.description || "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 4000);

  // 1. Get fixed job requirements (cached per opportunityId, or immediate JD+enrichment scan in fast mode)
  const jobReqs = await getFixedJobRequirements(opp, baseResult, cleanDesc, { fastOnly });

  // 2. Build normalized candidate skill lookup (profile skills + project technologies)
  const candidateSkillMap = new Map<string, string>();
  for (const s of student.skills) {
    const trimmed = s.trim();
    const key = normalizeSkillKey(trimmed);
    if (key && !candidateSkillMap.has(key)) {
      candidateSkillMap.set(key, trimmed);
    }
  }
  for (const p of student.projects || []) {
    for (const tech of p.technologies || []) {
      const trimmed = tech.trim();
      const key = normalizeSkillKey(trimmed);
      if (key && !candidateSkillMap.has(key)) {
        candidateSkillMap.set(key, trimmed);
      }
    }
  }

  // 3. Deterministic set comparison against fixed job requirements + resume keyword detection
  const matchedMap = new Map<string, string>();
  const matchedPreferredList: string[] = [];
  const missingRequiredSkills: string[] = [];
  const missingPreferredSkills: string[] = [];

  for (const reqSkill of jobReqs.requiredSkills) {
    const key = normalizeSkillKey(reqSkill);
    if (hasCandidateSkill(reqSkill, key, candidateSkillMap)) {
      matchedMap.set(key, reqSkill);
    } else if (key) {
      missingRequiredSkills.push(reqSkill);
    }
  }

  for (const prefSkill of jobReqs.preferredSkills) {
    const key = normalizeSkillKey(prefSkill);
    if (hasCandidateSkill(prefSkill, key, candidateSkillMap)) {
      if (!matchedMap.has(key)) matchedMap.set(key, prefSkill);
      matchedPreferredList.push(prefSkill);
    } else if (key) {
      missingPreferredSkills.push(prefSkill);
    }
  }

  const matchedSkills = Array.from(matchedMap.values());

  // Cross-check missing skills against extracted resume text so students can one-click sync profile gaps
  const resumeDetectedSkills: string[] = [];
  if (student.resumeText && student.resumeText.length >= 20) {
    const resumeTokens = buildNormalizedResumeTokens(student.resumeText);
    for (const missing of [...missingRequiredSkills, ...missingPreferredSkills]) {
      if (resumeTextContainsSkill(student.resumeText, resumeTokens, missing)) {
        resumeDetectedSkills.push(missing);
      }
    }
  }

  // 4. Deterministic sub-scores (Academic & Preferences stay locked to baseResult)
  const totalReq = jobReqs.requiredSkills.length;
  const matchedReqCount = totalReq - missingRequiredSkills.length;
  const totalPref = jobReqs.preferredSkills.length;
  const matchedPrefCount = totalPref - missingPreferredSkills.length;

  let skillsScore = baseResult.breakdown?.skillsScore ?? 0;
  if (totalReq > 0) {
    const reqRatio = matchedReqCount / totalReq;
    const prefBonus = totalPref > 0 ? Math.round((matchedPrefCount / totalPref) * 6) : 0;
    skillsScore = Math.min(40, Math.round(reqRatio * 34) + prefBonus);
  }

  const academicFitScore = baseResult.breakdown?.academicFitScore ?? 0;
  const preferencesScore = baseResult.breakdown?.preferencesScore ?? 0;

  // 5. Qualitative coaching narrative (cached per user + opp + matched signature + resume)
  const resumeStamp = student.resumeUpdatedAt || (student.resumeText ? `len${student.resumeText.length}` : "none");
  const matchedSig = matchedSkills.map(normalizeSkillKey).sort().join(",") || "none";
  const narrativeKey = `v3::${student.userId}::${opp.id}::${matchedSig}::${missingRequiredSkills.length}::${resumeStamp}`;
  let narrative = NARRATIVE_CACHE.get(narrativeKey);

  const initialRoleScore = baseResult.breakdown?.roleInterestScore ?? 15;
  const initialOverall = baseResult.isEligible
    ? Math.min(100, Math.max(10, skillsScore + initialRoleScore + academicFitScore + preferencesScore))
    : baseResult.overallScore;

  if ((!narrative || narrative.expiresAt <= Date.now()) && fastOnly) {
    const det = buildDeterministicNarrative(
      opp,
      baseResult,
      matchedSkills,
      missingRequiredSkills,
      initialOverall
    );
    narrative = { expiresAt: Date.now() + FALLBACK_CACHE_TTL_MS, ...det };
  } else if (!narrative || narrative.expiresAt <= Date.now()) {
    const inflightNarr = NARRATIVE_INFLIGHT.get(narrativeKey);
    if (inflightNarr) {
      narrative = await inflightNarr;
    } else {
      const narrPromise = (async (): Promise<CachedNarrative> => {
        let built = buildDeterministicNarrative(
          opp,
          baseResult,
          matchedSkills,
          missingRequiredSkills,
          initialOverall
        );

        const resumeExcerpt = student.resumeText
          ? student.resumeText.replace(/\s+/g, " ").trim().slice(0, 2200)
          : "";

        const projectDetails =
          student.projects.length > 0
            ? student.projects
                .slice(0, 4)
                .map((p) => {
                  const desc = (p.description || "").replace(/\s+/g, " ").trim().slice(0, 220);
                  return `${p.title} [${p.technologies.join(", ") || "No tags"}]${desc ? `: ${desc}` : ""}`;
                })
                .join(" | ")
            : "None listed";

        const experienceDetails =
          student.experience.length > 0
            ? student.experience
                .slice(0, 3)
                .map((e) => {
                  const desc = (e.description || "").replace(/\s+/g, " ").trim().slice(0, 220);
                  return `${e.title} at ${e.company}${desc ? `: ${desc}` : ""}`;
                })
                .join(" | ")
            : "None listed";

        try {
          const systemPrompt = `You are a sharp, practical senior technical career coach advising a student applying to this exact job.
Use the candidate's resume, project details, internship experience, and deterministic skill comparison to produce genuinely useful, specific, non-generic feedback.

Return ONLY valid JSON matching:
{
  "roleInterestScore": number (0-30),
  "strengths": string[] (3 concise items: "Short Headline — Specific proof from resume/projects/experience mapped to this role"),
  "gaps": string[] (3-4 items: "[Core] Skill/Area — Why this role needs it + 2-3 exact topics to practice" or "[Bonus] ..."),
  "actionPlan": [
    {
      "title": string,
      "type": "learn" | "project" | "resume",
      "timeframe": "1-2 days" | "1 weekend" | "1 week" | "2 weeks",
      "targetSkill": string,
      "deliverable": string,
      "description": string (2 concise sentences referencing candidate's existing stack/projects or resume bullets)
    }
  ] (4 items, including at least one "resume" step with a concrete bullet idea),
  "summary": string (2 concise sentences summarizing readiness and #1 priority)
}`;

          const userPrompt = `CANDIDATE:
- Degree/Branch: ${student.degree || "Unspecified"} / ${student.branch || "Unspecified"} (Grad ${student.graduationYear || "Unspecified"}, CGPA ${student.cgpa ?? "Unspecified"})
- Target Roles: ${student.targetRoles.join(", ") || "None"}
- Skills: ${student.skills.slice(0, 25).join(", ") || "None"}
- Projects: ${projectDetails}
- Experience: ${experienceDetails}
- Resume Excerpt: ${resumeExcerpt || "No resume uploaded"}

ROLE: ${opp.title} at ${opp.employer}
- Scores: Skills ${skillsScore}/40, Academic ${academicFitScore}/15, Preferences ${preferencesScore}/15, Eligible: ${baseResult.isEligible}
- Matched: ${matchedSkills.join(", ") || "None"}
- Missing Core: ${missingRequiredSkills.join(", ") || "None"}
- Missing Bonus: ${missingPreferredSkills.join(", ") || "None"}
- Already Seen in Resume: ${resumeDetectedSkills.join(", ") || "None"}
- Job Description: ${cleanDesc.slice(0, 2400) || "No detailed description provided."}`;

          const content = await callGroqJson(systemPrompt, userPrompt, { maxTokens: 1300 });
          if (content) {
            const parsed = GroqNarrativeSchema.parse(JSON.parse(content));
            built = {
              roleInterestScore:
                typeof parsed.roleInterestScore === "number"
                  ? Math.round(parsed.roleInterestScore)
                  : initialRoleScore,
              strengths: parsed.strengths.length > 0 ? parsed.strengths : built.strengths,
              gaps: parsed.gaps.length > 0 ? parsed.gaps : built.gaps,
              actionPlan: parsed.actionPlan.length > 0 ? parsed.actionPlan : built.actionPlan,
              summary: parsed.summary || built.summary,
              poweredBy: "groq",
            };
          }
        } catch (err) {
          console.warn("[skillGapAnalyzer] Narrative generation failed, using deterministic fallback:", err);
        }

        const ttl = built.poweredBy === "groq" ? NARRATIVE_CACHE_TTL_MS : FALLBACK_CACHE_TTL_MS;
        const resultEntry: CachedNarrative = {
          expiresAt: Date.now() + ttl,
          ...built,
        };
        NARRATIVE_CACHE.set(narrativeKey, resultEntry);
        return resultEntry;
      })().finally(() => {
        if (NARRATIVE_INFLIGHT.get(narrativeKey) === narrPromise) {
          NARRATIVE_INFLIGHT.delete(narrativeKey);
        }
      });

      NARRATIVE_INFLIGHT.set(narrativeKey, narrPromise);
      narrative = await narrPromise;
    }
  }

  const roleInterestScore = narrative.roleInterestScore;
  const overallScore = baseResult.isEligible
    ? Math.min(100, Math.max(10, skillsScore + roleInterestScore + academicFitScore + preferencesScore))
    : baseResult.overallScore;

  const matchBand: OpportunityMatchResult["matchBand"] = !baseResult.isEligible
    ? "INELIGIBLE"
    : overallScore >= 75
    ? "STRONG_MATCH"
    : overallScore >= 50
    ? "MODERATE_MATCH"
    : "GROWTH_MATCH";

  return {
    ...baseResult,
    overallScore,
    matchBand,
    breakdown: {
      skillsScore,
      roleInterestScore,
      academicFitScore,
      preferencesScore,
    },
    skillAnalysis: {
      matchedRequiredSkills: matchedSkills,
      missingRequiredSkills,
      matchedPreferredSkills: matchedPreferredList,
      skillsScore,
    },
    missingPreferredSkills,
    resumeDetectedSkills,
    strengths: narrative.strengths,
    gaps: narrative.gaps,
    actionPlan: narrative.actionPlan,
    summary: narrative.summary,
    reasons: narrative.strengths.length > 0 ? narrative.strengths : baseResult.reasons,
    poweredBy: jobReqs.poweredBy === "groq" || narrative.poweredBy === "groq" ? "groq" : "deterministic",
  };
}
