// Shared in-memory caches stored on globalThis so RSC layouts and API route handlers
// share warm entries and can invalidate across module boundaries.

type CacheEntry = {
  value: unknown;
  softExpiresAt: number;
  expiresAt: number;
};

type CacheBucket = Map<string, CacheEntry>;

const g = globalThis as unknown as {
  __clCacheBuckets?: Record<string, CacheBucket>;
  __clCacheInflight?: Map<string, Promise<unknown>>;
  __clCacheGen?: Map<string, number>;
};

function getBuckets(): Record<string, CacheBucket> {
  if (!g.__clCacheBuckets) {
    g.__clCacheBuckets = {};
  }
  return g.__clCacheBuckets;
}

function getInflight(): Map<string, Promise<unknown>> {
  if (!g.__clCacheInflight) {
    g.__clCacheInflight = new Map();
  }
  return g.__clCacheInflight;
}

function getGenerations(): Map<string, number> {
  if (!g.__clCacheGen) {
    g.__clCacheGen = new Map();
  }
  return g.__clCacheGen;
}

function fullCacheKey(bucketName: string, key: string): string {
  return `${bucketName}::${key}`;
}

export function getGlobalBucket(name: string): CacheBucket {
  const buckets = getBuckets();
  if (!buckets[name]) {
    buckets[name] = new Map();
  }
  return buckets[name];
}

export function getCachedValue<T>(bucketName: string, key: string): T | undefined {
  const bucket = getGlobalBucket(bucketName);
  const entry = bucket.get(key);
  if (!entry) return undefined;
  if (entry.expiresAt <= Date.now()) {
    bucket.delete(key);
    return undefined;
  }
  return entry.value as T;
}

export function setCachedValue<T>(
  bucketName: string,
  key: string,
  value: T,
  ttlMs: number,
  softTtlMs?: number
): void {
  const now = Date.now();
  getGlobalBucket(bucketName).set(key, {
    value,
    softExpiresAt: now + Math.min(ttlMs, softTtlMs ?? ttlMs),
    expiresAt: now + ttlMs,
  });
}

/**
 * Coalesced Stale-While-Revalidate cache helper:
 * - Fresh (< softTtlMs): returns immediately.
 * - Stale-while-valid (softTtlMs..hardTtlMs): returns cached value immediately & refreshes once in background.
 * - Missing / expired: coalesces concurrent callers into ONE loader() call.
 */
export async function getOrLoadCached<T>(
  bucketName: string,
  key: string,
  loader: () => Promise<T>,
  options: { softTtlMs?: number; hardTtlMs: number; skipCache?: boolean }
): Promise<T> {
  if (options.skipCache) {
    return loader();
  }

  const bucket = getGlobalBucket(bucketName);
  const entry = bucket.get(key);
  const now = Date.now();
  const compositeKey = fullCacheKey(bucketName, key);
  const gens = getGenerations();
  const inflight = getInflight();

  const triggerRefresh = () => {
    if (inflight.has(compositeKey)) {
      return inflight.get(compositeKey) as Promise<T>;
    }
    const startGen = gens.get(compositeKey) ?? 0;
    const p = loader()
      .then((val) => {
        if ((gens.get(compositeKey) ?? 0) === startGen && val !== undefined) {
          setCachedValue(
            bucketName,
            key,
            val,
            options.hardTtlMs,
            options.softTtlMs ?? options.hardTtlMs
          );
        }
        return val;
      })
      .finally(() => {
        if (inflight.get(compositeKey) === p) {
          inflight.delete(compositeKey);
        }
      });
    inflight.set(compositeKey, p);
    return p;
  };

  if (entry && entry.expiresAt > now) {
    if (entry.softExpiresAt <= now) {
      triggerRefresh().catch(() => {});
    }
    return entry.value as T;
  }

  if (entry) {
    bucket.delete(key);
  }

  return triggerRefresh();
}

export function invalidateCacheKey(bucketName: string, key: string): void {
  getGlobalBucket(bucketName).delete(key);
  const compositeKey = fullCacheKey(bucketName, key);
  const gens = getGenerations();
  gens.set(compositeKey, (gens.get(compositeKey) ?? 0) + 1);
  getInflight().delete(compositeKey);
}

export function invalidateCacheBucket(bucketName: string): void {
  getGlobalBucket(bucketName).clear();
  const prefix = `${bucketName}::`;
  const gens = getGenerations();
  const inflight = getInflight();
  for (const k of Array.from(inflight.keys())) {
    if (k.startsWith(prefix)) {
      inflight.delete(k);
      gens.set(k, (gens.get(k) ?? 0) + 1);
    }
  }
}

export function invalidateStudentDataCaches(userId: string): void {
  invalidateCacheKey("profile_summary", userId);
  invalidateCacheKey("recommended_user", userId);
  invalidateCacheKey("student_ai_context", userId);
  invalidateCacheKey("resume_text", userId);

  const gAny = globalThis as unknown as {
    __clNarrativeCache?: Map<string, unknown>;
    __clPrepCache?: Map<string, unknown>;
  };
  const userToken = `::${userId}::`;
  for (const cache of [gAny.__clNarrativeCache, gAny.__clPrepCache]) {
    if (!cache) continue;
    for (const k of Array.from(cache.keys())) {
      if (k.includes(userToken)) {
        cache.delete(k);
      }
    }
  }
}
