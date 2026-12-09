import { z } from "zod";
import type { GroqFitStudentContext, GroqFitOpportunityContext } from "./groqFitAnalyzer";
import { callSharedGroqJson } from "./groqClient";
import { extractDeterministicSkillsFromText, normalizeSkillKey } from "./skillGapAnalyzer";

const InterviewQuestionSchema = z.object({
  id: z.string(),
  category: z.enum(["technical", "project_deep_dive", "behavioral"]),
  difficulty: z.enum(["easy", "medium", "hard"]).default("medium"),
  question: z.string(),
  whyAsked: z.string(),
  talkingPoints: z.array(z.string()).default([]),
  sampleOutline: z.string(),
});

const SingleBatchPrepSchema = z.object({
  focusTopics: z.array(z.string()).default([]),
  questions: z.array(InterviewQuestionSchema).default([]),
});

const RubricBreakdownSchema = z.object({
  clarity: z.coerce.number().optional().default(5),
  technicalDepth: z.coerce.number().optional().default(5),
  specificity: z.coerce.number().optional().default(5),
});

const GroqAnswerEvaluationSchema = z.object({
  score: z.coerce.number().optional().default(1),
  verdict: z.string().nullish().transform((v) => (v ?? "").trim()),
  rubric: RubricBreakdownSchema.nullish(),
  strengths: z.array(z.string()).nullish().transform((v) => (v ?? []).filter((s) => s.trim().length > 0)),
  missingPoints: z.array(z.string()).nullish().transform((v) => (v ?? []).filter((s) => s.trim().length > 0)),
  improvements: z.array(z.string()).nullish().transform((v) => (v ?? []).filter((s) => s.trim().length > 0)),
  improvedAnswer: z.string().nullish().transform((v) => (v ?? "").trim()),
  followUpQuestion: z.string().nullish().transform((v) => (v ?? "").trim()),
});

export type InterviewQuestionCategory = "technical" | "project_deep_dive" | "behavioral";

export interface InterviewQuestionItem {
  id: string;
  category: InterviewQuestionCategory;
  difficulty: "easy" | "medium" | "hard";
  question: string;
  whyAsked: string;
  talkingPoints: string[];
  sampleOutline: string;
}

export interface InterviewPrepKit {
  opportunityId: string;
  title: string;
  employer: string;
  poweredBy: "groq" | "deterministic";
  focusTopics: string[];
  questions: InterviewQuestionItem[];
}

export interface InterviewAnswerEvaluation {
  score: number;
  verdict?: string;
  rubric?: {
    clarity: number;
    technicalDepth: number;
    specificity: number;
  };
  strengths: string[];
  missingPoints?: string[];
  improvements: string[];
  improvedAnswer: string;
  followUpQuestion?: string;
  poweredBy: "groq" | "deterministic";
}

const globalForPrep = globalThis as unknown as {
  __clPrepCache?: Map<string, { expiresAt: number; kit: InterviewPrepKit }>;
  __clPrepInflight?: Map<string, Promise<InterviewPrepKit>>;
};

const PREP_CACHE =
  globalForPrep.__clPrepCache ??
  (globalForPrep.__clPrepCache = new Map<string, { expiresAt: number; kit: InterviewPrepKit }>());
const PREP_INFLIGHT =
  globalForPrep.__clPrepInflight ??
  (globalForPrep.__clPrepInflight = new Map<string, Promise<InterviewPrepKit>>());
const PREP_CACHE_TTL_MS = 60 * 60 * 1000;
const PREP_FALLBACK_TTL_MS = 15 * 1000;

function extractRoleSignals(student: GroqFitStudentContext, opp: GroqFitOpportunityContext, cleanDesc: string) {
  const roleSkills = Array.from(
    new Set([
      ...(opp.requiredSkills || []),
      ...(opp.skills || []),
      ...extractDeterministicSkillsFromText(`${opp.title} ${cleanDesc}`),
    ])
  ).slice(0, 10);

  const studentSkillKeys = new Set([
    ...student.skills.map(normalizeSkillKey),
    ...student.projects.flatMap((p) => (p.technologies || []).map(normalizeSkillKey)),
  ]);

  const matched = roleSkills.filter((s) => studentSkillKeys.has(normalizeSkillKey(s)));
  const missing = roleSkills.filter((s) => !studentSkillKeys.has(normalizeSkillKey(s)));
  return { roleSkills, matched, missing };
}

