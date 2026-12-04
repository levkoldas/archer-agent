import { decodeEventLog, parseAbi, zeroAddress, type Address } from "viem";
import { D, type AnalysisCollectorContext } from "@robinhood-agent/token-analysis";
import type { AnalysisEvent } from "@robinhood-agent/shared";
import { getRobinhoodChainClients } from "../networks.js";
import { BlockscoutRestClient } from "../blockscout/rest-client.js";
import { entriesForChain } from "../registry.js";
import { Collector } from "./collector.js";

export const analysisEventAbi = parseAbi([
  "event Transfer(address indexed from,address indexed to,uint256 value)",
  "event OwnershipTransferred(address indexed previousOwner,address indexed newOwner)",
  "event Upgraded(address indexed implementation)",
  "event AdminChanged(address previousAdmin,address newAdmin)",
  "event BeaconUpgraded(address indexed beacon)",
  "event RoleGranted(bytes32 indexed role,address indexed account,address indexed sender)",
  "event RoleRevoked(bytes32 indexed role,address indexed account,address indexed sender)",
]);
/** A full provider cap is never interpreted as a complete range. */
export async function readAnalysisLogRange(
  address: Address,
  from: bigint,
  to: bigint,
  signal: AbortSignal,
  maxCalls = 24,
) {
  const client = getRobinhoodChainClients().public;
  const pending: Array<[bigint, bigint]> = [[from, to]];
  const logs: Awaited<ReturnType<typeof client.getLogs>> = [];
  let calls = 0,
    complete = true;
  while (pending.length && calls < maxCalls) {
    signal.throwIfAborted();
    const [lo, hi] = pending.pop()!;
    calls++;
    try {
      const page = await client.getLogs({ address, fromBlock: lo, toBlock: hi });
      if (page.length >= 1000) {
        if (lo === hi) {
          complete = false;
          continue;
        }
        const mid = (lo + hi) / 2n;
        pending.push([mid + 1n, hi], [lo, mid]);
      } else logs.push(...page);
    } catch {
      if (lo === hi) {
        complete = false;
        continue;
      }
      const mid = (lo + hi) / 2n;
      pending.push([mid + 1n, hi], [lo, mid]);
    }
  }
  return { logs, complete: complete && pending.length === 0, calls };
}
export async function decodeAnalysisEvents(address: Address, from: bigint, to: bigint, signal: AbortSignal) {
  const result = await readAnalysisLogRange(address, from, to, signal),
    client = getRobinhoodChainClients().public;
  const blocks = new Map<string, string>(),
    events: AnalysisEvent[] = [];
  let decodedCoverage = true;
  for (const log of result.logs.slice(0, 1000)) {
    if (!log.blockHash || log.blockNumber === null || !log.transactionHash || log.logIndex === null || log.removed)
      continue;
    signal.throwIfAborted();
    const parsed = (() => {
      try {
        return decodeEventLog({ abi: analysisEventAbi, data: log.data, topics: log.topics });
      } catch {
        return null;
      }
    })();
    if (!parsed) continue;
    try {
      const decoded = parsed;
      let timestamp = blocks.get(log.blockHash);
      if (!timestamp) {
        const block = await client.getBlock({ blockHash: log.blockHash });
        timestamp = new Date(Number(block.timestamp) * 1000).toISOString();
        blocks.set(log.blockHash, timestamp);
      }
      let fromAddress: string | null = null,
        toAddress: string | null = null,
        amountRaw: string | null = null,
        eventType: AnalysisEvent["eventType"] = "role";
      if (decoded.eventName === "Transfer") {
        fromAddress = decoded.args.from;
        toAddress = decoded.args.to;
        amountRaw = decoded.args.value.toString();
        eventType = fromAddress === zeroAddress ? "mint" : toAddress === zeroAddress ? "burn" : "transfer";
      } else if (decoded.eventName === "OwnershipTransferred") {
        fromAddress = decoded.args.previousOwner;
        toAddress = decoded.args.newOwner;
        eventType = "ownership";
      } else if (decoded.eventName === "Upgraded") {
        toAddress = decoded.args.implementation;
        eventType = "upgrade";
      } else if (decoded.eventName === "AdminChanged") {
        fromAddress = decoded.args.previousAdmin;
        toAddress = decoded.args.newAdmin;
        eventType = "ownership";
      } else if (decoded.eventName === "BeaconUpgraded") {
        toAddress = decoded.args.beacon;
        eventType = "upgrade";
      } else {
        fromAddress = decoded.args.sender;
        toAddress = decoded.args.account;
      }
      events.push({
        kind: "event",
        id: `${log.blockHash}-${log.transactionHash}-${log.logIndex}`,
        eventType,
        blockNumber: log.blockNumber.toString(),
        blockHash: log.blockHash,
        timestamp,
        transactionHash: log.transactionHash,
        logIndex: log.logIndex,
        from: fromAddress,
        to: toAddress,
        amountRaw,
        label: decoded.eventName,
        evidenceIds: [],
        canonical: true,
      });
    } catch {
      decodedCoverage = false;
    }
  }
  return {
    events: [...new Map(events.map((e) => [e.id, e])).values()],
    complete: decodedCoverage && result.complete && result.logs.length <= 1000,
    from,
    to,
  };
}
export async function collectActivity(context: AnalysisCollectorContext) {
  const c = new Collector("activity", context);
  if (!context.anchor) return c.result("rpc_unavailable");
  const to = BigInt(context.anchor.blockNumber),
    from = to > 2000n ? to - 2000n : 0n;
  const result = await decodeAnalysisEvents(context.target.address as Address, from, to, context.signal);
  const ev = c.state(result.events, "events");
  ev.sourceKind = "onchain_event";
  ev.coverage = {
    fromBlock: from.toString(),
    toBlock: to.toString(),
    from: result.events.map((e) => e.timestamp).sort()[0] ?? null,
    to: context.anchor.blockTimestamp,
    observations: result.events.length,
    complete: result.complete,
    policy: "bounded recent L2 log window; standard decoded events only; not full requested history",
  };
  for (const e of result.events) {
    e.evidenceIds = [ev.id];
    c.rows.push(e);
  }
  const transfers = result.events.filter(
    (e) => e.eventType === "transfer" && e.from !== e.to && e.amountRaw !== null && e.amountRaw !== "0",
  );
  const options = { partial: "incomplete_history" as const, flags: ["recent_window_only; transfers_are_not_swaps"] };
  c.set("activity.transfers.count", String(transfers.length), ev, options);
  c.set(
    "activity.transfers.quantityRaw",
    transfers.reduce((v, e) => v.plus(e.amountRaw!), new D(0)).toFixed(),
    ev,
    options,
  );
  c.set(
    "activity.transfers.uniqueAddresses",
    String(new Set(transfers.flatMap((e) => [e.from, e.to]).filter(Boolean)).size),
    ev,
    options,
  );
  const circular: string[] = [];
  for (let i = 0; i < transfers.length && circular.length < 20; i++) {
    const a = transfers[i]!;
    const b = transfers
      .slice(i + 1)
      .find(
        (b) =>
          b.from === a.to &&
          b.to === a.from &&
          b.amountRaw === a.amountRaw &&
          Math.abs(Date.parse(b.timestamp) - Date.parse(a.timestamp)) <= 300000,
      );
    if (b)
      circular.push(
        `${a.id} ↔ ${b.id}: matched reciprocal transfers within 5 minutes; refunds and routing can explain this pattern`,
      );
  }
  c.set("activity.integrity.circularTransfers", circular, ev, {
    ...options,
    flags: ["heuristic_v1; same_amount_reciprocal_addresses; five_minute_window; not_proof_of_wash_trading"],
  });
  try {
    const page = await new BlockscoutRestClient().transactions(context.target.address, context.signal);
    const transactions = page.value.items.filter(
      (tx) =>
        tx.block_number !== null &&
        BigInt(tx.block_number) <= to &&
        tx.timestamp &&
        Date.parse(tx.timestamp) >= Date.parse(context.anchor!.blockTimestamp) - context.input.historyDays * 86400000,
    );
    const txEvidence = c.add(page.evidence),
      txOptions = {
        partial: "pagination_incomplete" as const,
        flags: [
          "First explorer page of direct address transactions; excludes calls through routers and unindexed activity; explorer status is not a simulation",
        ],
      };
    c.set(
      "activity.transactions.failures",
      transactions
        .filter((tx) => tx.status === "error")
        .slice(0, 64)
        .map((tx) => `${tx.hash}: ${(tx.result ?? "execution failed").slice(0, 800)}`),
      txEvidence,
      txOptions,
    );
    const costs = transactions.filter((tx) => tx.fee?.type === "actual");
    if (costs.length)
      c.set(
        "activity.transactions.gasCostNative",
        costs
          .reduce((n, tx) => n.plus(tx.fee!.value), new D(0))
          .div("1000000000000000000")
          .toFixed(),
        txEvidence,
        {
          ...txOptions,
          basis: `ETH; sum of ${costs.length} provider-reported actual transaction fees; includes all costs represented by provider fee`,
        },
      );
    const protocols = entriesForChain(4663);
    c.set(
      "activity.transactions.protocols",
      [
        ...new Set(
          transactions.flatMap((tx) =>
            protocols
              .filter((entry) => entry.address.toLowerCase() === tx.to?.hash.toLowerCase())
              .map((entry) => entry.protocol),
          ),
        ),
      ].slice(0, 64),
      txEvidence,
      txOptions,
    );
  } catch (error) {
    c.fail(error, "activity.transactions");
  }
  return c.result("incomplete_history");
}
