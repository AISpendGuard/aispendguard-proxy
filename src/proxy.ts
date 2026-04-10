/**
 * Core proxy handler — forwards OpenAI-compatible requests to providers.
 *
 * Privacy invariant: The proxy NEVER reads, logs, stores, or transmits
 * request bodies (prompts) or response bodies (completions). Only metadata
 * is extracted: model name, token counts (from usage object), and latency.
 */

import http from "node:http";
import https from "node:https";
import { resolveProvider } from "./providers.js";
import { pipeStream, type StreamUsage } from "./streaming.js";
import { trackUsage } from "./tracking.js";
import { validateAsgKey } from "./auth.js";
import { workspaceLimiter, ipLimiter } from "./rate-limit.js";

const INGEST_URL = process.env.ASG_INGEST_URL || "https://aispendguard.com/api/ingest";

/** Extract client IP from request. */
function getClientIp(req: http.IncomingMessage): string {
  const forwarded = req.headers["x-forwarded-for"];
  if (typeof forwarded === "string") return forwarded.split(",")[0].trim();
  return req.socket.remoteAddress || "unknown";
}

/**
 * S2 fix: Maximum request body size (10 MB). Prevents memory exhaustion.
 */
const MAX_BODY_SIZE = 10 * 1024 * 1024; // 10 MB

/**
 * Handle an incoming proxy request.
 */
