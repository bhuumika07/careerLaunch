// src/app/api/onboarding/route.ts
export const dynamic = "force-dynamic";

import { after, type NextRequest } from "next/server";
import { prisma, withPrismaRetry } from "@/lib/prisma";
import { requireAuth, handleAuthError } from "@/lib/auth/authorization";
import { invalidateSessionCache } from "@/lib/session";
import { profileService } from "@/lib/services/student/profileService";
import {
  extendedProfileService,
  getCachedPrismaSkillCatalog,
  KNOWN_CANONICAL_SKILLS,
} from "@/lib/services/student/extendedProfileService";
import { personalizedJsonResponse } from "@/lib/api/response";
import { invalidateStudentDataCaches } from "@/lib/cache/serverCache";
import { invalidateRecommendedCache, matchingService } from "@/lib/services/matching/matchingService";
import { loadUnifiedStudentAiBundle } from "@/lib/services/ai/studentAiContextLoader";
import { opportunityQueryService } from "@/lib/services/opportunities/opportunityQueryService";
import { readDb, writeDb } from "@/lib/db";

const VALID_WORK_MODES = ["REMOTE", "HYBRID", "ONSITE"];

function parseOptionalDate(raw: unknown): Date | null {
  if (!raw || typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const normalized = /^\d{4}-\d{2}$/.test(trimmed)
    ? `${trimmed}-01`
    : /^\d{4}$/.test(trimmed)
    ? `${trimmed}-01-01`
    : trimmed;
  const parsed = new Date(normalized);
  return isNaN(parsed.getTime()) ? null : parsed;
}

function normalizeUrlField(raw: unknown): string | null | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  const trimmed = String(raw).trim();
  if (!trimmed) return "";
  return /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
}

function resolveSkillInMemory(
  rawName: string,
  catalog: Awaited<ReturnType<typeof getCachedPrismaSkillCatalog>>
): {
  skillId: string | null;
  canonicalName: string;
  reviewStatus: "CONFIRMED" | "NEEDS_REVIEW";
  category: string | null;
} {
  const trimmed = rawName.trim();
  const lower = trimmed.toLowerCase();

  if (catalog) {
    const direct = catalog.byName.get(lower);
    if (direct) {
      return {
        skillId: direct.id,
        canonicalName: direct.canonicalName,
        reviewStatus: "CONFIRMED",
        category: direct.category,
      };
    }
    const aliasHit = catalog.byAlias.get(lower);
    if (aliasHit) {
      return {
        skillId: aliasHit.id,
        canonicalName: aliasHit.canonicalName,
        reviewStatus: "CONFIRMED",
        category: aliasHit.category,
      };
    }
  }

  for (const cand of KNOWN_CANONICAL_SKILLS) {
    if (
      cand.canonicalName.toLowerCase() === lower ||
      cand.aliases.some((a) => a.toLowerCase() === lower)
    ) {
      const effectiveId =
        catalog && !catalog.validIds.has(cand.id) ? null : cand.id;
      return {
        skillId: effectiveId,
        canonicalName: cand.canonicalName,
        reviewStatus: "CONFIRMED",
        category: cand.category,
      };
    }
  }

  return {
    skillId: null,
    canonicalName: trimmed,
    reviewStatus: "NEEDS_REVIEW",
    category: null,
  };
}

