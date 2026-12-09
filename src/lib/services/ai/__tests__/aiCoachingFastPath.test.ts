import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  analyzeSkillGapWithGroq,
  extractDeterministicSkillsFromText,
} from "../skillGapAnalyzer.ts";
import { analyzeResumeAts } from "../resumeAtsAnalyzer.ts";
import {
  generateInterviewPrepWithGroq,
  evaluateInterviewAnswerWithGroq,
} from "../interviewPrepService.ts";
import type { OpportunityMatchResult } from "../../matching/matchingService.ts";
import type { GroqFitStudentContext } from "../groqFitAnalyzer.ts";

describe("AI Coaching Fast Path & Functional Fixes", () => {
  const sampleStudent: GroqFitStudentContext = {
    userId: "usr_test_fast",
    college: "NIT Test",
    degree: "B.Tech",
    branch: "Computer Science",
    graduationYear: 2026,
    cgpa: 8.7,
    skills: ["React", "TypeScript", "SQL"],
    targetRoles: ["Full Stack Engineer"],
    projects: [
      {
        title: "PulseAPI Gateway",
        technologies: ["Node.js", "PostgreSQL"],
        description: "Built rate-limiting API gateway with Redis caching.",
      },
    ],
    experience: [
      {
        title: "Software Engineering Intern",
        company: "Acme Corp",
        description: "Reduced checkout latency by 35% across 2k+ daily requests.",
      },
    ],
    resumeText: `Alex Doe
alex@example.com | https://github.com/alexdoe | https://linkedin.com/in/alexdoe
Education
B.Tech Computer Science, CGPA 8.7
Skills
React, TypeScript, Node.js, Docker, SQL
Experience
Software Engineering Intern at Acme Corp
- Built payment microservices with Docker and Redis caching, cutting API latency by 35% for 2k+ daily users.
Projects
- PulseAPI Gateway: Worked on backend routes with Node.js and PostgreSQL.`,
    resumeUpdatedAt: "2026-12-09T00:00:00Z",
  };

  const baseMatch: OpportunityMatchResult = {
    opportunityId: "opp_fast_1",
    title: "Full Stack Software Engineer",
    company: "Stripe",
    category: "Jobs",
    location: "Bengaluru",
    workplaceType: "hybrid",
    overallScore: 70,
    matchBand: "MODERATE_MATCH",
    bagabilityTier: "STRONG_MATCH",
    isEligible: true,
    hardEligibility: {
      isFullyEligible: true,
      eligibilityScore: 100,
      ineligibilityReasons: [],
    },
    breakdown: {
      skillsScore: 28,
      roleInterestScore: 22,
      academicFitScore: 12,
      preferencesScore: 12,
    },
    skillAnalysis: {
      matchedRequiredSkills: ["React", "TypeScript"],
      missingRequiredSkills: [],
      matchedPreferredSkills: [],
      skillsScore: 28,
    },
    reasons: ["Strong match on TypeScript and React."],
    url: "https://example.com/job",
    deadline: null,
  };

  it("extracts JD skills deterministically and flags missing skills found in uploaded resume", async () => {
    const extracted = extractDeterministicSkillsFromText(
      "Build APIs with Python, Docker, GraphQL, and PostgreSQL using CI/CD pipelines."
    );
    assert.ok(extracted.includes("Python"));
    assert.ok(extracted.includes("Docker"));
    assert.ok(extracted.includes("GraphQL"));
    assert.ok(extracted.includes("PostgreSQL"));

    const res = await analyzeSkillGapWithGroq(
      baseMatch,
      sampleStudent,
      {
        id: "opp_fast_1",
        title: "Full Stack Software Engineer",
        employer: "Stripe",
        description:
          "Required: TypeScript, React, Docker, GraphQL, and automated testing in CI/CD pipelines.",
        skills: ["TypeScript", "React"],
        requiredSkills: ["TypeScript", "React", "Docker", "GraphQL"],
        preferredSkills: ["Kubernetes"],
      },
      { mode: "fast" }
    );

    assert.ok(res.skillAnalysis.missingRequiredSkills.includes("Docker"));
    assert.ok(res.skillAnalysis.missingRequiredSkills.includes("GraphQL"));
    // Docker is missing from profile skills list but present in uploaded resumeText
    assert.ok(res.resumeDetectedSkills.includes("Docker"));
  });

  it("detects % metrics (fixed %\b bug), sections, and quotes real resume bullets in fast ATS mode", async () => {
    const ats = await analyzeResumeAts({
      userId: sampleStudent.userId,
      opportunity: {
        id: "opp_fast_1",
        title: "Full Stack Software Engineer",
        org: "Stripe",
        description: "Build React and Docker microservices with GraphQL.",
        requiredSkills: ["React", "TypeScript", "Docker", "GraphQL"],
        preferredSkills: ["Kubernetes"],
      },
      resumeMeta: {
        fileName: "alex_resume.pdf",
        uploadedAt: "2026-12-09T00:00:00Z",
        dataUrl: "",
      },
      resumeText: sampleStudent.resumeText || "",
      wordCount: 220,
      extractor: "pdf",
      mode: "fast",
    });

    const metricCheck = ats.hygieneChecks.find((c) => c.id === "quantified_impact");
    assert.ok(metricCheck?.passed, `Expected quantified_impact to pass, got: ${metricCheck?.detail}`);
    assert.ok(ats.sectionsDetected.some((s) => s.key === "education" && s.present));
    assert.ok(ats.sectionsDetected.some((s) => s.key === "skills" && s.present));
    assert.ok(ats.matchedKeywords.includes("Docker"));
    assert.ok(ats.missingRequiredKeywords.includes("GraphQL"));
    assert.ok(
      ats.bulletRewrites.some(
        (b) =>
          b.original.includes("PulseAPI Gateway") ||
          b.original.includes("payment microservices")
      ),
      "Deterministic bullet rewrites should quote actual lines from the resume"
    );
  });

  it("builds a 9-question role- and project-tailored starter kit immediately in fast interview prep mode", async () => {
    const kit = await generateInterviewPrepWithGroq(
      sampleStudent,
      {
        id: "opp_fast_1",
        title: "Full Stack Software Engineer",
        employer: "Stripe",
        description: "Require React, TypeScript, and GraphQL.",
        skills: ["React", "TypeScript", "GraphQL"],
        requiredSkills: ["React", "TypeScript", "GraphQL"],
      },
      { mode: "fast" }
    );

    assert.strictEqual(kit.questions.length, 9);
    assert.strictEqual(kit.questions.filter((q) => q.category === "technical").length, 3);
    assert.strictEqual(kit.questions.filter((q) => q.category === "project_deep_dive").length, 3);
    assert.strictEqual(kit.questions.filter((q) => q.category === "behavioral").length, 3);
    assert.ok(
      kit.questions.some((q) => q.question.includes("GraphQL")),
      "Should tailor technical gap question toward missing role skill GraphQL"
    );
    assert.ok(
      kit.questions.some((q) => q.question.includes("PulseAPI Gateway")),
      "Should reference student's real project title"
    );
  });

  it("grades 'i dont know' honestly with 1/10, empty fake praise, rubric, and a complete personalized model answer", async () => {
    const prevKey = process.env.GROQ_API_KEY;
    delete process.env.GROQ_API_KEY;
    try {
      const evaluation = await evaluateInterviewAnswerWithGroq({
        question: "Describe a situation where you met a tight deadline and ensured quality.",
        category: "behavioral",
        userAnswer: "i dont know",
        whyAsked: "Evaluates teamwork, prioritization, and quality rigor",
        talkingPoints: ["Situation & constraint", "How you prioritized tasks", "Verified outcome"],
        opp: {
          id: "opp_fast_1",
          title: "Embedded Software Engineer Intern",
          employer: "Pretlist",
          description: "Embedded firmware in C/C++",
          skills: ["C", "C++"],
        },
        student: sampleStudent,
      });

      assert.strictEqual(evaluation.score, 1);
      assert.strictEqual(evaluation.strengths.length, 0);
      assert.strictEqual(evaluation.rubric?.clarity, 1);
      assert.ok((evaluation.missingPoints?.length || 0) >= 2);
      assert.ok(evaluation.verdict && evaluation.verdict.length > 20);
      assert.ok(
        !evaluation.improvedAnswer.toLowerCase().startsWith("i dont know") &&
          evaluation.improvedAnswer.length > 100,
        "Model answer should never echo 'i dont know' back"
      );
      assert.ok(evaluation.followUpQuestion && evaluation.followUpQuestion.length > 10);
    } finally {
      if (prevKey !== undefined) process.env.GROQ_API_KEY = prevKey;
    }
  });
});
