import { createHash } from "node:crypto";
import pino, { type Bindings, type Logger } from "pino";
import { getEnv } from "@robinhood-agent/config";

/** Redaction paths per §19.1. */
const redactionPaths = [
  "req.headers.authorization",
  "req.headers.cookie",
  "req.headers.set-cookie",
  "headers.authorization",
  "headers.cookie",
  "headers.set-cookie",
  "headers",
  "authorization",
  "cookie",
  "set-cookie",
  "password",
  "token",
  "access_token",
  "accessToken",
  "refresh_token",
  "refreshToken",
  "apiKey",
  "api_key",
  "apiKeyEnv",
  "secret",
  "account_number",
  "accountNumber",
  "tokenEnvelope",
  "authEnvelope",
  "encryptedAuthEnvelope",
  "encryptedCredentialEnvelope",
  "encryptedTokenEnvelope",
  "tokenKid",
  "*.password",
  "*.token",
  "*.accessToken",
  "*.refreshToken",
  "*.secret",
  "*.backupCodes",
  "*.codeVerifier",
  "*.account_number",
  "*.authorization",
  "*.cookie",
  "*.set-cookie",
  "*.apiKey",
  "*.api_key",
  "*.clientSecret",
  "*.client_secret",
  "*.headers",
  "*.authEnvelope",
  "*.encryptedAuthEnvelope",
  "*.encryptedCredentialEnvelope",
  "*.encryptedTokenEnvelope",
];

const SENSITIVE_KEY_NAMES = new Set([
  "authorization",
  "proxy_authorization",
  "cookie",
  "set_cookie",
  "password",
  "passwd",
  "secret",
  "token",
  "bearer_token",
  "access_token",
  "refresh_token",
  "id_token",
  "registration_access_token",
  "api_key",
  "code_verifier",
  "client_secret",
  "credential",
  "credentials",
  "auth_envelope",
  "encrypted_auth_envelope",
  "encrypted_credential_envelope",
  "encrypted_token_envelope",
  "headers",
  "account_number",
  "private_key",
  "seed",
  "seed_phrase",
  "signature",
]);
const MAX_LOG_DEPTH = 8;

// Single pre-test that decides whether a string needs the full (expensive)
// 5-regex redaction pipeline. The vast majority of log strings are clean
// diagnostics; testing one combined regex and returning the bounded string
// unchanged avoids ~5 regex passes (including a URL parse + sha256 per URL)
// on every log line.
const SENSITIVE_TEXT_RE =
  /\bBearer\s+|Basic\s+|eyJ[A-Za-z0-9_-]{20,}|(?:api[-_]?key|x-api-key|x-dune-api-key|access[-_]?token|refresh[-_]?token|registration[-_]?access[-_]?token|client[-_]?secret|password|authorization|cookie|set-cookie)\s*[:=]|https?:\/\//i;

function isSensitiveKey(key: string): boolean {
  // Fast path: keys without uppercase or separators cannot normalize to a
  // sensitive name, so skip the normalization replaces entirely.
  const lower = key.toLowerCase();
  if (/^[a-z0-9]+$/.test(lower)) {
    return (
      SENSITIVE_KEY_NAMES.has(lower) ||
      lower.endsWith("_access_token") ||
      lower.endsWith("_refresh_token") ||
      lower.endsWith("_api_key") ||
      lower.endsWith("_client_secret") ||
      lower.endsWith("_password") ||
      lower.endsWith("_credentials") ||
      lower.endsWith("_headers")
    );
  }
  const normalized = lower
    .replace(/([a-z0-9])([a-z0-9]*[A-Z])/g, "$1_$2")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return (
    SENSITIVE_KEY_NAMES.has(normalized) ||
    normalized.endsWith("_access_token") ||
    normalized.endsWith("_refresh_token") ||
    normalized.endsWith("_api_key") ||
    normalized.endsWith("_client_secret") ||
    normalized.endsWith("_password") ||
    normalized.endsWith("_credentials") ||
    normalized.endsWith("_headers")
  );
}

/** Recursively remove secret-bearing fields before Pino sees an object. This
 * complements path redaction for arbitrarily nested MCP/HTTP error objects. */
function redactSensitiveValues(value: unknown, depth = 0): unknown {
  if (depth >= MAX_LOG_DEPTH) return "[TRUNCATED]";
  if (typeof value === "string") return safeDiagnosticText(value, 8_000) ?? value;
  if (Array.isArray(value)) return value.slice(0, 100).map((item) => redactSensitiveValues(item, depth + 1));
  if (!value || typeof value !== "object") return value;
  if (value instanceof Error) return serializeError(value);
  const output: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    output[key] = isSensitiveKey(key) ? "[REDACTED]" : redactSensitiveValues(child, depth + 1);
  }
  return output;
}

/** Safe endpoint identity for logs/metrics: never emit query strings or a raw
 * third-party URL. */
function describeEndpoint(endpoint: string): { origin: string; pathHash: string } {
  const parsed = new URL(endpoint);
  return {
    origin: parsed.origin,
    pathHash: createHash("sha256").update(parsed.pathname).digest("hex").slice(0, 20),
  };
}

