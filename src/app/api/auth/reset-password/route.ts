import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma, withPrismaRetry } from "@/lib/prisma";
import { hashPassword } from "@/lib/auth-utils";
import { invalidateSessionCache } from "@/lib/session";
import { resetRateLimit } from "@/lib/rate-limit";

const resetSchema = z.object({
  token: z.string().min(1, "Reset token is required"),
  password: z.string().min(8, "Password must be at least 8 characters"),
});

/**
 * GET /api/auth/reset-password?token=...
 * Validates whether a reset token is unused and unexpired before the user fills the form.
 */
export async function GET(req: NextRequest) {
  try {
    const token = new URL(req.url).searchParams.get("token")?.trim() || "";
    if (!token) {
      return NextResponse.json(
        { valid: false, code: "TOKEN_MISSING", error: "Reset token is missing. Please request a new reset link." },
        { status: 400 }
      );
    }

    const tokenRecord = await withPrismaRetry(
      () => prisma.verificationToken.findUnique({ where: { token } }),
      { retries: 1, delayMs: 120 }
    );

    if (!tokenRecord || tokenRecord.type !== "password_reset") {
      return NextResponse.json(
        {
          valid: false,
          code: "TOKEN_INVALID",
          error: "This reset link is invalid or was replaced by a newer reset request.",
        },
        { status: 400 }
      );
    }

    if (tokenRecord.used) {
      return NextResponse.json(
        {
          valid: false,
          code: "TOKEN_USED",
          error:
            "This reset link has already been used. If you already updated your password, try signing in with your new password or request a new link.",
        },
        { status: 400 }
      );
    }

    if (tokenRecord.expiresAt < new Date()) {
      return NextResponse.json(
        {
          valid: false,
          code: "TOKEN_EXPIRED",
          error: "This password reset link has expired. Please request a new one.",
        },
        { status: 400 }
      );
    }

    return NextResponse.json({ valid: true });
  } catch (error) {
    console.error("Verify reset token API error:", error);
    return NextResponse.json(
      { valid: false, code: "SERVER_ERROR", error: "Unable to validate reset link right now." },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => null);
    const result = resetSchema.safeParse(body);

    if (!result.success) {
      return NextResponse.json(
        { success: false, error: result.error.issues[0]?.message || "Validation failed" },
        { status: 400 }
      );
    }

    const token = result.data.token.trim();
    const password = result.data.password;
    const now = new Date();

    const tokenRecord = await withPrismaRetry(
      () =>
        prisma.verificationToken.findUnique({
          where: { token },
        }),
      { retries: 1, delayMs: 150 }
    );

    if (!tokenRecord || tokenRecord.type !== "password_reset") {
      return NextResponse.json(
        {
          success: false,
          code: "TOKEN_INVALID",
          error: "Invalid reset token or superseded by a newer reset link.",
        },
        { status: 400 }
      );
    }

    if (tokenRecord.used) {
      return NextResponse.json(
        {
          success: false,
          code: "TOKEN_USED",
          error:
            "This reset link has already been used. If you already updated your password, sign in with your new password or request a new link.",
        },
        { status: 400 }
      );
    }

    if (tokenRecord.expiresAt < now) {
      return NextResponse.json(
        {
          success: false,
          code: "TOKEN_EXPIRED",
          error: "This password reset link has expired. Please request a new one.",
        },
        { status: 400 }
      );
    }

    const newHash = await hashPassword(password);

    let updatedUser: { id: string; email: string };
    try {
      const [, userRow] = await prisma.$transaction([
        prisma.verificationToken.update({
          where: { id: tokenRecord.id, used: false },
          data: { used: true },
        }),
        prisma.user.update({
          where: { id: tokenRecord.userId },
          data: { passwordHash: newHash },
          select: { id: true, email: true },
        }),
        prisma.session.deleteMany({
          where: { userId: tokenRecord.userId },
        }),
      ]);
      updatedUser = userRow;
    } catch (txErr: any) {
      if (txErr?.code === "P2025") {
        return NextResponse.json(
          {
            success: false,
            code: "TOKEN_USED",
            error:
              "This reset link has already been used. Sign in with your new password or request a new reset link.",
          },
          { status: 400 }
        );
      }
      throw txErr;
    }

    // Invalidate existing sessions and clear any login lockout for this email
    invalidateSessionCache(undefined, tokenRecord.userId);
    resetRateLimit(`login:${updatedUser.email.toLowerCase().trim()}`);

    // Keep local db.json user/session fallback in sync if present
    try {
      const { readDb, writeDb } = await import("@/lib/db");
      const db = readDb();
      let changed = false;
      const fileUser = (db.users || []).find((u) => u.id === tokenRecord.userId);
      if (fileUser) {
        fileUser.passwordHash = newHash;
        changed = true;
      }
      if (Array.isArray(db.sessions)) {
        const before = db.sessions.length;
        db.sessions = db.sessions.filter((s) => s.userId !== tokenRecord.userId);
        if (db.sessions.length !== before) changed = true;
      }
      if (changed) writeDb(db);
    } catch {
      // Ignore on read-only deployment filesystems
    }

    return NextResponse.json({
      success: true,
      message: "Your password has been reset successfully. Please sign in with your new password.",
      redirectTo: "/login?reset=success",
    });
  } catch (error) {
    console.error("Reset password API error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to reset password." },
      { status: 500 }
    );
  }
}
