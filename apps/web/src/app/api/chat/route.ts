import { buildTokenAnalysisTools } from "@/lib/token-analysis-tools";
import { tokenAnalysisServices } from "@robinhood-agent/chain-service";
import { randomUUID } from "node:crypto";
import { after } from "next/server";
import { consumeStream, createAgentUIStreamResponse, tool, type ToolSet } from "ai";
import { z } from "zod";
import {
  buildInstructions,
  createRobinhoodAgent,
  languageModelForConfigured,
  brokerageConnectionStatusTool,
} from "@robinhood-agent/agent";
import type { ChainRpcReadAvailability, RobinhoodDataAvailability } from "@robinhood-agent/agent";
import { DEFAULT_ROBINHOOD_MCP_URL, loadProviderFile } from "@robinhood-agent/config";
import {
  finalizeGeneration,
  loadConversationContext,
  persistIncomingUserMessage,
  type GenerationRun,
} from "@robinhood-agent/conversations";
import { createLogger } from "@robinhood-agent/logging";
import {
  createMcpRunContext,
  mergeToolSetsOrThrow,
  recordRobinhoodRunSnapshot,
  type McpRunContext,
} from "@robinhood-agent/mcp";
import {
  createRobinhoodMcpSession,
  getRobinhoodConnection,
  robinhoodConnectionAuthFingerprint,
  type RobinhoodMcpSession,
} from "@robinhood-agent/robinhood";
import { robinhoodChainNetwork } from "@robinhood-agent/robinhood-chain/networks";
import {
  createTradeIntent,
  listPendingApprovals,
  previewTradeIntent,
  proposeCancelIntent,
} from "@robinhood-agent/trade-service";
import { tradeIntentInputSchema } from "@robinhood-agent/trading";
import { apiError, parseJsonRequest } from "@/lib/api-errors";
import { isArcherHolder } from "@/lib/archer-status";
import { resolveAgentChainContext } from "@/lib/agent-chain-context";
import { AUTHENTICATED_CHAT_REQUEST_MAX_BYTES, boundedModelOutput, chatRequestSchema, chatUserMessage } from "@/lib/chat-request";
import { finishChatRun } from "@/lib/chat-run-state";
import { buildChainApplicationTools, buildChainRpcReadTools, type ChainToolContext } from "@/lib/chain-tools";
import { hasManagedRpc } from "@/lib/chain";
import { chainProposalRequirements } from "@/lib/chain-action-request";
import { agentRequestLimiter, consumeOrThrow, holderAgentRequestLimiter } from "@/lib/rate-limit";
import { requireSession } from "@/lib/session";
import { buildStockTokenMarketTools } from "@/lib/stock-token-market-tools";
import { buildEquityResearchTools } from "@/lib/equity-research-tools";
import { buildCompleteToolGroups } from "@/lib/tool-groups";
import { assembleA2aDelegationTools } from "@robinhood-agent/a2a/internal";

