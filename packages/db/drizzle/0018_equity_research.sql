-- Equity Research: stable identity, SEC/XBRL evidence, deterministic read
-- models, tenant-private research, provider state, and rollout metadata.
ALTER TABLE "chain_token_registry" ADD COLUMN IF NOT EXISTS "isin" text;
ALTER TABLE "chain_token_registry" ADD COLUMN IF NOT EXISTS "source_version" text;
ALTER TABLE "chain_token_registry" ADD COLUMN IF NOT EXISTS "source_generated_at" timestamp with time zone;

CREATE TYPE "equity_coverage_tier" AS ENUM ('full', 'fundamentals_partial', 'filings_only', 'fund', 'market_only', 'unsupported');
CREATE TYPE "equity_filing_regime" AS ENUM ('domestic', 'foreign_private', 'fund', 'private', 'unknown');
CREATE TYPE "equity_security_type" AS ENUM ('common_stock', 'preferred_stock', 'adr', 'etf', 'fund', 'unit', 'private', 'other');
CREATE TYPE "equity_identity_status" AS ENUM ('resolved', 'review', 'rejected', 'unresolved');
CREATE TYPE "equity_content_state" AS ENUM ('metadata_only', 'queued', 'available', 'failed', 'too_large');
CREATE TYPE "equity_extraction_status" AS ENUM ('pending', 'available', 'failed', 'too_large', 'unsupported');
CREATE TYPE "equity_periodicity" AS ENUM ('quarter', 'annual', 'ttm', 'instant');
CREATE TYPE "equity_derivation" AS ENUM ('direct', 'ytd_difference', 'annual_minus_quarters', 'sum', 'ratio', 'manual');
CREATE TYPE "equity_brief_status" AS ENUM ('queued', 'generating', 'available', 'failed');

CREATE TABLE "equity_issuers" (
  "id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
  "cik" text,
  "legal_name" text NOT NULL,
  "normalized_name" text NOT NULL,
  "entity_type" text,
  "sic" text,
  "sic_description" text,
  "sector" text,
  "fiscal_year_end" text,
  "state_of_incorporation" text,
  "country_code" text,
  "filing_regime" "equity_filing_regime" DEFAULT 'unknown' NOT NULL,
  "coverage_tier" "equity_coverage_tier" DEFAULT 'market_only' NOT NULL,
  "coverage_reasons" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "sec_payload_hash" text,
  "data_version" integer DEFAULT 1 NOT NULL,
  "last_sec_sync_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "equity_issuer_cik_check" CHECK ("cik" IS NULL OR "cik" ~ '^\d{10}$')
);

CREATE TABLE "equity_securities" (
  "id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
  "issuer_id" uuid,
  "slug" text NOT NULL,
  "security_type" "equity_security_type" DEFAULT 'other' NOT NULL,
  "display_name" text NOT NULL,
  "isin" text,
  "figi" text,
  "composite_figi" text,
  "share_class_figi" text,
  "primary_ticker" text,
  "primary_exchange" text,
  "exchange_mic" text,
  "trading_currency" text,
  "country_code" text,
  "adr_ratio" numeric(30,12),
  "adr_quote_basis" text DEFAULT 'unknown' NOT NULL,
  "shares_basis" text DEFAULT 'unknown' NOT NULL,
  "active_from" date,
  "active_to" date,
  "identity_status" "equity_identity_status" DEFAULT 'unresolved' NOT NULL,
  "data_version" integer DEFAULT 1 NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "equity_security_issuer_id_equity_issuers_id_fk" FOREIGN KEY ("issuer_id") REFERENCES "equity_issuers"("id") ON DELETE SET NULL,
  CONSTRAINT "equity_security_isin_check" CHECK ("isin" IS NULL OR "isin" ~ '^[A-Z]{2}[A-Z0-9]{9}[0-9]$'),
  CONSTRAINT "equity_security_adr_ratio_check" CHECK ("adr_ratio" IS NULL OR "adr_ratio" > 0),
  CONSTRAINT "equity_security_adr_quote_basis_check" CHECK ("adr_quote_basis" IN ('adr', 'ordinary', 'unknown')),
  CONSTRAINT "equity_security_shares_basis_check" CHECK ("shares_basis" IN ('security_class', 'issuer_total', 'adr', 'ordinary', 'unknown'))
);

