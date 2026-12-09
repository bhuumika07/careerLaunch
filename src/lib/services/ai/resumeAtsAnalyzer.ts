import { z } from "zod";
import {
  buildNormalizedResumeTokens,
  callGroqJson,
  normalizeSkillKey,
  resumeTextContainsSkill,
} from "./skillGapAnalyzer";
import type { StoredResumePayload } from "./resumeTextExtractor";

const BulletRewriteSchema = z.object({
  section: z.string().nullish().transform((v) => v ?? undefined),
  original: z.string(),
  improved: z.string(),
  reason: z.string(),
});

const KeywordPlacementSchema = z.object({
  keyword: z.string(),
  action: z
    .string()
    .nullish()
    .transform((v): "add_to_existing" | "learn_first" =>
      v && v.toLowerCase().includes("add") ? "add_to_existing" : "learn_first"
    ),
  suggestion: z.string(),
});

const GroqAtsSchema = z.object({
  summary: z.string().nullish().transform((v) => v ?? ""),
  bulletRewrites: z.array(BulletRewriteSchema).default([]),
  keywordPlacements: z.array(KeywordPlacementSchema).default([]),
  roleSpecificTips: z.array(z.string()).default([]),
});

export interface AtsHygieneCheck {
  id: string;
  label: string;
  passed: boolean;
  detail: string;
}

export interface AtsSectionStatus {
  key: string;
  label: string;
  present: boolean;
}

export interface ResumeAtsAnalysisResult {
  atsScore: number;
  poweredBy: "groq" | "deterministic";
  resumeMeta: {
    fileName: string;
    uploadedAt?: string;
    wordCount: number;
    extractor: "pdf" | "docx" | "text";
  };
  keywordMatchRate: number;
  matchedKeywords: string[];
  missingRequiredKeywords: string[];
  missingPreferredKeywords: string[];
  sectionsDetected: AtsSectionStatus[];
  hygieneChecks: AtsHygieneCheck[];
  summary: string;
  bulletRewrites: Array<{
    section?: string;
    original: string;
    improved: string;
    reason: string;
  }>;
  keywordPlacements: Array<{
    keyword: string;
    action: "add_to_existing" | "learn_first";
    suggestion: string;
  }>;
  roleSpecificTips: string[];
}

interface CachedAtsEntry {
  expiresAt: number;
  result: ResumeAtsAnalysisResult;
}

const globalForAts = globalThis as unknown as {
  __clAtsCache?: Map<string, CachedAtsEntry>;
  __clAtsInflight?: Map<string, Promise<ResumeAtsAnalysisResult>>;
};
const ATS_CACHE =
  globalForAts.__clAtsCache ?? (globalForAts.__clAtsCache = new Map<string, CachedAtsEntry>());
const ATS_INFLIGHT =
  globalForAts.__clAtsInflight ??
  (globalForAts.__clAtsInflight = new Map<string, Promise<ResumeAtsAnalysisResult>>());
const ATS_CACHE_TTL_MS = 15 * 60 * 1000;
const ATS_FALLBACK_TTL_MS = 15 * 1000;

function detectResumeSections(resumeText: string, metricCount: number): AtsSectionStatus[] {
  const hasEmail = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i.test(resumeText);
  const hasProfileLink = /(github\.com|linkedin\.com|https?:\/\/)/i.test(resumeText);
  const lower = resumeText.toLowerCase();
  const hasEducation = /(education|university|college|b\.?tech|b\.?e\.?\b|b\.?sc|m\.?tech|degree|cgpa|gpa)/i.test(lower);
  const hasExperience = /(experience|internship|intern\b|employment|work history)/i.test(lower);
  const hasProjects = /(projects?|capstone|built\b|developed\b)/i.test(lower);
  const hasSkills = /(skills|technologies|tech stack|technical competencies|tools)/i.test(lower);

  return [
    { key: "email", label: "Contact Email", present: hasEmail },
    { key: "links", label: "GitHub / LinkedIn", present: hasProfileLink },
    { key: "education", label: "Education", present: hasEducation },
    { key: "skills", label: "Skills Section", present: hasSkills },
    { key: "projects", label: "Projects", present: hasProjects },
    { key: "experience", label: "Experience", present: hasExperience },
    { key: "metrics", label: "Metrics (%/Scale)", present: metricCount >= 2 },
  ];
}

