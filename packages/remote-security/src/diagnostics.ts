import { httpStatusFromError } from "./remote-errors.js";

/** Safe redacted remote diagnostic. Never includes tokens, cookies, envelope
 *  plaintext, or full upstream bodies. */
export type RedactedRemoteDiagnostic = {
  code: string;
  category: "configuration" | "authentication" | "transport" | "protocol" | "policy" | "upstream";
  operation: string;
  correlationId: string;
  retryable: boolean;
  retryAfterSeconds?: number;
  upstreamStatus?: number;
  occurredAt: string;
  safeDetail: string;
};

/** Convert any thrown value into a bounded redacted diagnostic. */
export function redactedRemoteDiagnostic(
  error: unknown,
  input: {
    operation: string;
    correlationId: string;
    fallbackCode?: string;
    category?: RedactedRemoteDiagnostic["category"];
    occurredAt?: Date;
  },
): RedactedRemoteDiagnostic {
  const occurredAt = input.occurredAt ?? new Date();
  const status = httpStatusFromError(error);
  const code =
    error && typeof error === "object" && typeof (error as { code?: unknown })["code"] === "string"
      ? ((error as { code: string })["code"].slice(0, 120) || (input.fallbackCode ?? "remote_error"))
      : (input.fallbackCode ?? "remote_error");
  const retryable = status === null || status === 408 || status === 425 || status === 429 || status >= 500;
  const message =
    error instanceof Error ? error.message.replace(/\s+/g, " ").slice(0, 1024) : "Remote operation failed";
  return {
    code,
    category: input.category ?? (status === 401 || status === 403 ? "authentication" : status !== null ? "upstream" : "transport"),
    operation: input.operation,
    correlationId: input.correlationId,
    retryable,
    ...(status === 429 ? { retryAfterSeconds: 1 } : {}),
    ...(status !== null ? { upstreamStatus: status } : {}),
    occurredAt: occurredAt.toISOString(),
    safeDetail: message,
  };
}
