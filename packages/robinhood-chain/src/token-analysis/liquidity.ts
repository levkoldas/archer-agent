import { getAddress, parseAbiItem, zeroAddress, type Address } from "viem";
import { D, constantProductOut, units, type AnalysisCollectorContext } from "@robinhood-agent/token-analysis";
import { Token, CurrencyAmount, V3Pool as Pool, type V3TickDataProvider as TickDataProvider } from "../uniswap-sdk.js";
import { getRobinhoodChainClients } from "../networks.js";
import { entriesForChain, resolveUniswapDeploymentsFromRegistry } from "../registry.js";
import { dexScreenerClient } from "../dexscreener/client.js";
import { Collector, optionalState, readState } from "./collector.js";
import type { AnalysisPool } from "@robinhood-agent/shared";

class PinnedTicks implements TickDataProvider {
  private calls = 0;
  private readonly ticks = new Map<number, { liquidityGross: string; liquidityNet: string }>();
  private readonly bitmaps = new Map<number, bigint>();
  constructor(
    private readonly context: AnalysisCollectorContext,
    private readonly address: Address,
  ) {}
  async getTick(tick: number) {
    const cached = this.ticks.get(tick);
    if (cached) return cached;
    if (++this.calls > 48) throw new Error("Tick acquisition budget");
    const state = await readState(
      this.context,
      "function ticks(int24) view returns (uint128,int128,uint256,uint256,int56,uint160,uint32,bool)",
      [tick],
      this.address,
    );
    if (!Array.isArray(state)) throw new Error("Tick unavailable");
    const result = { liquidityGross: String(state[0]), liquidityNet: String(state[1]) };
    this.ticks.set(tick, result);
    return result;
  }
  async nextInitializedTickWithinOneWord(tick: number, lte: boolean, spacing: number): Promise<[number, boolean]> {
    const compressed = Math.floor(tick / spacing),
      wordPosition = Math.floor((compressed + (lte ? 0 : 1)) / 256),
      bit = compressed + (lte ? 0 : 1) - wordPosition * 256;
    let raw: unknown = this.bitmaps.get(wordPosition);
    if (raw === undefined) {
      if (++this.calls > 48) throw new Error("Tick acquisition budget");
      raw = await readState(
        this.context,
        "function tickBitmap(int16) view returns (uint256)",
        [wordPosition],
        this.address,
      );
      if (typeof raw === "bigint") this.bitmaps.set(wordPosition, raw);
    }
    if (typeof raw !== "bigint") throw new Error("Tick bitmap unavailable");
    const mask = lte ? raw & ((1n << BigInt(bit + 1)) - 1n) : raw & ~((1n << BigInt(bit)) - 1n);
    if (mask === 0n) return [(wordPosition * 256 + (lte ? 0 : 255)) * spacing, false];
    const index = lte ? mask.toString(2).length - 1 : (mask & -mask).toString(2).length - 1;
    return [(wordPosition * 256 + index) * spacing, true];
  }
}
const initialized = parseAbiItem(
  "event Initialize(bytes32 indexed id,address indexed currency0,address indexed currency1,uint24 fee,int24 tickSpacing,address hooks,uint160 sqrtPriceX96,int24 tick)",
);

