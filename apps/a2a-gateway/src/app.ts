import { jsonRpcHandler, restHandler } from "@a2a-js/sdk/server/express";
import { Router } from "express";
import { a2aAuthMiddleware, a2aUserBuilder } from "./auth-middleware.js";
import { buildServerCallContext, withHttpCallSignal } from "./request-context.js";
import { createA2aRequestHandler, signedPublicAgentCard } from "./handlers.js";
import { versionMiddleware } from "./version-middleware.js";
import { getEnv } from "@robinhood-agent/config";

/**
 * Gateway app composition (§24.3): public Agent Card/JWKS routes are separate
 * from authenticated protocol handlers; all three bindings translate to the
 * same durable request handler.
 */
export function buildGatewayApp(): Router {
  const router = Router();
  const env = getEnv();

  // Public Agent Card (signed) + JWKS (§7.5). Served manually with cache
  // headers; the card is built from actual enabled/ready state.
  router.get("/.well-known/agent-card.json", async (_req, res) => {
    const card = await signedPublicAgentCard();
    res.setHeader("cache-control", "public, max-age=300");
    res.json(card);
  });
  router.get(env.A2A_AGENT_CARD_JWKS_PATH, async (_req, res) => {
    const { buildJwksResponse } = await import("./agent-card-routes.js");
    res.json(buildJwksResponse());
  });

  // Bounded internal metrics snapshot (§23.1): exposed for operators; no
  // hosted observability SDK.
  router.get("/metrics", async (_req, res) => {
    const { readMetricSnapshot, A2A_METRIC_KEYS } = await import("@robinhood-agent/a2a/internal");
    const keys = [
      A2A_METRIC_KEYS.authenticatedDenied,
      A2A_METRIC_KEYS.versionRejected,
      A2A_METRIC_KEYS.eventsPersisted,
      A2A_METRIC_KEYS.relayGapsRecovered,
      A2A_METRIC_KEYS.pushDelivered,
      A2A_METRIC_KEYS.pushRetried,
      A2A_METRIC_KEYS.pushDeadLettered,
    ];
    res.json(await readMetricSnapshot(keys));
  });

  // Health endpoints.
  router.get("/health/live", (_req, res) => {
    res.json({ status: "ok" });
  });
  router.get("/health/ready", async (_req, res) => {
    try {
      const { checkReadiness } = await import("./health.js");
      const ready = await checkReadiness();
      if (!ready.ok) {
        res.status(503).json({ status: "not_ready", reason: ready.reason });
        return;
      }
      res.json({ status: "ready" });
    } catch {
      res.status(503).json({ status: "not_ready", reason: "dependency_check_failed" });
    }
  });

  // Authenticated protocol routes — always mounted (inbound is native).
  router.use("/a2a/v1", withHttpCallSignal);
  router.use("/a2a/v1/jsonrpc", versionMiddleware, a2aAuthMiddleware);
  router.use(
    "/a2a/v1/jsonrpc",
    jsonRpcHandler({ requestHandler: createA2aRequestHandler("jsonrpc"), userBuilder: a2aUserBuilder, contextBuilder: buildServerCallContext }),
  );
  router.use("/a2a/v1", versionMiddleware, a2aAuthMiddleware);
  router.use(
    "/a2a/v1",
    restHandler({ requestHandler: createA2aRequestHandler("rest"), userBuilder: a2aUserBuilder, contextBuilder: buildServerCallContext }),
  );


  return router;
}