export async function GET(req: NextRequest) {
  try {
    const { user } = await requireAuth(req);

    // Fast path: 1 single PostgreSQL query with all onboarding relations
    let dbProfile: any = null;
    let prismaWorked = false;

    if (prisma?.studentProfile?.findUnique) {
      try {
        dbProfile = await withPrismaRetry(
          () =>
            prisma.studentProfile.findUnique({
              where: { userId: user.id },
              include: {
                skills: { include: { skill: true }, orderBy: { createdAt: "desc" } },
                projects: { orderBy: { createdAt: "desc" } },
                experiences: { orderBy: { startDate: "desc" } },
                interests: { orderBy: { priority: "asc" } },
                preference: true,
              },
            }),
          { retries: 1, delayMs: 120 }
        );
        prismaWorked = true;
      } catch {
        dbProfile = null;
      }
    }

    if (prismaWorked && dbProfile) {
      const meta = (dbProfile.fieldMetadata as Record<string, any>) || {};
      const skillCategories =
        meta.skillCategories && typeof meta.skillCategories === "object"
          ? (meta.skillCategories as Record<string, string>)
          : {};

      const skills = (dbProfile.skills || []).map((row: any) => {
        const name = row.rawSkillName || row.skill?.canonicalName || "";
        const key = name.trim().toLowerCase();
        const metaCat = skillCategories[key];
        const schemaCat = row.skill?.category || row.skill?.type;
        const category =
          metaCat === "non-technical" || metaCat === "technical"
            ? metaCat
            : schemaCat === "soft" ||
              schemaCat === "soft_skills" ||
              schemaCat === "non-technical"
            ? "non-technical"
            : "technical";

        return {
          id: row.id,
          skillId: row.skillId,
          name,
          category,
          proficiency: row.proficiency || "intermediate",
          source: row.source,
          reviewStatus: row.reviewStatus,
          confirmed: row.confirmed,
        };
      });

      const projects = (dbProfile.projects || []).map((p: any) => ({
        id: p.id,
        title: p.title,
        description: p.description || "",
        technologies: Array.isArray(p.technologies) ? p.technologies : [],
        repoUrl: p.repoUrl || "",
        liveUrl: p.liveUrl || "",
      }));

      const experience = (dbProfile.experiences || []).map((e: any) => ({
        id: e.id,
        title: e.title,
        company: e.company,
        location: e.location || "",
        startDate: e.startDate ? new Date(e.startDate).toISOString() : "",
        endDate: e.endDate ? new Date(e.endDate).toISOString() : "",
        isCurrent: Boolean(e.isCurrent),
        description: e.description || "",
      }));

      const careerInterests = (dbProfile.interests || []).map((i: any) => ({
        id: i.id,
        targetRole: i.targetRole,
        domain: i.domain,
        priority: i.priority,
      }));

      const preferences = dbProfile.preference
        ? {
            id: dbProfile.preference.id,
            preferredLocations: dbProfile.preference.preferredLocations || [],
            preferredWorkModes: dbProfile.preference.preferredWorkModes || [],
            preferredRoles: dbProfile.preference.preferredRoles || [],
            openToRelocation: Boolean(dbProfile.preference.openToRelocation),
          }
        : null;

      let certifications =
        Array.isArray(dbProfile.certifications) && dbProfile.certifications.length > 0
          ? dbProfile.certifications
          : Array.isArray(meta.certifications?.value)
          ? meta.certifications.value
          : [];
      let achievements =
        Array.isArray(dbProfile.achievements) && dbProfile.achievements.length > 0
          ? dbProfile.achievements
          : Array.isArray(meta.achievements?.value)
          ? meta.achievements.value
          : [];

      // Legacy fallback only when certifications/achievements aren't stored in PostgreSQL yet
      if (certifications.length === 0 || achievements.length === 0) {
        try {
          const db = readDb();
          const fileProfile = (db.studentProfiles || []).find((p) => p.userId === user.id);
          if (certifications.length === 0 && fileProfile?.certifications?.length) {
            certifications = fileProfile.certifications;
          }
          if (achievements.length === 0 && fileProfile?.achievements?.length) {
            achievements = fileProfile.achievements;
          }
        } catch {
          // Ignore file read failures
        }
      }

      return personalizedJsonResponse({
        success: true,
        user: {
          id: user.id,
          name: user.name,
          email: user.email,
          role: user.role,
          onboardingCompleted: user.onboardingCompleted,
        },
        profile: {
          id: dbProfile.id,
          userId: dbProfile.userId,
          onboardingStatus: dbProfile.onboardingStatus,
          onboardingStep: dbProfile.onboardingStep ?? 1,
          college: dbProfile.college,
          degree: dbProfile.degree,
          branch: dbProfile.branch,
          graduationYear: dbProfile.graduationYear,
          cgpa: dbProfile.cgpa,
          phone: dbProfile.phone,
          bio: dbProfile.bio,
          location: dbProfile.location,
          portfolioUrl: dbProfile.portfolioUrl,
          githubUrl: dbProfile.githubUrl,
          linkedinUrl: dbProfile.linkedinUrl,
          fieldMetadata: meta,
        },
        skills,
        projects,
        experience,
        careerInterests,
        preferences,
        certifications,
        achievements,
      });
    }

    // Legacy / new-profile fallback
    const [profile, skills, projects, experience, careerInterests, preferences] =
      await Promise.all([
        profileService.getProfile(user.id).catch(() => null),
        extendedProfileService.getStudentSkills(user.id).catch(() => []),
        extendedProfileService.getProjects(user.id).catch(() => []),
        extendedProfileService.getExperiences(user.id).catch(() => []),
        extendedProfileService.getCareerInterests(user.id).catch(() => []),
        extendedProfileService.getPreferences(user.id).catch(() => null),
      ]);

    let fileProfile: any = null;
    try {
      const db = readDb();
      fileProfile = (db.studentProfiles || []).find((p) => p.userId === user.id) || null;
    } catch {
      fileProfile = null;
    }

    const meta = (profile?.fieldMetadata as Record<string, any>) || {};
    const certifications =
      fileProfile?.certifications?.length
        ? fileProfile.certifications
        : Array.isArray(meta.certifications?.value)
        ? meta.certifications.value
        : [];
    const achievements =
      fileProfile?.achievements?.length
        ? fileProfile.achievements
        : Array.isArray(meta.achievements?.value)
        ? meta.achievements.value
        : [];

    return personalizedJsonResponse({
      success: true,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
        onboardingCompleted: user.onboardingCompleted,
      },
      profile: profile || null,
      skills,
      projects,
      experience,
      careerInterests,
      preferences,
      certifications,
      achievements,
    });
  } catch (error) {
    return handleAuthError(error);
  }
}

