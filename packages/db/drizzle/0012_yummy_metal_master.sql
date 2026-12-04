CREATE TABLE "stock_token_backfill_state" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"chain_id" integer NOT NULL,
	"token_address" text NOT NULL,
	"feed_address" text NOT NULL,
	"current_phase" bigint,
	"next_local_round" bigint,
	"earliest_timestamp" timestamp with time zone,
	"latest_timestamp" timestamp with time zone,
	"status" text DEFAULT 'pending' NOT NULL,
	"last_error" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "stock_token_market_state" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"chain_id" integer NOT NULL,
	"token_address" text NOT NULL,
	"feed_address" text,
	"latest_round_id" text,
	"latest_answer_raw" text,
	"latest_decimals" integer,
	"latest_price_usd" numeric(50, 24),
	"source_updated_at" timestamp with time zone,
	"last_observed_at" timestamp with time zone,
	"last_success_at" timestamp with time zone,
	"oracle_paused" boolean DEFAULT false NOT NULL,
	"sequencer_status" text DEFAULT 'unknown' NOT NULL,
	"health" text DEFAULT 'unknown' NOT NULL,
	"last_error_code" text,
	"last_error_message" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "stock_token_oracle_round" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"chain_id" integer NOT NULL,
	"token_address" text NOT NULL,
	"feed_address" text NOT NULL,
	"round_id" text NOT NULL,
	"answer_raw" text NOT NULL,
	"decimals" integer NOT NULL,
	"price_usd" numeric(50, 24) NOT NULL,
	"source_updated_at" timestamp with time zone NOT NULL,
	"observed_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "stock_token_price_candle" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"chain_id" integer NOT NULL,
	"token_address" text NOT NULL,
	"interval" text NOT NULL,
	"bucket_start" timestamp with time zone NOT NULL,
	"open" numeric(50, 24) NOT NULL,
	"high" numeric(50, 24) NOT NULL,
	"low" numeric(50, 24) NOT NULL,
	"close" numeric(50, 24) NOT NULL,
	"sample_count" integer DEFAULT 1 NOT NULL,
	"first_source_updated_at" timestamp with time zone NOT NULL,
	"last_source_updated_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "chain_oracle_registry" ADD COLUMN "status" text DEFAULT 'active' NOT NULL;--> statement-breakpoint
ALTER TABLE "chain_oracle_registry" ADD COLUMN "metadata" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "chain_oracle_registry" ADD COLUMN "updated_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "stock_token_backfill_scope_unique" ON "stock_token_backfill_state" USING btree ("chain_id","token_address","feed_address");--> statement-breakpoint
CREATE UNIQUE INDEX "stock_token_market_state_scope_unique" ON "stock_token_market_state" USING btree ("chain_id","token_address");--> statement-breakpoint
CREATE INDEX "stock_token_market_state_feed_idx" ON "stock_token_market_state" USING btree ("chain_id","feed_address");--> statement-breakpoint
CREATE UNIQUE INDEX "stock_token_oracle_round_feed_round_unique" ON "stock_token_oracle_round" USING btree ("chain_id","feed_address","round_id");--> statement-breakpoint
CREATE INDEX "stock_token_oracle_round_token_time_idx" ON "stock_token_oracle_round" USING btree ("chain_id","token_address","source_updated_at");--> statement-breakpoint
CREATE INDEX "stock_token_oracle_round_feed_round_idx" ON "stock_token_oracle_round" USING btree ("chain_id","feed_address","round_id");--> statement-breakpoint
CREATE UNIQUE INDEX "stock_token_price_candle_scope_unique" ON "stock_token_price_candle" USING btree ("chain_id","token_address","interval","bucket_start");--> statement-breakpoint
CREATE INDEX "stock_token_price_candle_range_idx" ON "stock_token_price_candle" USING btree ("chain_id","token_address","interval","bucket_start");--> statement-breakpoint
CREATE INDEX "chain_oracle_registry_status_idx" ON "chain_oracle_registry" USING btree ("chain_id","status");