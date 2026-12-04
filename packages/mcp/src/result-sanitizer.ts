import { createHash } from "node:crypto";
import { getEnv } from "@robinhood-agent/config";
import { McpError } from "./errors.js";
import { validateJsonSchemaInput } from "./json-schema.js";
import type { JsonSchema } from "./json-schema.js";

const SECRET_KEY =
  /^(?:authorization|proxy[-_]?authorization|cookie|set[-_]?cookie|password|passwd|secret|bearer[-_]?token|access[-_]?token|refresh[-_]?token|id[-_]?token|registration[-_]?access[-_]?token|client[-_]?secret|api[-_]?key|credential|credentials|headers?|private[-_]?key|seed(?:[-_]?phrase)?)$/i;
const COMPOUND_SECRET_KEY =
  /(?:^|_)(?:authorization|proxy_authorization|cookie|set_cookie|password|passwd|secret|bearer_token|access_token|refresh_token|id_token|registration_access_token|client_secret|api_key|credential|credentials|headers|private_key|seed|seed_phrase)(?:$|_)/;
const AMBIGUOUS_TOKEN_KEY = /^token$/i;
const CONTROL = /\p{Cc}/gu;
const ACTIVE_HTML_BLOCK =
  /<(?:script|style|iframe|object|embed|svg|math)\b[^>]*>[\s\S]*?<\/(?:script|style|iframe|object|embed|svg|math)\s*>/gi;
const HTML_TAG = /<[^>]{0,4096}>/g;

type SanitizationSummary = {
  removedFields: number;
  clippedStrings: number;
  omittedBinary: number;
  clippedCollections: number;
  strippedHtml: number;
  depthLimited: number;
  circularReferences: number;
  redactedStrings: number;
  preferredStructuredContent: boolean;
  outputSchemaValidated: boolean;
};

function safeStringify(value: unknown): string {
  const seen = new WeakSet<object>();
  return (
    JSON.stringify(value, (_key, child: unknown) => {
      if (typeof child === "bigint") return child.toString();
      if (child && typeof child === "object") {
        if (seen.has(child)) return "[circular]";
        seen.add(child);
      }
      return child;
    }) ?? "null"
  );
}

function preferredContent(value: unknown, summary: SanitizationSummary): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const record = value as Record<string, unknown>;
  if (record["structuredContent"] !== undefined) {
    summary.preferredStructuredContent = true;
    return record["structuredContent"];
  }
  if (!Array.isArray(record["content"])) return value;
  const blocks = record["content"].filter(
    (item): item is Record<string, unknown> => Boolean(item) && typeof item === "object" && !Array.isArray(item),
  );
  const json = blocks.find((block) => block["type"] === "json" && block["json"] !== undefined);
  if (json) {
    summary.omittedBinary += blocks.filter((block) => block !== json && block["type"] !== "text").length;
    return json["json"];
  }
  const texts = blocks
    .filter((block) => block["type"] === "text" && typeof block["text"] === "string")
    .map((block) => block["text"] as string);
  summary.omittedBinary += blocks.filter((block) => block["type"] !== "text").length;
  if (texts.length === 1) {
    try {
      return JSON.parse(texts[0] as string) as unknown;
    } catch {
      return texts[0];
    }
  }
  if (texts.length > 1) return texts.join("\n");
  if (blocks.length > 0) {
    return { notice: "Non-text external content was omitted by Archer." };
  }
  return value;
}

function clean(value: unknown, summary: SanitizationSummary, depth = 0, seen = new WeakSet<object>()): unknown {
  if (depth > 12) {
    summary.depthLimited += 1;
    return "[depth limit]";
  }
  if (typeof value === "string") {
    const withoutActiveHtml = value.replace(ACTIVE_HTML_BLOCK, "").replace(HTML_TAG, "");
    if (withoutActiveHtml !== value) summary.strippedHtml += 1;
    const normalized = withoutActiveHtml
      .replace(CONTROL, (character) =>
        character === "\t" || character === "\n" || character === "\r" ? character : "",
      )
      .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, () => {
        summary.redactedStrings += 1;
        return "Bearer [REDACTED]";
      })
      .replace(
        /\b(api[-_]?key|access[-_]?token|refresh[-_]?token|client[-_]?secret|password)\s*[:=]\s*[^\s,;&]+/gi,
        (_match, key: string) => {
          summary.redactedStrings += 1;
          return `${key}=[REDACTED]`;
        },
      )
      .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, () => {
        summary.redactedStrings += 1;
        return "[JWT REDACTED]";
      });
    if (normalized.length > 32_768) {
      summary.clippedStrings += 1;
      return `${normalized.slice(0, 32_768)}…`;
    }
    return normalized;
  }
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "number" && !Number.isFinite(value)) return String(value);
  if (!value || typeof value !== "object") return value;
  if (ArrayBuffer.isView(value)) {
    summary.omittedBinary += 1;
    return `[binary content omitted: ${value.byteLength} bytes]`;
  }
  if (value instanceof ArrayBuffer) {
    summary.omittedBinary += 1;
    return `[binary content omitted: ${value.byteLength} bytes]`;
  }
  if (seen.has(value)) {
    summary.circularReferences += 1;
    return "[circular]";
  }
  seen.add(value);
  if (Array.isArray(value)) {
    if (value.length > 1_000) summary.clippedCollections += 1;
    return value.slice(0, 1_000).map((item) => clean(item, summary, depth + 1, seen));
  }
  const result: Record<string, unknown> = {};
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length > 1_000) summary.clippedCollections += 1;
  for (const [key, child] of entries.slice(0, 1_000)) {
    if (shouldRemoveField(key, child)) {
      summary.removedFields += 1;
      continue;
    }
    result[key] = clean(child, summary, depth + 1, seen);
  }
  return result;
}

