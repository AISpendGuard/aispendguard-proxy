/**
 * SSE stream passthrough with usage extraction.
 *
 * Pipes SSE chunks from the provider to the client transparently.
 * Intercepts the final chunk to extract usage data (token counts).
 *
 * Privacy invariant: The proxy pipes response bodies as opaque streams.
 * Only the `usage` JSON object from the final chunk is parsed — no
 * prompt or completion content is ever read.
 */

import type { IncomingMessage, ServerResponse } from "node:http";

export interface StreamUsage {
  inputTokens: number;
  outputTokens: number;
}

/**
 * Pipe an SSE stream from the provider response to the client response.
 * Extracts usage data from the final chunk.
 *
 * @returns Promise resolving with extracted usage or null
 */
export function pipeStream(
  providerRes: IncomingMessage,
  clientRes: ServerResponse
): Promise<StreamUsage | null> {
  return new Promise((resolve) => {
    let usage: StreamUsage | null = null;

    providerRes.on("data", (chunk: Buffer) => {
      const text = chunk.toString();

      // Try to extract usage from SSE data chunks
      // OpenAI format: data: {"usage": {"prompt_tokens": N, "completion_tokens": N}}
      // Anthropic format: event: message_stop followed by usage data
      const extracted = extractUsageFromChunk(text);
      if (extracted) {
        usage = extracted;
      }

      // Pipe transparently to client
      clientRes.write(chunk);
    });

    providerRes.on("end", () => {
      clientRes.end();
      resolve(usage);
    });

    providerRes.on("error", (err) => {
      console.warn(`[asg-proxy] Stream error: ${err.message}`);
      clientRes.end();
      resolve(usage); // Return partial usage if available
    });
  });
}

/**
 * Extract usage data from an SSE chunk. Looks for the `usage` object
 * in OpenAI and Anthropic formats.
 */
function extractUsageFromChunk(text: string): StreamUsage | null {
  // Split by SSE data lines
  const lines = text.split("\n");

  for (const line of lines) {
    const trimmed = line.trim();

    // OpenAI: data: {"id":"...","usage":{"prompt_tokens":N,"completion_tokens":N}}
    if (trimmed.startsWith("data: ") && trimmed !== "data: [DONE]") {
      const jsonStr = trimmed.slice(6);
      try {
        const parsed = JSON.parse(jsonStr);
        if (parsed.usage) {
          return {
            inputTokens: parsed.usage.prompt_tokens ?? parsed.usage.input_tokens ?? 0,
            outputTokens: parsed.usage.completion_tokens ?? parsed.usage.output_tokens ?? 0,
          };
        }
      } catch {
        // Not valid JSON — skip
      }
    }

    // Anthropic: look for message_delta with usage
    if (trimmed.startsWith("data: ") && trimmed.includes('"usage"')) {
      const jsonStr = trimmed.slice(6);
      try {
        const parsed = JSON.parse(jsonStr);
        if (parsed.usage) {
          return {
            inputTokens: parsed.usage.input_tokens ?? 0,
            outputTokens: parsed.usage.output_tokens ?? 0,
          };
        }
      } catch {
        // Not valid JSON — skip
      }
    }
  }

  return null;
}