CREATE TABLE "equity_peer_overrides" (
  "id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
  "target_issuer_id" uuid NOT NULL,
  "target_security_id" uuid,
  "peer_issuer_id" uuid NOT NULL,
  "peer_security_id" uuid,
  "reason" text NOT NULL,
  "priority" integer DEFAULT 0 NOT NULL,
  "active" boolean DEFAULT true NOT NULL,
  "created_by" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "equity_peer_override_target_issuer_id_fk" FOREIGN KEY ("target_issuer_id") REFERENCES "equity_issuers"("id") ON DELETE CASCADE,
  CONSTRAINT "equity_peer_override_target_security_id_fk" FOREIGN KEY ("target_security_id") REFERENCES "equity_securities"("id") ON DELETE CASCADE,
  CONSTRAINT "equity_peer_override_peer_issuer_id_fk" FOREIGN KEY ("peer_issuer_id") REFERENCES "equity_issuers"("id") ON DELETE CASCADE,
  CONSTRAINT "equity_peer_override_peer_security_id_fk" FOREIGN KEY ("peer_security_id") REFERENCES "equity_securities"("id") ON DELETE CASCADE,
  CONSTRAINT "equity_peer_override_distinct_check" CHECK ("target_issuer_id" <> "peer_issuer_id" OR "target_security_id" IS DISTINCT FROM "peer_security_id")
);

CREATE TABLE "equity_security_aliases" (
  "id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
  "security_id" uuid NOT NULL,
  "alias_type" text NOT NULL,
  "value" text NOT NULL,
  "normalized_value" text NOT NULL,
  "source" text NOT NULL,
  "valid_from" date,
  "valid_to" date,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "equity_security_alias_security_id_fk" FOREIGN KEY ("security_id") REFERENCES "equity_securities"("id") ON DELETE CASCADE
);

CREATE TABLE "equity_token_security_links" (
  "id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
  "chain_id" integer NOT NULL,
  "token_address" text NOT NULL,
  "rhj_asset_id" text,
  "security_id" uuid,
  "resolution_method" text,
  "confidence" numeric(6,5),
  "status" "equity_identity_status" DEFAULT 'unresolved' NOT NULL,
  "locked" boolean DEFAULT false NOT NULL,
  "evidence" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "resolved_at" timestamp with time zone,
  "resolved_by" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "equity_token_link_security_id_fk" FOREIGN KEY ("security_id") REFERENCES "equity_securities"("id") ON DELETE SET NULL,
  CONSTRAINT "equity_token_link_address_check" CHECK ("token_address" ~ '^0x[0-9a-f]{40}$'),
  CONSTRAINT "equity_token_link_confidence_check" CHECK ("confidence" IS NULL OR ("confidence" >= 0 AND "confidence" <= 1))
);

CREATE TABLE "equity_identity_candidates" (
  "id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
  "token_link_id" uuid NOT NULL,
  "provider" text NOT NULL,
  "provider_security_id" text,
  "candidate" jsonb NOT NULL,
  "score" numeric(6,5) NOT NULL,
  "score_components" jsonb NOT NULL,
  "contradictions" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "review_status" text DEFAULT 'pending' NOT NULL,
  "superseded_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "equity_identity_candidate_token_link_id_fk" FOREIGN KEY ("token_link_id") REFERENCES "equity_token_security_links"("id") ON DELETE CASCADE
);

