import { createHash } from "node:crypto";
import type { Message, Part} from "@a2a-js/sdk";
import { Role } from "@a2a-js/sdk";
import { A2A_LIMITS } from "@robinhood-agent/config";
import { A2aError } from "./errors.js";
import { A2A_PROHIBITED_DATA, type A2aDataScope } from "./constants.js";

/**
 * Data-release construction (§15.7, §28): a `DataReleaseBuilder` accepts a
 * reviewed policy and known typed inputs and produces a canonical outbound A2A
 * message plus a nonsecret release manifest/hash. The model never decides what
 * hidden context is attached.
 */

type DataReleasePolicy = {
  allowedScopes: readonly A2aDataScope[];
  connectionId: string;
  skillId: string;
  cardRevision: number;
};

export type DataReleaseManifest = {
  categories: A2aDataScope[];
  itemCounts: Record<string, number>;
  bytes: number;
  sourceTimestamps: string[];
  redactions: string[];
  hash: string;
};

const CONTROL = /\p{Cc}/gu;

/** Normalize inbound A2A parts into the internal content model (§28.1).
 *  Initial release accepts only text and JSON data parts. */
export function normalizeInboundParts(parts: Part[]): unknown[] {
  if (parts.length > A2A_LIMITS.maxParts) throw new A2aError("a2a_malformed_request");
  const normalized: unknown[] = [];
  let totalBytes = 0;
  for (const part of parts) {
    const content = part.content;
    if (!content) throw new A2aError("a2a_malformed_request");
    if (content.$case === "text") {
      const text = content.value.replace(CONTROL, " ").trim();
      if (Buffer.byteLength(text) > A2A_LIMITS.maxPartBytes) throw new A2aError("a2a_malformed_request");
      totalBytes += Buffer.byteLength(text);
      normalized.push({ kind: "text", text, mediaType: "text/plain" });
    } else if (content.$case === "data") {
      const serialized = JSON.stringify(content.value);
      if (!serialized || Buffer.byteLength(serialized) > A2A_LIMITS.maxPartBytes) {
        throw new A2aError("a2a_malformed_request");
      }
      totalBytes += Buffer.byteLength(serialized);
      normalized.push({ kind: "data", value: content.value as unknown, mediaType: "application/json" });
    } else {
      throw new A2aError("a2a_content_type_not_supported", { status: 415 });
    }
    if (totalBytes > A2A_LIMITS.maxMessageBytes) throw new A2aError("a2a_malformed_request");
  }
  return normalized;
}

/** Build the canonical outbound A2A message from reviewed context. */
export function buildOutboundMessage(input: {
  messageId: string;
  contextId: string;
  taskId?: string;
  instruction: string;
  contextScopes: readonly A2aDataScope[];
  policy: DataReleasePolicy;
}): { message: Message; manifest: DataReleaseManifest } {
  if (!input.policy.allowedScopes.includes("user_instruction") ||
      !input.contextScopes.includes("user_instruction") ||
      input.contextScopes.some((scope) => scope !== "user_instruction")) {
    throw new A2aError("a2a_data_scope_denied", { status: 403 });
  }
  const instruction = input.instruction.replace(CONTROL, " ").slice(0, A2A_LIMITS.instructionChars);
  const parts: Part[] = [
    {
      content: { $case: "text", value: instruction },
      metadata: {},
      filename: "",
      mediaType: "text/plain",
    },
  ];
  const bytes = Buffer.byteLength(instruction);
  if (bytes > A2A_LIMITS.maxMessageBytes) throw new A2aError("a2a_malformed_request");
  const message: Message = {
    messageId: input.messageId,
    contextId: input.contextId,
    taskId: input.taskId ?? "",
    role: Role.ROLE_USER,
    parts,
    metadata: { "archer.dataRelease": { connectionId: input.policy.connectionId, skillId: input.policy.skillId } },
    extensions: [],
    referenceTaskIds: [],
  };
  const itemCounts = { user_instruction: 1 };
  const manifest: DataReleaseManifest = {
    categories: ["user_instruction"],
    itemCounts,
    bytes,
    sourceTimestamps: [new Date().toISOString()],
    redactions: [...A2A_PROHIBITED_DATA],
    hash: createHash("sha256").update(JSON.stringify(message)).digest("hex"),
  };
  return { message, manifest };
}
