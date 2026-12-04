import { keccak256, zeroAddress, type Address } from "viem";
import { D, units, type AnalysisCollectorContext } from "@robinhood-agent/token-analysis";
import { getEnv } from "@robinhood-agent/config";
import { discoverMarketsFromApi } from "../morpho.js";
import { getRobinhoodChainClients } from "../networks.js";
import { entriesForChain } from "../registry.js";
import { collectMetaMorphoVault } from "./vault.js";
import { collectBridgeAccounting } from "./bridge.js";
import { collectGovernor } from "./governance.js";
import { collectLighterAnalysis } from "./lighter.js";
import { Collector, assertedEvidence, optionalState } from "./collector.js";
import { loadAnalysisSourceRegistry } from "./source-registry.js";

export async function collectDefi(context: AnalysisCollectorContext) {
  const c = new Collector("defi", context),
    registry = await loadAnalysisSourceRegistry(context.sourceRegistry);
  const binding = registry.assets.find((a) => a.address.toLowerCase() === context.target.addressLower);
  if (context.target.facets.includes("vault") && context.anchor) {
    const asset = await optionalState(context, "function asset() view returns (address)");
    if (typeof asset === "string") {
      const decimals = await optionalState(context, "function decimals() view returns (uint8)", [], asset as Address);
      const totalAssets = await optionalState(context, "function totalAssets() view returns (uint256)"),
        shares = await optionalState(context, "function totalSupply() view returns (uint256)");
      const oneShare = context.target.decimals !== null ? 10n ** BigInt(context.target.decimals) : null;
      const converted = oneShare
        ? await optionalState(context, "function convertToAssets(uint256) view returns (uint256)", [oneShare])
        : undefined;
      const preview = oneShare
        ? await optionalState(context, "function previewRedeem(uint256) view returns (uint256)", [oneShare])
        : undefined;
      const deposit = await optionalState(context, "function maxDeposit(address) view returns (uint256)", [
        zeroAddress,
      ]);
      const withdraw = await optionalState(context, "function maxWithdraw(address) view returns (uint256)", [
        zeroAddress,
      ]);
      const ev = c.state(
        { asset, decimals, totalAssets, shares, oneShare, converted, preview, deposit, withdraw },
        "vault",
      );
      c.set("defi.vault.asset", asset, ev);
      if (typeof decimals === "number") c.set("defi.vault.assetDecimals", String(decimals), ev);
      for (const [id, value] of [
        ["totalAssetsRaw", totalAssets],
        ["totalSharesRaw", shares],
        ["previewRedeemRaw", preview],
        ["depositLimitRaw", deposit],
        ["withdrawLimitRaw", withdraw],
      ] as const)
        if (typeof value === "bigint")
          c.set(`defi.vault.${id}`, value.toString(), ev, {
            flags: id.includes("Limit")
              ? ["zero_address_probe; not_the_current_user_limit"]
              : id === "previewRedeemRaw"
                ? ["one_normalized_share; fee-aware_preview; not_guaranteed_execution"]
                : [],
          });
      if (typeof converted === "bigint" && typeof decimals === "number")
        c.set("defi.vault.assetsPerShare", units(converted.toString(), decimals), ev, {
          basis: "normalized_underlying_assets_per_one_normalized_share; convertToAssets_excludes_fees",
        });
    }
  }
  if (context.target.facets.includes("wrapped")) {
    const source = await optionalState(context, "function l1Address() view returns (address)");
    if (typeof source === "string") c.set("defi.wrapped.sourceAsset", source, c.state({ source }, "wrapped-source"));
    const gateway = await optionalState(context, "function l2Gateway() view returns (address)");
    if (typeof gateway === "string") c.set("defi.wrapped.bridge", gateway, c.state({ gateway }, "gateway"));
  }
  if (context.target.facets.includes("stablecoin")) {
    const paused = await optionalState(context, "function paused() view returns (bool)");
    if (typeof paused === "boolean")
      c.set("defi.stablecoin.freeze", paused, c.state({ paused }, "stablecoin-pause"), {
        flags: ["global_pause_only; per-address_freeze_rights_require_separate_evidence"],
      });
  }
  try {
    const matches = (await discoverMarketsFromApi(4663))
      .filter((m) => [m.loanToken, m.collateralToken].some((a) => a.toLowerCase() === context.target.addressLower))
      .slice(0, 20);
    const ev = c.add(
      assertedEvidence(
        "morpho",
        matches.map((m) => ({ ...m, lltv: m.lltv.toString() })),
        "https://blue-api.morpho.org/graphql",
      ),
    );
    ev.sourceKind = "market_provider";
    c.set(
      "defi.lending.markets",
      matches.map(
        (m) =>
          `${m.id}; loan=${m.loanToken}; collateral=${m.collateralToken}; LLTV=${new D(m.lltv.toString()).div("10000000000000000").toFixed()}%`,
      ),
      ev,
      {
        partial: "pagination_incomplete",
        flags: ["first_50_chain_markets_discovered; not_complete_token_market_universe"],
      },
    );
    const market = matches[0];
    if (market) {
      const options = {
        basis: `morpho_market:${market.id}`,
        flags: ["market_specific; analytics_provider_json_number_precision"],
      };
      if (market.supplyApy !== undefined)
        c.set("defi.lending.supplyApyPct", new D(market.supplyApy).mul(100).toFixed(), ev, options);
      if (market.borrowApy !== undefined)
        c.set("defi.lending.borrowApyPct", new D(market.borrowApy).mul(100).toFixed(), ev, options);
      if (market.utilization !== undefined)
        c.set("defi.lending.utilizationPct", new D(market.utilization).mul(100).toFixed(), ev, options);
      c.set("defi.lending.lltv", new D(market.lltv.toString()).div("10000000000000000").toFixed(), ev, options);
      c.set("defi.lending.oracle", market.oracle, ev);
      c.set("defi.lending.irm", market.irm, ev);
      const morpho = entriesForChain(4663).find((e) => /morpho/i.test(e.protocol) && /morpho/i.test(e.contractName));
      if (morpho) {
        const params = await optionalState(
          context,
          "function idToMarketParams(bytes32) view returns (address,address,address,address,uint256)",
          [market.id],
          morpho.address,
        );
        if (
          Array.isArray(params) &&
          String(params[0]).toLowerCase() === market.loanToken.toLowerCase() &&
          String(params[1]).toLowerCase() === market.collateralToken.toLowerCase()
        ) {
          const state = await optionalState(
            context,
            "function market(bytes32) view returns (uint128,uint128,uint128,uint128,uint128,uint128)",
            [market.id],
            morpho.address,
          );
          if (Array.isArray(state) && typeof state[0] === "bigint" && typeof state[2] === "bigint" && state[0] > 0n)
            c.set(
              "defi.lending.utilizationPct",
              new D(state[2].toString()).div(state[0].toString()).mul(100).toFixed(),
              c.state({ marketId: market.id, params, state }, "morpho-state"),
              { basis: `morpho_market:${market.id}; anchored_totalBorrowAssets/totalSupplyAssets` },
            );
        }
      }
    }
  } catch (error) {
    c.fail(error, "defi.lending");
  }
  for (const bound of binding?.contracts ?? []) {
    if (!context.anchor) break;
    try {
      const code = await getRobinhoodChainClients().public.getCode({
        address: bound.address as Address,
        blockNumber: BigInt(context.anchor.blockNumber),
      });
      if (!code || keccak256(code).toLowerCase() !== bound.expectedCodeHash.toLowerCase()) continue;
      const address = bound.address as Address;
      const relationship = c.state(
        { address, kind: bound.kind, codeHash: bound.expectedCodeHash, reviewedAt: bound.reviewedAt },
        "reviewed-related-contract",
      );
      c.rows.push({
        kind: "relation",
        from: context.target.address,
        to: address,
        relationship: bound.kind,
        codeHash: bound.expectedCodeHash,
        verified: true,
        evidenceIds: [relationship.id],
      });
      if (bound.kind === "vesting_wallet") {
        const start = await optionalState(context, "function start() view returns (uint256)", [], address),
          duration = await optionalState(context, "function duration() view returns (uint256)", [], address),
          beneficiary = await optionalState(context, "function owner() view returns (address)", [], address),
          releasable = await optionalState(
            context,
            "function releasable(address) view returns (uint256)",
            [context.target.address],
            address,
          ),
          balance = await optionalState(context, "function balanceOf(address) view returns (uint256)", [address]);
        const ev = c.state(
          { address, codeHash: bound.expectedCodeHash, start, duration, beneficiary, releasable, balance },
          "vesting",
        );
        c.set("supply.vesting.contracts", [address], ev);
        if (typeof beneficiary === "string") c.set("supply.vesting.beneficiary", beneficiary, ev);
        if (typeof start === "bigint" && start < 100000000000n)
          c.set("supply.vesting.start", new Date(Number(start) * 1000).toISOString(), ev);
        if (typeof duration === "bigint") c.set("supply.vesting.durationSeconds", duration.toString(), ev);
        if (typeof releasable === "bigint") c.set("supply.vesting.releasableRaw", releasable.toString(), ev);
        if (typeof balance === "bigint") c.set("supply.vesting.balanceRaw", balance.toString(), ev);
        const timestamp = BigInt(Math.floor(Date.parse(context.anchor.blockTimestamp) / 1000));
        if (
          typeof start === "bigint" &&
          typeof duration === "bigint" &&
          start + duration > timestamp &&
          start + duration < 100000000000n
        ) {
          const next = timestamp < start ? start : timestamp + 1n;
          const [nowVested, nextVested] = await Promise.all([
            optionalState(
              context,
              "function vestedAmount(address,uint64) view returns (uint256)",
              [context.target.address, timestamp],
              address,
            ),
            optionalState(
              context,
              "function vestedAmount(address,uint64) view returns (uint256)",
              [context.target.address, next],
              address,
            ),
          ]);
          if (typeof nowVested === "bigint" && typeof nextVested === "bigint" && nextVested >= nowVested) {
            const schedule = c.state({ address, timestamp, next, nowVested, nextVested }, "vesting-next-observation");
            c.set("supply.vesting.nextUnlock", new Date(Number(next) * 1000).toISOString(), schedule, {
              partial: "incomplete_history",
              flags: ["Next schedule observation; linear accrual may round to zero; not an automatic token transfer"],
            });
            c.set("supply.vesting.nextUnlockRaw", (nextVested - nowVested).toString(), schedule, {
              basis: "incremental vested amount at next observation; current allocation only",
            });
          }
        }
        c.set("supply.vesting.revocable", false, ev, {
          flags: [
            "Reviewed OpenZeppelin VestingWallet runtime binding; transferable ownership is separate from revocation",
          ],
        });
      }
      if (bound.kind === "meta_morpho_vault") await collectMetaMorphoVault(context, c, address);
      if (
        bound.kind === "locker" &&
        bound.sourceAsset &&
        context.priorRows.some(
          (r) =>
            r.kind === "pool" &&
            r.verified &&
            r.poolType === "v2" &&
            r.address.toLowerCase() === bound.sourceAsset!.toLowerCase(),
        )
      ) {
        const [start, duration, owner, balance] = await Promise.all([
          optionalState(context, "function start() view returns (uint256)", [], address),
          optionalState(context, "function duration() view returns (uint256)", [], address),
          optionalState(context, "function owner() view returns (address)", [], address),
          optionalState(
            context,
            "function balanceOf(address) view returns (uint256)",
            [address],
            bound.sourceAsset as Address,
          ),
        ]);
        const ev = c.state(
          { address, sourceAsset: bound.sourceAsset, start, duration, owner, balance },
          "vesting-wallet-lp-lock",
        );
        if (typeof balance === "bigint")
          c.set(
            "liquidity.controls.locks",
            [`Reviewed VestingWallet ${address}: ${balance} raw v2 LP units of ${bound.sourceAsset}`],
            ev,
          );
        if (typeof start === "bigint" && typeof duration === "bigint" && start + duration < 100000000000n)
          c.set("liquidity.controls.lockExpiry", new Date(Number(start + duration) * 1000).toISOString(), ev);
        if (typeof owner === "string")
          c.set(
            "liquidity.controls.withdrawalRights",
            [
              `LP units vest to transferable owner ${owner}; v2 LP redemption follows release; no inference about v3/v4 position locks`,
            ],
            ev,
          );
      }
      if (bound.kind === "governor") await collectGovernor(context, c, address);
      if (bound.kind === "safe") {
        const [owners, threshold] = await Promise.all([
          optionalState(context, "function getOwners() view returns (address[])", [], address),
          optionalState(context, "function getThreshold() view returns (uint256)", [], address),
        ]);
        const ev = c.state({ address, owners, threshold, codeHash: bound.expectedCodeHash }, "safe-controls");
        if (Array.isArray(owners) && owners.every((v: unknown) => typeof v === "string"))
          c.set("contract.governanceControls.multisigOwners", owners.slice(0, 64), ev, {
            basis: `reviewed safe ${address}`,
          });
        if (typeof threshold === "bigint")
          c.set("contract.governanceControls.multisigThreshold", threshold.toString(), ev, {
            basis: `reviewed safe ${address}`,
          });
      }
      if (bound.kind === "timelock") {
        const delay = await optionalState(context, "function getMinDelay() view returns (uint256)", [], address);
        if (typeof delay === "bigint")
          c.set(
            "contract.governanceControls.timelockDelay",
            delay.toString(),
            c.state({ address, delay }, "timelock-delay"),
          );
      }
      if (bound.kind === "bridge_escrow" || bound.kind === "treasury") {
        const balance = await optionalState(context, "function balanceOf(address) view returns (uint256)", [address]);
        if (typeof balance === "bigint")
          c.set(
            bound.kind === "treasury" ? "supply.allocation.treasuryBalanceRaw" : "defi.wrapped.escrowRaw",
            balance.toString(),
            c.state({ address, balance }, bound.kind),
          );
      }
    } catch {
      /* Unknown/incompatible custom contracts are explicitly uncovered. */
    }
  }
  if (binding?.bridge) {
    try {
      await collectBridgeAccounting(context, c, binding.bridge);
    } catch (error) {
      c.fail(error, "defi.wrapped");
    }
  }
  if (binding?.lighter && binding.lighter.network === getEnv().LIGHTER_NETWORK) {
    try {
      await collectLighterAnalysis(context, c, binding.lighter);
    } catch (error) {
      c.fail(error, "defi.derivatives");
    }
  }
  return c.result(binding ? "not_indexed" : "unverified_binding");
}
