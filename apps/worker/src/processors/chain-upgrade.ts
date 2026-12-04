import type { Job } from "bullmq";
import { chainUpgradeMonitorJobSchema } from "@robinhood-agent/queue";
import type { ChainUpgradeMonitorJob } from "@robinhood-agent/queue";
import { applyUpgradeNotices, fetchUpgradeNotices } from "@robinhood-agent/robinhood-chain";
import { createLogger } from "@robinhood-agent/logging";

const log = createLogger({ component: "processor-chain-upgrade" });

/**
 * Robinhood Chain upgrade/notices monitor (§35). Low-frequency job that
 * persists notices and quarantines affected mutation adapters when an upgrade
 * impacts execution semantics or verified deployment code.
 */
export async function processMonitorChainUpgrades(job: Job<ChainUpgradeMonitorJob>): Promise<void> {
  const input = chainUpgradeMonitorJobSchema.parse(job.data);
  const notices = await fetchUpgradeNotices(input.sourceUrl);
  const quarantined = applyUpgradeNotices(notices);
  log.info(
    { notices: notices.length, quarantined, sourceUrl: input.sourceUrl ?? null },
    "chain upgrade monitor completed",
  );
}
