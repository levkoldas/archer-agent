import type { AnalysisCollectorContext } from "@robinhood-agent/token-analysis";
import { D } from "@robinhood-agent/token-analysis";
import { GoPlusClient, goPlusFlagMap } from "../goplus/client.js";
import { Collector, optionalState } from "./collector.js";

export async function collectSecurity(context: AnalysisCollectorContext) {
  const c = new Collector("security", context);
  const paused = await optionalState(context, "function paused() view returns (bool)");
  if (typeof paused === "boolean") c.set("security.restrictions.paused", paused, c.state({ paused }, "pause"));
  try {
    const result = await new GoPlusClient().security(context.target.address, context.signal),
      ev = c.add(result.evidence),
      data = result.value;
    c.add(result.capabilities);
    const missing: string[] = [];
    for (const [field, metric] of Object.entries(goPlusFlagMap)) {
      const value = data[field];
      if (value === "0" || value === "1")
        c.set(metric, value === "1", ev, {
          flags: ["provider_reported; simulation and caller scope may be undisclosed"],
        });
      else missing.push(field);
    }
    for (const [field, metric] of [
      ["buy_tax", "buyTaxPct"],
      ["sell_tax", "sellTaxPct"],
      ["transfer_tax", "transferTaxPct"],
    ]) {
      const raw = data[field!];
      if (typeof raw === "string" && /^(?:0|1)(?:\.\d+)?$/.test(raw) && new D(raw).lte(1)) {
        c.set(`security.fees.${metric}`, new D(raw).mul(100).toFixed(), ev, {
          flags: ["vendor decimal fraction converted to percent"],
        });
        if (field !== "transfer_tax")
          c.set(`security.fees.${field === "buy_tax" ? "buyTaxRaw" : "sellTaxRaw"}`, raw, ev, {
            basis: "vendor_fraction",
          });
      } else missing.push(field!);
    }
    c.set("security.coverage.providers", ["GoPlus", ...(typeof paused === "boolean" ? ["anchored paused()"] : [])], ev);
    c.set("security.coverage.missingFields", missing.slice(0, 64), ev);
    c.set(
      "security.coverage.limitations",
      [
        "External security evidence is not an audit",
        "Venue/caller/amount simulation conditions are not fully disclosed by this endpoint",
        "Custom v4 hooks and privileged state changes can limit assessment",
      ],
      ev,
    );
    c.set(
      "security.sellability.venue",
      data.dex
        ?.map((d) => d.name)
        .filter(Boolean)
        .join(", ")
        .slice(0, 1024) || "Vendor did not identify a supported venue",
      ev,
      { partial: "unsupported_market" },
    );
    c.set(
      "security.sellability.conditions",
      ["Caller, amount and simulation block not supplied in the vendor response"],
      ev,
      { partial: "not_indexed" },
    );
  } catch (error) {
    c.fail(error);
  }
  return c.result("not_indexed");
}
