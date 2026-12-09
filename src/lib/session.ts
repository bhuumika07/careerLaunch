// src/lib/session.ts
import { cookies, headers } from "next/headers";
import type { NextResponse } from "next/server";
import crypto from "crypto";
import { prisma, withPrismaRetry, getPrismaErrorCode } from "@/lib/prisma";
import { readDb, writeDb } from "@/lib/db";

export const SESSION_COOKIE_NAME = "cl_session";
export const SESSION_MAX_AGE_SECONDS = 7 * 24 * 60 * 60; // 7 days
const AUTH_CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes (explicitly invalidated on logout/profile/reset)

interface CachedAuthEntry {
  session: Session;
  user: User;
  expiresAt: number;
}

const globalForAuth = globalThis as unknown as {
  __clAuthCache?: Map<string, CachedAuthEntry>;
  __clAuthInflight?: Map<string, Promise<{ session: Session; user: User } | null>>;
};
const AUTH_CACHE: Map<string, CachedAuthEntry> =
  globalForAuth.__clAuthCache ?? (globalForAuth.__clAuthCache = new Map<string, CachedAuthEntry>());
const AUTH_INFLIGHT: Map<string, Promise<{ session: Session; user: User } | null>> =
  globalForAuth.__clAuthInflight ??
  (globalForAuth.__clAuthInflight = new Map<string, Promise<{ session: Session; user: User } | null>>());

export function invalidateSessionCache(sessionId?: string, userId?: string): void {
  if (sessionId) {
    AUTH_CACHE.delete(sessionId);
    AUTH_INFLIGHT.delete(sessionId);
  }
  if (userId) {
    for (const [key, entry] of AUTH_CACHE.entries()) {
      if (entry.user.id === userId) {
        AUTH_CACHE.delete(key);
        AUTH_INFLIGHT.delete(key);
      }
    }
  }
}

export type Role = "student" | "job_seeker" | "admin" | "faculty" | "recruiter" | "institution";
export type UserStatus = "active" | "suspended" | "deactivated" | "pending_verification";

export interface Session {
  id: string;
  userId: string;
  role: Role;
  expiresAt: number; // Unix timestamp in ms
  createdAt: string;
}

export interface User {
  id: string;
  name: string;
  email: string;
  passwordHash?: string;
  role: Role;
  status: UserStatus;
  emailVerified: boolean;
  avatarUrl?: string;
  onboardingCompleted: boolean;
  createdAt: string;
  updatedAt: string;
}

export async function shouldUseSecureCookie(): Promise<boolean> {
  if (process.env.COOKIE_SECURE === "true") return true;
  if (process.env.COOKIE_SECURE === "false") return false;
  try {
    const hdrs = await headers();
    const proto = hdrs.get("x-forwarded-proto");
    if (proto) {
      return proto.split(",")[0].trim().toLowerCase() === "https";
    }
    const host = (hdrs.get("x-forwarded-host") || hdrs.get("host") || "").toLowerCase();
    if (
      host.startsWith("localhost") ||
      host.startsWith("127.") ||
      host.startsWith("[::1]")
    ) {
      return false;
    }
  } catch {
    // Fallback outside request context
  }
  return process.env.NODE_ENV === "production";
}

export function getSessionCookieOptions(rememberMe: boolean, secureCookie: boolean, maxAgeSeconds: number = SESSION_MAX_AGE_SECONDS) {
  return {
    httpOnly: true,
    secure: secureCookie,
    sameSite: "lax" as const,
    path: "/",
    ...(rememberMe ? { maxAge: maxAgeSeconds } : {}),
  };
}

export async function applySessionCookies(
  response: NextResponse,
  sessionId: string,
  role: Role,
  options?: { rememberMe?: boolean }
): Promise<void> {
  const rememberMe = options?.rememberMe !== false;
  const secureCookie = await shouldUseSecureCookie();
  const cookieOptions = getSessionCookieOptions(rememberMe, secureCookie);
  response.cookies.set(SESSION_COOKIE_NAME, sessionId, cookieOptions);
  response.cookies.set("cl_role", role, cookieOptions);
}

