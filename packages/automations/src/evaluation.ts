import { Decimal } from "decimal.js";
import { getCryptoQuotes, getEquityQuotes } from "@robinhood-agent/robinhood";
import { DomainError } from "@robinhood-agent/shared";
import { createLogger } from "@robinhood-agent/logging";
import type { PriceConditionDefinition } from "./definitions.js";
import type { AutomationObservationOutcome } from "./evaluation-driver.js";

const log = createLogger({ component: "automation-observation" });

export function isBrokerageUnavailable(error: unknown): boolean {
  return error instanceof DomainError && (error.code === "robinhood_disconnected" || error.code === "robinhood_authorization_expired");
}

/** Retries are only available before a run claims authority to trigger an effect. */
export async function readAutomationPrice(
  read: () => Promise<Decimal>,
  condition: { comparator: "gte" | "lte"; threshold: string },
  mayRetry: boolean,
): Promise<{ type: "met"; observedValue: string } | { type: "outcome"; outcome: AutomationObservationOutcome }> {
  try {
    const value = await read();
    if (!value.isFinite() || !value.gt(0) || value.toDecimalPlaces(8).gte("1000000000000")) {
      throw new Error("Invalid automation price observation");
    }
    const observedValue = value.toFixed(8);
    const met = condition.comparator === "gte" ? value.gte(condition.threshold) : value.lte(condition.threshold);
    return met ? { type: "met", observedValue } : { type: "outcome", outcome: { status: "skipped", observedValue } };
  } catch (error) {
    const status = error instanceof DomainError ? error.httpStatus
      : error instanceof Error && "status" in error && typeof error.status === "number" ? error.status : undefined;
    if (mayRetry && (status === undefined || status === 408 || status === 429 || status >= 500)) throw error;
    const unavailable = isBrokerageUnavailable(error);
    if (!unavailable) log.warn({ err: error }, "automation price observation failed");
    return {
      type: "outcome",
      outcome: { status: unavailable ? "skipped" : "failed", error: error instanceof Error ? error.message : String(error) },
    };
  }
}

/** Observe the supported price source; never substitute an underlying equity for an option. */
export async function observeQuote(userId: string, definition: PriceConditionDefinition): Promise<Decimal> {
  const { action, symbol } = definition;
  let price: string | null | undefined;
  if (action.assetClass === "equity") {
    const [quote] = await getEquityQuotes(userId, [symbol.toUpperCase()], undefined, "strict");
    price = quote?.last_trade_price ?? quote?.last_non_reg_trade_price ?? quote?.bid_price ?? quote?.ask_price;
  } else if (action.assetClass === "crypto") {
    const id = action.currencyPairId.toLowerCase();
    const quotes = await getCryptoQuotes(userId, [id]);
    const quote = quotes.find((item) => item.id.toLowerCase() === id);
    price = quote?.last_trade_price ?? quote?.mark_price ?? quote?.bid_price ?? quote?.ask_price;
  } else {
    throw new Error("Option quotes cannot trigger automations");
  }
  if (!price) throw new Error(`No quote available for ${symbol}`);
  return new Decimal(price);
}
