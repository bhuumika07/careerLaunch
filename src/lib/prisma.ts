// src/lib/prisma.ts
import { PrismaClient } from "@prisma/client";

const globalForPrisma = globalThis as unknown as {
  prisma: any;
  prismaDbOfflineUntil?: number;
  prismaConsecutiveFailures?: number;
};

const realPrisma =
  globalForPrisma.prisma ??
  new PrismaClient({
    log: process.env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
  });

if (process.env.NODE_ENV !== "production" && !globalForPrisma.prisma) {
  globalForPrisma.prisma = realPrisma;
}

export function getPrismaErrorCode(err: unknown): string | undefined {
  if (!err || typeof err !== "object") return undefined;
  const code = (err as { code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

export function isTransientPrismaError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const code = getPrismaErrorCode(err);
  if (code && ["P1001", "P1008", "P1017", "P2024", "P2028"].includes(code)) {
    return true;
  }

  const name = String((err as { name?: unknown }).name || "");
  const msg = String((err as { message?: unknown }).message || "").toLowerCase();

  if (msg.includes("circuit breaker") && msg.includes("offline")) {
    return false;
  }

  return (
    name === "PrismaClientInitializationError" ||
    msg.includes("server has closed the connection") ||
    msg.includes("connection terminated unexpectedly") ||
    msg.includes("connection reset") ||
    msg.includes("econnreset") ||
    msg.includes("etimedout") ||
    msg.includes("socket hang up") ||
    msg.includes("timed out fetching a new connection") ||
    msg.includes("can't reach database server") ||
    msg.includes("engine is not yet connected")
  );
}

export async function withPrismaRetry<T>(
  operation: () => Promise<T>,
  options: { retries?: number; delayMs?: number } = {}
): Promise<T> {
  const retries = options.retries ?? 2;
  const delayMs = options.delayMs ?? 150;
  let lastError: unknown;

  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await operation();
    } catch (err) {
      lastError = err;
      if (attempt >= retries || !isTransientPrismaError(err)) {
        throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, delayMs * (attempt + 1)));
    }
  }

  throw lastError;
}

function isOffline(): boolean {
  if (!globalForPrisma.prismaDbOfflineUntil) return false;
  return Date.now() < globalForPrisma.prismaDbOfflineUntil;
}

function recordSuccess() {
  globalForPrisma.prismaConsecutiveFailures = 0;
  globalForPrisma.prismaDbOfflineUntil = undefined;
}

function markFailure() {
  const failures = (globalForPrisma.prismaConsecutiveFailures ?? 0) + 1;
  globalForPrisma.prismaConsecutiveFailures = failures;
  // Only trip circuit breaker after 3 consecutive connection failures, and recover in 5s
  if (failures >= 3) {
    globalForPrisma.prismaDbOfflineUntil = Date.now() + 5_000;
  }
}

function recordConnectionFailure(err: any) {
  const msg = err?.message || "";
  if (
    err?.name === "PrismaClientInitializationError" ||
    msg.includes("Authentication failed") ||
    msg.includes("Can't reach database server") ||
    msg.includes("Connection refused") ||
    msg.includes("ECONNREFUSED") ||
    msg.includes("the provided database credentials")
  ) {
    markFailure();
  }
}

function wrapWithCircuitBreaker<T>(promiseLike: T): T {
  if (!promiseLike || typeof (promiseLike as any).then !== "function") {
    return promiseLike;
  }

  // Preserve PrismaPromise identity (`Symbol.toStringTag === "PrismaPromise"` and `.requestTransaction`)
  // so array batch transactions `prisma.$transaction([...])` accept proxied calls directly.
  const proxy: any = new Proxy(promiseLike as any, {
    get(targetObj, prop) {
      if (prop === "then") {
        const origThen = targetObj.then.bind(targetObj);
        return (onFulfilled?: any, onRejected?: any) =>
          origThen(
            (val: any) => {
              recordSuccess();
              return onFulfilled ? onFulfilled(val) : val;
            },
            (err: any) => {
              recordConnectionFailure(err);
              if (onRejected) return onRejected(err);
              throw err;
            }
          );
      }
      if (prop === "catch") {
        return (onRejected?: any) => proxy.then(undefined, onRejected);
      }
      if (prop === "finally") {
        const origFinally = targetObj.finally;
        if (typeof origFinally === "function") {
          return (onFinally?: any) => origFinally.call(proxy, onFinally);
        }
      }
      if (prop === "requestTransaction") {
        const origReqTx = targetObj.requestTransaction;
        if (typeof origReqTx === "function") {
          return (...txArgs: any[]) => wrapWithCircuitBreaker(origReqTx.apply(targetObj, txArgs));
        }
      }
      const value = Reflect.get(targetObj, prop, targetObj);
      return typeof value === "function" ? value.bind(targetObj) : value;
    },
  });

  return proxy;
}

export const prisma: PrismaClient = new Proxy(realPrisma, {
  get(target, prop) {
    const active = globalForPrisma.prisma || target;
    const model = active[prop];

    // If it's a function, primitive, or a non-PrismaClient test mock, return directly
    if (typeof model !== "object" || model === null) {
      return typeof model === "function" ? model.bind(active) : model;
    }

    // Wrap model methods (findUnique, findMany, update, etc.) with circuit breaker
    // WITHOUT breaking lazy PrismaPromise semantics required by prisma.$transaction([...]).
    return new Proxy(model, {
      get(modelTarget, methodProp) {
        const method = modelTarget[methodProp];
        if (typeof method !== "function") return method;

        return (...args: any[]) => {
          if (isOffline()) {
            return Promise.reject(
              new Error(`[Prisma Circuit Breaker] PostgreSQL is offline; using instant fallback.`)
            );
          }

          try {
            const rawPromise = method.apply(modelTarget, args);
            return wrapWithCircuitBreaker(rawPromise);
          } catch (err: any) {
            recordConnectionFailure(err);
            throw err;
          }
        };
      },
    });
  },
});
