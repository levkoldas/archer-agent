import { decodeEventLog, erc721Abi, zeroAddress, type Hex } from "viem";
import { D, type AnalysisCollectorContext } from "@robinhood-agent/token-analysis";
import { getRobinhoodChainClients } from "../networks.js";
import { attestCompatibleInstantLaunchStrategy } from "../token-launch/flexible-strategy.js";
import { strategyEvents, reconcileTokenLaunchEvents } from "../token-launch/receipt.js";
import { type Collector, prior, optionalState } from "./collector.js";
export async function collectPublicLaunch(context: AnalysisCollectorContext, c: Collector) {
  const tx = prior(context, "identity.contract.deploymentTransaction");
  if (typeof tx !== "string" || !/^0x[\da-fA-F]{64}$/.test(tx) || !context.anchor) return;
  const client = getRobinhoodChainClients().public,
    receipt = await client.getTransactionReceipt({ hash: tx as Hex });
  if (receipt.status !== "success" || receipt.blockNumber > BigInt(context.anchor.blockNumber)) return;
  for (const log of receipt.logs.slice(0, 100)) {
    const decoded = (() => {
      try {
        return decodeEventLog({ abi: strategyEvents, data: log.data, topics: log.topics });
      } catch {
        return null;
      }
    })();
    if (!decoded || decoded.args.token.toLowerCase() !== context.target.addressLower) continue;
    const snapshot = await attestCompatibleInstantLaunchStrategy(client, log.address, {
      blockNumber: receipt.blockNumber,
    });
    let beneficiary: `0x${string}` | null = null;
    if (snapshot.beneficiaryVaultEnabled)
      for (const event of receipt.logs.filter(
        (e) => e.address.toLowerCase() === snapshot.beneficiaryVault.toLowerCase(),
      ))
        try {
          const transfer = decodeEventLog({ abi: erc721Abi, data: event.data, topics: event.topics });
          if (transfer.eventName === "Transfer" && transfer.args.from === zeroAddress) beneficiary = transfer.args.to;
        } catch {
          /* Exact ERC721 events only. */
        }
    const reconciled = reconcileTokenLaunchEvents(receipt.logs, {
      tokenAddress: context.target.address as `0x${string}`,
      poolId: decoded.args.poolId,
      feeBeneficiary: beneficiary,
      strategyVariant:
        snapshot.source === "user_deployed"
          ? "user_deployed"
          : snapshot.beneficiaryVaultEnabled
            ? "canonical_fees_on"
            : "canonical_fees_off",
      strategySnapshot: snapshot,
    });
    const ev = c.state({ snapshot, reconciled, receiptHash: receipt.blockHash }, "launch-attestation");
    ev.sourceKind = "onchain_event";
    ev.blockNumber = receipt.blockNumber.toString();
    ev.blockHash = receipt.blockHash;
    ev.transactionHash = receipt.transactionHash;
    ev.logIndex = log.logIndex;
    ev.coverage.policy =
      "Compatible strategy and actual fee splitter attested at canonical creation receipt; launch configuration, not current position ownership";
    c.rows.push({
      kind: "launch",
      launchId: null,
      visibility: "public",
      strategy: snapshot.strategy,
      feeSplitter: snapshot.feeSplitter,
      beneficiaryVault: snapshot.beneficiaryVault,
      strategyCodeHash: snapshot.strategyCodeHash,
      poolId: reconciled.poolId,
      receiptBlockNumber: receipt.blockNumber.toString(),
      receiptBlockHash: receipt.blockHash,
      transactionHash: receipt.transactionHash,
      supplyRaw: snapshot.totalSupplyRaw,
      feePips: snapshot.lpFee,
      tickSpacing: snapshot.tickSpacing,
      initialTick: snapshot.initialTick,
      beneficiaryTokenId: reconciled.beneficiaryTokenId,
      feeSplits: snapshot.feeSplits,
      evidenceIds: [ev.id],
    });
    context.target.launchProvenance = "archer_attested";
    context.target.facets = [...new Set([...context.target.facets, "launchpad" as const])];
    c.set("identity.provenance.launchProvenance", "archer_attested", ev);
    for (const [id, value] of Object.entries({
      factory: snapshot.launcher,
      strategy: snapshot.strategy,
      feeSplitter: snapshot.feeSplitter,
      beneficiaryVault: snapshot.beneficiaryVault,
      supplyRaw: snapshot.totalSupplyRaw,
      initialPrice: new D(1).div(new D("1.0001").pow(snapshot.initialTick)).toFixed(),
      lpCustody: snapshot.feeSplitter,
    }))
      c.set(`liquidity.launch.${id}`, value, ev, {
        flags: ["creation_receipt_configuration; current control requires separate evidence"],
      });
    c.set(
      "liquidity.launch.feeSplits",
      snapshot.feeSplits.map(
        (f) => `${f.recipient}: ${f.nativeBps} native bps / ${f.tokenBps} token bps; callback=${f.useCallback}`,
      ),
      ev,
    );
    const current = await attestCompatibleInstantLaunchStrategy(client, snapshot.strategy, {
      blockNumber: BigInt(context.anchor.blockNumber),
    });
    let positionId: bigint | null = null;
    for (const event of receipt.logs.filter(
      (e) => e.address.toLowerCase() === snapshot.positionManager.toLowerCase(),
    )) {
      try {
        const transfer = decodeEventLog({ abi: erc721Abi, data: event.data, topics: event.topics });
        if (
          transfer.eventName === "Transfer" &&
          transfer.args.from.toLowerCase() === snapshot.strategy.toLowerCase() &&
          transfer.args.to.toLowerCase() === snapshot.feeSplitter.toLowerCase()
        )
          positionId = transfer.args.tokenId;
      } catch {
        /* Only the attested receipt position establishes custody. */
      }
    }
    if (positionId !== null) {
      const owner = await optionalState(
        context,
        "function ownerOf(uint256) view returns (address)",
        [positionId],
        current.positionManager,
      );
      const custody = c.state({ current, positionId, owner }, "current-launch-custody");
      if (typeof owner === "string")
        c.set(
          "liquidity.controls.lpCustody",
          [`v4 position ${positionId}; position manager ${current.positionManager}; owner ${owner}`],
          custody,
        );
      if (typeof owner === "string" && owner.toLowerCase() === current.feeSplitter.toLowerCase()) {
        c.set(
          "liquidity.controls.locks",
          [`position ${positionId}: permanent custody in runtime-attested FeeSplitter ${current.feeSplitter}`],
          custody,
        );
        c.set("liquidity.controls.lockExpiry", "No expiry in attested immutable FeeSplitter implementation", custody);
        c.set(
          "liquidity.controls.withdrawalRights",
          [
            "Attested FeeSplitter has no position transfer or principal withdrawal path; permissionless liquidity increases are supported",
          ],
          custody,
        );
        c.set(
          "liquidity.launch.withdrawalRights",
          ["Principal is nonwithdrawable under the attested FeeSplitter runtime; fees have separate collection rights"],
          custody,
        );
        const rights = [
          "Anyone can collect accrued fees into immutable native/token splits; configured callbacks can revert collection",
        ];
        if (current.beneficiaryNftStandard && reconciled.beneficiaryTokenId) {
          const id = BigInt(reconciled.beneficiaryTokenId),
            beneficiaryOwner = await optionalState(
              context,
              "function ownerOf(uint256) view returns (address)",
              [id],
              current.beneficiaryVault,
            );
          const amounts = await optionalState(
            context,
            "function amounts(uint256) view returns (uint128,uint128)",
            [id],
            current.beneficiaryVault,
          );
          if (typeof beneficiaryOwner === "string")
            rights.push(
              `Beneficiary NFT ${id} owner ${beneficiaryOwner}; accrued vault amounts ${Array.isArray(amounts) ? amounts.map(String).join(" native/token raw; ") : "unavailable"}`,
            );
          c.set("liquidity.controls.feeClaimRights", rights, [
            custody,
            c.state({ beneficiaryOwner, amounts, id }, "current-beneficiary-rights"),
          ]);
        } else c.set("liquidity.controls.feeClaimRights", rights, custody);
      }
    }
    c.set(
      "security.fees.lpFeePct",
      new D(current.lpFee).div(10000).toFixed(),
      c.state({ feePips: current.lpFee }, "launch-lp-fee"),
      { basis: "LP swap fee in percent; creator split applies to fees, not trade notional" },
    );
    break;
  }
}
