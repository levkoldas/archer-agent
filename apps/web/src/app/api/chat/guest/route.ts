import { createAgentUIStreamResponse } from "ai";
import { createRobinhoodAgent, languageModelForConfigured } from "@robinhood-agent/agent";
import { ROBINHOOD_GUEST_INSTRUCTIONS } from "@robinhood-agent/agent";
import { loadProviderFile } from "@robinhood-agent/config";
import { createLogger } from "@robinhood-agent/logging";
import { apiError, parseJsonRequest } from "@/lib/api-errors";
import { GUEST_CHAT_REQUEST_MAX_BYTES, guestChatRequestSchema } from "@/lib/guest-chat-request";
import { guestAgentRequestLimiter, consumeOrThrow } from "@/lib/rate-limit";
import { ipHash } from "@/lib/session";

const log = createLogger({ component: "guest-chat" });
export const runtime = "nodejs";
export const maxDuration = 60;

export async function POST(request: Request) {
  try {
    await consumeOrThrow(guestAgentRequestLimiter, `guest:${ipHash(request)}`);

    const { messages } = await parseJsonRequest(request, guestChatRequestSchema, { maxBytes: GUEST_CHAT_REQUEST_MAX_BYTES });

    const { model } = languageModelForConfigured(loadProviderFile());
    const agent = createRobinhoodAgent({
      model,
      tools: {},
      instructions: ROBINHOOD_GUEST_INSTRUCTIONS,
    });

    return await createAgentUIStreamResponse({
      agent,
      uiMessages: messages,
      abortSignal: request.signal,
      onError: (error) => {
        log.error({ err: error }, "guest agent response stream failed");
        return "The model provider could not process this request.";
      },
    });
  } catch (error) {
    return apiError(error, { route: "/api/chat/guest" });
  }
}
