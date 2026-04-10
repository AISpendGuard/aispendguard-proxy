/**
 * ASG API key validation with caching.
 *
 * Validates X-ASG-Key by calling the ingest API. Results cached for 5 min
 * to avoid per-request validation overhead.
 */

import https from "node:https";

interface CacheEntry {
  valid: boolean;
  expiresAt: number;
}

const CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const MAX_CACHE_SIZE = 10_000; // S4 fix: cap cache to prevent memory exhaustion
const keyCache = new Map<string, CacheEntry>();

/**
 * Validate an ASG API key. Returns true if valid, false otherwise.
 * Uses a 5-minute cache to avoid per-request validation.
 */
export async function validateAsgKey(
  key: string,
  ingestUrl: string
): Promise<boolean> {
  if (!key || !key.startsWith("asg_")) {
    return false;
  }

  // Check cache
  const cached = keyCache.get(key);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.valid;
  }

  // Validate by calling ingest API health endpoint
  try {
    const valid = await checkKeyWithIngestApi(key, ingestUrl);
    // S4 fix: evict oldest entry if cache is full
    if (keyCache.size >= MAX_CACHE_SIZE) {
      const oldest = keyCache.keys().next().value;
      if (oldest !== undefined) keyCache.delete(oldest);
    }
    keyCache.set(key, { valid, expiresAt: Date.now() + CACHE_TTL_MS });
    return valid;
  } catch {
    // On network failure, reject the key (fail closed)
    return false;
  }
}

/**
 * S3 fix: Validate key by sending an empty events array.
 * The ingest API returns 400 "No events" for valid keys, 401/403 for invalid.
 * This avoids creating fake events in the workspace.
 */
async function checkKeyWithIngestApi(
  key: string,
  ingestUrl: string
): Promise<boolean> {
  return new Promise((resolve) => {
    const url = new URL(ingestUrl);
    const body = JSON.stringify({ events: [] });
    const opts: https.RequestOptions = {
      hostname: url.hostname,
      port: url.port || 443,
      path: url.pathname,
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": key,
        "Content-Length": String(Buffer.byteLength(body)),
      },
      timeout: 5000,
    };

    const req = https.request(opts, (res) => {
      // 200 or 400 (validation error like "No events") means the key is valid
      // 401/403 means invalid key
      resolve(res.statusCode !== 401 && res.statusCode !== 403);
      res.resume(); // consume response
    });

    req.on("error", () => resolve(false));
    req.on("timeout", () => {
      req.destroy();
      resolve(false);
    });

    req.write(body);
    req.end();
  });
}

/** Clear the key cache (for testing). */
export function clearKeyCache(): void {
  keyCache.clear();
}
