import { resultContainsProposalReference } from "@robinhood-agent/agent";
import { isStaticToolUIPart, type UIMessage } from "ai";

const POPUP_TEST_PATTERN =
  /\b(?:test|verify)\b[^.?!]{0,60}\b(?:metamask|wallet)(?: connection)?\b|\b(?:test|open|trigger|show)\b[^.?!]{0,50}\b(?:metamask|wallet)\b[^.?!]{0,30}\b(?:popup|prompt|window)\b|\b(?:metamask|wallet)\b[^.?!]{0,50}\b(?:popup|prompt|window)\b/i;
const NEGATION_PATTERN = /\b(?:don't|do not|stop|cancel|never mind|nevermind|not yet|wait)\b/i;
const CONFIRMATION_PATTERN =
  /\b(?:yes|ok(?:ay)?|go ahead|do it|proceed|continue|request anyway|create it|prepare it|make it|send it|send (?:me )?the request)\b/i;
const APPROVAL_REQUEST_PATTERN = /\b(?:send|create|prepare|make)\b[^.?!]{0,50}\b(?:approval|review) request\b/i;
const ACTION_VERB_PATTERN = /\b(?:create|prepare|propose|execute|submit|send|transfer|swap|bridge|approve|deploy)\b/i;
const CHAIN_OBJECT_PATTERN =
  /\b(?:onchain|chain action|wallet action|transaction|self[- ]transfer|native transfer|swap|bridge|token approval|allowance|contract call|deployment|eth|wei)\b/i;
const TRANSFER_VERB_PATTERN = /\b(?:send|transfer|create|prepare|propose)\b/i;
const NATIVE_AMOUNT_PATTERN = /\b(?:\d+(?:\.\d+)?\s*(?:eth|wei)|zero(?:-value| eth)?)\b/i;
const USER_RECIPIENT_PATTERN = /\b(?:0x[0-9a-f]{40}|myself|my (?:(?:own|linked) )?wallet|self)\b/i;
const EDUCATIONAL_PATTERN = /^(?:how|why|what|where|when)\b|\b(?:explain|show me how|tell me about)\b/i;

function messageText(message: UIMessage | undefined): string {
  if (!message) return "";
  return message.parts
    .filter((part): part is Extract<UIMessage["parts"][number], { type: "text" }> => part.type === "text")
    .map((part) => part.text)
    .join("\n")
    .trim();
}

function messageContainsPreparedProposal(message: UIMessage | undefined): boolean {
  return message?.role === "assistant" && message.parts.some((part) =>
    isStaticToolUIPart(part) && part.state === "output-available" && part.preliminary !== true &&
    resultContainsProposalReference(part.output, part.type.slice("tool-".length)),
  );
}

/**
 * Conservative request classification for step control. A proposal tool is
 * forced on the first step only when the immediately preceding assistant turn
 * contains a durable proposal reference and the user confirms it. Fresh direct
 * transfers and other concrete executions are allowed to build their immutable
 * proposal first, then proposal forcing applies on the following step.
 */
export function chainProposalRequirements(messages: readonly UIMessage[]) {
  let latestUserIndex = -1;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.role === "user") {
      latestUserIndex = index;
      break;
    }
  }
  if (latestUserIndex < 0) {
    return { forceFirstStep: false, forceAfterQuote: false };
  }

  const latestUserText = messageText(messages[latestUserIndex]);
  if (!latestUserText || POPUP_TEST_PATTERN.test(latestUserText) || NEGATION_PATTERN.test(latestUserText)) {
    return { forceFirstStep: false, forceAfterQuote: false };
  }

  const previousAssistant = messages[latestUserIndex - 1];
  const confirmedSelectedAction =
    CONFIRMATION_PATTERN.test(latestUserText) && messageContainsPreparedProposal(previousAssistant);
  const concreteDirectTransfer =
    TRANSFER_VERB_PATTERN.test(latestUserText) &&
    NATIVE_AMOUNT_PATTERN.test(latestUserText) &&
    USER_RECIPIENT_PATTERN.test(latestUserText);
  const concreteTokenApproval =
    /\b(?:approve|allowance)\b/i.test(latestUserText) &&
    (latestUserText.match(/0x[0-9a-f]{40}/gi)?.length ?? 0) >= 2 &&
    /\b(?:approve\s+\d+|amount\s*(?:of|:|=)?\s*\d+|\d+\s*(?:tokens?|units?))\b/i.test(latestUserText);
  const explicitChainExecution =
    !EDUCATIONAL_PATTERN.test(latestUserText) &&
    ACTION_VERB_PATTERN.test(latestUserText) &&
    CHAIN_OBJECT_PATTERN.test(latestUserText);

  return {
    // Only force proposeChainAction when a durable proposalId already exists in
    // the preceding assistant turn. A fresh direct transfer must first call
    // transferNative/transferErc20 to create that immutable proposal snapshot.
    forceFirstStep: confirmedSelectedAction,
    forceAfterQuote:
      confirmedSelectedAction ||
      concreteDirectTransfer ||
      concreteTokenApproval ||
      explicitChainExecution ||
      APPROVAL_REQUEST_PATTERN.test(latestUserText),
  };
}
