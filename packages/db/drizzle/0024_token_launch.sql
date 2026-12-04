CREATE TYPE "public"."email_message_status" AS ENUM('pending', 'sent', 'failed');--> statement-breakpoint
CREATE TYPE "public"."token_launch_status" AS ENUM('draft', 'preparing', 'awaiting_confirmation', 'submitted', 'confirmed', 'finalized', 'preparation_blocked', 'simulation_failed', 'rejected_by_user', 'expired', 'submission_failed', 'dropped', 'replaced', 'reverted', 'receipt_mismatch', 'reorged', 'cancelled');--> statement-breakpoint
CREATE TABLE "email_messages" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"to" text NOT NULL,
	"subject" text NOT NULL,
	"text" text NOT NULL,
	"status" "email_message_status" DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"delivered_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "token_launches" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"client_request_id" uuid NOT NULL,
	"chain_id" integer NOT NULL,
	"wallet_address" text NOT NULL,
	"status" "token_launch_status" DEFAULT 'draft' NOT NULL,
	"state_version" integer DEFAULT 1 NOT NULL,
	"protocol" text NOT NULL,
	"registry_id" text NOT NULL,
	"deployment_fingerprint" text NOT NULL,
	"strategy_variant" text NOT NULL,
	"token_name" text NOT NULL,
	"token_symbol" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"website" text DEFAULT '' NOT NULL,
	"image_uri" text DEFAULT '' NOT NULL,
	"metadata_extra_data" text DEFAULT '0x' NOT NULL,
	"metadata_encoded_hash" text,
	"creator_fees_enabled" boolean DEFAULT false NOT NULL,
	"fee_beneficiary" text,
	"strategy_address" text NOT NULL,
	"fee_splitter_address" text NOT NULL,
	"beneficiary_vault_address" text NOT NULL,
	"strategy_snapshot_json" jsonb NOT NULL,
	"fee_splits_json" jsonb NOT NULL,
	"beneficiary_native_bps" integer DEFAULT 0 NOT NULL,
	"beneficiary_token_bps" integer DEFAULT 0 NOT NULL,
	"total_supply_raw" numeric(78, 0) NOT NULL,
	"token_decimals" integer NOT NULL,
	"lp_fee_pips" integer NOT NULL,
	"tick_spacing" integer NOT NULL,
	"initial_tick" integer NOT NULL,
	"salt" text NOT NULL,
	"predicted_token_address" text,
	"transaction_plan_id" uuid,
	"semantic_plan_hash" text,
	"transaction_hash" text,
	"transaction_nonce" bigint,
	"receipt_block_number" bigint,
	"receipt_block_hash" text,
	"pool_id" text,
	"pool_key_json" jsonb,
	"beneficiary_token_id" numeric(78, 0),
	"simulation_block_number" bigint,
	"simulation_block_hash" text,
	"simulation_checked_at" timestamp with time zone,
	"gas_estimated_units" numeric(78, 0),
	"worst_case_native_cost" numeric(78, 0),
	"last_checked_block_number" bigint,
	"last_checked_at" timestamp with time zone,
	"error_code" text,
	"error_summary" text,
	"terms_version" text NOT NULL,
	"terms_accepted_at" timestamp with time zone,
	"source" text DEFAULT 'direct_ui' NOT NULL,
	"source_reference" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"prepared_at" timestamp with time zone,
	"submitted_at" timestamp with time zone,
	"confirmed_at" timestamp with time zone,
	"finalized_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "token_launch_chain_check" CHECK ("token_launches"."chain_id" = 4663),
	CONSTRAINT "token_launch_wallet_check" CHECK ("token_launches"."wallet_address" ~ '^0x[0-9A-Fa-f]{40}$'),
	CONSTRAINT "token_launch_salt_check" CHECK ("token_launches"."salt" ~ '^0x[0-9a-fA-F]{64}$'),
	CONSTRAINT "token_launch_strategy_address_check" CHECK ("token_launches"."strategy_address" ~ '^0x[0-9A-Fa-f]{40}$'),
	CONSTRAINT "token_launch_fee_splitter_address_check" CHECK ("token_launches"."fee_splitter_address" ~ '^0x[0-9A-Fa-f]{40}$'),
	CONSTRAINT "token_launch_beneficiary_vault_address_check" CHECK ("token_launches"."beneficiary_vault_address" ~ '^0x[0-9A-Fa-f]{40}$'),
	CONSTRAINT "token_launch_extra_data_check" CHECK ("token_launches"."metadata_extra_data" ~ '^0x([0-9A-Fa-f]{2})*$'),
	CONSTRAINT "token_launch_decimals_check" CHECK ("token_launches"."token_decimals" between 0 and 255),
	CONSTRAINT "token_launch_lp_fee_check" CHECK ("token_launches"."lp_fee_pips" between 0 and 16777215),
	CONSTRAINT "token_launch_tick_spacing_check" CHECK ("token_launches"."tick_spacing" <> 0),
	CONSTRAINT "token_launch_beneficiary_native_bps_check" CHECK ("token_launches"."beneficiary_native_bps" between 0 and 10000),
	CONSTRAINT "token_launch_beneficiary_token_bps_check" CHECK ("token_launches"."beneficiary_token_bps" between 0 and 10000)
);
--> statement-breakpoint
CREATE TABLE "token_launch_media" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"sha256" text NOT NULL,
	"cid" text NOT NULL,
	"mime_type" text NOT NULL,
	"byte_length" integer NOT NULL,
	"width" integer NOT NULL,
	"height" integer NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "token_launch_pools" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"token_launch_id" uuid NOT NULL,
	"chain_id" integer NOT NULL,
	"pool_id" text NOT NULL,
	"token_address" text NOT NULL,
	"currency0" text NOT NULL,
	"currency1" text NOT NULL,
	"fee" integer NOT NULL,
	"tick_spacing" integer NOT NULL,
	"hooks" text NOT NULL,
	"strategy" text NOT NULL,
	"fee_splitter" text NOT NULL,
	"transaction_hash" text NOT NULL,
	"block_number" bigint NOT NULL,
	"block_hash" text NOT NULL,
	"registry_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "token_launch_state_events" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"token_launch_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"from_status" "token_launch_status",
	"to_status" "token_launch_status" NOT NULL,
	"state_version" integer NOT NULL,
	"reason_code" text,
	"detail" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "token_launch_strategy_profiles" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"client_request_id" uuid NOT NULL,
	"chain_id" integer NOT NULL,
	"wallet_address" text NOT NULL,
	"label" text NOT NULL,
	"fee_splits_json" jsonb NOT NULL,
	"beneficiary_vault_address" text NOT NULL,
	"initial_tick" integer NOT NULL,
	"source_commit" text NOT NULL,
	"fee_splitter_salt" text NOT NULL,
	"strategy_salt" text NOT NULL,
	"fee_splitter_init_code_hash" text NOT NULL,
	"strategy_init_code_hash" text NOT NULL,
	"predicted_fee_splitter_address" text NOT NULL,
	"predicted_strategy_address" text NOT NULL,
	"fee_splitter_intent_id" uuid,
	"strategy_intent_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "token_launch_strategy_profile_chain_check" CHECK ("token_launch_strategy_profiles"."chain_id" = 4663),
	CONSTRAINT "token_launch_strategy_profile_wallet_check" CHECK ("token_launch_strategy_profiles"."wallet_address" ~ '^0x[0-9A-Fa-f]{40}$'),
	CONSTRAINT "token_launch_strategy_profile_vault_check" CHECK ("token_launch_strategy_profiles"."beneficiary_vault_address" ~ '^0x[0-9A-Fa-f]{40}$'),
	CONSTRAINT "token_launch_strategy_profile_splitter_check" CHECK ("token_launch_strategy_profiles"."predicted_fee_splitter_address" ~ '^0x[0-9A-Fa-f]{40}$'),
	CONSTRAINT "token_launch_strategy_profile_strategy_check" CHECK ("token_launch_strategy_profiles"."predicted_strategy_address" ~ '^0x[0-9A-Fa-f]{40}$'),
	CONSTRAINT "token_launch_strategy_profile_splitter_salt_check" CHECK ("token_launch_strategy_profiles"."fee_splitter_salt" ~ '^0x[0-9a-fA-F]{64}$'),
	CONSTRAINT "token_launch_strategy_profile_strategy_salt_check" CHECK ("token_launch_strategy_profiles"."strategy_salt" ~ '^0x[0-9a-fA-F]{64}$')
);
--> statement-breakpoint
CREATE TABLE "workspace_custom_tokens" (
	"workspace_id" uuid NOT NULL,
	"chain_id" integer NOT NULL,
	"token_address" text NOT NULL,
	"source_launch_id" uuid,
	"added_by_user_id" uuid,
	"is_recent" boolean DEFAULT true NOT NULL,
	"is_watchlisted" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "market_data_cache_metadata" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "watchlist_items" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "lighter_accounts" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "lighter_api_key_references" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "lighter_nonce_state" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "lighter_orders" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "lighter_positions" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "lighter_transactions" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP TABLE "market_data_cache_metadata" CASCADE;--> statement-breakpoint
DROP TABLE "watchlist_items" CASCADE;--> statement-breakpoint
DROP TABLE "lighter_accounts" CASCADE;--> statement-breakpoint
DROP TABLE "lighter_api_key_references" CASCADE;--> statement-breakpoint
DROP TABLE "lighter_nonce_state" CASCADE;--> statement-breakpoint
DROP TABLE "lighter_orders" CASCADE;--> statement-breakpoint
DROP TABLE "lighter_positions" CASCADE;--> statement-breakpoint
DROP TABLE "lighter_transactions" CASCADE;--> statement-breakpoint
DROP INDEX "stock_token_dex_candle_range_idx";--> statement-breakpoint
DROP INDEX "stock_token_oracle_round_feed_round_idx";--> statement-breakpoint
DROP INDEX "stock_token_price_candle_range_idx";--> statement-breakpoint
ALTER TABLE "session" ALTER COLUMN "step_up_verified_at" SET DATA TYPE timestamp with time zone USING "step_up_verified_at"::timestamp with time zone;--> statement-breakpoint
ALTER TABLE "token_launches" ADD CONSTRAINT "token_launches_workspace_id_user_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "token_launches" ADD CONSTRAINT "token_launches_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "token_launches" ADD CONSTRAINT "token_launches_transaction_plan_id_chain_action_intents_id_fk" FOREIGN KEY ("transaction_plan_id") REFERENCES "public"."chain_action_intents"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "token_launch_media" ADD CONSTRAINT "token_launch_media_workspace_id_user_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "token_launch_media" ADD CONSTRAINT "token_launch_media_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "token_launch_pools" ADD CONSTRAINT "token_launch_pools_token_launch_id_token_launches_id_fk" FOREIGN KEY ("token_launch_id") REFERENCES "public"."token_launches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "token_launch_state_events" ADD CONSTRAINT "token_launch_state_events_token_launch_id_token_launches_id_fk" FOREIGN KEY ("token_launch_id") REFERENCES "public"."token_launches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "token_launch_state_events" ADD CONSTRAINT "token_launch_state_events_workspace_id_user_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "token_launch_strategy_profiles" ADD CONSTRAINT "token_launch_strategy_profiles_workspace_id_user_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "token_launch_strategy_profiles" ADD CONSTRAINT "token_launch_strategy_profiles_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "token_launch_strategy_profiles" ADD CONSTRAINT "token_launch_strategy_profiles_fee_splitter_intent_id_chain_action_intents_id_fk" FOREIGN KEY ("fee_splitter_intent_id") REFERENCES "public"."chain_action_intents"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "token_launch_strategy_profiles" ADD CONSTRAINT "token_launch_strategy_profiles_strategy_intent_id_chain_action_intents_id_fk" FOREIGN KEY ("strategy_intent_id") REFERENCES "public"."chain_action_intents"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_custom_tokens" ADD CONSTRAINT "workspace_custom_tokens_workspace_id_user_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_custom_tokens" ADD CONSTRAINT "workspace_custom_tokens_source_launch_id_token_launches_id_fk" FOREIGN KEY ("source_launch_id") REFERENCES "public"."token_launches"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_custom_tokens" ADD CONSTRAINT "workspace_custom_tokens_added_by_user_id_user_id_fk" FOREIGN KEY ("added_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "email_message_status_created_idx" ON "email_messages" USING btree ("status","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "token_launch_workspace_request_unique" ON "token_launches" USING btree ("workspace_id","client_request_id");--> statement-breakpoint
CREATE UNIQUE INDEX "token_launch_transaction_hash_unique" ON "token_launches" USING btree ("chain_id","transaction_hash") WHERE "token_launches"."transaction_hash" is not null;--> statement-breakpoint
CREATE INDEX "token_launch_workspace_created_idx" ON "token_launches" USING btree ("workspace_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "token_launch_wallet_created_idx" ON "token_launches" USING btree ("wallet_address","chain_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "token_launch_status_updated_idx" ON "token_launches" USING btree ("status","updated_at");--> statement-breakpoint
CREATE INDEX "token_launch_predicted_token_idx" ON "token_launches" USING btree ("chain_id","predicted_token_address");--> statement-breakpoint
CREATE INDEX "token_launch_plan_idx" ON "token_launches" USING btree ("transaction_plan_id");--> statement-breakpoint
CREATE UNIQUE INDEX "token_launch_media_workspace_hash_unique" ON "token_launch_media" USING btree ("workspace_id","sha256");--> statement-breakpoint
CREATE INDEX "token_launch_media_cid_idx" ON "token_launch_media" USING btree ("cid");--> statement-breakpoint
CREATE INDEX "token_launch_media_workspace_idx" ON "token_launch_media" USING btree ("workspace_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "token_launch_pool_scope_unique" ON "token_launch_pools" USING btree ("chain_id","pool_id");--> statement-breakpoint
CREATE UNIQUE INDEX "token_launch_pool_launch_unique" ON "token_launch_pools" USING btree ("token_launch_id");--> statement-breakpoint
CREATE INDEX "token_launch_pool_token_idx" ON "token_launch_pools" USING btree ("chain_id","token_address");--> statement-breakpoint
CREATE INDEX "token_launch_event_launch_idx" ON "token_launch_state_events" USING btree ("token_launch_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "token_launch_strategy_profile_request_unique" ON "token_launch_strategy_profiles" USING btree ("workspace_id","client_request_id");--> statement-breakpoint
CREATE INDEX "token_launch_strategy_profile_workspace_idx" ON "token_launch_strategy_profiles" USING btree ("workspace_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "token_launch_strategy_profile_strategy_idx" ON "token_launch_strategy_profiles" USING btree ("chain_id","predicted_strategy_address");--> statement-breakpoint
CREATE INDEX "token_launch_strategy_profile_splitter_intent_idx" ON "token_launch_strategy_profiles" USING btree ("fee_splitter_intent_id");--> statement-breakpoint
CREATE INDEX "token_launch_strategy_profile_strategy_intent_idx" ON "token_launch_strategy_profiles" USING btree ("strategy_intent_id");--> statement-breakpoint
CREATE UNIQUE INDEX "workspace_custom_token_scope_unique" ON "workspace_custom_tokens" USING btree ("workspace_id","chain_id","token_address");--> statement-breakpoint
CREATE INDEX "workspace_custom_token_recent_idx" ON "workspace_custom_tokens" USING btree ("workspace_id","updated_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "agent_run_status_started_idx" ON "agent_runs" USING btree ("status","started_at");--> statement-breakpoint
CREATE INDEX "conversations_summary_trgm_gin" ON "conversations" USING gin ("summary_text" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "chain_token_registry_symbol_lower_idx" ON "chain_token_registry" USING btree (lower("symbol"));--> statement-breakpoint
CREATE INDEX "chain_token_registry_address_lower_idx" ON "chain_token_registry" USING btree (lower("address"));--> statement-breakpoint
ALTER TABLE "chain_policies" DROP COLUMN "allow_token_launch";
