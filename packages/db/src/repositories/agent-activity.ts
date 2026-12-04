import { and, eq, gte, sql } from "drizzle-orm";
import { db } from "../client.js";
import * as schema from "../schema/index.js";

type RunReceiptToolEntry = {
  toolName: string;
  displayName: string;
  sourceLabel: string;
  status: "ok" | "error";
  durationMs: number | null;
  catalogKey: string | null;
};

type RunReceiptConnectionEntry = {
  label: string;
  driver: string;
  endpointOrigin: string;
  catalogKey: string | null;
};

export type RunReceipt = {
  runId: string;
  providerId: string;
  modelId: string;
  status: string;
  latencyMs: number | null;
  tools: RunReceiptToolEntry[];
  connections: RunReceiptConnectionEntry[];
};

type ConnectionUsageSummary = {
  connectionId: string;
  runsThisWeek: number;
  callsThisWeek: number;
  successRate: number | null;
  lastUsedAt: string | null;
  topTool: string | null;
};

const USAGE_WINDOW_DAYS = 7;

function catalogDisplayName(catalogKey: string | null): string {
  switch (catalogKey) {
    case "robinhood_trading":
      return "Robinhood Trading";
    case "coingecko":
      return "CoinGecko";
    case "dune":
      return "Dune Analytics";
    default:
      return catalogKey ?? "Connected source";
  }
}

function toolDisplayName(toolName: string, sourceToolName: string | null): string {
  const raw = sourceToolName ?? toolName;
  if (raw === "connected_source") return "Connected source";
  return raw.replace(/[_-]+/g, " ");
}

/** User-scoped run receipt from persisted agent telemetry (§14.4). */
export async function getRunReceipt(userId: string, runId: string): Promise<RunReceipt | null> {
  const [run] = await db
    .select({
      id: schema.agentRun.id,
      providerId: schema.agentRun.providerId,
      modelId: schema.agentRun.modelId,
      status: schema.agentRun.status,
      latencyMs: schema.agentRun.latencyMs,
    })
    .from(schema.agentRun)
    .where(and(eq(schema.agentRun.id, runId), eq(schema.agentRun.userId, userId)))
    .limit(1);
  if (!run) return null;

  const [toolRows, connectionRows] = await Promise.all([
    db
      .select({
        toolName: schema.toolCall.toolName,
        sourceToolName: schema.toolCall.sourceToolName,
        catalogKey: schema.toolCall.catalogKey,
        connectionId: schema.toolCall.connectionId,
        status: schema.toolCall.status,
        upstreamDurationMs: schema.toolCall.upstreamDurationMs,
        startedAt: schema.toolCall.startedAt,
      })
      .from(schema.toolCall)
      .where(and(eq(schema.toolCall.runId, runId), eq(schema.toolCall.userId, userId)))
      .orderBy(schema.toolCall.startedAt),
    db
      .select({
        labelSnapshot: schema.agentRunMcpConnection.labelSnapshot,
        driver: schema.agentRunMcpConnection.driver,
        endpointOriginSnapshot: schema.agentRunMcpConnection.endpointOriginSnapshot,
        catalogKeySnapshot: schema.agentRunMcpConnection.catalogKeySnapshot,
      })
      .from(schema.agentRunMcpConnection)
      .where(eq(schema.agentRunMcpConnection.runId, runId)),
  ]);

  const tools: RunReceiptToolEntry[] = toolRows.map((row) => {
    const displayName = toolDisplayName(row.toolName, row.sourceToolName);
    const sourceLabel =
      row.toolName === "connected_source"
        ? (connectionRows.find((entry) => entry.catalogKeySnapshot === row.catalogKey)?.labelSnapshot ??
          catalogDisplayName(row.catalogKey))
        : row.catalogKey
          ? catalogDisplayName(row.catalogKey)
          : "Archer";
    return {
      toolName: row.toolName,
      displayName,
      sourceLabel,
      status: row.status,
      durationMs: row.upstreamDurationMs,
      catalogKey: row.catalogKey,
    };
  });

  const connections: RunReceiptConnectionEntry[] = connectionRows.map((row) => ({
    label: row.labelSnapshot,
    driver: row.driver,
    endpointOrigin: row.endpointOriginSnapshot,
    catalogKey: row.catalogKeySnapshot,
  }));

  return {
    runId: run.id,
    providerId: run.providerId,
    modelId: run.modelId,
    status: run.status,
    latencyMs: run.latencyMs,
    tools,
    connections,
  };
}