export async function createSession(
  userId: string,
  role: Role,
  options?: { rememberMe?: boolean }
): Promise<Session> {
  invalidateSessionCache(undefined, userId);
  const rememberMe = options?.rememberMe !== false;
  const ttlSeconds = rememberMe ? SESSION_MAX_AGE_SECONDS : 24 * 60 * 60;
  const sessionId = `sess_${crypto.randomBytes(32).toString("hex")}`;
  const now = Date.now();
  const expiresDate = new Date(now + ttlSeconds * 1000);

  let session: Session | null = null;

  try {
    // Create the new session first (with transient connection retry).
    // Never run an unawaited deleteMany matching this user's active sessions, as it can delete the newly created session.
    const created = await withPrismaRetry(
      async () => {
        try {
          return await prisma.session.create({
            data: {
              id: sessionId,
              userId,
              role,
              expiresAt: expiresDate,
            },
          });
        } catch (err) {
          // If a connection drop happened after insert on retry, return the existing session row
          if (getPrismaErrorCode(err) === "P2002") {
            const existing = await prisma.session.findUnique({ where: { id: sessionId } });
            if (existing) return existing;
          }
          throw err;
        }
      },
      { retries: 1, delayMs: 150 }
    );

    session = {
      id: created.id,
      userId: created.userId,
      role: created.role as Role,
      expiresAt: created.expiresAt.getTime(),
      createdAt: created.createdAt.toISOString(),
    };

    // Sweep only expired sessions safely in the background after creation
    prisma.session
      .deleteMany({
        where: {
          expiresAt: { lte: new Date() },
        },
      })
      .catch(() => {});
  } catch (err: unknown) {
    console.warn("[session] Prisma session creation failed, falling back to local file store:", err);
  }

  if (!session) {
    try {
      const db = readDb();
      if (!db.sessions) db.sessions = [];
      const newSession: Session = {
        id: sessionId,
        userId,
        role,
        expiresAt: expiresDate.getTime(),
        createdAt: new Date().toISOString(),
      };
      db.sessions = db.sessions.filter((s) => s.expiresAt > now);
      db.sessions.push(newSession);
      writeDb(db);
      session = newSession;
    } catch (fileErr) {
      console.error("[session] Local session write failed:", fileErr);
      throw new Error("Unable to persist authentication session.");
    }
  }

  // Set secure HTTP-only session cookies when inside a Next.js request scope
  const secureCookie = await shouldUseSecureCookie();
  const cookieOptions = getSessionCookieOptions(rememberMe, secureCookie, ttlSeconds);
  try {
    const cookieStore = await cookies();
    cookieStore.set(SESSION_COOKIE_NAME, sessionId, cookieOptions);
    cookieStore.set("cl_role", role, cookieOptions);
  } catch (cookieErr: unknown) {
    const msg = cookieErr instanceof Error ? cookieErr.message : "";
    if (!msg.includes("outside a request scope")) {
      throw cookieErr;
    }
  }

  return session;
}

export async function getSessionFromDb(sessionId: string): Promise<Session | null> {
  if (!sessionId) return null;

  try {
    const sessionRecord = await withPrismaRetry(
      () =>
        prisma.session.findUnique({
          where: { id: sessionId },
        }),
      { retries: 1, delayMs: 120 }
    );

    if (sessionRecord) {
      const now = Date.now();
      if (sessionRecord.expiresAt.getTime() <= now) {
        prisma.session.delete({ where: { id: sessionId } }).catch(() => {});
        return null;
      }

      return {
        id: sessionRecord.id,
        userId: sessionRecord.userId,
        role: sessionRecord.role as Role,
        expiresAt: sessionRecord.expiresAt.getTime(),
        createdAt: sessionRecord.createdAt.toISOString(),
      };
    }
  } catch (err: unknown) {
    console.warn("[session] Prisma session lookup failed, falling back to local store:", err);
  }

  // Fallback to file-based db
  try {
    const db = readDb();
    const session = (db.sessions || []).find((s) => s.id === sessionId);
    if (!session) return null;
    if (session.expiresAt <= Date.now()) return null;
    return session;
  } catch {
    return null;
  }
}

export async function resolveAuthContext(
  sessionId: string
): Promise<{ session: Session; user: User } | null> {
  if (!sessionId) return null;

  const now = Date.now();
  const cached = AUTH_CACHE.get(sessionId);
  if (cached && cached.expiresAt > now && cached.session.expiresAt > now) {
    return { session: cached.session, user: cached.user };
  }

  const inflight = AUTH_INFLIGHT.get(sessionId);
  if (inflight) {
    return inflight;
  }

  const loadPromise = resolveAuthContextUncached(sessionId).finally(() => {
    if (AUTH_INFLIGHT.get(sessionId) === loadPromise) {
      AUTH_INFLIGHT.delete(sessionId);
    }
  });
  AUTH_INFLIGHT.set(sessionId, loadPromise);
  return loadPromise;
}

