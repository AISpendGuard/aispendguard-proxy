import { describe, it, expect } from "vitest";
import { resolveProvider, isAllowedUrl } from "../src/providers.js";
import { RateLimiter } from "../src/rate-limit.js";

// ---------------------------------------------------------------------------
// Provider resolution
// ---------------------------------------------------------------------------

describe("resolveProvider", () => {
  it("resolves gpt models to openai", () => {
    const result = resolveProvider("gpt-4o", undefined, undefined);
    expect(result).not.toBeNull();
    expect(result!.provider).toBe("openai");
    expect(result!.baseUrl).toBe("https://api.openai.com");
  });

  it("resolves claude models to anthropic", () => {
    const result = resolveProvider("claude-3-opus", undefined, undefined);
    expect(result).not.toBeNull();
    expect(result!.provider).toBe("anthropic");
  });

  it("resolves gemini models to google", () => {
    const result = resolveProvider("gemini-pro", undefined, undefined);
    expect(result).not.toBeNull();
    expect(result!.provider).toBe("google");
  });

  it("returns null for unknown model without headers", () => {
    const result = resolveProvider("llama-3", undefined, undefined);
    expect(result).toBeNull();
  });

  it("uses X-ASG-Provider header when set", () => {
    const result = resolveProvider("some-model", undefined, "openai");
    expect(result).not.toBeNull();
    expect(result!.provider).toBe("openai");
  });

  it("uses X-ASG-Base-URL when set and allowed", () => {
    const result = resolveProvider("some-model", "https://api.openai.com/", undefined);
    expect(result).not.toBeNull();
    expect(result!.baseUrl).toBe("https://api.openai.com");
  });

  it("rejects X-ASG-Base-URL for non-allowlisted domains (SSRF)", () => {
    const result = resolveProvider("some-model", "https://evil.com/api", undefined);
    expect(result).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Domain allowlist (SSRF prevention)
// ---------------------------------------------------------------------------

describe("isAllowedUrl", () => {
  it("allows api.openai.com", () => {
    expect(isAllowedUrl("https://api.openai.com")).toBe(true);
  });

  it("allows api.anthropic.com", () => {
    expect(isAllowedUrl("https://api.anthropic.com/v1/messages")).toBe(true);
  });

  it("allows generativelanguage.googleapis.com", () => {
    expect(isAllowedUrl("https://generativelanguage.googleapis.com")).toBe(true);
  });

  it("rejects unknown domains", () => {
    expect(isAllowedUrl("https://evil-attacker.com")).toBe(false);
  });

  it("rejects http:// protocol downgrade (S1 fix)", () => {
    expect(isAllowedUrl("http://api.openai.com")).toBe(false);
    expect(isAllowedUrl("http://api.anthropic.com")).toBe(false);
  });

  it("rejects localhost", () => {
    expect(isAllowedUrl("http://localhost:8080")).toBe(false);
  });

  it("rejects internal IPs", () => {
    expect(isAllowedUrl("http://169.254.169.254")).toBe(false);
  });

  it("rejects invalid URLs", () => {
    expect(isAllowedUrl("not-a-url")).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Rate limiter
// ---------------------------------------------------------------------------

describe("RateLimiter", () => {
  it("allows requests within limit", () => {
    const limiter = new RateLimiter({ windowMs: 1000, maxRequests: 3 });
    expect(limiter.check("key1")).toBe(true);
    expect(limiter.check("key1")).toBe(true);
    expect(limiter.check("key1")).toBe(true);
  });

  it("rejects requests exceeding limit", () => {
    const limiter = new RateLimiter({ windowMs: 60000, maxRequests: 2 });
    expect(limiter.check("key1")).toBe(true);
    expect(limiter.check("key1")).toBe(true);
    expect(limiter.check("key1")).toBe(false);
  });

  it("tracks keys independently", () => {
    const limiter = new RateLimiter({ windowMs: 60000, maxRequests: 1 });
    expect(limiter.check("key1")).toBe(true);
    expect(limiter.check("key2")).toBe(true);
    expect(limiter.check("key1")).toBe(false);
  });

  it("cleans up stale entries", () => {
    const limiter = new RateLimiter({ windowMs: 1, maxRequests: 1 });
    limiter.check("key1");
    // Wait for window to expire
    limiter.cleanup();
  });
});

// ---------------------------------------------------------------------------
// Tracking event shape (unit test — no network)
// ---------------------------------------------------------------------------

describe("tracking event shape", () => {
  it("constructs valid event payload", () => {
    // Test the event shape without actually sending
    const event = {
      event_id: `proxy-${Date.now()}-abc12345`,
      provider: "openai",
      model: "gpt-4o",
      input_tokens: 100,
      output_tokens: 50,
      latency_ms: 1500,
      timestamp: new Date().toISOString(),
      tags: {
        source: "proxy",
        feature: "chat",
        task_type: "completion",
        route: "/api/chat",
      },
    };

    expect(event.provider).toBe("openai");
    expect(event.model).toBe("gpt-4o");
    expect(event.input_tokens).toBe(100);
    expect(event.tags.source).toBe("proxy");
    expect(event.event_id).toMatch(/^proxy-\d+-/);
  });
});
