import { z } from "zod";

/**
 * A2A domain error codes (§8.5). Mapped to the official SDK error classes at
 * the gateway boundary; JSON-RPC numeric codes come from the SDK, never
 * hardcoded here.
 */
export const a2aErrorCodeSchema = z.enum([
  "a2a_malformed_request",
  "a2a_version_not_supported",
  "a2a_unsupported_operation",
  "a2a_content_type_not_supported",
  "a2a_task_not_found",
  "a2a_task_not_cancelable",
  "a2a_push_not_supported",
  "a2a_push_config_conflict",
  "a2a_extended_card_not_configured",
  "a2a_extension_support_required",
  "a2a_unauthorized",
  "a2a_insufficient_scope",
  "a2a_quota_exhausted",
  "a2a_rate_limited",
  "a2a_internal_error",
  "a2a_task_state_conflict",
  "a2a_idempotency_conflict",
  "a2a_message_replay_conflict",
  "a2a_connection_already_exists",
  "a2a_connection_not_found",
  "a2a_connection_unauthorized",
  "a2a_card_discovery_failed",
  "a2a_card_signature_failed",
  "a2a_card_unsigned",
  "a2a_skill_not_approved",
  "a2a_skill_policy_denied",
  "a2a_interface_unsupported",
  "a2a_data_scope_denied",
  "a2a_delegation_depth_exceeded",
  "a2a_remote_unavailable",
  "a2a_remote_timeout",
  "a2a_remote_result_unsafe",
]);

type A2aErrorCode = z.infer<typeof a2aErrorCodeSchema>;

const publicMessages: Record<A2aErrorCode, string> = {
  a2a_malformed_request: "The A2A request is malformed.",
  a2a_version_not_supported: "The requested A2A protocol version is not supported.",
  a2a_unsupported_operation: "The requested A2A operation is not supported.",
  a2a_content_type_not_supported: "The requested content type is not supported.",
  a2a_task_not_found: "The task was not found.",
  a2a_task_not_cancelable: "The task cannot be canceled in its current state.",
  a2a_push_not_supported: "Push notifications are not supported.",
  a2a_push_config_conflict: "A push callback is already registered for this task.",
  a2a_extended_card_not_configured: "The extended agent card is not configured for this caller.",
  a2a_extension_support_required: "A required protocol extension is missing.",
  a2a_unauthorized: "Authentication is required.",
  a2a_insufficient_scope: "The caller lacks the required scope.",
  a2a_quota_exhausted: "The quota for this operation is exhausted.",
  a2a_rate_limited: "The request was rate limited. Try again shortly.",
  a2a_internal_error: "An internal error occurred.",
  a2a_task_state_conflict: "The task state does not allow this transition.",
  a2a_idempotency_conflict: "A conflicting idempotency key was supplied.",
  a2a_message_replay_conflict: "A repeated message ID has different content.",
  a2a_connection_already_exists: "An agent connection already uses this Agent Card URL.",
  a2a_connection_not_found: "The agent connection was not found.",
  a2a_connection_unauthorized: "This connection is not authorized for the caller.",
  a2a_card_discovery_failed: "The agent card could not be discovered.",
  a2a_card_signature_failed: "The agent card signature could not be verified.",
  a2a_card_unsigned: "The agent card is unsigned and requires review.",
  a2a_skill_not_approved: "The remote skill has not been approved.",
  a2a_skill_policy_denied: "The remote skill is blocked by policy.",
  a2a_interface_unsupported: "No supported interface is available for this connection.",
  a2a_data_scope_denied: "The requested data scope is not allowed for this skill.",
  a2a_delegation_depth_exceeded: "Delegation depth exceeds the allowed maximum.",
  a2a_remote_unavailable: "The remote agent is unavailable.",
  a2a_remote_timeout: "The remote agent took too long to respond.",
  a2a_remote_result_unsafe: "The remote agent returned an unsafe result.",
};

export class A2aError extends Error {
  readonly code: A2aErrorCode;
  readonly status: number;
  readonly causeSummary: string | undefined;
  readonly retryable: boolean;

  constructor(
    code: A2aErrorCode,
    options: { status?: number; cause?: unknown; detail?: string; retryable?: boolean } = {},
  ) {
    super(publicMessages[code], { cause: options.cause });
    this.name = "A2aError";
    this.code = code;
    this.status = options.status ?? 400;
    this.causeSummary = options.detail?.slice(0, 500);
    this.retryable = options.retryable ?? false;
  }
}