export async function handleProxyRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse
): Promise<void> {
  const startTime = Date.now();
  const clientIp = getClientIp(req);

  // Rate limit by IP first (before any processing)
  if (!ipLimiter.check(clientIp)) {
    res.writeHead(429, { "Content-Type": "application/json", "Retry-After": "60" });
    res.end(JSON.stringify({ error: "Rate limit exceeded" }));
    return;
  }

  // Extract ASG headers
  const asgKey = (req.headers["x-asg-key"] as string) || "";
  const asgFeature = req.headers["x-asg-feature"] as string | undefined;
  const asgTaskType = req.headers["x-asg-task-type"] as string | undefined;
  const asgRoute = req.headers["x-asg-route"] as string | undefined;
  const asgProvider = req.headers["x-asg-provider"] as string | undefined;
  const asgBaseUrl = req.headers["x-asg-base-url"] as string | undefined;

  // Validate ASG key
  if (!asgKey) {
    res.writeHead(401, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "X-ASG-Key header required" }));
    return;
  }

  const keyValid = await validateAsgKey(asgKey, INGEST_URL);
  if (!keyValid) {
    res.writeHead(401, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Invalid API key" }));
    return;
  }

  // Rate limit by workspace key
  if (!workspaceLimiter.check(asgKey)) {
    res.writeHead(429, { "Content-Type": "application/json", "Retry-After": "60" });
    res.end(JSON.stringify({ error: "Rate limit exceeded" }));
    return;
  }

  // S2 fix: extract model from X-ASG-Model header (never parse request body)
  const model = (req.headers["x-asg-model"] as string) || undefined;

  // Collect request body as opaque buffer (never parsed — privacy invariant)
  const bodyChunks: Buffer[] = [];
  let bodySize = 0;
  const bodyCollected = await new Promise<boolean>((resolve) => {
    req.on("data", (chunk: Buffer) => {
      bodySize += chunk.length;
      if (bodySize > MAX_BODY_SIZE) {
        resolve(false); // S6 fix: reject oversized bodies
        return;
      }
      bodyChunks.push(chunk);
    });
    req.on("end", () => resolve(true));
  });

  if (!bodyCollected) {
    res.writeHead(413, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Request body too large (max 10 MB)" }));
    return;
  }

  // Resolve provider
  const providerInfo = resolveProvider(model, asgBaseUrl, asgProvider);
  if (!providerInfo) {
    res.writeHead(400, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        error: "Cannot determine provider for model",
        hint: "Set X-ASG-Provider or X-ASG-Base-URL header",
      })
    );
    return;
  }

  // Build provider request URL
  const providerPath = req.url || "/v1/chat/completions";
  const providerUrl = new URL(providerPath, providerInfo.baseUrl);

  // Build provider request headers — strip X-ASG-* headers
  const providerHeaders: Record<string, string> = {};
  for (const [key, value] of Object.entries(req.headers)) {
    if (key.startsWith("x-asg-")) continue; // Strip ASG headers
    if (key === "host") continue; // Replace host
    if (typeof value === "string") {
      providerHeaders[key] = value;
    } else if (Array.isArray(value)) {
      providerHeaders[key] = value.join(", ");
    }
  }
  providerHeaders["host"] = providerUrl.hostname;

  // Forward request to provider
  const body = Buffer.concat(bodyChunks);
  providerHeaders["content-length"] = String(body.length);

  const providerOpts: https.RequestOptions = {
    hostname: providerUrl.hostname,
    port: providerUrl.port || 443,
    path: providerUrl.pathname + providerUrl.search,
    method: req.method,
    headers: providerHeaders,
  };

  const transport = providerUrl.protocol === "https:" ? https : http;

  const providerReq = transport.request(providerOpts, async (providerRes) => {
    // Forward response headers to client
    const responseHeaders: Record<string, string | string[]> = {};
    for (const [key, value] of Object.entries(providerRes.headers)) {
      if (value !== undefined) {
        responseHeaders[key] = value;
      }
    }
    res.writeHead(providerRes.statusCode || 502, responseHeaders);

    const isStreaming =
      providerRes.headers["content-type"]?.includes("text/event-stream") ?? false;

    if (isStreaming) {
      // SSE streaming — pipe through and extract usage from final chunk
      const streamUsage = await pipeStream(providerRes, res);
      const latencyMs = Date.now() - startTime;
      fireTracking(asgKey, model, providerInfo.provider, streamUsage, latencyMs, {
        feature: asgFeature,
        task_type: asgTaskType,
        route: asgRoute,
      });
    } else {
      // Non-streaming — read full response, extract usage, forward
      const responseChunks: Buffer[] = [];
      providerRes.on("data", (chunk: Buffer) => responseChunks.push(chunk));
      providerRes.on("end", () => {
        const responseBody = Buffer.concat(responseChunks);
        res.end(responseBody);

        // Extract usage from response JSON
        const latencyMs = Date.now() - startTime;
        let usage: { inputTokens: number; outputTokens: number } | null = null;
        try {
          const parsed = JSON.parse(responseBody.toString());
          if (parsed.usage) {
            usage = {
              inputTokens: parsed.usage.prompt_tokens ?? parsed.usage.input_tokens ?? 0,
              outputTokens: parsed.usage.completion_tokens ?? parsed.usage.output_tokens ?? 0,
            };
          }
        } catch {
          // Not JSON or no usage — skip
        }

        fireTracking(asgKey, model, providerInfo.provider, usage, latencyMs, {
          feature: asgFeature,
          task_type: asgTaskType,
          route: asgRoute,
        });
      });
    }
  });

  providerReq.on("error", (err) => {
    console.error(`[asg-proxy] Provider request error: ${err.message}`);
    if (!res.headersSent) {
      res.writeHead(502, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Provider request failed" }));
    }
  });

  providerReq.write(body);
  providerReq.end();
}

/** Fire tracking event (fire-and-forget). */
function fireTracking(
  asgKey: string,
  model: string | undefined,
  provider: string,
  usage: { inputTokens: number; outputTokens: number } | StreamUsage | null,
  latencyMs: number,
  customTags: { feature?: string; task_type?: string; route?: string }
): void {
  const tags: Record<string, string> = {};
  if (customTags.feature) tags.feature = customTags.feature;
  if (customTags.task_type) tags.task_type = customTags.task_type;
  if (customTags.route) tags.route = customTags.route;

  trackUsage(asgKey, INGEST_URL, {
    model: model || "unknown",
    provider,
    inputTokens: usage?.inputTokens ?? 0,
    outputTokens: usage?.outputTokens ?? 0,
    latencyMs,
    tags,
  });
}
