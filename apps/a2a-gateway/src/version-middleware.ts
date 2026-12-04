import { A2A_VERSION_HEADER } from "@a2a-js/sdk";
import type { NextFunction, Request, Response } from "express";
import { A2aError } from "@robinhood-agent/a2a";
import { assertSupportedVersion } from "./auth-middleware.js";

/**
 * Version middleware (§8.2): requires exactly one valid A2A-Version value,
 * accepts only configured supported Major.Minor values, and rejects missing
 * versions; the gateway is v1-only and never infers support from SDK defaults.
 * defaults.
 */
export function versionMiddleware(req: Request, res: Response, next: NextFunction): void {
  const header = req.headers[A2A_VERSION_HEADER.toLowerCase()];
  const values = Array.isArray(header) ? header : header ? [header] : [];
  if (values.length !== 1) {
    res.status(400).json({
      error: { code: 400, status: "VERSION_NOT_SUPPORTED", message: "A single A2A-Version header is required" },
    });
    return;
  }
  try {
    assertSupportedVersion(values[0]);
    next();
  } catch (error) {
    if (error instanceof A2aError && error.code === "a2a_version_not_supported") {
      res.status(400).json({
        error: { code: 400, status: "VERSION_NOT_SUPPORTED", message: "Unsupported A2A protocol version" },
      });
      return;
    }
    next(error);
  }
}
