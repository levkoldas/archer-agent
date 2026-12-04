/**
 * Direct Uniswap AMM reads/quotes (§21.3, §22). v2/v3/v4 pools are read
 * onchain and quoted with the official Uniswap SDKs (never hand-rolled tick
 * math). Deployments are synchronized through the protocol registry; until a
 * deployment is verified the direct execution surface reports
 * provider_config_required while read/quotes remain available (the Uniswap
 * Trading API still routes Robinhood Chain liquidity).
 *
 * SDK math is chain-agnostic; Tokens are constructed with chainId 1 purely as
 * a workaround for the SDKs' supported-chain address validation. All real
 * chain ids and addresses come from onchain reads.
 */
import { getAddress, parseAbi, type Address } from "viem";
import { readContract } from "@robinhood-agent/chain/contract";
import type { ChainNetwork } from "@robinhood-agent/chain/networks";
import {
  CurrencyAmount,
  FeeAmount,
  Pair,
  Token,
  V3Pool,
  V4Pool,
  type UniswapBigintIsh,
  type UniswapToken,
  type V3TickDataProvider,
  type V4PoolKey,
} from "../uniswap-sdk.js";
import type { SwapQuote } from "./types.js";

const v2PairAbi = parseAbi([
  "function getReserves() view returns (uint112 reserve0, uint112 reserve1, uint32 blockTimestampLast)",
  "function token0() view returns (address)",
  "function token1() view returns (address)",
]);
const v2FactoryAbi = parseAbi(["function getPair(address tokenA, address tokenB) view returns (address)"]);

const v3PoolAbi = parseAbi([
  "function slot0() view returns (uint160 sqrtPriceX96, int24 tick, uint16 observationIndex, uint16 observationCardinality, uint16 observationCardinalityNext, uint8 feeProtocol, bool unlocked)",
  "function liquidity() view returns (uint128)",
  "function fee() view returns (uint24)",
  "function ticks(int24 tick) view returns (uint128 liquidityGross, int128 liquidityNet, uint256 feeGrowthOutside0X128, uint256 feeGrowthOutside1X128, int56 tickCumulativeOutside, uint160 secondsPerLiquidityOutsideX128, uint32 secondsOutside, bool initialized)",
  "function tickBitmap(int16 wordPosition) view returns (uint256)",
  "function token0() view returns (address)",
  "function token1() view returns (address)",
  "function factory() view returns (address)",
]);
const v3FactoryAbi = parseAbi(["function getPool(address tokenA, address tokenB, uint24 fee) view returns (address pool)"]);

const v4PoolManagerAbi = parseAbi([
  "function getPool(bytes32 poolId) view returns (address currency0, address currency1, uint24 fee, int24 tickSpacing, address hooks, uint128 liquidity, uint160 sqrtPriceX96, int24 tick)",
]);

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000" as const;

/**
 * Deployment configuration synchronized from official deployments (§42).
 * Null until verified; mutation adapters fail closed without it.
 */
export interface UniswapDeploymentConfig {
  chainId: number;
  v2Factory?: Address;
  v2InitCodeHash?: string;
  v3Factory?: Address;
  v3InitCodeHash?: string;
  v3NonfungiblePositionManager?: Address;
  v4PoolManager?: Address;
  universalRouter?: Address;
  /** Additional deployments resolved from the protocol registry (addresses
   * present only when a verified registry entry exists). */
  v2Router?: Address;
  v3SwapRouter?: Address;
  v4PositionManager?: Address;
  permit2?: Address;
  dutchReactor?: Address;
  source: string;
  verifiedAt: string;
}

export interface AmmQuote extends Omit<SwapQuote, "executionPlan"> {
  /** Direct execution requires a verified router deployment; never fabricated. */
  executionPlan: null;
  /** Onchain pair/pool address backing this quote (v2 pair or v3 pool; v4 pools live inside the PoolManager). */
  poolAddress?: Address;
  /** Pool fee tier in hundredths of a bip (v3/v4). */
  fee?: number;
}

