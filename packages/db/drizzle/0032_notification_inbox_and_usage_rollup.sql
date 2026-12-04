CREATE INDEX "agent_run_completed_at_idx" ON "agent_runs" USING btree ("completed_at") WHERE "agent_runs"."status" = 'completed';--> statement-breakpoint
CREATE INDEX "notification_inbox_idx" ON "notifications" USING btree ("user_id","created_at","id") WHERE "notifications"."status" <> 'dismissed';--> statement-breakpoint
CREATE INDEX "usage_daily_day_idx" ON "usage_daily" USING btree ("day");