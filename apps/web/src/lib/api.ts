"use client";

import {
  useMutation,
  useQuery,
  useQueryClient,
  type QueryKey,
  type UseMutationOptions,
  type UseQueryOptions,
} from "@tanstack/react-query";
import { ageFinancialData, ensureObservationReceipt, recordReceipt, remainingFreshness, useObservationTick } from "./observation-age";
import { useEffect, useMemo, useRef } from "react";
import { clearPrivateQueries, refreshQueryScope } from "./private-query-lifecycle";

/**
 * Typed API + server-state layer. All BFF calls go through `apiFetch` so the
 * client consistently uses TanStack Query (the spec's client server-state
 * library) instead of ad hoc fetch/useState pairs.
 */

export { useQueryKeys } from "./query-scope";

export class ApiClientError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ApiClientError";
  }
}

/**
 * Convert API failures into customer-facing copy. Server/domain messages are
 * deliberately not rendered verbatim so provider, persistence, reconciliation,
 * or other implementation details cannot leak into the product UI.
 */

/** Hoisted error-code -> copy map (rebuilt once instead of per call). */
const API_ERROR_MESSAGES: Record<string, string> = {
  authentication_required: "Sign in to continue.",
  forbidden: "You do not have permission to do that.",
  two_factor_required: "Complete two-factor verification to continue.",
  validation_failed: "Check the entered values and try again.",
  unsupported_automation_request: "Use a concrete scheduled order or an equity or crypto price condition.",
  invalid_conversation_id: "This conversation link is invalid. Open another conversation or start a new chat.",
  invalid_pagination: "The requested message page is invalid. Reload the conversation and try again.",
  rate_limited: "Too many requests. Wait a moment and try again.",
  request_too_large: "Shorten the message and try again.",
  robinhood_disconnected: "Connect Robinhood in Connections to continue.",
  robinhood_not_connected: "Connect Robinhood in Connections to continue.",
  robinhood_authorization_expired: "Reconnect Robinhood in Connections to continue.",
  robinhood_tool_unavailable: "Robinhood data is temporarily unavailable. Try again shortly.",
  external_dependency_unavailable: "A required service is temporarily unavailable. Try again shortly.",
  approval_required: "This order needs your approval before it can continue.",
  approval_expired: "This order preview expired. Create a new preview and review it again.",
  trade_submission_unknown: "Robinhood has not confirmed the order result yet. We are checking its status.",
  market_orders_disabled: "Market orders are disabled in your trading controls.",
  order_notional_limit: "This order exceeds your per-order trading limit.",
  policy_changed: "Your trading controls changed. Review a new order preview.",
  intent_missing: "This order is no longer available.",
  not_approved: "This order still needs approval.",
  invalid_state: "This action is not available for the order's current status.",
  approval_conflict: "This order changed while you were reviewing it. Refresh and try again.",
  cancel_missing_order: "This order cannot be cancelled from here.",
  not_found: "The requested item could not be found.",
  a2a_task_not_found: "This task could not be found. It may have expired.",
  a2a_task_state_conflict: "The task changed. Review its current status and try again.",
  a2a_task_not_cancelable: "The task cannot be canceled in its current state.",
  todo_list_changed: "Your task list changed. Review the updated list and try reordering again.",
  rhj_price_initializing: "Robinhood RHJ price data is not yet available for this Stock Token.",
  internal_error: "Something went wrong. Try again.",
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
  mcp_url_not_allowed: "That endpoint URL is not allowed.",
  mcp_dns_not_allowed: "That endpoint resolves to a network address Archer cannot access.",
  mcp_redirect_not_allowed: "The endpoint attempted an unsafe redirect.",
  mcp_auth_required: "This connection needs credentials.",
  mcp_oauth_failed: "Authorization could not be completed. Try reconnecting from Connections.",
  mcp_server_unavailable: "The connected service is unavailable right now.",
  mcp_protocol_unsupported: "The endpoint does not support remote MCP Streamable HTTP.",
  mcp_tool_schema_invalid: "A connected tool has an invalid schema.",
  mcp_tool_changed: "A connected tool changed and must be reviewed again.",
  mcp_tool_not_approved: "Approve at least one eligible read tool before enabling this connection.",
  mcp_discovery_required: "Archer has not discovered this connection's tools yet. Discover tools before enabling it.",
  mcp_tool_discovery_failed: "Archer could not discover this connection's tools.",
  mcp_no_eligible_tools: "The connected service did not expose any read tools Archer can use.",
  mcp_endpoint_not_found: "The connected service endpoint could not be found.",
  mcp_rate_limited: "The connected service is rate limiting requests. Try again shortly.",
  mcp_operation_in_progress: "Another maintenance operation is already running for this connection.",
  mcp_connection_limit: "You have reached the saved connection limit.",
  mcp_enabled_limit: "You have reached the enabled connection limit.",
  mcp_tool_limit: "This connection exceeds Archer's tool limit.",
  mcp_duplicate_connection: "This connection already exists.",
  mcp_response_too_large: "The connected service returned too much data.",
  mcp_request_timed_out: "The connected service took too long to respond.",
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
  CHAIN_POLICY_DENIED: "Your saved Robinhood Chain policy blocks this launch. Update it in Settings, then prepare again.",
  CHAIN_UNSUPPORTED: "Token launch is only available on Robinhood Chain.",
  RPC_CHAIN_MISMATCH: "The configured RPC endpoint is connected to the wrong chain. Try again after it is corrected.",
  RPC_UNAVAILABLE: "Robinhood Chain could not be reached. Try preparing again shortly.",
  DEPLOYMENT_ATTESTATION_FAILED: "The launch contracts could not be verified. Try again after protocol health recovers.",
  INVALID_TOKEN_NAME: "Choose a token name that the selected factory can encode.",
  INVALID_TOKEN_SYMBOL: "Choose a token symbol that the selected factory can encode.",
  INVALID_METADATA_URL: "Correct the metadata URI, or leave the optional metadata field blank.",
  TERMS_ACKNOWLEDGEMENT_REQUIRED: "Accept the current token-launch terms and disclosures before opening the wallet.",
  CREATOR_FEES_DISABLED: "The selected strategy does not expose beneficiary fees.",
  INVALID_FEE_BENEFICIARY: "Enter a valid fee-beneficiary address.",
  TOKEN_ADDRESS_ALREADY_DEPLOYED:
    "This name and symbol already resolve to a deployed token for this wallet. Change the identity or use another wallet.",
  SDK_REGISTRY_MISMATCH: "The reviewed launch SDK and deployment registry do not match. Try again after protocol health recovers.",
  CALLDATA_INVARIANT_FAILED: "The generated transaction failed launch safety checks. Review the selected strategy and prepare again.",
  SIMULATION_REVERTED: "The launch reverted during simulation. Review the launch inputs and selected strategy before retrying.",
  GAS_ESTIMATION_FAILED: "Robinhood Chain did not return a reliable gas estimate. Try preparing again shortly.",
  INSUFFICIENT_GAS_BALANCE:
    "Add native ETH on Robinhood Chain to the connected wallet, then prepare the launch again.",
  PLAN_EXPIRED: "This launch preview expired. Prepare a fresh draft and review it again.",
  PLAN_MUTATED: "The launch inputs changed after preparation began. Prepare a fresh draft.",
  WALLET_ACCOUNT_MISMATCH: "Reconnect the wallet linked to this workspace, then prepare again.",
  WALLET_CHAIN_MISMATCH: "Switch the connected wallet to Robinhood Chain, then try again.",
  TRANSACTION_REVERTED: "The launch transaction reverted on Robinhood Chain. Review its status before retrying.",
  RECEIPT_MISMATCH: "The transaction receipt did not match the prepared launch. Do not retry until its status is reconciled.",
  TRANSACTION_DROPPED: "The launch transaction was dropped. Check the wallet activity, then prepare a fresh launch.",
  CHAIN_REORG: "The launch confirmation was reorganized and is being checked again.",
};

