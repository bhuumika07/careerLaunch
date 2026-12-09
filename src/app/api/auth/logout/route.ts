// src/app/api/auth/logout/route.ts
export const dynamic = "force-dynamic";

import { NextResponse, type NextRequest } from "next/server";
import { destroySession, shouldUseSecureCookie, SESSION_COOKIE_NAME } from "@/lib/session";

export async function POST(req?: NextRequest) {
  await destroySession();
  const response = NextResponse.json(
    {
      success: true,
      message: "Signed out successfully.",
    },
    {
      headers: {
        "Cache-Control": "private, no-store, no-cache, must-revalidate",
        Vary: "Cookie",
      },
    }
  );

  const proto = req?.headers?.get("x-forwarded-proto");
  const host = (req?.headers?.get("x-forwarded-host") || req?.headers?.get("host") || "").toLowerCase();
  const isSecure = proto
    ? proto.split(",")[0].trim().toLowerCase() === "https"
    : host.startsWith("localhost") || host.startsWith("127.") || host.startsWith("[::1]")
    ? false
    : await shouldUseSecureCookie();

  response.cookies.set(SESSION_COOKIE_NAME, "", {
    httpOnly: true,
    secure: isSecure,
    sameSite: "lax",
    path: "/",
    maxAge: 0,
  });
  response.cookies.set("cl_role", "", {
    httpOnly: true,
    secure: isSecure,
    sameSite: "lax",
    path: "/",
    maxAge: 0,
  });

  response.headers.set("Clear-Site-Data", '"cache", "cookies", "storage"');
  return response;
}
