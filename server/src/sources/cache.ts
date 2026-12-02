import type { Db } from '../db.js';

export interface CacheHit<T> {
  value: T;
  fetchedAt: Date;
  fromCache: boolean;
}

/** A small SQLite-backed cache with a per-entry TTL. The clock is injectable for tests. */
export class Cache {
  private readonly inflight = new Map<string, Promise<CacheHit<unknown>>>();

  constructor(
    private readonly db: Db,
    private readonly now: () => number = Date.now,
  ) {}

  /** Returns the entry if present and not expired. */
  get<T>(key: string): CacheHit<T> | undefined {
    const row = this.db
      .prepare('SELECT json, fetched_at, ttl_seconds FROM cache WHERE key = ?')
      .get(key) as { json: string; fetched_at: number; ttl_seconds: number } | undefined;
    if (!row || this.now() - row.fetched_at >= row.ttl_seconds * 1000) return undefined;
    return { value: JSON.parse(row.json) as T, fetchedAt: new Date(row.fetched_at), fromCache: true };
  }

  set(key: string, value: unknown, ttlSeconds: number): Date {
    const fetchedAt = this.now();
    this.db
      .prepare('INSERT OR REPLACE INTO cache (key, json, fetched_at, ttl_seconds) VALUES (?, ?, ?, ?)')
      .run(key, JSON.stringify(value), fetchedAt, ttlSeconds);
    return new Date(fetchedAt);
  }

  /**
   * Cached value, or calls `fetch`, stores the result and returns it. Concurrent calls for the
   * same key share one fetch. Errors are not cached.
   */
  async getOrFetch<T>(key: string, ttlSeconds: number, fetch: () => Promise<T>): Promise<CacheHit<T>> {
    const hit = this.get<T>(key);
    if (hit) return hit;
    const pending = this.inflight.get(key);
    if (pending) return pending as Promise<CacheHit<T>>;
    const p = (async () => {
      try {
        const value = await fetch();
        return { value, fetchedAt: this.set(key, value, ttlSeconds), fromCache: false };
      } finally {
        this.inflight.delete(key);
      }
    })();
    this.inflight.set(key, p);
    return p;
  }

  /** Deletes expired entries; returns how many were removed. */
  prune(): number {
    return this.db.prepare('DELETE FROM cache WHERE fetched_at + ttl_seconds * 1000 <= ?').run(this.now()).changes;
  }
}

/** Runs async tasks with at most `limit` in flight, preserving result order. */
export async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]!);
    }
  });
  await Promise.all(workers);
  return results;
}
