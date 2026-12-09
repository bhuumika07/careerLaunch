import { prisma } from "@/lib/prisma";
import { readDb } from "@/lib/db";
import { getOrLoadCached } from "@/lib/cache/serverCache";
import type { StudentProfileEntity } from "@/lib/services/student/profileService";
import type {
  StudentSkillDto,
  CareerInterestDto,
  StudentPreferenceDto,
  StudentProjectDto,
  StudentExperienceDto,
} from "@/lib/services/student/extendedProfileService";
import type { GroqFitStudentContext } from "./groqFitAnalyzer";
import { loadStudentResumeText } from "./resumeTextExtractor";

export interface UnifiedStudentAiBundle {
  profile: (StudentProfileEntity & {
    certifications?: Array<{ name?: string; issuer?: string; issueDate?: string }>;
    achievements?: Array<{ title?: string; date?: string; description?: string }>;
  }) | null;
  studentSkills: StudentSkillDto[];
  careerInterests: CareerInterestDto[];
  preferences: StudentPreferenceDto | null;
  projects: StudentProjectDto[];
  experience: StudentExperienceDto[];
  certifications: Array<{ name: string; issuer?: string; issueDate?: string }>;
  achievements: Array<{ title: string; date?: string; description?: string }>;
  allSkillNames: string[];
  projectAndExperienceSkills: string[];
  groqContext: GroqFitStudentContext;
}

const CONTEXT_SOFT_TTL_MS = 2 * 60 * 1000;
const CONTEXT_HARD_TTL_MS = 10 * 60 * 1000;

/**
 * Loads the complete student profile, skills, projects, experiences, interests, preferences,
 * and optional extracted resume text in ONE Prisma query (SWR cached + coalesced on globalThis),
 * eliminating the 11+ redundant queries previously triggered across profile/extendedProfile services.
 */
