import { randomUUID } from "node:crypto";
import { getEnv } from "@robinhood-agent/config";
import { getCacheRedis, getReadCacheRedis } from "@robinhood-agent/queue";
import { mcpToolDefinitionSchema, type McpToolDefinition } from "./schemas.js";

type DiscoveryCacheIdentity = {
  connectionId: string;
  authFingerprint: string;
  catalogRevision: string;
  configurationRevision: number;
  endpointPathHash: string;
  serverIdentityFingerprint: string;
};

function cacheKey(connectionId: string): string {
  return `rhac:cache:mcp:discovery:v3:${connectionId}`;
}

const OPEN_CACHE = `
local generation = redis.call('HGET', KEYS[1], 'generation')
if not generation or ARGV[3] == '1' or redis.call('HGET', KEYS[1], 'identity') ~= ARGV[2] then
  redis.call('DEL', KEYS[1])
  redis.call('HSET', KEYS[1], 'generation', ARGV[1], 'identity', ARGV[2])
  redis.call('EXPIRE', KEYS[1], ARGV[4])
  return {ARGV[1]}
end
local tools = redis.call('HGET', KEYS[1], 'tools')
if tools then return {generation, tools} end
redis.call('EXPIRE', KEYS[1], ARGV[4])
return {generation}
`;

const STORE_CACHE = `
if redis.call('HGET', KEYS[1], 'generation') ~= ARGV[1] then return 0 end
redis.call('HSET', KEYS[1], 'generation', ARGV[2], 'tools', ARGV[3])
redis.call('EXPIRE', KEYS[1], ARGV[4])
return 1
`;

type DiscoveryCache = {
  tools: McpToolDefinition[] | undefined;
  /** False when the walk was superseded by invalidation or a forced refresh. */
  store: (tools: readonly McpToolDefinition[]) => Promise<boolean>;
};

// Invalidation uses the established command connection (including on cold
// processes), but must not hold a provider session open during a Redis outage.
async function awaitCacheCommand<T>(promise: Promise<T>): Promise<T> {
  const deadline = Promise.withResolvers<never>();
  const timeout = setTimeout(() => deadline.reject(new Error("MCP discovery cache command timed out")), 1_000);
  timeout.unref();
  try {
    return await Promise.race([promise, deadline.promise]);
  } finally {
    clearTimeout(timeout);
  }
}

function parseTools(raw: string | undefined, maxBytes: number, maxTools: number): McpToolDefinition[] | undefined {
  if (typeof raw !== "string" || Buffer.byteLength(raw) > maxBytes) return undefined;
  try {
    const parsed = mcpToolDefinitionSchema.array().max(maxTools).safeParse(JSON.parse(raw));
    if (parsed.success && new Set(parsed.data.map(({ name }) => name)).size === parsed.data.length) return parsed.data;
  } catch {
    // Invalid cache contents are a miss, never a discovery failure.
  }
}

export async function openDiscoveryCache(input: DiscoveryCacheIdentity, refresh: boolean): Promise<DiscoveryCache | undefined> {
  const env = getEnv();
  const ttl = env.MCP_DISCOVERY_CACHE_TTL_SECONDS;
  const leaseTtl = Math.max(ttl, Math.ceil(env.MCP_INITIALIZATION_TIMEOUT_MS / 1_000) + 1);
  const key = cacheKey(input.connectionId);
  const identity = JSON.stringify([
    input.configurationRevision,
    input.authFingerprint,
    input.catalogRevision,
    input.endpointPathHash,
    input.serverIdentityFingerprint,
  ]);
  try {
    const command = refresh ? getCacheRedis() : getReadCacheRedis();
    const opening = command.eval(OPEN_CACHE, 1, key, randomUUID(), identity, refresh ? "1" : "0", leaseTtl);
    const [generation, raw] = (await (refresh ? awaitCacheCommand(opening) : opening)) as [string, string?];
    return {
      tools: parseTools(raw, env.MCP_RAW_RESPONSE_MAX_BYTES, env.MCP_MAX_DISCOVERED_TOOLS),
      async store(tools) {
        if (tools.length > env.MCP_MAX_DISCOVERED_TOOLS) return true;
        const serialized = JSON.stringify(tools);
        if (Buffer.byteLength(serialized) > env.MCP_RAW_RESPONSE_MAX_BYTES) return true;
        try {
          const writing = command.eval(STORE_CACHE, 1, key, generation, randomUUID(), serialized, ttl);
          return (await (refresh ? awaitCacheCommand(writing) : writing)) === 1;
        } catch {
          // Cache availability is optional; the already validated discovery remains usable.
          return true;
        }
      },
    };
  } catch {
    return undefined;
  }
}

export async function invalidateDiscoveryCache(connectionId: string): Promise<void> {
  try {
    await awaitCacheCommand(getCacheRedis().del(cacheKey(connectionId)));
  } catch {
    // Optional cache entries expire and are bound to the connection and server identity.
  }
}
