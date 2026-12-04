import { getEnv } from "@robinhood-agent/config";
import {
  TOKEN_LAUNCH_CREATE2_DEPLOYER,
  TOKEN_LAUNCH_DEPLOYMENT,
  attestTokenLaunchDeployment,
  getRobinhoodChainClients,
} from "@robinhood-agent/robinhood-chain";
import { apiError } from "@/lib/api-errors";
import { requireSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    await requireSession(request);
    const env = getEnv();
    const contracts = {
      liquidityLauncher: TOKEN_LAUNCH_DEPLOYMENT.components["launcher"]?.address,
      create2Deployer: TOKEN_LAUNCH_CREATE2_DEPLOYER,
      beneficiaryVault: TOKEN_LAUNCH_DEPLOYMENT.components["beneficiaryVault"]?.address,
      compoundingClaimRecipient: TOKEN_LAUNCH_DEPLOYMENT.components["compoundingClaimRecipient"]?.address,
      tokenFactory: TOKEN_LAUNCH_DEPLOYMENT.components["uerc20Factory"]?.address,
      canonicalFeesOffStrategy: TOKEN_LAUNCH_DEPLOYMENT.variants.creatorFeesOff.strategy,
      canonicalFeesOnStrategy: TOKEN_LAUNCH_DEPLOYMENT.variants.creatorFeesOn.strategy,
    };
    let attestation: Awaited<ReturnType<typeof attestTokenLaunchDeployment>>;
    try {
      attestation = await attestTokenLaunchDeployment(getRobinhoodChainClients().public, {
        cacheMs: env.TOKEN_LAUNCH_ATTESTATION_CACHE_SECONDS * 1_000,
      });
    } catch {
      return Response.json(
        {
          healthy: false,
          reason: "deployment_attestation_failed",
          contracts,
        },
        { headers: { "cache-control": "no-store" } },
      );
    }
    return Response.json({
      healthy: true,
      checkedAt: attestation.checkedAt,
      blockNumber: attestation.blockNumber.toString(),
      contracts,
    }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return apiError(error, { route: "/api/token-launches/health" });
  }
}