export function apiErrorMessage(error: unknown, fallback = "Something went wrong. Try again."): string {
  if (!(error instanceof ApiClientError)) return fallback;

  const mapped = API_ERROR_MESSAGES[error.code];
  if (mapped) return mapped;
  if (error.status === 401) return "Sign in to continue.";
  if (error.status === 403) return "You do not have permission to do that.";
  if (error.status === 404) return "The requested item could not be found.";
  if (error.status === 429) return "Too many requests. Wait a moment and try again.";
  if (error.status >= 500) return "A service is temporarily unavailable. Try again shortly.";
  return fallback;
}

export async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const isFormData = typeof FormData !== "undefined" && init?.body instanceof FormData;
  const response = await fetch(path, {
    ...init,
    headers: { ...(init?.body && !isFormData ? { "content-type": "application/json" } : {}), ...init?.headers },
  });
  if (!response.ok) {
    let code = "unknown";
    let message = `Request failed (${response.status})`;
    try {
      const body = (await response.json()) as { error?: string; code?: string };
      message = body.error ?? message;
      code = body.code ?? code;
    } catch {
      // Non-JSON error body.
    }

    if (typeof window !== "undefined") {
      const next = `${window.location.pathname}${window.location.search}${window.location.hash}`;
      if (response.status === 401) {
        await clearPrivateQueries();
        window.location.replace(`/login?next=${encodeURIComponent(next)}`);
      } else if (response.status === 403 && code === "two_factor_required") {
        await clearPrivateQueries();
        window.location.replace(`/two-factor?next=${encodeURIComponent(next)}`);
      }
    }
    throw new ApiClientError(response.status, code, message);
  }
  if (init?.method && init.method !== "GET" && /^\/api\/(connections|robinhood)/.test(path)) refreshQueryScope();
  if (response.status === 204) return undefined as T;
  const value = await response.json() as T;
  recordReceipt(value, response.headers.get("date"));
  init?.signal?.throwIfAborted();
  return value;
}

function connectionPath(id: string, suffix = ""): string {
  return `/api/connections/${encodeURIComponent(id)}${suffix}`;
}