function buildDeterministicPrepKit(
  student: GroqFitStudentContext,
  opp: GroqFitOpportunityContext,
  cleanDesc = ""
): InterviewPrepKit {
  const { roleSkills, matched, missing } = extractRoleSignals(student, opp, cleanDesc);
  const effectiveSkills = roleSkills.length > 0 ? roleSkills : student.skills.slice(0, 5);
  const topMatched = matched[0] || effectiveSkills[0] || opp.title;
  const secondSkill = matched[1] || effectiveSkills[1] || "system reliability";
  const topMissing = missing[0] || effectiveSkills[2] || "production scaling";
  const proj1 = student.projects[0]?.title || "your flagship project";
  const proj2 = student.projects[1]?.title || student.projects[0]?.title || "a recent technical build";
  const exp1 = student.experience[0];

  const focusTopics =
    effectiveSkills.length > 0
      ? [...effectiveSkills.slice(0, 4), "Architecture & Debugging", "STAR Behavioral"]
      : [opp.title, "Problem Solving", "Project Architecture", "Behavioral & Team Collaboration"];

  const technicalPrompts: InterviewQuestionItem[] = [
    {
      id: "fast_tech_1",
      category: "technical",
      difficulty: "medium",
      question: `How would you design a core workflow for ${opp.title} at ${opp.employer} using ${topMatched} and ${secondSkill}? Walk through data flow, error handling, and validation.`,
      whyAsked: `Verifies hands-on system judgment in ${topMatched} aligned with ${opp.employer}'s stack.`,
      talkingPoints: [
        "State input/output contracts and edge cases before coding",
        `Explain specific trade-offs you made when choosing ${topMatched}`,
        "Detail how you'd monitor failures and test critical paths",
      ],
      sampleOutline:
        "1. Clarify constraints & traffic assumptions. 2. Outline API/data model. 3. Address failure & retry edge cases. 4. Explain unit/integration test coverage.",
    },
    {
      id: "fast_tech_2",
      category: "technical",
      difficulty: "hard",
      question: missing[0]
        ? `This role involves ${topMissing}, which isn't listed as a core skill on your profile yet. How does ${topMissing} fit into modern ${opp.title} stacks, and how do your concepts from ${topMatched} transfer?`
        : `How would you diagnose and fix a high-latency database or API bottleneck in ${topMatched} + ${secondSkill}?`,
      whyAsked: missing[0]
        ? `Tests honesty, learning velocity, and foundational transfer toward ${topMissing}.`
        : "Evaluates real debugging methodology and performance profiling.",
      talkingPoints: [
        missing[0]
          ? `Be upfront about hands-on level while showing accurate mental models of ${topMissing}`
          : "Measure p95 latency / query plan BEFORE guessing optimizations",
        "Connect core engineering fundamentals (caching, indexing, async work)",
        "End with how you verify the fix safely without regressions",
      ],
      sampleOutline:
        "1. Define the problem cleanly. 2. Bridge from fundamentals you've used in production/projects. 3. Describe step-by-step verification.",
    },
    {
      id: "fast_tech_3",
      category: "technical",
      difficulty: "easy",
      question: `What automated testing, security checks, and clean-code practices do you apply before merging code for a ${opp.title} feature?`,
      whyAsked: "Checks production readiness, authentication/data awareness, and engineering rigor.",
      talkingPoints: [
        "Cover unit + integration + edge-case input validation",
        "Mention auth/authorization scoping so user data never leaks",
        "Keep feedback short, concrete, and tool-specific",
      ],
      sampleOutline:
        "Testing pyramid -> Input validation & auth boundary checks -> CI linting/typechecks -> Post-deploy verification.",
    },
  ];

  const projectPrompts: InterviewQuestionItem[] = [
    {
      id: "fast_proj_1",
      category: "project_deep_dive",
      difficulty: "hard",
      question: `Tell me about ${proj1}. What was the hardest architectural decision or trade-off you made, and what alternative did you reject?`,
      whyAsked: "Tests real ownership and depth beyond surface-level tutorials.",
      talkingPoints: [
        `Name exact stack/modules in ${proj1} (${(student.projects[0]?.technologies || []).slice(0, 3).join(", ") || topMatched})`,
        "Explain Option A vs Option B honestly (speed vs complexity/cost)",
        "Cite measurable results, bug fixes, or user validation",
      ],
      sampleOutline:
        "Problem context -> Two options considered -> Chosen trade-off & why -> Real outcome and one thing you'd improve today.",
    },
    {
      id: "fast_proj_2",
      category: "project_deep_dive",
      difficulty: "medium",
      question: exp1
        ? `During your ${exp1.title} role at ${exp1.company}, tell me about a bug or performance challenge that surprised you in practice.`
        : `In ${proj2}, how would you scale it from a single user demo to handle 100x concurrent traffic cleanly?`,
      whyAsked: exp1
        ? "Probes practical debugging and learning from real team/internship engineering."
        : "Tests caching, indexing, concurrency, and failure bottlenecks on your own project.",
      talkingPoints: [
        "Identify the exact bottleneck first (DB query, memory, network round-trips)",
        "Walk through concrete changes (caching, batching, indexing, async queues)",
        "Discuss failure modes introduced by scaling",
      ],
      sampleOutline:
        "Baseline behavior -> First bottleneck -> Concrete architectural fix -> How you measure success.",
    },
    {
      id: "fast_proj_3",
      category: "project_deep_dive",
      difficulty: "medium",
      question: `If you joined ${opp.employer} next week, which part of ${proj1} best prepares you to ship ${opp.title} work quickly?`,
      whyAsked: "Evaluates how effectively you map past work directly to employer impact.",
      talkingPoints: [
        `Pick 1-2 specific capabilities from ${proj1} matching ${opp.employer}'s role`,
        "Contrast solo project constraints with team production code",
        "Close with what you're excited to learn on the team",
      ],
      sampleOutline:
        "Specific project parallel -> Engineering habit you built -> Direct application to this team.",
    },
  ];

  const behavioralPrompts: InterviewQuestionItem[] = [
    {
      id: "fast_beh_1",
      category: "behavioral",
      difficulty: "easy",
      question: `Why ${opp.employer}, and why the ${opp.title} role right now?`,
      whyAsked: "Assesses genuine motivation, product curiosity, and role alignment.",
      talkingPoints: [
        `Mention 1 concrete thing about ${opp.employer}'s engineering/product`,
        "Connect your background/projects naturally to this domain",
        "Avoid generic flattery—be specific about what you want to build",
      ],
      sampleOutline:
        "What drew me to the company -> Proof from my projects/stack -> How I want to contribute in months 1-3.",
    },
    {
      id: "fast_beh_2",
      category: "behavioral",
      difficulty: "medium",
      question: "Tell me about a time you had to learn an unfamiliar tool or debug a blocker quickly under a tight deadline.",
      whyAsked: "Measures learning agility, persistence, and calm execution under pressure.",
      talkingPoints: [
        "Use strict STAR structure with 60% focus on YOUR Action",
        "Explain how you broke down documentation/repros systematically",
        "Quantify or clearly describe the resolved outcome",
      ],
      sampleOutline: "Situation & deadline -> Blocker diagnosed -> Fast focused steps taken -> Outcome & habit gained.",
    },
    {
      id: "fast_beh_3",
      category: "behavioral",
      difficulty: "medium",
      question: "Describe a technical disagreement with a teammate or mentor feedback that changed how you approached a feature.",
      whyAsked: "Tests collaboration, ego-free engineering, and communication clarity.",
      talkingPoints: [
        "Frame both sides fairly without blaming teammates",
        "Focus on objective evidence/metrics that settled the decision",
        "Highlight what changed in your future code reviews or design docs",
      ],
      sampleOutline: "Context -> Differing viewpoints -> Objective test/data used -> Agreed solution & takeaway.",
    },
  ];

  return {
    opportunityId: opp.id,
    title: opp.title,
    employer: opp.employer,
    poweredBy: "deterministic",
    focusTopics,
    questions: [...technicalPrompts, ...projectPrompts, ...behavioralPrompts],
  };
}

