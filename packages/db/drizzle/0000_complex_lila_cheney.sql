-- Extensions must exist before trigram operator-class indexes are created later in this migration.
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS pg_stat_statements;
--> statement-breakpoint

CREATE TYPE "public"."approval_source" AS ENUM('user', 'policy');--> statement-breakpoint
CREATE TYPE "public"."approval_status" AS ENUM('pending', 'approved', 'denied', 'expired');--> statement-breakpoint
CREATE TYPE "public"."asset_class" AS ENUM('equity', 'option', 'crypto');--> statement-breakpoint
CREATE TYPE "public"."audit_actor" AS ENUM('user', 'agent', 'worker', 'system');--> statement-breakpoint
CREATE TYPE "public"."automation_definition_type" AS ENUM('scheduled_order', 'price_condition');--> statement-breakpoint
CREATE TYPE "public"."automation_run_status" AS ENUM('pending', 'evaluating', 'triggered', 'skipped', 'failed');--> statement-breakpoint
CREATE TYPE "public"."automation_status" AS ENUM('draft', 'active', 'paused', 'completed', 'disabled', 'error');--> statement-breakpoint
CREATE TYPE "public"."connection_status" AS ENUM('pending', 'connected', 'refresh_required', 'revoked', 'error');--> statement-breakpoint
CREATE TYPE "public"."execution_result" AS ENUM('pending', 'accepted', 'rejected', 'ambiguous', 'failed');--> statement-breakpoint
CREATE TYPE "public"."message_role" AS ENUM('user', 'assistant', 'system_event');--> statement-breakpoint
CREATE TYPE "public"."notification_status" AS ENUM('unread', 'read', 'dismissed');--> statement-breakpoint
CREATE TYPE "public"."order_type" AS ENUM('market', 'limit', 'stop', 'stop_limit');--> statement-breakpoint
CREATE TYPE "public"."outbox_status" AS ENUM('pending', 'processing', 'processed', 'failed');--> statement-breakpoint
CREATE TYPE "public"."run_status" AS ENUM('queued', 'running', 'awaiting_approval', 'completed', 'failed', 'aborted');--> statement-breakpoint
CREATE TYPE "public"."time_in_force" AS ENUM('day', 'gtc');--> statement-breakpoint
CREATE TYPE "public"."tool_call_status" AS ENUM('ok', 'error');--> statement-breakpoint
CREATE TYPE "public"."tool_risk" AS ENUM('read', 'preview', 'side_effect', 'blocked');--> statement-breakpoint
CREATE TYPE "public"."trade_side" AS ENUM('buy', 'sell');--> statement-breakpoint
CREATE TYPE "public"."trade_source" AS ENUM('chat', 'automation', 'direct_ui');--> statement-breakpoint
CREATE TYPE "public"."trade_status" AS ENUM('draft', 'previewing', 'preview_failed', 'policy_denied', 'awaiting_approval', 'approval_denied', 'approval_expired', 'approved', 'executing', 'submission_unknown', 'submitted', 'rejected', 'cancel_pending', 'canceled', 'reconciliation_required', 'completed');--> statement-breakpoint
CREATE TYPE "public"."trading_mode" AS ENUM('confirm_all', 'autonomous_limited');--> statement-breakpoint
CREATE TABLE "account" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"user_id" uuid NOT NULL,
	"account_id" text NOT NULL,
	"provider_id" text NOT NULL,
	"access_token" text,
	"refresh_token" text,
	"id_token" text,
	"access_token_expires_at" timestamp with time zone,
	"refresh_token_expires_at" timestamp with time zone,
	"scope" text,
	"password" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "passkey" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"name" text,
	"public_key" text NOT NULL,
	"user_id" uuid NOT NULL,
	"credential_id" text NOT NULL,
	"counter" integer NOT NULL,
	"device_type" text NOT NULL,
	"backed_up" boolean NOT NULL,
	"transports" text,
	"created_at" timestamp with time zone DEFAULT now(),
	"aaguid" text
);
--> statement-breakpoint
CREATE TABLE "session" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"user_id" uuid NOT NULL,
	"token" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"ip_address" text,
	"user_agent" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "two_factor" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"user_id" uuid NOT NULL,
	"secret" text NOT NULL,
	"backup_codes" text NOT NULL,
	"verified" boolean DEFAULT false NOT NULL,
	"failed_verification_count" integer DEFAULT 0 NOT NULL,
	"locked_until" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "user" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"email_verified" boolean DEFAULT false NOT NULL,
	"image" text,
	"two_factor_enabled" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "verification" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"identifier" text NOT NULL,
	"value" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agent_runs" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"user_id" uuid NOT NULL,
	"conversation_id" uuid,
	"status" "run_status" DEFAULT 'queued' NOT NULL,
	"provider_id" text NOT NULL,
	"model_id" text NOT NULL,
	"provider_config_version" text,
	"model_pinned" boolean DEFAULT false NOT NULL,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"input_tokens" integer,
	"output_tokens" integer,
	"reasoning_tokens" integer,
	"cached_input_tokens" integer,
	"latency_ms" integer,
	"error_code" text,
	"error_summary" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agent_steps" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"run_id" uuid NOT NULL,
	"step_index" integer NOT NULL,
	"finish_reason" text,
	"usage" jsonb,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "audit_events" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"user_id" uuid,
	"actor_type" "audit_actor" NOT NULL,
	"actor_id" text,
	"event_type" text NOT NULL,
	"entity_type" text,
	"entity_id" uuid,
	"request_id" text,
	"run_id" uuid,
	"summary" text,
	"metadata_redacted" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"ip_address" text,
	"user_agent" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "automations" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"status" "automation_status" DEFAULT 'active' NOT NULL,
	"definition_type" "automation_definition_type" NOT NULL,
	"definition" jsonb NOT NULL,
	"current_version" integer DEFAULT 1 NOT NULL,
	"scheduler_key" text NOT NULL,
	"next_evaluation_at" timestamp with time zone,
	"last_evaluated_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "automation_runs" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"automation_id" uuid NOT NULL,
	"automation_version" integer NOT NULL,
	"scheduled_for" timestamp with time zone NOT NULL,
	"evaluated_at" timestamp with time zone,
	"status" "automation_run_status" DEFAULT 'pending' NOT NULL,
	"observed_value" numeric(20, 8),
	"trade_intent_id" uuid,
	"error_code" text,
	"error_summary" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "automation_versions" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"automation_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"definition" jsonb NOT NULL,
	"created_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "conversations" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"user_id" uuid NOT NULL,
	"title" text NOT NULL,
	"summary_text" text,
	"summary_through_sequence" bigint DEFAULT 0 NOT NULL,
	"archived_at" timestamp with time zone,
	"last_message_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "execution_attempts" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"trade_intent_id" uuid NOT NULL,
	"approval_id" uuid NOT NULL,
	"attempt_number" integer NOT NULL,
	"idempotency_key" text NOT NULL,
	"result" "execution_result" DEFAULT 'pending' NOT NULL,
	"robinhood_order_id" text,
	"request_payload" jsonb NOT NULL,
	"response_payload" jsonb,
	"error_code" text,
	"error_message" text,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "market_data_cache_metadata" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"cache_key" text NOT NULL,
	"source" text NOT NULL,
	"symbol" text,
	"data_as_of" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"stale_after" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "mcp_tool_discovery" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"connection_id" uuid NOT NULL,
	"tool_name" text NOT NULL,
	"classification" "tool_risk" NOT NULL,
	"expose_to_agent" boolean DEFAULT false NOT NULL,
	"schema_hash" text,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "messages" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"conversation_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"sequence" bigint NOT NULL,
	"role" "message_role" NOT NULL,
	"parts" jsonb NOT NULL,
	"plain_text" text,
	"provider_id" text,
	"model_id" text,
	"run_id" uuid,
	"provider_message_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "notifications" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"user_id" uuid NOT NULL,
	"type" text NOT NULL,
	"status" "notification_status" DEFAULT 'unread' NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"read_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "outbox_events" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"topic" text NOT NULL,
	"aggregate_type" text NOT NULL,
	"aggregate_id" uuid NOT NULL,
	"payload" jsonb NOT NULL,
	"status" "outbox_status" DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"available_at" timestamp with time zone DEFAULT now() NOT NULL,
	"locked_at" timestamp with time zone,
	"processed_at" timestamp with time zone,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "robinhood_connections" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"user_id" uuid NOT NULL,
	"status" "connection_status" DEFAULT 'pending' NOT NULL,
	"encrypted_token_envelope" text,
	"token_kid" text,
	"token_expires_at" timestamp with time zone,
	"mcp_server_url" text NOT NULL,
	"connection_metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"connected_at" timestamp with time zone,
	"last_used_at" timestamp with time zone,
	"last_refreshed_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"last_error_code" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tool_calls" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"user_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"step_id" uuid,
	"provider_tool_call_id" text,
	"tool_name" text NOT NULL,
	"classification" "tool_risk" NOT NULL,
	"input_normalized" jsonb NOT NULL,
	"input_hash" text,
	"output_normalized" jsonb,
	"raw_output_redacted" jsonb,
	"status" "tool_call_status" DEFAULT 'ok' NOT NULL,
	"approval_id" uuid,
	"error_code" text,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "trade_approvals" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"trade_intent_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"status" "approval_status" DEFAULT 'pending' NOT NULL,
	"source" "approval_source" DEFAULT 'user' NOT NULL,
	"bound_preview_hash" text NOT NULL,
	"policy_version" integer,
	"material_fields" jsonb,
	"decision_at" timestamp with time zone,
	"decision_session_id" text,
	"decision_ip_hash" text,
	"step_up_method" text,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "trade_intents" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"user_id" uuid NOT NULL,
	"robinhood_connection_id" uuid NOT NULL,
	"conversation_id" uuid,
	"automation_run_id" uuid,
	"run_id" uuid,
	"source" "trade_source" DEFAULT 'chat' NOT NULL,
	"asset_class" "asset_class" NOT NULL,
	"status" "trade_status" DEFAULT 'draft' NOT NULL,
	"account_id" text NOT NULL,
	"instrument_key" text,
	"symbol" text NOT NULL,
	"side" "trade_side" NOT NULL,
	"order_type" "order_type" NOT NULL,
	"time_in_force" time_in_force,
	"quantity" numeric(20, 8),
	"notional_usd" numeric(20, 8),
	"limit_price" numeric(20, 8),
	"stop_price" numeric(20, 8),
	"policy_id" uuid,
	"policy_version" integer,
	"preview_payload" jsonb,
	"preview_hash" text,
	"previewed_at" timestamp with time zone,
	"preview_expires_at" timestamp with time zone,
	"policy_snapshot" jsonb,
	"client_idempotency_key" text NOT NULL,
	"robinhood_order_id" text,
	"submission_result" jsonb,
	"last_reconciled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "trade_intent_quantity_or_notional" CHECK ((("trade_intents"."quantity" IS NULL AND "trade_intents"."notional_usd" IS NULL) OR (("trade_intents"."quantity" IS NOT NULL) <> ("trade_intents"."notional_usd" IS NOT NULL))))
);
--> statement-breakpoint
CREATE TABLE "trading_policies" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"mode" "trading_mode" DEFAULT 'confirm_all' NOT NULL,
	"equities_enabled" boolean DEFAULT true NOT NULL,
	"options_enabled" boolean DEFAULT true NOT NULL,
	"crypto_enabled" boolean DEFAULT true NOT NULL,
	"max_single_order_notional" numeric(20, 8) NOT NULL,
	"max_daily_placed_notional" numeric(20, 8) NOT NULL,
	"max_open_orders" integer DEFAULT 10 NOT NULL,
	"allow_market_orders" boolean DEFAULT true NOT NULL,
	"confirmation_ttl_seconds" integer DEFAULT 300 NOT NULL,
	"autonomous_equities_enabled" boolean DEFAULT false NOT NULL,
	"autonomous_crypto_enabled" boolean DEFAULT false NOT NULL,
	"autonomous_disclosure_version" text,
	"autonomous_acknowledged_at" timestamp with time zone,
	"autonomous_acknowledged_ip_hash" text,
	"enforced_version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "usage_daily" (
	"user_id" uuid NOT NULL,
	"day" date NOT NULL,
	"provider_id" text NOT NULL,
	"model_id" text NOT NULL,
	"input_tokens" bigint DEFAULT 0 NOT NULL,
	"output_tokens" bigint DEFAULT 0 NOT NULL,
	"reasoning_tokens" bigint DEFAULT 0 NOT NULL,
	"cached_input_tokens" bigint DEFAULT 0 NOT NULL,
	"runs" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "usage_daily_user_id_day_provider_id_model_id_pk" PRIMARY KEY("user_id","day","provider_id","model_id")
);
--> statement-breakpoint
CREATE TABLE "user_preferences" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"timezone" text DEFAULT 'UTC' NOT NULL,
	"currency_display" text DEFAULT 'USD' NOT NULL,
	"appearance" text DEFAULT 'system' NOT NULL,
	"reduced_motion_override" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "watchlists" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "watchlist_items" (
	"watchlist_id" uuid NOT NULL,
	"symbol" text NOT NULL,
	"asset_class" "asset_class" NOT NULL,
	"display_name" text,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "watchlist_items_watchlist_id_symbol_asset_class_pk" PRIMARY KEY("watchlist_id","symbol","asset_class")
);
--> statement-breakpoint
ALTER TABLE "account" ADD CONSTRAINT "account_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "passkey" ADD CONSTRAINT "passkey_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session" ADD CONSTRAINT "session_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "two_factor" ADD CONSTRAINT "two_factor_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_runs" ADD CONSTRAINT "agent_runs_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_runs" ADD CONSTRAINT "agent_runs_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_steps" ADD CONSTRAINT "agent_steps_run_id_agent_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."agent_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automations" ADD CONSTRAINT "automations_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_runs" ADD CONSTRAINT "automation_runs_automation_id_automations_id_fk" FOREIGN KEY ("automation_id") REFERENCES "public"."automations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_runs" ADD CONSTRAINT "automation_runs_trade_intent_id_trade_intents_id_fk" FOREIGN KEY ("trade_intent_id") REFERENCES "public"."trade_intents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_versions" ADD CONSTRAINT "automation_versions_automation_id_automations_id_fk" FOREIGN KEY ("automation_id") REFERENCES "public"."automations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_versions" ADD CONSTRAINT "automation_versions_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "execution_attempts" ADD CONSTRAINT "execution_attempts_trade_intent_id_trade_intents_id_fk" FOREIGN KEY ("trade_intent_id") REFERENCES "public"."trade_intents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "execution_attempts" ADD CONSTRAINT "execution_attempts_approval_id_trade_approvals_id_fk" FOREIGN KEY ("approval_id") REFERENCES "public"."trade_approvals"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_tool_discovery" ADD CONSTRAINT "mcp_tool_discovery_connection_id_robinhood_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."robinhood_connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "robinhood_connections" ADD CONSTRAINT "robinhood_connections_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tool_calls" ADD CONSTRAINT "tool_calls_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tool_calls" ADD CONSTRAINT "tool_calls_run_id_agent_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."agent_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tool_calls" ADD CONSTRAINT "tool_calls_step_id_agent_steps_id_fk" FOREIGN KEY ("step_id") REFERENCES "public"."agent_steps"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trade_approvals" ADD CONSTRAINT "trade_approvals_trade_intent_id_trade_intents_id_fk" FOREIGN KEY ("trade_intent_id") REFERENCES "public"."trade_intents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trade_approvals" ADD CONSTRAINT "trade_approvals_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trade_intents" ADD CONSTRAINT "trade_intents_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trade_intents" ADD CONSTRAINT "trade_intents_robinhood_connection_id_robinhood_connections_id_fk" FOREIGN KEY ("robinhood_connection_id") REFERENCES "public"."robinhood_connections"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trade_intents" ADD CONSTRAINT "trade_intents_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trade_intents" ADD CONSTRAINT "trade_intents_run_id_agent_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."agent_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trade_intents" ADD CONSTRAINT "trade_intents_policy_id_trading_policies_user_id_fk" FOREIGN KEY ("policy_id") REFERENCES "public"."trading_policies"("user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trading_policies" ADD CONSTRAINT "trading_policies_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_daily" ADD CONSTRAINT "usage_daily_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_preferences" ADD CONSTRAINT "user_preferences_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "watchlists" ADD CONSTRAINT "watchlists_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "watchlist_items" ADD CONSTRAINT "watchlist_items_watchlist_id_watchlists_id_fk" FOREIGN KEY ("watchlist_id") REFERENCES "public"."watchlists"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "account_provider_account_unique" ON "account" USING btree ("provider_id","account_id");--> statement-breakpoint
CREATE INDEX "account_user_idx" ON "account" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "passkey_credential_unique" ON "passkey" USING btree ("credential_id");--> statement-breakpoint
CREATE INDEX "passkey_user_idx" ON "passkey" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "session_token_unique" ON "session" USING btree ("token");--> statement-breakpoint
CREATE INDEX "session_user_idx" ON "session" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "session_expiry_idx" ON "session" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "two_factor_user_unique" ON "two_factor" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "user_email_unique" ON "user" USING btree ("email");--> statement-breakpoint
CREATE INDEX "verification_identifier_idx" ON "verification" USING btree ("identifier");--> statement-breakpoint
CREATE INDEX "verification_expiry_idx" ON "verification" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "agent_run_user_created_idx" ON "agent_runs" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "agent_run_conversation_created_idx" ON "agent_runs" USING btree ("conversation_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "agent_step_run_step_unique" ON "agent_steps" USING btree ("run_id","step_index");--> statement-breakpoint
CREATE INDEX "audit_event_user_created_idx" ON "audit_events" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "audit_event_entity_idx" ON "audit_events" USING btree ("entity_type","entity_id","created_at");--> statement-breakpoint
CREATE INDEX "audit_event_type_created_idx" ON "audit_events" USING btree ("event_type","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "automation_scheduler_key_unique" ON "automations" USING btree ("scheduler_key");--> statement-breakpoint
CREATE INDEX "automation_user_status_idx" ON "automations" USING btree ("user_id","status");--> statement-breakpoint
CREATE INDEX "automation_next_eval_idx" ON "automations" USING btree ("status","next_evaluation_at");--> statement-breakpoint
CREATE UNIQUE INDEX "automation_run_scheduled_unique" ON "automation_runs" USING btree ("automation_id","scheduled_for");--> statement-breakpoint
CREATE INDEX "automation_run_automation_idx" ON "automation_runs" USING btree ("automation_id","evaluated_at");--> statement-breakpoint
CREATE UNIQUE INDEX "automation_version_automation_version_unique" ON "automation_versions" USING btree ("automation_id","version");--> statement-breakpoint
CREATE INDEX "conversation_user_updated_idx" ON "conversations" USING btree ("user_id","updated_at");--> statement-breakpoint
CREATE INDEX "conversations_title_trgm_gin" ON "conversations" USING gin ("title" gin_trgm_ops);--> statement-breakpoint
CREATE UNIQUE INDEX "execution_attempt_idempotency_unique" ON "execution_attempts" USING btree ("idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "execution_attempt_intent_number_unique" ON "execution_attempts" USING btree ("trade_intent_id","attempt_number");--> statement-breakpoint
CREATE INDEX "execution_attempt_order_idx" ON "execution_attempts" USING btree ("robinhood_order_id");--> statement-breakpoint
CREATE UNIQUE INDEX "market_data_cache_key_unique" ON "market_data_cache_metadata" USING btree ("cache_key");--> statement-breakpoint
CREATE INDEX "market_data_symbol_idx" ON "market_data_cache_metadata" USING btree ("symbol","data_as_of");--> statement-breakpoint
CREATE UNIQUE INDEX "mcp_tool_connection_name_unique" ON "mcp_tool_discovery" USING btree ("connection_id","tool_name");--> statement-breakpoint
CREATE INDEX "mcp_tool_classification_idx" ON "mcp_tool_discovery" USING btree ("classification","last_seen_at");--> statement-breakpoint
CREATE UNIQUE INDEX "messages_conversation_sequence_unique" ON "messages" USING btree ("conversation_id","sequence");--> statement-breakpoint
CREATE INDEX "messages_conversation_created_idx" ON "messages" USING btree ("conversation_id","created_at");--> statement-breakpoint
CREATE INDEX "messages_user_created_idx" ON "messages" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "notification_user_status_idx" ON "notifications" USING btree ("user_id","status","created_at");--> statement-breakpoint
CREATE INDEX "outbox_pending_idx" ON "outbox_events" USING btree ("status","available_at");--> statement-breakpoint
CREATE UNIQUE INDEX "robinhood_connection_user_unique" ON "robinhood_connections" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "robinhood_connection_status_idx" ON "robinhood_connections" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "tool_call_run_provider_id_unique" ON "tool_calls" USING btree ("run_id","provider_tool_call_id");--> statement-breakpoint
CREATE INDEX "tool_call_run_started_idx" ON "tool_calls" USING btree ("run_id","started_at");--> statement-breakpoint
CREATE INDEX "tool_call_user_started_idx" ON "tool_calls" USING btree ("user_id","started_at");--> statement-breakpoint
CREATE INDEX "trade_approval_intent_idx" ON "trade_approvals" USING btree ("trade_intent_id","created_at");--> statement-breakpoint
CREATE INDEX "trade_approval_user_pending_idx" ON "trade_approvals" USING btree ("user_id","status","expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "trade_intent_user_idempotency_unique" ON "trade_intents" USING btree ("user_id","client_idempotency_key");--> statement-breakpoint
CREATE INDEX "trade_intent_user_created_idx" ON "trade_intents" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "trade_intent_status_idx" ON "trade_intents" USING btree ("status","updated_at");--> statement-breakpoint
CREATE INDEX "trade_intents_symbol_trgm_gin" ON "trade_intents" USING gin ("symbol" gin_trgm_ops);--> statement-breakpoint
CREATE UNIQUE INDEX "watchlist_user_name_unique" ON "watchlists" USING btree ("user_id","name");--> statement-breakpoint
CREATE INDEX "watchlist_item_symbol_trgm_idx" ON "watchlist_items" USING gin ("symbol" gin_trgm_ops);
-- Generated search document for conversations, explicitly STORED (§14.5,
-- PostgreSQL 18 makes generated columns virtual by default)
ALTER TABLE "conversations"
ADD COLUMN "search_document" tsvector
GENERATED ALWAYS AS (
  to_tsvector('english', coalesce(title, '') || ' ' || coalesce(summary_text, ''))
) STORED;
--> statement-breakpoint

CREATE INDEX "conversations_search_document_gin"
ON "conversations" USING gin ("search_document");
