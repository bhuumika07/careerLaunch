import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import {
  MatchingService,
  invalidateRecommendedCache,
} from "../../src/lib/services/matching/matchingService.ts";
import { doesStudentHaveSkill } from "../../src/lib/services/ai/opportunityAiAnalyzer.ts";

interface MockStudentState {
  profile: any;
  opportunities: any[];
  feedback: any[];
}

function createMatchingPrismaMock(state: MockStudentState) {
  return {
    studentProfile: {
      findUnique: async ({ where }: any) => {
        if (where?.userId !== state.profile.userId) return null;
        return { ...state.profile };
      },
    },
    opportunity: {
      findMany: async ({ where }: any = {}) => {
        if (where?.status) {
          return state.opportunities.filter((o) => (o.status || "ACTIVE") === where.status);
        }
        return [...state.opportunities];
      },
    },
    userOpportunityFeedback: {
      findMany: async ({ where }: any = {}) => {
        return state.feedback.filter((f) => f.userId === where?.userId);
      },
    },
  };
}

function futureDeadline(daysAhead: number = 30): string {
  return new Date(Date.now() + daysAhead * 24 * 60 * 60 * 1000).toISOString();
}

describe("Recommended For You Upgrades & Root Cause Fixes", () => {
  const userId = "user-new-student-reco-test";

  beforeEach(() => {
    invalidateRecommendedCache(userId);
  });

  it("1. Normalizes degree punctuation & full names (BTech, Bachelor of Technology) while still rejecting non-technical degrees (BA Literature)", async () => {
    const state: MockStudentState = {
      profile: {
        id: "prof-1",
        userId,
        degree: "BTech",
        major: "Computer Science",
        graduationYear: 2026,
        cgpa: 8.4,
        skills: [
          { skillName: "React", verified: true, skill: { name: "React", category: "technical" } },
          { skillName: "TypeScript", verified: true, skill: { name: "TypeScript", category: "technical" } },
        ],
        interests: [{ targetRole: "Frontend Developer", domain: "engineering", priority: 1 }],
        projects: [],
        experiences: [],
        certifications: [],
        achievements: [],
      },
      opportunities: [
        {
          id: "opp-btech-1",
          title: "Frontend Engineer Intern",
          company: "Vercel Labs",
          domain: "engineering",
          status: "ACTIVE",
          workplaceType: "REMOTE",
          deadline: futureDeadline(25),
          createdAt: new Date().toISOString(),
          requiredSkills: ["React", "TypeScript"],
          preferredSkills: [],
          eligibility: {
            status: "OPEN",
            degrees: ["B.Tech", "M.Tech"],
            graduationYears: ["2026"],
            minCgpa: 7.0,
          },
        },
        {
          id: "opp-any-grad",
          title: "Software Intern",
          company: "Acme Tech",
          domain: "engineering",
          status: "ACTIVE",
          workplaceType: "HYBRID",
          deadline: futureDeadline(20),
          createdAt: new Date().toISOString(),
          requiredSkills: ["React"],
          preferredSkills: [],
          eligibility: {
            status: "OPEN",
            degrees: ["Any Graduate"],
            graduationYears: ["2026"],
          },
        },
      ],
      feedback: [],
    };

    const service = new MatchingService(createMatchingPrismaMock(state) as any);

    // Case A: "BTech" passes "B.Tech"
    const feedBTech = await service.getRecommendedFeed(userId, { limit: 20 });
    assert.equal(feedBTech.items.length, 2);

    // Case B: "Bachelor of Technology" passes "B.Tech"
    state.profile.degree = "Bachelor of Technology";
    invalidateRecommendedCache(userId);
    const feedFullDegree = await service.getRecommendedFeed(userId, { limit: 20 });
    assert.equal(feedFullDegree.items.length, 2);

    // Case C: "BA Literature" still fails "B.Tech" role while passing "Any Graduate"
    state.profile.degree = "BA Literature";
    invalidateRecommendedCache(userId);
    const feedBA = await service.getRecommendedFeed(userId, { limit: 20 });
    assert.equal(feedBA.items.length, 1);
    assert.equal(feedBA.items[0].opportunityId, "opp-any-grad");
    assert.equal(feedBA.diagnostics?.blockedCounts.degree, 1);
  });

  it("2. Generates rich personalized software/AI recommendations for new accounts with null graduationYear and empty targetRoles, using project stacks & demoting off-domain non-tech roles", async () => {
    const state: MockStudentState = {
      profile: {
        id: "prof-new-naman",
        userId,
        degree: "BTech",
        major: "Computer Science",
        graduationYear: null,
        cgpa: null,
        skills: [
          { skillName: "C++", skill: { name: "C++", category: "technical" } },
          { skillName: "Java", skill: { name: "Java", category: "technical" } },
          { skillName: "JavaScript", skill: { name: "JavaScript", category: "technical" } },
          { skillName: "Python", skill: { name: "Python", category: "technical" } },
          { skillName: "HTML", skill: { name: "HTML", category: "technical" } },
          { skillName: "CSS", skill: { name: "CSS", category: "technical" } },
          { skillName: "React", skill: { name: "React", category: "technical" } },
          { skillName: "MongoDB", skill: { name: "MongoDB", category: "technical" } },
          { skillName: "Streamlit", skill: { name: "Streamlit", category: "technical" } },
          { skillName: "Postman", skill: { name: "Postman", category: "technical" } },
          { skillName: "Git", skill: { name: "Git", category: "technical" } },
          { skillName: "PostgreSQL", skill: { name: "PostgreSQL", category: "technical" } },
          { skillName: "LangChain", skill: { name: "LangChain", category: "technical" } },
          { skillName: "Problem-Solving", skill: { name: "Problem-Solving", category: "non-technical" } },
        ],
        interests: [], // User has not manually chosen Target Roles yet
        projects: [
          {
            title: "CareerLaunch",
            description: "Automated job ingestion and AI enrichment platform.",
            technologies: ["Next.js", "React", "TypeScript", "Tailwind CSS", "Node.js", "Groq SDK"],
          },
          {
            title: "Skillway Tracker",
            description: "Full-stack academic platform with FastAPI, PostgreSQL, Socket.io, and Llama 3.3.",
            technologies: ["Next.js", "TypeScript", "Python", "FastAPI", "PostgreSQL", "scikit-learn"],
          },
          {
            title: "Pathfinder Maps",
            description: "Interactive graph algorithms visualizer in React and TypeScript.",
            technologies: ["React", "TypeScript", "Vite"],
          },
        ],
        experiences: [],
        certifications: [
          { name: "Database Management System", issuer: "Infosys", date: "2026" },
          { name: "Programming using C++", issuer: "Infosys", date: "2025" },
        ],
        achievements: [
          "Solved 950+ problems and achieved a contest rating of 1800+ on LeetCode",
          "Achieved a rating of 1172 on Codeforces through competitive programming contests",
        ],
      },
      opportunities: [
        {
          id: "opp-ai-fullstack",
          title: "AI & Full Stack Software Engineer Intern",
          company: "NeuralStack AI",
          domain: "engineering",
          status: "ACTIVE",
          workplaceType: "REMOTE",
          deadline: futureDeadline(28),
          createdAt: new Date().toISOString(),
          // Mirror real db.json rows where requiredSkills is [] and stack lives in description
          requiredSkills: [],
          preferredSkills: [],
          description:
            "Build production LLM workflows using Next.js, TypeScript, FastAPI, PostgreSQL, and LangChain.",
          eligibility: {
            status: "OPEN",
            degrees: ["B.Tech", "M.Tech", "Any Graduate"],
            graduationYears: ["2024", "2025", "2026", "2027"],
          },
        },
        {
          id: "opp-payroll",
          title: "Payroll Accountant",
          company: "FinLedger Corp",
          domain: "business",
          status: "ACTIVE",
          workplaceType: "ONSITE",
          deadline: futureDeadline(20),
          createdAt: new Date().toISOString(),
          requiredSkills: [],
          preferredSkills: [],
          description:
            "Handle monthly payroll disbursement, TDS compliance, GST reconciliation, and Tally bookkeeping.",
          eligibility: {
            status: "OPEN",
            degrees: ["Any Graduate"],
            graduationYears: ["2024", "2025", "2026", "2027"],
          },
        },
        {
          id: "opp-single-cohort-2025",
          title: "2025 New Grad Hardware Trainee",
          company: "SiliconWorks",
          domain: "engineering",
          status: "ACTIVE",
          workplaceType: "ONSITE",
          deadline: futureDeadline(15),
          createdAt: new Date().toISOString(),
          requiredSkills: ["C++"],
          preferredSkills: [],
          eligibility: {
            status: "OPEN",
            degrees: ["B.Tech"],
            graduationYears: ["2025"], // Strict single cohort -> remains blocked when graduationYear is null
          },
        },
      ],
      feedback: [],
    };

    const service = new MatchingService(createMatchingPrismaMock(state) as any);
    const feed = await service.getRecommendedFeed(userId, { limit: 20 });

    // Never returns 0 for a rich tech profile just because graduationYear or targetRoles was omitted
    assert.ok(feed.items.length >= 2, `Expected >= 2 matches, got ${feed.items.length}`);
    assert.equal(feed.targetRolesInferred, true);
    assert.ok(feed.studentTargetRoles.length > 0, "Expected inferred target roles");
    assert.ok(
      feed.diagnostics?.missingFields.includes("Graduation Year"),
      "Diagnostics should surface missing Graduation Year"
    );

    // Narrow single-year cohort must still remain blocked
    const cohortOnlyMatch = feed.items.find((i) => i.opportunityId === "opp-single-cohort-2025");
    assert.equal(cohortOnlyMatch, undefined);
    assert.equal(feed.diagnostics?.blockedCounts.graduationYear, 1);

    // Tech AI/Full-Stack role must outrank off-domain Payroll Accountant
    const aiMatch = feed.items.find((i) => i.opportunityId === "opp-ai-fullstack");
    const payrollMatch = feed.items.find((i) => i.opportunityId === "opp-payroll");
    assert.ok(aiMatch, "Expected AI & Full Stack role in feed");
    const aiMatchedAll = [
      ...aiMatch.skillAnalysis.matchedRequiredSkills,
      ...aiMatch.skillAnalysis.matchedPreferredSkills,
    ];
    assert.ok(
      aiMatchedAll.some((s) => /next|fastapi|langchain|postgres|typescript/i.test(s)),
      "Expected inferred & project-backed skills in matchedRequiredSkills/matchedPreferredSkills"
    );
    if (payrollMatch) {
      assert.ok(
        aiMatch.overallScore > payrollMatch.overallScore,
        `AI role (${aiMatch.overallScore}) must outscore off-domain Payroll (${payrollMatch.overallScore})`
      );
    }
  });

  it("3. Does NOT poison userScoredCache when feed is empty, and invalidates properly when skills/profile update", async () => {
    const state: MockStudentState = {
      profile: {
        id: "prof-empty-then-filled",
        userId,
        degree: "BA Literature",
        graduationYear: 2026,
        cgpa: 8.0,
        skills: [],
        interests: [],
        projects: [],
        experiences: [],
        certifications: [],
        achievements: [],
      },
      opportunities: [
        {
          id: "opp-tech-only",
          title: "Backend Node.js Intern",
          company: "CloudScale",
          domain: "engineering",
          status: "ACTIVE",
          workplaceType: "REMOTE",
          deadline: futureDeadline(20),
          createdAt: new Date().toISOString(),
          requiredSkills: ["Node.js", "PostgreSQL"],
          preferredSkills: [],
          eligibility: {
            status: "OPEN",
            degrees: ["B.Tech"],
            graduationYears: ["2026"],
          },
        },
      ],
      feedback: [],
    };

    const service = new MatchingService(createMatchingPrismaMock(state) as any);

    // Initial evaluation yields 0 eligible matches -> must NOT cache empty result
    const emptyFeed = await service.getRecommendedFeed(userId, { limit: 20 });
    assert.equal(emptyFeed.items.length, 0);

    // Student updates profile to BTech + NodeJS + Postgres WITHOUT manual invalidation
    state.profile.degree = "BTech";
    state.profile.skills = [
      { skillName: "Node.js", skill: { name: "Node.js", category: "technical" } },
      { skillName: "PostgreSQL", skill: { name: "PostgreSQL", category: "technical" } },
    ];

    const populatedFeed = await service.getRecommendedFeed(userId, { limit: 20 });
    assert.equal(populatedFeed.items.length, 1);
    assert.equal(populatedFeed.items[0].opportunityId, "opp-tech-only");

    // Adding a matching preferred skill after explicit cache invalidation updates score
    state.opportunities[0].preferredSkills = ["Docker"];
    state.profile.skills.push({ skillName: "Docker", skill: { name: "Docker", category: "technical" } });
    invalidateRecommendedCache(userId);
    const updatedFeed = await service.getRecommendedFeed(userId, { limit: 20 });
    assert.equal(updatedFeed.items[0].opportunityId, "opp-tech-only");
    const updatedMatched = [
      ...updatedFeed.items[0].skillAnalysis.matchedRequiredSkills,
      ...updatedFeed.items[0].skillAnalysis.matchedPreferredSkills,
    ];
    assert.ok(updatedMatched.some((s) => /docker/i.test(s)));
  });

  it("4. Matches canonical skill aliases accurately without false Java/JavaScript collisions", () => {
    const studentSkills = ["JavaScript", "TypeScript", "PostgreSQL", "Node.js", "Next.js", "C++"];

    assert.equal(doesStudentHaveSkill(studentSkills, "JS"), true);
    assert.equal(doesStudentHaveSkill(studentSkills, "TS"), true);
    assert.equal(doesStudentHaveSkill(studentSkills, "Postgres"), true);
    assert.equal(doesStudentHaveSkill(studentSkills, "NodeJS"), true);
    assert.equal(doesStudentHaveSkill(studentSkills, "NextJS"), true);
    assert.equal(doesStudentHaveSkill(studentSkills, "CPP"), true);

    // Java must NOT falsely satisfy JavaScript or vice-versa
    assert.equal(doesStudentHaveSkill(["Java"], "JavaScript"), false);
    assert.equal(doesStudentHaveSkill(["JavaScript"], "Java"), false);
  });

  it("5. userScoredCache never caches an empty 0-match feed across real db.json opportunities", async () => {
    const cacheTestUserId = "user-cache-non-poison-test";
    invalidateRecommendedCache(cacheTestUserId);

    let currentProfile: any = {
      id: "prof-cache-1",
      userId: cacheTestUserId,
      degree: "BTech",
      major: "Computer Science",
      graduationYear: 1990, // Outside all db.json cohort batches -> guaranteed 0 matches initially
      cgpa: 8.2,
    };
    const currentSkills: any[] = [
      { id: "s1", name: "React", category: "technical", verified: true, confirmed: true },
      { id: "s2", name: "TypeScript", category: "technical", verified: true, confirmed: true },
      { id: "s3", name: "Python", category: "technical", verified: true, confirmed: true },
      { id: "s4", name: "PostgreSQL", category: "technical", verified: true, confirmed: true },
    ];

    const mockProfSvc = { getProfile: async () => ({ ...currentProfile }) };
    const mockExtSvc = {
      getCareerInterests: async () => [],
      getStudentSkills: async () => [...currentSkills],
      getPreferences: async () => null,
    };
    const mockCatalogueSvc = { getCatalogue: async () => [] };

    const service = new MatchingService(
      undefined,
      mockProfSvc as any,
      mockExtSvc as any,
      mockCatalogueSvc as any,
      { matchFeedbacks: [] }
    );

    const firstFeed = await service.getRecommendedFeed(cacheTestUserId, { limit: 10 });
    assert.equal(firstFeed.items.length, 0);

    // Fix missing/mismatched graduationYear WITHOUT invalidating cache -> should NOT stick at 0
    currentProfile = { ...currentProfile, graduationYear: null };
    const recoveredFeed = await service.getRecommendedFeed(cacheTestUserId, { limit: 10 });
    assert.ok(
      recoveredFeed.items.length > 0,
      `Expected recovered recommendations from db.json once cohort block lifted, got ${recoveredFeed.items.length}`
    );

    // Clean up test entry from userScoredCache
    invalidateRecommendedCache(cacheTestUserId);
  });
});
