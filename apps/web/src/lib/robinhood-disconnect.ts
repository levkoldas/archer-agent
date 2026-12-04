import { eq } from "drizzle-orm";
import { disableBrokerageAutomations } from "@robinhood-agent/automations";
import { db, schema } from "@robinhood-agent/db";
import { disconnectRobinhood } from "@robinhood-agent/robinhood";

export async function hasAutonomousRobinhoodTrading(userId: string): Promise<boolean> {
  const [policy] = await db
    .select({
      mode: schema.tradingPolicy.mode,
      autonomousEquitiesEnabled: schema.tradingPolicy.autonomousEquitiesEnabled,
      autonomousCryptoEnabled: schema.tradingPolicy.autonomousCryptoEnabled,
    })
    .from(schema.tradingPolicy)
    .where(eq(schema.tradingPolicy.userId, userId))
    .limit(1);
  return Boolean(
    policy &&
    policy.mode === "autonomous_limited" &&
    (policy.autonomousEquitiesEnabled || policy.autonomousCryptoEnabled),
  );
}

export async function disconnectRobinhoodAndDisableAutomations(userId: string): Promise<number> {
  return disconnectRobinhood(userId, (tx) => disableBrokerageAutomations(tx, userId));
}
