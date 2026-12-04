ALTER TABLE "chain_action_intents" ADD COLUMN "origin_surface" text;
ALTER TABLE "chain_action_intents" ADD COLUMN "origin_metadata" jsonb;
CREATE INDEX "chain_action_user_origin_created_idx" ON "chain_action_intents" USING btree ("user_id","origin_surface","created_at");
ALTER TYPE "outbox_status" ADD VALUE IF NOT EXISTS 'dead_lettered';