function jsonBody(method: "POST" | "PATCH", input: unknown): RequestInit {
  return { method, body: JSON.stringify(input) };
}

/** Normalized Connections API. Callers validate response data with their Zod view schemas. */
export function listConnections<T = unknown>(signal?: AbortSignal): Promise<T> {
  return apiFetch<T>("/api/connections", { ...(signal ? { signal } : {}) });
}

export function getConnection<T = unknown>(id: string, signal?: AbortSignal): Promise<T> {
  return apiFetch<T>(connectionPath(id), { ...(signal ? { signal } : {}) });
}

export function createConnection<T = unknown>(input: unknown): Promise<T> {
  return apiFetch<T>("/api/connections", jsonBody("POST", input));
}

export function updateConnection<T = unknown>(id: string, input: unknown): Promise<T> {
  return apiFetch<T>(connectionPath(id), jsonBody("PATCH", input));
}

export function setConnectionEnabled<T = unknown>(id: string, enabled: boolean): Promise<T> {
  return updateConnection<T>(id, { enabled });
}

export function testConnection<T = unknown>(id: string): Promise<T> {
  return apiFetch<T>(connectionPath(id, "/test"), { method: "POST" });
}

export function discoverConnection<T = unknown>(id: string): Promise<T> {
  return apiFetch<T>(connectionPath(id, "/discover"), { method: "POST" });
}

export function updateToolPermissions<T = unknown>(id: string, input: unknown): Promise<T> {
  return apiFetch<T>(connectionPath(id, "/tools"), jsonBody("PATCH", input));
}

export function deleteConnection<T = unknown>(id: string): Promise<T> {
  return apiFetch<T>(connectionPath(id), { method: "DELETE" });
}

export function startConnectionOAuth<T = unknown>(id: string, input: unknown): Promise<T> {
  return apiFetch<T>(connectionPath(id, "/oauth/start"), jsonBody("POST", input));
}

export function connectCatalogConnection<T = unknown>(catalogKey: string, input: unknown): Promise<T> {
  return apiFetch<T>(`/api/connections/catalog/${encodeURIComponent(catalogKey)}/connect`, jsonBody("POST", input));
}

/** Specialized revocation remains a distinct high-assurance operation, while
 * the Connections UI still routes it through the shared API client. */
export function disconnectRobinhoodConnection<T = unknown>(): Promise<T> {
  return apiFetch<T>("/api/robinhood/disconnect", { method: "POST" });
}

/** useQuery with the standard fetch wrapper; error type is ApiClientError. */
export function useApiQuery<TData, TQueryKey extends QueryKey = QueryKey>(
  queryKey: TQueryKey,
  path: string | (() => string),
  options?: Omit<UseQueryOptions<TData, ApiClientError, TData, TQueryKey>, "queryKey" | "queryFn">,
) {
  const tick = useObservationTick();
  const resolvedPath = typeof path === "string" ? path : path();
  const financial = /token-chart(?:\?|$)/.test(resolvedPath) || /^\/api\/(portfolio|charts|chain|terminal|stocks)(\/|$|\?)/.test(resolvedPath);
  const result = useQuery<TData, ApiClientError, TData, TQueryKey>({
    queryKey,
    queryFn: ({ signal }) => apiFetch<TData>(typeof path === "function" ? path() : path, { signal }),
    ...options,
    ...(financial ? { structuralSharing: false, staleTime: (query) => { ensureObservationReceipt(query.state.data, query.state.dataUpdatedAt); return remainingFreshness(query.state.data); } } : {}),
  });
  if (financial) ensureObservationReceipt(result.data, result.dataUpdatedAt);
  const data = useMemo(() => { void tick; return financial ? ageFinancialData(result.data) : result.data; }, [result.data, financial, tick]);
  return { ...result, data } as typeof result;
}

export function useApiMutation<TData, TVariables, TContext = unknown>(
  path: string | ((variables: TVariables) => string),
  method: "POST" | "PUT" | "PATCH" | "DELETE" = "POST",
  options: UseMutationOptions<TData, ApiClientError, TVariables, TContext> & { invalidates: QueryKey[] },
) {
  const queryClient = useQueryClient();
  const active = useRef(true);
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  const { invalidates, ...mutationOptions } = options;
  return useMutation<TData, ApiClientError, TVariables, TContext>({
    mutationFn: (variables) =>
      apiFetch<TData>(typeof path === "function" ? path(variables) : path, {
        method,
        ...(variables !== undefined && method !== "DELETE" ? { body: JSON.stringify(variables) } : {}),
      }),
    ...mutationOptions,
    onSuccess: (...args) => { if (active.current) return mutationOptions.onSuccess?.(...args); },
    onError: (...args) => { if (active.current) return mutationOptions.onError?.(...args); },
    onSettled: (data, error, variables, onMutateResult, mutationContext) => {
      if (!active.current) return;
      mutationOptions?.onSettled?.(data, error, variables, onMutateResult, mutationContext);
      if (error) return;
      for (const key of invalidates) void queryClient.cancelQueries({ queryKey: key }).then(() => queryClient.invalidateQueries({ queryKey: key }));
    },
  });
}
