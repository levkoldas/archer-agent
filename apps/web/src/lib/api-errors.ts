import { ZodError } from "zod";
import type { z } from "zod";
import { isDomainError, RateLimited } from "@robinhood-agent/shared";
import { ChainError, ChainSubmissionError } from "@robinhood-agent/chain";
import { ConversationError, GenerationLeaseError } from "@robinhood-agent/conversations";
import { TradePolicyError } from "@robinhood-agent/trade-service";
import { createLogger } from "@robinhood-agent/logging";
import { McpError } from "@robinhood-agent/mcp";
import { A2aError } from "@robinhood-agent/a2a";
import { TerminalTradeError, TokenLaunchError } from "@robinhood-agent/chain-service";
import { HttpAuthError } from "./session";
import { WalletSecurityError } from "./wallet-security";

const log = createLogger({ component: "web-api-errors" });

type ValidationCode = "invalid_conversation_id" | "invalid_pagination" | "validation_failed";

type ApiErrorContext = {
  /** Static route template only; never include customer-controlled path values. */
  route?: string;
};

/**
 * Marks validation performed at an API boundary so callers receive a useful,
 * stable error code instead of conflating route, query and domain parsing.
 */
class ApiValidationError extends Error {
  constructor(
    readonly code: ValidationCode,
    readonly source: string,
    readonly validationError: ZodError,
  ) {
    super(code, { cause: validationError });
    this.name = "ApiValidationError";
  }
}

export class ApiConflictError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "ApiConflictError";
  }
}

class ApiRequestBodyError extends Error {
  constructor(
    readonly code: "malformed_json" | "request_too_large",
    readonly status: 400 | 413,
  ) {
    super(code);
    this.name = "ApiRequestBodyError";
  }
}

export function parseApiInput<TSchema extends z.ZodType>(
  schema: TSchema,
  value: unknown,
  options: { code: ValidationCode; source: string },
): z.output<TSchema> {
  const result = schema.safeParse(value);
  if (!result.success) throw new ApiValidationError(options.code, options.source, result.error);
  return result.data;
}

/**
 * Read and validate a JSON request without allowing an unbounded body to be
 * buffered in memory first. This is especially important for chat endpoints,
 * where the model request is expensive even after authentication succeeds.
 */
export async function parseJsonRequest<TSchema extends z.ZodType>(
  request: Request,
  schema: TSchema,
  options: { maxBytes: number; code?: ValidationCode; source?: string },
): Promise<z.output<TSchema>> {
  const declaredLength = request.headers.get("content-length");
  if (declaredLength) {
    const parsedLength = Number(declaredLength);
    if (Number.isFinite(parsedLength) && parsedLength > options.maxBytes) {
      throw new ApiRequestBodyError("request_too_large", 413);
    }
  }

  const reader = request.body?.getReader();
  if (!reader) throw new ApiRequestBodyError("malformed_json", 400);

  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value) continue;
      totalBytes += value.byteLength;
      if (totalBytes > options.maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new ApiRequestBodyError("request_too_large", 413);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const bodyBytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bodyBytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bodyBytes));
  } catch {
    throw new ApiRequestBodyError("malformed_json", 400);
  }
  return parseApiInput(schema, value, {
    code: options.code ?? "validation_failed",
    source: options.source ?? "request_body",
  });
}

/**
 * TradePolicyError codes whose natural status differs from the generic 409
 * conflict mapping (§22). Everything else stays a state conflict.
 */
const TRADE_POLICY_ERROR_STATUS: Readonly<Record<string, number>> = {
  order_not_found: 404,
  order_symbol_required: 400,
  robinhood_not_connected: 409,
  robinhood_connection_inactive: 409,
};

/**
 * Chain lifecycle error normalization (§25). Expected lifecycle conditions
 * must never collapse into generic 500s; ambiguous submissions are mapped to
 * a conservative state-conflict so the UI never encourages a blind retry.
 */
