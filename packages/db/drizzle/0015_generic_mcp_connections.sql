CREATE TYPE "mcp_connection_source" AS ENUM ('catalog', 'custom');
ALTER TYPE "connection_status" ADD VALUE IF NOT EXISTS 'needs_review';
ALTER TYPE "connection_status" ADD VALUE IF NOT EXISTS 'unhealthy';
CREATE TYPE "mcp_transport" AS ENUM ('streamable_http');
CREATE TYPE "mcp_auth_type" AS ENUM ('none', 'bearer', 'api_key_header', 'oauth2');
CREATE TYPE "mcp_connection_status" AS ENUM ('pending', 'connected', 'refresh_required', 'needs_review', 'unhealthy', 'revoked', 'error');
CREATE TYPE "mcp_tool_permission" AS ENUM ('blocked', 'allow_read');
CREATE TYPE "mcp_tool_drift_status" AS ENUM ('unreviewed', 'approved', 'changed', 'removed');

ALTER TABLE "robinhood_connections" ADD COLUMN "enabled" boolean DEFAULT false NOT NULL;
ALTER TABLE "robinhood_connections" ADD COLUMN "auth_fingerprint" text;
ALTER TABLE "robinhood_connections" ADD COLUMN "configuration_revision" integer DEFAULT 1 NOT NULL;
ALTER TABLE "robinhood_connections" ADD COLUMN "endpoint_origin" text;
ALTER TABLE "robinhood_connections" ADD COLUMN "endpoint_path_hash" text;
ALTER TABLE "robinhood_connections" ADD COLUMN "catalog_revision" text;
ALTER TABLE "robinhood_connections" ADD COLUMN "discovery_fingerprint" text;
ALTER TABLE "robinhood_connections" ADD COLUMN "server_name" text;
ALTER TABLE "robinhood_connections" ADD COLUMN "server_version" text;
ALTER TABLE "robinhood_connections" ADD COLUMN "protocol_version" text;
ALTER TABLE "robinhood_connections" ADD COLUMN "capability_metadata" jsonb;
ALTER TABLE "robinhood_connections" ADD COLUMN "last_tested_at" timestamp with time zone;
ALTER TABLE "robinhood_connections" ADD COLUMN "last_discovered_at" timestamp with time zone;
ALTER TABLE "robinhood_connections" ADD COLUMN "last_healthy_at" timestamp with time zone;
ALTER TABLE "robinhood_connections" ADD COLUMN "last_drift_at" timestamp with time zone;
UPDATE "robinhood_connections"
SET "endpoint_origin" = 'https://agent.robinhood.com',
    "endpoint_path_hash" = 'bc0d2aef6ad4e978478cf94440bb1da77c048a2a9a675b6bfc3af4913cf2129d',
    "catalog_revision" = 'robinhood-trading-v1',
    "enabled" = ("status" = 'connected');
ALTER TABLE "robinhood_connections" DROP COLUMN "mcp_server_url";

CREATE TABLE "mcp_connections" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"user_id" uuid NOT NULL,
	"source" "mcp_connection_source" NOT NULL,
	"catalog_key" text,
	"label" text NOT NULL,
	"endpoint_url" text NOT NULL,
	"endpoint_url_hash" text NOT NULL,
	"endpoint_origin" text NOT NULL,
	"endpoint_path_hash" text NOT NULL,
	"transport" "mcp_transport" DEFAULT 'streamable_http' NOT NULL,
	"auth_type" "mcp_auth_type" NOT NULL,
	"auth_config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"encrypted_credential_envelope" text,
	"credential_kid" text,
	"auth_fingerprint" text NOT NULL,
	"catalog_revision" text NOT NULL,
	"configuration_revision" integer DEFAULT 1 NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"status" "mcp_connection_status" DEFAULT 'pending' NOT NULL,
	"discovery_fingerprint" text,
	"server_name" text,
	"server_version" text,
	"protocol_version" text,
	"capability_metadata" jsonb,
	"last_tested_at" timestamp with time zone,
	"last_discovered_at" timestamp with time zone,
	"last_healthy_at" timestamp with time zone,
	"last_drift_at" timestamp with time zone,
	"last_used_at" timestamp with time zone,
	"last_error_code" text,
	"connected_at" timestamp with time zone,
	"credential_updated_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
ALTER TABLE "mcp_connections" ADD CONSTRAINT "mcp_connections_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade;
CREATE UNIQUE INDEX "mcp_connection_user_catalog_unique" ON "mcp_connections" USING btree ("user_id","catalog_key");
CREATE UNIQUE INDEX "mcp_connection_user_endpoint_unique" ON "mcp_connections" USING btree ("user_id","endpoint_url_hash") WHERE "deleted_at" is null;
CREATE INDEX "mcp_connection_user_enabled_idx" ON "mcp_connections" USING btree ("user_id","enabled");
CREATE INDEX "mcp_connection_status_idx" ON "mcp_connections" USING btree ("status","updated_at");

