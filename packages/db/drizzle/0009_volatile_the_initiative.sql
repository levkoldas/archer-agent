CREATE TYPE "public"."chain_provider_order_status" AS ENUM('created', 'signed', 'submitted', 'open', 'partially_filled', 'filled', 'cancelled', 'expired', 'failed');--> statement-breakpoint
ALTER TYPE "public"."chain_session_status" ADD VALUE 'revocation_pending' BEFORE 'expired';--> statement-breakpoint
ALTER TYPE "public"."chain_session_status" ADD VALUE 'revocation_failed' BEFORE 'expired';--> statement-breakpoint
CREATE TABLE "chain_proposal_snapshots" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"user_id" uuid NOT NULL,
	"chain_id" integer NOT NULL,
	"action_class" text NOT NULL,
	"kind" text NOT NULL,
	"provider" text NOT NULL,
	"quote_id" text,
	"payload" jsonb NOT NULL,
	"plan" jsonb,
	"facts" jsonb,
	"slippage_bps" integer,
	"expires_at" timestamp with time zone,
	"status" text DEFAULT 'active' NOT NULL,
	"consumed_by_intent_id" uuid,
	"consumed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "chain_provider_orders" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"user_id" uuid NOT NULL,
	"chain_action_intent_id" uuid NOT NULL,
	"execution_attempt_id" uuid,
	"provider" text NOT NULL,
	"external_order_id" text NOT NULL,
	"quote_id" text,
	"signature_hash" text,
	"status" "chain_provider_order_status" DEFAULT 'created' NOT NULL,
	"submission_state" text DEFAULT 'created' NOT NULL,
	"fill_tx_hashes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"payload" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "chain_spend_reservations" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"user_id" uuid NOT NULL,
	"chain_action_intent_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"token" text,
	"amount_wei" text NOT NULL,
	"period" text NOT NULL,
	"period_key" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"session_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"released_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "chain_action_intents" ADD COLUMN "plan_hash" text;--> statement-breakpoint
ALTER TABLE "chain_action_intents" ADD COLUMN "approval_digest" text;--> statement-breakpoint
ALTER TABLE "chain_action_intents" ADD COLUMN "simulation_evidence" jsonb;--> statement-breakpoint
ALTER TABLE "chain_action_intents" ADD COLUMN "correlation_id" text;--> statement-breakpoint
ALTER TABLE "chain_bridge_intents" ADD COLUMN "chain_action_intent_id" uuid;--> statement-breakpoint
ALTER TABLE "chain_bridge_intents" ADD COLUMN "provider_quote_id" text;--> statement-breakpoint
ALTER TABLE "chain_bridge_intents" ADD COLUMN "source_confirmed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "chain_bridge_intents" ADD COLUMN "source_confirmation_block" bigint;--> statement-breakpoint
ALTER TABLE "chain_execution_attempts" ADD COLUMN "signature_hash" text;--> statement-breakpoint
ALTER TABLE "chain_execution_attempts" ADD COLUMN "quote_id" text;--> statement-breakpoint
ALTER TABLE "chain_policies" ADD COLUMN "maximum_allowance_tokens" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "chain_policies" ADD COLUMN "never_infinite_approval" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "chain_sessions" ADD COLUMN "requested_permission_payload" jsonb;--> statement-breakpoint
ALTER TABLE "chain_sessions" ADD COLUMN "granted_permission_payload" jsonb;--> statement-breakpoint
ALTER TABLE "chain_sessions" ADD COLUMN "granted_permission_hash" text;--> statement-breakpoint
ALTER TABLE "chain_proposal_snapshots" ADD CONSTRAINT "chain_proposal_snapshots_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chain_provider_orders" ADD CONSTRAINT "chain_provider_orders_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chain_provider_orders" ADD CONSTRAINT "chain_provider_orders_chain_action_intent_id_chain_action_intents_id_fk" FOREIGN KEY ("chain_action_intent_id") REFERENCES "public"."chain_action_intents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chain_provider_orders" ADD CONSTRAINT "chain_provider_orders_execution_attempt_id_chain_execution_attempts_id_fk" FOREIGN KEY ("execution_attempt_id") REFERENCES "public"."chain_execution_attempts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chain_spend_reservations" ADD CONSTRAINT "chain_spend_reservations_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chain_spend_reservations" ADD CONSTRAINT "chain_spend_reservations_chain_action_intent_id_chain_action_intents_id_fk" FOREIGN KEY ("chain_action_intent_id") REFERENCES "public"."chain_action_intents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "chain_proposal_user_created_idx" ON "chain_proposal_snapshots" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "chain_proposal_status_expiry_idx" ON "chain_proposal_snapshots" USING btree ("status","expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "chain_provider_order_scope_unique" ON "chain_provider_orders" USING btree ("user_id","provider","external_order_id");--> statement-breakpoint
CREATE INDEX "chain_provider_order_intent_idx" ON "chain_provider_orders" USING btree ("chain_action_intent_id");--> statement-breakpoint
CREATE INDEX "chain_provider_order_status_idx" ON "chain_provider_orders" USING btree ("status","updated_at");--> statement-breakpoint
CREATE INDEX "chain_spend_reservation_period_idx" ON "chain_spend_reservations" USING btree ("user_id","period","period_key","status");--> statement-breakpoint
CREATE INDEX "chain_spend_reservation_intent_idx" ON "chain_spend_reservations" USING btree ("chain_action_intent_id");--> statement-breakpoint
ALTER TABLE "chain_bridge_intents" ADD CONSTRAINT "chain_bridge_intents_chain_action_intent_id_chain_action_intents_id_fk" FOREIGN KEY ("chain_action_intent_id") REFERENCES "public"."chain_action_intents"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "chain_bridge_intent_idx" ON "chain_bridge_intents" USING btree ("chain_action_intent_id");