const CHAIN_ERROR_STATUS: Readonly<Record<string, number>> = {
  chain_read_failed: 503,
  chain_simulation_failed: 422,
  chain_gas_estimation_failed: 503,
  chain_submission_failed: 503,
  chain_submission_ambiguous: 409,
  chain_reconciliation_failed: 409,
  chain_policy_denied: 409,
  chain_eligibility_required: 409,
  chain_approval_expired: 409,
  chain_approval_mismatch: 409,
  chain_protocol_quarantined: 409,
  chain_proposal_not_found: 404,
  chain_proposal_expired: 410,
  chain_proposal_wallet_mismatch: 409,
};

/**
 * Terminal trade error normalization (§94 of the Terminal spec). Provider
 * failures are typed and never rendered as "no liquidity"; customer-facing
 * copy comes from the stable code map.
 */
const TERMINAL_ERROR_STATUS: Readonly<Record<string, number>> = {
  asset_not_found: 404,
  asset_inactive: 409,
  asset_halted: 409,
  asset_not_canonical: 409,
  eligibility_unverified: 403,
  eligibility_denied: 403,
  terms_required: 403,
  sell_only: 403,
  wallet_not_connected: 409,
  wallet_mismatch: 409,
  wrong_chain: 409,
  invalid_amount: 400,
  insufficient_balance: 409,
  insufficient_gas: 409,
  quote_expired: 410,
  provider_rate_limited: 429,
  provider_authentication_failed: 503,
  provider_unavailable: 503,
  provider_invalid_response: 503,
  provider_unsupported_flow: 503,
  no_liquidity: 422,
  no_executable_route: 422,
  approval_required: 409,
  allowance_reset_required: 409,
  simulation_failed: 422,
  user_rejected: 409,
  transaction_reverted: 409,
  reconciliation_unknown: 409,
  terminal_disabled: 403,
  quote_requires_approval: 409,
  internal_error: 500,
};

/**
 * Public API errors intentionally expose only a stable code and customer-safe
 * message. Domain details, provider responses, identifiers and validation
 * internals stay server-side.
 */
export function apiError(error: unknown, context: ApiErrorContext = {}): Response {
  if (error instanceof McpError) {
    return json({ error: error.message, code: error.code }, error.status);
  }
  if (error instanceof A2aError) {
    if (error.status >= 500) log.warn({ code: error.code, route: context.route ?? "unknown" }, "A2A API request failed");
    return json({ error: error.message, code: error.code }, error.status);
  }
  if (error instanceof TerminalTradeError) {
    const status = TERMINAL_ERROR_STATUS[error.code] ?? error.httpStatus;
    return json({ error: publicErrorMessage(error.code, status), code: error.code }, status);
  }
  if (error instanceof TokenLaunchError) {
    return json({ error: error.message, code: error.code }, error.httpStatus);
  }
  if (error instanceof HttpAuthError) {
    return json({ error: publicErrorMessage(error.code, error.status), code: error.code }, error.status);
  }
  if (error instanceof WalletSecurityError) {
    return json({ error: publicErrorMessage(error.code, error.status), code: error.code }, error.status);
  }
  if (error instanceof ConversationError) {
    const status = error.code === "NOT_FOUND" ? 404 : error.code === "INVALID_MESSAGE" ? 400 : 409;
    return json({ error: publicErrorMessage(error.code, status), code: error.code }, status);
  }
  if (error instanceof GenerationLeaseError) {
    return json({ error: publicErrorMessage("generation_conflict", 409), code: "generation_conflict" }, 409);
  }
  if (error instanceof ApiConflictError) {
    return json({ error: publicErrorMessage(error.code, 409), code: error.code }, 409);
  }
  if (error instanceof ApiRequestBodyError) {
    return json({ error: publicErrorMessage(error.code, error.status), code: error.code }, error.status);
  }
  if (error instanceof TradePolicyError) {
    const status = TRADE_POLICY_ERROR_STATUS[error.code] ?? 409;
    return json({ error: publicErrorMessage(error.code, status), code: error.code }, status);
  }
  if (error instanceof ChainError) {
    const status = CHAIN_ERROR_STATUS[error.code] ?? 409;
    const code = error instanceof ChainSubmissionError && error.ambiguous ? "chain_submission_ambiguous" : error.code;
    return json({ error: publicErrorMessage(code, status), code }, status);
  }
  if (isDomainError(error)) {
    const headers: Record<string, string> = {};
    const retryAfter = error instanceof RateLimited ? error.retryAfterSeconds : error.details?.["retryAfterSeconds"];
    if (error.code === "rate_limited" && typeof retryAfter === "number") {
      headers["retry-after"] = String(retryAfter);
    }
    return json(
      { error: publicErrorMessage(error.code, error.httpStatus), code: error.code },
      error.httpStatus,
      headers,
    );
  }
  if (error instanceof ApiValidationError) {
    logValidationFailure(error.validationError, context.route, error.source);
    return json({ error: publicErrorMessage(error.code, 400), code: error.code }, 400);
  }
  if (error instanceof ZodError) {
    logValidationFailure(error, context.route, "unclassified");
    return json({ error: "Check the entered values and try again.", code: "validation_failed" }, 400);
  }
  log.error({ err: error, route: context.route ?? "unknown" }, "Unexpected API request failure");
  return json({ error: "Something went wrong. Try again.", code: "internal_error" }, 500);
}