CREATE TABLE "equity_identity_decisions" (
  "id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
  "token_link_id" uuid NOT NULL,
  "candidate_id" uuid,
  "security_id" uuid,
  "decision" text NOT NULL,
  "actor" text NOT NULL,
  "reason" text NOT NULL,
  "prior_state" jsonb NOT NULL,
  "next_state" jsonb NOT NULL,
  "evidence" jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "equity_identity_decision_token_link_id_fk" FOREIGN KEY ("token_link_id") REFERENCES "equity_token_security_links"("id") ON DELETE CASCADE,
  CONSTRAINT "equity_identity_decision_candidate_id_fk" FOREIGN KEY ("candidate_id") REFERENCES "equity_identity_candidates"("id") ON DELETE SET NULL,
  CONSTRAINT "equity_identity_decision_security_id_fk" FOREIGN KEY ("security_id") REFERENCES "equity_securities"("id") ON DELETE SET NULL
);

CREATE TABLE "equity_identity_overrides" (
  "id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
  "rhj_asset_id" text,
  "chain_id" integer,
  "token_address" text,
  "security_id" uuid,
  "override" jsonb NOT NULL,
  "reason" text NOT NULL,
  "locked" boolean DEFAULT true NOT NULL,
  "created_by" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "equity_identity_override_security_id_fk" FOREIGN KEY ("security_id") REFERENCES "equity_securities"("id") ON DELETE RESTRICT,
  CONSTRAINT "equity_identity_override_locator_check" CHECK ("rhj_asset_id" is not null or ("chain_id" is not null and "token_address" is not null)),
  CONSTRAINT "equity_identity_override_deployment_pair_check" CHECK (("chain_id" is null) = ("token_address" is null))
);

CREATE TABLE "equity_sec_tickers" (
  "cik" text NOT NULL,
  "ticker" text NOT NULL,
  "exchange" text,
  "name" text NOT NULL,
  "normalized_name" text NOT NULL,
  "source_hash" text NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "equity_sec_tickers_cik_ticker_pk" PRIMARY KEY ("cik", "ticker")
);

CREATE TABLE "equity_filings" (
  "id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
  "issuer_id" uuid NOT NULL,
  "accession_number" text NOT NULL,
  "display_accession" text NOT NULL,
  "form" text NOT NULL,
  "base_form" text NOT NULL,
  "amendment" boolean DEFAULT false NOT NULL,
  "category" text DEFAULT 'other' NOT NULL,
  "filed_date" date NOT NULL,
  "report_date" date,
  "accepted_at" timestamp with time zone,
  "primary_document" text,
  "file_number" text,
  "film_number" text,
  "items" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "inline_xbrl" boolean DEFAULT false NOT NULL,
  "source_url" text NOT NULL,
  "archive_path" text NOT NULL,
  "metadata_hash" text NOT NULL,
  "content_hash" text,
  "content_state" "equity_content_state" DEFAULT 'metadata_only' NOT NULL,
  "source_retrieved_at" timestamp with time zone DEFAULT now() NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "equity_filing_issuer_id_fk" FOREIGN KEY ("issuer_id") REFERENCES "equity_issuers"("id") ON DELETE CASCADE
);

CREATE TABLE "equity_filing_documents" (
  "id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
  "filing_id" uuid NOT NULL,
  "sequence" integer NOT NULL,
  "filename" text NOT NULL,
  "document_type" text,
  "description" text,
  "source_url" text NOT NULL,
  "byte_size" integer,
  "mime_type" text,
  "content_hash" text,
  "storage_key" text,
  "compressed_text" text,
  "sanitized_text" text,
  "extraction_status" "equity_extraction_status" DEFAULT 'pending' NOT NULL,
  "extraction_version" text,
  "extraction_error" text,
  "retrieved_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "equity_filing_document_filing_id_fk" FOREIGN KEY ("filing_id") REFERENCES "equity_filings"("id") ON DELETE CASCADE
);

CREATE TABLE "equity_document_chunks" (
  "id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
  "document_id" uuid NOT NULL,
  "issuer_id" uuid NOT NULL,
  "ordinal" integer NOT NULL,
  "heading_path" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "character_start" integer NOT NULL,
  "character_end" integer NOT NULL,
  "normalized_text" text NOT NULL,
  "source_anchor" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "chunker_version" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "equity_document_chunk_document_id_fk" FOREIGN KEY ("document_id") REFERENCES "equity_filing_documents"("id") ON DELETE CASCADE,
  CONSTRAINT "equity_document_chunk_issuer_id_fk" FOREIGN KEY ("issuer_id") REFERENCES "equity_issuers"("id") ON DELETE CASCADE
);

