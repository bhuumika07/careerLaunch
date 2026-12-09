// src/app/api/student/skills/route.ts
export const dynamic = "force-dynamic";

import type { NextRequest } from "next/server";
import { requireRole, handleAuthError } from "@/lib/auth/authorization";
import {
  extendedProfileService,
  StudentSkillInputSchema,
} from "@/lib/services/student/extendedProfileService";
import { personalizedJsonResponse } from "@/lib/api/response";
import { invalidateStudentDataCaches } from "@/lib/cache/serverCache";
import { invalidateRecommendedCache } from "@/lib/services/matching/matchingService";

/**
 * GET /api/student/skills
 * Retrieves skills for the authenticated student.
 */
export async function GET(req: NextRequest) {
  try {
    const { user } = await requireRole(["student"], req);
    const skills = await extendedProfileService.getStudentSkills(user.id);

    return personalizedJsonResponse({
      success: true,
      skills,
    });
  } catch (error) {
    return handleAuthError(error);
  }
}

/**
 * POST /api/student/skills
 * Adds or updates a student skill with alias resolution and duplicate prevention.
 */
export async function POST(req: NextRequest) {
  try {
    const { user } = await requireRole(["student"], req);
    const body = await req.json();

    const validation = StudentSkillInputSchema.safeParse(body);
    if (!validation.success) {
      return personalizedJsonResponse(
        {
          success: false,
          error: "Validation failed",
          details: validation.error.flatten(),
        },
        { status: 400 }
      );
    }

    const explicitCategory: "technical" | "non-technical" | undefined =
      body?.category === "non-technical"
        ? "non-technical"
        : body?.category === "technical"
        ? "technical"
        : undefined;

    const savedSkill = await extendedProfileService.addOrUpdateStudentSkill(
      user.id,
      validation.data,
      explicitCategory ? { category: explicitCategory } : undefined
    );

    const targetCategory: "technical" | "non-technical" =
      explicitCategory ?? (savedSkill.category === "soft_skills" ? "non-technical" : "technical");

    // Fallback metadata update only if category wasn't supplied explicitly and resolved to non-technical
    if (!explicitCategory && targetCategory === "non-technical") {
      try {
        const { prisma } = await import("@/lib/prisma");
        const dbProfile = await (prisma.studentProfile as any)
          .findUnique({
            where: { userId: user.id },
            select: { id: true, fieldMetadata: true },
          })
          .catch(() => null);

        if (dbProfile) {
          const existingMeta =
            dbProfile.fieldMetadata && typeof dbProfile.fieldMetadata === "object"
              ? { ...(dbProfile.fieldMetadata as Record<string, any>) }
              : {};
          const existingCategories =
            existingMeta.skillCategories && typeof existingMeta.skillCategories === "object"
              ? { ...(existingMeta.skillCategories as Record<string, string>) }
              : {};

          const savedKey = savedSkill.name.trim().toLowerCase();
          const inputKey = validation.data.name.trim().toLowerCase();
          if (savedKey) existingCategories[savedKey] = targetCategory;
          if (inputKey) existingCategories[inputKey] = targetCategory;
          existingMeta.skillCategories = existingCategories;

          await (prisma.studentProfile as any)
            .update({
              where: { id: dbProfile.id },
              data: { fieldMetadata: existingMeta },
            })
            .catch(() => {});
        }
      } catch {
        // Non-fatal metadata sync
      }
    }

    // Keep legacy studentProfiles.skills in sync so My Profile displays newly added skills immediately
    try {
      const { readDb, writeDb } = await import("@/lib/db");
      const db = readDb();
      const idx = (db.studentProfiles || []).findIndex((p) => p.userId === user.id);
      if (idx >= 0) {
        const currentSkills = db.studentProfiles[idx].skills || [];
        const savedKey = savedSkill.name.trim().toLowerCase();
        const inputKey = validation.data.name.trim().toLowerCase();
        const existingIdx = currentSkills.findIndex((s) => {
          const k = s.name.trim().toLowerCase();
          return k === savedKey || k === inputKey;
        });
        if (existingIdx >= 0) {
          currentSkills[existingIdx].category = targetCategory;
        } else {
          currentSkills.push({
            id: savedSkill.id,
            name: savedSkill.name,
            category: targetCategory,
            level: (savedSkill.proficiency as any) || "intermediate",
            status: savedSkill.verificationState === "VERIFIED" ? "verified" : "self_declared",
          });
        }
        db.studentProfiles[idx].skills = currentSkills;
        db.studentProfiles[idx].updatedAt = new Date().toISOString();
        writeDb(db);
      }
    } catch {
      // Non-fatal sync
    }

    invalidateStudentDataCaches(user.id);
    invalidateRecommendedCache(user.id);

    return personalizedJsonResponse({
      success: true,
      skill: {
        ...savedSkill,
        category: targetCategory,
      },
    });
  } catch (error) {
    return handleAuthError(error);
  }
}

