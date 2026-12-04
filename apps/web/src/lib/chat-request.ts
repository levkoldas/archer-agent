import { analysisReferenceSchema } from "@robinhood-agent/shared";
import type { UIMessage } from "ai";
import { z } from "zod";
import { databaseText } from "./input-text";

export const AUTHENTICATED_CHAT_REQUEST_MAX_BYTES = 64 * 1024;

/**
 * Model-facing serialization for large tool results. The AI SDK serializes
 * the full `execute` return verbatim into the model context on every step;
 * bounding large payloads (preview payloads, quote bundles, plan objects)
 * keeps token spend and per-step latency flat while preserving the essential
 * fields the model needs to narrate the result.
 */
export function boundedModelOutput(value: unknown): { type: "text"; value: string } {
  try {
    const serialized = JSON.stringify(value);
    if (!serialized) return { type: "text", value: "{}" };
    const totalBytes = Buffer.byteLength(serialized);
    const maxBytes = 4_000;
    if (totalBytes <= maxBytes) return { type: "text", value: serialized };
    const notice = `\n…[truncated: ${totalBytes} bytes total]`;
    const budget = maxBytes - Buffer.byteLength(notice);
    // Only encode the possible prefix. Walk back over UTF-8 continuation
    // bytes rather than returning a partial code point.
    const prefix = Buffer.from(serialized.slice(0, budget + 1));
    let end = budget;
    while (((prefix[end] ?? 0) & 0xc0) === 0x80) end--;
    return { type: "text", value: prefix.toString("utf8", 0, end) + notice };
  } catch {
    return { type: "text", value: "[result could not be serialized]" };
  }
}

const chatTextPartSchema = z.object({
  type: z.literal("text"),
  text: databaseText.min(1).max(16_000),
});

const chatUserMessageSchema = z.object({
  id: databaseText.min(1).max(200),
  role: z.literal("user"),
  parts: z.array(chatTextPartSchema).min(1).max(16),
});

export const chatRequestSchema = z.object({
  analysisReference: analysisReferenceSchema.optional(),
  id: z.guid(),
  message: chatUserMessageSchema,
  replaceFromMessageId: databaseText.min(1).max(200).optional(),
});

export const resumeChatRequestSchema = chatRequestSchema.extend({
  runId: z.uuid(),
  replaceFromMessageId: z.never().optional(),
});

export function chatUserMessage(value: z.infer<typeof chatUserMessageSchema>): UIMessage {
  return {
    id: value.id,
    role: "user",
    parts: value.parts,
  };
}
