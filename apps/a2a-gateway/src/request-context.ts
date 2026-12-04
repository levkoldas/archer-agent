import { AsyncLocalStorage } from "node:async_hooks";
import type { RequestHandler } from "express";
import type { ListTaskPushNotificationConfigsRequest } from "@a2a-js/sdk";
import { ServerCallContext, type ServerCallContextBuilderOptions, type ServerCallContextOptions } from "@a2a-js/sdk/server";
import { A2aError, type A2aPrincipalContext } from "@robinhood-agent/a2a";
import { PRINCIPAL_CONTEXT_KEY } from "@robinhood-agent/a2a/internal";
import type { A2aPrincipalUser } from "./auth-middleware.js";

type PageQuery = { pageSize: unknown; pageToken: unknown };
type CallState = { signal: AbortSignal; pushPageQuery: PageQuery | undefined };
const CALL_STATE_KEY = "archer.a2a.call-state";
const callState = new AsyncLocalStorage<CallState>();
const gatewayShutdown = new AbortController();

export function abortGatewayCalls(): void {
  gatewayShutdown.abort();
}

export function runA2aCall<T>(signal: AbortSignal, dispatch: () => T, pushPageQuery?: PageQuery): T {
  return callState.run({ signal: AbortSignal.any([signal, gatewayShutdown.signal]), pushPageQuery }, dispatch);
}

export const withHttpCallSignal: RequestHandler = (request, response, next) => {
  const controller = new AbortController();
  response.once("close", () => controller.abort());
  // SDK 1.3's REST binding does not forward query parameters for this operation.
  const query = request.method === "GET" && /\/pushNotificationConfigs\/?$/i.test(request.path) ? request.query : undefined;
  runA2aCall(controller.signal, next, query && { pageSize: query["pageSize"], pageToken: query["pageToken"] });
};

export function requestSignal(context: ServerCallContext): AbortSignal | undefined {
  return (context.state.get(CALL_STATE_KEY) as CallState | undefined)?.signal;
}

export function restPushPage(context: ServerCallContext): Partial<Pick<ListTaskPushNotificationConfigsRequest, "pageSize" | "pageToken">> {
  const query = (context.state.get(CALL_STATE_KEY) as CallState | undefined)?.pushPageQuery;
  if (!query) return {};
  const { pageSize, pageToken } = query;
  if ((pageSize !== undefined && (typeof pageSize !== "string" || !/^\d+$/.test(pageSize))) ||
      (pageToken !== undefined && typeof pageToken !== "string")) {
    throw new A2aError("a2a_malformed_request", { detail: "Invalid push configuration pagination." });
  }
  return { ...(pageSize === undefined ? {} : { pageSize: Number(pageSize) }),
    ...(pageToken === undefined ? {} : { pageToken }) };
}

/**
 * SDK ServerCallContext builder (§9, §13.2): attaches the authenticated
 * principal to the context state so the scoped task store enforces ownership
 * in the first SQL predicate. The principal comes from the user builder's
 * A2aPrincipalUser; this builder is wired into every binding.
 */
export function buildServerCallContext(options: ServerCallContextBuilderOptions): ServerCallContext {
  const state = new Map<string, unknown>();
  const call = callState.getStore();
  if (call) state.set(CALL_STATE_KEY, call);
  let principal: A2aPrincipalContext | undefined;
  // Structural check (never relies on instanceof identity across module
  // copies): the user builder stamps the authenticated principal onto the
  // user object.
  const candidate = options.user as (A2aPrincipalUser & { principal?: A2aPrincipalContext }) | undefined;
  if (candidate && typeof candidate === "object" && candidate["principal"]) {
    principal = candidate["principal"];
  }
  const contextOptions: ServerCallContextOptions = { state };
  if (options.user !== undefined) contextOptions.user = options.user;
  if (options.tenant !== undefined) contextOptions.tenant = options.tenant;
  if (options.requestedVersion !== undefined) contextOptions.requestedVersion = options.requestedVersion;
  if (options.extensions !== undefined) contextOptions.requestedExtensions = options.extensions;
  const context = new ServerCallContext(contextOptions);
  if (principal) context.state.set(PRINCIPAL_CONTEXT_KEY, principal);
  return context;
}