function tokenFor(chainId: number, address: Address, decimals: number, symbol = ""): UniswapToken {
  // chainId 1 workaround: SDK math is chain-agnostic; validation needs a
  // supported chain id.
  return new Token(1, getAddress(address), decimals, symbol.slice(0, 5) || "T", symbol || "Token");
}

/** Decode a viem read result expected to be an address; null when malformed. */
function asAddress(value: unknown): Address | null {
  if (typeof value !== "string") return null;
  try {
    return getAddress(value);
  } catch {
    return null;
  }
}

/** Decode a viem read result expected to be an integer; null when malformed. */
function asBigInt(value: unknown): bigint | null {
  if (typeof value === "bigint") return value;
  if (typeof value === "number") return BigInt(value);
  if (typeof value === "string") {
    try {
      return BigInt(value);
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Onchain-backed tick data provider for v3/v4 Pool quotes. Tick bitmap math
 * mirrors the Uniswap V3 core `TickBitmap.nextInitializedTickWithinOneWord`
 * semantics: bit index b in a word corresponds to compressed tick
 * `wordPos * 256 + b`, and word boundaries are returned as uninitialized
 * bounds exactly like the core/SDK so the swap walk terminates correctly.
 */
class OnchainTickDataProvider implements V3TickDataProvider {
  // The SDK swap walk queries the same ticks and tick-bitmap words repeatedly
  // (both directions of the walk, plus liquidity lookups at the current
  // price). Each was a separate eth_call; memoizing per provider instance
  // (one quote) turns dozens of round trips into a handful of unique reads.
  private readonly tickCache = new Map<number, { liquidityGross: UniswapBigintIsh; liquidityNet: UniswapBigintIsh }>();
  private readonly bitmapCache = new Map<number, bigint | null>();

  constructor(
    private readonly network: ChainNetwork,
    private readonly poolAddress: Address,
  ) {}

  async getTick(tick: number): Promise<{ liquidityGross: UniswapBigintIsh; liquidityNet: UniswapBigintIsh }> {
    const cached = this.tickCache.get(tick);
    if (cached) return cached;
    const result = (await readContract(this.network, {
      address: this.poolAddress,
      abi: v3PoolAbi,
      functionName: "ticks",
      args: [tick],
    })) as readonly bigint[];
    const liquidityGross = result[0] ?? 0n;
    const liquidityNet = result[1] ?? 0n;
    const value = { liquidityGross: liquidityGross.toString(), liquidityNet: liquidityNet.toString() };
    this.tickCache.set(tick, value);
    return value;
  }

  async nextInitializedTickWithinOneWord(
    tick: number,
    lte: boolean,
    tickSpacing: number,
  ): Promise<[number, boolean]> {
    const compressed = Math.floor(tick / tickSpacing);
    if (lte) {
      const wordPos = Math.floor(compressed / 256);
      // Non-negative bit position (0 = lowest tick of the word, 255 = highest).
      const bitPos = compressed - wordPos * 256;
      const word = (await this.readTickBitmap(wordPos)) ?? 0n;
      // bits 0..bitPos: the greatest initialized tick <= current, inclusive.
      const masked = word & ((1n << BigInt(bitPos + 1)) - 1n);
      if (masked === 0n) return [wordPos * 256 * tickSpacing, false];
      const nextBit = BigInt(masked.toString(2).length - 1);
      return [(wordPos * 256 + Number(nextBit)) * tickSpacing, true];
    }
    const wordPos = Math.floor((compressed + 1) / 256);
    const bitPos = compressed + 1 - wordPos * 256;
    const word = (await this.readTickBitmap(wordPos)) ?? 0n;
    // bits bitPos..255: the first initialized tick strictly above current.
    const masked = word & ~((1n << BigInt(bitPos)) - 1n);
    if (masked === 0n) return [((wordPos + 1) * 256 - 1) * tickSpacing, false];
    const firstSet = masked & -masked;
    const nextBit = BigInt(firstSet.toString(2).length - 1);
    return [(wordPos * 256 + Number(nextBit)) * tickSpacing, true];
  }

  private async readTickBitmap(wordPos: number): Promise<bigint | null> {
    const cached = this.bitmapCache.get(wordPos);
    if (cached !== undefined) return cached;
    const value = await readContract(this.network, {
      address: this.poolAddress,
      abi: v3PoolAbi,
      functionName: "tickBitmap",
      args: [wordPos],
    });
    const parsed = asBigInt(value);
    this.bitmapCache.set(wordPos, parsed);
    return parsed;
  }
}

async function findV2Pair(
  network: ChainNetwork,
  deployment: UniswapDeploymentConfig,
  tokenA: Address,
  tokenB: Address,
): Promise<Address | null> {
  if (!deployment.v2Factory) return null;
  const value = await readContract(network, {
    address: deployment.v2Factory,
    abi: v2FactoryAbi,
    functionName: "getPair",
    args: [getAddress(tokenA), getAddress(tokenB)],
  }).catch(() => null);
  if (typeof value !== "string" || value.toLowerCase() === ZERO_ADDRESS) return null;
  return getAddress(value);
}

async function findV3Pool(
  network: ChainNetwork,
  deployment: UniswapDeploymentConfig,
  tokenA: Address,
  tokenB: Address,
  fee: number,
): Promise<Address | null> {
  if (!deployment.v3Factory) return null;
  const value = await readContract(network, {
    address: deployment.v3Factory,
    abi: v3FactoryAbi,
    functionName: "getPool",
    args: [getAddress(tokenA), getAddress(tokenB), fee],
  }).catch(() => null);
  if (typeof value !== "string" || value.toLowerCase() === ZERO_ADDRESS) return null;
  return getAddress(value);
}

async function quoteV2(
  network: ChainNetwork,
  deployment: UniswapDeploymentConfig,
  sellToken: Address,
  buyToken: Address,
  sellAmount: bigint,
): Promise<AmmQuote | null> {
  // Fail-closed: quoting requires a verified v2 factory deployment. Until the
  // registry syncs one (reason: "direct deployment sync pending") no pair
  // lookup happens and no execution plan is fabricated against an unverified
  // address.
  if (!deployment.v2Factory) return null;
  const pairAddress = await findV2Pair(network, deployment, sellToken, buyToken);
  if (!pairAddress) return null;
  // getReserves, token0 and token1 are independent reads; issue them
  // concurrently instead of three sequential round trips.
  const [result, token0, token1] = await Promise.all([
    readContract(network, { address: pairAddress, abi: v2PairAbi, functionName: "getReserves" }),
    readContract(network, { address: pairAddress, abi: v2PairAbi, functionName: "token0" }),
    readContract(network, { address: pairAddress, abi: v2PairAbi, functionName: "token1" }),
  ]);
  const reserve0 = (result as readonly bigint[])[0] ?? 0n;
  const reserve1 = (result as readonly bigint[])[1] ?? 0n;
  const token0Address = asAddress(token0);
  const token1Address = asAddress(token1);
  if (!token0Address || !token1Address) return null;
  const sellTokenChecksummed = getAddress(sellToken);
  const sellIsToken0 = token0Address.toLowerCase() === sellTokenChecksummed.toLowerCase();
  const t0 = tokenFor(network.id, token0Address, 18);
  const t1 = tokenFor(network.id, token1Address, 18);
  const pair = new Pair(
    CurrencyAmount.fromRawAmount(sellIsToken0 ? t0 : t1, sellIsToken0 ? reserve0.toString() : reserve1.toString()),
    CurrencyAmount.fromRawAmount(sellIsToken0 ? t1 : t0, sellIsToken0 ? reserve1.toString() : reserve0.toString()),
  );
  try {
    const [outAmount] = pair.getOutputAmount(
      CurrencyAmount.fromRawAmount(sellIsToken0 ? t0 : t1, sellAmount.toString()),
    );
    return {
      provider: "uniswap_v2",
      chainId: network.id,
      sellToken: sellTokenChecksummed,
      buyToken: getAddress(buyToken),
      sellAmount,
      buyAmount: BigInt(outAmount.quotient.toString()),
      protocolPath: ["v2"],
      poolAddress: pairAddress,
      executionPlan: null,
    };
  } catch {
    return null;
  }
}

async function quoteV3(
  network: ChainNetwork,
  deployment: UniswapDeploymentConfig,
  sellToken: Address,
  buyToken: Address,
  sellAmount: bigint,
): Promise<AmmQuote | null> {
  // Fail-closed: quoting requires a verified v3 factory deployment (reason:
  // "direct deployment sync pending" until the registry syncs one); a broken
  // quote/plan is never fabricated against an unverified address.
  if (!deployment.v3Factory) return null;
  const sellTokenChecksummed = getAddress(sellToken);
  const buyTokenChecksummed = getAddress(buyToken);
  let best: AmmQuote | null = null;
  // All four fee-tier pool lookups are independent; resolve them in parallel.
  const fees = [FeeAmount.LOWEST, FeeAmount.LOW, FeeAmount.MEDIUM, FeeAmount.HIGH];
  const pools = await Promise.all(
    fees.map(async (fee) => {
      const poolAddress = await findV3Pool(network, deployment, sellTokenChecksummed, buyTokenChecksummed, fee);
      return poolAddress ? { fee, poolAddress } : undefined;
    }),
  );
  for (const entry of pools) {
    if (!entry) continue;
    const { fee, poolAddress } = entry;
    // slot0, liquidity, token0 and token1 are all independent reads; issue
    // them concurrently (one RPC window) instead of two serialized pairs.
    const [slot0Result, liquidityResult, token0Result, token1Result] = await Promise.all([
      readContract(network, { address: poolAddress, abi: v3PoolAbi, functionName: "slot0" }).catch(() => null),
      readContract(network, { address: poolAddress, abi: v3PoolAbi, functionName: "liquidity" }).catch(() => null),
      readContract(network, { address: poolAddress, abi: v3PoolAbi, functionName: "token0" }),
      readContract(network, { address: poolAddress, abi: v3PoolAbi, functionName: "token1" }),
    ]);
    if (!slot0Result || !liquidityResult) continue;
    const [sqrtPriceX96, tick] = slot0Result as [bigint, number];
    const token0 = asAddress(token0Result);
    const token1 = asAddress(token1Result);
    if (!token0 || !token1) continue;
    const sellIsToken0 = token0.toLowerCase() === sellTokenChecksummed.toLowerCase();
    const t0 = tokenFor(network.id, token0, 18);
    const t1 = tokenFor(network.id, token1, 18);
    const liquidity = asBigInt(liquidityResult) ?? 0n;
    const pool = new V3Pool(
      t0,
      t1,
      fee,
      sqrtPriceX96.toString(),
      liquidity.toString(),
      tick,
      new OnchainTickDataProvider(network, poolAddress),
    );
    try {
      const [outAmount] = await pool.getOutputAmount(
        CurrencyAmount.fromRawAmount(sellIsToken0 ? t0 : t1, sellAmount.toString()),
      );
      const buyAmount = BigInt(outAmount.quotient.toString());
      if (!best || buyAmount > best.buyAmount) {
        best = {
          provider: "uniswap_v3",
          chainId: network.id,
          sellToken: sellTokenChecksummed,
          buyToken: buyTokenChecksummed,
          sellAmount,
          buyAmount,
          protocolPath: [`v3-${fee}`],
          poolAddress,
          fee,
          executionPlan: null,
        };
      }
    } catch {
      // skip pools that cannot quote this size
    }
  }
  return best;
}

async function quoteV4(
  network: ChainNetwork,
  deployment: UniswapDeploymentConfig,
  sellToken: Address,
  buyToken: Address,
  sellAmount: bigint,
): Promise<AmmQuote | null> {
  // Fail-closed: quoting requires a verified v4 PoolManager deployment
  // (reason: "direct deployment sync pending"); without it no poolId lookup
  // or plan is fabricated.
  if (!deployment.v4PoolManager) return null;
  const sellTokenChecksummed = getAddress(sellToken);
  const buyTokenChecksummed = getAddress(buyToken);
  // Pool keys are canonically ordered by lowercase address (v4-sdk sorts via
  // Token.sortsBefore); comparing checksummed strings would mismatch the
  // PoolManager's poolId derivation.
  const [currency0, currency1] =
    sellTokenChecksummed.toLowerCase() < buyTokenChecksummed.toLowerCase()
      ? [sellTokenChecksummed, buyTokenChecksummed]
      : [buyTokenChecksummed, sellTokenChecksummed];
  const poolKey: V4PoolKey = {
    currency0,
    currency1,
    fee: 3000,
    tickSpacing: 60,
    hooks: ZERO_ADDRESS,
  };
  const poolId = V4Pool.getPoolId(
    tokenFor(network.id, getAddress(poolKey.currency0), 18),
    tokenFor(network.id, getAddress(poolKey.currency1), 18),
    poolKey.fee,
    poolKey.tickSpacing,
    poolKey.hooks,
  );
  const result = (await readContract(network, {
    address: deployment.v4PoolManager,
    abi: v4PoolManagerAbi,
    functionName: "getPool",
    args: [poolId as `0x${string}`],
  }).catch(() => null)) as [Address, Address, number, number, Address, bigint, bigint, number] | null;
  if (!result || BigInt(result[0]) === 0n) return null;
  const [onchainCurrency0, onchainCurrency1, fee, tickSpacing, hooks, liquidity, sqrtPriceX96, tick] = result;
  const t0 = tokenFor(network.id, getAddress(onchainCurrency0), 18);
  const t1 = tokenFor(network.id, getAddress(onchainCurrency1), 18);
  const pool = new V4Pool(
    t0,
    t1,
    fee,
    tickSpacing,
    getAddress(hooks),
    sqrtPriceX96.toString(),
    liquidity.toString(),
    tick,
    new OnchainTickDataProvider(network, deployment.v4PoolManager),
  );
  const sellIsToken0 = onchainCurrency0.toLowerCase() === sellTokenChecksummed.toLowerCase();
  try {
    const [outAmount] = await pool.getOutputAmount(
      CurrencyAmount.fromRawAmount(sellIsToken0 ? t0 : t1, sellAmount.toString()),
    );
    return {
      provider: "uniswap_v4",
      chainId: network.id,
      sellToken: sellTokenChecksummed,
      buyToken: buyTokenChecksummed,
      sellAmount,
      buyAmount: BigInt(outAmount.quotient.toString()),
      protocolPath: [`v4-${fee}`],
      executionPlan: null,
    };
  } catch {
    return null;
  }
}

export async function quoteAllAmm(
  network: ChainNetwork,
  deployment: UniswapDeploymentConfig | null,
  sellToken: Address,
  buyToken: Address,
  sellAmount: bigint,
): Promise<AmmQuote[]> {
  // Fail-closed: no verified deployment yet -> no direct AMM quotes at all
  // (reason: "direct deployment sync pending"); the Uniswap Trading API still
  // routes Robinhood Chain liquidity.
  if (!deployment) return [];
  const [v2, v3, v4] = await Promise.all([
    quoteV2(network, deployment, sellToken, buyToken, sellAmount),
    quoteV3(network, deployment, sellToken, buyToken, sellAmount),
    quoteV4(network, deployment, sellToken, buyToken, sellAmount),
  ]);
  return [v2, v3, v4].filter((quote): quote is AmmQuote => quote !== null);
}
