/**
 * Eligibility gating (§18, §28.2). Stock Token acquisition/trading and
 * perpetual execution require eligibility beyond wallet connectivity. Default
 * mutation behavior when eligibility is unverified is DENY. Eligibility is
 * never derived from IP geolocation; sensitive compliance attributes are never
 * exposed to the LLM — only the capability result crosses the boundary.
 */
import { and, eq } from "drizzle-orm";
import { db, schema } from "@robinhood-agent/db";
import { ChainEligibilityError } from "@robinhood-agent/chain";
import { createLogger } from "@robinhood-agent/logging";

const log = createLogger({ component: "chain-eligibility" });

export type ChainRestrictedCapability = "stock_token_acquisition" | "perpetuals";

type EligibilityResult = "eligible" | "restricted" | "unverified";

interface EligibilityProvider {
  evaluate(userId: string, capability: ChainRestrictedCapability): Promise<EligibilityResult>;
}

/**
 * Default provider backed by the persisted eligibility attestation
 * (chain_eligibility). Attestations are written by an operator-governed
 * verification flow; the application never guesses eligibility.
 */
class DatabaseEligibilityProvider implements EligibilityProvider {
  async evaluate(userId: string, capability: ChainRestrictedCapability): Promise<EligibilityResult> {
    const [row] = await db.select().from(schema.chainEligibility).where(and(eq(schema.chainEligibility.userId, userId), eq(schema.chainEligibility.capability, capability))).limit(1);
    if (!row) return "unverified";
    if (row.expiresAt && row.expiresAt <= new Date()) return "unverified";
    return row.result;
  }
}

const defaultEligibilityProvider: EligibilityProvider = new DatabaseEligibilityProvider();

/** Read-only eligibility evaluation — never throws. Used by capability
 * resolvers that need the raw result (e.g. the Terminal capability model). */
export async function evaluateEligibility(
  userId: string,
  capability: ChainRestrictedCapability,
  provider: EligibilityProvider = defaultEligibilityProvider,
): Promise<EligibilityResult> {
  return provider.evaluate(userId, capability);
}

/**
 * Gate a restricted mutation. Denies by default when eligibility is
 * unverified (§18). Reads remain available regardless.
 */
export async function requireEligibility(
  userId: string,
  capability: ChainRestrictedCapability,
  provider: EligibilityProvider = defaultEligibilityProvider,
): Promise<void> {
  const result = await provider.evaluate(userId, capability);
  if (result !== "eligible") {
    log.info({ userId, capability, result }, "chain eligibility gate denied restricted action");
    throw new ChainEligibilityError(
      result === "restricted"
        ? `${capability} is restricted for this account`
        : `${capability} eligibility is unverified; the action is denied`,
      capability,
    );
  }
}
