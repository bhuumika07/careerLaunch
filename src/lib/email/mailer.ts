import type { NextRequest } from "next/server";

function hasValidKey(val: string | undefined, placeholder: string): boolean {
  const key = val?.trim();
  return Boolean(key && key !== placeholder);
}

export function isEmailServiceConfigured(): boolean {
  return (
    hasValidKey(process.env.BREVO_API_KEY, "xkeysib-your_brevo_api_key_here") ||
    hasValidKey(process.env.RESEND_API_KEY, "re_your_resend_api_key_here")
  );
}

export function getAppBaseUrl(req?: NextRequest): string {
  const configured =
    process.env.NEXT_PUBLIC_APP_URL?.trim() || process.env.APP_URL?.trim();
  if (configured) {
    return configured.replace(/\/+$/, "");
  }

  if (req) {
    const host =
      req.headers.get("x-forwarded-host")?.split(",")[0]?.trim() ||
      req.headers.get("host")?.trim();
    const proto =
      req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() ||
      (host?.includes("localhost") || host?.startsWith("127.") ? "http" : "https");
    if (host) {
      return `${proto}://${host}`;
    }
  }

  return "http://localhost:3000";
}

function parseSender(rawFrom: string | undefined): { name: string; email: string } {
  const raw = rawFrom?.trim() || "";
  const match = raw.match(/^(.*?)\s*<([^>]+)>$/);
  if (match) {
    return {
      name: match[1].replace(/^["']|["']$/g, "").trim() || "CareerLaunch",
      email: match[2].trim(),
    };
  }
  if (raw.includes("@")) {
    return { name: "CareerLaunch", email: raw };
  }
  return { name: "CareerLaunch", email: "onboarding@resend.dev" };
}

export async function sendAuthEmail(params: {
  to: string;
  subject: string;
  html: string;
  text: string;
}): Promise<{ sent: boolean; provider: "brevo" | "resend" | "console" }> {
  // 1. Brevo REST API (works with a verified Gmail — no custom domain required)
  const brevoKey = process.env.BREVO_API_KEY?.trim();
  if (hasValidKey(brevoKey, "xkeysib-your_brevo_api_key_here") && brevoKey) {
    const sender = parseSender(process.env.EMAIL_FROM);
    try {
      const res = await fetch("https://api.brevo.com/v3/smtp/email", {
        method: "POST",
        headers: {
          "api-key": brevoKey,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          sender,
          to: [{ email: params.to }],
          subject: params.subject,
          htmlContent: params.html,
          textContent: params.text,
        }),
        signal: AbortSignal.timeout(8000),
      });

      if (res.ok) {
        return { sent: true, provider: "brevo" };
      }

      const errText = await res.text().catch(() => "");
      console.error(`[Mailer] Brevo API failed (${res.status}):`, errText);
    } catch (err) {
      console.error("[Mailer] Error sending email via Brevo:", err);
    }
  }

  // 2. Resend REST API fallback
  const resendKey = process.env.RESEND_API_KEY?.trim();
  if (hasValidKey(resendKey, "re_your_resend_api_key_here") && resendKey) {
    const rawFrom = process.env.EMAIL_FROM?.trim() || "";
    const from =
      rawFrom && !/@(gmail|yahoo|outlook|hotmail)\.com>?$/i.test(rawFrom)
        ? rawFrom
        : "CareerLaunch <onboarding@resend.dev>";
    try {
      const res = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${resendKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          from,
          to: [params.to],
          subject: params.subject,
          html: params.html,
          text: params.text,
        }),
        signal: AbortSignal.timeout(8000),
      });

      if (res.ok) {
        return { sent: true, provider: "resend" };
      }

      const errText = await res.text().catch(() => "");
      console.error(`[Mailer] Resend API failed (${res.status}):`, errText);
      return { sent: false, provider: "resend" };
    } catch (err) {
      console.error("[Mailer] Error sending email via Resend:", err);
      return { sent: false, provider: "resend" };
    }
  }

  if (hasValidKey(brevoKey, "xkeysib-your_brevo_api_key_here")) {
    return { sent: false, provider: "brevo" };
  }

  // 3. Dev console fallback
  console.info(`[Mailer][DEV] To: ${params.to} | Subject: ${params.subject}\n${params.text}`);
  return { sent: false, provider: "console" };
}
