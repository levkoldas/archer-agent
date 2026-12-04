CREATE TYPE "public"."chain_action_source" AS ENUM('chat', 'automation', 'direct_ui');--> statement-breakpoint
CREATE TYPE "public"."chain_action_status" AS ENUM('draft', 'normalizing', 'quoting', 'simulating', 'simulation_failed', 'eligibility_denied', 'policy_denied', 'awaiting_approval', 'awaiting_wallet_signature', 'approved', 'signing', 'submitting', 'submitted', 'soft_confirmed', 'posted_to_l1', 'finalized', 'reverted', 'failed', 'unknown', 'reconciliation_required', 'expired', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."chain_approval_source" AS ENUM('user', 'policy', 'delegated_session');--> statement-breakpoint
CREATE TYPE "public"."chain_approval_status" AS ENUM('pending', 'approved', 'denied', 'expired', 'invalidated');--> statement-breakpoint
CREATE TYPE "public"."chain_bridge_status" AS ENUM('source_pending', 'source_confirmed', 'in_flight', 'retryable_pending', 'retryable_redeemable', 'destination_ready', 'claimable', 'claim_submitted', 'completed', 'failed');--> statement-breakpoint
CREATE TYPE "public"."chain_contract_registry_status" AS ENUM('verified', 'quarantined', 'unverified');--> statement-breakpoint
CREATE TYPE "public"."chain_eligibility_result" AS ENUM('unverified', 'eligible', 'restricted');--> statement-breakpoint
CREATE TYPE "public"."chain_execution_account_status" AS ENUM('active', 'revoked', 'expired', 'error');--> statement-breakpoint
CREATE TYPE "public"."chain_execution_mode" AS ENUM('external_wallet', 'wallet_batch', 'smart_account', 'delegated_session');--> statement-breakpoint
CREATE TYPE "public"."chain_execution_result" AS ENUM('pending', 'accepted', 'ambiguous', 'rejected', 'failed');--> statement-breakpoint
CREATE TYPE "public"."chain_policy_mode" AS ENUM('confirm_all', 'delegated_limited');--> statement-breakpoint
CREATE TYPE "public"."chain_session_status" AS ENUM('active', 'expired', 'revoked');--> statement-breakpoint
CREATE TYPE "public"."chain_submission_type" AS ENUM('transaction', 'batch_transaction', 'typed_data', 'user_operation', 'bridge');--> statement-breakpoint
CREATE TABLE "chain_action_approvals" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"chain_action_intent_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"status" "chain_approval_status" DEFAULT 'pending' NOT NULL,
	"source" "chain_approval_source" DEFAULT 'user' NOT NULL,
	"bound_digest" text NOT NULL,
	"simulation_hash" text,
	"policy_hash" text,
	"decision_session_id" text,
	"step_up_source" text,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "chain_action_intents" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"user_id" uuid NOT NULL,
	"execution_account_id" uuid,
	"automation_run_id" uuid,
	"chain_id" integer NOT NULL,
	"source" "chain_action_source" DEFAULT 'chat' NOT NULL,
	"action_class" text NOT NULL,
	"kind" text NOT NULL,
	"schema_version" integer DEFAULT 1 NOT NULL,
	"protocol" text,
	"target" text,
	"normalized_payload" jsonb NOT NULL,
	"normalized_hash" text NOT NULL,
	"asset_flows" jsonb,
	"quote_provider" text,
	"quote_id" text,
	"quote_payload" jsonb,
	"quote_expires_at" timestamp with time zone,
	"simulation_block" bigint,
	"simulation_payload" jsonb,
	"simulation_hash" text,
	"policy_id" uuid,
	"policy_version" integer,
	"policy_snapshot" jsonb,
	"policy_hash" text,
	"risk_class" text,
	"status" "chain_action_status" DEFAULT 'draft' NOT NULL,
	"approval_expires_at" timestamp with time zone,
	"execution_mode" "chain_execution_mode",
	"client_idempotency_key" text NOT NULL,
	"tx_hash" text,
	"user_op_hash" text,
	"wallet_call_id" text,
	"external_order_id" text,
	"error_code" text,
	"error_message" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"submitted_at" timestamp with time zone,
	"soft_confirmed_at" timestamp with time zone,
	"posted_to_l1_at" timestamp with time zone,
	"finalized_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "chain_bridge_intents" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"user_id" uuid NOT NULL,
	"source_chain_id" integer NOT NULL,
	"destination_chain_id" integer NOT NULL,
	"source_token" text NOT NULL,
	"destination_token" text NOT NULL,
	"amount" text NOT NULL,
	"provider" text NOT NULL,
	"route" jsonb,
	"source_tx_hash" text,
	"destination_tx_hash" text,
	"retryable_ticket_id" text,
	"message_id" text,
	"claim_tx_hash" text,
	"status" "chain_bridge_status" DEFAULT 'source_pending' NOT NULL,
	"challenge_ends_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "chain_contract_registry" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"chain_id" integer NOT NULL,
	"address" text NOT NULL,
	"protocol" text NOT NULL,
	"contract_name" text NOT NULL,
	"version" text,
	"abi" jsonb,
	"abi_hash" text,
	"source_url" text,
	"proxy_type" text,
	"implementation_address" text,
	"bytecode_hash" text,
	"verified" boolean DEFAULT false NOT NULL,
	"risk_class" text,
	"status" "chain_contract_registry_status" DEFAULT 'verified' NOT NULL,
	"valid_from" timestamp with time zone DEFAULT now() NOT NULL,
	"valid_until" timestamp with time zone,
	"last_verified_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "chain_eligibility" (
	"user_id" uuid NOT NULL,
	"capability" text NOT NULL,
	"result" "chain_eligibility_result" DEFAULT 'unverified' NOT NULL,
	"policy_version" integer DEFAULT 0 NOT NULL,
	"attested_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chain_eligibility_user_id_capability_pk" PRIMARY KEY("user_id","capability")
);
--> statement-breakpoint
CREATE TABLE "chain_execution_accounts" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"user_id" uuid NOT NULL,
	"wallet_address_id" uuid,
	"chain_id" integer NOT NULL,
	"address" text NOT NULL,
	"mode" "chain_execution_mode" NOT NULL,
	"provider" text NOT NULL,
	"smart_account_type" text,
	"capabilities" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"delegation_metadata" jsonb,
	"status" "chain_execution_account_status" DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone,
	CONSTRAINT "chain_execution_account_address_check" CHECK ("chain_execution_accounts"."address" ~ '^0x[0-9A-Fa-f]{40}$')
);
--> statement-breakpoint
CREATE TABLE "chain_execution_attempts" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"chain_action_intent_id" uuid NOT NULL,
	"approval_id" uuid,
	"attempt_number" integer NOT NULL,
	"idempotency_key" text NOT NULL,
	"submission_type" "chain_submission_type" NOT NULL,
	"request_payload" jsonb NOT NULL,
	"response_payload" jsonb,
	"result" "chain_execution_result" DEFAULT 'pending' NOT NULL,
	"error" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "chain_oracle_registry" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"chain_id" integer NOT NULL,
	"asset_address" text NOT NULL,
	"oracle_type" text NOT NULL,
	"feed_address" text NOT NULL,
	"stream_id" text,
	"decimals" integer,
	"heartbeat_seconds" integer,
	"semantics" text NOT NULL,
	"source_url" text,
	"last_refreshed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "chain_policies" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"mode" "chain_policy_mode" DEFAULT 'confirm_all' NOT NULL,
	"mainnet_enabled" boolean DEFAULT true NOT NULL,
	"allow_transfers" boolean DEFAULT true NOT NULL,
	"allow_swaps" boolean DEFAULT true NOT NULL,
	"allow_token_approvals" boolean DEFAULT true NOT NULL,
	"allow_bridges" boolean DEFAULT false NOT NULL,
	"allow_liquidity" boolean DEFAULT false NOT NULL,
	"allow_lending" boolean DEFAULT false NOT NULL,
	"allow_borrowing" boolean DEFAULT false NOT NULL,
	"allow_perpetuals" boolean DEFAULT false NOT NULL,
	"allow_contract_calls" boolean DEFAULT false NOT NULL,
	"allow_contract_deployment" boolean DEFAULT false NOT NULL,
	"allow_token_launch" boolean DEFAULT false NOT NULL,
	"maximum_native_per_action" numeric(20, 8),
	"maximum_native_per_day" numeric(20, 8),
	"maximum_token_amounts" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"maximum_gas" numeric(20, 8),
	"maximum_slippage_bps" integer DEFAULT 100 NOT NULL,
	"recipient_allowlist" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"contract_allowlist" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"protocol_allowlist" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"token_allowlist" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"token_denylist" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"maximum_allowance" numeric(20, 8),
	"unlimited_approvals_allowed" boolean DEFAULT false NOT NULL,
	"autonomous_action_allowlist" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"session_maximum_duration_seconds" integer DEFAULT 2592000 NOT NULL,
	"allowed_destination_chains" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"high_value_finality_threshold" numeric(20, 8),
	"stock_token_eligibility_required" boolean DEFAULT true NOT NULL,
	"perpetual_eligibility_required" boolean DEFAULT true NOT NULL,
	"enforced_version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "chain_sessions" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"owner_execution_account_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"chain_id" integer NOT NULL,
	"provider" text NOT NULL,
	"provider_session_id" text,
	"session_public_key" text,
	"secret_key_reference" text,
	"permission_payload" jsonb NOT NULL,
	"permission_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"status" "chain_session_status" DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "chain_token_registry" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"chain_id" integer NOT NULL,
	"address" text NOT NULL,
	"standard" text NOT NULL,
	"symbol" text,
	"name" text,
	"decimals" integer,
	"source_type" text NOT NULL,
	"source_id" text,
	"robinhood_uid" text,
	"current_multiplier" text,
	"pending_multiplier" text,
	"pending_multiplier_effective_at" timestamp with time zone,
	"asset_status" text,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"last_refreshed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "chain_transactions" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"chain_id" integer NOT NULL,
	"hash" text NOT NULL,
	"user_op_hash" text,
	"wallet_call_id" text,
	"from" text NOT NULL,
	"to" text,
	"nonce" bigint,
	"value" text,
	"calldata_hash" text,
	"block_number" bigint,
	"block_hash" text,
	"receipt" jsonb,
	"soft_confirmed_at" timestamp with time zone,
	"posted_to_l1_at" timestamp with time zone,
	"finalized_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "chain_action_approvals" ADD CONSTRAINT "chain_action_approvals_chain_action_intent_id_chain_action_intents_id_fk" FOREIGN KEY ("chain_action_intent_id") REFERENCES "public"."chain_action_intents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chain_action_approvals" ADD CONSTRAINT "chain_action_approvals_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chain_action_intents" ADD CONSTRAINT "chain_action_intents_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chain_action_intents" ADD CONSTRAINT "chain_action_intents_execution_account_id_chain_execution_accounts_id_fk" FOREIGN KEY ("execution_account_id") REFERENCES "public"."chain_execution_accounts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chain_bridge_intents" ADD CONSTRAINT "chain_bridge_intents_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chain_eligibility" ADD CONSTRAINT "chain_eligibility_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chain_execution_accounts" ADD CONSTRAINT "chain_execution_accounts_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chain_execution_attempts" ADD CONSTRAINT "chain_execution_attempts_chain_action_intent_id_chain_action_intents_id_fk" FOREIGN KEY ("chain_action_intent_id") REFERENCES "public"."chain_action_intents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chain_execution_attempts" ADD CONSTRAINT "chain_execution_attempts_approval_id_chain_action_approvals_id_fk" FOREIGN KEY ("approval_id") REFERENCES "public"."chain_action_approvals"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chain_policies" ADD CONSTRAINT "chain_policies_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chain_sessions" ADD CONSTRAINT "chain_sessions_owner_execution_account_id_chain_execution_accounts_id_fk" FOREIGN KEY ("owner_execution_account_id") REFERENCES "public"."chain_execution_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chain_sessions" ADD CONSTRAINT "chain_sessions_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "chain_approval_intent_idx" ON "chain_action_approvals" USING btree ("chain_action_intent_id","created_at");--> statement-breakpoint
