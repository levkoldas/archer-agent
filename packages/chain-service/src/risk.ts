/**
 * Deterministic risk classification (§16.8). `riskClass` is derived from
 * server-side facts — never the model. It drives delegation permission,
 * step-up authentication, simulation freshness, confirmation UX, maximum
 * approval expiry, required finality and whether human approval is mandatory.
 */
import { Decimal } from "decimal.js";
import { UNLIMITED_ALLOWANCE, type ActionFacts } from "./facts.js";

export type ChainRiskClass = "low" | "medium" | "high" | "critical";

interface RiskClassificationOptions {
  /** Verified registry entry exists for the primary target. */
  targetVerified?: boolean;
  /** USD-equivalent value of the action when known (for thresholds). */
  estimatedUsd?: string;
  highValueThresholdUsd?: string;
}

/**
 * Classify an action's risk from its facts. High-risk actions may require
 * step-up and stronger finality.
 */
export function classifyActionRisk(
  facts: ActionFacts,
  options: RiskClassificationOptions = {},
): ChainRiskClass {
  const { targetVerified = false, estimatedUsd, highValueThresholdUsd } = options;

  // Contract deployment / token launch / perps leverage are inherently
  // critical unless provably scoped.
  if (facts.actionClass === "contract_deployment" || facts.actionClass === "token_launch") {
    return "critical";
  }
  if (facts.actionClass === "perpetuals") {
    return (facts.leverage ?? 0) > 1 ? "critical" : "high";
  }
  if (facts.allowanceChanges.some((change) => change.unlimited)) {
    return "critical";
  }
  // Unknown/unverified contracts: never silently trusted.
  if (facts.actionClass === "contract_call" && !targetVerified) {
    return "critical";
  }
  if (facts.actionClass === "contract_call") {
    return "high";
  }
  if (facts.actionClass === "bridge") {
    return "high";
  }
  if (facts.actionClass === "lending" || facts.actionClass === "borrowing") {
    return "high";
  }
  if (facts.actionClass === "liquidity") {
    return "medium";
  }
  if (estimatedUsd && highValueThresholdUsd) {
    try {
      if (new Decimal(estimatedUsd).gte(new Decimal(highValueThresholdUsd))) return "high";
    } catch {
      // non-numeric estimate: ignore
    }
  }
  if (facts.actionClass === "swap" && !targetVerified) {
    return "medium";
  }
  if (facts.actionClass === "transfer") {
    return "low";
  }
  if (facts.actionClass === "token_approval") {
    return "medium";
  }
  return "medium";
}

/** Required finality stage per risk class. */
export function requiredFinalityForRisk(riskClass: ChainRiskClass): "soft_confirmed" | "posted_to_l1" | "finalized" {
  switch (riskClass) {
    case "critical":
      return "finalized";
    case "high":
      return "posted_to_l1";
    default:
      return "soft_confirmed";
  }
}

export { UNLIMITED_ALLOWANCE };