function buildCompactPrepPrompts(
  student: GroqFitStudentContext,
  opp: GroqFitOpportunityContext,
  cleanDesc: string,
  countPerCategory: number,
  excludeQuestions: string[] = []
) {
  const { roleSkills, matched, missing } = extractRoleSignals(student, opp, cleanDesc);
  const totalCount = countPerCategory * 3;
  const excludeNote =
    excludeQuestions.length > 0
      ? `\nDO NOT repeat or closely paraphrase any of these existing questions:\n- ${excludeQuestions.slice(0, 12).join("\n- ")}`
      : "";

  const systemPrompt = `You are a senior technical interviewer at ${opp.employer}.
Generate EXACTLY ${totalCount} sharp, role-specific interview questions (${countPerCategory} "technical", ${countPerCategory} "project_deep_dive", ${countPerCategory} "behavioral") tailored to THIS candidate and job posting.

Return ONLY valid JSON matching:
{
  "focusTopics": string[] (4-6 concise revision topics combining role skills & missing gaps),
  "questions": [
    {
      "id": string (unique e.g. "tech_1"),
      "category": "technical" | "project_deep_dive" | "behavioral",
      "difficulty": "easy" | "medium" | "hard",
      "question": string,
      "whyAsked": string (1 short sentence),
      "talkingPoints": string[] (2-3 concrete bullet hints),
      "sampleOutline": string (concise 1-2 line answer structure)
    }
  ]
}

Rules:
- Technical questions must test core job skills (especially matched vs missing skills listed below) and realistic debugging/design.
- Project Deep-Dive questions MUST explicitly name and probe the candidate's actual projects/experiences (or realistic portfolio builds if none listed).
- Behavioral questions must follow STAR coaching tailored to ${opp.employer} and ${opp.title}.${excludeNote}`;

  const userPrompt = `CANDIDATE:
- Degree/Branch: ${student.degree || "Unspecified"} / ${student.branch || "Unspecified"} (Grad ${student.graduationYear || "Unspecified"})
- Skills: ${student.skills.slice(0, 22).join(", ") || "None listed"}
- Matched Role Skills: ${matched.join(", ") || "None"} | Key Role Gaps: ${missing.join(", ") || "None"}
- Projects: ${student.projects.length > 0 ? student.projects.slice(0, 4).map((p) => `${p.title} [${p.technologies.join(", ")}]${p.description ? `: ${p.description.replace(/\s+/g, " ").trim().slice(0, 140)}` : ""}`).join("; ") : "None listed"}
- Experience: ${student.experience.length > 0 ? student.experience.slice(0, 3).map((e) => `${e.title} at ${e.company}`).join("; ") : "None listed"}

JOB:
- Title: ${opp.title} at ${opp.employer}
- Key Role Skills: ${roleSkills.join(", ") || "General"}
- Description: ${cleanDesc.slice(0, 2200) || "No detailed description provided."}`;

  return { systemPrompt, userPrompt };
}

