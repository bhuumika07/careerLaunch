import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { hashPassword } from "../../src/lib/auth-utils.ts";
import { prisma, withPrismaRetry, isTransientPrismaError } from "../../src/lib/prisma.ts";
import {
  checkRateLimit,
  recordFailedAttempt,
  resetRateLimit,
} from "../../src/lib/rate-limit.ts";
import { createSession, resolveAuthContext, invalidateSessionCache } from "../../src/lib/session.ts";
import { POST as postLogin } from "../../src/app/api/auth/login/route.ts";
import { POST as postRegister } from "../../src/app/api/auth/register/route.ts";
import { POST as postResetPassword, GET as getResetPassword } from "../../src/app/api/auth/reset-password/route.ts";

interface MockAuthState {
  users: Record<string, any>;
  sessions: Record<string, any>;
  verificationTokens: Record<string, any>;
  failUserFindUniqueTimes: number;
  alwaysFailUserFindUnique: boolean;
  failSessionFindUniqueTimes: number;
  simulateP2002OnUserCreate: boolean;
}

function makePrismaMock(state: MockAuthState) {
  return {
    user: {
      findUnique: async ({ where, select }: any) => {
        if (state.alwaysFailUserFindUnique) {
          const err: any = new Error("Server has closed the connection.");
          err.code = "P1017";
          throw err;
        }
        if (state.failUserFindUniqueTimes > 0) {
          state.failUserFindUniqueTimes -= 1;
          const err: any = new Error("Server has closed the connection.");
          err.code = "P1017";
          throw err;
        }
        let found: any = null;
        if (where.id) found = state.users[where.id] || null;
        if (where.email) {
          found = Object.values(state.users).find((u) => u.email === where.email) || null;
        }
        if (!found) return null;
        if (!select) return found;
        const picked: Record<string, any> = {};
        for (const key of Object.keys(select)) {
          if (select[key]) picked[key] = found[key];
        }
        return picked;
      },
      create: async ({ data }: any) => {
        if (state.simulateP2002OnUserCreate) {
          const err: any = new Error("Unique constraint failed on the fields: (`email`)");
          err.code = "P2002";
          throw err;
        }
        const user = {
          id: data.id,
          name: data.name,
          email: data.email,
          passwordHash: data.passwordHash,
          role: data.role,
          status: data.status,
          emailVerified: data.emailVerified,
          onboardingCompleted: data.onboardingCompleted,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        state.users[user.id] = user;
        if (data.verificationTokens?.create) {
          const vt = data.verificationTokens.create;
          state.verificationTokens[vt.token] = { ...vt, userId: user.id };
        }
        return user;
      },
      update: async ({ where, data, select }: any) => {
        const user = state.users[where.id];
        if (!user) throw new Error("Not found");
        Object.assign(user, data, { updatedAt: new Date() });
        if (!select) return user;
        const picked: Record<string, any> = {};
        for (const key of Object.keys(select)) {
          if (select[key]) picked[key] = user[key];
        }
        return picked;
      },
    },
    session: {
      create: async ({ data }: any) => {
        const sess = { ...data, createdAt: new Date() };
        state.sessions[data.id] = sess;
        return sess;
      },
      findUnique: async ({ where, include }: any) => {
        if (state.failSessionFindUniqueTimes > 0) {
          state.failSessionFindUniqueTimes -= 1;
          const err: any = new Error("Connection terminated unexpectedly");
          err.code = "P1017";
          throw err;
        }
        const sess = state.sessions[where.id];
        if (!sess) return null;
        if (include?.user) {
          return { ...sess, user: state.users[sess.userId] || null };
        }
        return sess;
      },
      delete: async ({ where }: any) => {
        delete state.sessions[where.id];
        return { id: where.id };
      },
      deleteMany: async ({ where }: any) => {
        let count = 0;
        for (const [id, sess] of Object.entries(state.sessions)) {
          if (where?.userId && sess.userId === where.userId) {
            delete state.sessions[id];
            count++;
          } else if (where?.expiresAt?.lte && sess.expiresAt <= where.expiresAt.lte) {
            delete state.sessions[id];
            count++;
          }
        }
        return { count };
      },
    },
    verificationToken: {
      findUnique: async ({ where }: any) => state.verificationTokens[where.token] || null,
      update: async ({ where, data }: any) => {
        const found = Object.values(state.verificationTokens).find((t) => t.id === where.id);
        if (!found || (where.used !== undefined && found.used !== where.used)) {
          const err: any = new Error("Record to update not found");
          err.code = "P2025";
          throw err;
        }
        Object.assign(found, data);
        return found;
      },
      deleteMany: async () => ({ count: 0 }),
    },
    $transaction: async (queries: Promise<any>[]) => Promise.all(queries),
  };
}

describe("Auth Flow & Reliability Regression Tests", () => {
  const g = globalThis as any;
  const origPrisma = g.prisma;
  const origDbUrl = process.env.DATABASE_URL;
  const origBrevo = process.env.BREVO_API_KEY;
  const origResend = process.env.RESEND_API_KEY;

  let state: MockAuthState;

  beforeEach(async () => {
    const hash = await hashPassword("StrongPass1!");
    state = {
      users: {
        usr_test_1: {
          id: "usr_test_1",
          name: "Test User",
          email: "student@example.com",
          passwordHash: hash,
          role: "student",
          status: "active",
          emailVerified: true,
          onboardingCompleted: true,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      },
      sessions: {},
      verificationTokens: {},
      failUserFindUniqueTimes: 0,
      alwaysFailUserFindUnique: false,
      failSessionFindUniqueTimes: 0,
      simulateP2002OnUserCreate: false,
    };
    g.prisma = makePrismaMock(state);
    process.env.DATABASE_URL = "postgresql://mock";
    delete process.env.BREVO_API_KEY;
    delete process.env.RESEND_API_KEY;
    resetRateLimit("login:student@example.com");
  });

  afterEach(() => {
    g.prisma = origPrisma;
    process.env.DATABASE_URL = origDbUrl;
    if (origBrevo !== undefined) process.env.BREVO_API_KEY = origBrevo;
    else delete process.env.BREVO_API_KEY;
    if (origResend !== undefined) process.env.RESEND_API_KEY = origResend;
    else delete process.env.RESEND_API_KEY;
  });

  it("retries transient P1017 drop during login and preserves session record", async () => {
    state.failUserFindUniqueTimes = 1;

    const req = new NextRequest("http://localhost:3000/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "STUDENT@example.com",
        password: "StrongPass1!",
        rememberMe: true,
      }),
    });

    const res = await postLogin(req);
    assert.strictEqual(res.status, 200);
    const body = await res.json();
    assert.strictEqual(body.success, true);
    assert.strictEqual(body.redirectTo, "/student/dashboard");

    const cookies = res.headers.getSetCookie();
    assert.ok(cookies.some((c) => c.startsWith("cl_session=sess_") && c.includes("Max-Age=604800")));
    assert.ok(cookies.some((c) => c.startsWith("cl_role=student")));

    // Wait a tick for any background cleanup promise and verify the session STILL exists!
    await new Promise((r) => setTimeout(r, 30));
    assert.strictEqual(Object.keys(state.sessions).length, 1);
  });

  it("omits Max-Age on cookies when rememberMe is false", async () => {
    const req = new NextRequest("http://localhost:3000/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "student@example.com",
        password: "StrongPass1!",
        rememberMe: false,
      }),
    });

    const res = await postLogin(req);
    assert.strictEqual(res.status, 200);
    const cookies = res.headers.getSetCookie();
    const sessionCookie = cookies.find((c) => c.startsWith("cl_session="));
    assert.ok(sessionCookie);
    assert.ok(!sessionCookie.includes("Max-Age="), `Expected session cookie without Max-Age, got ${sessionCookie}`);
  });

  it("keeps concurrent active sessions intact and sweeps only expired sessions", async () => {
    state.sessions["sess_expired"] = {
      id: "sess_expired",
      userId: "usr_test_1",
      role: "student",
      expiresAt: new Date(Date.now() - 10_000),
      createdAt: new Date(),
    };
    const s1 = await createSession("usr_test_1", "student");
    const s2 = await createSession("usr_test_1", "student");
    await new Promise((r) => setTimeout(r, 30));

    assert.ok(state.sessions[s1.id], "First active session must remain");
    assert.ok(state.sessions[s2.id], "Second active session must remain");
    assert.strictEqual(state.sessions["sess_expired"], undefined, "Expired session should be swept");
  });

  it("retries resolveAuthContext once on transient P1017 session lookup failure", async () => {
    const s1 = await createSession("usr_test_1", "student");
    invalidateSessionCache(s1.id, "usr_test_1");
    state.failSessionFindUniqueTimes = 1;

    const auth = await resolveAuthContext(s1.id);
    assert.ok(auth);
    assert.strictEqual(auth.user.id, "usr_test_1");
  });

  it("returns 503 instead of stale fallback when DB fails persistently during login", async () => {
    state.alwaysFailUserFindUnique = true;
    const req = new NextRequest("http://localhost:3000/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "student@example.com",
        password: "StrongPass1!",
      }),
    });

    const res = await postLogin(req);
    assert.strictEqual(res.status, 503);
    const body = await res.json();
    assert.strictEqual(body.code, "DB_UNAVAILABLE");
  });

  it("register rejects whitespace-only name and handles P2002 race as 409", async () => {
    const badNameReq = new NextRequest("http://localhost:3000/api/auth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "   ",
        email: "newuser@example.com",
        password: "StrongPass1!",
        role: "student",
        termsAccepted: true,
      }),
    });
    const badRes = await postRegister(badNameReq);
    assert.strictEqual(badRes.status, 400);

    state.simulateP2002OnUserCreate = true;
    const raceReq = new NextRequest("http://localhost:3000/api/auth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Race User",
        email: "race@example.com",
        password: "StrongPass1!",
        role: "student",
        termsAccepted: true,
      }),
    });
    const raceRes = await postRegister(raceReq);
    assert.strictEqual(raceRes.status, 409);
    const raceBody = await raceRes.json();
    assert.strictEqual(raceBody.code, "EMAIL_EXISTS");
  });

  it("reset-password clears active login rate-limit lockout", async () => {
    const key = "login:student@example.com";
    for (let i = 0; i < 5; i++) {
      recordFailedAttempt(key);
    }
    assert.strictEqual(checkRateLimit(key).allowed, false);

    state.verificationTokens["tok_reset_1"] = {
      id: "pr_1",
      token: "tok_reset_1",
      userId: "usr_test_1",
      email: "student@example.com",
      type: "password_reset",
      expiresAt: new Date(Date.now() + 3600_000),
      used: false,
    };

    const req = new NextRequest("http://localhost:3000/api/auth/reset-password", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        token: "tok_reset_1",
        password: "NewStrongPass2!",
      }),
    });
    const res = await postResetPassword(req);
    assert.strictEqual(res.status, 200);
    assert.strictEqual(checkRateLimit(key).allowed, true);

    // Precheck & second submit with the same already-used token both report TOKEN_USED cleanly
    const getUsedRes = await getResetPassword(
      new NextRequest("http://localhost:3000/api/auth/reset-password?token=tok_reset_1")
    );
    assert.strictEqual(getUsedRes.status, 400);
    const getUsedBody = await getUsedRes.json();
    assert.strictEqual(getUsedBody.valid, false);
    assert.strictEqual(getUsedBody.code, "TOKEN_USED");

    const secondPostRes = await postResetPassword(
      new NextRequest("http://localhost:3000/api/auth/reset-password", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          token: "tok_reset_1",
          password: "NewStrongPass2!",
        }),
      })
    );
    assert.strictEqual(secondPostRes.status, 400);
    const secondBody = await secondPostRes.json();
    assert.strictEqual(secondBody.code, "TOKEN_USED");
  });

  it("GET /api/auth/reset-password returns valid=true for fresh unused reset tokens", async () => {
    state.verificationTokens["tok_fresh_1"] = {
      id: "pr_fresh_1",
      token: "tok_fresh_1",
      userId: "usr_test_1",
      email: "student@example.com",
      type: "password_reset",
      expiresAt: new Date(Date.now() + 3600_000),
      used: false,
    };

    const res = await getResetPassword(
      new NextRequest("http://localhost:3000/api/auth/reset-password?token=tok_fresh_1")
    );
    assert.strictEqual(res.status, 200);
    const body = await res.json();
    assert.strictEqual(body.valid, true);
  });

  it("preserves PrismaPromise Symbol.toStringTag and requestTransaction for prisma.$transaction([...])", async () => {
    const saved = g.prisma;
    try {
      // 1. Test against a strict mock mimicking Prisma 5's _transactionWithArray check
      const calls: string[] = [];
      g.prisma = {
        verificationToken: {
          update: () => {
            const p: any = Promise.resolve({ id: "vt_1", used: true });
            Object.defineProperty(p, Symbol.toStringTag, { value: "PrismaPromise" });
            p.requestTransaction = () => {
              calls.push("vt.requestTx");
              return p;
            };
            return p;
          },
        },
        user: {
          update: () => {
            const p: any = Promise.resolve({ id: "usr_1", email: "a@b.com" });
            Object.defineProperty(p, Symbol.toStringTag, { value: "PrismaPromise" });
            p.requestTransaction = () => {
              calls.push("user.requestTx");
              return p;
            };
            return p;
          },
        },
        $transaction: async (items: any[]) => {
          for (const item of items) {
            if (item?.[Symbol.toStringTag] !== "PrismaPromise") {
              throw new Error("All elements of the array need to be Prisma Client promises.");
            }
          }
          return Promise.all(items.map((item) => item.requestTransaction()));
        },
      };

      const res = await prisma.$transaction([
        prisma.verificationToken.update({ where: { id: "vt_1" }, data: { used: true } }),
        prisma.user.update({ where: { id: "usr_1" }, data: { passwordHash: "h" } }),
      ]);
      assert.strictEqual(res.length, 2);
      assert.deepStrictEqual(calls, ["vt.requestTx", "user.requestTx"]);

      // 2. Test against the real generated PrismaClient instance (passes _transactionWithArray check;
      // fails only on network reachability inside sandbox, NEVER with 'Prisma Client promises' error)
      g.prisma = undefined;
      const realP1 = prisma.verificationToken.update({ where: { id: "x", used: false }, data: { used: true } });
      const realP2 = prisma.user.update({ where: { id: "x" }, data: { passwordHash: "y" } });
      assert.strictEqual((realP1 as any)[Symbol.toStringTag], "PrismaPromise");
      assert.strictEqual(typeof (realP1 as any).requestTransaction, "function");

      await assert.rejects(
        () => prisma.$transaction([realP1, realP2]),
        (err: any) => !String(err?.message || "").includes("All elements of the array need to be Prisma Client promises")
      );
    } finally {
      g.prisma = saved;
    }
  });

  it("withPrismaRetry retries transient errors but rethrows non-transient errors immediately", async () => {
    let transientCalls = 0;
    const ok = await withPrismaRetry(
      async () => {
        transientCalls++;
        if (transientCalls === 1) {
          const e: any = new Error("Server has closed the connection");
          e.code = "P1017";
          throw e;
        }
        return "recovered";
      },
      { retries: 2, delayMs: 10 }
    );
    assert.strictEqual(ok, "recovered");
    assert.strictEqual(transientCalls, 2);

    let nonTransientCalls = 0;
    await assert.rejects(
      () =>
        withPrismaRetry(
          async () => {
            nonTransientCalls++;
            const e: any = new Error("Unique constraint failed");
            e.code = "P2002";
            assert.strictEqual(isTransientPrismaError(e), false);
            throw e;
          },
          { retries: 2, delayMs: 10 }
        ),
      /Unique constraint failed/
    );
    assert.strictEqual(nonTransientCalls, 1);
  });
});
