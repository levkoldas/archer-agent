-- MCP connection lifecycle repair: durable diagnostics and a persisted
-- "verifying" status so that credential acquisition, MCP verification, and
-- tool discovery are distinct persisted states (§16 of the connection
-- reliability spec).
ALTER TYPE "connection_status" ADD VALUE IF NOT EXISTS 'verifying';
ALTER TYPE "mcp_connection_status" ADD VALUE IF NOT EXISTS 'verifying';

ALTER TABLE "robinhood_connections" ADD COLUMN "last_error_phase" text;
ALTER TABLE "robinhood_connections" ADD COLUMN "last_error_http_status" integer;
ALTER TABLE "robinhood_connections" ADD COLUMN "last_error_at" timestamp with time zone;

ALTER TABLE "mcp_connections" ADD COLUMN "last_error_phase" text;
ALTER TABLE "mcp_connections" ADD COLUMN "last_error_http_status" integer;
ALTER TABLE "mcp_connections" ADD COLUMN "last_error_at" timestamp with time zone;
