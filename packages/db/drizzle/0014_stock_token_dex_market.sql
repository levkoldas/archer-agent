-- Zero-Chainlink Stock Token pricing migration (§14, §42).
-- New DEX Screener market tables. The retired oracle tables
-- (stock_token_market_state, stock_token_oracle_round, stock_token_price_candle,
-- stock_token_backfill_state) are deliberately NOT dropped in this deployment:
-- a rolling deployment could briefly have old workers running against the old
-- schema. A follow-up cleanup deployment drops them.

CREATE TABLE IF NOT EXISTS "stock_token_dex_pair" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"chain_id" integer NOT NULL,
	"token_address" text NOT NULL,
	"provider" text NOT NULL,
	"provider_chain_id" text NOT NULL,
	"pair_id" text NOT NULL,
	"dex_id" text,
	"pair_url" text,
	"base_token_address" text NOT NULL,
	"quote_token_address" text NOT NULL,
	"labels" jsonb,
	"pair_created_at" timestamp with time zone,
	"last_price_usd" numeric(50, 24),
	"last_liquidity_usd" numeric(50, 24),
	"last_volume_24h_usd" numeric(50, 24),
	"last_price_change_24h_pct" numeric(50, 24),
	"last_txns_24h" jsonb,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS "stock_token_dex_pair_scope_unique" ON "stock_token_dex_pair" ("chain_id","token_address","provider","pair_id");
CREATE INDEX IF NOT EXISTS "stock_token_dex_pair_token_idx" ON "stock_token_dex_pair" ("chain_id","token_address");

CREATE TABLE IF NOT EXISTS "stock_token_dex_market_state" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"chain_id" integer NOT NULL,
	"token_address" text NOT NULL,
	"symbol" text,
	"selected_pair_id" text,
	"selected_dex_id" text,
	"selection_version" integer DEFAULT 0 NOT NULL,
	"selection_reason" text,
	"selected_at" timestamp with time zone,
	"last_pair_switch_at" timestamp with time zone,
	"last_observed_at" timestamp with time zone,
	"last_success_at" timestamp with time zone,
	"status" text DEFAULT 'initializing' NOT NULL,
	"last_error_code" text,
	"last_error_message" text,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS "stock_token_dex_market_state_scope_unique" ON "stock_token_dex_market_state" ("chain_id","token_address");

CREATE TABLE IF NOT EXISTS "stock_token_dex_price_candle" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"chain_id" integer NOT NULL,
	"token_address" text NOT NULL,
	"pair_id" text NOT NULL,
	"interval" text NOT NULL,
	"bucket_start" timestamp with time zone NOT NULL,
	"open" numeric(50, 24) NOT NULL,
	"high" numeric(50, 24) NOT NULL,
	"low" numeric(50, 24) NOT NULL,
	"close" numeric(50, 24) NOT NULL,
	"sample_count" integer DEFAULT 1 NOT NULL,
	"first_observed_at" timestamp with time zone NOT NULL,
	"last_observed_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS "stock_token_dex_candle_scope_unique" ON "stock_token_dex_price_candle" ("chain_id","token_address","pair_id","interval","bucket_start");
CREATE INDEX IF NOT EXISTS "stock_token_dex_candle_range_idx" ON "stock_token_dex_price_candle" ("chain_id","token_address","pair_id","interval","bucket_start");
