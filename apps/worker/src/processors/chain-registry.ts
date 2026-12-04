import { UnrecoverableError, type Job } from "bullmq";
import { chainRegistryRefreshJobSchema, jobNames, type ChainRegistryRefreshJob } from "@robinhood-agent/queue";
import { refreshChainContractsAndTokens } from "@robinhood-agent/chain-service";
import { createLogger } from "@robinhood-agent/logging";

const log = createLogger({ component: "processor-chain-registry" });

/** Synchronize the contract and Stock Token registries (§8.1, §42). */
export async function processRefreshChainRegistries(job: Job<ChainRegistryRefreshJob>): Promise<void> {
  if (job.name !== jobNames.refreshChainRegistries) {
    throw new UnrecoverableError(`Unknown chain registry refresh job: ${job.name}`);
  }
  chainRegistryRefreshJobSchema.parse(job.data);
  const result = await refreshChainContractsAndTokens();
  log.info(
    {
      contractsVerified: result.contractsVerified,
      contractsQuarantined: result.contractsQuarantined,
      tokensSynced: result.tokensSynced,
    },
    "chain registries refreshed",
  );
}
