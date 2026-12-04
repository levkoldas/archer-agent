import { createLogger } from "@robinhood-agent/logging";
import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { getEnv } from "@robinhood-agent/config";
import { advanceExternalRevision, db, finishExternalReadMutation, openExternalReadMutation, readBrokerReadState, schema } from "@robinhood-agent/db";
import { externalReadCache, recordExternalReadEvent, fingerprint, jsonCodec, OriginLimiter, type CachePolicy, type ProviderObservation, type ReadMode } from "@robinhood-agent/cache";
import { McpError } from "@robinhood-agent/mcp";
import { endpointPathHash, getCatalogEntry } from "@robinhood-agent/mcp/internal";
import { robinhoodUnavailable } from "./oauth-provider.js";
import { createRobinhoodMcpSession, robinhoodConnectionAuthFingerprint, type RobinhoodMcpSession } from "./mcp-client.js";
import { reviewedRobinhoodMcpTools } from "./tool-classification.js";

const log = createLogger({ component: "broker-read-context" });
const originLimiter = new OriginLimiter(4);
export async function resolveBrokerReadContext(userId: string, tools: readonly string[]) {
  return db.transaction(async tx => {
    const [connection] = await tx.select().from(schema.robinhoodConnection).where(eq(schema.robinhoodConnection.userId, userId)).limit(1);
    if (!connection || connection.status !== "connected" || !connection.enabled || !connection.encryptedTokenEnvelope) {
      throw robinhoodUnavailable(connection?.status);
    }
    const catalogRevision = getCatalogEntry("robinhood_trading")?.revision ?? "robinhood-trading-v1";
    const endpoint = new URL(getEnv().ROBINHOOD_MCP_URL);
    if (connection.catalogRevision !== catalogRevision || connection.endpointOrigin !== endpoint.origin ||
      connection.endpointPathHash !== endpointPathHash(endpoint)) {
      throw new McpError("mcp_tool_changed", { status: 409 });
    }
    const rows = await tx.select({
      toolName: schema.mcpToolDiscovery.toolName,
      exposeToAgent: schema.mcpToolDiscovery.exposeToAgent,
      classification: schema.mcpToolDiscovery.classification,
      driftStatus: schema.mcpToolDiscovery.driftStatus,
      approvedFingerprint: schema.mcpToolDiscovery.approvedFingerprint,
      discoveredFingerprint: schema.mcpToolDiscovery.discoveredFingerprint,
    }).from(schema.mcpToolDiscovery).where(and(
      eq(schema.mcpToolDiscovery.connectionId, connection.id),
      inArray(schema.mcpToolDiscovery.toolName, tools),
    ));
    const approvals = new Map<string, string>();
    for (const name of tools) {
      const policy = reviewedRobinhoodMcpTools[name];
      const row = rows.find(row => row.toolName === name);
      if (policy?.risk !== "read" || !policy.exposeToAgent || !row?.exposeToAgent || row.classification !== "read" || row.driftStatus !== "approved" || !row.approvedFingerprint || row.approvedFingerprint !== row.discoveredFingerprint) {
        throw new McpError("mcp_tool_changed", { status: 409 });
      }
      approvals.set(name, row.approvedFingerprint);
    }
    const state = await readBrokerReadState(connection.id, tx);
    const authFingerprint = robinhoodConnectionAuthFingerprint(connection);
    const configuration = fingerprint([connection.configurationRevision, authFingerprint, connection.endpointOrigin, connection.endpointPathHash, connection.catalogRevision, connection.discoveryFingerprint]);
    return { userId, connectionId: connection.id, configurationRevision: connection.configurationRevision, authFingerprint, approvals, configuration, ...state };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}
export type BrokerReadContext = Awaited<ReturnType<typeof resolveBrokerReadContext>>;

function assertSessionMatchesContext(session: RobinhoodMcpSession, context: BrokerReadContext): void {
  if (session.connection.id !== context.connectionId ||
    session.connection.configurationRevision !== context.configurationRevision ||
    robinhoodConnectionAuthFingerprint(session.connection) !== context.authFingerprint ||
    [...context.approvals].some(([name, approvedFingerprint]) =>
      !session.approvedReadTools.some(tool => tool.name === name && tool.approvedFingerprint === approvedFingerprint))) {
    throw new McpError("mcp_tool_changed", { status: 409 });
  }
}

/** A group owns one lazy session, and retains it until every actual provider operation settles. */
export class BrokerReadGroup {
  readonly observations: ProviderObservation<unknown>[] = [];
  private sessionPromise: Promise<RobinhoodMcpSession> | undefined;
  private readonly reads = new Set<Promise<unknown>>();
  private readonly operations = new Set<Promise<unknown>>();
  constructor(readonly context: BrokerReadContext, readonly mode: ReadMode, private readonly injected?: RobinhoodMcpSession) {}
  async call(name: string, args: unknown, signal: AbortSignal): Promise<unknown> {
    const operation = originLimiter.run(signal, async () => {
      const session = await (this.sessionPromise ??= this.injected ? Promise.resolve(this.injected) : createRobinhoodMcpSession(this.context.userId));
      assertSessionMatchesContext(session, this.context);
      signal.throwIfAborted();
      recordExternalReadEvent({ policy: "broker.transport", provider: "brokerage", outcome: "transport_attempt", durationMs: 0 });
      return session.callReadTool(name, args);
    });
    this.operations.add(operation);
    try { return await operation; } finally { this.operations.delete(operation); }
  }
  async read<T>(operation: string, args: unknown, policy: CachePolicy, decoder: z.ZodType<T>, loader: (signal: AbortSignal) => Promise<T>, accountId?: string) {
    const pending = externalReadCache.read({
      identity: { environment: getEnv().NODE_ENV, provider: "brokerage", operation, configuration: this.context.configuration, decoderVersion: "1", scope: fingerprint([this.context.userId, this.context.connectionId, accountId ?? null]), revision: this.context.revision, arguments: z.json().parse(args) },
      policy, codec: jsonCodec(decoder), mode: this.mode, mutation: this.context.mutation, isolated: this.injected !== undefined,
      loader: async signal => ({ payload: await loader(signal) }),
    });
    this.reads.add(pending);
    try {
      const result = await pending;
      this.observations.push(result.observation);
      return result.observation.payload;
    } finally { this.reads.delete(pending); }
  }
  async close(): Promise<void> {
    // Promise.all may reject before its sibling operations; retain ownership until they settle.
    await Promise.allSettled([...this.reads]);
    await Promise.allSettled([...this.operations]);
    if (!this.injected && this.sessionPromise) {
      // Session initialization failures already reached the loader.
      const [initialized] = await Promise.allSettled([this.sessionPromise]);
      if (initialized?.status === "fulfilled") {
        await initialized.value.client.close().catch(error => log.warn({ err: error }, "Broker read session close failed"));
      }
    }
  }
}

export async function withBrokerRead<T>(userId: string, tools: readonly string[], session: RobinhoodMcpSession | undefined, mode: ReadMode | "refresh", load: (group: BrokerReadGroup) => Promise<T>): Promise<T> {
  let context = await resolveBrokerReadContext(userId, tools);
  if (mode === "refresh") {
    if (session) assertSessionMatchesContext(session, context);
    await advanceExternalRevision({ kind: "broker_connection", id: context.connectionId });
    context = await resolveBrokerReadContext(userId, tools);
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    if (session) assertSessionMatchesContext(session, context);
    const group = new BrokerReadGroup(context, mode === "refresh" ? "normal" : mode, session);
    let result: T;
    try {
      result = await load(group);
    } finally {
      await group.close();
    }
    // Even a partial result may wait for an outstanding transport during close.
    // Authorize the observation only after that wait.
    const current = await resolveBrokerReadContext(userId, tools);
    if (current.connectionId === context.connectionId && current.configuration === context.configuration && current.revision === context.revision && current.mutation === context.mutation) return result;
    recordExternalReadEvent({ policy: "broker.context", provider: "brokerage", outcome: "revision_retry", durationMs: 0 });
    log.info({ outcome: "revision_retry", provider: "brokerage", attempt }, "Broker read context changed");
    context = current;
  }
  throw new McpError("mcp_tool_changed", { status: 409 });
}

/** Non-financial wrapper fences do not authorize or replay an operation. */
export async function fencedBrokerMutation(session: RobinhoodMcpSession, operation: string, wrapper: string, args: unknown) {
  const reference = `broker-wrapper:${randomUUID()}`;
  await db.transaction(async tx => {
    const [current] = await tx.select({
      status: schema.robinhoodConnection.status,
      enabled: schema.robinhoodConnection.enabled,
      credentials: schema.robinhoodConnection.encryptedTokenEnvelope,
      revision: schema.robinhoodConnection.configurationRevision,
    }).from(schema.robinhoodConnection).where(and(
      eq(schema.robinhoodConnection.id, session.connection.id),
      eq(schema.robinhoodConnection.userId, session.connection.userId),
    )).for("share");
    if (!current || current.status !== "connected" || !current.enabled || !current.credentials) {
      throw robinhoodUnavailable(current?.status);
    }
    if (current.revision !== session.connection.configurationRevision) throw new McpError("mcp_tool_changed", { status: 409 });
    await openExternalReadMutation(tx, session.connection.id, reference, operation);
  });
  let result: unknown;
  try { result = await session.callApplicationTool(operation, wrapper, args); }
  catch (error) {
    await db.transaction(tx => finishExternalReadMutation(tx, reference, "ambiguous"));
    throw error;
  }
  await db.transaction(tx => finishExternalReadMutation(tx, reference, "settled"));
  return result;
}
