import { erc20Abi, zeroAddress, type Address } from "viem";
import { D, concentration, type AnalysisCollectorContext } from "@robinhood-agent/token-analysis";
import { BlockscoutRestClient } from "../blockscout/rest-client.js";
import { getRobinhoodChainClients } from "../networks.js";
import { Collector, prior } from "./collector.js";
export async function collectHolders(context: AnalysisCollectorContext) {
  const c = new Collector("holders", context),
    explorer = new BlockscoutRestClient();
  if (!context.anchor) return c.result("rpc_unavailable");
  const candidates = new Map<string, { address: Address; contract: boolean | null }>();
  let next: Record<string, string | number | boolean> | null = null,
    complete = false,
    discovered = false;
  const seenCursors = new Set<string>();
  try {
    const token = await explorer.token(context.target.address, context.signal),
      ev = c.add(token.evidence);
    if (token.value.holders_count !== undefined && token.value.holders_count !== null)
      c.set("holders.population.indexedCount", String(token.value.holders_count), ev, {
        partial: "pagination_incomplete",
        flags: ["live_explorer_count_not_anchor_census"],
      });
    for (let page = 0; page < 20 && candidates.size < 1000; page++) {
      context.signal.throwIfAborted();
      const response = await explorer.holders(context.target.address, context.signal, next);
      c.add(response.evidence);
      discovered = true;
      for (const holder of response.value.items)
        if (holder.address.hash.toLowerCase() !== zeroAddress)
          candidates.set(holder.address.hash.toLowerCase(), {
            address: holder.address.hash as Address,
            contract: holder.address.is_contract ?? null,
          });
      next = response.value.next_page_params;
      if (!next) {
        complete = true;
        break;
      }
      const cursor = JSON.stringify(next);
      if (seenCursors.has(cursor)) break;
      seenCursors.add(cursor);
    }
  } catch (error) {
    c.fail(error);
  }
  const positive: Array<{ address: Address; balance: string; contract: boolean | null }> = [];
  const addresses = [...candidates.values()];
  let failures = 0;
  for (let start = 0; start < addresses.length; start += 100) {
    context.signal.throwIfAborted();
    const batch = addresses.slice(start, start + 100);
    try {
      const balances = await getRobinhoodChainClients().public.multicall({
        contracts: batch.map((h) => ({
          address: context.target.address as Address,
          abi: erc20Abi,
          functionName: "balanceOf" as const,
          args: [h.address] as const,
        })),
        blockNumber: BigInt(context.anchor.blockNumber),
        allowFailure: true,
      });
      balances.forEach((result, i) => {
        if (result.status === "success") {
          if (result.result > 0n) positive.push({ ...batch[i]!, balance: result.result.toString() });
        } else failures++;
      });
    } catch {
      failures += batch.length;
    }
  }
  if (!discovered || (failures > 0 && failures === addresses.length)) return c.result("provider_error");
  const supply = prior(context, "supply.current.totalRaw");
  const total = positive.reduce((v, h) => v.plus(h.balance), new D(0));
  complete &&= failures === 0 && typeof supply === "string" && total.eq(supply);
  const ev = c.state({ balances: positive, complete, failures, candidateCount: candidates.size }, "holder-balances");
  ev.coverage.observations = positive.length;
  ev.coverage.complete = complete;
  ev.coverage.policy = complete
    ? "discovered address universe reconciled to anchored totalSupply; standard balance accounting assumption"
    : "bounded live holder discovery, balances re-read at anchor; incomplete address universe";
  const options = complete ? {} : { partial: "pagination_incomplete" as const };
  c.set("holders.population.observedCount", String(positive.length), ev, options);
  const calc =
    typeof supply === "string"
      ? concentration(
          positive.map((h) => h.balance),
          supply,
          complete,
        )
      : null;
  if (calc) {
    for (const key of ["observedSharePct", "hhiLower", "hhiUpper"] as const)
      c.set(`holders.concentration.${key}`, calc[key], ev, options);
    if (calc.gini !== null) c.set("holders.concentration.gini", calc.gini, ev);
    if (complete) for (const n of [1, 5, 10, 20]) c.set(`holders.concentration.top${n}Pct`, calc.top(n), ev);
  }
  const pools = context.priorRows.filter((r) => r.kind === "pool");
  const sorted = positive.sort((a, b) => new D(b.balance).cmp(a.balance) || a.address.localeCompare(b.address));
  for (const holder of sorted) {
    const pool = pools.find((p) => p.address.toLowerCase() === holder.address.toLowerCase() && p.verified);
    const burn = /^0x0{36}dead$/i.test(holder.address);
    c.rows.push({
      kind: "holder",
      address: holder.address,
      balanceRaw: holder.balance,
      sharePct:
        typeof supply === "string" && new D(supply).gt(0) ? new D(holder.balance).div(supply).mul(100).toFixed() : null,
      classification: burn
        ? "burn"
        : pool
          ? "pool"
          : holder.contract === true
            ? "contract"
            : holder.contract === false
              ? "eoa"
              : "unknown",
      confidence: burn || pool ? "direct" : holder.contract !== null ? "provider_reported" : "unknown",
      evidenceIds: [ev.id],
      blockNumber: context.anchor.blockNumber,
    });
  }
  const counts = new Map<string, number>();
  for (const row of c.rows)
    if (row.kind === "holder") counts.set(row.classification, (counts.get(row.classification) ?? 0) + 1);
  c.set(
    "holders.classes.counts",
    [...counts].map(([kind, count]) => `${kind}: ${count}`),
    ev,
    options,
  );
  c.set(
    "holders.cohorts.balanceBuckets",
    ["0–0.01%", "0.01–0.1%", "0.1–1%", "1% or more"].map((label, index) => {
      const lower = [0, 0.01, 0.1, 1][index]!,
        upper = [0.01, 0.1, 1, Infinity][index]!;
      const count = c.rows.filter(
        (r) =>
          r.kind === "holder" &&
          r.sharePct !== null &&
          new D(r.sharePct).gte(lower) &&
          (upper === Infinity || new D(r.sharePct).lt(upper)),
      ).length;
      return `${label}: ${count} observed addresses`;
    }),
    ev,
    options,
  );
  return c.result("incomplete_history");
}
