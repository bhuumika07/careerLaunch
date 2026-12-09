import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import crypto from "crypto";
import { prisma, withPrismaRetry } from "@/lib/prisma";
import { requireAuth, handleAuthError } from "@/lib/auth-guard";
import { invalidateSessionCache } from "@/lib/session";
import { getAppBaseUrl, isEmailServiceConfigured, sendAuthEmail } from "@/lib/email/mailer";

const verifySchema = z.object({
  token: z.string().min(1, "Verification token is required"),
});

const resendByEmailSchema = z.object({
  email: z.string().email("Invalid email address"),
  resend: z.literal(true),
});

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => null);

    // Public resend-by-email flow for users blocked at login
    const resendParsed = resendByEmailSchema.safeParse(body);
    if (resendParsed.success) {
      const normalizedEmail = resendParsed.data.email.toLowerCase().trim();
      const { checkRateLimit, recordFailedAttempt } = await import("@/lib/rate-limit");
      const rateKey = `resend_verify:${normalizedEmail}`;
      const rateCheck = checkRateLimit(rateKey);
      if (!rateCheck.allowed) {
        return NextResponse.json(
          {
            success: false,
            error: `Too many requests. Try again in ${rateCheck.retryAfterSeconds ?? 900}s.`,
          },
          { status: 429 }
        );
      }
      recordFailedAttempt(rateKey);

      const user = await withPrismaRetry(
        () => prisma.user.findUnique({ where: { email: normalizedEmail } }),
        { retries: 1, delayMs: 150 }
      );
      if (user && !user.emailVerified) {
        await prisma.verificationToken.deleteMany({
          where: { userId: user.id, type: "email_verification" },
        });
        const token = crypto.randomBytes(32).toString("hex");
        const tokenId = `vt_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
        await prisma.verificationToken.create({
          data: {
            id: tokenId,
            token,
            userId: user.id,
            email: user.email,
            type: "email_verification",
            expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
            used: false,
          },
        });
        const verifyPath = `/verify-email?token=${token}`;
        const verifyUrl = `${getAppBaseUrl(req)}${verifyPath}`;
        const emailResult = await sendAuthEmail({
          to: user.email,
          subject: "Verify your CareerLaunch email",
          text: `Verify your CareerLaunch email address (valid for 24 hours):\n${verifyUrl}`,
          html: `<div style="font-family:sans-serif;max-width:520px;margin:0 auto;padding:24px;">
            <h2 style="color:#023047;margin-bottom:12px;">Verify your CareerLaunch email</h2>
            <p style="color:#334155;font-size:14px;line-height:1.6;">Click below to verify your email address. This link expires in 24 hours.</p>
            <p style="margin:24px 0;"><a href="${verifyUrl}" style="background:#FB8500;color:#023047;padding:12px 22px;border-radius:999px;text-decoration:none;font-weight:700;display:inline-block;">Verify Email</a></p>
          </div>`,
        });

        if (isEmailServiceConfigured() && !emailResult.sent) {
          const allowDevLink = process.env.NODE_ENV !== "production";
          return NextResponse.json(
            {
              success: false,
              error: "Email delivery service is currently unavailable. Please try again shortly.",
              ...(allowDevLink ? { verificationLink: verifyPath } : {}),
            },
            { status: 502 }
          );
        }
      }

      return NextResponse.json({
        success: true,
        message: "If that account exists and is unverified, a fresh verification email has been sent.",
      });
    }

    const result = verifySchema.safeParse(body);

    if (!result.success) {
      return NextResponse.json(
        { success: false, error: "Invalid token provided." },
        { status: 400 }
      );
    }

    const { token } = result.data;
    const now = new Date();

    const tokenRecord = await withPrismaRetry(
      () =>
        prisma.verificationToken.findUnique({
          where: { token },
        }),
      { retries: 1, delayMs: 150 }
    );

    if (!tokenRecord || tokenRecord.type !== "email_verification" || tokenRecord.used) {
      return NextResponse.json(
        { success: false, error: "Invalid or already used verification token." },
        { status: 400 }
      );
    }

    if (tokenRecord.expiresAt < now) {
      return NextResponse.json(
        { success: false, error: "This email verification link has expired." },
        { status: 400 }
      );
    }

    await prisma.$transaction([
      prisma.user.update({
        where: { id: tokenRecord.userId },
        data: { emailVerified: true },
      }),
      prisma.verificationToken.update({
        where: { id: tokenRecord.id },
        data: { used: true },
      }),
    ]);

    invalidateSessionCache(undefined, tokenRecord.userId);

    try {
      const { readDb, writeDb } = await import("@/lib/db");
      const db = readDb();
      const fileUser = (db.users || []).find((u) => u.id === tokenRecord.userId);
      if (fileUser) {
        fileUser.emailVerified = true;
        writeDb(db);
      }
    } catch {
      // ignore on read-only fs
    }

    return NextResponse.json({
      success: true,
      message: "Email verified successfully! You may now proceed.",
      email: tokenRecord.email,
    });
  } catch (error) {
    console.error("Verify email API error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to verify email." },
      { status: 500 }
    );
  }
}

// Resend verification email
export async function PUT(req: NextRequest) {
  try {
    const { user } = await requireAuth(req);

    if (user.emailVerified) {
      return NextResponse.json({
        success: true,
        message: "Your email is already verified.",
      });
    }

    // Invalidate old tokens
    await prisma.verificationToken.deleteMany({
      where: {
        userId: user.id,
        type: "email_verification",
      },
    });

    const token = crypto.randomBytes(32).toString("hex");
    await prisma.verificationToken.create({
      data: {
        id: `vt_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`,
        token,
        userId: user.id,
        email: user.email,
        type: "email_verification",
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
        used: false,
      },
    });

    const verifyPath = `/verify-email?token=${token}`;
    const verifyUrl = `${getAppBaseUrl(req)}${verifyPath}`;

    const emailResult = await sendAuthEmail({
      to: user.email,
      subject: "Verify your CareerLaunch email",
      text: `Verify your CareerLaunch email address by clicking the link below (valid for 24 hours):\n${verifyUrl}`,
      html: `<div style="font-family:sans-serif;max-width:520px;margin:0 auto;padding:24px;">
        <h2 style="color:#023047;margin-bottom:12px;">Verify your CareerLaunch email</h2>
        <p style="color:#334155;font-size:14px;line-height:1.6;">Click the button below to verify your email address. This link expires in 24 hours.</p>
        <p style="margin:24px 0;"><a href="${verifyUrl}" style="background:#FB8500;color:#023047;padding:12px 22px;border-radius:999px;text-decoration:none;font-weight:700;display:inline-block;">Verify Email</a></p>
      </div>`,
    });

    if (isEmailServiceConfigured() && !emailResult.sent) {
      const allowDevLink = process.env.NODE_ENV !== "production";
      return NextResponse.json(
        {
          success: false,
          error: "Email delivery service is currently unavailable. Please try again shortly.",
          ...(allowDevLink ? { verificationLink: verifyPath } : {}),
        },
        { status: 502 }
      );
    }

    const allowDevLink = process.env.NODE_ENV !== "production" && !isEmailServiceConfigured();

    return NextResponse.json({
      success: true,
      message: "A fresh verification link has been sent to your email.",
      ...(allowDevLink ? { verificationLink: verifyPath } : {}),
    });
  } catch (error) {
    return handleAuthError(error);
  }
}
