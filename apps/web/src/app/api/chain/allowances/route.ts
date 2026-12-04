import { getAddress } from "viem";
import { erc20Abi, permit2Abi, readContractMulti } from "@robinhood-agent/chain";
import { db, schema } from "@robinhood-agent/db";
import { eq } from "drizzle-orm";
import { getCacheRedis } from "@robinhood-agent/queue";
import { entriesForChain, robinhoodChainNetwork } from "@robinhood-agent/robinhood-chain";
import { apiError } from "@/lib/api-errors";
import { requireSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// The token registry changes only during ingestion sweeps. Reuse the same
// Valkey key the balances route uses so the 200-row PostgreSQL read is shared.
const TOKEN_REGISTRY_CACHE_TTL_SECONDS = 300;
const ALLOWANCES_CACHE_TTL_SECONDS = 15;

function registryCacheKey(chainId: number): string {
  return `rhac:cache:chain:token-registry:v1:${chainId}`;
}

function allowancesCacheKey(chainId: number, owner: string): string {
  return `rhac:cache:chain:allowances:v1:${chainId}:${owner.toLowerCase()}`;
}

/**
 * GET /api/chain/allowances — allowance-management screen data (§45.3):
 * spender, token, amount, protocol, revoke. Allowances are read-only here;
 * revocation flows through the action-intent pipeline.
 *
 * All allowance reads are batched into one multicall per protocol (classic
 * ERC-20 + Permit2) instead of one RPC round trip per token.
 */
export async function GET(request: Request) {
  try {
    await requireSession(request);
    const url = new URL(request.url);
    const ownerParam = url.searchParams.get("owner");
    const owner = ownerParam && /^0x[0-9a-fA-F]{40}$/.test(ownerParam) ? getAddress(ownerParam) : null;
    if (!owner) return Response.json({ owner: null, allowances: [] });
    const network = robinhoodChainNetwork();
    const redis = getCacheRedis();

    const cacheKey = allowancesCacheKey(network.id, owner);
    const cached = await redis.get(cacheKey);
    if (cached) {
      return Response.json(JSON.parse(cached) as unknown, {
        headers: { "cache-control": "private, no-store" },
      });
    }

    const registryKey = registryCacheKey(network.id);
    const cachedRegistry = await redis.get(registryKey);
    const tokens = cachedRegistry
      ? (JSON.parse(cachedRegistry) as (typeof schema.chainTokenRegistryEntry.$inferSelect)[])
      : await db
          .select()
          .from(schema.chainTokenRegistryEntry)
          .where(eq(schema.chainTokenRegistryEntry.chainId, network.id))
          .limit(200);
    if (!cachedRegistry) {
      await redis.set(registryKey, JSON.stringify(tokens), "EX", TOKEN_REGISTRY_CACHE_TTL_SECONDS).catch(() => undefined);
    }
    const permit2 = entriesForChain(network.id).find((item) => item.protocol === "permit2")?.address;

    const spenders = tokens
      .map((token) => ({
        token,
        spender: (token.metadata as { spender?: string; protocol?: string } | null)?.spender ?? null,
      }))
      .filter((entry): entry is { token: (typeof tokens)[number]; spender: string } =>
        Boolean(entry.spender && /^0x[0-9a-fA-F]{40}$/.test(entry.spender)),
      )
      .map((entry) => ({ ...entry, spender: getAddress(entry.spender) }));

    const classicInputs = spenders.map(({ token, spender }) => ({
      address: getAddress(token.address),
      abi: erc20Abi,
      functionName: "allowance",
      args: [owner, spender],
    }));
    const permit2Inputs = permit2
      ? spenders.map(({ token, spender }) => ({
          address: getAddress(permit2),
          abi: permit2Abi,
          functionName: "allowance",
          args: [owner, getAddress(token.address), spender],
        }))
      : [];
    const [classicResults, permit2Results] = await Promise.all([
      // Collection workload: raise viem's default 1024-byte ceiling so the
      // full spender set rides one outer eth_call per contract (§13).
      readContractMulti(network, classicInputs, { batchSize: 64_000 }),
      permit2 ? readContractMulti(network, permit2Inputs, { batchSize: 64_000 }) : Promise.resolve([]),
    ]);

    const allowances = spenders.map(({ token, spender }, index) => {
      const classic = classicResults[index]?.success ? classicResults[index].result : undefined;
      const permit2Result = permit2Results[index];
      let permit2Amount = 0n;
      if (permit2Result?.success) {
        const tuple = permit2Result.result;
        if (Array.isArray(tuple) && typeof tuple[0] === "bigint") permit2Amount = tuple[0];
        else if (tuple && typeof tuple === "object" && "amount" in tuple && typeof tuple["amount"] === "bigint") {
          permit2Amount = tuple["amount"];
        }
      }
      return {
        token: token.address,
        symbol: token.symbol,
        name: token.name,
        spender,
        protocol: (token.metadata as { protocol?: string } | null)?.protocol ?? "unknown",
        amount: typeof classic === "bigint" ? classic.toString() : "0",
        permit2Amount: permit2Amount.toString(),
      };
    });

    const payload = { owner, allowances };
    await redis.set(cacheKey, JSON.stringify(payload), "EX", ALLOWANCES_CACHE_TTL_SECONDS).catch(() => undefined);
    return Response.json(payload, { headers: { "cache-control": "private, no-store" } });
  } catch (error) {
    return apiError(error);
  }
}
