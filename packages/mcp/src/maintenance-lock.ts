import { randomUUID } from "node:crypto";
import { getEnv } from "@robinhood-agent/config";
import { getCacheRedis } from "@robinhood-agent/queue";
import { McpError } from "./errors.js";

const LOCK_KEY_PREFIX = "rhac:lock:mcp-maintenance:";

export type MaintenanceLease = {
  operationId: string;
  release: () => Promise<void>;
};

/**
 * Per-connection maintenance lease. Prevents concurrent test/discovery/
 * reconnect/repair operations (and background health checks) from racing the
 * same credential or overwriting newer state. Uses the shared Valkey cache
 * instead of holding a database transaction open across network calls.
 */
export async function acquireMaintenanceLock(connectionId: string): Promise<MaintenanceLease> {
  const redis = getCacheRedis();
  const operationId = randomUUID();
  const key = `${LOCK_KEY_PREFIX}${connectionId}`;
  const ttlMs = Math.max(getEnv().MCP_INITIALIZATION_TIMEOUT_MS * 4, 30_000);
  const acquired = await redis.set(key, operationId, "PX", ttlMs, "NX");
  if (acquired !== "OK") {
    throw new McpError("mcp_operation_in_progress", { status: 409 });
  }
  let released = false;
  const release = async (): Promise<void> => {
    if (released) return;
    released = true;
    // Compare-and-delete so a stale lease from a superseded operation can never
    // release a lock held by a newer operation.
    await redis.call("DELEX", key, "IFEQ", operationId).catch(() => {
      process.emitWarning("MCP maintenance lock release failed; the lease will expire");
    });
  };
  return { operationId, release };
}