CREATE INDEX "chain_approval_user_pending_idx" ON "chain_action_approvals" USING btree ("user_id","status","expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "chain_action_user_idempotency_unique" ON "chain_action_intents" USING btree ("user_id","client_idempotency_key");--> statement-breakpoint
CREATE INDEX "chain_action_user_created_idx" ON "chain_action_intents" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "chain_action_status_idx" ON "chain_action_intents" USING btree ("status","updated_at");--> statement-breakpoint
CREATE INDEX "chain_action_execution_account_idx" ON "chain_action_intents" USING btree ("execution_account_id","created_at");--> statement-breakpoint
CREATE INDEX "chain_action_tx_hash_idx" ON "chain_action_intents" USING btree ("tx_hash");--> statement-breakpoint
CREATE INDEX "chain_bridge_user_created_idx" ON "chain_bridge_intents" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "chain_bridge_status_idx" ON "chain_bridge_intents" USING btree ("status","updated_at");--> statement-breakpoint
CREATE UNIQUE INDEX "chain_contract_registry_scope_unique" ON "chain_contract_registry" USING btree ("chain_id","address");--> statement-breakpoint
CREATE INDEX "chain_contract_registry_protocol_idx" ON "chain_contract_registry" USING btree ("chain_id","protocol");--> statement-breakpoint
CREATE UNIQUE INDEX "chain_execution_account_scope_unique" ON "chain_execution_accounts" USING btree ("user_id","chain_id","address","mode");--> statement-breakpoint
CREATE INDEX "chain_execution_account_user_idx" ON "chain_execution_accounts" USING btree ("user_id","chain_id");--> statement-breakpoint
CREATE UNIQUE INDEX "chain_execution_attempt_idempotency_unique" ON "chain_execution_attempts" USING btree ("idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "chain_execution_attempt_intent_number_unique" ON "chain_execution_attempts" USING btree ("chain_action_intent_id","attempt_number");--> statement-breakpoint
CREATE UNIQUE INDEX "chain_oracle_registry_scope_unique" ON "chain_oracle_registry" USING btree ("chain_id","asset_address","oracle_type");--> statement-breakpoint
CREATE INDEX "chain_oracle_registry_feed_idx" ON "chain_oracle_registry" USING btree ("chain_id","feed_address");--> statement-breakpoint
CREATE INDEX "chain_session_account_idx" ON "chain_sessions" USING btree ("owner_execution_account_id","status");--> statement-breakpoint
CREATE INDEX "chain_session_user_idx" ON "chain_sessions" USING btree ("user_id","status","expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "chain_token_registry_scope_unique" ON "chain_token_registry" USING btree ("chain_id","address");--> statement-breakpoint
CREATE INDEX "chain_token_registry_robinhood_uid_idx" ON "chain_token_registry" USING btree ("robinhood_uid");--> statement-breakpoint
CREATE INDEX "chain_token_registry_symbol_idx" ON "chain_token_registry" USING btree ("chain_id","symbol");--> statement-breakpoint
CREATE UNIQUE INDEX "chain_transaction_hash_unique" ON "chain_transactions" USING btree ("chain_id","hash");--> statement-breakpoint
CREATE INDEX "chain_transaction_from_idx" ON "chain_transactions" USING btree ("chain_id","from","created_at");--> statement-breakpoint
CREATE INDEX "chain_transaction_userop_idx" ON "chain_transactions" USING btree ("chain_id","user_op_hash");