CREATE TABLE "equity_xbrl_facts" (
  "id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
  "issuer_id" uuid NOT NULL,
  "taxonomy" text NOT NULL,
  "concept" text NOT NULL,
  "value" numeric(50,18) NOT NULL,
  "unit" text NOT NULL,
  "period_start" date,
  "period_end" date NOT NULL,
  "instant" boolean DEFAULT false NOT NULL,
  "fiscal_year" integer,
  "fiscal_period" text,
  "form" text,
  "frame" text,
  "accession_number" text,
  "filed_date" date,
  "source_payload_hash" text NOT NULL,
  "segment" jsonb,
  "segment_hash" text DEFAULT 'none' NOT NULL,
  "quality_flags" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "equity_xbrl_fact_issuer_id_fk" FOREIGN KEY ("issuer_id") REFERENCES "equity_issuers"("id") ON DELETE CASCADE
);

CREATE TABLE "equity_normalization_diagnostics" (
  "id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
  "issuer_id" uuid NOT NULL,
  "normalizer_version" text NOT NULL,
  "source_payload_hash" text NOT NULL,
  "metric_key" text NOT NULL,
  "candidate" jsonb NOT NULL,
  "score" numeric(12,5) NOT NULL,
  "selected" boolean DEFAULT false NOT NULL,
  "quality_flags" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "rejected_reasons" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "equity_normalization_diagnostic_issuer_id_fk" FOREIGN KEY ("issuer_id") REFERENCES "equity_issuers"("id") ON DELETE CASCADE
);

CREATE TABLE "equity_financial_observations" (
  "id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
  "issuer_id" uuid NOT NULL,
  "metric_key" text NOT NULL,
  "period_start" date,
  "period_end" date NOT NULL,
  "fiscal_year" integer,
  "fiscal_period" text,
  "periodicity" "equity_periodicity" NOT NULL,
  "value" numeric(50,18) NOT NULL,
  "unit" text NOT NULL,
  "currency" text,
  "derivation" "equity_derivation" NOT NULL,
  "source_fact_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "accession_numbers" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "quality_flags" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "confidence" numeric(6,5) NOT NULL,
  "normalizer_version" text NOT NULL,
  "current" boolean DEFAULT true NOT NULL,
  "computed_at" timestamp with time zone DEFAULT now() NOT NULL,
  "published_at" timestamp with time zone,
  "filed_at" date,
  "superseded_at" timestamp with time zone,
  CONSTRAINT "equity_financial_observation_issuer_id_fk" FOREIGN KEY ("issuer_id") REFERENCES "equity_issuers"("id") ON DELETE CASCADE
);

