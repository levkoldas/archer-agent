import { getEnv } from "@robinhood-agent/config";
import { createLogger } from "@robinhood-agent/logging";
import {
  TOKEN_LAUNCH_DEPLOYMENT,
  attestTokenLaunchDeployment,
  getRobinhoodChainClients,
} from "@robinhood-agent/robinhood-chain";
import { recordTokenLaunchAttestationMetric } from "@robinhood-agent/chain-service";

const log = createLogger({ component: "web-startup" });

export async function registerNodeInstrumentation(): Promise<void> {
  const env = getEnv();
  try {
    const attestation = await attestTokenLaunchDeployment(getRobinhoodChainClients().public, {
      force: true,
      cacheMs: env.TOKEN_LAUNCH_ATTESTATION_CACHE_SECONDS * 1_000,
    });
    await recordTokenLaunchAttestationMetric("success", "all").catch(() => undefined);
    log.info(
      {
        chainId: TOKEN_LAUNCH_DEPLOYMENT.chainId,
        registryId: TOKEN_LAUNCH_DEPLOYMENT.registryId,
        blockNumber: attestation.blockNumber.toString(),
        blockHash: attestation.blockHash,
      },
      "Token launch deployment attested at web startup",
    );
  } catch (error) {
    await recordTokenLaunchAttestationMetric("failure", "all").catch(() => undefined);
    log.error(
      { err: error, chainId: TOKEN_LAUNCH_DEPLOYMENT.chainId, registryId: TOKEN_LAUNCH_DEPLOYMENT.registryId },
      "Token launch startup attestation failed; new preparations remain fail-closed",
    );
  }
}
