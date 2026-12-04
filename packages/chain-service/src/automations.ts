import { db, resolveRhjStockTokenBySymbol, STOCK_TOKEN_CHAIN_ID } from "@robinhood-agent/db";
import { Decimal } from "decimal.js";
import {
  claimAutomationEvaluation, findAutomationEvaluationSlot, finishAutomationEvaluation, isChainAutomationDefinition,
  readAutomationPrice, recordAutomationObservation,
  type AutomationEvaluationOutcome, type ChainAutomationDefinition,
} from "@robinhood-agent/automations";
import { DomainError, RhjPriceInitializing, ValidationFailed } from "@robinhood-agent/shared";
import { getCachedStockTokenRhjPrice, buildStockTokenReferencePrice } from "./stock-token-rhj-prices.js";

export async function evaluateChainAutomation(automationId: string, tick: Date, mayRetry: boolean): Promise<AutomationEvaluationOutcome> {
  const slot = await findAutomationEvaluationSlot(automationId, tick, "chain");
  if (!slot || !isChainAutomationDefinition(slot.definition)) return { status: "skipped" };
  const definition = slot.definition;
  const observation = definition.type === "chain_price_condition"
    ? await readAutomationPrice(() => observeChainPrice(definition), definition, mayRetry)
    : null;
  if (observation?.type === "outcome") return recordAutomationObservation(slot, observation.outcome);
  const claim = await claimAutomationEvaluation(slot);
  if (!claim) return { status: "skipped" };
  const result: AutomationEvaluationOutcome = {
    status: "skipped",
    observedValue: observation?.observedValue ?? null,
    error: "Delegated wallet execution is unavailable.",
  };
  return (await db.transaction((tx) => finishAutomationEvaluation(tx, claim, result))) ? result : { status: "skipped" };
}

/**
 * Evaluate a chain price condition against the Robinhood RHJ reference price
 * (§46). The symbol must resolve as a canonical RHJ Stock Token, and the
 * cached reference must provide a healthy, fresh midpoint × multiplier.
 * Unsupported symbols and halted prices never trigger an action.
 */
async function observeChainPrice(
  definition: Extract<ChainAutomationDefinition, { type: "chain_price_condition" }>,
): Promise<Decimal> {
  const token = await resolveRhjStockTokenBySymbol(STOCK_TOKEN_CHAIN_ID, definition.symbol);
  if (!token) throw new ValidationFailed("Unsupported Robinhood Stock Token price source");
  const snapshot = await getCachedStockTokenRhjPrice(STOCK_TOKEN_CHAIN_ID, token.symbol);
  if (!snapshot) throw new RhjPriceInitializing();
  const reference = buildStockTokenReferencePrice(snapshot, new Date());
  if (reference.health !== "healthy" || reference.tokenEquivalent.midUsd === null) {
    const halted = reference.health === "halted";
    throw new DomainError("rhj_reference_not_healthy", halted ? "RHJ reference price is halted" : "RHJ reference midpoint is unavailable", halted ? 409 : 503);
  }
  return new Decimal(reference.tokenEquivalent.midUsd);
}