CREATE TABLE "equity_metric_snapshots" (
  "id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
  "security_id" uuid NOT NULL,
  "issuer_id" uuid,
  "as_of" timestamp with time zone NOT NULL,
  "snapshot_date" date NOT NULL,
  "reference_quote_value" numeric(50,18),
  "reference_quote_currency" text,
  "reference_quote_source" text,
  "reference_quote_at" timestamp with time zone,
  "token_reference_value" numeric(50,18),
  "token_reference_currency" text,
  "token_reference_at" timestamp with time zone,
  "token_market_value" numeric(50,18),
  "token_market_quote_currency" text,
  "token_market_at" timestamp with time zone,
  "token_market_status" text,
  "token_market_pair_id" text,
  "token_spread_to_reference_pct" numeric(30,12),
  "token_liquidity_usd" numeric(50,18),
  "token_volume_24h_usd" numeric(50,18),
  "shares_value" numeric(50,18),
  "shares_source_id" text,
  "shares_as_of" date,
  "fx_value" numeric(30,12),
  "fx_source_id" text,
  "market_cap" numeric(50,18),
  "enterprise_value" numeric(50,18),
  "revenue_growth_ttm" numeric(30,12),
  "gross_margin" numeric(30,12),
  "operating_margin" numeric(30,12),
  "net_margin" numeric(30,12),
  "fcf_margin" numeric(30,12),
  "current_ratio" numeric(30,12),
  "debt_to_equity" numeric(30,12),
  "roa" numeric(30,12),
  "roe" numeric(30,12),
  "roic" numeric(30,12),
  "pe" numeric(30,12),
  "ps" numeric(30,12),
  "pb" numeric(30,12),
  "ev_sales" numeric(30,12),
  "ev_operating_income" numeric(30,12),
  "fcf_yield" numeric(30,12),
  "earnings_yield" numeric(30,12),
  "additional_metrics" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "metric_details" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "warnings" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "source_refs" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "calculator_version" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "equity_metric_snapshot_security_id_fk" FOREIGN KEY ("security_id") REFERENCES "equity_securities"("id") ON DELETE CASCADE,
  CONSTRAINT "equity_metric_snapshot_issuer_id_fk" FOREIGN KEY ("issuer_id") REFERENCES "equity_issuers"("id") ON DELETE SET NULL,
  CONSTRAINT "equity_metric_snapshot_token_market_status_check" CHECK ("token_market_status" IS NULL OR "token_market_status" IN ('initializing', 'active', 'stale', 'no_pair', 'unavailable'))
);

CREATE TABLE "equity_events" (
  "id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
  "issuer_id" uuid,
  "security_id" uuid,
  "event_type" text NOT NULL,
  "occurred_at" timestamp with time zone,
  "announced_at" timestamp with time zone,
  "effective_at" timestamp with time zone,
  "title" text NOT NULL,
  "summary" text,
  "payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "confidence" numeric(6,5) DEFAULT '1' NOT NULL,
  "estimated" boolean DEFAULT false NOT NULL,
  "source_filing_id" uuid,
  "source_document_id" uuid,
  "deduplication_key" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "equity_event_issuer_id_fk" FOREIGN KEY ("issuer_id") REFERENCES "equity_issuers"("id") ON DELETE CASCADE,
  CONSTRAINT "equity_event_security_id_fk" FOREIGN KEY ("security_id") REFERENCES "equity_securities"("id") ON DELETE CASCADE,
  CONSTRAINT "equity_event_source_filing_id_fk" FOREIGN KEY ("source_filing_id") REFERENCES "equity_filings"("id") ON DELETE SET NULL,
  CONSTRAINT "equity_event_source_document_id_fk" FOREIGN KEY ("source_document_id") REFERENCES "equity_filing_documents"("id") ON DELETE SET NULL
);

CREATE TABLE "equity_sync_state" (
  "provider" text NOT NULL,
  "resource_type" text NOT NULL,
  "entity_id" text NOT NULL,
  "etag" text,
  "last_modified" text,
  "content_hash" text,
  "cursor" text,
  "last_attempt_at" timestamp with time zone,
  "last_success_at" timestamp with time zone,
  "last_change_at" timestamp with time zone,
  "next_due_at" timestamp with time zone,
  "consecutive_failures" integer DEFAULT 0 NOT NULL,
  "last_error_category" text,
  "lease_owner" text,
  "lease_expires_at" timestamp with time zone,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "equity_sync_state_pk" PRIMARY KEY ("provider", "resource_type", "entity_id")
);

CREATE TABLE "equity_ingestion_outbox" (
  "id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
  "event_type" text NOT NULL,
  "aggregate_id" text NOT NULL,
  "idempotency_key" text NOT NULL,
  "payload" jsonb NOT NULL,
  "status" text DEFAULT 'pending' NOT NULL,
  "attempt_count" integer DEFAULT 0 NOT NULL,
  "last_error" text,
  "available_at" timestamp with time zone DEFAULT now() NOT NULL,
  "processed_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE "equity_fx_rates" (
  "base_currency" text NOT NULL,
  "quote_currency" text NOT NULL,
  "as_of" date NOT NULL,
  "value" numeric(30,12) NOT NULL,
  "provider" text DEFAULT 'ecb' NOT NULL,
  "source_hash" text NOT NULL,
  "retrieved_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "equity_fx_rates_pk" PRIMARY KEY ("base_currency", "quote_currency", "as_of")
);