CREATE TABLE "mcp_connection_tools" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"connection_id" uuid NOT NULL,
	"tool_name" text NOT NULL,
	"model_tool_name" text,
	"description" text,
	"input_schema" jsonb NOT NULL,
	"output_schema" jsonb,
	"annotations" jsonb,
	"tool_meta" jsonb,
	"discovered_fingerprint" text NOT NULL,
	"approved_fingerprint" text,
	"permission" "mcp_tool_permission" DEFAULT 'blocked' NOT NULL,
	"risk" "tool_risk" DEFAULT 'blocked' NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"drift_status" "mcp_tool_drift_status" DEFAULT 'unreviewed' NOT NULL,
	"policy_reason" text,
	"policy_revision" text NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"approved_at" timestamp with time zone,
	"approved_by" uuid,
	"removed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
ALTER TABLE "mcp_connection_tools" ADD CONSTRAINT "mcp_connection_tools_connection_id_mcp_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."mcp_connections"("id") ON DELETE cascade;
ALTER TABLE "mcp_connection_tools" ADD CONSTRAINT "mcp_connection_tools_approved_by_user_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."user"("id") ON DELETE set null;
CREATE UNIQUE INDEX "mcp_connection_tool_name_unique" ON "mcp_connection_tools" USING btree ("connection_id","tool_name");
CREATE INDEX "mcp_connection_tool_permission_idx" ON "mcp_connection_tools" USING btree ("connection_id","permission","drift_status");

ALTER TABLE "mcp_tool_discovery" ADD COLUMN "description" text;
ALTER TABLE "mcp_tool_discovery" ADD COLUMN "input_schema" jsonb;
ALTER TABLE "mcp_tool_discovery" ADD COLUMN "output_schema" jsonb;
ALTER TABLE "mcp_tool_discovery" ADD COLUMN "annotations" jsonb;
ALTER TABLE "mcp_tool_discovery" ADD COLUMN "tool_meta" jsonb;
ALTER TABLE "mcp_tool_discovery" ADD COLUMN "discovered_fingerprint" text;
ALTER TABLE "mcp_tool_discovery" ADD COLUMN "approved_fingerprint" text;
ALTER TABLE "mcp_tool_discovery" ADD COLUMN "drift_status" "mcp_tool_drift_status" DEFAULT 'unreviewed' NOT NULL;
ALTER TABLE "mcp_tool_discovery" ADD COLUMN "policy_revision" text;
ALTER TABLE "mcp_tool_discovery" ADD COLUMN "approved_at" timestamp with time zone;
ALTER TABLE "mcp_tool_discovery" ADD COLUMN "approved_by" uuid;
ALTER TABLE "mcp_tool_discovery" ADD COLUMN "removed_at" timestamp with time zone;
ALTER TABLE "mcp_tool_discovery" ADD CONSTRAINT "mcp_tool_discovery_approved_by_user_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."user"("id") ON DELETE set null;

CREATE TABLE "agent_run_mcp_connections" (
	"run_id" uuid NOT NULL,
	"connection_id" uuid,
	"source_connection_id" uuid NOT NULL,
	"driver" text NOT NULL,
	"label_snapshot" text NOT NULL,
	"source_snapshot" text NOT NULL,
	"catalog_key_snapshot" text,
	"endpoint_origin_snapshot" text NOT NULL,
	"endpoint_url_hash_snapshot" text NOT NULL,
	"endpoint_path_hash_snapshot" text NOT NULL,
	"auth_fingerprint_snapshot" text NOT NULL,
	"catalog_revision_snapshot" text NOT NULL,
	"configuration_revision_snapshot" integer NOT NULL,
	"discovery_fingerprint_snapshot" text NOT NULL,
	"server_name_snapshot" text,
	"server_version_snapshot" text,
	"protocol_version_snapshot" text,
	"status_snapshot" text NOT NULL,
	"approved_tools_snapshot" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_run_mcp_connections_run_id_driver_source_connection_id_pk" PRIMARY KEY("run_id","driver","source_connection_id")
);
ALTER TABLE "agent_run_mcp_connections" ADD CONSTRAINT "agent_run_mcp_connections_run_id_agent_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."agent_runs"("id") ON DELETE cascade;
CREATE INDEX "agent_run_mcp_connection_source_idx" ON "agent_run_mcp_connections" USING btree ("source_connection_id","created_at");

ALTER TABLE "tool_calls" ADD COLUMN "connection_id" uuid;
ALTER TABLE "tool_calls" ADD COLUMN "catalog_key" text;
ALTER TABLE "tool_calls" ADD COLUMN "source_tool_name" text;
ALTER TABLE "tool_calls" ADD COLUMN "model_tool_name" text;
ALTER TABLE "tool_calls" ADD COLUMN "approved_fingerprint" text;
ALTER TABLE "tool_calls" ADD COLUMN "input_bytes" integer;
ALTER TABLE "tool_calls" ADD COLUMN "output_bytes" integer;
ALTER TABLE "tool_calls" ADD COLUMN "output_hash" text;
ALTER TABLE "tool_calls" ADD COLUMN "output_truncated" boolean;
ALTER TABLE "tool_calls" ADD COLUMN "upstream_duration_ms" integer;
ALTER TABLE "tool_calls" ADD COLUMN "sanitization_summary" jsonb;
