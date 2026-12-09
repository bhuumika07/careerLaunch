export const dynamic = "force-dynamic";

import { NextRequest, NextResponse } from "next/server";
import crypto from "node:crypto";
import { readDb, writeDb } from "@/lib/db";
import { requireRole, handleAuthError } from "@/lib/auth-guard";
import { invalidateSessionCache } from "@/lib/session";
import { profileService } from "@/lib/services/student/profileService";
import {
  KNOWN_CANONICAL_SKILLS,
  getCachedPrismaSkillCatalog,
} from "@/lib/services/student/extendedProfileService";
import { extractTextFromResumePayload } from "@/lib/services/ai/resumeTextExtractor";
import { invalidateRecommendedCache } from "@/lib/services/matching/matchingService";
import { prisma } from "@/lib/prisma";
import {
  getOrLoadCached,
  invalidateStudentDataCaches,
  setCachedValue,
} from "@/lib/cache/serverCache";

function normalizeHttpUrl(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    new URL(withProto);
    return withProto;
  } catch {
    return trimmed;
  }
}

function getLegacyFileProfile(userId: string): any | null {
  try {
    const db = readDb();
    return (db.studentProfiles || []).find((p) => p.userId === userId) || null;
  } catch {
    return null;
  }
}

// GET: Student profile (hydrated from Supabase PostgreSQL + db.json fallback)
export async function GET(req: NextRequest) {
  try {
    const { user } = await requireRole(["student"], req);
    const isSummary = new URL(req.url).searchParams.get("summary") === "1";
    const isRealPrisma = typeof (prisma as any)?.$disconnect === "function";

    const buildProfilePayload = async () => {
      let profile: any = {
        userId: user.id,
        skills: [],
        projects: [],
        experience: [],
        certifications: [],
        achievements: [],
        updatedAt: new Date().toISOString(),
      };

      const fileProfile = getLegacyFileProfile(user.id);

    // Hydrate from Supabase PostgreSQL in 2 parallel queries instead of 6+ redundant round-trips
    let hydratedFromSupabase = false;
    try {
      const [dbProfile, activeVer] = await Promise.all([
        isSummary
          ? prisma.studentProfile
              .findUnique({
                where: { userId: user.id },
                select: {
                  college: true,
                  degree: true,
                  branch: true,
                  graduationYear: true,
                  portfolioUrl: true,
                  githubUrl: true,
                  linkedinUrl: true,
                  fieldMetadata: true,
                  skills: {
                    select: {
                      id: true,
                      rawSkillName: true,
                      proficiency: true,
                      verificationState: true,
                      skill: { select: { canonicalName: true, category: true, type: true } },
                    },
                    orderBy: { createdAt: "asc" },
                  },
                  projects: { select: { id: true }, take: 1 },
                  interests: { select: { targetRole: true }, take: 5 },
                  preference: { select: { preferredLocations: true } },
                },
              })
              .catch(() => null)
          : prisma.studentProfile
              .findUnique({
                where: { userId: user.id },
                include: {
                  skills: {
                    include: { skill: true },
                    orderBy: { createdAt: "asc" },
                  },
                  projects: { orderBy: { createdAt: "desc" } },
                  experiences: { orderBy: { startDate: "desc" } },
                  interests: { orderBy: { priority: "asc" }, take: 5 },
                  preference: { select: { preferredLocations: true } },
                },
              })
              .catch(() => null),
        prisma.resumeVersion
          .findFirst({
            where: {
              resume: { studentId: user.id },
              isActive: true,
            },
            orderBy: [{ uploadedAt: "desc" }, { versionNumber: "desc" }],
            select: {
              originalFileName: true,
              fileSize: true,
              mimeType: true,
              uploadedAt: true,
              parsedData: !isSummary,
            },
          })
          .catch(() => null),
      ]);

      let metaObj: Record<string, any> = {};

      if (dbProfile) {
        hydratedFromSupabase = true;
        const pAny = dbProfile as any;
        metaObj =
          pAny.fieldMetadata && typeof pAny.fieldMetadata === "object"
            ? (pAny.fieldMetadata as Record<string, any>)
            : {};

        const resolvedLeetcodeUrl =
          typeof metaObj.leetcodeUrl === "string"
            ? metaObj.leetcodeUrl || undefined
            : fileProfile?.leetcodeUrl || undefined;
        const resolvedAvatarUrl =
          user.avatarUrl ||
          (typeof metaObj.avatarUrl === "string" && metaObj.avatarUrl) ||
          fileProfile?.avatarUrl ||
          undefined;

        profile = {
          ...profile,
          phone: profile.phone ?? pAny.phone ?? undefined,
          bio: profile.bio ?? pAny.bio ?? undefined,
          location: profile.location ?? pAny.location ?? undefined,
          college: pAny.college ?? undefined,
          institution: profile.institution ?? pAny.college ?? undefined,
          branch: pAny.branch ?? undefined,
          department: profile.department ?? pAny.branch ?? undefined,
          degree: profile.degree ?? pAny.degree ?? undefined,
          graduationYear: profile.graduationYear ?? pAny.graduationYear ?? undefined,
          cgpa: profile.cgpa ?? pAny.cgpa ?? undefined,
          avatarUrl: resolvedAvatarUrl,
          portfolioUrl: profile.portfolioUrl ?? pAny.portfolioUrl ?? undefined,
          githubUrl: profile.githubUrl ?? pAny.githubUrl ?? undefined,
          leetcodeUrl: resolvedLeetcodeUrl,
          linkedinUrl: profile.linkedinUrl ?? pAny.linkedinUrl ?? undefined,
        };

        if (Array.isArray(pAny.certifications) && pAny.certifications.length > 0) {
          profile.certifications = pAny.certifications;
        } else if (Array.isArray(metaObj.certifications?.value) && metaObj.certifications.value.length > 0) {
          profile.certifications = metaObj.certifications.value;
        } else if (Array.isArray(fileProfile?.certifications) && fileProfile.certifications.length > 0) {
          profile.certifications = fileProfile.certifications;
        }

        if (Array.isArray(pAny.achievements) && pAny.achievements.length > 0) {
          profile.achievements = pAny.achievements;
        } else if (Array.isArray(metaObj.achievements?.value) && metaObj.achievements.value.length > 0) {
          profile.achievements = metaObj.achievements.value;
        } else if (Array.isArray(fileProfile?.achievements) && fileProfile.achievements.length > 0) {
          profile.achievements = fileProfile.achievements;
        }

        if (Array.isArray(pAny.interests) && pAny.interests.length > 0) {
          profile.careerInterests = pAny.interests;
          profile.targetRoles = pAny.interests.map((i: any) => i.targetRole).filter(Boolean);
        } else if (Array.isArray(fileProfile?.targetRoles) && fileProfile.targetRoles.length > 0) {
          profile.targetRoles = fileProfile.targetRoles;
        }

        if (
          Array.isArray(pAny.preference?.preferredLocations) &&
          pAny.preference.preferredLocations.length > 0
        ) {
          profile.preferredLocations = pAny.preference.preferredLocations;
        } else if (
          Array.isArray(fileProfile?.preferredLocations) &&
          fileProfile.preferredLocations.length > 0
        ) {
          profile.preferredLocations = fileProfile.preferredLocations;
        }

        if (Array.isArray(pAny.skills) && pAny.skills.length > 0) {
          const metaSkillCategories =
            metaObj.skillCategories && typeof metaObj.skillCategories === "object"
              ? (metaObj.skillCategories as Record<string, string>)
              : {};

          const legacyCatByName = new Map<string, "technical" | "non-technical">();
          for (const ls of fileProfile?.skills || []) {
            const lk = ls?.name?.trim().toLowerCase();
            if (lk && (ls.category === "non-technical" || ls.category === "technical")) {
              legacyCatByName.set(lk, ls.category);
            }
          }

          const existingNames = new Set(
            (profile.skills || []).map((s: any) => s.name.trim().toLowerCase())
          );
          const mergedSkills = [...(profile.skills || [])];
          for (const row of pAny.skills) {
            // Respect student's explicit spelling in rawSkillName first, falling back to canonicalName
            const skillName = row.rawSkillName || row.skill?.canonicalName || "Unknown Skill";
            const key = skillName.trim().toLowerCase();
            if (!existingNames.has(key)) {
              existingNames.add(key);
              const metaCat = metaSkillCategories[key];
              const legacyCat = legacyCatByName.get(key);
              const schemaCat = row.skill?.category || row.skill?.type;
              const resolvedCategory: "technical" | "non-technical" =
                metaCat === "non-technical" || metaCat === "technical"
                  ? metaCat
                  : legacyCat
                  ? legacyCat
                  : schemaCat === "soft" ||
                    schemaCat === "soft_skills" ||
                    schemaCat === "non-technical"
                  ? "non-technical"
                  : "technical";

              mergedSkills.push({
                id: row.id,
                name: skillName,
                category: resolvedCategory,
                level: (row.proficiency as any) || "intermediate",
                status: row.verificationState === "VERIFIED" ? "verified" : "self_declared",
              });
            }
          }
          profile.skills = mergedSkills;
        } else if (Array.isArray(fileProfile?.skills) && fileProfile.skills.length > 0) {
          profile.skills = fileProfile.skills;
        }

        if (Array.isArray(pAny.projects) && pAny.projects.length > 0) {
          profile.projects = pAny.projects.map((p: any) => ({
            id: p.id,
            title: p.title || "",
            description: p.description || "",
            technologies: p.technologies || [],
            githubUrl: p.repoUrl || undefined,
            deploymentUrl: p.liveUrl || undefined,
          }));
        } else if (Array.isArray(fileProfile?.projects) && fileProfile.projects.length > 0) {
          profile.projects = fileProfile.projects;
        }

        if (Array.isArray(pAny.experiences) && pAny.experiences.length > 0) {
          profile.experience = pAny.experiences.map((e: any) => ({
            id: e.id,
            role: e.title,
            company: e.company,
            location: e.location || undefined,
            startDate: e.startDate ? String(e.startDate).slice(0, 7) : "",
            endDate: e.endDate ? String(e.endDate).slice(0, 7) : undefined,
            current: e.isCurrent,
            description: e.description || "",
          }));
        } else if (Array.isArray(fileProfile?.experience) && fileProfile.experience.length > 0) {
          profile.experience = fileProfile.experience;
        }
      }

      if (activeVer) {
        const parsedObj = (!isSummary && (activeVer as any).parsedData) || {};
        const dbDataUrl = typeof parsedObj.dataUrl === "string" ? parsedObj.dataUrl : "";
        const fallbackDataUrl =
          !isSummary &&
          !dbDataUrl &&
          fileProfile?.resume?.fileName === activeVer.originalFileName &&
          fileProfile?.resume?.dataUrl
            ? fileProfile.resume.dataUrl
            : "";

        profile.resume = {
          fileName: activeVer.originalFileName,
          fileSize: activeVer.fileSize,
          mimeType: activeVer.mimeType,
          uploadedAt: activeVer.uploadedAt.toISOString(),
          dataUrl: dbDataUrl || fallbackDataUrl,
        };
      } else if (!metaObj.resumeRemoved && fileProfile?.resume?.fileName) {
        profile.resume = {
          ...fileProfile.resume,
          dataUrl: isSummary ? "" : fileProfile.resume.dataUrl || "",
        };
      }
    } catch {
      // Fallback to file profile below
    }

    if (!hydratedFromSupabase && fileProfile) {
      profile = {
        ...fileProfile,
        branch: fileProfile.branch ?? fileProfile.department,
        college: fileProfile.college ?? fileProfile.institution,
        resume: profile.resume ?? fileProfile.resume,
      };
    }

      return {
        success: true,
        user: {
          id: user.id,
          name: user.name,
          email: user.email,
          avatarUrl: profile.avatarUrl ?? user.avatarUrl,
        },
        profile,
      };
    };

    const payload = isSummary
      ? await getOrLoadCached("profile_summary", user.id, buildProfilePayload, {
          softTtlMs: 2 * 60 * 1000,
          hardTtlMs: 10 * 60 * 1000,
          skipCache: !isRealPrisma,
        })
      : await buildProfilePayload();

    return NextResponse.json(payload);
  } catch (error) {
    return handleAuthError(error);
  }
}

