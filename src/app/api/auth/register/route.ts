import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import crypto from "crypto";
import { prisma, withPrismaRetry, getPrismaErrorCode } from "@/lib/prisma";
import { readDb, writeDb, type User } from "@/lib/db";
import { hashPassword } from "@/lib/auth-utils";
import { createSession, applySessionCookies, type Role } from "@/lib/session";
import { getAppBaseUrl, isEmailServiceConfigured, sendAuthEmail } from "@/lib/email/mailer";

const registerSchema = z.object({
  name: z.string().trim().min(2, "Name must be at least 2 characters"),
  email: z.string().email("Invalid email address"),
  password: z.string().min(8, "Password must be at least 8 characters"),
  role: z.enum(["student", "job_seeker"]),
  termsAccepted: z.boolean().refine((val) => val === true, "You must accept the Terms of Service"),
});

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => null);
    const result = registerSchema.safeParse(body);

    if (!result.success) {
      return NextResponse.json(
        {
          success: false,
          error: result.error.issues[0]?.message || "Validation failed",
          errors: result.error.flatten().fieldErrors,
        },
        { status: 400 }
      );
    }

    const { name, email, password, role } = result.data;
    const normalizedEmail = email.toLowerCase().trim();

    let userCreatedInPrisma = false;
    let prismaUnavailable = false;
    let newUser: { id: string; name: string; email: string; role: string; status: string; onboardingCompleted: boolean } | null = null;
    const passwordHash = await hashPassword(password);
    const userId = `usr_${role}_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
    const now = new Date().toISOString();
    const verificationToken = crypto.randomBytes(32).toString("hex");

    // 1. Try PostgreSQL via Prisma using a single atomic nested write (avoids PgBouncer interactive tx timeouts)
    try {
      const existing = await withPrismaRetry(
        () =>
          prisma.user.findUnique({
            where: { email: normalizedEmail },
            select: { id: true, emailVerified: true },
          }),
        { retries: 1, delayMs: 150 }
      );

      if (existing) {
        return NextResponse.json(
          {
            success: false,
            error: existing.emailVerified
              ? "An account with this email address already exists."
              : "An account with this email already exists and awaits verification. Sign in to resend your verification email.",
            code: "EMAIL_EXISTS",
          },
          { status: 409 }
        );
      }

      const created = await withPrismaRetry(
        () =>
          prisma.user.create({
            data: {
              id: userId,
              name,
              email: normalizedEmail,
              passwordHash,
              role,
              status: "active",
              emailVerified: false,
              onboardingCompleted: false,
              studentProfile: {
                create: {
                  college: null,
                  degree: null,
                  branch: null,
                  currentYear: null,
                  graduationYear: null,
                  cgpa: null,
                  fieldMetadata: {},
                },
              },
              verificationTokens: {
                create: {
                  id: `tok_${crypto.randomBytes(8).toString("hex")}`,
                  token: verificationToken,
                  email: normalizedEmail,
                  type: "email_verification",
                  expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
                  used: false,
                },
              },
            },
          }),
        { retries: 1, delayMs: 150 }
      );

      newUser = {
        id: created.id,
        name: created.name || name,
        email: created.email,
        role: created.role,
        status: created.status,
        onboardingCompleted: created.onboardingCompleted,
      };
      userCreatedInPrisma = true;
    } catch (prismaErr: unknown) {
      if (getPrismaErrorCode(prismaErr) === "P2002") {
        return NextResponse.json(
          {
            success: false,
            error: "An account with this email address already exists.",
            code: "EMAIL_EXISTS",
          },
          { status: 409 }
        );
      }
      prismaUnavailable = true;
      console.warn("[register] Prisma error:", prismaErr);
    }

    // 2. Fallback to local file store ONLY when DATABASE_URL is not configured (pure local offline dev).
    // If DATABASE_URL is configured and Prisma is down, fail cleanly with 503 instead of creating split-brain db.json accounts.
    if (!userCreatedInPrisma && prismaUnavailable) {
      if (process.env.DATABASE_URL) {
        return NextResponse.json(
          {
            success: false,
            error: "Database connection is temporarily busy. Please try creating your account again in a few seconds.",
            code: "DB_UNAVAILABLE",
          },
          { status: 503 }
        );
      }

      const db = readDb();
      if (!db.users) db.users = [];
      const fileExisting = db.users.find((u) => u.email.toLowerCase() === normalizedEmail);

      if (fileExisting) {
        return NextResponse.json(
          {
            success: false,
            error: "An account with this email address already exists.",
            code: "EMAIL_EXISTS",
          },
          { status: 409 }
        );
      }

      const fileUser: User = {
        id: userId,
        name,
        email: normalizedEmail,
        passwordHash,
        role: role as Role,
        status: "active",
        emailVerified: false,
        onboardingCompleted: false,
        createdAt: now,
        updatedAt: now,
      };

      db.users.push(fileUser);

      if (!db.studentProfiles) db.studentProfiles = [];
      db.studentProfiles.push({
        userId,
        skills: [],
        projects: [],
        experience: [],
        certifications: [],
        achievements: [],
        updatedAt: now,
      });

      if (!db.verificationTokens) db.verificationTokens = [];
      db.verificationTokens.push({
        id: `vt_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`,
        token: verificationToken,
        userId,
        email: normalizedEmail,
        type: "email_verification",
        expiresAt: Date.now() + 24 * 60 * 60 * 1000,
        used: false,
        createdAt: now,
      });

      writeDb(db);

      newUser = {
        id: fileUser.id,
        name: fileUser.name,
        email: fileUser.email,
        role: fileUser.role,
        status: fileUser.status,
        onboardingCompleted: fileUser.onboardingCompleted,
      };
    }

    if (!newUser) {
      return NextResponse.json(
        { success: false, error: "Failed to create account. Please try again." },
        { status: 500 }
      );
    }

    const verifyPath = `/verify-email?token=${verificationToken}`;
    const verifyUrl = `${getAppBaseUrl(req)}${verifyPath}`;
    const safeHtmlName = escapeHtml(newUser.name);

    const emailResult = await sendAuthEmail({
      to: newUser.email,
      subject: "Verify your CareerLaunch email",
      text: `Welcome to CareerLaunch, ${newUser.name}!\n\nVerify your email address by clicking the link below (valid for 24 hours):\n${verifyUrl}`,
      html: `<div style="font-family:sans-serif;max-width:520px;margin:0 auto;padding:24px;">
        <h2 style="color:#023047;margin-bottom:12px;">Welcome to CareerLaunch, ${safeHtmlName}!</h2>
        <p style="color:#334155;font-size:14px;line-height:1.6;">Please verify your email address to activate your account. This link expires in 24 hours.</p>
        <p style="margin:24px 0;"><a href="${verifyUrl}" style="background:#FB8500;color:#023047;padding:12px 22px;border-radius:999px;text-decoration:none;font-weight:700;display:inline-block;">Verify Email</a></p>
        <p style="color:#64748b;font-size:12px;">If you did not create this account, you can safely ignore this email.</p>
      </div>`,
    });

    const emailConfigured = isEmailServiceConfigured();

    // When email verification is active, require verification before login
    if (emailConfigured) {
      const allowDevLink = process.env.NODE_ENV !== "production" && !emailResult.sent;
      return NextResponse.json(
        {
          success: true,
          requiresEmailVerification: true,
          emailDeliveryFailed: !emailResult.sent,
          message: emailResult.sent
            ? "Account created! Check your inbox to verify your email before signing in."
            : "Account created, but verification email delivery failed. Please use Resend verification email on the sign-in page.",
          user: {
            id: newUser.id,
            name: newUser.name,
            email: newUser.email,
            role: newUser.role,
            status: newUser.status,
            onboardingCompleted: false,
          },
          ...(allowDevLink ? { verificationLink: verifyPath } : {}),
          redirectTo: `/login?verify=${emailResult.sent ? "sent" : "failed"}&email=${encodeURIComponent(newUser.email)}`,
        },
        { status: 201 }
      );
    }

    // Local dev without email service: auto-login for convenience
    const session = await createSession(newUser.id, role as Role, { rememberMe: true });

    const response = NextResponse.json(
      {
        success: true,
        requiresEmailVerification: false,
        message: "Account created successfully.",
        user: {
          id: newUser.id,
          name: newUser.name,
          email: newUser.email,
          role: newUser.role,
          status: newUser.status,
          onboardingCompleted: false,
        },
        session: {
          id: session.id,
          role: session.role,
          expiresAt: session.expiresAt,
        },
        verificationLink: verifyPath,
        redirectTo: "/onboarding",
      },
      { status: 201 }
    );

    await applySessionCookies(response, session.id, session.role, { rememberMe: true });
    return response;
  } catch (error: unknown) {
    console.error("[register] Unhandled registration error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to create account. Please try again." },
      { status: 500 }
    );
  }
}
