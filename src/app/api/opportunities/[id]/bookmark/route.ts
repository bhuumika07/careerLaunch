export const dynamic = "force-dynamic";

import { NextRequest, NextResponse } from "next/server";
import { readDb, writeDb, BookmarkRecord } from "@/lib/db";
import { requireAuth, handleAuthError } from "@/lib/auth-guard";
import { prisma } from "@/lib/prisma";
import { invalidateCacheKey } from "@/lib/cache/serverCache";

async function removeBookmarkEverywhere(userId: string, opportunityId: string) {
  try {
    await (prisma as any).bookmark.deleteMany({
      where: { userId, opportunityId },
    });
  } catch (err) {
    console.warn("[bookmark] Prisma bookmark.deleteMany failed:", err);
  }

  try {
    await prisma.application.deleteMany({
      where: { userId, opportunityId, status: "saved" },
    });
  } catch {
    // ignore if no saved application
  }

  try {
    const db = readDb();
    db.bookmarks = (db.bookmarks || []).filter(
      (b) => !(b.userId === userId && b.opportunityId === opportunityId)
    );
    writeDb(db);
  } catch {
    // ignore read-only FS
  }
}

// POST /api/opportunities/[id]/bookmark - Toggle bookmark in Supabase PostgreSQL (with db.json fallback)
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { user } = await requireAuth(req);
    const { id } = await params;

    let isBookmarked = false;
    let handledInPrisma = false;

    try {
      const existing = await (prisma as any).bookmark.findFirst({
        where: { userId: user.id, opportunityId: id },
      });

      if (existing) {
        await removeBookmarkEverywhere(user.id, id);
        isBookmarked = false;
      } else {
        try {
          await (prisma as any).bookmark.create({
            data: { userId: user.id, opportunityId: id },
          });
        } catch (createErr: any) {
          // Handle race/unique constraint cleanly
          if (createErr?.code !== "P2002") throw createErr;
        }
        isBookmarked = true;
      }
      handledInPrisma = true;
    } catch (err) {
      console.warn("[bookmark] Prisma toggle failed, falling back to db.json:", err);
    }

    // Keep db.json in sync as fallback
    try {
      const db = readDb();
      const existingIndex = (db.bookmarks || []).findIndex(
        (b) => b.userId === user.id && b.opportunityId === id
      );

      if (handledInPrisma) {
        if (isBookmarked && existingIndex === -1) {
          db.bookmarks.push({
            id: `bm_${Date.now()}`,
            userId: user.id,
            opportunityId: id,
            savedAt: new Date().toISOString(),
          });
          writeDb(db);
        }
      } else {
        if (existingIndex > -1) {
          db.bookmarks.splice(existingIndex, 1);
          isBookmarked = false;
        } else {
          const newBookmark: BookmarkRecord = {
            id: `bm_${Date.now()}`,
            userId: user.id,
            opportunityId: id,
            savedAt: new Date().toISOString(),
          };
          db.bookmarks.push(newBookmark);
          isBookmarked = true;
        }
        writeDb(db);
      }
    } catch {
      // ignore local fallback write error on read-only FS
    }

    invalidateCacheKey("student_saved", user.id);

    return NextResponse.json({
      success: true,
      bookmarked: isBookmarked,
      message: isBookmarked ? "Opportunity bookmarked." : "Bookmark removed.",
    });
  } catch (error) {
    return handleAuthError(error);
  }
}

// DELETE /api/opportunities/[id]/bookmark - Explicitly remove bookmark
export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { user } = await requireAuth(req);
    const { id } = await params;

    await removeBookmarkEverywhere(user.id, id);
    invalidateCacheKey("student_saved", user.id);

    return NextResponse.json({
      success: true,
      bookmarked: false,
      message: "Bookmark removed.",
    });
  } catch (error) {
    return handleAuthError(error);
  }
}
