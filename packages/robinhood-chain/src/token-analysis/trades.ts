import { decodeEventLog, parseAbi, zeroAddress, type Address } from "viem";
import { D, units, type AnalysisCollectorContext } from "@robinhood-agent/token-analysis";
import type { AnalysisRow } from "@robinhood-agent/shared";
import { getRobinhoodChainClients } from "../networks.js";
import { Collector, optionalState } from "./collector.js";
import { readAnalysisLogRange } from "./activity.js";
const v2 = parseAbi([
  "event Swap(address indexed sender,uint256 amount0In,uint256 amount1In,uint256 amount0Out,uint256 amount1Out,address indexed to)",
]);
const v3 = parseAbi([
  "event Swap(address indexed sender,address indexed recipient,int256 amount0,int256 amount1,uint160 sqrtPriceX96,uint128 liquidity,int24 tick)",
]);
const v4 = parseAbi([
  "event Swap(bytes32 indexed id,address indexed sender,int128 amount0,int128 amount1,uint160 sqrtPriceX96,uint128 liquidity,int24 tick,uint24 fee)",
]);
/** Trade quantities are derived only from verified pool event ABIs. No transfer-based volume, synthetic OHLC, or current-price historical USD conversion. */
export async function collectAnalysisTrades(context: AnalysisCollectorContext) {
  const c = new Collector("technicals", context),
    client = getRobinhoodChainClients().public;
  if (!context.anchor || context.target.decimals === null) return c.result("not_indexed");
  const to = BigInt(context.anchor.blockNumber),
    from = to > 2000n ? to - 2000n : 0n;
  const initiators = new Map<string, Address | null>();
  const start = await client.getBlock({ blockNumber: from }),
    blocks = new Map<string, string>();
  for (const pool of context.priorRows
    .filter((r) => r.kind === "pool")
    .filter((p) => p.verified)
    .slice(0, 2)) {
    try {
      const zero = pool.token0.toLowerCase() === context.target.addressLower,
        quote = (zero ? pool.token1 : pool.token0) as Address;
      const decimals =
        quote === zeroAddress
          ? 18
          : await optionalState(context, "function decimals() view returns (uint8)", [], quote);
      if (typeof decimals !== "number") continue;
      const address = (pool.poolType === "v4" ? pool.manager : pool.address) as Address | null;
      if (!address) continue;
      const result = await readAnalysisLogRange(address, from, to, context.signal, 12),
        trades: Extract<AnalysisRow, { kind: "trade" }>[] = [];
      let complete = result.complete;
      for (const log of result.logs.slice(0, 500)) {
        context.signal.throwIfAborted();
        if (!log.blockHash || !log.transactionHash || log.blockNumber === null || log.logIndex === null || log.removed)
          continue;
        let amount0: bigint, amount1: bigint;
        try {
          if (pool.poolType === "v2") {
            const d = decodeEventLog({ abi: v2, data: log.data, topics: log.topics });
            amount0 = d.args.amount0In - d.args.amount0Out;
            amount1 = d.args.amount1In - d.args.amount1Out;
          } else if (pool.poolType === "v3") {
            const d = decodeEventLog({ abi: v3, data: log.data, topics: log.topics });
            amount0 = d.args.amount0;
            amount1 = d.args.amount1;
          } else if (pool.poolType === "v4") {
            const d = decodeEventLog({ abi: v4, data: log.data, topics: log.topics });
            if (d.args.id.toLowerCase() !== pool.address.toLowerCase()) continue;
            amount0 = -d.args.amount0;
            amount1 = -d.args.amount1;
          } else continue;
        } catch {
          continue;
        }
        if (amount0 === 0n || amount1 === 0n || amount0 > 0n === amount1 > 0n) continue;
        let timestamp = blocks.get(log.blockHash);
        if (!timestamp) {
          try {
            const block = await client.getBlock({ blockHash: log.blockHash });
            timestamp = new Date(Number(block.timestamp) * 1000).toISOString();
            blocks.set(log.blockHash, timestamp);
          } catch {
            complete = false;
            continue;
          }
        }
        const tokenDelta = zero ? amount0 : amount1,
          quoteDelta = zero ? amount1 : amount0;
        const tokenQuantity = units((tokenDelta < 0n ? -tokenDelta : tokenDelta).toString(), context.target.decimals),
          quoteQuantity = units((quoteDelta < 0n ? -quoteDelta : quoteDelta).toString(), decimals);
        if (!initiators.has(log.transactionHash) && initiators.size < 32) {
          try {
            const transaction = await client.getTransaction({ hash: log.transactionHash });
            initiators.set(log.transactionHash, transaction.blockHash === log.blockHash ? transaction.from : null);
          } catch {
            initiators.set(log.transactionHash, null);
          }
        }
        trades.push({
          initiator: initiators.get(log.transactionHash) ?? null,
          kind: "trade",
          id: `${log.blockHash}-${log.transactionHash}-${log.logIndex}`,
          poolId: pool.id,
          timestamp,
          blockNumber: log.blockNumber.toString(),
          blockHash: log.blockHash,
          transactionHash: log.transactionHash,
          logIndex: log.logIndex,
          side: tokenDelta < 0n ? "buy" : "sell",
          tokenQuantity,
          quoteQuantity,
          priceQuote: new D(quoteQuantity).div(tokenQuantity).toFixed(),
          quoteCurrency: quote,
          evidenceIds: [],
        });
      }
      complete &&= result.logs.length <= 500;
      if (!trades.length) continue;
      trades.sort((a, b) =>
        BigInt(a.blockNumber) < BigInt(b.blockNumber)
          ? -1
          : BigInt(a.blockNumber) > BigInt(b.blockNumber)
            ? 1
            : a.logIndex - b.logIndex,
      );
      const ev = c.state(trades, "verified-pool-swaps");
      ev.sourceKind = "onchain_event";
      ev.coverage = {
        fromBlock: from.toString(),
        toBlock: to.toString(),
        from: new Date(Number(start.timestamp) * 1000).toISOString(),
        to: context.anchor.blockTimestamp,
        complete,
        observations: trades.length,
        policy:
          "Verified pool Swap ABI; pool balance deltas exclude gas and may differ from wallet receipts for taxed tokens; bounded recent block window",
      };
      for (const t of trades) t.evidenceIds = [ev.id];
      c.rows.push(...trades);
      const buckets = new Map<number, typeof trades>();
      for (const trade of trades) {
        const bucket = Math.floor(Date.parse(trade.timestamp) / 3600000) * 3600000;
        buckets.set(bucket, [...(buckets.get(bucket) ?? []), trade]);
      }
      c.rows.push({
        kind: "series",
        id: `onchain-${pool.id}-${quote}-3600-v1`,
        poolId: pool.id,
        provider: "canonical-pool-events",
        currency: quote,
        basis: "token_quote",
        semantics: "trades_ohlcv",
        intervalSeconds: 3600,
        adjustmentVersion: "unadjusted-v1",
        coverage: ev.coverage,
        evidenceIds: [ev.id],
        candles: [...buckets].map(([bucket, values]) => ({
          timestamp: new Date(bucket).toISOString(),
          open: values[0]!.priceQuote,
          high: D.max(...values.map((v) => v.priceQuote)).toFixed(),
          low: D.min(...values.map((v) => v.priceQuote)).toFixed(),
          close: values.at(-1)!.priceQuote,
          volume: values.reduce((v, t) => v.plus(t.tokenQuantity), new D(0)).toFixed(),
          complete:
            complete &&
            bucket >= Number(start.timestamp) * 1000 &&
            bucket + 3600000 <= Date.parse(context.anchor!.blockTimestamp),
        })),
      });
    } catch (error) {
      c.fail(error);
    }
  }
  return c.result("incomplete_history");
}