function runHygieneChecks(resumeText: string, wordCount: number): {
  hygieneChecks: AtsHygieneCheck[];
  sectionsDetected: AtsSectionStatus[];
} {
  const hasEmail = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i.test(resumeText);
  const hasProfileLink = /(github\.com|linkedin\.com|https?:\/\/)/i.test(resumeText);

  const metricMatches =
    resumeText.match(
      /(?:[$₹]\s*\d+(?:\.\d+)?[kmb]?|\b\d+(?:\.\d+)?\+?\s*%|\b\d+(?:\.\d+)?\+?\s*(?:ms|s|x|k|m|users|requests|projects|hours|days|students|clients|records|tests|problems|apis|endpoints|commits)\b)/gi
    ) || [];

  const sectionsDetected = detectResumeSections(resumeText, metricMatches.length);
  const lower = resumeText.toLowerCase();
  const hasSections =
    /(experience|internship|projects?)/i.test(lower) &&
    /(education|university|college|b\.?tech|b\.?e\.?\b|degree)/i.test(lower) &&
    /(skills|technologies|tech stack|competencies)/i.test(lower);

  const goodLength = wordCount >= 180 && wordCount <= 950;

  const weakPhraseMatches =
    resumeText.match(/\b(?:responsible for|worked on|helped with|assisted in)\b/gi) || [];
  const lines = resumeText
    .split(/\n+/)
    .map((l) => l.trim())
    .filter(Boolean);
  const tinyLines = lines.filter((l) => l.split(/\s+/).length <= 2).length;
  const highFragmentation = lines.length >= 25 && tinyLines / lines.length > 0.72;
  const cleanFormattingAndVerbs = weakPhraseMatches.length <= 2 && !highFragmentation;

  return {
    sectionsDetected,
    hygieneChecks: [
      {
        id: "contact_links",
        label: "Contact & Portfolio Links",
        passed: hasEmail && hasProfileLink,
        detail:
          hasEmail && hasProfileLink
            ? "Email and GitHub/LinkedIn/portfolio URL detected."
            : "Include both a clear email address and clickable GitHub/LinkedIn links.",
      },
      {
        id: "quantified_impact",
        label: "Quantified Impact & Metrics",
        passed: metricMatches.length >= 2,
        detail:
          metricMatches.length >= 2
            ? `Found ${metricMatches.length} quantified metrics (%, latency, scale, etc.).`
            : "Add measurable outcomes (e.g., 'reduced latency by 35%' or 'served 2k+ requests').",
      },
      {
        id: "core_sections",
        label: "Standard ATS Sections",
        passed: hasSections,
        detail: hasSections
          ? "Education, Skills, and Experience/Projects headings are present."
          : "Use standard headings: Education, Skills, Experience, and Projects.",
      },
      {
        id: "length_balance",
        label: "One-Page Word Balance",
        passed: goodLength,
        detail: goodLength
          ? `Good density (${wordCount} words — ideal 1-page range).`
          : wordCount < 180
          ? `Too brief (${wordCount} words). Expand project impact and technical stack details.`
          : `Long resume (${wordCount} words). Trim older bullets to stay crisp and scannable.`,
      },
      {
        id: "verbs_parsability",
        label: "Action Verbs & Layout Parsability",
        passed: cleanFormattingAndVerbs,
        detail: cleanFormattingAndVerbs
          ? "Clean single-flow text extraction with strong action-oriented phrasing."
          : highFragmentation
          ? "Extracted text appears heavily fragmented (often caused by multi-column tables/text boxes). Use a clean single-column layout."
          : `Found ${weakPhraseMatches.length} passive phrases ("worked on", "responsible for"). Replace with strong action verbs (Built, Engineered, Automated).`,
      },
    ],
  };
}

