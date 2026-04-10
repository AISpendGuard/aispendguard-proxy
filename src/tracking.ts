/**
 * Fire-and-forget usage event tracking.
 *
 * Sends usage events to the AISpendGuard ingest API. Failures are logged
 * but never affect the proxied response.
 */

import https from "node:https";

export interface UsageData {
  model: string;
  provider: string;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
  tags: Record<string, string>;
}

/**
 * Fire a usage event to the ingest API. Fire-and-forget — catches all errors.
 */
export function trackUsage(
  asgKey: string,
  ingestUrl: string,
  data: UsageData
): void {
  try {
    const url = new URL(ingestUrl);
    const payload = JSON.stringify({
      events: [
        {
          event_id: `proxy-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
          provider: data.provider,
          model: data.model,
          input_tokens: data.inputTokens,
          output_tokens: data.outputTokens,
          latency_ms: data.latencyMs,
          timestamp: new Date().toISOString(),
          tags: {
            source: "proxy",
            ...data.tags,
          },
        },
      ],
    });

    const opts: https.RequestOptions = {
      hostname: url.hostname,
      port: url.port || 443,
      path: url.pathname,
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": asgKey,
        "Content-Length": Buffer.byteLength(payload),
      },
      timeout: 5000,
    };

    const req = https.request(opts, (res) => {
      res.resume(); // consume response body
    });

    req.on("error", (err) => {
      console.warn(`[asg-proxy] Tracking failed: ${err.message}`);
    });

    req.on("timeout", () => {
      req.destroy();
      console.warn("[asg-proxy] Tracking request timed out");
    });

    req.write(payload);
    req.end();
  } catch (err) {
    console.warn(`[asg-proxy] Tracking error: ${err}`);
  }
}
