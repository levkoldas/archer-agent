import express, { type NextFunction, type Request, type Response } from "express";
import { getEnv } from "@robinhood-agent/config";
import { createLogger } from "@robinhood-agent/logging";
import { buildGatewayApp } from "./app.js";
import { A2aError } from "@robinhood-agent/a2a";

const log = createLogger({ component: "a2a-gateway-http" });

/**
 * HTTP+JSON / JSON-RPC listener on 127.0.0.1:3001 (§6.1). Bounded request
 * bodies and header counts are enforced before the protocol handlers.
 */
export function startHttpServer(): { close: () => Promise<void> } {
  const env = getEnv();
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: env.A2A_MAX_REQUEST_BYTES, type: ["application/json", "application/a2a+json"] }));
  app.use(express.urlencoded({ extended: false, limit: 64_576 }));
  app.use((req, res, next) => {
    const headerCount = Object.keys(req.headers).length;
    if (headerCount > 64) {
      res.status(431).json({ error: { code: 431, message: "Request header count exceeded" } });
      return;
    }
    next();
  });
  app.use(buildGatewayApp());
  // Transport-level error mapping (§8.5): authentication failures surface as
  // 401, insufficient scope as 403, and internal invariants as redacted 500s.
  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    void _next;
    if (error instanceof A2aError) {
      res.status(error.code === "a2a_unauthorized" ? 401 : error.code === "a2a_insufficient_scope" ? 403 : 400).json({
        error: { code: error.code, message: error.message },
      });
      return;
    }
    res.status(500).json({ error: { code: "a2a_internal_error", message: "An internal error occurred." } });
  });
  const server = app.listen(env.A2A_HTTP_PORT, env.A2A_HTTP_HOST, () => {
    log.info({ host: env.A2A_HTTP_HOST, port: env.A2A_HTTP_PORT }, "A2A HTTP listener ready");
  });
  // §13.7: the blocking request deadline and header bounds are enforced at the
  // socket layer; a timed-out connection never cancels the durable task.
  server.requestTimeout = env.A2A_BLOCKING_REQUEST_TIMEOUT_MS;
  server.headersTimeout = 30_000;
  server.keepAliveTimeout = 5_000;
  return {
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}
