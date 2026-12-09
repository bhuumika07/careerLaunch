import { NextRequest, NextResponse, after } from "next/server";
import { z } from "zod";
import { prisma, withPrismaRetry } from "@/lib/prisma";
import { readDb } from "@/lib/db";
import { comparePassword } from "@/lib/auth-utils";
import { createSession, applySessionCookies, type Role } from "@/lib/session";
import { checkRateLimit, recordFailedAttempt, resetRateLimit } from "@/lib/rate-limit";
import { isEmailServiceConfigured } from "@/lib/email/mailer";
import { loadUnifiedStudentAiBundle } from "@/lib/services/ai/studentAiContextLoader";
import { opportunityQueryService } from "@/lib/services/opportunities/opportunityQueryService";
import { matchingService } from "@/lib/services/matching/matchingService";

const loginSchema = z.object({
  email: z.string().email("Invalid email address"),
  password: z.string().min(1, "Password is required"),
  rememberMe: z.boolean().optional(),
});

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => null);
    const result = loginSchema.safeParse(body);

    if (!result.success) {
      return NextResponse.json(
        { success: false, error: result.error.issues[0]?.message || "Validation failed" },
        { status: 400 }
      );
    }

    const { email, password, rememberMe } = result.data;
    const normalizedEmail = email.toLowerCase().trim();

    // 1. Rate limiting check
    const rateLimitKey = `login:${normalizedEmail}`;
    const rateCheck = checkRateLimit(rateLimitKey);

    if (!rateCheck.allowed) {
      const retrySeconds = rateCheck.retryAfterSeconds ?? 900;
      return NextResponse.json(
        {
          success: false,
          error: `Too many failed login attempts. Please try again in ${retrySeconds} seconds.`,
          code: "RATE_LIMITED",
          retryAfter: retrySeconds,
        },
        {
          status: 429,
          headers: {
            "Retry-After": String(retrySeconds),
          },
        }
      );
    }

    // 2. Lookup user in PostgreSQL via Prisma (with transient connection retry)
    let user = null;
    let prismaFailed = false;
    try {
      user = await withPrismaRetry(
        () =>
          prisma.user.findUnique({
            where: { email: normalizedEmail },
          }),
        { retries: 1, delayMs: 150 }
      );
    } catch (err: unknown) {
      prismaFailed = true;
      console.warn("[login] Prisma query failed:", err);
    }

    // Only consult local file store if PostgreSQL succeeded with no match (legacy local record)
    // or if DATABASE_URL is not configured at all. Never let stale db.json override a live DB outage.
    if (!user && (!prismaFailed || !process.env.DATABASE_URL)) {
      try {
        const db = readDb();
        const fileUser = (db.users || []).find((u) => u.email.toLowerCase() === normalizedEmail);
        if (fileUser) {
          user = fileUser;
        }
      } catch (fileErr) {
        console.warn("[login] Local file store fallback failed:", fileErr);
      }
    }

    if (!user && prismaFailed) {
      return NextResponse.json(
        {
          success: false,
          error: "Database connection is temporarily busy. Please try signing in again in a few seconds.",
          code: "DB_UNAVAILABLE",
        },
        { status: 503 }
      );
    }

    if (!user || !user.passwordHash) {
      const attempt = recordFailedAttempt(rateLimitKey);
      return NextResponse.json(
        {
          success: false,
          error: "Invalid email or password.",
          remainingAttempts: attempt.remainingAttempts,
        },
        { status: 401 }
      );
    }

    if (user.status === "deactivated") {
      return NextResponse.json(
        {
          success: false,
          error: "This account has been deactivated. Please contact support to reactivate.",
          code: "ACCOUNT_DEACTIVATED",
        },
        { status: 403 }
      );
    }

    if (user.status === "suspended") {
      return NextResponse.json(
        {
          success: false,
          error: "This account has been suspended by an administrator.",
          code: "ACCOUNT_SUSPENDED",
        },
        { status: 403 }
      );
    }

    // 3. Verify password
    const isPasswordValid = await comparePassword(password, user.passwordHash);
    if (!isPasswordValid) {
      const attempt = recordFailedAttempt(rateLimitKey);
      return NextResponse.json(
        {
          success: false,
          error: "Invalid email or password.",
          remainingAttempts: attempt.remainingAttempts,
        },
        { status: 401 }
      );
    }

    // 4. Success: Reset rate limit
    resetRateLimit(rateLimitKey);

    if (isEmailServiceConfigured() && !user.emailVerified) {
      return NextResponse.json(
        {
          success: false,
          error: "Please verify your email address before signing in. Check your inbox for the verification link.",
          code: "EMAIL_NOT_VERIFIED",
        },
        { status: 403 }
      );
    }

    // 5. Create secure session in PostgreSQL
    const session = await createSession(user.id, user.role as Role, {
      rememberMe: rememberMe !== false,
    });

    // Prewarm hot server caches asynchronously right after sign-in so Overview / Explore / Recommended open fast
    if (user.onboardingCompleted && (user.role === "student" || user.role === "job_seeker")) {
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

    // Determine redirect destination
    const destination = user.onboardingCompleted
      ? user.role === "admin"
        ? "/admin/dashboard"
        : "/student/dashboard"
      : `/onboarding`;

    const response = NextResponse.json(
      {
        success: true,
        message: "Signed in successfully.",
        user: {
          id: user.id,
          name: user.name,
          email: user.email,
          role: user.role,
          status: user.status,
          emailVerified: user.emailVerified,
          onboardingCompleted: user.onboardingCompleted,
        },
        redirectTo: destination,
      },
      {
        headers: {
          "Cache-Control": "private, no-store, no-cache, must-revalidate",
        },
      }
    );

    await applySessionCookies(response, session.id, session.role, {
      rememberMe: rememberMe !== false,
    });

    return response;
  } catch (error) {
    console.error("Login API error:", error);
    return NextResponse.json(
      { success: false, error: "Authentication failed. Please try again." },
      { status: 500 }
    );
  }
}
