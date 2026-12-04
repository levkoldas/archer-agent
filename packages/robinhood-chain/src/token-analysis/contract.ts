import { getAddress, keccak256, stringToHex, toHex, zeroAddress, type Address } from "viem";
import type { AnalysisCollectorContext } from "@robinhood-agent/token-analysis";
import { getRobinhoodChainClients } from "../networks.js";
import { BlockscoutRestClient } from "../blockscout/rest-client.js";
import { Collector, optionalState } from "./collector.js";
import { contentHash, D } from "@robinhood-agent/token-analysis";

const slot = (name: string) => toHex(BigInt(keccak256(stringToHex(`eip1967.proxy.${name}`))) - 1n, { size: 32 });
function slotAddress(value: string | undefined): Address | null {
  return value && /^0x[\da-fA-F]{64}$/.test(value) && BigInt(value) !== 0n && /^0x0{24}/i.test(value)
    ? getAddress(`0x${value.slice(-40)}`)
    : null;
}
/** Skip PUSH data; these are decoded instructions, never raw substring matches. */
export function decodedCodeSignals(code: string): string[] {
  const bytes = Buffer.from(code.slice(2), "hex"),
    found = new Set<string>();
  for (let i = 0; i < bytes.length; i++) {
    const op = bytes[i]!;
    if (op >= 0x60 && op <= 0x7f) {
      i += op - 0x5f;
      continue;
    }
    if (op === 0xf1) found.add("CALL");
    if (op === 0xfa) found.add("STATICCALL");
    if (op === 0xf4) found.add("DELEGATECALL");
    if (op === 0xf2) found.add("CALLCODE");
    if (op === 0xff) found.add("SELFDESTRUCT: effect depends on active chain fork and transaction creation scope");
  }
  return [...found];
}
export async function collectContract(context: AnalysisCollectorContext) {
  const c = new Collector("contract", context),
    client = getRobinhoodChainClients().public;
  if (!context.anchor || context.target.contractType === "not_contract")
    return c.result(context.anchor ? "not_contract" : "rpc_unavailable");
  const implementations: string[] = [],
    visited = new Set<string>();
  let current = context.target.address as Address,
    proxyType = "direct",
    truncated = false,
    cycle = false;
  for (let depth = 0; depth < 4; depth++) {
    context.signal.throwIfAborted();
    if (visited.has(current.toLowerCase())) {
      cycle = true;
      break;
    }
    visited.add(current.toLowerCase());
    const blockNumber = BigInt(context.anchor.blockNumber);
    const values = await Promise.allSettled([
      client.getCode({ address: current, blockNumber }),
      ...["implementation", "admin", "beacon"].map((name) =>
        client.getStorageAt({ address: current, slot: slot(name), blockNumber }),
      ),
    ]);
    const code = values[0]?.status === "fulfilled" ? values[0].value : undefined;
    const implSlot = values[1]?.status === "fulfilled" ? slotAddress(values[1].value) : null;
    const admin = values[2]?.status === "fulfilled" ? slotAddress(values[2].value) : null;
    const beacon = values[3]?.status === "fulfilled" ? slotAddress(values[3].value) : null;
    const ev = c.state(
      { current, code, implSlot, admin, beacon, failures: values.filter((r) => r.status === "rejected").length },
      `proxy-${depth}`,
    );
    if (code) {
      const signals = decodedCodeSignals(code);
      c.set("security.codeSignals.opcodes", signals, ev, {
        partial: "unrecognized_implementation",
        flags: [
          "PUSH immediates skipped; unreachable code and compiler metadata may remain; not proof of exploitability",
        ],
      });
      c.set("security.codeSignals.inspectedImplementations", [...visited], ev);
      if (signals.some((s) => ["CALL", "STATICCALL", "DELEGATECALL", "CALLCODE"].includes(s)))
        c.set("security.codeSignals.externalCalls", true, ev, {
          partial: "unrecognized_implementation",
          flags: ["instruction presence only; target and reachable conditions unresolved"],
        });
    }
    if (admin) {
      c.set("contract.proxy.admin", admin, ev);
      c.rows.push({
        kind: "relation",
        from: current,
        to: admin,
        relationship: "erc1967_admin",
        codeHash: null,
        verified: true,
        evidenceIds: [ev.id],
      });
    }
    let implementation = implSlot;
    if (beacon) {
      proxyType = "erc1967_beacon";
      c.set("contract.proxy.beacon", beacon, ev);
      const beaconImpl = await optionalState(context, "function implementation() view returns (address)", [], beacon);
      if (typeof beaconImpl === "string") implementation = getAddress(beaconImpl);
      else truncated = true;
    } else if (implementation) proxyType = "erc1967";
    const clone =
      typeof code === "string"
        ? /^0x363d3d373d3d3d363d73([\da-fA-F]{40})5af43d82803e903d91602b57fd5bf3$/.exec(code)
        : null;
    if (clone?.[1]) {
      implementation = getAddress(`0x${clone[1]}`);
      proxyType = "erc1167";
    }
    if (implementation) {
      implementations.push(implementation);
      c.rows.push({
        kind: "relation",
        from: current,
        to: implementation,
        relationship: "implementation",
        codeHash: code ? keccak256(code) : null,
        verified: true,
        evidenceIds: [ev.id],
      });
      current = implementation;
      if (depth === 3) truncated = true;
    } else {
      const facets = await optionalState(context, "function facetAddresses() view returns (address[])", [], current);
      if (Array.isArray(facets)) {
        proxyType = "diamond_loupe_observed";
        c.set("contract.proxy.facets", facets.slice(0, 64).map(String), ev, {
          flags: ["loupe result; facet selector semantics not independently proven"],
        });
        truncated ||= facets.length > 64;
        for (const facet of facets.slice(0, 32))
          if (typeof facet === "string")
            c.rows.push({
              kind: "relation",
              from: current,
              to: getAddress(facet),
              relationship: "diamond_facet",
              codeHash: null,
              verified: false,
              evidenceIds: [ev.id],
            });
      }
      if (values.some((v) => v.status === "rejected")) truncated = true;
      break;
    }
  }
  const graph = c.state({ implementations, proxyType, cycle, truncated }, "graph");
  c.set(
    "contract.proxy.type",
    proxyType,
    graph,
    proxyType === "direct"
      ? {
          partial: "unrecognized_implementation",
          flags: ["No recognized standard proxy; custom delegation remains possible"],
        }
      : {},
  );
  c.set("contract.proxy.implementations", implementations, graph);
  c.set("contract.proxy.cycle", cycle, graph);
  c.set("contract.proxy.truncated", truncated, graph);
  c.set("contract.dependencies.addresses", [...visited], graph);
  for (const [name, id] of [
    ["owner", "contract.authorities.owner"],
    ["pendingOwner", "contract.authorities.pendingOwner"],
  ] as const) {
    const value = await optionalState(context, `function ${name}() view returns (address)`);
    if (typeof value === "string")
      c.set(id, value, c.state({ [name]: value }, name), {
        flags: value === zeroAddress ? ["Zero owner does not rule out other privileged authorities"] : [],
      });
  }
  try {
    const result = await new BlockscoutRestClient().contract(current, context.signal),
      ev = c.add(result.evidence),
      source = result.value;
    const verified = source.is_verified ?? source.is_fully_verified;
    if (verified !== undefined) c.set("contract.verification.verified", verified, ev);
    if (source.compiler_version) c.set("contract.verification.compiler", source.compiler_version, ev);
    if (source.license_type) c.set("contract.verification.license", source.license_type, ev);
    if (source.abi) c.set("contract.verification.abiDigest", contentHash(source.abi), ev);
    const code = await client.getCode({ address: current, blockNumber: BigInt(context.anchor.blockNumber) });
    if (code)
      c.set(
        "contract.verification.codeHash",
        keccak256(code),
        c.state({ current, codeHash: keccak256(code) }, "implementation-code"),
      );
    // Role enumeration is bounded and requires an actually published ABI.
    const functions = new Set(source.abi?.filter((v) => v["type"] === "function").map((v) => v["name"]));
    if (verified) {
      // ABI names establish a published capability signal, never authorization or reachable semantics.
      for (const [metric, names] of [
        ["security.permissions.burn", ["burn", "burnFrom"]],
        ["security.permissions.confiscation", ["wipeBlacklistedAddress", "confiscate", "seize"]],
        ["security.permissions.metadataMutable", ["setName", "setSymbol", "setTokenURI", "setContractURI"]],
        ["security.restrictions.callbacks", ["transferAndCall", "transferFromAndCall", "approveAndCall", "send"]],
        ["security.codeSignals.arbitraryExecution", ["execute", "executeBatch", "multicall"]],
      ] as const) {
        const observed = names.filter((name) => functions.has(name));
        if (observed.length)
          c.set(metric, true, ev, {
            partial: "unrecognized_implementation",
            flags: [
              `Published ABI names: ${observed.join(", ")}`,
              "Function name signal only; permissions, reachability and effects require implementation review",
            ],
          });
      }
      for (const [getter, metric] of [
        ["blacklistEnabled", "security.restrictions.blacklistActive"],
        ["whitelistEnabled", "security.restrictions.whitelistActive"],
      ] as const) {
        if (!functions.has(getter)) continue;
        const value = await optionalState(context, `function ${getter}() view returns (bool)`);
        if (typeof value === "boolean")
          c.set(metric, value, c.state({ getter, value }, getter), {
            partial: "unrecognized_implementation",
            flags: ["Published getter state; transfer-path enforcement is not proven"],
          });
      }
      const supply = await optionalState(context, "function totalSupply() view returns (uint256)");
      for (const [names, metric] of [
        [["maxTransactionAmount", "maxTxAmount"], "security.restrictions.maxTransaction"],
        [["maxWalletAmount", "maxWalletSize"], "security.restrictions.maxHolding"],
      ] as const) {
        const getter = names.find((name) => functions.has(name));
        if (!getter || typeof supply !== "bigint" || supply <= 0n) continue;
        const amount = await optionalState(context, `function ${getter}() view returns (uint256)`);
        if (typeof amount === "bigint")
          c.set(
            metric,
            new D(amount.toString()).div(supply.toString()).toFixed(),
            c.state({ getter, amount, supply }, getter),
            {
              basis: "reported raw token limit divided by anchored totalSupply; excludes caller exemptions",
              partial: "unrecognized_implementation",
              flags: ["Zero getter value may disable a limit; transfer-path enforcement and exemptions require review"],
            },
          );
      }
    }
    for (const [roleGetter, metric] of [
      ["MINTER_ROLE", "minters"],
      ["BURNER_ROLE", "burners"],
      ["PAUSER_ROLE", "pausers"],
      ["DEFAULT_ADMIN_ROLE", "admins"],
    ]) {
      if (!functions.has(roleGetter) || !functions.has("getRoleMemberCount")) continue;
      const role = await optionalState(context, `function ${roleGetter}() view returns (bytes32)`);
      if (typeof role !== "string") continue;
      const count = await optionalState(context, "function getRoleMemberCount(bytes32) view returns (uint256)", [role]);
      if (typeof count !== "bigint") continue;
      const members: string[] = [];
      for (let i = 0n; i < count && i < 32n; i++) {
        const member = await optionalState(context, "function getRoleMember(bytes32,uint256) view returns (address)", [
          role,
          i,
        ]);
        if (typeof member === "string") members.push(member);
      }
      const adminRole = await optionalState(context, "function getRoleAdmin(bytes32) view returns (bytes32)", [role]);
      if (typeof adminRole === "string")
        c.set(
          "contract.authorities.roleHierarchy",
          [`${role} administered by ${adminRole}`],
          c.state({ role, adminRole }, "role-hierarchy"),
          { partial: "pagination_incomplete" },
        );
      c.set(`contract.authorities.${metric}`, members, c.state({ role, count, members }, `role-${metric}`), {
        ...(count > 32n || BigInt(members.length) !== count ? { partial: "pagination_incomplete" as const } : {}),
        flags: ["Known role only; other role identifiers may exist"],
      });
    }
    if (verified && functions.has("getMinDelay")) {
      const delay = await optionalState(context, "function getMinDelay() view returns (uint256)");
      if (typeof delay === "bigint")
        c.set("contract.governanceControls.timelockDelay", delay.toString(), c.state({ delay }, "timelock"));
    }
    if (verified && functions.has("getThreshold") && functions.has("getOwners")) {
      const owners = await optionalState(context, "function getOwners() view returns (address[])"),
        threshold = await optionalState(context, "function getThreshold() view returns (uint256)");
      const evidence = c.state({ owners, threshold }, "multisig");
      if (Array.isArray(owners))
        c.set("contract.governanceControls.multisigOwners", owners.slice(0, 64).map(String), evidence, {
          partial: "unrecognized_implementation",
          flags: ["Published ABI and state; implementation attestation still required"],
        });
      if (typeof threshold === "bigint")
        c.set("contract.governanceControls.multisigThreshold", threshold.toString(), evidence, {
          partial: "unrecognized_implementation",
        });
    }
  } catch (error) {
    c.fail(error, "contract.verification");
  }
  return c.result("unrecognized_implementation");
}
