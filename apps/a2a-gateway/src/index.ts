import { getEnv } from "@robinhood-agent/config";
import { createLogger } from "@robinhood-agent/logging";
import { assertEgressContract } from "@robinhood-agent/mcp/internal";
import { startGrpcServer } from "./grpc-server.js";
import { startHttpServer } from "./http-server.js";
import { closeGatewayDependencies } from "./health.js";
import { abortGatewayCalls } from "./request-context.js";

const log = createLogger({ service: "a2a-gateway" });

/**
 * A2A gateway entrypoint (§24.3): validate the full environment before
 * listeners become ready, build dependencies once through explicit
 * construction, mount HTTP + gRPC listeners, and log ready only after both
 * listeners and dependencies are ready.
 */
async function main(): Promise<void> {
  const env = getEnv();
  // Egress contract is enforced at startup (C-03): verified_proxy mode
  // requires the configured policy assertion. HTTP + gRPC listeners are
  // always served — A2A is native, not feature-flagged.
  assertEgressContract();
  const http = startHttpServer();
  const grpc = await startGrpcServer();
  log.info({ httpPort: env.A2A_HTTP_PORT, grpcPort: env.A2A_GRPC_PORT }, "A2A gateway ready");

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info({ signal }, "A2A gateway shutting down; draining streams");
    abortGatewayCalls();
    const closed = await Promise.allSettled([http.close(), grpc.close()]);
    for (const result of closed) {
      if (result.status === "rejected") log.error({ err: result.reason }, "A2A listener close failed");
    }
    await closeGatewayDependencies();
    log.info({}, "A2A gateway shutdown complete");
    process.exit(0);
  };
  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    process.on(signal, () => {
      void shutdown(signal);
    });
  }
}

main().catch((error: unknown) => {
  log.fatal({ err: error }, "A2A gateway failed during startup");
  process.exit(1);
});