function publicErrorMessage(code: string, status: number): string {
  const messages: Record<string, string> = {
    authentication_required: "Sign in to continue.",
    forbidden: "You do not have permission to do that.",
    two_factor_required: "Complete two-factor verification to continue.",
    validation_failed: "Check the entered values and try again.",
    invalid_conversation_id: "This conversation link is invalid. Open another conversation or start a new chat.",
    invalid_pagination: "The requested message page is invalid. Reload the conversation and try again.",
    malformed_json: "The request body is invalid. Try again.",
    request_too_large: "That request is too large. Shorten the message and try again.",
    rate_limited: "Too many requests. Wait a moment and try again.",
    agent_run_busy: "That agent run is already being resumed. Wait for it to finish and refresh the chat.",
    agent_run_conversation_mismatch: "That agent run does not belong to this conversation.",
    agent_run_not_resumable: "That agent run is no longer waiting for a resumable continuation.",
    generation_conflict:
      "This chat is already generating a response in another tab. Wait for it to finish before sending another message.",
    order_not_found: "The Robinhood order was not found and cannot be cancelled.",
    order_not_cancelable: "This order is no longer cancelable.",
    order_symbol_required: "A symbol is required to identify the order.",
    chain_read_failed: "The blockchain data service is temporarily unavailable. Try again shortly.",
    chain_simulation_failed: "The action could not be simulated. Check the details and try again.",
    chain_gas_estimation_failed: "Gas could not be estimated right now. Try again shortly.",
    chain_submission_failed: "The action could not be submitted. Check its status before trying again.",
    chain_submission_ambiguous:
      "The submission result is uncertain. Check the action status before attempting anything else.",
    chain_reconciliation_failed: "The action is being reconciled. Refresh to see its latest status.",
    chain_session_unavailable: "Delegated wallet execution is unavailable. Prepare a new action to sign with your wallet.",
    chain_session_not_found: "The delegated session could not be found.",
    chain_policy_denied: "This onchain action is blocked by your saved limits.",
    chain_eligibility_required: "This onchain action requires an eligibility check that could not be completed.",
    chain_approval_expired: "This approval expired. Regenerate the action and review it again.",
    chain_approval_mismatch: "This action changed after approval. A fresh review and approval is required.",
    chain_protocol_quarantined: "This protocol is temporarily blocked from new actions.",
    chain_proposal_not_found: "The proposal is no longer available. Request a fresh quote.",
    chain_proposal_expired: "The proposal has expired. Ask the agent to create a fresh quote.",
    chain_proposal_wallet_mismatch:
      "The proposal was built for a different wallet. Ask the agent to create a fresh quote with the current wallet.",
    token_media_disabled: "Image upload is not enabled. You can continue without an image or use an approved URI.",
    token_media_invalid: "Choose a valid PNG, JPEG, or WebP image within the upload limits.",
    token_media_quota: "This workspace has reached its token-image storage limit.",
    token_media_unavailable: "Image storage is temporarily unavailable. Continue without an image or try again later.",
    TERMS_ACKNOWLEDGEMENT_REQUIRED: "Accept the current token-launch terms and disclosures before opening the wallet.",
    CREATOR_FEES_DISABLED: "The selected strategy does not expose beneficiary fees.",
    INVALID_FEE_BENEFICIARY: "Enter a valid fee-beneficiary address.",
    asset_not_found: "This Stock Token could not be resolved from Robinhood's canonical registry.",
    asset_inactive: "This Stock Token is inactive and cannot be traded.",
    asset_halted: "Robinhood currently reports a trading halt for this Stock Token.",
    asset_not_canonical: "This Stock Token deployment is not the canonical Robinhood Chain contract.",
    eligibility_unverified: "Your eligibility for Stock Token trading is not verified yet.",
    eligibility_denied: "Stock Token trading is not available for your account.",
    terms_required: "Accept the Stock Token terms before trading.",
    sell_only: "Only selling is available for this account.",
    wallet_not_connected: "Connect the linked execution wallet before trading.",
    wallet_mismatch: "The connected wallet does not match the wallet bound to this account.",
    wrong_chain: "Robinhood Chain is required for Stock Token trading.",
    invalid_amount: "Enter a valid amount greater than zero.",
    insufficient_balance: "Your wallet balance is not enough for this amount.",
    insufficient_gas: "Your ETH balance is too low to pay network fees on Robinhood Chain.",
    quote_expired: "This quote expired. Request a fresh quote.",
    provider_rate_limited: "This execution provider is temporarily busy. Try refreshing the quote.",
    provider_authentication_failed: "An execution provider could not be authenticated.",
    provider_invalid_response: "An execution provider returned an invalid response.",
    provider_unsupported_flow: "This execution provider flow is not supported.",
    no_liquidity: "No executable liquidity found.",
    no_executable_route: "No executable route is available for this amount right now.",
    allowance_reset_required: "An allowance reset is required before this trade can execute.",
    simulation_failed: "The trade could not be simulated successfully.",
    user_rejected: "The wallet request was rejected.",
    transaction_reverted: "The transaction reverted on Robinhood Chain.",
    reconciliation_unknown: "The trade result is still being reconciled.",
    terminal_disabled: "Trading is not enabled for this account.",
    quote_requires_approval: "Complete the approval and request a fresh quote.",
    robinhood_disconnected: "Connect Robinhood in Connections to continue.",
    robinhood_not_connected: "Connect Robinhood in Connections to continue.",
    robinhood_authorization_expired: "Reconnect Robinhood in Connections to continue.",
    robinhood_tool_unavailable: "Robinhood data is temporarily unavailable. Try again shortly.",
    external_dependency_unavailable: "A required service is temporarily unavailable. Try again shortly.",
    unsupported_automation_request: "Use a concrete scheduled order or an equity or crypto price condition.",
    approval_required: "This order needs your approval before it can continue.",
    approval_expired: "This order preview expired. Create a new preview and review it again.",
    trade_submission_unknown: "Robinhood has not confirmed the order result yet. We are checking its status.",
    market_orders_disabled: "Market orders are disabled in your trading controls.",
    order_notional_limit: "This order exceeds your per-order trading limit.",
    policy_changed: "Your trading controls changed. Review a new order preview.",
    policy_missing: "Trading controls are unavailable right now.",
    policy_denied: "This order is blocked by your trading controls.",
    asset_class_disabled: "Trading for this asset type is disabled in your trading controls.",
    buying_power: "This order exceeds your current buying power.",
    daily_notional_limit: "This order exceeds your daily trading limit.",
    open_orders_limit: "You have reached your open-order limit.",
    intent_missing: "This order is no longer available.",
    not_approved: "This order still needs approval.",
    invalid_state: "This action is not available for the order's current status.",
    invalid_preview_notional: "The order could not be reviewed. Try creating it again.",
    approval_conflict: "This order changed while you were reviewing it. Refresh and try again.",
    cancel_missing_order: "This order cannot be cancelled from here.",
    reconciliation_target_missing: "This order is no longer available.",
    not_found: "The requested item could not be found.",
    rhj_price_initializing: "Robinhood RHJ price data is not yet available for this Stock Token.",
    security_not_found: "That security is not available in Equity Research.",
    identity_unresolved: "This Stock Token has not been matched to a public security with enough confidence.",
    coverage_unsupported: "Equity Research is not available for this security.",
    data_not_ingested: "This research data has not been indexed yet.",
    document_processing: "The filing document is still being processed.",
    document_too_large: "This filing document exceeds the configured processing limit.",
    metric_unavailable: "That metric is unavailable for the selected security.",
    stale_source: "The latest source is stale. Check its as-of time before relying on it.",
    provider_unavailable: "A research source is temporarily unavailable; cached data remains available.",
    provider_policy_blocked: "A research source temporarily limited automated access.",
    provider_response_invalid: "A research source returned data that could not be safely processed.",
    conflict: "This item changed. Refresh and try again.",
    todo_list_changed: "Your task list changed. Review the updated list and try reordering again.",
    wallet_not_found: "That wallet is no longer linked to this account.",
    wallet_already_linked: "That wallet is already linked to this account on this network.",
    wallet_owned_elsewhere: "That wallet is already linked to another account.",
    wallet_challenge_invalid: "The wallet request expired. Try connecting again.",
    wallet_signature_invalid: "The wallet signature could not be verified.",
    wallet_last_auth_method: "Add another sign-in method before removing your last wallet.",
    passkey_last_auth_method: "Add another sign-in method before removing your last passkey.",
    email_change_failed: "Unable to use that email address.",
    verified_email_required: "Verify an email address before adding password sign-in.",
    credential_already_configured: "Email and password sign-in is already enabled.",
    credential_update_failed: "Unable to add password sign-in. Try again.",
    internal_error: "Something went wrong. Try again.",
    NOT_FOUND: "The conversation could not be found.",
    INVALID_MESSAGE: "Enter a message and try again.",
    DUPLICATE_MESSAGE: "That message was already submitted. Refresh the chat before trying again.",
    ARCHIVED: "This conversation has been archived.",
  };

  const mapped = messages[code];
  if (mapped) return mapped;
  if (status === 401) return "Sign in to continue.";
  if (status === 403) return "You do not have permission to do that.";
  if (status === 404) return "The requested item could not be found.";
  if (status === 429) return "Too many requests. Wait a moment and try again.";
  if (status >= 500) return "A service is temporarily unavailable. Try again shortly.";
  return "The request could not be completed. Try again.";
}

function logValidationFailure(error: ZodError, route: string | undefined, source: string): void {
  log.warn(
    {
      route: route ?? "unknown",
      validationSource: source,
      issues: error.issues.map((issue) => ({
        code: issue.code,
        path: issue.path.map(String),
      })),
    },
    "API request validation failed",
  );
}

function json(body: Record<string, unknown>, status: number, extraHeaders: Record<string, string> = {}): Response {
  return Response.json(body, {
    status,
    headers: {
      "content-type": "application/problem+json; charset=utf-8",
      "cache-control": "no-store",
      ...extraHeaders,
    },
  });
}
