import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import crypto from "crypto";
import { prisma, withPrismaRetry } from "@/lib/prisma";
import { checkRateLimit, recordFailedAttempt } from "@/lib/rate-limit";
import { getAppBaseUrl, isEmailServiceConfigured, sendAuthEmail } from "@/lib/email/mailer";

const forgotSchema = z.object({
  email: z.string().email("Invalid email address"),
});

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => null);
    const result = forgotSchema.safeParse(body);

    if (!result.success) {
      return NextResponse.json(
        { success: false, error: "Please provide a valid email address." },
        { status: 400 }
      );
    }

    const { email } = result.data;
    const normalizedEmail = email.toLowerCase().trim();

    const rateKey = `forgot:${normalizedEmail}`;
    const rateCheck = checkRateLimit(rateKey);
    if (!rateCheck.allowed) {
      return NextResponse.json(
        {
          success: false,
          error: `Too many reset requests. Please try again in ${rateCheck.retryAfterSeconds ?? 900} seconds.`,
        },
        { status: 429 }
      );
    }
    recordFailedAttempt(rateKey);

    const user = await withPrismaRetry(
      () =>
        prisma.user.findUnique({
          where: { email: normalizedEmail },
        }),
      { retries: 1, delayMs: 150 }
    );

    const genericMessage =
      "If an account matches that email, a password reset link has been sent to your inbox.";

    // Even if user not found, respond with generic success to prevent email enumeration
    if (!user) {
      return NextResponse.json({
        success: true,
        message: genericMessage,
      });
    }

    const resetToken = crypto.randomBytes(32).toString("hex");
    const expiresAt = new Date(Date.now() + 60 * 60 * 1000); // 1 hour

    // Clean previous unused tokens for this user
    await prisma.verificationToken.deleteMany({
      where: {
        userId: user.id,
        type: "password_reset",
      },
    });

    await prisma.verificationToken.create({
      data: {
        id: `pr_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`,
        token: resetToken,
        userId: user.id,
        email: user.email,
        type: "password_reset",
        expiresAt,
        used: false,
      },
    });

    const resetPath = `/reset-password?token=${resetToken}`;
    const resetUrl = `${getAppBaseUrl(req)}${resetPath}`;

    const emailResult = await sendAuthEmail({
      to: user.email,
      subject: "Reset your CareerLaunch password",
      text: `You requested a password reset for CareerLaunch.\n\nClick the link below to set a new password (valid for 1 hour):\n${resetUrl}\n\nIf you did not request this, you can safely ignore this email.`,
      html: `<div style="font-family:sans-serif;max-width:520px;margin:0 auto;padding:24px;">
        <h2 style="color:#023047;margin-bottom:12px;">Reset your CareerLaunch password</h2>
        <p style="color:#334155;font-size:14px;line-height:1.6;">Click the button below to choose a new password. This link expires in 1 hour.</p>
        <p style="margin:24px 0;"><a href="${resetUrl}" style="background:#FB8500;color:#023047;padding:12px 22px;border-radius:999px;text-decoration:none;font-weight:700;display:inline-block;">Reset Password</a></p>
        <p style="color:#64748b;font-size:12px;">If you did not request a password reset, you can safely ignore this email.</p>
      </div>`,
    });

    if (isEmailServiceConfigured() && !emailResult.sent && process.env.NODE_ENV === "production") {
      return NextResponse.json(
        {
          success: false,
          error: "Unable to send password reset email right now. Please try again shortly.",
        },
        { status: 502 }
      );
    }

    // Only expose the raw reset link in local dev when email wasn't delivered
    const allowDevLink = process.env.NODE_ENV !== "production" && !emailResult.sent;

    return NextResponse.json({
      success: true,
      message: emailResult.sent
        ? genericMessage
        : "Email service unavailable locally — use the development reset link below.",
      ...(allowDevLink ? { resetLink: resetPath } : {}),
    });
  } catch (error) {
    console.error("Forgot password API error:", error);
    return NextResponse.json(
      { success: false, error: "Failed to process password reset request." },
      { status: 500 }
    );
  }
}
