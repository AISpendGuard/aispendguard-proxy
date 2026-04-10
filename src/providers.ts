/**
 * Provider URL resolution and domain allowlist.
 *
 * SECURITY: Domain allowlist prevents SSRF via X-ASG-Base-URL header.
 * Only known provider domains are allowed.
 */

/** Allowed provider domains — SSRF prevention. */
const ALLOWED_DOMAINS = new Set([
  "api.openai.com",
  "api.anthropic.com",
  "generativelanguage.googleapis.com",
]);

/** Model prefix → provider base URL mapping. */
const MODEL_PREFIX_MAP: Array<[string[], string]> = [
  [["gpt-", "o1-", "o3-", "o4-", "chatgpt-", "dall-e-", "whisper-", "tts-"], "https://api.openai.com"],
  [["claude-"], "https://api.anthropic.com"],
  [["gemini-"], "https://generativelanguage.googleapis.com"],
];

export interface ProviderInfo {
  baseUrl: string;
  provider: string;
}

/**
 * Resolve the provider base URL from the model name or custom headers.
 *
 * Priority:
 * 1. X-ASG-Base-URL header (validated against allowlist)
 * 2. X-ASG-Provider header (maps to known base URL)
 * 3. Model name prefix matching
 *
 * @returns ProviderInfo or null if provider cannot be determined
 */
export function resolveProvider(
  model: string | undefined,
  customBaseUrl: string | undefined,
  customProvider: string | undefined
): ProviderInfo | null {
  // Custom base URL — validate against allowlist
  if (customBaseUrl) {
    if (!isAllowedUrl(customBaseUrl)) {
      return null; // SSRF blocked
    }
    const provider = detectProviderFromUrl(customBaseUrl) || "unknown";
    return { baseUrl: customBaseUrl.replace(/\/+$/, ""), provider };
  }

  // Custom provider header
  if (customProvider) {
    const info = resolveByProviderName(customProvider);
    if (info) return info;
  }

  // Model prefix matching
  if (model) {
    const lower = model.toLowerCase();
    for (const [prefixes, baseUrl] of MODEL_PREFIX_MAP) {
      if (prefixes.some((p) => lower.startsWith(p))) {
        return {
          baseUrl,
          provider: detectProviderFromUrl(baseUrl) || "unknown",
        };
      }
    }
  }

  return null;
}

/** Validate a URL against the domain allowlist. Rejects non-HTTPS to prevent MITM. */
export function isAllowedUrl(urlStr: string): boolean {
  try {
    const url = new URL(urlStr);
    if (url.protocol !== "https:") return false; // S1: prevent protocol downgrade MITM
    return ALLOWED_DOMAINS.has(url.hostname);
  } catch {
    return false;
  }
}

function resolveByProviderName(name: string): ProviderInfo | null {
  const lower = name.toLowerCase();
  if (lower === "openai") return { baseUrl: "https://api.openai.com", provider: "openai" };
  if (lower === "anthropic") return { baseUrl: "https://api.anthropic.com", provider: "anthropic" };
  if (lower === "google" || lower === "gemini") {
    return { baseUrl: "https://generativelanguage.googleapis.com", provider: "google" };
  }
  return null;
}

function detectProviderFromUrl(url: string): string | null {
  if (url.includes("openai.com")) return "openai";
  if (url.includes("anthropic.com")) return "anthropic";
  if (url.includes("googleapis.com")) return "google";
  return null;
}