function extractRealBulletLines(resumeText: string): string[] {
  const candidates = resumeText
    .split(/\r?\n|•|▪|◦/)
    .map((line) => line.replace(/^[-*–—\s]+/, "").trim())
    .filter((line) => {
      if (line.length < 32 || line.length > 180) return false;
      if (/@|linkedin\.com|github\.com|http/i.test(line) && line.split(/\s+/).length < 7) return false;
      return /\s/.test(line);
    });

  // Prefer lines with passive wording or missing numeric metrics for improvement suggestions
  return candidates
    .sort((a, b) => {
      const aWeak = /\b(?:worked on|responsible for|helped|built a|created a|made)\b/i.test(a) ? 2 : 0;
      const bWeak = /\b(?:worked on|responsible for|helped|built a|created a|made)\b/i.test(b) ? 2 : 0;
      const aNoNum = /\d/.test(a) ? 0 : 1;
      const bNoNum = /\d/.test(b) ? 0 : 1;
      return bWeak + bNoNum - (aWeak + aNoNum);
    })
    .slice(0, 2);
}

function buildDeterministicRewrites(
  missingKeywords: string[],
  jobTitle: string,
  resumeText: string
): ResumeAtsAnalysisResult["bulletRewrites"] {
  const realLines = extractRealBulletLines(resumeText);
  const topMissing = missingKeywords.slice(0, 3);
  const rewrites: ResumeAtsAnalysisResult["bulletRewrites"] = [];

  if (realLines[0]) {
    const cleanedLine = realLines[0].replace(/\.$/, "");
    rewrites.push({
      section: "From Your Resume",
      original: realLines[0],
      improved:
        topMissing.length > 0
          ? `Engineered ${cleanedLine.charAt(0).toLowerCase() + cleanedLine.slice(1)} incorporating ${topMissing.slice(0, 2).join(" & ")}, achieving [X%] faster execution across [N+] users.`
          : `Engineered and optimized ${cleanedLine.charAt(0).toLowerCase() + cleanedLine.slice(1)}, delivering measurable [X%] latency/throughput improvement.`,
      reason: `Upgrades your actual resume line with a strong engineering verb, ${topMissing.length > 0 ? `missing keywords (${topMissing.slice(0, 2).join(", ")}), ` : ""}and quantified impact placeholders.`,
    });
  } else if (topMissing.length > 0) {
    rewrites.push({
      section: "Projects / Experience",
      original: "Built a web application using modern technologies for my college project.",
      improved: `Engineered a full-stack application using ${topMissing.slice(0, 2).join(" and ")}, improving response latency by [X%] across [N+] requests.`,
      reason: `Replaces generic phrasing with an action verb, metric placeholders, and target keywords (${topMissing.slice(0, 2).join(", ")}).`,
    });
  }

  if (realLines[1]) {
    const cleanedSecond = realLines[1].replace(/\.$/, "");
    rewrites.push({
      section: "Impact & Ownership",
      original: realLines[1],
      improved: `Designed, tested, and shipped ${cleanedSecond.charAt(0).toLowerCase() + cleanedSecond.slice(1)} aligned with ${jobTitle} reliability and scale benchmarks ([N+] test cases / [X%] uptime).`,
      reason: "Highlights ownership, verification rigor, and concrete scope expected by ATS and hiring managers.",
    });
  } else {
    rewrites.push({
      section: "Experience / Teamwork",
      original: "Worked with team members to test and deploy backend features.",
      improved: `Collaborated across engineering and product teams to build, test, and ship ${jobTitle}-aligned features with automated checks and clean documentation.`,
      reason: "Replaces passive phrasing ('Worked with') with ownership and engineering rigor expected by ATS and recruiters.",
    });
  }

  return rewrites;
}

/**
 * Analyzes an uploaded resume against a target opportunity for ATS keyword match,
 * formatting hygiene, and AI-tailored bullet rewrites.
 */
