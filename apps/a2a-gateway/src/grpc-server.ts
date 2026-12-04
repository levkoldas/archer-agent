import { A2AService, grpcService } from "@a2a-js/sdk/server/grpc";
import * as grpc from "@grpc/grpc-js";
import { GRPC_STATUS_CODE, GrpcUnsupportedOperationError } from "@a2a-js/sdk/errors/grpc";
import { A2aError } from "@robinhood-agent/a2a";
import { getEnv } from "@robinhood-agent/config";
import { createLogger } from "@robinhood-agent/logging";
import { A2aPrincipalUser, authenticateRequest } from "./auth-middleware.js";
import { buildServerCallContext, runA2aCall } from "./request-context.js";
import { createA2aRequestHandler } from "./handlers.js";

const log = createLogger({ component: "a2a-gateway-grpc" });

/**
 * gRPC listener on 127.0.0.1:3002 (§8.1): the official SDK gRPC service
 * adapter over the same request handler and domain services. Always served;
 * the public gRPC endpoint is always advertised in the Agent Card once the
 * edge validation succeeded.
 */
export async function startGrpcServer(): Promise<{ close: () => Promise<void> }> {
  const env = getEnv();
  // A2A tool results can exceed the 4 MB gRPC default receive ceiling, and
  // the 2h default keepalive silently drops long-lived channels behind load
  // balancers. Raise both and enable proactive keepalive probes.
  const server = new grpc.Server({
    "grpc.max_receive_message_length": 16 * 1024 * 1024,
    "grpc.max_send_message_length": 16 * 1024 * 1024,
    "grpc.keepalive_time_ms": 30_000,
    "grpc.keepalive_timeout_ms": 10_000,
    "grpc.keepalive_permit_without_calls": 1,
    "grpc.http2.max_session_memory": 64 * 1024 * 1024,
  });
  const requestHandler = createA2aRequestHandler("grpc");
  const service = grpcService({
    requestHandler, contextBuilder: buildServerCallContext,
    userBuilder: async ({ metadata }) => {
      const values = metadata.get("authorization");
      const value = values.length === 1 ? values[0] : undefined;
      try {
        return new A2aPrincipalUser(await authenticateRequest({ authorization: typeof value === "string" ? value : undefined }));
      } catch (error) {
        if (!(error instanceof A2aError) || error.code !== "a2a_unauthorized") throw error;
        throw new GrpcUnsupportedOperationError({ message: error.message, status: GRPC_STATUS_CODE.UNAUTHENTICATED });
      }
    },
  });
  server.addService(A2AService, {
    ...service,
    sendMessage: (call: Parameters<typeof service.sendMessage>[0], callback: Parameters<typeof service.sendMessage>[1]) =>
      withCancellation(call, () => service.sendMessage(call, callback)),
    sendStreamingMessage: (call: Parameters<typeof service.sendStreamingMessage>[0]) =>
      withCancellation(call, () => service.sendStreamingMessage(call)),
    cancelTask: (call: Parameters<typeof service.cancelTask>[0], callback: Parameters<typeof service.cancelTask>[1]) =>
      withCancellation(call, () => service.cancelTask(call, callback)),
    subscribeToTask: (call: Parameters<typeof service.subscribeToTask>[0]) =>
      withCancellation(call, () => service.subscribeToTask(call)),
  });
  await new Promise<void>((resolve, reject) => {
    server.bindAsync(`${env.A2A_GRPC_HOST}:${env.A2A_GRPC_PORT}`, grpc.ServerCredentials.createInsecure(), (error, port) => {
      if (error) {
        reject(error);
        return;
      }
      log.info({ host: env.A2A_GRPC_HOST, port }, "A2A gRPC listener ready");
      resolve();
    });
  });
  return {
    close: () =>
      new Promise<void>((resolve) => {
        server.tryShutdown(() => resolve());
      }),
  };
}

function withCancellation(call: { cancelled: boolean; once(event: "cancelled", listener: () => void): unknown }, dispatch: () => void): void {
  const controller = new AbortController();
  call.once("cancelled", () => controller.abort());
  if (call.cancelled) controller.abort();
  runA2aCall(controller.signal, dispatch);
}
