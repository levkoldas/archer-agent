import type { Address } from "viem";
import { D, type AnalysisCollectorContext } from "@robinhood-agent/token-analysis";
import { optionalState, type Collector } from "./collector.js";
/** MetaMorpho V1 only; caller has verified the exact runtime and target-vault binding. */
export async function collectMetaMorphoVault(context: AnalysisCollectorContext, c: Collector, address: Address) {
  if (address.toLowerCase() !== context.target.addressLower) return;
  const [manager, fee, supplyLength, withdrawLength, morpho] = await Promise.all([
    optionalState(context, "function curator() view returns (address)", [], address),
    optionalState(context, "function fee() view returns (uint96)", [], address),
    optionalState(context, "function supplyQueueLength() view returns (uint256)", [], address),
    optionalState(context, "function withdrawQueueLength() view returns (uint256)", [], address),
    optionalState(context, "function MORPHO() view returns (address)", [], address),
  ]);
  const ev = c.state({ address, manager, fee, supplyLength, withdrawLength, morpho }, "metamorpho-config");
  if (typeof manager === "string")
    c.set("defi.vault.manager", manager, ev, {
      flags: ["Curator; owner/allocator/guardian have separate authorities"],
    });
  if (typeof fee === "bigint")
    c.set(
      "defi.vault.fees",
      [
        `${new D(fee.toString()).div("10000000000000000").toFixed()}% of accrued interest; MetaMorpho V1 performance fee`,
      ],
      ev,
    );
  const queues: string[] = [],
    composition: string[] = [];
  for (const [name, length] of [
    ["supplyQueue", supplyLength],
    ["withdrawQueue", withdrawLength],
  ] as const) {
    if (typeof length !== "bigint") continue;
    for (let index = 0n; index < length && index < 6n; index++) {
      const id = await optionalState(context, `function ${name}(uint256) view returns (bytes32)`, [index], address);
      if (typeof id !== "string") continue;
      queues.push(`${name}[${index}]=${id}`);
      if (name === "withdrawQueue" && typeof morpho === "string") {
        const position = await optionalState(
          context,
          "function position(bytes32,address) view returns (uint256,uint128,uint128)",
          [id, address],
          morpho as Address,
        );
        if (Array.isArray(position) && typeof position[0] === "bigint")
          composition.push(
            `market=${id}; supplySharesRaw=${position[0]}; not normalized assets or percentage allocation`,
          );
      }
    }
  }
  const qev = c.state({ queues, composition, supplyLength, withdrawLength }, "metamorpho-allocation");
  if (queues.length)
    c.set("defi.vault.queue", queues.join("; ").slice(0, 1024), qev, {
      partial: "pagination_incomplete",
      flags: ["First six markets in each queue; supply and withdrawal priority differ"],
    });
  if (composition.length)
    c.set("defi.vault.composition", composition, qev, {
      partial: "pagination_incomplete",
      flags: ["Bounded withdrawal queue positions; raw Morpho supply shares, not NAV weights"],
    });
}
