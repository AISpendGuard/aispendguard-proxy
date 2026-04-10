/**
 * AISpendGuard Cost-Tracking Proxy — HTTP server.
 *
 * Transparently forwards OpenAI-compatible API calls to providers,
 * extracts usage metadata from responses, and fires tracking events.
 *
 * The proxy NEVER inspects or stores request/response content.
 */

import http from "node:http";
import { handleProxyRequest } from "./proxy.js";
import { ipLimiter, workspaceLimiter } from "./rate-limit.js";

const PORT = parseInt(process.env.PORT || "8787", 10);
const HOST = process.env.HOST || "0.0.0.0";

const server = http.createServer(async (req, res) => {
  // CORS headers for browser-based SDK usage
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader(
    "Access-Control-Allow-Headers",
    "Content-Type, Authorization, X-ASG-Key, X-ASG-Model, X-ASG-Feature, X-ASG-Task-Type, X-ASG-Route, X-ASG-Provider, X-ASG-Base-URL"
  );

  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }

  // Health check
  if (req.url === "/health") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ status: "ok", service: "aispendguard-proxy" }));
    return;
  }

  // Proxy all /v1/* paths
  if (req.url?.startsWith("/v1/")) {
    try {
      await handleProxyRequest(req, res);
    } catch (err) {
      console.error(`[asg-proxy] Unhandled error: ${err}`);
      if (!res.headersSent) {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Internal proxy error" }));
      }
    }
    return;
  }

  // Unknown path
  res.writeHead(404, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ error: "Not found. Use /v1/* for API proxy or /health for health check." }));
});

server.listen(PORT, HOST, () => {
  console.log(`[asg-proxy] Listening on ${HOST}:${PORT}`);
});

// S5 fix: periodically clean up stale rate limiter entries
const cleanupInterval = setInterval(() => {
  ipLimiter.cleanup();
  workspaceLimiter.cleanup();
}, 60_000);

// Graceful shutdown
process.on("SIGTERM", () => {
  console.log("[asg-proxy] Shutting down...");
  clearInterval(cleanupInterval);
  server.close(() => process.exit(0));
});

export { server };
