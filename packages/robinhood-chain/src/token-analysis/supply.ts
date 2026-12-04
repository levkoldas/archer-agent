import type { AnalysisCollectorContext } from "@robinhood-agent/token-analysis";
import { units } from "@robinhood-agent/token-analysis";
import { Collector, optionalState, prior } from "./collector.js";
export async function collectSupply(context: AnalysisCollectorContext) {
  const c = new Collector("supply", context);
  if (!context.anchor) return c.result("rpc_unavailable");
  const supply = await optionalState(context, "function totalSupply() view returns (uint256)");
  if (typeof supply === "bigint") {
    const ev = c.state({ supply }, "supply");
    c.set("supply.current.totalRaw", supply.toString(), ev);
    if (context.target.decimals !== null)
      c.set("supply.current.totalTokens", units(supply.toString(), context.target.decimals), ev);
    else c.missing("supply.current.totalTokens", "unknown_decimals");
  }
  const deployer = prior(context, "identity.contract.creator");
  if (typeof deployer === "string" && /^0x[\da-fA-F]{40}$/.test(deployer)) {
    const balance = await optionalState(context, "function balanceOf(address) view returns (uint256)", [deployer]);
    if (typeof balance === "bigint")
      c.set(
        "supply.allocation.deployerBalanceRaw",
        balance.toString(),
        c.state({ deployer, balance }, "deployer-balance"),
        { flags: ["Creation address balance; not proof of beneficial ownership or team allocation"] },
      );
  }
  const cap = await optionalState(context, "function cap() view returns (uint256)");
  if (typeof cap === "bigint")
    c.set("supply.current.capRaw", cap.toString(), c.state({ cap }, "cap"), {
      partial: "unrecognized_implementation",
      flags: ["cap getter value; enforcement requires source/control evidence"],
    });
  return c.result("unknown_supply_basis");
}
