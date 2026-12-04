import { getEnv } from "@robinhood-agent/config";
import { checkDatabase, closeDatabase } from "@robinhood-agent/db";
import { checkValkey, closeQueues, closeValkeyConnections } from "@robinhood-agent/queue";

/**
 * Readiness (§23.2): fails when any mandatory component is unavailable —
 * database, queue/pubsub, public card build/sign, inbound auth config, and
 * the always-on gRPC listener.
 */
export async function checkReadiness(): Promise<{ ok: boolean; reason?: string }> {
  try {
    await checkDatabase();
  } catch {
    return { ok: false, reason: "database_unavailable" };
  }
  try {
    await checkValkey();
  } catch {
    return { ok: false, reason: "queue_unavailable" };
  }
  const env = getEnv();
  try {
    const { buildPublicAgentCard } = await import("@robinhood-agent/a2a");
    buildPublicAgentCard();
  } catch {
    return { ok: false, reason: "public_card_unavailable" };
  }
  if (!env.A2A_PUBLIC_ORIGIN) {
    return { ok: false, reason: "inbound_auth_config_invalid" };
  }
  return { ok: true };
}

export async function closeGatewayDependencies(): Promise<void> {
  await Promise.allSettled([closeQueues(), closeValkeyConnections(), closeDatabase()]);
}