export async function collectLiquidity(context: AnalysisCollectorContext) {
  const c = new Collector("liquidity", context),
    pools = context.priorRows.filter((p): p is AnalysisPool => p.kind === "pool"),
    deployment = resolveUniswapDeploymentsFromRegistry(4663),
    client = getRobinhoodChainClients().public;
  const discovery = c.state(
    pools.map((p) => p.id),
    "pool-discovery",
  );
  discovery.sourceKind = "derived";
  if (
    pools.length ||
    context.priorMetrics.some(
      (m) => m.moduleId === "market" && m.availability === "unavailable" && m.reasonCode === "no_observed_pool",
    )
  )
    c.set("liquidity.markets.count", String(pools.length), discovery, {
      flags: ["indexed_sources_only; missing_markets_may_exist"],
    });
  if (pools.some((p) => p.liquidityUsd !== null))
    c.set(
      "liquidity.markets.observedLiquidityUsd",
      pools.reduce((v, p) => v.plus(p.liquidityUsd ?? 0), new D(0)).toFixed(),
      discovery,
      { partial: "unsupported_market", flags: ["provider_reported_TVL; not_executable_depth"] },
    );
  if (!context.anchor) return c.result("rpc_unavailable");
  for (const original of pools.slice(0, 3)) {
    context.signal.throwIfAborted();
    const pool = { ...original, qualityFlags: [...original.qualityFlags] };
    try {
      const isV4 = /^0x[\da-fA-F]{64}$/.test(pool.address),
        address = /^0x[\da-fA-F]{40}$/.test(pool.address) ? getAddress(pool.address) : null;
      let token0: Address,
        token1: Address,
        fee = 3000,
        quoteOutput: ((input: bigint, sellToken: Address) => Promise<bigint | null>) | null = null;
      let v2Reserves: [bigint, bigint] | null = null;
      if (isV4 && deployment.v4PoolManager) {
        const entries = entriesForChain(4663),
          stateView = entries.find((e) => e.contractName === "V4StateView"),
          quoter = entries.find((e) => e.contractName === "V4Quoter");
        if (!stateView) continue;
        const logs = await client.getLogs({
          address: deployment.v4PoolManager,
          event: initialized,
          args: { id: pool.address as `0x${string}` },
          fromBlock: 0n,
          toBlock: BigInt(context.anchor.blockNumber),
        });
        const event = logs.length === 1 ? logs[0] : null;
        if (
          !event?.args.currency0 ||
          !event.args.currency1 ||
          event.args.fee === undefined ||
          event.args.tickSpacing === undefined ||
          !event.args.hooks
        )
          continue;
        token0 = event.args.currency0;
        token1 = event.args.currency1;
        fee = event.args.fee;
        if (![token0, token1].some((t) => t.toLowerCase() === context.target.addressLower)) continue;
        const key = {
          currency0: token0,
          currency1: token1,
          fee,
          tickSpacing: event.args.tickSpacing,
          hooks: event.args.hooks,
        };
        const slot0 = await readState(
            context,
            "function getSlot0(bytes32) view returns (uint160,int24,uint24,uint24)",
            [pool.address],
            stateView.address,
          ),
          liquidity = await readState(
            context,
            "function getLiquidity(bytes32) view returns (uint128)",
            [pool.address],
            stateView.address,
          );
        const ev = c.state(
          { poolId: pool.address, key, slot0, liquidity, manager: deployment.v4PoolManager },
          "v4-state",
        );
        pool.poolType = "v4";
        pool.manager = deployment.v4PoolManager;
        pool.hook = key.hooks;
        pool.verified = true;
        pool.evidenceIds.push(ev.id);
        c.set("liquidity.hooks.addresses", [key.hooks], ev);
        c.set("liquidity.hooks.dynamicFee", (fee & 0x800000) !== 0, ev);
        const hookBits = BigInt(key.hooks) & 0x3fffn;
        c.set(
          "liquidity.hooks.permissions",
          Array.from({ length: 14 }, (_, i) => `permission_bit_${i}: ${(hookBits & (1n << BigInt(i))) !== 0n}`).slice(
            0,
            64,
          ),
          ev,
          { flags: ["permission_bits; source_behavior_requires_separate_inspection"] },
        );
        if (quoter)
          quoteOutput = async (input, sellToken) => {
            const value = await optionalState(
              context,
              "function quoteExactInputSingle(((address currency0,address currency1,uint24 fee,int24 tickSpacing,address hooks) poolKey,bool zeroForOne,uint128 exactAmount,bytes hookData) params) returns (uint256 amountOut,uint256 gasEstimate)",
              [
                {
                  poolKey: key,
                  zeroForOne: sellToken.toLowerCase() === token0.toLowerCase(),
                  exactAmount: input,
                  hookData: "0x",
                },
              ],
              quoter.address,
            );
            return Array.isArray(value) && typeof value[0] === "bigint" ? value[0] : null;
          };
      } else if (address) {
        const factory = await optionalState(context, "function factory() view returns (address)", [], address),
          t0 = await optionalState(context, "function token0() view returns (address)", [], address),
          t1 = await optionalState(context, "function token1() view returns (address)", [], address);
        if (typeof factory !== "string" || typeof t0 !== "string" || typeof t1 !== "string") continue;
        token0 = getAddress(t0);
        token1 = getAddress(t1);
        if (![token0, token1].some((t) => t.toLowerCase() === context.target.addressLower)) continue;
        if (deployment.v2Factory && factory.toLowerCase() === deployment.v2Factory.toLowerCase()) {
          const official = await optionalState(
            context,
            "function getPair(address,address) view returns (address)",
            [token0, token1],
            deployment.v2Factory,
          );
          if (typeof official !== "string" || official.toLowerCase() !== address.toLowerCase()) continue;
          const reserves = await readState(
            context,
            "function getReserves() view returns (uint112,uint112,uint32)",
            [],
            address,
          );
          if (!Array.isArray(reserves) || typeof reserves[0] !== "bigint" || typeof reserves[1] !== "bigint") continue;
          v2Reserves = [reserves[0], reserves[1]];
          pool.poolType = "v2";
          pool.verified = true;
          const ev = c.state({ address, factory, token0, token1, reserves }, "v2-state");
          pool.evidenceIds.push(ev.id);
          quoteOutput = (input, sellToken) => {
            const zero = sellToken.toLowerCase() === token0.toLowerCase(),
              value = constantProductOut(
                input.toString(),
                v2Reserves![zero ? 0 : 1].toString(),
                v2Reserves![zero ? 1 : 0].toString(),
                "3000",
              );
            return Promise.resolve(value ? BigInt(new D(value).floor().toFixed()) : null);
          };
        } else if (deployment.v3Factory && factory.toLowerCase() === deployment.v3Factory.toLowerCase()) {
          const feeValue = await readState(context, "function fee() view returns (uint24)", [], address);
          if (typeof feeValue !== "number") continue;
          fee = feeValue;
          const official = await optionalState(
            context,
            "function getPool(address,address,uint24) view returns (address)",
            [token0, token1, fee],
            deployment.v3Factory,
          );
          if (typeof official !== "string" || official.toLowerCase() !== address.toLowerCase()) continue;
          const slot0 = await readState(
              context,
              "function slot0() view returns (uint160,int24,uint16,uint16,uint16,uint8,bool)",
              [],
              address,
            ),
            liquidity = await readState(context, "function liquidity() view returns (uint128)", [], address);
          if (!Array.isArray(slot0) || typeof liquidity !== "bigint") continue;
          const decimals0 = await optionalState(context, "function decimals() view returns (uint8)", [], token0),
            decimals1 = await optionalState(context, "function decimals() view returns (uint8)", [], token1);
          if (typeof decimals0 !== "number" || typeof decimals1 !== "number") continue;
          const t0 = new Token(4663, token0, decimals0),
            t1 = new Token(4663, token1, decimals1),
            sdkPool = new Pool(
              t0,
              t1,
              fee,
              String(slot0[0]),
              liquidity.toString(),
              Number(slot0[1]),
              new PinnedTicks(context, address),
            );
          pool.poolType = "v3";
          pool.verified = true;
          const ev = c.state({ address, factory, token0, token1, fee, slot0, liquidity }, "v3-state");
          pool.evidenceIds.push(ev.id);
          quoteOutput = async (input, sellToken) => {
            try {
              const [output] = await sdkPool.getOutputAmount(
                CurrencyAmount.fromRawAmount(
                  sellToken.toLowerCase() === token0.toLowerCase() ? t0 : t1,
                  input.toString(),
                ),
              );
              return BigInt(output.quotient.toString());
            } catch {
              return null;
            }
          };
        } else continue;
      } else continue;
      pool.token0 = token0;
      pool.token1 = token1;
      pool.feePips = String(fee);
      pool.qualityFlags = pool.qualityFlags.filter((f) => f !== "pool_deployment_unverified");
      c.rows.push(pool);
      if (!quoteOutput || !pool.priceUsd || context.target.decimals === null) continue;
      const target = context.target.address as Address,
        quote = token0.toLowerCase() === context.target.addressLower ? token1 : token0;
      const wrapped = entriesForChain(4663).find((e) => e.contractName === "WETH")?.address;
      const conversionAddress = quote === zeroAddress ? wrapped : quote;
      if (!conversionAddress) continue;
      const quoteDecimals =
        quote === zeroAddress
          ? 18
          : await optionalState(context, "function decimals() view returns (uint8)", [], quote);
      if (typeof quoteDecimals !== "number") continue;
      const quotePairs = await dexScreenerClient.getTokenPairs("robinhood", conversionAddress);
      const conversion = quotePairs
        .filter(
          (p) =>
            p.baseToken.address.toLowerCase() === conversionAddress.toLowerCase() &&
            p.priceUsd &&
            new D(p.priceUsd).gt(0) &&
            p.pairAddress.toLowerCase() !== pool.address.toLowerCase(),
        )
        .sort((a, b) => new D(b.liquidity?.usd ?? 0).cmp(a.liquidity?.usd ?? 0))[0];
      if (!conversion?.priceUsd) continue;
      const ev = c.state(
        { targetPriceUsd: pool.priceUsd, quotePriceUsd: conversion.priceUsd, conversionPool: conversion.pairAddress },
        "quote-conversion",
      );
      ev.sourceKind = "derived";
      for (const side of ["buy", "sell"] as const)
        for (const notional of ["100", "1000", "10000"]) {
          const inputDecimals = side === "buy" ? quoteDecimals : context.target.decimals,
            outputDecimals = side === "buy" ? context.target.decimals : quoteDecimals;
          const inputPrice = side === "buy" ? conversion.priceUsd : pool.priceUsd,
            input = BigInt(new D(notional).div(inputPrice).mul(new D(10).pow(inputDecimals)).floor().toFixed());
          const output = await quoteOutput(input, side === "buy" ? quote : target);
          if (!output || output <= 0n) continue;
          const inUnits = units(input.toString(), inputDecimals),
            outUnits = units(output.toString(), outputDecimals);
          const effective =
            side === "buy"
              ? new D(inUnits).mul(conversion.priceUsd).div(outUnits)
              : new D(outUnits).mul(conversion.priceUsd).div(inUnits);
          c.rows.push({
            kind: "depth",
            poolId: pool.id,
            side,
            notionalUsd: notional,
            inputQuantity: inUnits,
            outputQuantity: outUnits,
            effectivePriceUsd: effective.toFixed(),
            impactPct:
              side === "buy"
                ? effective.div(pool.priceUsd).minus(1).mul(100).toFixed()
                : new D(1).minus(effective.div(pool.priceUsd)).mul(100).toFixed(),
            quoteType:
              pool.poolType === "v2"
                ? "constant_product_model"
                : pool.poolType === "v3"
                  ? "concentrated_liquidity_model"
                  : "eth_call",
            observedAt: new Date().toISOString(),
            feesIncluded: true,
            gasUsd: null,
            conditions: [
              "Pool fee included; gas separate and unavailable",
              "Token transfer taxes, caller restrictions and hook data may change actual outcome",
              "Read-only estimate; no trade authorization",
              "USD conversion from separately observed quote-token market; provider source timestamp unavailable",
            ],
            evidenceIds: [...pool.evidenceIds, ev.id].slice(0, 10),
          });
        }
      if (pool.poolType === "v3" || pool.poolType === "v4") {
        const observations: Array<{ notional: string; outputRaw: string | null }> = [];
        for (const pct of [1, 2, 5]) {
          let low = new D(0),
            high = new D("1000000"),
            failed = false;
          for (let iteration = 0; iteration < 10; iteration++) {
            context.signal.throwIfAborted();
            const mid = low.plus(high).div(2),
              raw = BigInt(mid.div(conversion.priceUsd).mul(new D(10).pow(quoteDecimals)).floor().toFixed());
            const output = await quoteOutput(raw, quote);
            observations.push({ notional: mid.toFixed(), outputRaw: output?.toString() ?? null });
            if (!output || output <= 0n) {
              high = mid;
              failed = true;
              continue;
            }
            const average = new D(units(raw.toString(), quoteDecimals))
              .mul(conversion.priceUsd)
              .div(units(output.toString(), context.target.decimals));
            if (average.div(pool.priceUsd).minus(1).mul(100).lte(pct)) low = mid;
            else high = mid;
          }
          if (low.gt(0)) {
            const proof = c.state(
              { pool: pool.id, thresholdPct: pct, lowerUsd: low.toFixed(), upperUsd: high.toFixed(), observations },
              "concentrated-depth",
            );
            c.set(`liquidity.depth.within${pct}PctUsd`, low.toFixed(), [ev, proof], {
              partial: failed ? "pagination_incomplete" : "insufficient_observations",
              basis: `${pool.id}:buy_side_average_price_vs_observed_market_USD`,
              flags: [
                "bounded ten-step quote search; lower bound, not exact continuous depth",
                "pool fees included; transfer taxes and custom hook data unmodeled",
                "1,000,000 USD search ceiling; independently observed conversion",
              ],
            });
          }
        }
        c.set(
          "liquidity.depth.tickCoverage",
          pool.poolType === "v3"
            ? "Pinned tick bitmap and initialized liquidity; 48 unique reads maximum; incomplete traversal makes depth a bound"
            : "Pinned official v4 Quoter with empty hook data; caller-dependent hook behavior may differ",
          ev,
          { partial: "pagination_incomplete" },
        );
      }
      if (v2Reserves) {
        const quoteReserve = new D(v2Reserves[token0.toLowerCase() === quote.toLowerCase() ? 0 : 1].toString()).div(
          new D(10).pow(quoteDecimals),
        );
        for (const pct of [1, 2, 5])
          c.set(
            `liquidity.depth.within${pct}PctUsd`,
            quoteReserve
              .mul(new D(1).plus(new D(pct).div(100)).sqrt().minus(1))
              .mul(conversion.priceUsd)
              .toFixed(),
            ev,
            {
              basis: `${pool.id}:buy_side_constant_product_no_tax_depth`,
              flags: ["fee_excluded_spot_price_movement; not_v3_or_v4_depth"],
            },
          );
      }
    } catch (error) {
      c.fail(error, "liquidity.depth");
    }
  }
  return c.result(pools.length ? "unsupported_market" : "no_observed_pool");
}