export async function POST(req: NextRequest) {
  try {
    const { user } = await requireAuth(req);
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return personalizedJsonResponse(
        { success: false, error: "Invalid request payload." },
        { status: 400 }
      );
    }

    const { data = {}, completeOnboarding = true, step } = body;

    const hasSkills = Array.isArray(data.skills);
    const hasInterests = Array.isArray(data.targetRoles);
    const hasPreferences =
      Array.isArray(data.preferredWorkModes) || Array.isArray(data.preferredLocations);
    const hasProjects = Array.isArray(data.projects);
    const hasExperience = Array.isArray(data.experience);
    const hasCerts = Array.isArray(data.certifications);
    const hasAchievements = Array.isArray(data.achievements);

    const parsedGradYear =
      data.graduationYear !== undefined && data.graduationYear !== "" && data.graduationYear !== null
        ? Number(data.graduationYear)
        : undefined;
    const validGradYear =
      parsedGradYear !== undefined && !isNaN(parsedGradYear) && parsedGradYear >= 2000 && parsedGradYear <= 2040
        ? Math.trunc(parsedGradYear)
        : data.graduationYear === null || data.graduationYear === ""
        ? null
        : undefined;

    const parsedCgpa =
      data.cgpa !== undefined && data.cgpa !== "" && data.cgpa !== null
        ? Number(data.cgpa)
        : undefined;
    const validCgpa =
      parsedCgpa !== undefined && !isNaN(parsedCgpa) && parsedCgpa >= 0 && parsedCgpa <= 10
        ? parsedCgpa
        : data.cgpa === null || data.cgpa === ""
        ? null
        : undefined;

    const cleanCerts = hasCerts
      ? data.certifications
          .filter((c: any) => c?.name?.trim())
          .map((c: any, idx: number) => ({
            id: c.id && !String(c.id).startsWith("temp_") ? c.id : `cert_${Date.now()}_${idx}`,
            name: String(c.name).trim(),
            issuer: String(c.issuer || "").trim(),
            issueDate: String(c.issueDate || "").trim(),
            credentialId: c.credentialId ? String(c.credentialId).trim() : undefined,
            verificationUrl: c.verificationUrl ? String(c.verificationUrl).trim() : undefined,
          }))
      : undefined;

    const cleanAchievements = hasAchievements
      ? data.achievements
          .filter((a: any) => a?.title?.trim())
          .map((a: any, idx: number) => ({
            id: a.id && !String(a.id).startsWith("temp_") ? a.id : `ach_${Date.now()}_${idx}`,
            title: String(a.title).trim(),
            date: String(a.date || "").trim(),
            description: String(a.description || "").trim(),
          }))
      : undefined;

    let savedViaPrisma = false;
    let savedProfile: any = null;
    let syncedProjects: Array<{ id: string; title: string }> | undefined;
    let syncedExperience: Array<{ id: string; role: string; company: string }> | undefined;

    // -------------------------------------------------------------------------
    // FAST BATCH PATH: Direct PostgreSQL persistence (1 lookup + 1 parallel batch)
    // Eliminates N+1 skill/project/experience round trips & 2.28 MB db.json sync writes.
    // -------------------------------------------------------------------------
    if (prisma?.studentProfile?.findUnique && prisma?.studentProfile?.update) {
      try {
        const includeSpec: Record<string, any> = {};
        if (hasSkills) includeSpec.skills = { include: { skill: true } };
        if (hasInterests) includeSpec.interests = { orderBy: { priority: "asc" } };
        if (hasProjects) includeSpec.projects = true;
        if (hasExperience) includeSpec.experiences = true;

        let dbProfile: any = await withPrismaRetry(
          () =>
            prisma.studentProfile.findUnique({
              where: { userId: user.id },
              ...(Object.keys(includeSpec).length > 0 ? { include: includeSpec } : {}),
            }),
          { retries: 1, delayMs: 120 }
        );

        if (!dbProfile) {
          dbProfile = await withPrismaRetry(
            () =>
              prisma.studentProfile.create({
                data: {
                  userId: user.id,
                  college: null,
                  degree: null,
                  branch: null,
                  currentYear: null,
                  graduationYear: null,
                  cgpa: null,
                  cgpaScale: 10.0,
                  backlogs: 0,
                  fieldMetadata: {},
                  onboardingStatus: "IN_PROGRESS",
                  onboardingStep: typeof step === "number" ? step : 1,
                  profileVersion: 1,
                },
              }),
            { retries: 1, delayMs: 120 }
          );
          if (hasSkills) dbProfile.skills = [];
          if (hasInterests) dbProfile.interests = [];
          if (hasProjects) dbProfile.projects = [];
          if (hasExperience) dbProfile.experiences = [];
        }

        const profileId: string = dbProfile.id;
        const source: "STUDENT" | "RESUME" = data.source === "RESUME" ? "RESUME" : "STUDENT";
        const nowIso = new Date().toISOString();
        const currentMeta: Record<string, any> =
          dbProfile.fieldMetadata && typeof dbProfile.fieldMetadata === "object"
            ? { ...(dbProfile.fieldMetadata as Record<string, any>) }
            : {};

        const scalarUpdates: Record<string, any> = {};
        const applyField = (key: string, val: unknown) => {
          if (val === undefined) return;
          if (source === "RESUME" && currentMeta[key]?.confirmed === true) return;
          scalarUpdates[key] = val;
          currentMeta[key] = { source, confirmed: true, updatedAt: nowIso };
        };

        applyField("phone", data.phone !== undefined ? data.phone || null : undefined);
        applyField("bio", data.bio !== undefined ? data.bio || null : undefined);
        applyField("location", data.location !== undefined ? data.location || null : undefined);
        applyField(
          "college",
          data.college !== undefined || data.institution !== undefined
            ? data.college || data.institution || null
            : undefined
        );
        applyField("degree", data.degree !== undefined ? data.degree || null : undefined);
        applyField(
          "branch",
          data.branch !== undefined || data.department !== undefined
            ? data.branch || data.department || null
            : undefined
        );
        applyField("graduationYear", validGradYear);
        applyField("cgpa", validCgpa);
        applyField("portfolioUrl", normalizeUrlField(data.portfolioUrl));
        applyField("githubUrl", normalizeUrlField(data.githubUrl));
        applyField("linkedinUrl", normalizeUrlField(data.linkedinUrl));

        if (data.leetcodeUrl !== undefined) {
          currentMeta.leetcodeUrl = String(data.leetcodeUrl || "").trim();
        }

        if (cleanCerts !== undefined) {
          scalarUpdates.certifications = cleanCerts;
          currentMeta.certifications = { value: cleanCerts, source, confirmed: true, updatedAt: nowIso };
        }
        if (cleanAchievements !== undefined) {
          scalarUpdates.achievements = cleanAchievements;
          currentMeta.achievements = { value: cleanAchievements, source, confirmed: true, updatedAt: nowIso };
        }

        const batchOps: Promise<unknown>[] = [];

        // 1. Batch Skill Sync (1 cached catalog lookup + 1 deleteMany + 1 createMany)
        if (hasSkills && prisma.studentSkill) {
          const catalog = await getCachedPrismaSkillCatalog(prisma).catch(() => null);
          const skillCategories: Record<string, string> =
            currentMeta.skillCategories && typeof currentMeta.skillCategories === "object"
              ? { ...(currentMeta.skillCategories as Record<string, string>) }
              : {};

          const normalizedMap = new Map<
            string,
            {
              name: string;
              skillId: string | null;
              canonicalName: string;
              reviewStatus: "CONFIRMED" | "NEEDS_REVIEW";
              proficiency: string;
              category: "technical" | "non-technical";
            }
          >();

          for (const rawSkill of data.skills) {
            const rawName = String(rawSkill?.name || rawSkill || "").trim();
            if (!rawName) continue;
            const resolved = resolveSkillInMemory(rawName, catalog);
            const cat: "technical" | "non-technical" =
              rawSkill?.category === "non-technical" ? "non-technical" : "technical";
            const prof = String(rawSkill?.proficiency || rawSkill?.level || "intermediate");
            const key = resolved.canonicalName.trim().toLowerCase();

            skillCategories[key] = cat;
            skillCategories[rawName.toLowerCase()] = cat;

            normalizedMap.set(key, {
              name: resolved.canonicalName,
              skillId: resolved.skillId,
              canonicalName: resolved.canonicalName,
              reviewStatus: resolved.reviewStatus,
              proficiency: prof,
              category: cat,
            });
          }

          currentMeta.skillCategories = skillCategories;

          const existingRows: any[] = Array.isArray(dbProfile.skills) ? dbProfile.skills : [];
          const matchedKeys = new Set<string>();
          const toDeleteIds: string[] = [];

          for (const row of existingRows) {
            const rawKey = String(row.rawSkillName || "").trim().toLowerCase();
            const canonKey = String(row.skill?.canonicalName || "").trim().toLowerCase();
            const matched =
              (rawKey && normalizedMap.get(rawKey)) ||
              (canonKey && normalizedMap.get(canonKey)) ||
              null;

            if (!matched) {
              toDeleteIds.push(row.id);
              continue;
            }

            const matchedKey = matched.canonicalName.trim().toLowerCase();
            matchedKeys.add(matchedKey);

            // Update only if proficiency or resolved canonical link actually changed
            if (
              row.proficiency !== matched.proficiency ||
              (matched.skillId && row.skillId !== matched.skillId)
            ) {
              batchOps.push(
                prisma.studentSkill
                  .update({
                    where: { id: row.id },
                    data: {
                      proficiency: matched.proficiency,
                      ...(matched.skillId ? { skillId: matched.skillId } : {}),
                      reviewStatus: matched.reviewStatus,
                    },
                  })
                  .catch(() => null)
              );
            }
          }

          if (toDeleteIds.length > 0) {
            batchOps.push(
              prisma.studentSkill
                .deleteMany({
                  where: { id: { in: toDeleteIds }, studentProfileId: profileId },
                })
                .catch(() => null)
            );
          }

          const toCreateRows = Array.from(normalizedMap.entries())
            .filter(([key]) => !matchedKeys.has(key))
            .map(([, item]) => ({
              studentProfileId: profileId,
              skillId: item.skillId,
              rawSkillName: item.canonicalName,
              proficiency: item.proficiency,
              source: "STUDENT_ENTERED" as const,
              reviewStatus: item.reviewStatus,
              verificationState: "CONFIRMED" as const,
              confirmed: true,
            }));

          if (toCreateRows.length > 0) {
            batchOps.push(
              prisma.studentSkill
                .createMany({
                  data: toCreateRows,
                  skipDuplicates: true,
                })
                .catch(() => null)
            );
          }
        }

        // 2. Career Interests (diff before writing — 0 queries if unchanged!)
        if (hasInterests && prisma.careerInterest) {
          const cleanRoles = data.targetRoles
            .map((r: any) => String(r || "").trim())
            .filter(Boolean)
            .slice(0, 3);
          const existingInterests: any[] = Array.isArray(dbProfile.interests)
            ? dbProfile.interests
            : [];
          const existingRoleNames = existingInterests.map((i) => i.targetRole);
          const isUnchanged =
            existingRoleNames.length === cleanRoles.length &&
            existingRoleNames.every((role, i) => role === cleanRoles[i]);

          if (!isUnchanged) {
            batchOps.push(
              (async () => {
                await prisma.careerInterest.deleteMany({
                  where: { studentProfileId: profileId },
                });
                if (cleanRoles.length > 0) {
                  await prisma.careerInterest.createMany({
                    data: cleanRoles.map((role: string, idx: number) => ({
                      studentProfileId: profileId,
                      targetRole: role,
                      domain: "software",
                      priority: idx + 1,
                      isPrimary: idx === 0,
                      confirmedAt: new Date(),
                    })),
                  });
                }
              })().catch((err) => console.warn("[onboarding] Career interests sync error:", err?.message))
            );
          }
        }

        // 3. Preferences Upsert
        if (hasPreferences && prisma.studentPreference) {
          const workModes = Array.isArray(data.preferredWorkModes)
            ? data.preferredWorkModes
                .map((m: string) => String(m).toUpperCase())
                .filter((m: string) => VALID_WORK_MODES.includes(m))
            : [];
          const locations = Array.isArray(data.preferredLocations)
            ? data.preferredLocations.map((l: string) => String(l).trim()).filter(Boolean)
            : [];
          const openToReloc = Boolean(data.openToRelocation);

          batchOps.push(
            prisma.studentPreference
              .upsert({
                where: { studentProfileId: profileId },
                create: {
                  studentProfileId: profileId,
                  preferredWorkModes: workModes,
                  preferredLocations: locations,
                  preferredRoles: [],
                  openToRelocation: openToReloc,
                },
                update: {
                  preferredWorkModes: workModes,
                  preferredLocations: locations,
                  openToRelocation: openToReloc,
                },
              })
              .catch((err) => console.warn("[onboarding] Preferences sync error:", err?.message))
          );
        }

        // 4. Batch Projects Sync
        if (hasProjects && prisma.studentProject) {
          const existingProjects: any[] = Array.isArray(dbProfile.projects) ? dbProfile.projects : [];
          const existingById = new Map(existingProjects.map((p) => [p.id, p]));
          const existingByTitle = new Map(
            existingProjects.map((p) => [String(p.title || "").trim().toLowerCase(), p])
          );

          const matchedIds = new Set<string>();
          const newProjectRows: any[] = [];
          const keptProjects: Array<{ id: string; title: string }> = [];

          for (const proj of data.projects) {
            const title = String(proj?.title || "").trim();
            if (!title) continue;
            const description = String(proj.description || "").trim() || null;
            const technologies = Array.isArray(proj.technologies)
              ? proj.technologies.map(String)
              : Array.isArray(proj.techStack)
              ? proj.techStack.map(String)
              : [];
            const repoUrl = String(proj.githubUrl || proj.repoUrl || "").trim() || null;
            const liveUrl = String(proj.deploymentUrl || proj.liveUrl || "").trim() || null;

            const existing =
              (proj.id && existingById.get(proj.id)) || existingByTitle.get(title.toLowerCase()) || null;

            if (existing) {
              matchedIds.add(existing.id);
              keptProjects.push({ id: existing.id, title });

              const techChanged =
                JSON.stringify(existing.technologies || []) !== JSON.stringify(technologies);
              if (
                existing.title !== title ||
                (existing.description || null) !== description ||
                techChanged ||
                (existing.repoUrl || null) !== repoUrl ||
                (existing.liveUrl || null) !== liveUrl
              ) {
                batchOps.push(
                  prisma.studentProject
                    .update({
                      where: { id: existing.id },
                      data: {
                        title,
                        description,
                        technologies,
                        repoUrl,
                        liveUrl,
                        source: "STUDENT",
                        confirmed: true,
                      },
                    })
                    .catch(() => null)
                );
              }
            } else {
              newProjectRows.push({
                studentProfileId: profileId,
                title,
                description,
                technologies,
                repoUrl,
                liveUrl,
                source: "STUDENT" as const,
                confirmed: true,
              });
            }
          }

          const removedProjectIds = existingProjects
            .filter((ep) => !matchedIds.has(ep.id))
            .map((ep) => ep.id);

          if (removedProjectIds.length > 0) {
            batchOps.push(
              prisma.studentProject
                .deleteMany({
                  where: { id: { in: removedProjectIds }, studentProfileId: profileId },
                })
                .catch(() => null)
            );
          }

          if (newProjectRows.length > 0) {
            batchOps.push(
              prisma.studentProject
                .createMany({ data: newProjectRows })
                .catch(() => null)
            );
          }
          syncedProjects = keptProjects;
        }

        // 5. Batch Experience Sync
        if (hasExperience && prisma.studentExperience) {
          const existingExps: any[] = Array.isArray(dbProfile.experiences) ? dbProfile.experiences : [];
          const existingById = new Map(existingExps.map((e) => [e.id, e]));
          const existingByKey = new Map(
            existingExps.map((e) => [
              `${String(e.title || "").trim().toLowerCase()}|${String(e.company || "").trim().toLowerCase()}`,
              e,
            ])
          );

          const matchedIds = new Set<string>();
          const newExpRows: any[] = [];
          const keptExps: Array<{ id: string; role: string; company: string }> = [];

          for (const exp of data.experience) {
            const roleTitle = String(exp?.role || exp?.title || "").trim();
            const company = String(exp?.company || "").trim();
            if (!roleTitle || !company) continue;

            const startDate = parseOptionalDate(exp.startDate);
            const isCurrent = Boolean(exp.current ?? exp.isCurrent);
            const endDate = isCurrent ? null : parseOptionalDate(exp.endDate);
            const location = exp.location ? String(exp.location).trim() : null;
            const description = exp.description ? String(exp.description).trim() : null;

            const existing =
              (exp.id && existingById.get(exp.id)) ||
              existingByKey.get(`${roleTitle.toLowerCase()}|${company.toLowerCase()}`) ||
              null;

            if (existing) {
              matchedIds.add(existing.id);
              keptExps.push({ id: existing.id, role: roleTitle, company });

              const prevStart = existing.startDate ? new Date(existing.startDate).toISOString().slice(0, 7) : "";
              const nextStart = startDate ? startDate.toISOString().slice(0, 7) : "";
              const prevEnd = existing.endDate ? new Date(existing.endDate).toISOString().slice(0, 7) : "";
              const nextEnd = endDate ? endDate.toISOString().slice(0, 7) : "";

              if (
                existing.title !== roleTitle ||
                existing.company !== company ||
                (existing.location || null) !== location ||
                prevStart !== nextStart ||
                prevEnd !== nextEnd ||
                Boolean(existing.isCurrent) !== isCurrent ||
                (existing.description || null) !== description
              ) {
                batchOps.push(
                  prisma.studentExperience
                    .update({
                      where: { id: existing.id },
                      data: {
                        title: roleTitle,
                        company,
                        location,
                        startDate,
                        endDate,
                        isCurrent,
                        description,
                        source: "STUDENT",
                        confirmed: true,
                      },
                    })
                    .catch(() => null)
                );
              }
            } else {
              newExpRows.push({
                studentProfileId: profileId,
                title: roleTitle,
                company,
                location,
                startDate,
                endDate,
                isCurrent,
                description,
                technologies: [],
                source: "STUDENT" as const,
                confirmed: true,
              });
            }
          }

          const removedExpIds = existingExps
            .filter((ee) => !matchedIds.has(ee.id))
            .map((ee) => ee.id);

          if (removedExpIds.length > 0) {
            batchOps.push(
              prisma.studentExperience
                .deleteMany({
                  where: { id: { in: removedExpIds }, studentProfileId: profileId },
                })
                .catch(() => null)
            );
          }

          if (newExpRows.length > 0) {
            batchOps.push(
              prisma.studentExperience
                .createMany({ data: newExpRows })
                .catch(() => null)
            );
          }
          syncedExperience = keptExps;
        }

        // Bump downstream snapshot stale version in-memory inside the single profile update
        const currentSnap = (currentMeta._downstreamSnapshots as Record<string, any>) || {};
        currentMeta._downstreamSnapshots = {
          isStale: true,
          staleSince: nowIso,
          version: (typeof currentSnap.version === "number" ? currentSnap.version : 0) + 1,
          reason: completeOnboarding ? "onboarding_completed" : "onboarding_step_saved",
        };

        const nextOnboardingStatus = completeOnboarding
          ? "COMPLETED"
          : dbProfile.onboardingStatus === "COMPLETED"
          ? "COMPLETED"
          : "IN_PROGRESS";

        const nextStep =
          typeof step === "number" ? step : Math.max(dbProfile.onboardingStep || 1, 1);

        const profileUpdatePromise = withPrismaRetry(
          () =>
            prisma.studentProfile.update({
              where: { id: profileId },
              data: {
                ...scalarUpdates,
                fieldMetadata: currentMeta as any,
                profileVersion: { increment: 1 },
                onboardingStatus: nextOnboardingStatus as any,
                onboardingStep: nextStep,
                ...(completeOnboarding ? { lastCompletedAt: new Date() } : {}),
                lastUpdatedBy: "STUDENT",
              },
            }),
          { retries: 1, delayMs: 120 }
        );

        batchOps.push(profileUpdatePromise);

        if (completeOnboarding && prisma.user?.update) {
          batchOps.push(
            withPrismaRetry(
              () =>
                prisma.user.update({
                  where: { id: user.id },
                  data: { onboardingCompleted: true },
                }),
              { retries: 1, delayMs: 120 }
            )
          );
        }

        await Promise.all(batchOps);
        savedProfile = await profileUpdatePromise;
        savedViaPrisma = true;
      } catch (prismaErr: any) {
        console.warn("[onboarding] Fast Prisma batch failed, using fallback:", prismaErr?.message);
        savedViaPrisma = false;
      }
    }

    // -------------------------------------------------------------------------
    // FALLBACK PATH: Used only when Prisma is unavailable or user exists only in db.json
    // -------------------------------------------------------------------------
    if (!savedViaPrisma) {
      const profileUpdatePayload: Record<string, unknown> = {
        source: data.source === "RESUME" ? "RESUME" : "STUDENT",
        confirmed: true,
      };

      if (typeof step === "number") profileUpdatePayload.onboardingStep = step;
      if (data.phone !== undefined) profileUpdatePayload.phone = data.phone || null;
      if (data.bio !== undefined) profileUpdatePayload.bio = data.bio || null;
      if (data.location !== undefined) profileUpdatePayload.location = data.location || null;
      if (data.college !== undefined || data.institution !== undefined) {
        profileUpdatePayload.college = data.college || data.institution || null;
      }
      if (data.degree !== undefined) profileUpdatePayload.degree = data.degree || null;
      if (data.branch !== undefined || data.department !== undefined) {
        profileUpdatePayload.branch = data.branch || data.department || null;
      }
      if (validGradYear !== undefined) profileUpdatePayload.graduationYear = validGradYear;
      if (validCgpa !== undefined) profileUpdatePayload.cgpa = validCgpa;
      if (data.portfolioUrl !== undefined) profileUpdatePayload.portfolioUrl = data.portfolioUrl || "";
      if (data.githubUrl !== undefined) profileUpdatePayload.githubUrl = data.githubUrl || "";
      if (data.linkedinUrl !== undefined) profileUpdatePayload.linkedinUrl = data.linkedinUrl || "";

      const { profile } = await profileService.updateProfile(user.id, profileUpdatePayload);
      savedProfile = profile;

      const syncTasks: Promise<unknown>[] = [];

      if (hasSkills) {
        syncTasks.push(
          (async () => {
            const existingSkills = await extendedProfileService.getStudentSkills(user.id).catch(() => []);
            const incomingNames = new Set(
              data.skills.map((s: any) => String(s?.name || s || "").trim().toLowerCase()).filter(Boolean)
            );
            await Promise.all(
              existingSkills
                .filter((ex) => !incomingNames.has(ex.name.toLowerCase()))
                .map((ex) => extendedProfileService.removeStudentSkill(user.id, ex.id).catch(() => {}))
            );
            await Promise.all(
              data.skills
                .map((s: any) => ({
                  name: String(s?.name || s || "").trim(),
                  proficiency: s?.proficiency || s?.level || "intermediate",
                  category: s?.category === "non-technical" ? ("non-technical" as const) : ("technical" as const),
                }))
                .filter((s: { name: string }) => Boolean(s.name))
                .map((s: { name: string; proficiency: string; category: "technical" | "non-technical" }) =>
                  extendedProfileService
                    .addOrUpdateStudentSkill(
                      user.id,
                      {
                        name: s.name,
                        proficiency: s.proficiency,
                        source: "STUDENT_ENTERED",
                        confirmed: true,
                      },
                      { category: s.category }
                    )
                    .catch(() => {})
                )
            );
          })()
        );
      }

      if (hasInterests) {
        const cleanRoles = data.targetRoles
          .map((r: any) => String(r || "").trim())
          .filter(Boolean)
          .slice(0, 3);
        if (cleanRoles.length > 0) {
          syncTasks.push(
            extendedProfileService
              .updateCareerInterests(
                user.id,
                cleanRoles.map((role: string, idx: number) => ({
                  targetRole: role,
                  domain: "software",
                  priority: idx + 1,
                }))
              )
              .catch(() => {})
          );
        }
      }

      if (hasPreferences) {
        const workModes = Array.isArray(data.preferredWorkModes)
          ? data.preferredWorkModes
              .map((m: string) => String(m).toUpperCase())
              .filter((m: string) => VALID_WORK_MODES.includes(m))
          : [];
        const locations = Array.isArray(data.preferredLocations)
          ? data.preferredLocations.map((l: string) => String(l).trim()).filter(Boolean)
          : [];
        syncTasks.push(
          extendedProfileService
            .updatePreferences(user.id, {
              preferredWorkModes: workModes,
              preferredLocations: locations,
              openToRelocation: Boolean(data.openToRelocation),
            })
            .catch(() => {})
        );
      }

      if (syncTasks.length > 0) await Promise.all(syncTasks);

      try {
        const db = readDb();
        if (!db.studentProfiles) db.studentProfiles = [];
        let fileProfile = db.studentProfiles.find((p) => p.userId === user.id);
        const nowIso = new Date().toISOString();
        if (!fileProfile) {
          fileProfile = {
            userId: user.id,
            skills: [],
            projects: [],
            experience: [],
            certifications: [],
            achievements: [],
            updatedAt: nowIso,
          };
          db.studentProfiles.push(fileProfile);
        }
        if (cleanCerts) fileProfile.certifications = cleanCerts;
        if (cleanAchievements) fileProfile.achievements = cleanAchievements;
        if (completeOnboarding) {
          const localUser = db.users?.find((u) => u.id === user.id);
          if (localUser) {
            localUser.onboardingCompleted = true;
            localUser.updatedAt = nowIso;
          }
        }
        fileProfile.updatedAt = nowIso;
        writeDb(db);
      } catch {
        // ignore writeDb failure on read-only FS
      }
    }

    const redirectTo = user.role === "admin" ? "/admin/dashboard" : "/student/recommended";

    if (completeOnboarding) {
      invalidateSessionCache(undefined, user.id);
    }
    invalidateStudentDataCaches(user.id);
    invalidateRecommendedCache(user.id);

    // Prewarm downstream pages asynchronously right when finishing onboarding
    if (completeOnboarding && (user.role === "student" || user.role === "job_seeker")) {
      try {
        const uid = user.id;
        after(async () => {
          await Promise.allSettled([
            loadUnifiedStudentAiBundle(uid, { includeResume: false }),
            opportunityQueryService.loadAllRawOpportunities(),
            matchingService.getRecommendedFeed(uid, { limit: 24 }),
          ]);
        });
      } catch {
        // Ignore outside Next.js request context
      }
    }

    return personalizedJsonResponse({
      success: true,
      redirectTo,
      profile: savedProfile,
      ...(syncedProjects ? { syncedProjects } : {}),
      ...(syncedExperience ? { syncedExperience } : {}),
    });
  } catch (error) {
    return handleAuthError(error);
  }
}