CREATE TABLE "equity_watchlists" (
  "id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
  "user_id" uuid NOT NULL,
  "name" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "equity_watchlist_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE
);

CREATE TABLE "equity_watchlist_items" (
  "watchlist_id" uuid NOT NULL,
  "security_id" uuid NOT NULL,
  "sort_order" integer DEFAULT 0 NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "equity_watchlist_items_pk" PRIMARY KEY ("watchlist_id", "security_id"),
  CONSTRAINT "equity_watchlist_item_watchlist_id_fk" FOREIGN KEY ("watchlist_id") REFERENCES "equity_watchlists"("id") ON DELETE CASCADE,
  CONSTRAINT "equity_watchlist_item_security_id_fk" FOREIGN KEY ("security_id") REFERENCES "equity_securities"("id") ON DELETE CASCADE
);

CREATE TABLE "equity_saved_screens" (
  "id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
  "user_id" uuid NOT NULL,
  "name" text NOT NULL,
  "screen" jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "equity_saved_screen_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE
);

CREATE TABLE "equity_notes" (
  "id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
  "user_id" uuid NOT NULL,
  "security_id" uuid NOT NULL,
  "title" text NOT NULL,
  "body" text NOT NULL,
  "source_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "chunk_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "equity_note_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE,
  CONSTRAINT "equity_note_security_id_fk" FOREIGN KEY ("security_id") REFERENCES "equity_securities"("id") ON DELETE CASCADE
);

CREATE TABLE "equity_research_briefs" (
  "id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
  "user_id" uuid NOT NULL,
  "security_id" uuid NOT NULL,
  "input_data_hash" text NOT NULL,
  "prompt_version" text NOT NULL,
  "kind" text NOT NULL,
  "status" "equity_brief_status" DEFAULT 'queued' NOT NULL,
  "data_cutoff" timestamp with time zone NOT NULL,
  "model_provider" text,
  "model_alias" text,
  "model_id" text,
  "input_bundle" jsonb,
  "sections" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "failure_code" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "equity_research_brief_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE,
  CONSTRAINT "equity_research_brief_security_id_fk" FOREIGN KEY ("security_id") REFERENCES "equity_securities"("id") ON DELETE CASCADE
);

CREATE TABLE "equity_popularity" (
  "security_id" uuid PRIMARY KEY NOT NULL,
  "view_count" integer DEFAULT 0 NOT NULL,
  "unique_viewer_count" integer DEFAULT 0 NOT NULL,
  "watchlist_count" integer DEFAULT 0 NOT NULL,
  "last_viewed_at" timestamp with time zone,
  "hot_until" timestamp with time zone,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "equity_popularity_security_id_fk" FOREIGN KEY ("security_id") REFERENCES "equity_securities"("id") ON DELETE CASCADE,
  CONSTRAINT "equity_popularity_watchlist_count_check" CHECK ("watchlist_count" >= 0)
);

CREATE TABLE "equity_popularity_viewers" (
  "security_id" uuid NOT NULL,
  "user_id" uuid NOT NULL,
  "last_viewed_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "equity_popularity_viewers_pk" PRIMARY KEY ("security_id", "user_id"),
  CONSTRAINT "equity_popularity_viewer_security_id_fk" FOREIGN KEY ("security_id") REFERENCES "equity_securities"("id") ON DELETE CASCADE,
  CONSTRAINT "equity_popularity_viewer_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE
);

