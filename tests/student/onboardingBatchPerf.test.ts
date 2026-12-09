import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { GET as getOnboarding, POST as postOnboarding } from "../../src/app/api/onboarding/route.ts";
import { invalidateSessionCache } from "../../src/lib/session.ts";

interface OnboardingMockState {
  user: any;
  session: any;
  profile: any;
  skills: any[];
  interests: any[];
  projects: any[];
  experiences: any[];
  preference: any | null;
  queryCounts: Record<string, number>;
}

function createOnboardingPrismaMock(state: OnboardingMockState) {
  const bump = (key: string) => {
    state.queryCounts[key] = (state.queryCounts[key] || 0) + 1;
  };

  return {
    user: {
      findUnique: async ({ where }: any) => (where.id === state.user.id ? state.user : null),
      update: async ({ where, data }: any) => {
        bump("user.update");
        if (where.id === state.user.id) Object.assign(state.user, data);
        return state.user;
      },
    },
    session: {
      findUnique: async ({ where, include }: any) => {
        if (where.id !== state.session.id) return null;
        return include?.user ? { ...state.session, user: state.user } : state.session;
      },
    },
    studentProfile: {
      findUnique: async ({ where, include }: any) => {
        bump("studentProfile.findUnique");
        if (where.userId !== state.user.id) return null;
        const p: any = { ...state.profile };
        if (include?.skills) p.skills = state.skills.map((s) => ({ ...s, skill: s.skill || null }));
        if (include?.interests) p.interests = [...state.interests].sort((a, b) => a.priority - b.priority);
        if (include?.projects) p.projects = [...state.projects];
        if (include?.experiences) p.experiences = [...state.experiences];
        if (include?.preference) p.preference = state.preference;
        return p;
      },
      update: async ({ where, data }: any) => {
        bump("studentProfile.update");
        if (where.id === state.profile.id || where.userId === state.user.id) {
          const next = { ...state.profile };
          for (const [k, v] of Object.entries(data || {})) {
            if (v && typeof v === "object" && "increment" in (v as any)) {
              next[k] = (next[k] || 0) + (v as any).increment;
            } else {
              next[k] = v;
            }
          }
          state.profile = next;
        }
        return state.profile;
      },
      create: async ({ data }: any) => {
        bump("studentProfile.create");
        state.profile = { id: "prof_onb_1", ...data };
        return state.profile;
      },
    },
    studentSkill: {
      createMany: async ({ data }: any) => {
        bump("studentSkill.createMany");
        for (let i = 0; i < data.length; i++) {
          state.skills.push({ id: `ss_${Date.now()}_${i}`, ...data[i] });
        }
        return { count: data.length };
      },
      deleteMany: async ({ where }: any) => {
        bump("studentSkill.deleteMany");
        const ids = new Set(where?.id?.in || []);
        const before = state.skills.length;
        state.skills = state.skills.filter((s) => !ids.has(s.id));
        return { count: before - state.skills.length };
      },
      update: async ({ where, data }: any) => {
        bump("studentSkill.update");
        const idx = state.skills.findIndex((s) => s.id === where.id);
        if (idx !== -1) Object.assign(state.skills[idx], data);
        return state.skills[idx];
      },
    },
    careerInterest: {
      deleteMany: async () => {
        bump("careerInterest.deleteMany");
        const count = state.interests.length;
        state.interests = [];
        return { count };
      },
      createMany: async ({ data }: any) => {
        bump("careerInterest.createMany");
        for (let i = 0; i < data.length; i++) {
          state.interests.push({ id: `ci_${i}`, ...data[i] });
        }
        return { count: data.length };
      },
    },
    studentPreference: {
      upsert: async ({ create, update }: any) => {
        bump("studentPreference.upsert");
        if (!state.preference) {
          state.preference = { id: "sp_1", ...create };
        } else {
          Object.assign(state.preference, update);
        }
        return state.preference;
      },
    },
    studentProject: {
      createMany: async ({ data }: any) => {
        bump("studentProject.createMany");
        for (let i = 0; i < data.length; i++) {
          state.projects.push({ id: `prj_${i}`, ...data[i] });
        }
        return { count: data.length };
      },
      deleteMany: async ({ where }: any) => {
        bump("studentProject.deleteMany");
        const ids = new Set(where?.id?.in || []);
        const before = state.projects.length;
        state.projects = state.projects.filter((p) => !ids.has(p.id));
        return { count: before - state.projects.length };
      },
      update: async ({ where, data }: any) => {
        bump("studentProject.update");
        const idx = state.projects.findIndex((p) => p.id === where.id);
        if (idx !== -1) Object.assign(state.projects[idx], data);
        return state.projects[idx];
      },
    },
    studentExperience: {
      createMany: async ({ data }: any) => {
        bump("studentExperience.createMany");
        for (let i = 0; i < data.length; i++) {
          state.experiences.push({ id: `exp_${i}`, ...data[i] });
        }
        return { count: data.length };
      },
      deleteMany: async ({ where }: any) => {
        bump("studentExperience.deleteMany");
        const ids = new Set(where?.id?.in || []);
        const before = state.experiences.length;
        state.experiences = state.experiences.filter((e) => !ids.has(e.id));
        return { count: before - state.experiences.length };
      },
      update: async ({ where, data }: any) => {
        bump("studentExperience.update");
        const idx = state.experiences.findIndex((e) => e.id === where.id);
        if (idx !== -1) Object.assign(state.experiences[idx], data);
        return state.experiences[idx];
      },
    },
  };
}

