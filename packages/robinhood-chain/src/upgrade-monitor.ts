/**
 * Network upgrade/notices monitor (§35). Robinhood tells node operators and
 * developers to monitor its Notices & Upgrades page; ArbOS/Nitro upgrades can
 * require node updates or alter behavior. This low-frequency worker job
 * persists notices and quarantines affected mutation adapters when an upgrade
 * impacts execution semantics or verified deployment code.
 */
import { createLogger } from "@robinhood-agent/logging";
import { quarantineProtocol } from "./registry.js";

const log = createLogger({ component: "chain-upgrade-monitor" });

/**
 * Coerce an unknown notice field to a string, preserving `String()` semantics
 * for primitive values and returning `undefined` for anything else so the
 * caller's fallback chain keeps working.
 */
function coerceString(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "bigint" || typeof value === "boolean") return String(value);
  return undefined;
}

interface ChainUpgradeNotice {
  noticeId: string;
  date: string;
  activation: string;
  affectedNetwork: "robinhood_chain";
  operatorActionRequired: boolean;
  developerActionRequired: boolean;
  /** Impact on execution semantics / verified deployments. */
  impactsExecution: boolean;
  summary: string;
  url?: string;
  firstSeenAt: string;
  acknowledged: boolean;
}

/**
 * Fetch notices from the configured notices source. The default source is the
 * operator-provided URL (configurable); when none is configured the monitor
 * returns an empty list rather than scraping unofficial mirrors.
 */
export async function fetchUpgradeNotices(
  sourceUrl?: string,
): Promise<Omit<ChainUpgradeNotice, "firstSeenAt" | "acknowledged">[]> {
  if (!sourceUrl) return [];
  try {
    const response = await fetch(sourceUrl, { cache: "no-store", signal: AbortSignal.timeout(10_000) });
    if (!response.ok) return [];
    const payload = (await response.json()) as
      Array<Record<string, unknown>> | { notices?: Array<Record<string, unknown>> };
    const rows = Array.isArray(payload) ? payload : (payload.notices ?? []);
    return rows.map((row, index) => {
      const id = coerceString(row["id"]) ?? coerceString(row["noticeId"]) ?? `notice-${index}`;
      const summary = coerceString(row["summary"]) ?? coerceString(row["title"]) ?? "Robinhood Chain upgrade notice";
      const impactsExecution =
        /arbos|nitro|upgrade|hard.?fork|execution|semantics|contract|node|validator/i.test(summary) ||
        row["impactsExecution"] === true;
      const url = coerceString(row["url"]);
      return {
        noticeId: id,
        date: coerceString(row["date"]) ?? coerceString(row["publishedAt"]) ?? new Date().toISOString(),
        activation: coerceString(row["activation"]) ?? "pending",
        affectedNetwork: "robinhood_chain",
        operatorActionRequired: row["operatorActionRequired"] === true || /node|validator|operator/i.test(summary),
        developerActionRequired: row["developerActionRequired"] === true || /contract|sdk|developer|ab/i.test(summary),
        impactsExecution,
        summary,
        ...(url ? { url } : {}),
      };
    });
  } catch (error) {
    log.warn({ err: error }, "upgrade notices fetch failed");
    return [];
  }
}

/**
 * Apply a notice set: notices that impact execution semantics quarantine the
 * affected mutation adapters until reviewed.
 */
export function applyUpgradeNotices(
  notices: Array<Pick<ChainUpgradeNotice, "noticeId" | "impactsExecution" | "summary">>,
): string[] {
  const quarantined: string[] = [];
  for (const notice of notices) {
    if (!notice.impactsExecution) continue;
    const summary = notice.summary.toLowerCase();
    const protocols: string[] = [];
    if (/uniswap|amm|pool/.test(summary)) protocols.push("uniswap");
    if (/morpho|vault/.test(summary)) protocols.push("morpho");
    if (/bridge|arbitrum|retryable|gateway/.test(summary)) protocols.push("arbitrum");
    if (/swap|pool/.test(summary)) protocols.push("uniswap");
    if (/oracle|feed/.test(summary)) protocols.push("oracles");
    for (const protocol of protocols) {
      quarantineProtocol(protocol, `upgrade notice ${notice.noticeId} affects execution semantics`);
      quarantined.push(protocol);
    }
  }
  return quarantined;
}