// PUT: Update student profile (persists to Supabase PostgreSQL + db.json fallback)
export async function PUT(req: NextRequest) {
  try {
    const { user } = await requireRole(["student"], req);
    const body = await req.json();
    const db = readDb();

    let profile = db.studentProfiles.find((p) => p.userId === user.id);
    const now = new Date().toISOString();

    if (!profile) {
      profile = {
        userId: user.id,
        skills: [],
        projects: [],
        experience: [],
        certifications: [],
        achievements: [],
        updatedAt: now,
      };
      db.studentProfiles.push(profile);
    }

    const {
      name,
      phone,
      bio,
      location,
      institution,
      department,
      degree,
      graduationYear,
      cgpa,
      avatarUrl,
      portfolioUrl,
      githubUrl,
      leetcodeUrl,
      linkedinUrl,
      skills,
      projects,
      experience,
      certifications,
      achievements,
      resume,
    } = body;

    if (name) {
      const dbUser = db.users.find((u) => u.id === user.id);
      if (dbUser) dbUser.name = name;
    }

    const normalizedPortfolioUrl = normalizeHttpUrl(portfolioUrl);
    const normalizedGithubUrl = normalizeHttpUrl(githubUrl);
    const normalizedLeetcodeUrl = normalizeHttpUrl(leetcodeUrl);
    const normalizedLinkedinUrl = normalizeHttpUrl(linkedinUrl);

    if (phone !== undefined) profile.phone = phone;
    if (bio !== undefined) profile.bio = bio;
    if (location !== undefined) profile.location = location;
    if (institution !== undefined) profile.institution = institution;
    if (department !== undefined) profile.department = department;
    if (degree !== undefined) profile.degree = degree;
    if (graduationYear !== undefined && graduationYear !== "") profile.graduationYear = Number(graduationYear);
    if (cgpa !== undefined && cgpa !== "") profile.cgpa = Number(cgpa);
    if (avatarUrl !== undefined) {
      profile.avatarUrl = avatarUrl;
      const dbUser = db.users.find((u) => u.id === user.id);
      if (dbUser) dbUser.avatarUrl = avatarUrl;
    }
    if (normalizedPortfolioUrl !== undefined) profile.portfolioUrl = normalizedPortfolioUrl;
    if (normalizedGithubUrl !== undefined) profile.githubUrl = normalizedGithubUrl;
    if (normalizedLeetcodeUrl !== undefined) profile.leetcodeUrl = normalizedLeetcodeUrl;
    if (normalizedLinkedinUrl !== undefined) profile.linkedinUrl = normalizedLinkedinUrl;

    if (Array.isArray(skills)) profile.skills = skills;
    if (Array.isArray(projects)) profile.projects = projects;
    if (Array.isArray(experience)) profile.experience = experience;
    if (Array.isArray(certifications)) profile.certifications = certifications;
    if (Array.isArray(achievements)) profile.achievements = achievements;
    if (resume !== undefined) {
      if (resume === null) {
        delete profile.resume;
      } else {
        profile.resume = resume;
      }
    }

    profile.updatedAt = now;
    try {
      writeDb(db);
    } catch {
      // ignore read-only FS in serverless deployments
    }

    // Sync only changed sections to Supabase PostgreSQL in parallel (instead of 8+ sequential queries)
    try {
      const validUrlOrEmpty = (u?: string) => {
        if (u === undefined) return undefined;
        if (u === "") return "";
        try {
          new URL(u);
          return u;
        } catch {
          return undefined;
        }
      };

      const cleanPortfolioUrl = validUrlOrEmpty(normalizedPortfolioUrl);
      const cleanGithubUrl = validUrlOrEmpty(normalizedGithubUrl);
      const cleanLinkedinUrl = validUrlOrEmpty(normalizedLinkedinUrl);

      const userUpdatePromise =
        name || avatarUrl !== undefined
          ? (prisma.user as any)
              .update({
                where: { id: user.id },
                data: {
                  ...(name ? { name } : {}),
                  ...(avatarUrl !== undefined ? { avatarUrl: avatarUrl || null } : {}),
                },
              })
              .catch(() => {})
          : Promise.resolve();

      if (name || avatarUrl !== undefined) {
        invalidateSessionCache(undefined, user.id);
      }

      // Single profile lookup (creating lazily only if absent)
      let dbProfile: any = await (prisma.studentProfile as any)
        .findUnique({
          where: { userId: user.id },
          select: {
            id: true,
            fieldMetadata: true,
            ...(Array.isArray(skills)
              ? {
                  skills: {
                    include: { skill: true },
                  },
                }
              : {}),
          },
        })
        .catch(() => null);

      if (!dbProfile) {
        const ensured = await profileService.getProfile(user.id).catch(() => null);
        if (ensured?.id) {
          dbProfile = { id: ensured.id, fieldMetadata: ensured.fieldMetadata || {}, skills: [] };
        }
      }

      const parallelWrites: Array<Promise<unknown>> = [userUpdatePromise];

      if (dbProfile) {
        const nowIso = new Date().toISOString();
        const existingMeta =
          dbProfile.fieldMetadata && typeof dbProfile.fieldMetadata === "object"
            ? { ...(dbProfile.fieldMetadata as Record<string, any>) }
            : {};

        let metadataTouched = false;
        const setProv = (field: string) => {
          existingMeta[field] = { source: "STUDENT", confirmed: true, updatedAt: nowIso };
          metadataTouched = true;
        };

        const scalarProfileData: Record<string, any> = {};
        if (phone !== undefined) {
          scalarProfileData.phone = phone;
          setProv("phone");
        }
        if (bio !== undefined) {
          scalarProfileData.bio = bio;
          setProv("bio");
        }
        if (location !== undefined) {
          scalarProfileData.location = location;
          setProv("location");
        }
        if (institution !== undefined) {
          scalarProfileData.college = institution;
          setProv("college");
        }
        if (department !== undefined) {
          scalarProfileData.branch = department;
          setProv("branch");
        }
        if (degree !== undefined) {
          scalarProfileData.degree = degree;
          setProv("degree");
        }
        if (graduationYear !== undefined && graduationYear !== "") {
          scalarProfileData.graduationYear = Number(graduationYear);
          setProv("graduationYear");
        }
        if (cgpa !== undefined && cgpa !== "") {
          scalarProfileData.cgpa = Number(cgpa);
          setProv("cgpa");
        }
        if (cleanPortfolioUrl !== undefined) {
          scalarProfileData.portfolioUrl = cleanPortfolioUrl || null;
          setProv("portfolioUrl");
        }
        if (cleanGithubUrl !== undefined) {
          scalarProfileData.githubUrl = cleanGithubUrl || null;
          setProv("githubUrl");
        }
        if (cleanLinkedinUrl !== undefined) {
          scalarProfileData.linkedinUrl = cleanLinkedinUrl || null;
          setProv("linkedinUrl");
        }

        if (normalizedLeetcodeUrl !== undefined) {
          existingMeta.leetcodeUrl = normalizedLeetcodeUrl;
          metadataTouched = true;
        }
        if (avatarUrl !== undefined) {
          existingMeta.avatarUrl = avatarUrl || "";
          metadataTouched = true;
        }
        if (resume === null) {
          existingMeta.resumeRemoved = true;
          metadataTouched = true;
        } else if (resume?.fileName) {
          existingMeta.resumeRemoved = false;
          metadataTouched = true;
        }
        if (Array.isArray(skills)) {
          const nextSkillCategories: Record<string, "technical" | "non-technical"> = {};
          for (const s of skills) {
            const sk = String(s?.name || "").trim().toLowerCase();
            if (!sk) continue;
            nextSkillCategories[sk] =
              s?.category === "non-technical" ? "non-technical" : "technical";
          }
          existingMeta.skillCategories = nextSkillCategories;
          metadataTouched = true;
        }

        if (
          Object.keys(scalarProfileData).length > 0 ||
          Array.isArray(certifications) ||
          Array.isArray(achievements) ||
          metadataTouched
        ) {
          parallelWrites.push(
            (prisma.studentProfile as any)
              .update({
                where: { id: dbProfile.id },
                data: {
                  ...scalarProfileData,
                  profileVersion: { increment: 1 },
                  ...(Array.isArray(certifications) ? { certifications } : {}),
                  ...(Array.isArray(achievements) ? { achievements } : {}),
                  ...(metadataTouched ? { fieldMetadata: existingMeta } : {}),
                },
              })
              .catch(() => {})
          );
        }

        // Sync Projects ONLY when projects array was sent
        if (Array.isArray(projects)) {
          parallelWrites.push(
            (async () => {
              await prisma.studentProject
                .deleteMany({ where: { studentProfileId: dbProfile.id } })
                .catch(() => {});
              const rowsToCreate = projects
                .filter((p: any) => p?.title?.trim())
                .map((p: any) => ({
                  studentProfileId: dbProfile.id,
                  title: String(p.title).trim(),
                  description: p.description || "",
                  technologies: Array.isArray(p.technologies) ? p.technologies : [],
                  repoUrl: p.githubUrl || null,
                  liveUrl: p.deploymentUrl || null,
                  source: "STUDENT_ENTERED" as any,
                }));
              if (rowsToCreate.length > 0) {
                await prisma.studentProject.createMany({ data: rowsToCreate }).catch(() => {});
              }
            })()
          );
        }

        // Sync Experience ONLY when experience array was sent
        if (Array.isArray(experience)) {
          parallelWrites.push(
            (async () => {
              await prisma.studentExperience
                .deleteMany({ where: { studentProfileId: dbProfile.id } })
                .catch(() => {});
              const rowsToCreate = experience
                .filter((e: any) => e?.role?.trim() || e?.company?.trim())
                .map((e: any) => ({
                  studentProfileId: dbProfile.id,
                  title: String(e.role || "Role").trim(),
                  company: String(e.company || "Company").trim(),
                  location: e.location || null,
                  startDate: e.startDate ? new Date(`${e.startDate}-01`) : null,
                  endDate: e.endDate && !e.current ? new Date(`${e.endDate}-01`) : null,
                  isCurrent: Boolean(e.current),
                  description: e.description || null,
                  source: "STUDENT_ENTERED" as any,
                }));
              if (rowsToCreate.length > 0) {
                await prisma.studentExperience.createMany({ data: rowsToCreate }).catch(() => {});
              }
            })()
          );
        }

        // Sync Skills ONLY when skills array was sent — preserving ID matches & exact renamed spelling/case!
        if (Array.isArray(skills)) {
          parallelWrites.push(
            (async () => {
              const catalog = await getCachedPrismaSkillCatalog(prisma).catch(() => null);
              const existingRows: any[] = Array.isArray(dbProfile.skills) ? dbProfile.skills : [];
              const byId = new Map<string, any>(existingRows.map((r) => [r.id, r]));
              const byLower = new Map<string, any>();
              for (const r of existingRows) {
                const nm = (r.rawSkillName || r.skill?.canonicalName || "").trim().toLowerCase();
                if (nm && !byLower.has(nm)) byLower.set(nm, r);
              }

              const resolveCatalogMatch = (
                rawName: string
              ): {
                skillId: string | null;
                canonicalName: string;
                reviewStatus: "CONFIRMED" | "NEEDS_REVIEW";
              } => {
                const lower = rawName.toLowerCase();
                if (catalog) {
                  const direct = catalog.byName.get(lower);
                  if (direct && catalog.validIds.has(direct.id)) {
                    return {
                      skillId: direct.id,
                      canonicalName: direct.canonicalName,
                      reviewStatus: "CONFIRMED",
                    };
                  }
                  const alias = catalog.byAlias.get(lower);
                  if (alias && catalog.validIds.has(alias.id)) {
                    return {
                      skillId: alias.id,
                      canonicalName: alias.canonicalName,
                      reviewStatus: "CONFIRMED",
                    };
                  }
                }
                for (const cand of KNOWN_CANONICAL_SKILLS) {
                  if (
                    cand.canonicalName.toLowerCase() === lower ||
                    cand.aliases.some((a) => a.toLowerCase() === lower)
                  ) {
                    const validId = catalog ? (catalog.validIds.has(cand.id) ? cand.id : null) : null;
                    return {
                      skillId: validId,
                      canonicalName: cand.canonicalName,
                      reviewStatus: "CONFIRMED",
                    };
                  }
                }
                return { skillId: null, canonicalName: rawName, reviewStatus: "NEEDS_REVIEW" };
              };

              const matchedExistingIds = new Set<string>();
              const updatePromises: Array<Promise<unknown>> = [];
              const createPayloads: any[] = [];

              for (const incoming of skills) {
                const rawTrimmed = String(incoming?.name || "").trim();
                if (!rawTrimmed) continue;
                const level = incoming?.level || "intermediate";

                const existingRow =
                  (incoming?.id ? byId.get(incoming.id) : null) ||
                  byLower.get(rawTrimmed.toLowerCase()) ||
                  null;

                if (existingRow) {
                  matchedExistingIds.add(existingRow.id);
                  const currentDisplayName = (
                    existingRow.rawSkillName ||
                    existingRow.skill?.canonicalName ||
                    ""
                  ).trim();
                  const nameChanged = currentDisplayName !== rawTrimmed;
                  const levelChanged = existingRow.proficiency !== level;

                  if (nameChanged || levelChanged) {
                    const resolved = nameChanged ? resolveCatalogMatch(rawTrimmed) : null;
                    // Only attach skillId when canonicalName matches the student's edited casing cleanly;
                    // otherwise keep skillId null so catalog canonicalName never reverts their custom spelling.
                    const nextSkillId =
                      nameChanged && resolved
                        ? resolved.canonicalName.toLowerCase() === rawTrimmed.toLowerCase()
                          ? resolved.skillId
                          : null
                        : existingRow.skillId;

                    updatePromises.push(
                      prisma.studentSkill
                        .update({
                          where: { id: existingRow.id },
                          data: {
                            rawSkillName: rawTrimmed,
                            proficiency: level,
                            ...(nameChanged
                              ? {
                                  skillId: nextSkillId,
                                  reviewStatus: resolved?.reviewStatus || "NEEDS_REVIEW",
                                }
                              : {}),
                          },
                        })
                        .catch(() => {})
                    );
                  }
                } else {
                  const resolved = resolveCatalogMatch(rawTrimmed);
                  createPayloads.push({
                    studentProfileId: dbProfile.id,
                    skillId: resolved.skillId,
                    rawSkillName: rawTrimmed,
                    proficiency: level,
                    source: "STUDENT_ENTERED" as any,
                    confirmed: true,
                    reviewStatus: resolved.reviewStatus,
                    verificationState: "CONFIRMED" as any,
                  });
                }
              }

              const idsToDelete = existingRows
                .filter((r) => !matchedExistingIds.has(r.id))
                .map((r) => r.id);

              const skillOps: Array<Promise<unknown>> = [...updatePromises];
              if (idsToDelete.length > 0) {
                skillOps.push(
                  prisma.studentSkill
                    .deleteMany({
                      where: { studentProfileId: dbProfile.id, id: { in: idsToDelete } },
                    })
                    .catch(() => {})
                );
              }
              if (createPayloads.length > 0) {
                skillOps.push(
                  prisma.studentSkill
                    .createMany({ data: createPayloads })
                    .catch(() => {})
                );
              }
              await Promise.all(skillOps);
            })()
          );
        }

        // Sync Resume ONLY when resume field was sent
        if (resume !== undefined) {
          parallelWrites.push(
            (async () => {
              if (resume === null) {
                await prisma.resumeVersion
                  .updateMany({
                    where: { resume: { studentId: user.id }, isActive: true },
                    data: { isActive: false },
                  })
                  .catch(() => {});
              } else if (resume?.fileName) {
                const [parentResumeExisting, prevCount] = await Promise.all([
                  prisma.resume
                    .findFirst({ where: { studentId: user.id }, orderBy: { createdAt: "desc" } })
                    .catch(() => null),
                  prisma.resumeVersion
                    .count({ where: { resume: { studentId: user.id } } })
                    .catch(() => 0),
                ]);

                const parentResume =
                  parentResumeExisting ??
                  (await prisma.resume.create({
                    data: {
                      studentId: user.id,
                      title: "Profile Resume",
                    },
                  }));

                const checksum = crypto
                  .createHash("sha256")
                  .update(resume.dataUrl || resume.fileName)
                  .digest("hex");

                let extractedTextValue: string | null = null;
                let extractedObj: { text: string; wordCount: number; extractor: "pdf" | "docx" | "text" } | null = null;
                if (resume.dataUrl) {
                  try {
                    const extracted = await extractTextFromResumePayload({
                      fileName: String(resume.fileName),
                      fileSize: Number(resume.fileSize || 0),
                      mimeType: String(resume.mimeType || "application/pdf"),
                      dataUrl: String(resume.dataUrl),
                    });
                    if (extracted.wordCount >= 15) {
                      extractedTextValue = extracted.text;
                      extractedObj = extracted;
                    }
                  } catch {
                    // Non-fatal text extraction
                  }
                }

                await prisma.resumeVersion.updateMany({
                  where: { resume: { studentId: user.id }, isActive: true },
                  data: { isActive: false },
                });

                await prisma.resumeVersion.create({
                  data: {
                    resumeId: parentResume.id,
                    versionNumber: prevCount + 1,
                    originalFileName: String(resume.fileName),
                    mimeType: String(resume.mimeType || "application/pdf"),
                    fileSize: Number(resume.fileSize || 0),
                    storageKey: `profile_${user.id}_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`,
                    checksum,
                    status: "ready",
                    isActive: true,
                    uploadedAt: resume.uploadedAt ? new Date(resume.uploadedAt) : new Date(),
                    parsedAt: new Date(),
                    extractedText: extractedTextValue,
                    parsedData: { dataUrl: resume.dataUrl || "" },
                  },
                });

                if (extractedObj) {
                  setCachedValue(
                    "resume_text",
                    user.id,
                    {
                      resumeMeta: {
                        fileName: String(resume.fileName),
                        fileSize: Number(resume.fileSize || 0),
                        mimeType: String(resume.mimeType || "application/pdf"),
                        uploadedAt: resume.uploadedAt || new Date().toISOString(),
                        dataUrl: "",
                      },
                      extracted: extractedObj,
                    },
                    30 * 60 * 1000
                  );
                }
              }
            })()
          );
        }
      }

      await Promise.all(parallelWrites);
    } catch (syncErr) {
      console.warn("[profile/student] Supabase sync warning:", syncErr);
    }

    invalidateStudentDataCaches(user.id);
    invalidateRecommendedCache(user.id);

    return NextResponse.json({
      success: true,
      profile: {
        ...profile,
        college: (profile as any).college ?? profile.institution,
        branch: (profile as any).branch ?? profile.department,
      },
    });
  } catch (error) {
    return handleAuthError(error);
  }
}
