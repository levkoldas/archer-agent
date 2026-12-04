CREATE TABLE "token_analysis_candles" (
	"series_id" text NOT NULL,
	"bucket" timestamp with time zone NOT NULL,
	"source_revision" text NOT NULL,
	"open" text NOT NULL,
	"high" text,
	"low" text,
	"close" text NOT NULL,
	"volume" text,
	"complete" boolean NOT NULL,
	"canonical" boolean DEFAULT true NOT NULL,
	CONSTRAINT "token_analysis_candles_series_id_bucket_source_revision_pk" PRIMARY KEY("series_id","bucket","source_revision")
);
--> statement-breakpoint
CREATE TABLE "token_analysis_documents" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"chain_id" integer NOT NULL,
	"address" text NOT NULL,
	"request_id" uuid,
	"source_url" text NOT NULL,
	"content_hash" text NOT NULL,
	"document_type" text NOT NULL,
	"verified_binding" boolean NOT NULL,
	"body" jsonb NOT NULL,
	"storage_ref" text,
	"expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "token_analysis_events" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"chain_id" integer NOT NULL,
	"address" text NOT NULL,
	"block_number" numeric(78, 0) NOT NULL,
	"block_hash" text NOT NULL,
	"transaction_hash" text NOT NULL,
	"log_index" integer NOT NULL,
	"timestamp" timestamp with time zone NOT NULL,
	"canonical" boolean DEFAULT true NOT NULL,
	"body" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "token_analysis_evidence" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"run_id" uuid NOT NULL,
	"request_id" uuid,
	"evidence_id" text NOT NULL,
	"scope" text NOT NULL,
	"body" jsonb NOT NULL,
	"storage_ref" text,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ta_evidence_scope" CHECK (("token_analysis_evidence"."scope" = 'public' AND "token_analysis_evidence"."request_id" IS NULL) OR ("token_analysis_evidence"."scope" = 'workspace' AND "token_analysis_evidence"."request_id" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "token_analysis_holder_snapshots" (
	"chain_id" integer NOT NULL,
	"token_address" text NOT NULL,
	"block_hash" text NOT NULL,
	"block_number" numeric(78, 0) NOT NULL,
	"address" text NOT NULL,
	"balance_raw" numeric(78, 0) NOT NULL,
	"body" jsonb NOT NULL,
	"completeness_version" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "token_analysis_holder_snapshots_chain_id_token_address_block_hash_address_pk" PRIMARY KEY("chain_id","token_address","block_hash","address")
);
--> statement-breakpoint
CREATE TABLE "token_analysis_index_cursors" (
	"stream_id" text PRIMARY KEY NOT NULL,
	"chain_id" integer NOT NULL,
	"address" text NOT NULL,
	"index_type" text NOT NULL,
	"from_block" numeric(78, 0) NOT NULL,
	"last_block" numeric(78, 0) NOT NULL,
	"last_hash" text NOT NULL,
	"state_version" integer DEFAULT 1 NOT NULL,
	"coverage" jsonb NOT NULL,
	"continuation" jsonb,
	"touched_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "token_analysis_modules" (
	"run_id" uuid NOT NULL,
	"module_id" text NOT NULL,
	"collector_version" text DEFAULT '1' NOT NULL,
	"state_version" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"attempt" integer DEFAULT 0 NOT NULL,
	"lease_until" timestamp with time zone,
	"reason_code" text,
	"result_hash" text,
	"progress" jsonb DEFAULT '{}'::jsonb NOT NULL,
	CONSTRAINT "token_analysis_modules_run_id_module_id_collector_version_pk" PRIMARY KEY("run_id","module_id","collector_version")
);
--> statement-breakpoint
CREATE TABLE "token_analysis_private_revisions" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"request_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"body" jsonb NOT NULL,
	"content_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "token_analysis_report_revisions" (
	"run_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"snapshot_hash" text NOT NULL,
	"body" jsonb NOT NULL,
	"published_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "token_analysis_report_revisions_run_id_revision_pk" PRIMARY KEY("run_id","revision")
);
--> statement-breakpoint
CREATE TABLE "token_analysis_requests" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"address" text NOT NULL,
	"input" jsonb NOT NULL,
	"input_hash" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"latest_revision" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"cancelled_at" timestamp with time zone,
	"deleted_at" timestamp with time zone,
	"supersedes_analysis_id" uuid
);
--> statement-breakpoint
CREATE TABLE "token_analysis_request_revisions" (
	"request_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"run_id" uuid NOT NULL,
	"public_revision" integer NOT NULL,
	"private_revision_id" uuid,
	"projection_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "token_analysis_request_revisions_request_id_revision_pk" PRIMARY KEY("request_id","revision")
);
--> statement-breakpoint
CREATE TABLE "token_analysis_runs" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"address" text NOT NULL,
	"chain_id" integer DEFAULT 4663 NOT NULL,
	"input" jsonb NOT NULL,
	"config_fingerprint" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"state_version" integer DEFAULT 0 NOT NULL,
	"lease_until" timestamp with time zone,
	"deadline" timestamp with time zone,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"latest_revision" integer DEFAULT 0 NOT NULL,
	"data_validity" text DEFAULT 'valid' NOT NULL,
	"replacement_run_id" uuid,
	"anchor_block" numeric(78, 0),
	"anchor_hash" text,
	"failure_code" text,
	CONSTRAINT "ta_run_chain" CHECK ("token_analysis_runs"."chain_id" = 4663)
);
--> statement-breakpoint
CREATE TABLE "token_analysis_run_keys" (
	"key" text PRIMARY KEY NOT NULL,
	"run_id" uuid NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "token_analysis_series" (
	"id" text PRIMARY KEY NOT NULL,
	"chain_id" integer NOT NULL,
	"address" text NOT NULL,
	"venue" text NOT NULL,
	"currency" text NOT NULL,
	"basis" text NOT NULL,
	"sampling_method" text NOT NULL,
	"interval_seconds" integer NOT NULL,
	"adjustment_version" text NOT NULL,
	"coverage" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "ta_document_binding_idx" ON "token_analysis_documents" USING btree ("chain_id","address","source_url","content_hash");--> statement-breakpoint
CREATE INDEX "ta_document_expiry_idx" ON "token_analysis_documents" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "ta_event_identity_idx" ON "token_analysis_events" USING btree ("chain_id","block_hash","transaction_hash","log_index");--> statement-breakpoint
CREATE INDEX "ta_event_token_time_idx" ON "token_analysis_events" USING btree ("chain_id","address","timestamp","id");--> statement-breakpoint
CREATE UNIQUE INDEX "ta_evidence_run_id_idx" ON "token_analysis_evidence" USING btree ("run_id","evidence_id");--> statement-breakpoint
CREATE INDEX "ta_evidence_expiry_idx" ON "token_analysis_evidence" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "ta_cursor_activity_idx" ON "token_analysis_index_cursors" USING btree ("touched_at");--> statement-breakpoint
CREATE INDEX "ta_module_lease_idx" ON "token_analysis_modules" USING btree ("status","lease_until");--> statement-breakpoint
CREATE UNIQUE INDEX "ta_private_revision_idx" ON "token_analysis_private_revisions" USING btree ("request_id","revision");--> statement-breakpoint
CREATE UNIQUE INDEX "ta_request_idempotency_idx" ON "token_analysis_requests" USING btree ("workspace_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "ta_request_history_idx" ON "token_analysis_requests" USING btree ("workspace_id","created_at","id");--> statement-breakpoint
CREATE INDEX "ta_request_run_idx" ON "token_analysis_requests" USING btree ("run_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ta_binding_hash_idx" ON "token_analysis_request_revisions" USING btree ("request_id","projection_hash");--> statement-breakpoint
CREATE INDEX "ta_run_target_time_idx" ON "token_analysis_runs" USING btree ("chain_id","address","created_at");--> statement-breakpoint
CREATE INDEX "ta_run_deadline_idx" ON "token_analysis_runs" USING btree ("status","deadline");--> statement-breakpoint
ALTER TABLE "token_analysis_candles" ADD CONSTRAINT "token_analysis_candles_series_id_token_analysis_series_id_fk" FOREIGN KEY ("series_id") REFERENCES "public"."token_analysis_series"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "token_analysis_documents" ADD CONSTRAINT "token_analysis_documents_request_id_token_analysis_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."token_analysis_requests"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "token_analysis_evidence" ADD CONSTRAINT "token_analysis_evidence_run_id_token_analysis_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."token_analysis_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "token_analysis_evidence" ADD CONSTRAINT "token_analysis_evidence_request_id_token_analysis_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."token_analysis_requests"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "token_analysis_modules" ADD CONSTRAINT "token_analysis_modules_run_id_token_analysis_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."token_analysis_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "token_analysis_private_revisions" ADD CONSTRAINT "token_analysis_private_revisions_request_id_token_analysis_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."token_analysis_requests"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "token_analysis_report_revisions" ADD CONSTRAINT "token_analysis_report_revisions_run_id_token_analysis_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."token_analysis_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "token_analysis_requests" ADD CONSTRAINT "token_analysis_requests_workspace_id_user_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "token_analysis_requests" ADD CONSTRAINT "token_analysis_requests_run_id_token_analysis_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."token_analysis_runs"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "token_analysis_request_revisions" ADD CONSTRAINT "token_analysis_request_revisions_request_id_token_analysis_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."token_analysis_requests"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "token_analysis_request_revisions" ADD CONSTRAINT "token_analysis_request_revisions_run_id_token_analysis_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."token_analysis_runs"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "token_analysis_request_revisions" ADD CONSTRAINT "token_analysis_request_revisions_private_revision_id_token_analysis_private_revisions_id_fk" FOREIGN KEY ("private_revision_id") REFERENCES "public"."token_analysis_private_revisions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "token_analysis_run_keys" ADD CONSTRAINT "token_analysis_run_keys_run_id_token_analysis_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."token_analysis_runs"("id") ON DELETE cascade ON UPDATE no action;