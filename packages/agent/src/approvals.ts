import { isStepCount } from "ai";

/**
 * Approval transport helpers (§11.4, §11.5). The agent stops when a
 * state-changing intent has reached a DURABLE awaiting-approval/approved
 * state (as reported by the application tool's persisted result) — never
 * merely because a propose tool was called. If the proposal call itself
 * returns an error, the loop continues so the model can recover from quote
 * expiry, malformed proposals, policy rejection or a missing wallet in the
 * same run.
 */

const PROPOSE_TRADE_TOOL = "proposeTradeIntent" as const;
const PROPOSE_CANCEL_TOOL = "proposeCancelIntent" as const;
export const PROPOSE_CHAIN_TOOL = "proposeChainAction" as const;

function outputReachedDurableApproval(output: unknown): boolean {
  if (!output || typeof output !== "object") return false;
  const status = (output as Record<string, unknown>)["status"];
  return status === "awaiting_approval" || status === "approved";
}

export function stopWhenAwaitingApproval() {
  return (options: { steps: readonly unknown[] }) => {
    const steps = options.steps ?? [];
    const latest = steps[steps.length - 1] as
      | { toolResults?: Array<{ toolName?: string; output?: unknown }> }
      | undefined;
    const results = latest?.toolResults ?? [];
    for (const result of results) {
      const name = result.toolName ?? "";
      if (
        (name === PROPOSE_TRADE_TOOL || name === PROPOSE_CANCEL_TOOL || name === PROPOSE_CHAIN_TOOL) &&
        outputReachedDurableApproval(result.output)
      ) {
        return true;
      }
    }
    return false;
  };
}

/** Maximum interactive steps (§9.3). */
export function maxInteractiveSteps(steps = 16) {
  return isStepCount(steps);
}