function authedReq(url: string, method: "GET" | "POST", body?: any) {
  return new NextRequest(url, {
    method,
    headers: {
      authorization: "Bearer sess_onb_1",
      "content-type": "application/json",
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

describe("Onboarding Batch Persistence & Performance Tests", () => {
  const g = globalThis as any;
  const origPrisma = g.prisma;
  let state: OnboardingMockState;

  beforeEach(() => {
    state = {
      user: {
        id: "usr_onb_1",
        name: "Onboard Student",
        email: "onboard@example.com",
        role: "student",
        status: "active",
        emailVerified: true,
        onboardingCompleted: false,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      session: {
        id: "sess_onb_1",
        userId: "usr_onb_1",
        role: "student",
        expiresAt: new Date(Date.now() + 3600_000),
        createdAt: new Date(),
      },
      profile: {
        id: "prof_onb_1",
        userId: "usr_onb_1",
        onboardingStatus: "NOT_STARTED",
        onboardingStep: 1,
        profileVersion: 1,
        college: null,
        degree: null,
        branch: null,
        graduationYear: null,
        cgpa: null,
        phone: null,
        bio: null,
        location: null,
        portfolioUrl: null,
        githubUrl: null,
        linkedinUrl: null,
        certifications: [],
        achievements: [],
        fieldMetadata: {},
      },
      skills: [],
      interests: [],
      projects: [],
      experiences: [],
      preference: null,
      queryCounts: {},
    };
    invalidateSessionCache("sess_onb_1", "usr_onb_1");
    g.prisma = createOnboardingPrismaMock(state);
  });

  afterEach(() => {
    g.prisma = origPrisma;
  });

  it("GET /api/onboarding fetches full profile in 1 single studentProfile query", async () => {
    const res = await getOnboarding(authedReq("http://localhost:3000/api/onboarding", "GET"));
    assert.strictEqual(res.status, 200);
    const json = await res.json();
    assert.strictEqual(json.success, true);
    assert.strictEqual(state.queryCounts["studentProfile.findUnique"], 1);
  });

  it("Step 2 saves 15 skills + 3 target roles + preferences in batched createMany (zero N+1 queries) and preserves non-technical categories", async () => {
    const skills = [
      "TypeScript", "JavaScript", "Python", "React", "Next.js", "Node.js",
      "PostgreSQL", "Docker", "Kubernetes", "Git", "REST APIs", "GraphQL",
    ].map((name) => ({ name, category: "technical", level: "intermediate" }));
    skills.push(
      { name: "Leadership", category: "non-technical", level: "advanced" },
      { name: "Communication", category: "non-technical", level: "advanced" },
      { name: "Public Speaking", category: "non-technical", level: "intermediate" }
    );

    const res = await postOnboarding(
      authedReq("http://localhost:3000/api/onboarding", "POST", {
        step: 3,
        completeOnboarding: false,
        data: {
          skills,
          targetRoles: ["Backend Engineer", "Fullstack Engineer", "Cloud Engineer"],
          preferredWorkModes: ["REMOTE", "HYBRID"],
          preferredLocations: ["Bengaluru", "Hyderabad"],
          openToRelocation: true,
        },
      })
    );

    assert.strictEqual(res.status, 200);
    assert.strictEqual(state.skills.length, 15);
    assert.strictEqual(state.interests.length, 3);
    assert.ok(state.preference);
    assert.strictEqual(state.queryCounts["studentProfile.findUnique"], 1);
    assert.strictEqual(state.queryCounts["studentProfile.update"], 1);
    assert.strictEqual(state.queryCounts["studentSkill.createMany"], 1);
    assert.strictEqual(state.queryCounts["studentSkill.update"] || 0, 0);
    assert.strictEqual(
      state.profile.fieldMetadata.skillCategories["leadership"],
      "non-technical"
    );
    assert.strictEqual(
      state.profile.fieldMetadata.skillCategories["typescript"],
      "technical"
    );
  });

  it("Step 3 saves projects and experiences in batch and safely handles non-ISO experience dates", async () => {
    const res = await postOnboarding(
      authedReq("http://localhost:3000/api/onboarding", "POST", {
        step: 4,
        completeOnboarding: false,
        data: {
          projects: [
            {
              id: "temp_prj_1",
              title: "CareerLaunch Engine",
              description: "Explainable job matching",
              technologies: ["TypeScript", "Next.js"],
              githubUrl: "github.com/test/repo",
            },
          ],
          experience: [
            {
              id: "temp_exp_1",
              role: "SWE Intern",
              company: "Acme Labs",
              startDate: "Not-A-Date",
              current: true,
              description: "Built microservices",
            },
            {
              id: "temp_exp_2",
              role: "Frontend Intern",
              company: "Beta Labs",
              startDate: "2025-05",
              current: true,
              description: "Built UI",
            },
          ],
        },
      })
    );

    assert.strictEqual(res.status, 200);
    assert.strictEqual(state.projects.length, 1);
    assert.strictEqual(state.experiences.length, 2);
    assert.strictEqual(state.experiences[0].startDate, null);
    assert.ok(state.experiences[1].startDate instanceof Date);
    assert.strictEqual(state.queryCounts["studentProject.createMany"], 1);
    assert.strictEqual(state.queryCounts["studentExperience.createMany"], 1);
  });

  it("Step 4 completes onboarding atomically, storing certifications & achievements in PostgreSQL StudentProfile", async () => {
    const res = await postOnboarding(
      authedReq("http://localhost:3000/api/onboarding", "POST", {
        step: 4,
        completeOnboarding: true,
        data: {
          college: "IIT Delhi",
          degree: "B.Tech",
          graduationYear: 2026,
          githubUrl: "github.com/testuser",
          certifications: [
            { name: "AWS Cloud Practitioner", issuer: "Amazon", issueDate: "2025" },
          ],
          achievements: [
            { title: "Smart India Hackathon Winner", date: "2025", description: "1st place" },
          ],
        },
      })
    );

    assert.strictEqual(res.status, 200);
    const json = await res.json();
    assert.strictEqual(json.redirectTo, "/student/recommended");
    assert.strictEqual(state.user.onboardingCompleted, true);
    assert.strictEqual(state.profile.onboardingStatus, "COMPLETED");
    assert.strictEqual(state.profile.portfolioUrl, null);
    assert.strictEqual(state.profile.githubUrl, "https://github.com/testuser");
    assert.strictEqual(state.profile.certifications.length, 1);
    assert.strictEqual(state.profile.achievements.length, 1);
  });
});
