import { erc20Abi, keccak256, type Address } from "viem";
import { D, type AnalysisCollectorContext } from "@robinhood-agent/token-analysis";
import { getEthereumClients, getRobinhoodChainClients } from "../networks.js";
import { optionalState, prior, type Collector } from "./collector.js";
import type { AnalysisSourceRegistry } from "./source-registry.js";
import { AnalysisProviderError } from "./http.js";

export async function collectBridgeAccounting(
  context: AnalysisCollectorContext,
  c: Collector,
  binding: NonNullable<AnalysisSourceRegistry["assets"][number]["bridge"]>,
) {
  if (!context.anchor || context.target.decimals === null) return;
  const l1 = getEthereumClients().public,
    l2 = getRobinhoodChainClients().public;
  if ((await l1.getChainId()) !== 1) throw new AnalysisProviderError("unsupported_chain", "ethereum-rpc");
  const block = await l1.getBlock({ blockTag: "finalized" });
  const l2Code = await l2.getCode({
    address: context.target.address as Address,
    blockNumber: BigInt(context.anchor.blockNumber),
  });
  const escrow = binding.sourceEscrow as Address,
    asset = binding.sourceAsset as Address;
  const l1Code = await l1.getCode({ address: escrow, blockNumber: block.number });
  if (
    !l1Code ||
    !l2Code ||
    keccak256(l1Code).toLowerCase() !== binding.expectedEscrowCodeHash.toLowerCase() ||
    keccak256(l2Code).toLowerCase() !== binding.expectedRepresentationCodeHash.toLowerCase()
  )
    throw new AnalysisProviderError("unverified_binding", "bridge");
  const declared = await optionalState(context, "function l1Address() view returns (address)");
  if (typeof declared !== "string" || declared.toLowerCase() !== asset.toLowerCase())
    throw new AnalysisProviderError("unverified_binding", "bridge");
  const [balance, decimals] = await Promise.all([
    l1.readContract({
      address: asset,
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [escrow],
      blockNumber: block.number,
    }),
    l1.readContract({ address: asset, abi: erc20Abi, functionName: "decimals", blockNumber: block.number }),
  ]);
  const ev = c.state(
    {
      chainId: 1,
      blockNumber: block.number,
      blockHash: block.hash,
      asset,
      escrow,
      codeHash: binding.expectedEscrowCodeHash,
      balance,
      decimals,
      reviewedAt: binding.reviewedAt,
    },
    "ethereum-bridge-accounting",
  );
  ev.provider = "ethereum-rpc";
  ev.chainId = 1;
  ev.blockNumber = block.number.toString();
  ev.blockHash = block.hash;
  ev.sourceUrl = `https://etherscan.io/address/${escrow}`;
  ev.sourceAsOf = new Date(Number(block.timestamp) * 1000).toISOString();
  ev.coverage.fromBlock = block.number.toString();
  ev.coverage.toBlock = block.number.toString();
  ev.coverage.from = ev.sourceAsOf;
  ev.coverage.to = ev.sourceAsOf;
  ev.coverage.policy =
    "Finalized Ethereum source escrow paired with separately anchored L2 representation; in-flight messages and other destinations are not netted";
  const flags = {
    partial: "incomplete_history" as const,
    flags: [
      "Reviewed source/representation binding; separate chain timestamps; in-flight deposits and withdrawals are not reconciled",
    ],
  };
  c.set("supply.crossChain.sourceAsset", `eip155:1/erc20:${asset}`, ev, flags);
  c.set("supply.crossChain.escrowRaw", balance.toString(), ev, {
    ...flags,
    basis: `chain=1; sourceDecimals=${decimals}; escrow=${escrow}`,
  });
  c.set("defi.wrapped.sourceAsset", `eip155:1/erc20:${asset}`, ev, flags);
  c.set("defi.wrapped.escrowRaw", balance.toString(), ev, { ...flags, basis: `chain=1; sourceDecimals=${decimals}` });
  const representation = prior(context, "supply.current.totalRaw");
  if (typeof representation === "string") {
    const rev = c.state(
      { representation, decimals: context.target.decimals, codeHash: binding.expectedRepresentationCodeHash },
      "bridge-representation",
    );
    c.set("supply.crossChain.representationRaw", representation, rev, flags);
    // Equality is an observed accounting check, never a statement about redeemability or aggregate cross-chain supply.
    const equal = new D(balance.toString())
      .div(new D(10).pow(decimals))
      .eq(new D(representation).div(new D(10).pow(context.target.decimals)));
    c.set("supply.crossChain.reconciled", equal, [ev, rev], {
      ...flags,
      basis:
        "normalized source escrow == this L2 representation at separately named anchors; excludes other representations and in-flight messages",
    });
  }
}