/** Per-connection usage aggregates for the last seven days. */
export async function summarizeConnectionUsage(userId: string): Promise<ConnectionUsageSummary[]> {
  const since = new Date(Date.now() - USAGE_WINDOW_DAYS * 86_400_000);

  const [callRows, runRows, topToolRows] = await Promise.all([
    db
      .select({
        connectionId: schema.toolCall.connectionId,
        callsThisWeek: sql<number>`count(*)::int`,
        okCalls: sql<number>`count(*) filter (where ${schema.toolCall.status} = 'ok')::int`,
        lastUsedAt: sql<Date | null>`max(${schema.toolCall.startedAt})`,
      })
      .from(schema.toolCall)
      .where(
        and(
          eq(schema.toolCall.userId, userId),
          gte(schema.toolCall.startedAt, since),
          sql`${schema.toolCall.connectionId} is not null`,
        ),
      )
      .groupBy(schema.toolCall.connectionId),
    db
      .select({
        sourceConnectionId: schema.agentRunMcpConnection.sourceConnectionId,
        runsThisWeek: sql<number>`count(distinct ${schema.agentRunMcpConnection.runId})::int`,
        lastRunAt: sql<Date | null>`max(${schema.agentRunMcpConnection.createdAt})`,
      })
      .from(schema.agentRunMcpConnection)
      .innerJoin(schema.agentRun, eq(schema.agentRun.id, schema.agentRunMcpConnection.runId))
      .where(and(eq(schema.agentRun.userId, userId), gte(schema.agentRunMcpConnection.createdAt, since)))
      .groupBy(schema.agentRunMcpConnection.sourceConnectionId),
    db.execute<{ connection_id: string; tool_name: string }>(sql`
      select connection_id, tool_name
      from (
        select
          connection_id,
          coalesce(source_tool_name, tool_name) as tool_name,
          row_number() over (
            partition by connection_id
            order by count(*) desc
          ) as rank
        from tool_calls
        where user_id = ${userId}
          and started_at >= ${since}
          and connection_id is not null
        group by connection_id, coalesce(source_tool_name, tool_name)
      ) ranked
      where rank = 1
    `),
  ]);

  const merged = new Map<string, ConnectionUsageSummary>();

  for (const row of callRows) {
    if (!row.connectionId) continue;
    const ok = Number(row.okCalls);
    const total = Number(row.callsThisWeek);
    merged.set(row.connectionId, {
      connectionId: row.connectionId,
      runsThisWeek: 0,
      callsThisWeek: total,
      successRate: total > 0 ? ok / total : null,
      lastUsedAt: row.lastUsedAt ? row.lastUsedAt.toISOString() : null,
      topTool: null,
    });
  }

  for (const row of runRows) {
    const existing = merged.get(row.sourceConnectionId);
    const runs = Number(row.runsThisWeek);
    const lastRunAt = row.lastRunAt ? row.lastRunAt.toISOString() : null;
    if (existing) {
      existing.runsThisWeek = runs;
      if (lastRunAt && (!existing.lastUsedAt || lastRunAt > existing.lastUsedAt)) {
        existing.lastUsedAt = lastRunAt;
      }
    } else {
      merged.set(row.sourceConnectionId, {
        connectionId: row.sourceConnectionId,
        runsThisWeek: runs,
        callsThisWeek: 0,
        successRate: null,
        lastUsedAt: lastRunAt,
        topTool: null,
      });
    }
  }

  for (const row of topToolRows.rows) {
    const existing = merged.get(row.connection_id);
    if (existing) existing.topTool = row.tool_name.replace(/[_-]+/g, " ");
  }

  return [...merged.values()].sort((a, b) => {
    const aTime = a.lastUsedAt ?? "";
    const bTime = b.lastUsedAt ?? "";
    return bTime.localeCompare(aTime);
  });
}
