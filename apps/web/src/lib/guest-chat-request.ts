import type { UIMessage } from "ai";
import { z } from "zod";

export const GUEST_CHAT_REQUEST_MAX_BYTES = 64 * 1024;
const MAX_MESSAGES = 24;
const MAX_PARTS = 64;
const MAX_PART_LENGTH = 8_000;
const MAX_CONTEXT_LENGTH = 36_000;

const textPart = z.object({
  type: z.literal("text"),
  text: z.string().min(1).max(MAX_PART_LENGTH),
});
const message = z.object({
  id: z.string().min(1).max(200),
  role: z.enum(["user", "assistant"]),
  parts: z.array(textPart).min(1).max(MAX_PARTS),
});

type GuestMessage = z.infer<typeof message>;

export const guestChatRequestSchema = z.object({
  messages: z.array(message).min(1).max(MAX_MESSAGES),
}).superRefine(({ messages }, ctx) => {
  if (messages[0]?.role !== "user" || messages.at(-1)?.role !== "user") {
    ctx.addIssue({ code: "custom", path: ["messages"], message: "Guest history must start and end with a user message" });
  }
  if (messages.reduce((sum, item) => sum + textLength(item), 0) > MAX_CONTEXT_LENGTH) {
    ctx.addIssue({ code: "custom", path: ["messages"], message: "Guest history is too long" });
  }
});

function textLength(item: GuestMessage): number {
  return item.parts.reduce((sum, part) => sum + part.text.length, 0);
}

/** Keep a recent text-only window without shortening the new user message. */
export function guestChatRequest(history: readonly UIMessage[]): { messages: GuestMessage[] } {
  const messages: GuestMessage[] = [];
  const encoder = new TextEncoder();
  let bytes = '{"messages":[]}'.length;
  let characters = 0;
  for (let i = history.length - 1; i >= 0 && messages.length < MAX_MESSAGES; i--) {
    const item = history[i]!;
    if (item.role === "system") continue;
    const parts = item.parts.flatMap((part) => part.type === "text" && part.text.length > 0
      ? [{ type: part.type, text: part.text }]
      : []);
    if (parts.length === 0 && i !== history.length - 1) continue;
    const current = { role: item.role, id: item.id, parts };
    const length = textLength(current);
    if (parts.length > MAX_PARTS || parts.some((part) => part.text.length > MAX_PART_LENGTH)
      || characters + length > MAX_CONTEXT_LENGTH) {
      // Let the route report a bad new turn; never fall back to an older one.
      if (messages.length === 0) messages.push(current);
      break;
    }
    const size = encoder.encode(JSON.stringify(current)).byteLength + Number(messages.length > 0);
    if (messages.length > 0 && bytes + size > GUEST_CHAT_REQUEST_MAX_BYTES) break;
    messages.push(current);
    bytes += size;
    characters += length;
  }
  // Start with a user turn even when the byte/turn limit lands between a question and its answer.
  while (messages.at(-1)?.role === "assistant") messages.pop();
  return { messages: messages.reverse() };
}