function byteLength(value: unknown): number {
  return Buffer.byteLength(safeStringify(value));
}

function shouldRemoveField(key: string, value: unknown): boolean {
  const normalized = key
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[^a-zA-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toLowerCase();
  if (SECRET_KEY.test(key) || COMPOUND_SECRET_KEY.test(normalized)) return true;
  // `token` is common market-data vocabulary. Preserve token objects, symbols,
  // and addresses, but remove a credential-looking opaque token string.
  return (
    AMBIGUOUS_TOKEN_KEY.test(key) &&
    typeof value === "string" &&
    (value.length >= 48 || /^Bearer\s+/i.test(value) || /^eyJ[A-Za-z0-9_-]+\./.test(value))
  );
}

function truncateForModel(value: unknown, maximumBytes: number): unknown {
  const source = safeStringify(value);
  const makeCandidate = (length: number) => ({
    content: source.slice(0, length),
    notice: "Result truncated by Archer.",
  });
  let lower = 0;
  let upper = source.length;
  let best: unknown = null;
  while (lower <= upper) {
    const middle = Math.floor((lower + upper) / 2);
    const candidate = makeCandidate(middle);
    if (byteLength(candidate) <= maximumBytes) {
      best = candidate;
      lower = middle + 1;
    } else {
      upper = middle - 1;
    }
  }
  return best;
}

export type SanitizedMcpResult = {
  data: unknown;
  rawBytes: number;
  sanitizedBytes: number;
  hash: string;
  truncated: boolean;
  summary: SanitizationSummary;
};

export function sanitizeMcpResult(value: unknown, outputSchema?: JsonSchema): SanitizedMcpResult {
  const env = getEnv();
  const raw = safeStringify(value);
  const rawBytes = Buffer.byteLength(raw);
  if (rawBytes > env.MCP_RAW_RESPONSE_MAX_BYTES) throw new McpError("mcp_response_too_large", { status: 502 });
  const summary: SanitizationSummary = {
    removedFields: 0,
    clippedStrings: 0,
    omittedBinary: 0,
    clippedCollections: 0,
    strippedHtml: 0,
    depthLimited: 0,
    circularReferences: 0,
    redactedStrings: 0,
    preferredStructuredContent: false,
    outputSchemaValidated: false,
  };
  const selected = preferredContent(value, summary);
  if (outputSchema !== undefined) {
    const validation = validateJsonSchemaInput(outputSchema, selected, env.MCP_RAW_RESPONSE_MAX_BYTES);
    if (!validation.success) {
      throw new McpError("mcp_tool_schema_invalid", { status: 502, cause: validation.error });
    }
    summary.outputSchemaValidated = true;
  }
  let data = clean(selected, summary);
  let sanitizedBytes = byteLength(data);
  const modelDataLimit = Math.max(256, env.MCP_SANITIZED_RESPONSE_MAX_BYTES - 128);
  let truncated =
    summary.clippedStrings > 0 ||
    summary.clippedCollections > 0 ||
    summary.omittedBinary > 0 ||
    summary.depthLimited > 0 ||
    summary.circularReferences > 0;
  if (sanitizedBytes > modelDataLimit) {
    data = truncateForModel(data, modelDataLimit);
    sanitizedBytes = byteLength(data);
    truncated = true;
  }
  return {
    data,
    rawBytes,
    sanitizedBytes,
    hash: createHash("sha256").update(safeStringify(data)).digest("hex"),
    truncated,
    summary,
  };
}
