"use client";

interface ClientCacheEntry<T = unknown> {
  data: T;
  fetchedAt: number;
  expiresAt: number;
}

const DEFAULT_STALE_MS = 20_000;
const DEFAULT_TTL_MS = 5 * 60 * 1000;

const clientCache = new Map<string, ClientCacheEntry>();
const clientInflight = new Map<string, Promise<unknown>>();
let cacheGeneration = 0;

export function getCachedJsonSnapshot<T = any>(
  url: string,
  ttlMs: number = DEFAULT_TTL_MS
): T | null {
  if (typeof window === "undefined") return null;
  const entry = clientCache.get(url);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    clientCache.delete(url);
    return null;
  }
  if (Date.now() - entry.fetchedAt > ttlMs) {
    clientCache.delete(url);
    return null;
  }
  return entry.data as T;
}

export function setCachedJsonSnapshot<T = any>(
  url: string,
  data: T,
  ttlMs: number = DEFAULT_TTL_MS
): void {
  const now = Date.now();
  clientCache.set(url, {
    data,
    fetchedAt: now,
    expiresAt: now + ttlMs,
  });
}

export function invalidateClientCache(prefixOrExact?: string): void {
  if (!prefixOrExact) {
    cacheGeneration++;
    clientCache.clear();
    clientInflight.clear();
    return;
  }
  for (const key of Array.from(clientCache.keys())) {
    if (key === prefixOrExact || key.startsWith(prefixOrExact)) {
      clientCache.delete(key);
    }
  }
  for (const key of Array.from(clientInflight.keys())) {
    if (key === prefixOrExact || key.startsWith(prefixOrExact)) {
      clientInflight.delete(key);
    }
  }
}

export function clearClientCache(): void {
  invalidateClientCache();
}

export interface CachedFetchResult<T = any> {
  ok: boolean;
  status: number;
  data: T | null;
  fromCache: boolean;
}

async function fetchAndStore<T>(
  url: string,
  ttlMs: number
): Promise<{ ok: boolean; status: number; data: T | null }> {
  const existing = clientInflight.get(url) as
    | Promise<{ ok: boolean; status: number; data: T | null }>
    | undefined;
  if (existing) {
    return existing;
  }

  const startGen = cacheGeneration;
  const reqPromise = fetch(url, { cache: "no-store" })
    .then(async (res) => {
      if (res.status === 401) {
        clearClientCache();
        return { ok: false, status: 401, data: null };
      }
      const data = (await res.json().catch(() => null)) as T | null;
      if (res.ok && data && (data as any)?.success !== false && cacheGeneration === startGen) {
        setCachedJsonSnapshot(url, data, ttlMs);
      }
      return { ok: res.ok, status: res.status, data };
    })
    .finally(() => {
      if (clientInflight.get(url) === reqPromise) {
        clientInflight.delete(url);
      }
    });

  clientInflight.set(url, reqPromise);
  return reqPromise;
}

export async function cachedFetchJson<T = any>(
  url: string,
  options?: {
    staleTimeMs?: number;
    ttlMs?: number;
    forceRefresh?: boolean;
    onRevalidate?: (freshData: T) => void;
  }
): Promise<CachedFetchResult<T>> {
  const staleTimeMs = options?.staleTimeMs ?? DEFAULT_STALE_MS;
  const ttlMs = options?.ttlMs ?? DEFAULT_TTL_MS;
  const now = Date.now();

  if (!options?.forceRefresh) {
    const entry = clientCache.get(url);
    if (entry && entry.expiresAt > now) {
      const age = now - entry.fetchedAt;
      if (age >= staleTimeMs) {
        fetchAndStore<T>(url, ttlMs)
          .then((fresh) => {
            if (fresh.ok && fresh.data && options?.onRevalidate) {
              options.onRevalidate(fresh.data);
            }
          })
          .catch(() => {});
      }
      return {
        ok: true,
        status: 200,
        data: entry.data as T,
        fromCache: true,
      };
    }
  }

  const fresh = await fetchAndStore<T>(url, ttlMs);
  return {
    ...fresh,
    fromCache: false,
  };
}

export function prefetchJson(url: string, staleTimeMs: number = 45_000): void {
  if (typeof window === "undefined") return;
  const entry = clientCache.get(url);
  if (entry && Date.now() - entry.fetchedAt < staleTimeMs && entry.expiresAt > Date.now()) {
    return;
  }
  if (clientInflight.has(url)) return;
  fetchAndStore(url, DEFAULT_TTL_MS).catch(() => {});
}
