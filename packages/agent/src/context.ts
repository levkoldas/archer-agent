/**
 * The fixed agent definition (§9). There is exactly one agent in source code;
 * each authenticated request constructs a fresh run-scoped instance with
 * user-specific context (§9.1).
 */
import { z } from "zod";
import type { analysisReferenceSchema } from "@robinhood-agent/shared";
import { MCP_LIMITS } from "@robinhood-agent/config";

/**
 * Whether Robinhood data is usable during this specific agent run (§4).
 *
 * A persisted Robinhood connection row is durable configuration, not run-time
 * capability. `available` requires a successfully initialized run-scoped
 * Robinhood MCP session for the current request; nothing else proves that
 * current Robinhood data can be retrieved (§2.4, §5).
 */
export type RobinhoodDataAvailability = "available" | "not_connected" | "temporarily_unavailable";

/**
 * Independent Robinhood Chain availability (§36.1). The availability of
 * managed-RPC-dependent reads (wallet balances, arbitrary contract reads,
 * network state) is separate from the brokerage plane and from the
 * server-backed Stock Token market-data plane: managed RPC availability
 * reflects only `hasManagedRpc()`, and a failed managed RPC never disables
 * worker-backed Stock Token RHJ/Dexscreener market data.
 */
export type ChainRpcReadAvailability = "available" | "temporarily_unavailable";

export type ChainExecutionAvailability =
  "no_execution_wallet" | "wallet_signature_required" | "delegated" | "temporarily_unavailable";

export const connectedSourceSummarySchema = z.object({
  label: z.string().min(1).max(64),
  type: z.string().min(1).max(64),
  approvedReadCount: z.number().int().nonnegative().max(MCP_LIMITS.toolsPerRunCeiling),
  status: z.enum(["available", "unavailable"]),
});
export type ConnectedSourceSummary = z.infer<typeof connectedSourceSummarySchema>;

/** §9.1 runtime context for one agent run. */
export type AgentRuntimeContext = {
  userId: string;
  sessionId: string;
  conversationId: string;
  runId: string;
  timezone: string;
  tradingPolicy: unknown;
  robinhoodDataAvailability: RobinhoodDataAvailability;
  connectedSources: ConnectedSourceSummary[];
  /** Managed-RPC-dependent Robinhood Chain read availability (§36.1). */
  chainRpcReadAvailability?: ChainRpcReadAvailability;
  /** Independent Robinhood Chain execution availability (§36.1). */
  chainExecutionAvailability?: ChainExecutionAvailability;
  /** SIWE-verified wallet selected by the application for this run. */
  chainWalletAddress?: string;
  resolvedModel: string;
  /**
   * Rolling conversation summary (server-computed) covering history strictly
   * before the messages supplied to the model (§11). When present, the model
   * context is summary + unsummarized suffix; the summarizer text is untrusted
   * data and is labeled as such in the instructions.
   */
  conversationSummary?: string;
  tokenAnalysisReference?: z.infer<typeof analysisReferenceSchema>;
};

