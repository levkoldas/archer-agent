ALTER TYPE "public"."chain_submission_type" ADD VALUE 'provider_authorization';--> statement-breakpoint
CREATE TABLE "chain_provider_preflight" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"provider" text NOT NULL,
	"ok" boolean NOT NULL,
	"detail" text,
	"checked_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "lighter_accounts" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"user_id" uuid NOT NULL,
	"wallet_address" text NOT NULL,
	"account_index" integer NOT NULL,
	"subaccount_index" integer DEFAULT 0 NOT NULL,
	"chain_id" integer DEFAULT 4663 NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "lighter_api_key_references" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"lighter_account_id" uuid NOT NULL,
	"api_key_index" integer NOT NULL,
	"public_key" text NOT NULL,
	"secret_reference" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "lighter_nonce_state" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"lighter_api_key_reference_id" uuid NOT NULL,
	"next_nonce" bigint DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "lighter_orders" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"user_id" uuid NOT NULL,
	"lighter_account_id" uuid,
	"chain_action_intent_id" uuid,
	"provider_order_id" text NOT NULL,
	"market_id" text NOT NULL,
	"side" text NOT NULL,
	"order_type" text NOT NULL,
	"size" text NOT NULL,
	"price" text,
	"status" text DEFAULT 'open' NOT NULL,
	"fill_price" text,
	"filled_size" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "lighter_positions" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"user_id" uuid NOT NULL,
	"lighter_account_id" uuid,
	"market_id" text NOT NULL,
	"size" text NOT NULL,
	"entry_price" text NOT NULL,
	"mark_price" text,
	"unrealized_pnl" text,
	"liquidation_price" text,
	"margin" text,
	"leverage" integer,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "lighter_transactions" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"user_id" uuid NOT NULL,
	"lighter_account_id" uuid,
	"type" text NOT NULL,
	"amount" text NOT NULL,
	"token" text,
	"tx_hash" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "lighter_accounts" ADD CONSTRAINT "lighter_accounts_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lighter_api_key_references" ADD CONSTRAINT "lighter_api_key_references_lighter_account_id_lighter_accounts_id_fk" FOREIGN KEY ("lighter_account_id") REFERENCES "public"."lighter_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lighter_nonce_state" ADD CONSTRAINT "lighter_nonce_state_lighter_api_key_reference_id_lighter_api_key_references_id_fk" FOREIGN KEY ("lighter_api_key_reference_id") REFERENCES "public"."lighter_api_key_references"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lighter_orders" ADD CONSTRAINT "lighter_orders_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lighter_orders" ADD CONSTRAINT "lighter_orders_lighter_account_id_lighter_accounts_id_fk" FOREIGN KEY ("lighter_account_id") REFERENCES "public"."lighter_accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lighter_orders" ADD CONSTRAINT "lighter_orders_chain_action_intent_id_chain_action_intents_id_fk" FOREIGN KEY ("chain_action_intent_id") REFERENCES "public"."chain_action_intents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lighter_positions" ADD CONSTRAINT "lighter_positions_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lighter_positions" ADD CONSTRAINT "lighter_positions_lighter_account_id_lighter_accounts_id_fk" FOREIGN KEY ("lighter_account_id") REFERENCES "public"."lighter_accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lighter_transactions" ADD CONSTRAINT "lighter_transactions_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lighter_transactions" ADD CONSTRAINT "lighter_transactions_lighter_account_id_lighter_accounts_id_fk" FOREIGN KEY ("lighter_account_id") REFERENCES "public"."lighter_accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "chain_provider_preflight_provider_idx" ON "chain_provider_preflight" USING btree ("provider","checked_at");--> statement-breakpoint
CREATE UNIQUE INDEX "lighter_account_scope_unique" ON "lighter_accounts" USING btree ("user_id","wallet_address","account_index","subaccount_index");--> statement-breakpoint
CREATE INDEX "lighter_account_user_idx" ON "lighter_accounts" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "lighter_api_key_index_unique" ON "lighter_api_key_references" USING btree ("lighter_account_id","api_key_index");--> statement-breakpoint
CREATE UNIQUE INDEX "lighter_nonce_key_unique" ON "lighter_nonce_state" USING btree ("lighter_api_key_reference_id");--> statement-breakpoint
CREATE UNIQUE INDEX "lighter_order_provider_id_unique" ON "lighter_orders" USING btree ("user_id","provider_order_id");--> statement-breakpoint
CREATE INDEX "lighter_order_status_idx" ON "lighter_orders" USING btree ("status","updated_at");--> statement-breakpoint
CREATE UNIQUE INDEX "lighter_position_market_unique" ON "lighter_positions" USING btree ("user_id","lighter_account_id","market_id");--> statement-breakpoint
CREATE INDEX "lighter_transaction_user_idx" ON "lighter_transactions" USING btree ("user_id","created_at");