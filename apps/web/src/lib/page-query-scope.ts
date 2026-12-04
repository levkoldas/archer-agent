import "server-only";
import { resolveExecutionCapability } from "@robinhood-agent/chain-service";
import { cache } from "react";
import { createHash } from "node:crypto";
import { getRobinhoodConnection, robinhoodConnectionAuthFingerprint } from "@robinhood-agent/robinhood";
import { robinhoodChainNetwork } from "@robinhood-agent/robinhood-chain";
import type { QueryScope } from "./query-keys";
export const getUserQueryScope = cache(async (userId: string): Promise<QueryScope> => {
  const network = robinhoodChainNetwork();
  const [connection, execution] = await Promise.all([getRobinhoodConnection(userId), resolveExecutionCapability(userId, network.id)]);
  const identity = connection ? createHash("sha256").update(JSON.stringify([connection.id, connection.status, connection.enabled, connection.configurationRevision, robinhoodConnectionAuthFingerprint(connection)])).digest("hex") : "disconnected";
  return {
    userId,
    connection: identity,
    networkChainId: network.id,
    chainConfiguration: createHash("sha256").update(JSON.stringify(network.rpcUrls)).digest("hex"),
    executionWallet: execution.walletAddress?.toLowerCase() ?? "none",
    executionAccountId: execution.executionAccountId ?? null,
  };
});