export async function analyzeResumeAts(params: {
  userId: string;
  opportunity: {
    id: string;
    title: string;
    org: string;
    description: string;
    requiredSkills: string[];
    preferredSkills: string[];
  };
  resumeMeta: StoredResumePayload;
  resumeText: string;
  wordCount: number;
  extractor: "pdf" | "docx" | "text";
  mode?: "fast" | "full";
  forceRefresh?: boolean;
}): Promise<ResumeAtsAnalysisResult> {
  const {
    userId,
    opportunity,
    resumeMeta,
    resumeText,
    wordCount,
    extractor,
    mode = "full",
    forceRefresh = false,
  } = params;
  const cacheKey = `v3:${userId}:${opportunity.id}:${resumeMeta.uploadedAt || resumeMeta.fileName}`;

  if (!forceRefresh) {
    const cached = ATS_CACHE.get(cacheKey);
    if (cached && cached.expiresAt > Date.now() && (mode === "fast" || cached.result.poweredBy === "groq")) {
      return cached.result;
    }
  }

  const normalizedTokens = buildNormalizedResumeTokens(resumeText);
  const matchedKeywords: string[] = [];
  const missingRequiredKeywords: string[] = [];
  const missingPreferredKeywords: string[] = [];

  for (const skill of opportunity.requiredSkills) {
    if (resumeTextContainsSkill(resumeText, normalizedTokens, skill)) {
      matchedKeywords.push(skill);
    } else {
      missingRequiredKeywords.push(skill);
    }
  }

  for (const skill of opportunity.preferredSkills) {
    if (resumeTextContainsSkill(resumeText, normalizedTokens, skill)) {
      if (!matchedKeywords.some((m) => normalizeSkillKey(m) === normalizeSkillKey(skill))) {
        matchedKeywords.push(skill);
      }
    } else {
      missingPreferredKeywords.push(skill);
    }
  }

  const reqTotal = opportunity.requiredSkills.length;
  const prefTotal = opportunity.preferredSkills.length;
  const reqMatched = reqTotal - missingRequiredKeywords.length;
  const prefMatched = prefTotal - missingPreferredKeywords.length;

  const weightedTotal = reqTotal * 2 + prefTotal;
  const weightedMatched = reqMatched * 2 + prefMatched;
  const keywordMatchRate = weightedTotal > 0 ? Math.round((weightedMatched / weightedTotal) * 100) : 70;

  const { hygieneChecks, sectionsDetected } = runHygieneChecks(resumeText, wordCount);
  const passedHygiene = hygieneChecks.filter((c) => c.passed).length;
  const hygieneScore = Math.round((passedHygiene / hygieneChecks.length) * 30);
  const atsScore = Math.min(100, Math.max(0, Math.round(keywordMatchRate * 0.7 + hygieneScore)));

  const summary =
    keywordMatchRate >= 75
      ? `Your resume covers ${keywordMatchRate}% of weighted role keywords for ${opportunity.title} at ${opportunity.org}. Focus on tightening quantified impact bullets.`
      : `Your resume currently matches ${keywordMatchRate}% of weighted keywords for ${opportunity.title} at ${opportunity.org}. Add proof-backed required keywords to Projects/Experience to boost ATS ranking.`;

  const bulletRewrites = buildDeterministicRewrites(
    [...missingRequiredKeywords, ...missingPreferredKeywords],
    opportunity.title,
    resumeText
  );
  const keywordPlacements: ResumeAtsAnalysisResult["keywordPlacements"] = [
    ...missingRequiredKeywords.slice(0, 4).map((kw) => ({
      keyword: kw,
      action: "learn_first" as const,
      suggestion: `Only add "${kw}" to your resume after building or contributing to a concrete project/task using it.`,
    })),
    ...missingPreferredKeywords.slice(0, 2).map((kw) => ({
      keyword: kw,
      action: "learn_first" as const,
      suggestion: `Bonus keyword for ${opportunity.title}: showcase "${kw}" in a project bullet if you have hands-on experience.`,
    })),
  ];
  const roleSpecificTips = [
    missingRequiredKeywords.length > 0
      ? `Weave ${missingRequiredKeywords.slice(0, 4).join(", ")} naturally into your Projects or Experience bullets where you have hands-on work.`
      : "All core required keywords are present—prioritize putting your strongest matching project near the top.",
    "Lead every bullet with a strong action verb (Built, Optimized, Designed, Automated) and end with a measurable result.",
    "Ensure your resume uses plain single-column text formatting so ATS parsers read all headings cleanly.",
  ];

  const deterministicResult: ResumeAtsAnalysisResult = {
    atsScore,
    poweredBy: "deterministic",
    resumeMeta: {
      fileName: resumeMeta.fileName,
      uploadedAt: resumeMeta.uploadedAt,
      wordCount,
      extractor,
    },
    keywordMatchRate,
    matchedKeywords,
    missingRequiredKeywords,
    missingPreferredKeywords,
    sectionsDetected,
    hygieneChecks,
    summary,
    bulletRewrites,
    keywordPlacements,
    roleSpecificTips,
  };

  if (mode === "fast") {
    return deterministicResult;
  }

  const inflightKey = forceRefresh ? `${cacheKey}::refresh` : cacheKey;
  const existingInflight = ATS_INFLIGHT.get(inflightKey);
  if (existingInflight) {
    return existingInflight;
  }

  const aiPromise = (async (): Promise<ResumeAtsAnalysisResult> => {
    let aiPoweredBy: "groq" | "deterministic" = "deterministic";
    let aiSummary = summary;
    let aiRewrites = bulletRewrites;
    let aiPlacements = keywordPlacements;
    let aiTips = roleSpecificTips;

    const cleanJobDesc = (opportunity.description || "")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 2400);

    try {
      const systemPrompt = `You are a sharp, honest senior technical recruiter and ATS optimization coach.
Compare the candidate's resume text against the target job and return ONLY valid JSON:
{
  "summary": string (2 concise sentences assessing real ATS fit and #1 priority),
  "bulletRewrites": [
    {
      "section": string,
      "original": string (quote an actual weak/generic line from the resume),
      "improved": string (stronger ATS-optimized rewrite with action verb & truthful keywords; use [X%] or [N+] if metric is absent),
      "reason": string (1 short sentence explaining why this works)
    }
  ] (2 to 3 items),
  "keywordPlacements": [
    {
      "keyword": string,
      "action": "add_to_existing" | "learn_first",
      "suggestion": string (exact resume project/experience if truthful, else advise gaining proof first)
    }
  ] (up to 5 items for missing keywords),
  "roleSpecificTips": string[] (3 concrete edits referencing actual resume sections)
}`;

      const userPrompt = `TARGET ROLE: ${opportunity.title} at ${opportunity.org}
REQUIRED: ${opportunity.requiredSkills.join(", ") || "None"} | PREFERRED: ${opportunity.preferredSkills.join(", ") || "None"}
MATCHED: ${matchedKeywords.join(", ") || "None"}
MISSING REQUIRED: ${missingRequiredKeywords.join(", ") || "None"}
MISSING PREFERRED: ${missingPreferredKeywords.join(", ") || "None"}
JOB DESCRIPTION: ${cleanJobDesc || "No detailed description."}
RESUME TEXT (${wordCount} words): ${resumeText.slice(0, 2800)}`;

      const raw = await callGroqJson(systemPrompt, userPrompt, { maxTokens: 1150 });
      if (raw) {
        const parsed = GroqAtsSchema.safeParse(JSON.parse(raw));
        if (parsed.success) {
          aiPoweredBy = "groq";
          if (parsed.data.summary.trim()) aiSummary = parsed.data.summary.trim();
          if (parsed.data.bulletRewrites.length > 0) aiRewrites = parsed.data.bulletRewrites.slice(0, 3);
          if (parsed.data.keywordPlacements.length > 0) aiPlacements = parsed.data.keywordPlacements.slice(0, 5);
          if (parsed.data.roleSpecificTips.length > 0) aiTips = parsed.data.roleSpecificTips.slice(0, 4);
        }
      }
    } catch (err: unknown) {
      console.warn("[ResumeAtsAnalyzer] Groq fallback used:", err instanceof Error ? err.message : err);
    }

    const result: ResumeAtsAnalysisResult = {
      ...deterministicResult,
      poweredBy: aiPoweredBy,
      summary: aiSummary,
      bulletRewrites: aiRewrites,
      keywordPlacements: aiPlacements,
      roleSpecificTips: aiTips,
    };

    ATS_CACHE.set(cacheKey, {
      expiresAt: Date.now() + (result.poweredBy === "groq" ? ATS_CACHE_TTL_MS : ATS_FALLBACK_TTL_MS),
      result,
    });

    return result;
  })().finally(() => {
    if (ATS_INFLIGHT.get(inflightKey) === aiPromise) {
      ATS_INFLIGHT.delete(inflightKey);
    }
  });

  ATS_INFLIGHT.set(inflightKey, aiPromise);
  return aiPromise;
}
