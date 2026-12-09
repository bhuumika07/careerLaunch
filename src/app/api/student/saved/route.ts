// src/app/api/student/saved/route.ts
export const dynamic = "force-dynamic";

import { after, type NextRequest } from "next/server";
import { requireRole, handleAuthError } from "@/lib/auth/authorization";
import { prisma } from "@/lib/prisma";
import { readDb } from "@/lib/db";
import { personalizedJsonResponse } from "@/lib/api/response";
import { checkAndNotifyExpiredOpportunities } from "@/lib/services/notifications/deadlineNotificationService";
import { getOrLoadCached } from "@/lib/cache/serverCache";

const SAVED_OPP_SELECT = {
  id: true,
  title: true,
  organizationName: true,
  locationCity: true,
  locationState: true,
  locationCountry: true,
  workMode: true,
  lifecycleStatus: true,
  applicationUrl: true,
  sourceUrl: true,
  applicationDeadline: true,
};

function formatDeadlineInfo(deadlineVal: Date | string | null | undefined, now: number) {
  let deadlineAlert: string | null = "Rolling application";
  let isExpired = false;
  let deadlineIso: string | null = null;

  if (deadlineVal) {
    const deadlineTime = new Date(deadlineVal).getTime();
    if (!isNaN(deadlineTime)) {
      deadlineIso = new Date(deadlineTime).toISOString();
      const diffHours = Math.round((deadlineTime - now) / (1000 * 60 * 60));
      if (diffHours < 0) {
        isExpired = true;
        deadlineAlert = "Deadline passed";
      } else if (diffHours <= 24) {
        deadlineAlert = "Closes today";
      } else {
        const days = Math.ceil(diffHours / 24);
        deadlineAlert = `Closes in ${days} days`;
      }
    }
  }

  return { deadlineAlert, isExpired, deadlineIso };
}

/**
 * GET /api/student/saved
 * Retrieves bookmarked/saved opportunities for the authenticated student from Supabase PostgreSQL
 * and merges/backfills any legacy db.json bookmarks so pre-migration saves are never lost.
 */
export async function GET(req: NextRequest) {
  try {
    const { user } = await requireRole(["student"], req);
    const now = Date.now();
    const isRealPrisma = typeof (prisma as any)?.$disconnect === "function";

    try {
      after(() => {
        checkAndNotifyExpiredOpportunities(user.id).catch(() => {});
      });
    } catch {
      // Ignore outside Next.js request scope (e.g., direct handler invocation in tests)
    }

    const saved = await getOrLoadCached<any[]>(
      "student_saved",
      user.id,
      async () => {
        // 1. Query Supabase Bookmark table + Application(status='saved')
        let prismaBookmarks: any[] = [];
        let savedApps: any[] = [];
        try {
          [prismaBookmarks, savedApps] = await Promise.all([
            (prisma as any).bookmark
              .findMany({
                where: { userId: user.id },
                include: { opportunity: { select: SAVED_OPP_SELECT } },
                orderBy: { createdAt: "desc" },
              })
              .catch(() => []),
            prisma.application
              .findMany({
                where: { userId: user.id, status: "saved" },
                include: { opportunity: { select: SAVED_OPP_SELECT } },
                orderBy: { createdAt: "desc" },
              })
              .catch(() => []),
          ]);
        } catch {
          prismaBookmarks = [];
          savedApps = [];
        }

        // 2. One-time migration: only read db.json & backfill if user has 0 rows in Supabase Bookmark table
        let legacyBookmarks: any[] = [];
        let legacyDb: any = null;
        if (prismaBookmarks.length === 0) {
          legacyDb = readDb();
          legacyBookmarks = (legacyDb.bookmarks || []).filter((b: any) => b.userId === user.id);
          if (legacyBookmarks.length > 0) {
            try {
              await (prisma as any).bookmark.createMany({
                data: legacyBookmarks.map((b: any) => ({
                  userId: user.id,
                  opportunityId: b.opportunityId,
                })),
                skipDuplicates: true,
              });
              prismaBookmarks = await (prisma as any).bookmark
                .findMany({
                  where: { userId: user.id },
                  include: { opportunity: { select: SAVED_OPP_SELECT } },
                  orderBy: { createdAt: "desc" },
                })
                .catch(() => []);
            } catch {
              // Ignore if opportunityId doesn't exist in PostgreSQL Opportunity table
            }
          }
        }

        const seenOppIds = new Set<string>();
        const list: any[] = [];

        for (const bm of [...prismaBookmarks, ...savedApps]) {
          const opp = bm.opportunity;
          if (!opp || seenOppIds.has(opp.id)) continue;
          seenOppIds.add(opp.id);

          const { deadlineAlert, isExpired, deadlineIso } = formatDeadlineInfo(
            opp.applicationDeadline || opp.deadline,
            now
          );

          const locationStr = opp.locationCity
            ? `${opp.locationCity}${opp.locationState ? `, ${opp.locationState}` : ""}`
            : opp.locationCountry || opp.location || "India";

          list.push({
            bookmarkId: bm.id,
            savedAt: bm.createdAt.toISOString(),
            opportunity: {
              id: opp.id,
              title: opp.title,
              org: opp.organizationName || opp.org || "Company",
              employer: opp.organizationName || opp.org || "Company",
              location: locationStr,
              workMode: opp.workMode,
              workplaceType: opp.workMode,
              status: opp.lifecycleStatus === "removed" ? "closed" : opp.lifecycleStatus || "active",
              applicationUrl: opp.sourceUrl || opp.applicationUrl || "",
              deadline: deadlineIso,
              deadlineAlert,
              isExpired,
            },
          });
        }

        // 3. Fallback to legacy db.json bookmarks only if Supabase Bookmark table had none
        if (prismaBookmarks.length === 0 && legacyDb) {
          for (const bm of legacyBookmarks) {
            if (seenOppIds.has(bm.opportunityId)) continue;
            const opp: any = (legacyDb.opportunities || []).find((o: any) => o.id === bm.opportunityId);
            if (!opp) continue;
            seenOppIds.add(opp.id);

            const { deadlineAlert, isExpired, deadlineIso } = formatDeadlineInfo(opp.deadline, now);

            list.push({
              bookmarkId: bm.id,
              savedAt: bm.savedAt,
              opportunity: {
                id: opp.id,
                title: opp.title,
                org: opp.org || opp.employer || "Company",
                employer: opp.org || opp.employer || "Company",
                location: opp.location || "India",
                workMode: opp.workMode,
                workplaceType: opp.workMode,
                status: opp.status || "active",
                applicationUrl: opp.sourceUrl || opp.applicationUrl || "",
                deadline: deadlineIso,
                deadlineAlert,
                isExpired,
              },
            });
          }
        }

        return list;
      },
      {
        softTtlMs: 2 * 60 * 1000,
        hardTtlMs: 10 * 60 * 1000,
        skipCache: !isRealPrisma,
      }
    );

    return personalizedJsonResponse({
      success: true,
      saved,
    });
  } catch (error) {
    return handleAuthError(error);
  }
}