async function resolveAuthContextUncached(
  sessionId: string
): Promise<{ session: Session; user: User } | null> {
  const now = Date.now();

  let session: Session | null = null;
  let user: User | null = null;
  let hasIncludedUser = false;

  try {
    const sessionRecord = await withPrismaRetry(
      () =>
        prisma.session.findUnique({
          where: { id: sessionId },
          include: { user: true },
        }),
      { retries: 1, delayMs: 120 }
    );

    if (sessionRecord) {
      if (sessionRecord.expiresAt.getTime() <= now) {
        prisma.session.delete({ where: { id: sessionId } }).catch(() => {});
        AUTH_CACHE.delete(sessionId);
        return null;
      }

      session = {
        id: sessionRecord.id,
        userId: sessionRecord.userId,
        role: sessionRecord.role as Role,
        expiresAt: sessionRecord.expiresAt.getTime(),
        createdAt: sessionRecord.createdAt.toISOString(),
      };

      hasIncludedUser = Boolean(sessionRecord.user);
      const userRecord =
        sessionRecord.user ||
        (await prisma.user.findUnique({ where: { id: sessionRecord.userId } }).catch(() => null));

      if (userRecord) {
        user = {
          id: userRecord.id,
          name: userRecord.name || "",
          email: userRecord.email,
          passwordHash: userRecord.passwordHash || undefined,
          role: userRecord.role as Role,
          status: (userRecord.status as UserStatus) || "active",
          emailVerified: Boolean(userRecord.emailVerified),
          avatarUrl: userRecord.avatarUrl || undefined,
          onboardingCompleted: Boolean(userRecord.onboardingCompleted),
          createdAt: userRecord.createdAt.toISOString(),
          updatedAt: userRecord.updatedAt.toISOString(),
        };
      }
    }
  } catch (err: unknown) {
    console.warn("[session] Prisma auth lookup failed, falling back to local store:", err);
  }

  if (!session || !user) {
    try {
      const db = readDb();
      if (!session) {
        const fileSession = (db.sessions || []).find((s) => s.id === sessionId);
        if (!fileSession || fileSession.expiresAt <= now) return null;
        session = fileSession;
      }
      if (!user) {
        const fileUser = (db.users || []).find((u) => u.id === session!.userId);
        if (fileUser) user = fileUser;
      }
    } catch {
      return null;
    }
  }

  if (!session || !user) return null;

  // Only cache real Prisma responses with active, onboarded sessions (avoids stale test mock state)
  if (hasIncludedUser && user.status === "active" && user.onboardingCompleted) {
    AUTH_CACHE.set(sessionId, {
      session,
      user,
      expiresAt: Math.min(now + AUTH_CACHE_TTL_MS, session.expiresAt),
    });
  }

  return { session, user };
}

export async function getCurrentUser(): Promise<{ session: Session; user: User } | null> {
  try {
    const cookieStore = await cookies();
    const sessionCookie = cookieStore.get(SESSION_COOKIE_NAME);
    if (!sessionCookie?.value) return null;

    const auth = await resolveAuthContext(sessionCookie.value);
    if (!auth) return null;

    if (auth.user.status === "deactivated" || auth.user.status === "suspended") {
      return null;
    }

    return auth;
  } catch {
    return null;
  }
}

export async function destroySession(): Promise<void> {
  try {
    const cookieStore = await cookies();
    const sessionCookie = cookieStore.get(SESSION_COOKIE_NAME);
    const sessionId = sessionCookie?.value;

    if (sessionId) {
      invalidateSessionCache(sessionId);
      // 1. Prisma session delete with isolated error boundary so failures don't abort cookie wipe
      try {
        await prisma.session.delete({ where: { id: sessionId } });
      } catch {
        // Ignore Prisma offline or missing record error
      }

      // 2. File-based local db session delete
      try {
        const db = readDb();
        if (db.sessions) {
          db.sessions = db.sessions.filter((s) => s.id !== sessionId);
          writeDb(db);
        }
      } catch {
        // Ignore file fallback failure on logout
      }
    }

    // 3. Unconditionally wipe both cookies with exact same parameters (HttpOnly, SameSite, Path)
    const secureCookie = await shouldUseSecureCookie();
    try {
      cookieStore.set(SESSION_COOKIE_NAME, "", {
        httpOnly: true,
        secure: secureCookie,
        sameSite: "lax",
        path: "/",
        maxAge: 0,
        expires: new Date(0),
      });
      cookieStore.set("cl_role", "", {
        httpOnly: true,
        secure: secureCookie,
        sameSite: "lax",
        path: "/",
        maxAge: 0,
        expires: new Date(0),
      });
      cookieStore.delete(SESSION_COOKIE_NAME);
      cookieStore.delete("cl_role");
    } catch {
      // Ignore cookie clearance failure in non-request contexts
    }
  } catch {
    // Ignore outer wrapper failure
  }
}
