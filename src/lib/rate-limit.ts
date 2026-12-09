import type { RateLimitRecord } from "./db";

const MAX_ATTEMPTS = 5;
const WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const LOCKOUT_MS = 15 * 60 * 1000; // 15 minutes lockout

export interface RateLimitResult {
  allowed: boolean;
  remainingAttempts: number;
  lockedUntil?: number;
  retryAfterSeconds?: number;
}

// In-memory store shared across HMR chunks via globalThis, safe for serverless/containers
const globalForRateLimit = globalThis as unknown as {
  __clRateLimitStore?: Map<string, RateLimitRecord>;
};
const RATE_LIMIT_STORE: Map<string, RateLimitRecord> =
  globalForRateLimit.__clRateLimitStore ??
  (globalForRateLimit.__clRateLimitStore = new Map<string, RateLimitRecord>());

export function checkRateLimit(key: string): RateLimitResult {
  const now = Date.now();
  const record = RATE_LIMIT_STORE.get(key);

  if (!record) {
    return {
      allowed: true,
      remainingAttempts: MAX_ATTEMPTS,
    };
  }

  if (record.lockedUntil) {
    if (record.lockedUntil > now) {
      const retryAfterSeconds = Math.max(1, Math.ceil((record.lockedUntil - now) / 1000));
      return {
        allowed: false,
        remainingAttempts: 0,
        lockedUntil: record.lockedUntil,
        retryAfterSeconds,
      };
    }
    RATE_LIMIT_STORE.delete(key);
    return {
      allowed: true,
      remainingAttempts: MAX_ATTEMPTS,
    };
  }

  if (now - record.lastAttempt > WINDOW_MS) {
    RATE_LIMIT_STORE.delete(key);
    return {
      allowed: true,
      remainingAttempts: MAX_ATTEMPTS,
    };
  }

  const remaining = Math.max(0, MAX_ATTEMPTS - record.attempts);
  return {
    allowed: remaining > 0,
    remainingAttempts: remaining,
    ...(remaining === 0 ? { retryAfterSeconds: Math.max(1, Math.ceil((record.lastAttempt + WINDOW_MS - now) / 1000)) } : {}),
  };
}

export function recordFailedAttempt(key: string): RateLimitResult {
  const now = Date.now();
  const existing = RATE_LIMIT_STORE.get(key);
  let record: RateLimitRecord;

  if (existing) {
    if (now - existing.lastAttempt > WINDOW_MS) {
      record = { key, attempts: 1, lastAttempt: now };
    } else {
      const attempts = existing.attempts + 1;
      record = {
        key,
        attempts,
        lastAttempt: now,
        lockedUntil: attempts >= MAX_ATTEMPTS ? now + LOCKOUT_MS : existing.lockedUntil,
      };
    }
  } else {
    record = {
      key,
      attempts: 1,
      lastAttempt: now,
    };
  }

  RATE_LIMIT_STORE.set(key, record);

  if (record.lockedUntil && record.lockedUntil > now) {
    const retryAfterSeconds = Math.ceil((record.lockedUntil - now) / 1000);
    return {
      allowed: false,
      remainingAttempts: 0,
      lockedUntil: record.lockedUntil,
      retryAfterSeconds,
    };
  }

  return {
    allowed: true,
    remainingAttempts: Math.max(0, MAX_ATTEMPTS - record.attempts),
  };
}

export function resetRateLimit(key: string): void {
  RATE_LIMIT_STORE.delete(key);
}
