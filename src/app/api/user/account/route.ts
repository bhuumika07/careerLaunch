import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma, withPrismaRetry } from "@/lib/prisma";
import { readDb, writeDb } from "@/lib/db";
import { requireAuth, handleAuthError } from "@/lib/auth-guard";
import { comparePassword, hashPassword } from "@/lib/auth-utils";
import { destroySession, invalidateSessionCache } from "@/lib/session";

const updateProfileSchema = z.object({
  name: z.string().trim().min(2, "Name must be at least 2 characters").optional(),
  avatarUrl: z.string().optional(),
});

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, "Current password is required"),
  newPassword: z.string().min(8, "New password must be at least 8 characters"),
});

const deactivateSchema = z.object({
  password: z.string().min(1, "Password confirmation is required"),
  reason: z.string().optional(),
});

// GET: Current account details
export async function GET(req: NextRequest) {
  try {
    const { user } = await requireAuth(req);
    return NextResponse.json({
      success: true,
      account: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
        status: user.status,
        emailVerified: user.emailVerified,
        avatarUrl: user.avatarUrl,
        createdAt: user.createdAt,
      },
    });
  } catch (error) {
    return handleAuthError(error);
  }
}

// PUT: Update name, avatar, or password
export async function PUT(req: NextRequest) {
  try {
    const { user } = await requireAuth(req);
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return NextResponse.json({ success: false, error: "Invalid request payload" }, { status: 400 });
    }

    // Check if changing password
    if (body.currentPassword && body.newPassword) {
      const result = changePasswordSchema.safeParse(body);
      if (!result.success) {
        return NextResponse.json(
          { success: false, error: result.error.issues[0]?.message || "Invalid password data" },
          { status: 400 }
        );
      }

      const isCurrentValid = user.passwordHash
        ? await comparePassword(result.data.currentPassword, user.passwordHash)
        : false;
      if (!isCurrentValid) {
        return NextResponse.json(
          { success: false, error: "Incorrect current password." },
          { status: 400 }
        );
      }

      const newHash = await hashPassword(result.data.newPassword);
      let updatedInPrisma = false;

      try {
        await withPrismaRetry(
          () =>
            prisma.user.update({
              where: { id: user.id },
              data: { passwordHash: newHash },
            }),
          { retries: 1, delayMs: 150 }
        );
        updatedInPrisma = true;
      } catch (err) {
        console.warn("[user/account] Failed updating password in Prisma:", err);
      }

      try {
        const db = readDb();
        const dbUser = db.users?.find((u) => u.id === user.id);
        if (dbUser) {
          dbUser.passwordHash = newHash;
          dbUser.updatedAt = new Date().toISOString();
          writeDb(db);
        } else if (!updatedInPrisma) {
          return NextResponse.json({ success: false, error: "User not found" }, { status: 404 });
        }
      } catch {
        if (!updatedInPrisma) {
          return NextResponse.json({ success: false, error: "Failed to update password." }, { status: 500 });
        }
      }

      invalidateSessionCache(undefined, user.id);

      return NextResponse.json({
        success: true,
        message: "Password updated successfully.",
      });
    }

    // Otherwise update profile info
    const result = updateProfileSchema.safeParse(body);
    if (!result.success) {
      return NextResponse.json(
        { success: false, error: result.error.issues[0]?.message || "Validation failed" },
        { status: 400 }
      );
    }

    let updatedAccount: { id: string; name: string; email: string; role: string; avatarUrl?: string | null } | null = null;
    try {
      const updated = await withPrismaRetry(
        () =>
          prisma.user.update({
            where: { id: user.id },
            data: {
              ...(result.data.name ? { name: result.data.name } : {}),
              ...(result.data.avatarUrl !== undefined ? { avatarUrl: result.data.avatarUrl } : {}),
            },
            select: { id: true, name: true, email: true, role: true, avatarUrl: true },
          }),
        { retries: 1, delayMs: 150 }
      );
      updatedAccount = {
        id: updated.id,
        name: updated.name || "",
        email: updated.email,
        role: updated.role,
        avatarUrl: updated.avatarUrl,
      };
    } catch (err) {
      console.warn("[user/account] Failed updating profile in Prisma:", err);
    }

    try {
      const db = readDb();
      const dbUser = db.users?.find((u) => u.id === user.id);
      if (dbUser) {
        if (result.data.name) dbUser.name = result.data.name;
        if (result.data.avatarUrl !== undefined) dbUser.avatarUrl = result.data.avatarUrl;
        dbUser.updatedAt = new Date().toISOString();
        writeDb(db);
        if (!updatedAccount) {
          updatedAccount = {
            id: dbUser.id,
            name: dbUser.name,
            email: dbUser.email,
            role: dbUser.role,
            avatarUrl: dbUser.avatarUrl,
          };
        }
      }
    } catch {
      // Ignore file sync error when Prisma updated
    }

    if (!updatedAccount) {
      return NextResponse.json({ success: false, error: "User not found" }, { status: 404 });
    }

    invalidateSessionCache(undefined, user.id);

    return NextResponse.json({
      success: true,
      message: "Account settings saved successfully.",
      account: updatedAccount,
    });
  } catch (error) {
    return handleAuthError(error);
  }
}

// DELETE: Deactivate account
export async function DELETE(req: NextRequest) {
  try {
    const { user } = await requireAuth(req);
    const body = await req.json().catch(() => null);
    const result = deactivateSchema.safeParse(body);

    if (!result.success) {
      return NextResponse.json(
        { success: false, error: "Password confirmation is required to deactivate account." },
        { status: 400 }
      );
    }

    const isPasswordValid = user.passwordHash
      ? await comparePassword(result.data.password, user.passwordHash)
      : false;
    if (!isPasswordValid) {
      return NextResponse.json(
        { success: false, error: "Incorrect password. Deactivation cancelled." },
        { status: 400 }
      );
    }

    try {
      await prisma.$transaction([
        prisma.user.update({
          where: { id: user.id },
          data: { status: "deactivated" },
        }),
        prisma.session.deleteMany({
          where: { userId: user.id },
        }),
      ]);
    } catch (err) {
      console.warn("[user/account] Failed deactivating user in Prisma:", err);
    }

    try {
      const db = readDb();
      const dbUser = db.users?.find((u) => u.id === user.id);
      if (dbUser) {
        dbUser.status = "deactivated";
        dbUser.updatedAt = new Date().toISOString();
      }
      if (db.sessions) {
        db.sessions = db.sessions.filter((s) => s.userId !== user.id);
      }
      writeDb(db);
    } catch {
      // Ignore file fallback failure
    }

    invalidateSessionCache(undefined, user.id);
    await destroySession();

    return NextResponse.json({
      success: true,
      message: "Your account has been deactivated. We're sorry to see you go.",
      redirectTo: "/",
    });
  } catch (error) {
    return handleAuthError(error);
  }
}
