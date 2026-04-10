/**
 * In-memory sliding window rate limiter.
 *
 * NOTE: Per-instance only — not distributed. If proxy scales to multiple
 * instances, rate limit state is per-instance. Redis-backed limiter for v2.
 */

interface WindowEntry {
  timestamps: number[];
}

export class RateLimiter {
  private windows = new Map<string, WindowEntry>();
  private readonly windowMs: number;
  private readonly maxRequests: number;

  constructor(opts: { windowMs: number; maxRequests: number }) {
    this.windowMs = opts.windowMs;
    this.maxRequests = opts.maxRequests;
  }

  /**
   * Check if a request is allowed for the given key.
   * @returns true if allowed, false if rate limited
   */
  check(key: string): boolean {
    const now = Date.now();
    let entry = this.windows.get(key);

    if (!entry) {
      entry = { timestamps: [] };
      this.windows.set(key, entry);
    }

    // Remove timestamps outside the window
    const cutoff = now - this.windowMs;
    entry.timestamps = entry.timestamps.filter((t) => t > cutoff);

    if (entry.timestamps.length >= this.maxRequests) {
      return false;
    }

    entry.timestamps.push(now);
    return true;
  }

  /** Periodic cleanup of stale entries. */
  cleanup(): void {
    const now = Date.now();
    const cutoff = now - this.windowMs;
    for (const [key, entry] of this.windows) {
      entry.timestamps = entry.timestamps.filter((t) => t > cutoff);
      if (entry.timestamps.length === 0) {
        this.windows.delete(key);
      }
    }
  }
}

/** 120 req/min per workspace (authenticated). */
export const workspaceLimiter = new RateLimiter({
  windowMs: 60_000,
  maxRequests: 120,
});

/** 60 req/min per IP (unauthenticated / before key validation). */
export const ipLimiter = new RateLimiter({
  windowMs: 60_000,
  maxRequests: 60,
});
