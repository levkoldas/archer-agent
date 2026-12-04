import { loadAnalysisSourceRegistry } from "./source-registry.js";
import { erc20Abi, getAddress, hexToString, keccak256, zeroAddress } from "viem";
import type { AnalysisCollectorContext } from "@robinhood-agent/token-analysis";
import { getRobinhoodChainClients } from "../networks.js";
import { rhjClient } from "../stock-tokens/rhj-client.js";
import { ROBINHOOD_CHAIN_USDG, ROBINHOOD_CHAIN_WETH } from "../contracts.js";
import { BlockscoutRestClient } from "../blockscout/rest-client.js";
import { Collector, assertedEvidence, optionalState } from "./collector.js";

export async function collectIdentity(context: AnalysisCollectorContext) {
  const c = new Collector("identity", context),
    target = context.target;
  const registry = context.readMemo.read("rhj:assets:v3", (signal) => rhjClient.getAssetsObservation({ signal }), context.signal).then(
    (value) => ({ value: value.observation.payload, observedAt: value.observation.originObservedAt }),
    () => ({ value: null, observedAt: null }),
  );
  try {
    const client = getRobinhoodChainClients().public;
    if ((await client.getChainId()) !== 4663) {
      c.fail(new Error("wrong_chain"));
      for (const id of ["identity.contract.codePresent", "identity.contract.codeHash"])
        c.missing(id, "unsupported_chain");
    } else {
      const block = await client.getBlock({ blockTag: "latest" });
      if (!block.hash || block.number === null) throw new Error("Missing anchor");
      context.anchor = {
        chainId: 4663,
        blockNumber: block.number.toString(),
        blockHash: block.hash,
        blockTimestamp: new Date(Number(block.timestamp) * 1000).toISOString(),
        finality: "latest",
        finalityEvidenceIds: [],
      };
      const code = await client.getCode({ address: target.address as `0x${string}`, blockNumber: block.number });
      const evidence = c.state({ blockNumber: block.number, blockHash: block.hash, code: code ?? "0x" }, "identity");
      context.anchor.finalityEvidenceIds.push(evidence.id);
      const present = Boolean(code && code !== "0x") && target.address !== zeroAddress;
      c.set("identity.contract.codePresent", present, evidence);
      if (!present) target.contractType = "not_contract";
      else {
        c.set("identity.contract.codeHash", keccak256(code!), evidence);
        const metadata = await client.multicall({
          contracts: ["name", "symbol", "decimals", "totalSupply"].map((functionName) => ({
            address: target.address as `0x${string}`,
            abi: erc20Abi,
            functionName,
          })),
          blockNumber: block.number,
          allowFailure: true,
        });
        let name = metadata[0]?.status === "success" ? metadata[0].result : undefined,
          symbol = metadata[1]?.status === "success" ? metadata[1].result : undefined;
        if (typeof name !== "string") {
          const legacy = await optionalState(context, "function name() view returns (bytes32)");
          if (typeof legacy === "string")
            try {
              name = hexToString(legacy as `0x${string}`, { size: 32 }).replace(/\0/g, "");
            } catch {
              /* Nonstandard metadata remains unknown. */
            }
        }
        if (typeof symbol !== "string") {
          const legacy = await optionalState(context, "function symbol() view returns (bytes32)");
          if (typeof legacy === "string")
            try {
              symbol = hexToString(legacy as `0x${string}`, { size: 32 }).replace(/\0/g, "");
            } catch {
              /* Nonstandard metadata remains unknown. */
            }
        }
        target.name = typeof name === "string" ? name.slice(0, 256) : null;
        target.symbol = typeof symbol === "string" ? symbol.slice(0, 64) : null;
        const decimals = metadata[2]?.status === "success" ? metadata[2].result : null;
        target.decimals = typeof decimals === "number" && decimals >= 0 && decimals <= 255 ? decimals : null;
        const ev = c.state(
          {
            name: target.name,
            symbol: target.symbol,
            decimals: target.decimals,
            totalSupply: metadata[3]?.status === "success" ? metadata[3].result : null,
          },
          "metadata",
        );
        if (target.name !== null) c.set("identity.metadata.name", target.name, ev);
        if (target.symbol !== null) c.set("identity.metadata.symbol", target.symbol, ev);
        if (target.decimals !== null) c.set("identity.metadata.decimals", String(target.decimals), ev);
        c.set(
          "identity.metadata.unicodeSignals",
          /[^\x20-\x7e]/.test(`${target.name ?? ""}${target.symbol ?? ""}`)
            ? ["Non-ASCII metadata; inspect the full contract address for lookalikes"]
            : [],
          ev,
        );
        const [supports165, rejectsInvalid] = await Promise.all([
          optionalState(context, "function supportsInterface(bytes4) view returns (bool)", ["0x01ffc9a7"]),
          optionalState(context, "function supportsInterface(bytes4) view returns (bool)", ["0xffffffff"]),
        ]);
        if (typeof supports165 === "boolean" && typeof rejectsInvalid === "boolean")
          c.set(
            "identity.standard.erc165",
            supports165 && !rejectsInvalid,
            c.state({ supports165, rejectsInvalid }, "erc165-probes"),
            { flags: ["ERC165 interface and invalid-interface probes; not proof of every claimed interface"] },
          );
        const nft = await optionalState(context, "function supportsInterface(bytes4) view returns (bool)", [
          "0x80ac58cd",
        ]);
        const multi = await optionalState(context, "function supportsInterface(bytes4) view returns (bool)", [
          "0xd9b67a26",
        ]);
        const balance = await optionalState(context, "function balanceOf(address) view returns (uint256)", [
          zeroAddress,
        ]);
        const fungible =
          metadata[3]?.status === "success" && typeof metadata[3].result === "bigint" && typeof balance === "bigint";
        target.contractType =
          nft === true || multi === true
            ? fungible
              ? "mixed"
              : nft === true
                ? "erc721"
                : "erc1155"
            : fungible
              ? "erc20"
              : "unknown";
        c.set("identity.standard.erc20", fungible, ev, {
          partial: "unsupported_standard",
          flags: ["core_getter_behavior_only; full_transfer_semantics_not_proven"],
        });
        const asset = await optionalState(context, "function asset() view returns (address)");
        const totalAssets = await optionalState(context, "function totalAssets() view returns (uint256)");
        if (typeof asset === "string" && typeof totalAssets === "bigint" && fungible) {
          target.contractType = "erc4626";
          target.facets.push("vault");
          c.set("identity.standard.erc4626", true, c.state({ asset, totalAssets }, "vault-probes"), {
            flags: ["ABI-backed getters; accounting not audited"],
          });
          c.set("identity.relatedAssets.underlyingAsset", asset, ev);
        }
        const domain = await optionalState(context, "function DOMAIN_SEPARATOR() view returns (bytes32)");
        if (typeof domain === "string")
          c.set("identity.standard.permit", true, c.state({ domain }, "permit"), {
            partial: "unrecognized_implementation",
            flags: ["domain separator alone does not establish permit semantics"],
          });
        const votes = await optionalState(context, "function getVotes(address) view returns (uint256)", [zeroAddress]);
        if (typeof votes === "bigint") {
          target.facets.push("governance");
          c.set("identity.standard.votes", true, c.state({ votes }, "votes"), {
            flags: ["getVotes read; governor relationship requires verification"],
          });
        }
      }
    }
  } catch {
    c.missing("identity.contract.codePresent", "rpc_unavailable");
  }
  try {
    const assets = (await registry).value;
    if (!assets) throw new Error("registry_unavailable");
    const asset = assets.find((a) =>
      a.deployments.some((d) => d.chainId === 4663 && d.address.toLowerCase() === target.addressLower),
    );
    const evidence = c.add(
      assertedEvidence(
        "rhj-assets",
        asset ?? { address: target.address, member: false },
        "https://docs.robinhood.com/chain/stock-token-apis/",
        asset?.generatedAt ?? null,
        (await registry).observedAt!,
      ),
    );
    target.issuerStatus = asset ? "robinhood_registry_listed" : "unverified";
    target.onchainIdentity = asset ? "unavailable" : "not_applicable";
    c.set("identity.authenticity.registryMember", Boolean(asset), evidence);
    if (asset) {
      target.assetUid = asset.uid;
      target.facets.push("stock");
      c.set("identity.authenticity.uid", asset.uid, evidence);
      c.set("identity.authenticity.deploymentMatch", true, evidence);
      c.set(
        "identity.relatedAssets.deployments",
        asset.deployments.map((d) => `${d.chainId}:${getAddress(d.address)}`).slice(0, 64),
        evidence,
      );
      c.set("identity.authenticity.registryVersion", asset.sourceVersion ?? evidence.normalizedHash, evidence);
      if (asset.isin) c.set("identity.relatedAssets.isin", asset.isin, evidence);
      const uid = await optionalState(context, "function uid() view returns (bytes32)");
      if (typeof uid === "string") {
        target.onchainIdentity = uid.toLowerCase() === asset.uid.toLowerCase() ? "verified" : "mismatch";
        if (target.onchainIdentity === "mismatch") target.issuerStatus = "conflict";
        c.set(
          "identity.authenticity.verification",
          target.onchainIdentity,
          c.state({ uid, officialUid: asset.uid }, "uid"),
        );
      } else c.missing("identity.authenticity.verification", "rpc_unavailable");
      c.set(
        "identity.metadata.mismatch",
        Boolean((target.name && target.name !== asset.name) || (target.symbol && target.symbol !== asset.symbol)),
        evidence,
      );
    }
    c.set("identity.provenance.officialIssuerStatus", target.issuerStatus, evidence);
  } catch {
    c.missing("identity.authenticity.registryMember", "registry_unavailable");
  }
  if (target.addressLower === ROBINHOOD_CHAIN_WETH.toLowerCase()) {
    target.facets.push("wrapped");
    if (target.issuerStatus === "unverified") target.issuerStatus = "known_ecosystem_asset";
  }
  if (target.addressLower === ROBINHOOD_CHAIN_USDG.toLowerCase()) {
    target.facets.push("stablecoin");
    if (target.issuerStatus === "unverified") target.issuerStatus = "known_ecosystem_asset";
  }
  try {
    const result = await new BlockscoutRestClient().address(target.address, context.signal),
      ev = c.add(result.evidence);
    if (result.value.creator_address_hash) c.set("identity.contract.creator", result.value.creator_address_hash, ev);
    if (result.value.creation_transaction_hash) {
      c.set("identity.contract.deploymentTransaction", result.value.creation_transaction_hash, ev);
      if (context.anchor) {
        const client = getRobinhoodChainClients().public,
          receipt = await client.getTransactionReceipt({
            hash: result.value.creation_transaction_hash as `0x${string}`,
          });
        if (receipt.blockNumber <= BigInt(context.anchor.blockNumber)) {
          const block = await client.getBlock({ blockHash: receipt.blockHash }),
            proof = c.state(
              {
                transactionHash: receipt.transactionHash,
                blockHash: receipt.blockHash,
                blockNumber: receipt.blockNumber,
              },
              "creation-receipt",
            );
          proof.blockNumber = receipt.blockNumber.toString();
          proof.blockHash = receipt.blockHash;
          proof.transactionHash = receipt.transactionHash;
          c.set("identity.contract.deploymentBlock", receipt.blockNumber.toString(), [ev, proof]);
          c.set("identity.contract.deploymentTime", new Date(Number(block.timestamp) * 1000).toISOString(), [
            ev,
            proof,
          ]);
          c.set(
            "identity.contract.creationMethod",
            receipt.contractAddress?.toLowerCase() === target.addressLower
              ? "top_level_create"
              : "internal_creation; opcode unresolved",
            [ev, proof],
          );
        }
      }
    }
    if (result.value.is_verified !== undefined)
      c.set(
        "identity.provenance.sourceVerification",
        result.value.is_verified ? "explorer_verified" : "not_verified_by_explorer",
        ev,
      );
  } catch (error) {
    c.fail(error, "identity.contract.deployment");
  }
  try {
    const sourceRegistry = await loadAnalysisSourceRegistry(context.sourceRegistry),
      reviewed = sourceRegistry.assets.find((a) => a.address.toLowerCase() === target.addressLower);
    if (reviewed) target.facets.push(...reviewed.facets);
  } catch {
    /* Invalid optional mappings cannot change identity established by chain state. */
  }
  target.facets = [...new Set(target.facets)];
  return { ...c.result("unresolved_identity"), target, anchor: context.anchor };
}
