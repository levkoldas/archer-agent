import { randomUUID } from "node:crypto";
import { hashIdentity } from "./index.js";

/**
 * Request-scoped log context (§19.1). Identifiers are hashed so raw user and
 * session ids never reach operational logs.
 */
export type RequestContext = {
  requestId: string;
  userIdHash?: string;
  sessionIdHash?: string;
  conversationId?: string;
  runId?: string;
};

export function newRequestContext(): RequestContext {
  return { requestId: `req_${randomUUID()}` };
}

export function withUser(context: RequestContext, userId: string): RequestContext {
  return { ...context, userIdHash: hashIdentity(userId) };
}

export function withSession(context: RequestContext, sessionId: string): RequestContext {
  return { ...context, sessionIdHash: hashIdentity(sessionId) };
}

export function asBindings(context: RequestContext): Record<string, string> {
  const bindings: Record<string, string> = { requestId: context.requestId };
  if (context.userIdHash) bindings["userIdHash"] = context.userIdHash;
  if (context.sessionIdHash) bindings["sessionIdHash"] = context.sessionIdHash;
  if (context.conversationId) bindings["conversationId"] = context.conversationId;
  if (context.runId) bindings["runId"] = context.runId;
  return bindings;
}
