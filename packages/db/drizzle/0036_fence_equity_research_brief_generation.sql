ALTER TABLE "equity_research_briefs" ADD COLUMN "generation_id" uuid DEFAULT uuidv7() NOT NULL;--> statement-breakpoint
UPDATE "equity_research_briefs"
SET "status" = 'failed', "failure_code" = 'brief_generation_interrupted', "updated_at" = now()
WHERE "kind" = 'generated' AND "status" IN ('queued', 'generating');--> statement-breakpoint
CREATE INDEX "equity_brief_pending_idx" ON "equity_research_briefs" USING btree ("updated_at","id") WHERE "equity_research_briefs"."kind" = 'generated' and "equity_research_briefs"."status" in ('queued', 'generating');