export async function loadUnifiedStudentAiBundle(
  userId: string,
  options: { includeResume?: boolean } = {}
): Promise<UnifiedStudentAiBundle> {
  const isRealPrisma = typeof (prisma as any)?.$disconnect === "function";

  const baseBundle = await getOrLoadCached<
    Omit<UnifiedStudentAiBundle, "groqContext"> & { baseGroqContext: GroqFitStudentContext }
  >(
    "student_ai_context",
    userId,
    async () => {
    let profile: UnifiedStudentAiBundle["profile"] = null;
    let studentSkills: StudentSkillDto[] = [];
    let careerInterests: CareerInterestDto[] = [];
    let preferences: StudentPreferenceDto | null = null;
    let projects: StudentProjectDto[] = [];
    let experience: StudentExperienceDto[] = [];
    let certifications: Array<{ name: string; issuer?: string; issueDate?: string }> = [];
    let achievements: Array<{ title: string; date?: string; description?: string }> = [];

    try {
      const row = await prisma.studentProfile.findUnique({
        where: { userId },
        include: {
          skills: {
            include: { skill: true },
            orderBy: { createdAt: "asc" },
          },
          interests: { orderBy: { priority: "asc" } },
          preference: true,
          projects: { orderBy: { createdAt: "desc" } },
          experiences: { orderBy: { startDate: "desc" } },
        },
      });

        if (row) {
        const metaObj = (row.fieldMetadata as Record<string, any>) || {};
        certifications =
          Array.isArray((row as any).certifications) && (row as any).certifications.length > 0
            ? (row as any).certifications
            : Array.isArray(metaObj.certifications?.value)
            ? metaObj.certifications.value
            : [];
        achievements =
          Array.isArray((row as any).achievements) && (row as any).achievements.length > 0
            ? (row as any).achievements
            : Array.isArray(metaObj.achievements?.value)
            ? metaObj.achievements.value
            : [];

        profile = {
          id: row.id,
          userId: row.userId,
          onboardingStatus: row.onboardingStatus as any,
          onboardingStep: row.onboardingStep,
          profileVersion: row.profileVersion,
          lastCompletedAt: row.lastCompletedAt,
          lastUpdatedBy: row.lastUpdatedBy,
          college: row.college,
          degree: row.degree,
          branch: row.branch,
          currentYear: row.currentYear,
          graduationYear: row.graduationYear,
          cgpa: row.cgpa,
          cgpaScale: row.cgpaScale,
          backlogs: row.backlogs,
          fieldMetadata: metaObj,
          phone: row.phone,
          bio: row.bio,
          location: row.location,
          portfolioUrl: row.portfolioUrl,
          githubUrl: row.githubUrl,
          linkedinUrl: row.linkedinUrl,
          certifications,
          achievements,
          createdAt: row.createdAt,
          updatedAt: row.updatedAt,
        };

        studentSkills = (row.skills || []).map((s) => ({
          id: s.id,
          skillId: s.skillId,
          name: s.skill?.canonicalName || s.rawSkillName || "Unknown Skill",
          source: s.source as any,
          reviewStatus: s.reviewStatus as any,
          verificationState: s.verificationState as any,
          proficiency: s.proficiency,
          yearsExperience: s.yearsExperience,
          experienceMonths: s.experienceMonths,
          confirmed: s.confirmed,
          category: s.skill?.category || s.skill?.type || null,
          createdAt: s.createdAt,
        }));

        careerInterests = (row.interests || []).map((ci) => ({
          id: ci.id,
          targetRole: ci.targetRole,
          domain: ci.domain,
          priority: ci.priority,
          isPrimary: ci.isPrimary,
          confirmedAt: ci.confirmedAt,
          createdAt: ci.createdAt,
        }));

        if (row.preference) {
          preferences = {
            id: row.preference.id,
            preferredLocations: row.preference.preferredLocations || [],
            preferredWorkModes: row.preference.preferredWorkModes || [],
            preferredRoles: row.preference.preferredRoles || [],
            minExpectedSalary: row.preference.minExpectedSalary,
            openToRelocation: row.preference.openToRelocation,
          };
        }

        projects = (row.projects || []).map((p) => ({
          id: p.id,
          title: p.title,
          description: p.description,
          technologies: p.technologies || [],
          repoUrl: p.repoUrl,
          liveUrl: p.liveUrl,
          source: p.source as any,
          confirmed: p.confirmed,
          createdAt: p.createdAt,
        }));

        experience = (row.experiences || []).map((e) => ({
          id: e.id,
          title: e.title,
          company: e.company,
          location: e.location,
          workMode: e.workMode,
          startDate: e.startDate ? e.startDate.toISOString() : null,
          endDate: e.endDate ? e.endDate.toISOString() : null,
          isCurrent: e.isCurrent,
          description: e.description,
          technologies: e.technologies || [],
          source: e.source as any,
          confirmed: e.confirmed,
          createdAt: e.createdAt,
        }));
      }
    } catch (err) {
      console.warn("[studentAiContextLoader] Prisma profile bundle failed:", err);
    }

    let legacySkills: string[] = [];
    let legacyProfile: any = null;
    try {
      const db = readDb();
      legacyProfile = (db.studentProfiles || []).find((p) => p.userId === userId) || null;
      legacySkills = (legacyProfile?.skills || []).map((s: any) => s.name).filter(Boolean);
    } catch {
      // ignore fallback read error
    }

    const fallbackTargetRoles: string[] =
      careerInterests.length > 0
        ? careerInterests.map((i) => i.targetRole)
        : Array.isArray(legacyProfile?.targetRoles)
        ? legacyProfile.targetRoles.filter(Boolean)
        : [];

    if (careerInterests.length === 0 && fallbackTargetRoles.length > 0) {
      careerInterests = fallbackTargetRoles.map((role, idx) => ({
        id: `legacy_ci_${idx}`,
        targetRole: role,
        domain: "software",
        priority: idx + 1,
        isPrimary: idx === 0,
      }));
    }

    const resolvedProjects =
      projects.length > 0
        ? projects
        : Array.isArray(legacyProfile?.projects)
        ? legacyProfile.projects.map((p: any, idx: number) => ({
            id: p.id || `legacy_proj_${idx}`,
            title: p.title || "",
            description: p.description || "",
            technologies: p.technologies || [],
            repoUrl: p.githubUrl || null,
            liveUrl: p.deploymentUrl || null,
            source: "STUDENT" as any,
            confirmed: true,
          }))
        : [];

    const resolvedExperience =
      experience.length > 0
        ? experience
        : Array.isArray(legacyProfile?.experience)
        ? legacyProfile.experience.map((e: any, idx: number) => ({
            id: e.id || `legacy_exp_${idx}`,
            title: e.role || "",
            company: e.company || "",
            location: e.location || null,
            workMode: null,
            startDate: e.startDate || null,
            endDate: e.endDate || null,
            isCurrent: Boolean(e.current),
            description: e.description || "",
            technologies: [],
            source: "STUDENT" as any,
            confirmed: true,
          }))
        : [];

    const resolvedPreferredLocations =
      preferences?.preferredLocations?.length
        ? preferences.preferredLocations
        : Array.isArray(legacyProfile?.preferredLocations)
        ? legacyProfile.preferredLocations
        : [];

    const resolvedCertifications =
      certifications.length > 0
        ? certifications
        : Array.isArray(legacyProfile?.certifications)
        ? legacyProfile.certifications
        : [];

    const resolvedAchievements =
      achievements.length > 0
        ? achievements
        : Array.isArray(legacyProfile?.achievements)
        ? legacyProfile.achievements
        : [];

    const evidenceSkillSet = new Set<string>();
    for (const proj of resolvedProjects) {
      for (const tech of proj.technologies || []) {
        const t = String(tech || "").trim();
        if (t) evidenceSkillSet.add(t);
      }
    }
    for (const exp of resolvedExperience) {
      for (const tech of exp.technologies || []) {
        const t = String(tech || "").trim();
        if (t) evidenceSkillSet.add(t);
      }
    }

    const projectAndExperienceSkills = Array.from(evidenceSkillSet);
    const allSkillNames = Array.from(
      new Set([
        ...studentSkills.map((s) => s.name).filter(Boolean),
        ...legacySkills,
        ...projectAndExperienceSkills,
      ])
    );

    const baseGroqContext: GroqFitStudentContext = {
      userId,
      updatedAt: profile?.updatedAt,
      college: profile?.college ?? legacyProfile?.institution,
      degree: profile?.degree ?? legacyProfile?.degree,
      branch: profile?.branch ?? legacyProfile?.department,
      graduationYear: profile?.graduationYear ?? legacyProfile?.graduationYear,
      cgpa: profile?.cgpa ?? legacyProfile?.cgpa,
      skills: allSkillNames,
      targetRoles: fallbackTargetRoles,
      projects: resolvedProjects.map((p: any) => ({
        title: p.title,
        technologies: p.technologies || [],
        description: p.description,
      })),
      experience: resolvedExperience.map((e: any) => ({
        title: e.title,
        company: e.company,
        description: e.description,
      })),
      preferredWorkModes: preferences?.preferredWorkModes || [],
      preferredLocations: resolvedPreferredLocations,
    };

    projects = resolvedProjects;
    experience = resolvedExperience;

    return {
      profile,
      studentSkills,
      careerInterests,
      preferences,
      projects,
      experience,
      certifications: resolvedCertifications,
      achievements: resolvedAchievements,
      allSkillNames,
      projectAndExperienceSkills,
      baseGroqContext,
    };
  },
  {
    softTtlMs: CONTEXT_SOFT_TTL_MS,
    hardTtlMs: CONTEXT_HARD_TTL_MS,
    skipCache: !isRealPrisma,
  }
  );

  let resumeText: string | null = null;
  let resumeUpdatedAt: string | null = null;

  if (options.includeResume) {
    const loadedResume = await loadStudentResumeText(userId).catch(() => null);
    if (loadedResume && loadedResume.extracted.wordCount >= 15) {
      resumeText = loadedResume.extracted.text;
      resumeUpdatedAt = loadedResume.resumeMeta.uploadedAt || loadedResume.resumeMeta.fileName || null;
    }
  }

  return {
    profile: baseBundle.profile,
    studentSkills: baseBundle.studentSkills,
    careerInterests: baseBundle.careerInterests,
    preferences: baseBundle.preferences,
    projects: baseBundle.projects,
    experience: baseBundle.experience,
    certifications: baseBundle.certifications,
    achievements: baseBundle.achievements,
    allSkillNames: baseBundle.allSkillNames,
    projectAndExperienceSkills: baseBundle.projectAndExperienceSkills,
    groqContext: {
      ...baseBundle.baseGroqContext,
      resumeText,
      resumeUpdatedAt,
    },
  };
}
