import { mcpConnectionService } from "@robinhood-agent/mcp";
import { a2aConnectionService } from "@robinhood-agent/a2a";
import { summarizeConnectionUsage } from "@robinhood-agent/db";
import { createLogger } from "@robinhood-agent/logging";
import { listRobinhoodConnectionTools, reviewedRobinhoodMcpTools } from "@robinhood-agent/robinhood";
import { apiError } from "@/lib/api-errors";
import { consumeOrThrow, mcpConnectionMutationLimiter } from "@/lib/rate-limit";
import { requireRecentAuthentication, requireSession } from "@/lib/session";

export const runtime = "nodejs";
const log = createLogger({ component: "connections-api" });

export async function GET(request: Request) {
  try {
    const session = await requireSession(request);
    // Keep one request from claiming three PostgreSQL pool slots. This route is
    // navigational control-plane data, so bounded sequential reads are a safer
    // latency/availability tradeoff on the single-host deployment.
    const result = await mcpConnectionService.list(session.user.id);
    const robinhoodDetail = await listRobinhoodConnectionTools(session.user.id);
    // A2A agent connections are a separate protocol domain (§15.1): aggregate
    // counts never merge with MCP tool counts.
    const a2aAgents = await a2aConnectionService.list(session.user.id).catch(() => ({ attention: { needsReview: 0, authRequired: 0, unhealthy: 0, ready: 0 } }));
    const usage = await summarizeConnectionUsage(session.user.id).catch((error: unknown) => {
      log.warn({ err: error, userId: session.user.id }, "connection usage unavailable; rendering connections");
      return [];
    });
    const attention = { ...result.attention };
    const robinhood = robinhoodDetail?.connection;
    if (robinhood?.status === "needs_review") attention.needsReview += 1;
    if (robinhood?.status === "refresh_required") attention.refreshRequired += 1;
    if (robinhood?.status === "setup_expired") attention.setupExpired += 1;
    if (robinhood?.status === "unhealthy" || robinhood?.status === "error") {
      attention.unhealthy += 1;
    }
    const robinhoodReviewedReadNames = Object.entries(reviewedRobinhoodMcpTools)
      .filter(([, policy]) => policy.risk === "read" && policy.exposeToAgent)
      .map(([name]) => name);
    return Response.json(
      {
        ...result,
        catalog: result.catalog.map((entry) =>
          entry.key === "robinhood_trading"
            ? {
                ...entry,
                configured: Boolean(robinhoodDetail),
                // Static policy metadata: how many Robinhood read tools Archer's
                // reviewed registry supports. Never presented as live discovery.
                allowedTools: robinhoodReviewedReadNames,
                policyReviewedReadToolCount: robinhoodReviewedReadNames.length,
              }
            : entry,
        ),
        attention,
        agents: a2aAgents.attention,
        robinhood: robinhoodDetail ? { ...robinhoodDetail.connection, tools: robinhoodDetail.tools } : null,
        usage: Object.fromEntries(usage.map((entry) => [entry.connectionId, entry])),
      },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (error) {
    return apiError(error, { route: "/api/connections" });
  }
}

export async function POST(request: Request) {
  try {
    const session = await requireRecentAuthentication(request);
    await consumeOrThrow(mcpConnectionMutationLimiter, `mcp:${session.user.id}`);
    const result = await mcpConnectionService.createCustom(session.user.id, await request.json());
    return Response.json(result, { status: 201, headers: { "cache-control": "no-store" } });
  } catch (error) {
    return apiError(error, { route: "/api/connections" });
  }
}