/**
 * DELETE /api/student/skills
 * Removes a skill from the authenticated student's profile.
 * Identifiers taken exclusively from server-verified session + request body/query.
 */
export async function DELETE(req: NextRequest) {
  try {
    const { user } = await requireRole(["student"], req);

    let idOrName = "";
    const { searchParams } = new URL(req.url);
    const queryId = searchParams.get("id") || searchParams.get("name");

    if (queryId) {
      idOrName = queryId;
    } else {
      try {
        const body = await req.json();
        idOrName = body.id || body.name || "";
      } catch {
        // body may be empty
      }
    }

    if (!idOrName) {
      return personalizedJsonResponse(
        { success: false, error: "Skill id or name is required for deletion." },
        { status: 400 }
      );
    }

    const existingSkills = await extendedProfileService.getStudentSkills(user.id).catch(() => []);
    const targetLower = idOrName.trim().toLowerCase();
    const matched = existingSkills.find(
      (s) =>
        s.id === idOrName ||
        s.skillId === idOrName ||
        s.name.trim().toLowerCase() === targetLower
    );
    const matchedNameLower = matched?.name?.trim().toLowerCase() || targetLower;

    await extendedProfileService.removeStudentSkill(user.id, idOrName);

    // Keep legacy studentProfiles.skills and fieldMetadata.skillCategories in sync on deletion
    try {
      const { prisma } = await import("@/lib/prisma");
      const dbProfile = await (prisma.studentProfile as any)
        .findUnique({
          where: { userId: user.id },
          select: { id: true, fieldMetadata: true },
        })
        .catch(() => null);
      if (dbProfile?.fieldMetadata?.skillCategories) {
        const nextMeta = { ...(dbProfile.fieldMetadata as Record<string, any>) };
        const nextCats = { ...(nextMeta.skillCategories as Record<string, string>) };
        delete nextCats[targetLower];
        delete nextCats[matchedNameLower];
        nextMeta.skillCategories = nextCats;
        await (prisma.studentProfile as any)
          .update({
            where: { id: dbProfile.id },
            data: { fieldMetadata: nextMeta },
          })
          .catch(() => {});
      }
    } catch {
      // Non-fatal metadata cleanup
    }

    try {
      const { readDb, writeDb } = await import("@/lib/db");
      const db = readDb();
      const idx = (db.studentProfiles || []).findIndex((p) => p.userId === user.id);
      if (idx >= 0 && Array.isArray(db.studentProfiles[idx].skills)) {
        db.studentProfiles[idx].skills = db.studentProfiles[idx].skills.filter(
          (s) =>
            s.id !== idOrName &&
            s.name.trim().toLowerCase() !== targetLower &&
            s.name.trim().toLowerCase() !== matchedNameLower
        );
        db.studentProfiles[idx].updatedAt = new Date().toISOString();
        writeDb(db);
      }
    } catch {
      // Non-fatal legacy sync
    }

    invalidateStudentDataCaches(user.id);
    invalidateRecommendedCache(user.id);

    return personalizedJsonResponse({
      success: true,
      message: `Skill ${idOrName} removed successfully.`,
    });
  } catch (error) {
    return handleAuthError(error);
  }
}
