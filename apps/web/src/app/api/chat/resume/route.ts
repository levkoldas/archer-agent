import { buildTokenAnalysisTools } from "@/lib/token-analysis-tools";
import { tokenAnalysisServices } from "@robinhood-agent/chain-service";
import { createHash, randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { consumeStream, createAgentUIStreamResponse, tool, type ToolSet } from "ai";
import { after } from "next/server";
import { z } from "zod";
import {
  buildInstructions,
  createRobinhoodAgent,
  languageModelForSelection,
  brokerageConnectionStatusTool,
} from "@robinhood-agent/agent";
import type { ChainRpcReadAvailability, RobinhoodDataAvailability } from "@robinhood-agent/agent";
import { getEnv, loadProviderFile } from "@robinhood-agent/config";
import {
  claimResumeGeneration,
  finalizeGeneration,
  loadConversationContext,
  type GenerationRun,
} from "@robinhood-agent/conversations";
import { db, schema } from "@robinhood-agent/db";
import { createLogger } from "@robinhood-agent/logging";
import {
  createMcpRunContext,
  listRunSnapshots,
  mergeToolSetsOrThrow,
  type McpRunContext,
} from "@robinhood-agent/mcp";
import {
  createRobinhoodMcpSession,
  getRobinhoodConnection,
  robinhoodConnectionAuthFingerprint,
  type RobinhoodMcpSession,
} from "@robinhood-agent/robinhood";
import { robinhoodChainNetwork } from "@robinhood-agent/robinhood-chain/networks";
import { listPendingApprovals } from "@robinhood-agent/trade-service";
import { ApiConflictError, apiError, parseJsonRequest } from "@/lib/api-errors";
import { resolveAgentChainContext } from "@/lib/agent-chain-context";
import { AUTHENTICATED_CHAT_REQUEST_MAX_BYTES, chatUserMessage, resumeChatRequestSchema } from "@/lib/chat-request";
import { finishChatRun } from "@/lib/chat-run-state";
import { buildChainApplicationTools, buildChainRpcReadTools, type ChainToolContext } from "@/lib/chain-tools";
import { hasManagedRpc } from "@/lib/chain";
import { chainProposalRequirements } from "@/lib/chain-action-request";
import { agentRequestLimiter, consumeOrThrow } from "@/lib/rate-limit";
import { requireSession } from "@/lib/session";
import { buildStockTokenMarketTools } from "@/lib/stock-token-market-tools";
import { buildEquityResearchTools } from "@/lib/equity-research-tools";
import { buildCompleteToolGroups } from "@/lib/tool-groups";

const log = createLogger({ component: "agent-chat-resume" });
export const runtime = "nodejs";
export const maxDuration = 120;

/**
 * Resume an approved run (§9.4, §11.4 step 12). The original provider/model is
 * pinned on the run; a side-effecting run is never silently moved to another
 * provider (§8.3). The claim CAS and the continuation-input persistence share
 * one conversation-locked transaction (the same serialization boundary as a
 * fresh submission), so a failed claim never leaves a phantom live run and a
 * failed persistence rolls the claim back (§4.20, §4.21).
 */
export async function POST(request: Request) {
  let ownedRun: GenerationRun | undefined;
  let mcpContextPromise: Promise<McpRunContext> | undefined;
  let mcpSession: RobinhoodMcpSession | undefined;
  let mcpCleanup: Promise<unknown> | undefined;
  const closeMcp = () => {
    request.signal.removeEventListener("abort", closeMcpOnAbort);
    return mcpCleanup ??= Promise.allSettled([
      ...(mcpSession ? [mcpSession.client.close()] : []),
      ...(mcpContextPromise ? [mcpContextPromise.then((context) => context.close())] : []),
    ]);
  };
  const closeMcpOnAbort = () => void closeMcp();
  try {
    const session = await requireSession(request);
    await consumeOrThrow(agentRequestLimiter, `chat:${session.user.id}`);
    const body = await parseJsonRequest(request, resumeChatRequestSchema, {
      maxBytes: AUTHENTICATED_CHAT_REQUEST_MAX_BYTES,
    });
    const [previous] = await db
      .select()
      .from(schema.agentRun)
      .where(and(eq(schema.agentRun.id, body.runId), eq(schema.agentRun.userId, session.user.id)))
      .limit(1);
    if (!previous?.modelPinned) throw new ApiConflictError("agent_run_not_resumable");
    if (previous.conversationId !== body.id) throw new ApiConflictError("agent_run_conversation_mismatch");
    if (previous.status !== "completed" && previous.status !== "awaiting_approval") {
      throw new ApiConflictError(previous.status === "running" ? "agent_run_busy" : "agent_run_not_resumable");
    }
    const { resolved, model } = languageModelForSelection(
      {
        providerId: previous.providerId,
        modelAlias: previous.modelId,
        upstreamModelId: previous.providerConfigVersion,
      },
      loadProviderFile(),
      { toolCalling: true },
    );
    request.signal.throwIfAborted();
    const run = await claimResumeGeneration({
      userId: session.user.id,
      conversationId: body.id,
      runId: previous.id,
      expectedStatus: previous.status,
      expectedStartedAt: previous.startedAt,
      incoming: chatUserMessage(body.message),
      abortSignal: request.signal,
    });
    if (!run) throw new ApiConflictError("agent_run_not_resumable");
    ownedRun = run;
    request.signal.throwIfAborted();
    const chainNetwork = robinhoodChainNetwork();
    mcpContextPromise = createMcpRunContext({
      userId: session.user.id,
      runId: run.id,
      abortSignal: request.signal,
    });
    const [contextResult, mcpContext, runSnapshots, connection, chainContext] = await Promise.all([
      loadConversationContext(session.user.id, body.id),
      mcpContextPromise,
      listRunSnapshots(run.id),
      getRobinhoodConnection(session.user.id),
      resolveAgentChainContext(session.user.id, chainNetwork.id),
    ]);
    request.signal.throwIfAborted();
    const { messages: persistedMessages, summaryText } = contextResult;
    const chainProposal = chainProposalRequirements(persistedMessages);

    const robinhoodSnapshot = runSnapshots.find((snapshot) => snapshot.driver === "robinhood");
    const robinhoodSnapshotTools = z
      .array(z.object({ name: z.string(), approvedFingerprint: z.string().length(64) }))
      .safeParse(robinhoodSnapshot?.approvedToolsSnapshot);

    let robinhoodDataAvailability: RobinhoodDataAvailability = "not_connected";
    const configuredEndpointHash = robinhoodSnapshot
      ? createHash("sha256").update(new URL(getEnv().ROBINHOOD_MCP_URL).href).digest("hex")
      : undefined;
    function matchesSnapshot(candidate: typeof connection): boolean {
      if (!robinhoodSnapshot || robinhoodSnapshot.statusSnapshot !== "connected" ||
        candidate?.status !== "connected" || !candidate.enabled) return false;
      return robinhoodSnapshot.sourceConnectionId === candidate.id &&
        robinhoodSnapshot.endpointOriginSnapshot === candidate.endpointOrigin &&
        robinhoodSnapshot.endpointUrlHashSnapshot === configuredEndpointHash &&
        robinhoodSnapshot.endpointPathHashSnapshot === candidate.endpointPathHash &&
        robinhoodSnapshot.catalogRevisionSnapshot === candidate.catalogRevision &&
        robinhoodSnapshot.configurationRevisionSnapshot === candidate.configurationRevision &&
        robinhoodSnapshot.discoveryFingerprintSnapshot === candidate.discoveryFingerprint &&
        robinhoodSnapshot.authFingerprintSnapshot === robinhoodConnectionAuthFingerprint(candidate);
    }
    if (robinhoodSnapshotTools.success && matchesSnapshot(connection)) {
      try {
        const restored = await createRobinhoodMcpSession(session.user.id, { approvedReadTools: robinhoodSnapshotTools.data });
        if (!matchesSnapshot(restored.connection)) {
          await restored.client.close();
          throw new Error("Robinhood connection changed during resume initialization");
        }
        mcpSession = restored;
        robinhoodDataAvailability = "available";
      } catch (error) {
        request.signal.throwIfAborted();
        robinhoodDataAvailability = "temporarily_unavailable";
        log.warn({ err: error, userId: session.user.id, runId: run.id }, "Robinhood MCP unavailable during resume");
      }
    } else if (robinhoodSnapshot) {
      robinhoodDataAvailability = "temporarily_unavailable";
    }
    request.signal.addEventListener("abort", closeMcpOnAbort, { once: true });
    request.signal.throwIfAborted();

    const applicationTools = {
      brokerageConnectionStatus: brokerageConnectionStatusTool(robinhoodDataAvailability),
      listPendingApprovals: tool({
        description: "List trade intents that await explicit approval.",
        inputSchema: z.object({}),
        execute: () =>
          listPendingApprovals(session.user.id).then((rows) =>
            rows.map((row) => ({ symbol: row.symbol, side: row.side, assetClass: row.assetClass })),
          ),
      }),
    } satisfies ToolSet;

    // Robinhood Chain plane (§37): independent of the brokerage MCP and
    // restored on resume so in-flight chain proposals stay actionable.
    // Server-backed Stock Token market data is composed unconditionally and
    // never depends on managed RPC, so normal and resumed runs expose the
    // same Stock Token market plane (§43).
    const chainRpcReadAvailability: ChainRpcReadAvailability = hasManagedRpc()
      ? "available"
      : "temporarily_unavailable";
    const chainExecutionAvailability = chainContext.availability;
    const chainToolContext: ChainToolContext = {
      userId: session.user.id,
      chainRpcReadAvailability,
      chainExecutionAvailability,
      ...(chainContext.walletAddress ? { walletAddress: chainContext.walletAddress } : {}),
    };
    const chainRpcReadTools = chainRpcReadAvailability === "available" ? buildChainRpcReadTools(chainToolContext) : {};
    const stockTokenMarketTools = buildStockTokenMarketTools();
    const tokenAnalysisTools = buildTokenAnalysisTools(session.user.id);
    const authorizedAnalysis = body.analysisReference ? await tokenAnalysisServices().reads.summary(session.user.id, body.analysisReference.analysisId, body.analysisReference.revision) : null;
    const equityResearchTools = buildEquityResearchTools({
      userId: session.user.id,
      modelSelection: {
        providerId: resolved.providerId,
        modelAlias: resolved.modelAlias,
        upstreamModelId: resolved.model.upstreamModelId,
      },
    });
    const chainApplicationTools = buildChainApplicationTools(chainToolContext);

    // Same Chain-first tool-group routing as the primary chat route (§9.3):
    // chain tools are first-class and brokerage groups only contain tools
    // present in this run (i.e. only when an MCP session was established).
    const tools = mergeToolSetsOrThrow(
      (mcpSession?.readTools ?? {}) as ToolSet,
      mcpContext.tools,
      chainRpcReadTools,
      stockTokenMarketTools,
      tokenAnalysisTools,
      equityResearchTools,
      chainApplicationTools,
      applicationTools,
    );
    const groupTools = buildCompleteToolGroups(tools);
    const { onAgentEnd, onStreamEnd } = finishChatRun(
      run,
      request.signal,
      mcpContext.registry,
      ...(mcpSession ? [mcpSession.registry] : []),
    );

    const agent = createRobinhoodAgent({
      model,
      tools,
      groupTools,
      forceChainProposalOnFirstStep: chainProposal.forceFirstStep,
      forceChainProposalAfterQuote: chainProposal.forceAfterQuote,
      instructions: buildInstructions({
        ...(authorizedAnalysis?.revision ? { tokenAnalysisReference: { analysisId: authorizedAnalysis.analysisId, revision: authorizedAnalysis.revision } } : {}),
        userId: session.user.id,
        sessionId: session.session.id,
        conversationId: body.id,
        runId: run.id,
        timezone: "UTC",
        tradingPolicy: {},
        robinhoodDataAvailability,
        connectedSources: mcpContext.connectedSources.map((source) => ({
          label: source.label,
          type: source.type,
          approvedReadCount: source.toolLabels.length,
          status: source.status,
        })),
        chainRpcReadAvailability,
        chainExecutionAvailability,
        ...(chainContext.walletAddress ? { chainWalletAddress: chainContext.walletAddress } : {}),
        ...(summaryText ? { conversationSummary: summaryText } : {}),
        resolvedModel: `${run.providerId}:${run.modelId}`,
      }),
      pinned: run.modelPinned,
      onEnd: onAgentEnd,
    });

    request.signal.throwIfAborted();
    return await createAgentUIStreamResponse({
      agent,
      uiMessages: persistedMessages,
      abortSignal: request.signal,
      // AI SDK 7 does not assign a server-side response message id unless a
      // generator is provided. Without this, the stream renders in useChat,
      // but the server-side onEnd snapshot has id "" and durable assistant
      // persistence rejects it. Always make the streamed id the database id.
      generateMessageId: randomUUID,
      consumeSseStream: ({ stream }) => {
        const drained = consumeStream({ stream, onError: (error) => { throw error; } })
          .catch(async (error: unknown) => {
            log.error({ err: error, runId: run.id }, "resumed agent response stream disrupted");
            await finalizeGeneration(run, request.signal.aborted ? { status: "aborted" } : {
              status: "failed",
              errorCode: "provider_stream_failed",
              errorSummary: error instanceof Error ? error.message.slice(0, 500) : "Agent response stream failed",
            });
          })
          .catch((error: unknown) => log.error({ err: error, runId: run.id }, "resumed stream failure persistence failed"))
          .finally(closeMcp);
        after(() => drained);
      },
      onError: () => "The model provider could not process this request.",
      onEnd: onStreamEnd,
    });
  } catch (error) {
    try {
      if (ownedRun) {
        await finalizeGeneration(ownedRun, request.signal.aborted ? { status: "aborted" } : {
          status: "failed",
          errorCode: "resume_failed",
          errorSummary: error instanceof Error ? error.message.slice(0, 500) : "Agent resume failed",
        });
      }
    } catch (persistenceError) {
      log.error({ err: persistenceError, runId: ownedRun?.id }, "agent resume failure persistence failed");
    } finally {
      await closeMcp();
    }
    return apiError(error, { route: "/api/chat/resume" });
  }
}