const log = createLogger({ component: "agent-chat" });
export const runtime = "nodejs";
export const maxDuration = 120;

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
    // Independent pre-stream work runs in parallel: body parsing and holder-tier
    // resolution (for the rate limiter) are not ordered relative to each other,
    // so serialize only what must be ordered. Model configuration is a
    // synchronous registry lookup and needs no parallelization.
    const [body, holder] = await Promise.all([
      parseJsonRequest(request, chatRequestSchema, {
        maxBytes: AUTHENTICATED_CHAT_REQUEST_MAX_BYTES,
      }),
      isArcherHolder(session.user.id),
    ]);
    const { resolved, model } = languageModelForConfigured(loadProviderFile(), { toolCalling: true });
    await consumeOrThrow(
      holder ? holderAgentRequestLimiter : agentRequestLimiter,
      holder ? `holder-chat:${session.user.id}` : `chat:${session.user.id}`,
    );
    const incoming = chatUserMessage(body.message);
    request.signal.throwIfAborted();
    const { run } = await persistIncomingUserMessage(session.user.id, body.id, incoming, {
      ...(body.replaceFromMessageId ? { replaceFromMessageId: body.replaceFromMessageId } : {}),
      generationLease: true,
      abortSignal: request.signal,
      createRun: {
        providerId: resolved.providerId,
        modelId: resolved.modelAlias,
        providerConfigVersion: resolved.model.upstreamModelId,
      },
    });
    if (!run) throw new Error("Unable to create agent run");
    ownedRun = run;
    request.signal.throwIfAborted();
    const chainNetwork = robinhoodChainNetwork();
    mcpContextPromise = createMcpRunContext({
      userId: session.user.id,
      runId: run.id,
      abortSignal: request.signal,
    });
    const [contextResult, mcpContext, connection, chainContext] = await Promise.all([
      loadConversationContext(session.user.id, body.id),
      mcpContextPromise,
      getRobinhoodConnection(session.user.id),
      resolveAgentChainContext(session.user.id, chainNetwork.id),
    ]);
    request.signal.throwIfAborted();
    const { messages: persistedMessages, summaryText } = contextResult;
    const chainProposal = chainProposalRequirements(persistedMessages);

    let robinhoodDataAvailability: RobinhoodDataAvailability = "not_connected";

    if (connection?.status === "connected" && connection.enabled) {
      try {
        mcpSession = await createRobinhoodMcpSession(session.user.id);
        const sessionConnection = mcpSession.connection;
        const establishedConnection = await getRobinhoodConnection(session.user.id);
        if (
          !establishedConnection?.enabled || establishedConnection.status !== "connected" ||
          establishedConnection.id !== sessionConnection.id ||
          establishedConnection.configurationRevision !== sessionConnection.configurationRevision ||
          robinhoodConnectionAuthFingerprint(establishedConnection) !== robinhoodConnectionAuthFingerprint(sessionConnection)
        ) throw new Error("Robinhood connection changed during initialization");
        await recordRobinhoodRunSnapshot({
          runId: run.id,
          connectionId: establishedConnection.id,
          label: "Robinhood Trading",
          endpointOrigin: establishedConnection.endpointOrigin ?? new URL(DEFAULT_ROBINHOOD_MCP_URL).origin,
          endpointPathHash: establishedConnection.endpointPathHash ?? "undiscovered",
          authFingerprint: robinhoodConnectionAuthFingerprint(establishedConnection),
          catalogRevision: establishedConnection.catalogRevision ?? "robinhood-trading-v1",
          configurationRevision: establishedConnection.configurationRevision,
          discoveryFingerprint: establishedConnection.discoveryFingerprint ?? "undiscovered",
          serverName: establishedConnection.serverName,
          serverVersion: establishedConnection.serverVersion,
          protocolVersion: establishedConnection.protocolVersion,
          approvedTools: mcpSession.approvedReadTools.map((tool) => ({ ...tool, risk: "read" })),
        });
        robinhoodDataAvailability = "available";
      } catch (error) {
        await mcpSession?.client.close().catch(() => undefined);
        mcpSession = undefined;
        request.signal.throwIfAborted();
        robinhoodDataAvailability = "temporarily_unavailable";
        log.warn({ err: error, userId: session.user.id, runId: run.id }, "Robinhood MCP unavailable for agent run");
        const unavailableConnection = await getRobinhoodConnection(session.user.id);
        if (unavailableConnection) {
          await recordRobinhoodRunSnapshot({
            runId: run.id,
            connectionId: unavailableConnection.id,
            label: "Robinhood Trading",
            endpointOrigin: unavailableConnection.endpointOrigin ?? new URL(DEFAULT_ROBINHOOD_MCP_URL).origin,
            endpointPathHash: unavailableConnection.endpointPathHash ?? "undiscovered",
            authFingerprint: robinhoodConnectionAuthFingerprint(unavailableConnection),
            catalogRevision: unavailableConnection.catalogRevision ?? "robinhood-trading-v1",
            configurationRevision: unavailableConnection.configurationRevision,
            discoveryFingerprint: unavailableConnection.discoveryFingerprint ?? "undiscovered",
            serverName: unavailableConnection.serverName,
            serverVersion: unavailableConnection.serverVersion,
            protocolVersion: unavailableConnection.protocolVersion,
            approvedTools: [],
            status: "mcp_server_unavailable",
          }).catch(() => undefined);
        }
      }
    }
    request.signal.addEventListener("abort", closeMcpOnAbort, { once: true });
    request.signal.throwIfAborted();

    // Robinhood Chain plane (§36.1, §37): independent of the brokerage MCP.
    // Managed-RPC-dependent reads are available when an RPC is configured;
    // server-backed Stock Token market data is composed unconditionally and
    // never depends on managed RPC. Execution availability is derived from
    // connected execution accounts. A brokerage connection is never required
    // for the chain plane.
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

    const applicationTools = {
      brokerageConnectionStatus: brokerageConnectionStatusTool(robinhoodDataAvailability),
      listPendingApprovals: tool({
        description:
          "List the user's trade intents that currently await explicit approval. Use this when the user asks what needs their approval.",
        inputSchema: z.object({}),
        execute: () =>
          listPendingApprovals(session.user.id).then((rows) =>
            rows.map((row) => ({
              symbol: row.symbol,
              assetClass: row.assetClass,
              side: row.side,
              orderType: row.orderType,
              expiresAt: row.previewExpiresAt?.toISOString() ?? null,
            })),
          ),
      }),
      // Robinhood-backed trade preview/proposal is exposed only when a
      // run-scoped brokerage MCP session was successfully established. A
      // persisted "connected" row alone is not current capability; when the
      // MCP session is absent, no brokerage trading tool reaches the model.
      ...(mcpSession
        ? {
            proposeTradeIntent: tool({
              description:
                "Create and deterministically review a concrete trade instruction. This never places an order. The persisted Robinhood review becomes an immutable approval-bound preview; approval happens through the application's approval transport.",
              inputSchema: tradeIntentInputSchema,
              execute: async (input) => {
                const intent = await createTradeIntent(
                  session.user.id,
                  input,
                  {
                    source: "chat",
                    runId: run.id,
                    conversationId: body.id,
                  },
                  mcpSession,
                );
                const previewed = await previewTradeIntent(session.user.id, intent.id, mcpSession);
                return {
                  intentId: intent.id,
                  status: previewed.status,
                  symbol: previewed.symbol,
                  side: previewed.side,
                  assetClass: previewed.assetClass,
                  orderType: previewed.orderType,
                  expiresAt: previewed.previewExpiresAt?.toISOString() ?? null,
                  preview: previewed.previewPayload,
                  message:
                    previewed.status === "awaiting_approval"
                      ? "The trade is ready for the user's approval in the review card. It has not been submitted."
                      : previewed.status === "policy_denied"
                        ? "The trade is blocked by the user's trading controls."
                        : "The trade could not be prepared for approval.",
                };
              },
              // The full Robinhood preview payload is persisted for the UI;
              // the model only needs a bounded digest in its context window.
              toModelOutput: ({ output }) => boundedModelOutput(output),
            }),
            // Application-owned cancellation proposal tool (§18): the model
            // supplies only the exact Robinhood order id + minimal identifiers;
            // existence, cancelability, observed order state, and the real
            // account number are revalidated and captured server-side.
            proposeCancelIntent: tool({
              description:
                "Propose cancelling an exact open Robinhood order by its Robinhood order id. This never cancels anything; the server reloads the order, verifies it still exists and is cancelable, and persists a cancellation approval for the user. Use only when the user explicitly asks to cancel a specific order they can identify.",
              inputSchema: z.object({
                robinhoodOrderId: z.string().min(1).max(200),
                assetClass: z.enum(["equity", "option", "crypto"]),
                symbol: z.string().trim().min(1).max(64),
              }),
              execute: async (input) =>
                proposeCancelIntent(
                  session.user.id,
                  input,
                  {
                    runId: run.id,
                    conversationId: body.id,
                  },
                  mcpSession,
                ),
            }),
          }
        : {}),
    } satisfies ToolSet;

    const readTools = (mcpSession?.readTools ?? {}) as ToolSet;
    // Reviewed A2A delegation tools (§16.4): snapshotted exact revisions into
    // agent_run_a2a_connections; runtime eligibility is rechecked at every
    // invocation (§15.9). Outbound delegation is native and always active.
    const a2aDelegation = await assembleA2aDelegationTools({ userId: session.user.id, runId: run.id });
    const tools = mergeToolSetsOrThrow(
      readTools,
      mcpContext.tools,
      chainRpcReadTools,
      stockTokenMarketTools,
      tokenAnalysisTools,
      equityResearchTools,
      chainApplicationTools,
      applicationTools,
      a2aDelegation.tools,
    );
    // Complete Chain-first tool-group registry (§9.3): chain tools are
    // first-class members of their groups and remain available regardless of
    // brokerage state; brokerage groups only contain tools present in this
    // run (i.e. only when an MCP session was established).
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
      instructions: buildInstructions({
        ...(authorizedAnalysis?.revision ? { tokenAnalysisReference: { analysisId: authorizedAnalysis.analysisId, revision: authorizedAnalysis.revision } } : {}),
        userId: session.user.id,
        sessionId: session.session.id,
        conversationId: body.id,
        runId: run.id,
        timezone: "UTC",
        tradingPolicy: { mode: "confirm_all" },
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
        resolvedModel: `${resolved.providerId}:${resolved.modelAlias}`,
      }),
      groupTools,
      forceChainProposalOnFirstStep: chainProposal.forceFirstStep,
      forceChainProposalAfterQuote: chainProposal.forceAfterQuote,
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
            log.error({ err: error, runId: run.id }, "agent response stream disrupted");
            await finalizeGeneration(run, request.signal.aborted ? { status: "aborted" } : {
              status: "failed",
              errorCode: "provider_stream_failed",
              errorSummary: error instanceof Error ? error.message.slice(0, 500) : "Agent response stream failed",
            });
          })
          .catch((error: unknown) => log.error({ err: error, runId: run.id }, "agent stream failure persistence failed"))
          .finally(closeMcp);
        after(() => drained);
      },
      onError: () => "The model provider could not process this request.",
      onEnd: onStreamEnd,
    });
  } catch (error) {
    log.error({ err: error, runId: ownedRun?.id }, "agent request failed");
    try {
      if (ownedRun) {
        await finalizeGeneration(ownedRun, request.signal.aborted ? { status: "aborted" } : {
          status: "failed",
          errorCode: "request_failed",
          errorSummary: error instanceof Error ? error.message.slice(0, 500) : "Agent request failed",
        });
      }
    } catch (persistenceError) {
      log.error({ err: persistenceError, runId: ownedRun?.id }, "agent request failure persistence failed");
    } finally {
      await closeMcp();
    }
    return apiError(error, { route: "/api/chat" });
  }
}
