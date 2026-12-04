import { decodeEventLog, parseAbi, type Address } from "viem";
import { D, type AnalysisCollectorContext } from "@robinhood-agent/token-analysis";
import { type Collector, optionalState } from "./collector.js";
import { readAnalysisLogRange } from "./activity.js";

const events = parseAbi([
  "event ProposalCreated(uint256 proposalId,address proposer,address[] targets,uint256[] values,string[] signatures,bytes[] calldatas,uint256 voteStart,uint256 voteEnd,string description)",
  "event DelegateChanged(address indexed delegator,address indexed fromDelegate,address indexed toDelegate)",
]);
/** Called only after runtime-code attestation and a matching governor.token(). */
export async function collectGovernor(context: AnalysisCollectorContext, c: Collector, address: Address) {
  if (!context.anchor) return;
  const [token, clock, mode, timelock, counting] = await Promise.all([
    optionalState(context, "function token() view returns (address)", [], address),
    optionalState(context, "function clock() view returns (uint48)", [], address),
    optionalState(context, "function CLOCK_MODE() view returns (string)", [], address),
    optionalState(context, "function timelock() view returns (address)", [], address),
    optionalState(context, "function COUNTING_MODE() view returns (string)", [], address),
  ]);
  if (typeof token !== "string" || token.toLowerCase() !== context.target.addressLower) return;
  const ev = c.state({ address, token, clock, mode, timelock, counting }, "governor-controls");
  c.set("defi.governance.governor", address, ev);
  if (typeof timelock === "string") {
    c.set("defi.governance.timelock", timelock, ev);
    const delay = await optionalState(
      context,
      "function getMinDelay() view returns (uint256)",
      [],
      timelock as Address,
    );
    if (typeof delay === "bigint")
      c.set(
        "contract.governanceControls.timelockDelay",
        delay.toString(),
        c.state({ timelock, delay }, "governor-delay"),
      );
  }
  if (typeof clock !== "bigint" || clock === 0n || typeof mode !== "string") return;
  const timepoint = clock - 1n;
  const [supply, quorum] = await Promise.all([
    optionalState(context, "function getPastTotalSupply(uint256) view returns (uint256)", [timepoint]),
    optionalState(context, "function quorum(uint256) view returns (uint256)", [timepoint], address),
  ]);
  const sev = c.state({ address, timepoint, mode, supply, quorum }, "governor-checkpoint");
  if (typeof supply === "bigint")
    c.set("defi.governance.votingSupplyRaw", supply.toString(), sev, {
      basis: `token voting units; ${mode}; checkpoint=${timepoint}`,
    });
  if (typeof quorum === "bigint")
    c.set("defi.governance.quorumRaw", quorum.toString(), sev, {
      basis: `governor quorum; ${mode}; checkpoint=${timepoint}`,
    });
  const to = BigInt(context.anchor.blockNumber),
    from = to > 20000n ? to - 20000n : 0n;
  const [governorLogs, tokenLogs] = await Promise.all([
    readAnalysisLogRange(address, from, to, context.signal, 8),
    readAnalysisLogRange(context.target.address as Address, from, to, context.signal, 8),
  ]);
  const proposals: Array<{ id: bigint; start: bigint; end: bigint }> = [],
    delegates = new Set<Address>();
  for (const log of [...governorLogs.logs, ...tokenLogs.logs].slice(0, 2000)) {
    if (log.removed) continue;
    try {
      const decoded = decodeEventLog({ abi: events, data: log.data, topics: log.topics });
      if (decoded.eventName === "ProposalCreated" && log.address.toLowerCase() === address.toLowerCase())
        proposals.push({ id: decoded.args.proposalId, start: decoded.args.voteStart, end: decoded.args.voteEnd });
      if (decoded.eventName === "DelegateChanged" && log.address.toLowerCase() === context.target.addressLower) {
        delegates.add(decoded.args.fromDelegate);
        delegates.add(decoded.args.toDelegate);
      }
    } catch {
      /* Other ABI events do not establish governance relationships. */
    }
  }
  const pev = c.state(
    {
      from,
      to,
      proposals,
      delegates: [...delegates],
      governorComplete: governorLogs.complete,
      tokenComplete: tokenLogs.complete,
    },
    "governance-events",
  );
  pev.sourceKind = "onchain_event";
  pev.coverage.fromBlock = from.toString();
  pev.coverage.complete = false;
  pev.coverage.policy = "Bounded recent governance logs; not a full proposal or delegate census";
  const flags = {
    partial: "incomplete_history" as const,
    flags: ["Recent event-discovered sample; anchored state; no complete historical census"],
  };
  const votes: string[] = [];
  for (const delegate of [...delegates].slice(0, 12)) {
    const [current, past] = await Promise.all([
      optionalState(context, "function getVotes(address) view returns (uint256)", [delegate]),
      optionalState(context, "function getPastVotes(address,uint256) view returns (uint256)", [delegate, timepoint]),
    ]);
    if (typeof current !== "bigint" || typeof past !== "bigint") continue;
    votes.push(`${delegate}: current=${current}; past=${past}; checkpoint=${timepoint}; clock=${mode}`);
  }
  c.set("defi.governance.delegates", votes, [pev, c.state(votes, "delegate-votes")], flags);
  const observed: string[] = [];
  for (const proposal of proposals.slice(-8).reverse()) {
    const [state, totals, pastSupply] = await Promise.all([
      optionalState(context, "function state(uint256) view returns (uint8)", [proposal.id], address),
      optionalState(
        context,
        "function proposalVotes(uint256) view returns (uint256,uint256,uint256)",
        [proposal.id],
        address,
      ),
      proposal.start < clock
        ? optionalState(context, "function getPastTotalSupply(uint256) view returns (uint256)", [proposal.start])
        : Promise.resolve(undefined),
    ]);
    observed.push(
      `proposal=${proposal.id}; state=${typeof state === "number" ? String(state) : "unknown"}; start=${proposal.start}; end=${proposal.end}; clock=${mode}`,
    );
    if (
      typeof counting === "string" &&
      counting.includes("support=bravo") &&
      Array.isArray(totals) &&
      totals.every((v: unknown) => typeof v === "bigint") &&
      typeof pastSupply === "bigint" &&
      pastSupply > 0n &&
      !c.engine.metrics.has("defi.governance.participationPct")
    ) {
      const sum = totals.reduce<InstanceType<typeof D>>((n, v: bigint) => n.plus(v.toString()), new D(0));
      c.set(
        "defi.governance.participationPct",
        sum.div(pastSupply.toString()).mul(100).toFixed(),
        [pev, c.state({ proposal, totals, pastSupply, counting }, "proposal-participation")],
        { ...flags, basis: `proposal=${proposal.id}; (against+for+abstain)/voting supply at snapshot; ${mode}` },
      );
    }
  }
  c.set("defi.governance.proposals", observed, pev, flags);
}