/**
 * Generates a role-specific interview preparation kit tailored to the job posting and student profile.
 * - `mode: "fast"` returns a customized 9-question starter kit immediately (<5ms) if Groq cache isn't warm yet.
 * - `mode: "full"` generates 9 rich AI-tailored questions in ONE fast Groq pass (~1.5s) instead of 3 heavy concurrent batches.
 */
export async function generateInterviewPrepWithGroq(
  student: GroqFitStudentContext,
  opp: GroqFitOpportunityContext,
  options?: { mode?: "fast" | "full"; excludeQuestions?: string[]; extraBatch?: boolean }
): Promise<InterviewPrepKit> {
  const mode = options?.mode ?? "full";
  const isExtra = Boolean(options?.extraBatch && options?.excludeQuestions?.length);
  const stamp = student.updatedAt ? String(student.updatedAt) : "v1";
  const cacheKey = `prep_v4::${student.userId}::${opp.id}::${stamp}::${student.projects.length}::${student.skills.length}`;

  if (!isExtra) {
    const cached = PREP_CACHE.get(cacheKey);
    if (cached && cached.expiresAt > Date.now() && (mode === "fast" || cached.kit.poweredBy === "groq")) {
      return cached.kit;
    }
  }

  const cleanDesc = (opp.description || "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 2600);

  const fallback = buildDeterministicPrepKit(student, opp, cleanDesc);
  if (mode === "fast" && !isExtra) {
    return fallback;
  }

  if (!isExtra) {
    const inflight = PREP_INFLIGHT.get(cacheKey);
    if (inflight) {
      return inflight;
    }
  }

  const p = (async (): Promise<InterviewPrepKit> => {
    try {
      const countPerCategory = isExtra ? 2 : 3;
      const { systemPrompt, userPrompt } = buildCompactPrepPrompts(
        student,
        opp,
        cleanDesc,
        countPerCategory,
        options?.excludeQuestions || []
      );
      const content = await callSharedGroqJson(systemPrompt, userPrompt, {
        temperature: 0.25,
        maxTokens: isExtra ? 1200 : 1750,
      });

      if (content) {
        const parsed = SingleBatchPrepSchema.parse(JSON.parse(content));
        if (parsed.questions.length > 0) {
          const suffix = isExtra ? `extra_${Date.now().toString(36)}` : "ai";
          const tech = parsed.questions.filter((q) => q.category === "technical");
          const proj = parsed.questions.filter((q) => q.category === "project_deep_dive");
          const beh = parsed.questions.filter((q) => q.category === "behavioral");

          const normalizeGroup = (arr: InterviewQuestionItem[], cat: InterviewQuestionCategory, fallbackCat: InterviewQuestionItem[]) => {
            const list = arr.length > 0 ? arr : isExtra ? [] : fallbackCat.slice(0, countPerCategory);
            return list.map((q, idx) => ({
              ...q,
              id: `${cat}_${suffix}_${idx + 1}`,
              category: cat,
            }));
          };

          const questions = isExtra
            ? [...normalizeGroup(tech, "technical", []), ...normalizeGroup(proj, "project_deep_dive", []), ...normalizeGroup(beh, "behavioral", [])]
            : [
                ...normalizeGroup(tech, "technical", fallback.questions.filter((q) => q.category === "technical")),
                ...normalizeGroup(proj, "project_deep_dive", fallback.questions.filter((q) => q.category === "project_deep_dive")),
                ...normalizeGroup(beh, "behavioral", fallback.questions.filter((q) => q.category === "behavioral")),
              ];

          const kit: InterviewPrepKit = {
            opportunityId: opp.id,
            title: opp.title,
            employer: opp.employer,
            poweredBy: "groq",
            focusTopics: parsed.focusTopics.length > 0 ? parsed.focusTopics.slice(0, 6) : fallback.focusTopics,
            questions,
          };

          if (!isExtra) {
            PREP_CACHE.set(cacheKey, { expiresAt: Date.now() + PREP_CACHE_TTL_MS, kit });
          }
          return kit;
        }
      }
    } catch (err) {
      console.warn("[interviewPrepService] Groq prep generation failed, using deterministic fallback:", err);
    }

    if (!isExtra) {
      PREP_CACHE.set(cacheKey, { expiresAt: Date.now() + PREP_FALLBACK_TTL_MS, kit: fallback });
    }
    return isExtra ? { ...fallback, questions: [] } : fallback;
  })().finally(() => {
    if (!isExtra && PREP_INFLIGHT.get(cacheKey) === p) {
      PREP_INFLIGHT.delete(cacheKey);
    }
  });

  if (!isExtra) {
    PREP_INFLIGHT.set(cacheKey, p);
  }
  return p;
}

function clampRubricScore(val: number | undefined, fallback: number): number {
  const n = typeof val === "number" && Number.isFinite(val) ? val : fallback;
  return Math.min(10, Math.max(1, Math.round(n)));
}

function isNonAttemptAnswer(trimmed: string): boolean {
  const lower = trimmed.toLowerCase().replace(/[^\w\s']/g, " ").trim();
  const words = lower.split(/\s+/).filter(Boolean);
  if (words.length <= 5) {
    if (
      /^(?:i\s*don'?t\s*know|dont\s*know|idk|no\s*idea|not\s*sure|nothing|skip|pass|n\/?a|test+|asdf+)$/i.test(
        lower
      )
    ) {
      return true;
    }
  }
  return words.length <= 4 && /\b(?:dont know|don't know|idk|no idea)\b/i.test(lower);
}

function buildFallbackModelAnswer(params: {
  question: string;
  category: InterviewQuestionCategory;
  opp: GroqFitOpportunityContext;
  student: GroqFitStudentContext;
  talkingPoints?: string[];
}): string {
  const topProject = params.student.projects[0];
  const topExp = params.student.experience[0];
  const topSkills = params.student.skills.slice(0, 4).join(", ") || "core technical skills";

  if (params.category === "behavioral") {
    const contextName = topExp
      ? `${topExp.title} at ${topExp.company}`
      : topProject
      ? `my ${topProject.title} project`
      : "a recent engineering sprint";
    return `During ${contextName}, our team faced a tight deadline where several tasks blocked each other and reliability was at risk. My goal was to deliver the core workflow without sacrificing test coverage or code stability. I first listed every remaining deliverable by user impact and dependency, deferred non-critical polish items with team agreement, and set up short daily checkpoints plus automated checks on critical paths using ${topSkills}. As a result, we shipped the milestone on time with zero critical bugs in review and clear handoff notes for future iterations.`;
  }

  if (params.category === "project_deep_dive") {
    const projTitle = topProject?.title || "my flagship project";
    const projTech = topProject?.technologies?.slice(0, 3).join(", ") || topSkills;
    return `In ${projTitle}, built using ${projTech}, the key architectural challenge was balancing speed of implementation against data consistency and response latency. I structured the core workflow cleanly with explicit input validation, modular service boundaries, and targeted error handling for external edge cases. After testing under realistic workloads and profiling slow requests, I verified reliability across end-to-end scenarios and documented the exact trade-offs for ${params.opp.title}-style production systems.`;
  }

  return `To approach this for ${params.opp.title} at ${params.opp.employer}, I would first clarify latency, scale, and correctness constraints before designing the workflow around ${topSkills}. Next, I would break the solution into clean components with explicit boundary validation, defensive error handling, and logging/metrics for critical bottlenecks. Finally, I would validate edge cases with targeted unit and integration tests and compare alternative trade-offs (for example caching vs consistency) before shipping.`;
}

/**
 * Evaluates a student's practice interview answer with detailed Groq AI coaching
 * (including rubric scores, missed points, verdict, model answer, and follow-up question).
 */
export async function evaluateInterviewAnswerWithGroq(params: {
  question: string;
  category: InterviewQuestionCategory;
  userAnswer: string;
  whyAsked?: string;
  talkingPoints?: string[];
  opp: GroqFitOpportunityContext;
  student: GroqFitStudentContext;
}): Promise<InterviewAnswerEvaluation> {
  const trimmed = params.userAnswer.trim();
  const nonAttempt = isNonAttemptAnswer(trimmed);
  const roleSkills = Array.from(
    new Set([...(params.opp.requiredSkills || []), ...(params.opp.skills || [])])
  ).slice(0, 10);

  try {
    const systemPrompt = `You are a thorough, honest senior technical interviewer evaluating a candidate's practice response for a real job interview.

Return ONLY valid JSON matching:
{
  "score": number (integer 1-10),
  "verdict": string (2 concise sentences giving an honest assessment of readiness and main takeaway),
  "rubric": {
    "clarity": number (integer 1-10: logical structure, STAR flow, clarity),
    "technicalDepth": number (integer 1-10: accuracy, depth, role/engineering rigor),
    "specificity": number (integer 1-10: concrete examples, tools, trade-offs, measurable impact)
  },
  "strengths": string[] (2-3 concrete strengths quoting details from their answer; return [] if the candidate wrote "I don't know" or gave no real attempt),
  "missingPoints": string[] (2-4 specific talking points, concepts, or STAR parts expected by this question that are missing from their answer),
  "improvements": string[] (2-4 specific, actionable edits telling them exactly what to add or fix next),
  "improvedAnswer": string (REQUIRED: ALWAYS write a complete, natural 5-7 sentence spoken model answer grounded in the candidate's real projects/experience/skills and this exact job — NEVER leave blank or copy "I don't know" back),
  "followUpQuestion": string (1 realistic follow-up question an interviewer would ask next)
}

CRITICAL HONESTY & QUALITY RULES:
- If the candidate writes "I don't know", placeholder text, or has no real substance:
  * Score MUST be 1 or 2, rubric scores MUST be 1-2, strengths MUST be [] (do NOT invent praise!).
  * Clearly explain how to tackle this question and STILL write a complete, detailed model answer in "improvedAnswer" using their actual projects/skills/role so they can learn from it.
- Always include every JSON field. Write natural plain prose inside "improvedAnswer" (no markdown bullets or asterisks).`;

    const projectDetails =
      params.student.projects.length > 0
        ? params.student.projects
            .slice(0, 3)
            .map(
              (p) =>
                `${p.title} [${p.technologies.join(", ") || "No stack listed"}]${
                  p.description ? `: ${p.description.replace(/\s+/g, " ").trim().slice(0, 140)}` : ""
                }`
            )
            .join("; ")
        : "None listed";

    const expDetails =
      params.student.experience.length > 0
        ? params.student.experience
            .slice(0, 2)
            .map(
              (e) =>
                `${e.title} at ${e.company}${
                  e.description ? `: ${e.description.replace(/\s+/g, " ").trim().slice(0, 140)}` : ""
                }`
            )
            .join("; ")
        : "None listed";

    const userPrompt = `TARGET ROLE: ${params.opp.title} at ${params.opp.employer}
ROLE SKILLS: ${roleSkills.join(", ") || "General engineering"}
QUESTION (${params.category}): ${params.question}
WHAT INTERVIEWER IS TESTING: ${params.whyAsked || "Role competence, clarity, and real ownership"}
KEY TALKING POINTS EXPECTED: ${params.talkingPoints?.length ? params.talkingPoints.join(" | ") : "Concrete scenario, personal actions/decisions, trade-offs, and measurable result"}

CANDIDATE BACKGROUND:
- Skills: ${params.student.skills.slice(0, 15).join(", ") || "Unspecified"}
- Projects: ${projectDetails}
- Experience: ${expDetails}

CANDIDATE'S PRACTICE ANSWER:
${trimmed}`;

    const content = await callSharedGroqJson(systemPrompt, userPrompt, {
      temperature: 0.2,
      maxTokens: 1200,
    });
    if (content) {
      const parsed = GroqAnswerEvaluationSchema.parse(JSON.parse(content));
      const score = nonAttempt
        ? Math.min(2, clampRubricScore(parsed.score, 1))
        : clampRubricScore(parsed.score, 5);
      const fallbackModelAnswer = buildFallbackModelAnswer(params);

      return {
        score,
        verdict:
          parsed.verdict ||
          (nonAttempt
            ? "No concrete answer provided yet — study the missed key points and personalized model answer below to practice answering this clearly."
            : score >= 7
            ? `Strong foundation for ${params.opp.title}, with specific ways below to sharpen impact and interviewer confidence.`
            : `Good initial attempt, though interviewers at ${params.opp.employer} will probe deeper on specifics, trade-offs, and measurable outcomes.`),
        rubric: {
          clarity: nonAttempt ? 1 : clampRubricScore(parsed.rubric?.clarity, score),
          technicalDepth: nonAttempt ? 1 : clampRubricScore(parsed.rubric?.technicalDepth, score),
          specificity: nonAttempt ? 1 : clampRubricScore(parsed.rubric?.specificity, score),
        },
        strengths: nonAttempt ? [] : parsed.strengths,
        missingPoints:
          parsed.missingPoints.length > 0
            ? parsed.missingPoints
            : (params.talkingPoints || []).slice(0, 3),
        improvements:
          parsed.improvements.length > 0
            ? parsed.improvements
            : ["Structure your response clearly and back claims with a real project example and metric."],
        improvedAnswer:
          parsed.improvedAnswer && !isNonAttemptAnswer(parsed.improvedAnswer)
            ? parsed.improvedAnswer
            : fallbackModelAnswer,
        followUpQuestion:
          parsed.followUpQuestion ||
          `If you ran into an unexpected setback doing that for ${params.opp.title}, what would you change first?`,
        poweredBy: "groq",
      };
    }
  } catch (err) {
    console.warn("[interviewPrepService] Answer evaluation failed, using deterministic fallback:", err);
  }

  const fallbackModelAnswer = buildFallbackModelAnswer(params);
  if (nonAttempt) {
    return {
      score: 1,
      verdict:
        "You marked that you don't know yet—no real answer content was submitted. Review the expected key points and tailored model answer below, then try rewriting it in your own words.",
      rubric: { clarity: 1, technicalDepth: 1, specificity: 1 },
      strengths: [],
      missingPoints:
        params.talkingPoints && params.talkingPoints.length > 0
          ? params.talkingPoints
          : [
              params.category === "behavioral"
                ? "Specific real scenario (Situation + Task)"
                : "Problem decomposition and core technical mechanism",
              "Concrete actions and technical/prioritization decisions you personally owned",
              "Verified outcome or measurable lesson learned",
            ],
      improvements: [
        "Pick one real college project, hackathon, or coursework deadline and briefly describe the constraint you faced.",
        params.category === "behavioral"
          ? "Use STAR framing (Situation, Task, Action, Result) focusing 60% of the answer on Action."
          : "Explain the core concept step by step, name one trade-off, and describe how you would test it.",
      ],
      improvedAnswer: fallbackModelAnswer,
      followUpQuestion: `What part of ${params.opp.title} skills or your past project best connects to this question?`,
      poweredBy: "deterministic",
    };
  }

  const wordCount = trimmed.split(/\s+/).filter(Boolean).length;
  const hasMetric = /\d+(?:\.\d+)?\s*(?:%|ms|s|x|k|m|users|requests|hours|days)?/i.test(trimmed);
  const hasStarSignal = /\b(?:situation|task|action|result|built|designed|implemented|decided|trade-off|tested|resolved|prioritized)\b/i.test(trimmed);
  const baseScore = wordCount >= 55 ? 6 : wordCount >= 25 ? 5 : 3;
  const score = Math.min(8, baseScore + (hasMetric ? 1 : 0) + (hasStarSignal ? 1 : 0));

  return {
    score,
    verdict:
      wordCount < 25
        ? "Your answer is currently too brief for a real interview—expand it with concrete actions, tools, and an outcome."
        : "Solid draft addressing the core prompt; adding specific metrics and trade-offs will raise interviewer confidence.",
    rubric: {
      clarity: wordCount >= 25 ? 6 : 4,
      technicalDepth: hasStarSignal ? 6 : 4,
      specificity: hasMetric ? 7 : 3,
    },
    strengths: [
      ...(wordCount >= 25 ? ["Addresses the question with sufficient detail to follow your thinking."] : ["Concise direct starting point."]),
      ...(hasStarSignal ? ["Includes concrete engineering/ownership verbs showing your personal actions."] : []),
      ...(hasMetric ? ["Included measurable numbers or scale to anchor your impact."] : []),
    ],
    missingPoints: [
      ...(hasMetric ? [] : ["Quantifiable impact (latency %, bugs prevented, team velocity, or delivery deadline met)"]),
      ...(hasStarSignal
        ? []
        : [
            params.category === "behavioral"
              ? "Explicit STAR progression explaining what YOU decided"
              : "Architectural trade-offs and edge-case verification",
          ]),
    ],
    improvements: [
      ...(hasMetric ? [] : ["Add 1 measurable result or metric (e.g., latency %, test pass rate, hours saved)."]),
      params.category === "behavioral"
        ? "Structure your story clearly with Situation, Task, Action, and Result (STAR) focusing on what YOU decided."
        : "Explicitly compare a trade-off you considered and explain how you tested edge cases.",
    ],
    improvedAnswer: fallbackModelAnswer,
    followUpQuestion: `Walk me through the hardest edge case or trade-off you faced in that scenario for ${params.opp.title}.`,
    poweredBy: "deterministic",
  };
}
