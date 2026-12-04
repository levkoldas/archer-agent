CREATE TABLE "token_analysis_fund_snapshots" (
	"id" text PRIMARY KEY NOT NULL,
	"chain_id" integer NOT NULL,
	"address" text NOT NULL,
	"as_of" timestamp with time zone NOT NULL,
	"currency" text NOT NULL,
	"nav" numeric,
	"aum" numeric,
	"expense_ratio_pct" numeric,
	"body" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "token_analysis_candles" ALTER COLUMN "open" SET DATA TYPE numeric USING "open"::numeric;--> statement-breakpoint
ALTER TABLE "token_analysis_candles" ALTER COLUMN "high" SET DATA TYPE numeric USING "high"::numeric;--> statement-breakpoint
ALTER TABLE "token_analysis_candles" ALTER COLUMN "low" SET DATA TYPE numeric USING "low"::numeric;--> statement-breakpoint
ALTER TABLE "token_analysis_candles" ALTER COLUMN "close" SET DATA TYPE numeric USING "close"::numeric;--> statement-breakpoint
ALTER TABLE "token_analysis_candles" ALTER COLUMN "volume" SET DATA TYPE numeric USING "volume"::numeric;--> statement-breakpoint
CREATE INDEX "ta_fund_target_time_idx" ON "token_analysis_fund_snapshots" USING btree ("chain_id","address","as_of");--> statement-breakpoint
CREATE UNIQUE INDEX "ta_private_owner_idx" ON "token_analysis_private_revisions" USING btree ("id","request_id");--> statement-breakpoint
ALTER TABLE "token_analysis_request_revisions" ADD CONSTRAINT "ta_binding_public_fk" FOREIGN KEY ("run_id","public_revision") REFERENCES "public"."token_analysis_report_revisions"("run_id","revision") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "token_analysis_request_revisions" ADD CONSTRAINT "ta_binding_private_owner_fk" FOREIGN KEY ("private_revision_id","request_id") REFERENCES "public"."token_analysis_private_revisions"("id","request_id") ON DELETE no action ON UPDATE no action;