/** Identity hash for operational logs: raw ids are never logged (§19.1). */
export function hashIdentity(identity: string): string {
  const salt = process.env["LOG_IDENTITY_SALT"] ?? "robinhood-agent-dev-salt";
  return createHash("sha256").update(`${salt}:${identity}`).digest("hex").slice(0, 20);
}

let rootLogger: Logger | undefined;

const MAX_ERROR_MESSAGE_LENGTH = 2_000;
const MAX_ERROR_STACK_LENGTH = 8_000;

function boundedString(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== "string") return undefined;
  return value.length <= maxLength ? value : `${value.slice(0, maxLength)}…`;
}

function safeDiagnosticText(value: unknown, maxLength: number): string | undefined {
  const bounded = boundedString(value, maxLength);
  if (!bounded) return undefined;
  // Fast path: most diagnostics contain no credential-like or URL text. One
  // combined regex pre-test skips the full pipeline (5 regex passes, including
  // a URL parse + sha256 per URL) for clean strings.
  if (!SENSITIVE_TEXT_RE.test(bounded)) return bounded;
  return bounded
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [REDACTED]")
    .replace(/\bBasic\s+[A-Za-z0-9+/=]+/gi, "Basic [REDACTED]")
    .replace(
      /\b(api[-_]?key|x-api-key|x-dune-api-key|access[-_]?token|refresh[-_]?token|registration[-_]?access[-_]?token|client[-_]?secret|password|authorization|cookie|set-cookie)\s*[:=]\s*[^\s,;&]+/gi,
      "$1=[REDACTED]",
    )
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, "[JWT REDACTED]")
    .replace(/https?:\/\/[^\s)\]}>'"]+/gi, (candidate) => {
      try {
        const endpoint = describeEndpoint(candidate);
        return `[endpoint origin=${endpoint.origin} pathHash=${endpoint.pathHash}]`;
      } catch {
        return "[endpoint redacted]";
      }
    });
}

/**
 * AI/provider errors can carry the full request body, prompts, tool schemas and
 * response payload as enumerable properties. Pino's default error serializer
 * preserves those properties, turning one upstream failure into a multi-MB
 * journal record and retaining the same object graph during serialization.
 * Keep only bounded diagnostic fields; request/response bodies never belong in
 * operational logs.
 */
function serializeError(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object") {
    return { type: typeof value, message: boundedString(String(value), MAX_ERROR_MESSAGE_LENGTH) };
  }
  const error = value as Record<string, unknown>;
  const type = boundedString(error["name"], 200) ?? value.constructor?.name ?? "Error";
  const message = safeDiagnosticText(error["message"], MAX_ERROR_MESSAGE_LENGTH) ?? "Unknown error";
  const stack = safeDiagnosticText(error["stack"], MAX_ERROR_STACK_LENGTH);
  const code = typeof error["code"] === "string" || typeof error["code"] === "number" ? error["code"] : undefined;
  const status =
    typeof error["statusCode"] === "number"
      ? error["statusCode"]
      : typeof error["status"] === "number"
        ? error["status"]
        : undefined;
  const aggregate = Array.isArray(error["errors"])
    ? error["errors"].slice(0, 3).map((item) => {
        if (!item || typeof item !== "object") return safeDiagnosticText(String(item), 500) ?? "Unknown error";
        const record = item as Record<string, unknown>;
        return safeDiagnosticText(record["message"], 500) ?? safeDiagnosticText(String(item), 500) ?? "Unknown error";
      })
    : undefined;

  return {
    type,
    message,
    ...(stack ? { stack } : {}),
    ...(code !== undefined ? { code } : {}),
    ...(status !== undefined ? { status } : {}),
    ...(aggregate ? { aggregateErrors: aggregate } : {}),
  };
}

function getRootLogger(): Logger {
  if (rootLogger) return rootLogger;
  const env = getEnv();
  rootLogger = pino({
    level: env.LOG_LEVEL,
    base: { service: "robinhood-agent", releaseId: env.RELEASE_ID },
    redact: { paths: redactionPaths, censor: "[REDACTED]" },
    serializers: { err: serializeError },
    hooks: {
      logMethod(args, method) {
        // Cheap pre-scan: only run the recursive redaction walker when at
        // least one argument is an object/array or a string containing
        // credential-like markers. Clean scalar-only calls (the common case)
        // skip the walk entirely.
        let needsRedaction = false;
        for (const arg of args) {
          if (arg === null) continue;
          const type = typeof arg;
          if (type === "object") {
            needsRedaction = true;
            break;
          }
          if (typeof arg === "string" && SENSITIVE_TEXT_RE.test(arg)) {
            needsRedaction = true;
            break;
          }
        }
        method.apply(this, needsRedaction ? (args.map((arg) => redactSensitiveValues(arg)) as Parameters<typeof method>) : args);
      },
    },
    timestamp: pino.stdTimeFunctions.isoTime,
  });
  return rootLogger;
}

export function createLogger(bindings: Bindings = {}): Logger {
  return getRootLogger().child(redactSensitiveValues(bindings) as Bindings);
}

export type { Logger };