CREATE UNIQUE INDEX "equity_issuer_cik_unique" ON "equity_issuers" ("cik") WHERE "cik" IS NOT NULL;
CREATE INDEX "equity_issuer_normalized_name_idx" ON "equity_issuers" ("normalized_name");
CREATE INDEX "equity_issuer_normalized_name_trgm_idx" ON "equity_issuers" USING gin ("normalized_name" gin_trgm_ops);
CREATE INDEX "equity_issuer_coverage_updated_idx" ON "equity_issuers" ("coverage_tier", "updated_at");
CREATE UNIQUE INDEX "equity_security_slug_unique" ON "equity_securities" ("slug");
CREATE UNIQUE INDEX "equity_security_isin_unique" ON "equity_securities" ("isin") WHERE "isin" IS NOT NULL;
CREATE INDEX "equity_security_figi_idx" ON "equity_securities" ("figi");
CREATE INDEX "equity_security_composite_figi_idx" ON "equity_securities" ("composite_figi");
CREATE INDEX "equity_security_ticker_mic_idx" ON "equity_securities" ("primary_ticker", "exchange_mic");
CREATE INDEX "equity_security_issuer_idx" ON "equity_securities" ("issuer_id");
CREATE INDEX "equity_security_display_name_trgm_idx" ON "equity_securities" USING gin ("display_name" gin_trgm_ops);
CREATE UNIQUE INDEX "equity_peer_override_scope_unique" ON "equity_peer_overrides" (
  "target_issuer_id", COALESCE("target_security_id", '00000000-0000-0000-0000-000000000000'::uuid),
  "peer_issuer_id", COALESCE("peer_security_id", '00000000-0000-0000-0000-000000000000'::uuid)
);
CREATE INDEX "equity_peer_override_target_idx" ON "equity_peer_overrides" ("target_issuer_id", "target_security_id", "active", "priority");
CREATE UNIQUE INDEX "equity_security_alias_scope_unique" ON "equity_security_aliases" ("security_id", "alias_type", "normalized_value", "source");
CREATE INDEX "equity_security_alias_search_idx" ON "equity_security_aliases" ("normalized_value");
CREATE INDEX "equity_security_alias_trgm_idx" ON "equity_security_aliases" USING gin ("normalized_value" gin_trgm_ops);
CREATE UNIQUE INDEX "equity_token_link_scope_unique" ON "equity_token_security_links" ("chain_id", "token_address");
CREATE UNIQUE INDEX "equity_token_link_rhj_asset_chain_unique" ON "equity_token_security_links" ("rhj_asset_id", "chain_id") WHERE "rhj_asset_id" IS NOT NULL;
CREATE INDEX "equity_token_link_security_idx" ON "equity_token_security_links" ("security_id");
CREATE INDEX "equity_token_link_status_idx" ON "equity_token_security_links" ("status", "updated_at");
CREATE INDEX "equity_identity_candidate_link_score_idx" ON "equity_identity_candidates" ("token_link_id", "score");
CREATE INDEX "equity_identity_decision_link_created_idx" ON "equity_identity_decisions" ("token_link_id", "created_at");
CREATE UNIQUE INDEX "equity_identity_override_rhj_unique" ON "equity_identity_overrides" ("rhj_asset_id") WHERE "rhj_asset_id" IS NOT NULL;
CREATE UNIQUE INDEX "equity_identity_override_token_unique" ON "equity_identity_overrides" ("chain_id", "token_address") WHERE "chain_id" IS NOT NULL AND "token_address" IS NOT NULL;
CREATE INDEX "equity_sec_ticker_search_idx" ON "equity_sec_tickers" ("ticker", "normalized_name");
CREATE INDEX "equity_sec_ticker_name_trgm_idx" ON "equity_sec_tickers" USING gin ("normalized_name" gin_trgm_ops);
CREATE UNIQUE INDEX "equity_filing_issuer_accession_unique" ON "equity_filings" ("issuer_id", "accession_number");
CREATE INDEX "equity_filing_issuer_filed_idx" ON "equity_filings" ("issuer_id", "filed_date");
CREATE INDEX "equity_filing_issuer_form_report_idx" ON "equity_filings" ("issuer_id", "form", "report_date");
CREATE INDEX "equity_filing_accepted_idx" ON "equity_filings" ("accepted_at");
CREATE UNIQUE INDEX "equity_filing_document_scope_unique" ON "equity_filing_documents" ("filing_id", "sequence", "filename");
CREATE INDEX "equity_filing_document_hash_idx" ON "equity_filing_documents" ("content_hash");
CREATE UNIQUE INDEX "equity_document_chunk_ordinal_unique" ON "equity_document_chunks" ("document_id", "ordinal", "chunker_version");
CREATE INDEX "equity_document_chunk_issuer_idx" ON "equity_document_chunks" ("issuer_id", "created_at");
CREATE INDEX "equity_document_chunk_fts_idx" ON "equity_document_chunks" USING gin (to_tsvector('english', "normalized_text"));
CREATE UNIQUE INDEX "equity_xbrl_fact_source_unique" ON "equity_xbrl_facts" (
  "issuer_id", "taxonomy", "concept", "unit", COALESCE("period_start", DATE '0001-01-01'), "period_end", "instant",
  COALESCE("fiscal_year", -1), COALESCE("fiscal_period", ''), COALESCE("form", ''),
  COALESCE("accession_number", ''), COALESCE("frame", ''), "segment_hash", "value", "source_payload_hash"
);
CREATE INDEX "equity_xbrl_fact_concept_period_idx" ON "equity_xbrl_facts" ("issuer_id", "concept", "period_end");
CREATE INDEX "equity_xbrl_fact_payload_created_idx" ON "equity_xbrl_facts" ("issuer_id", "source_payload_hash", "created_at");
CREATE INDEX "equity_normalization_diagnostic_issuer_version_idx" ON "equity_normalization_diagnostics" ("issuer_id", "normalizer_version", "metric_key");
CREATE UNIQUE INDEX "equity_observation_current_unique" ON "equity_financial_observations" ("issuer_id", "metric_key", "periodicity", "period_end", "unit", "normalizer_version") WHERE "current" = true;
CREATE INDEX "equity_observation_series_idx" ON "equity_financial_observations" ("issuer_id", "metric_key", "periodicity", "period_end");
CREATE UNIQUE INDEX "equity_metric_snapshot_daily_unique" ON "equity_metric_snapshots" ("security_id", "snapshot_date", "calculator_version");
CREATE INDEX "equity_metric_snapshot_screen_idx" ON "equity_metric_snapshots" ("snapshot_date", "market_cap", "revenue_growth_ttm");
CREATE INDEX "equity_metric_snapshot_screen_metrics_idx" ON "equity_metric_snapshots" ("market_cap", "revenue_growth_ttm", "operating_margin", "fcf_yield", "debt_to_equity", "token_liquidity_usd");
CREATE UNIQUE INDEX "equity_event_dedup_unique" ON "equity_events" ("deduplication_key");
CREATE INDEX "equity_event_security_time_idx" ON "equity_events" ("security_id", "occurred_at");
CREATE INDEX "equity_event_issuer_time_idx" ON "equity_events" ("issuer_id", "occurred_at");
CREATE INDEX "equity_sync_due_idx" ON "equity_sync_state" ("provider", "resource_type", "next_due_at");
CREATE UNIQUE INDEX "equity_ingestion_outbox_idempotency_unique" ON "equity_ingestion_outbox" ("idempotency_key");
CREATE INDEX "equity_ingestion_outbox_pending_idx" ON "equity_ingestion_outbox" ("status", "available_at");
CREATE UNIQUE INDEX "equity_watchlist_user_name_unique" ON "equity_watchlists" ("user_id", "name");
CREATE INDEX "equity_watchlist_item_order_idx" ON "equity_watchlist_items" ("watchlist_id", "sort_order");
CREATE UNIQUE INDEX "equity_saved_screen_user_name_unique" ON "equity_saved_screens" ("user_id", "name");
CREATE INDEX "equity_note_user_security_idx" ON "equity_notes" ("user_id", "security_id", "updated_at");
CREATE UNIQUE INDEX "equity_brief_cache_unique" ON "equity_research_briefs" ("user_id", "security_id", "input_data_hash", "prompt_version");
CREATE INDEX "equity_brief_user_created_idx" ON "equity_research_briefs" ("user_id", "created_at");
CREATE INDEX "equity_popularity_hot_idx" ON "equity_popularity" ("watchlist_count", "hot_until", "last_viewed_at");
