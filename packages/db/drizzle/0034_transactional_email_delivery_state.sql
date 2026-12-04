ALTER TYPE "public"."email_message_status" ADD VALUE 'sending';--> statement-breakpoint
ALTER TYPE "public"."email_message_status" ADD VALUE 'expired';--> statement-breakpoint
ALTER TYPE "public"."email_message_status" ADD VALUE 'delivery_unknown';--> statement-breakpoint
ALTER TABLE "email_messages" ADD COLUMN "delivery_started_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "email_messages" ADD COLUMN "expires_at" timestamp with time zone;--> statement-breakpoint
-- Existing rows lack a recorded link lifetime. Use the shorter of the two
-- configured auth link lifetimes; all new email producers supply the exact TTL.
UPDATE "email_messages" SET "expires_at" = "created_at" + interval '30 minutes';--> statement-breakpoint
ALTER TABLE "email_messages" ALTER COLUMN "expires_at" SET NOT NULL;--> statement-breakpoint
CREATE INDEX "email_message_status_expiry_idx" ON "email_messages" USING btree ("status","expires_at");--> statement-breakpoint
ALTER TABLE "email_messages" ADD CONSTRAINT "email_message_claim_state" CHECK (("email_messages"."status"::text = 'sending') = ("email_messages"."delivery_started_at" IS NOT NULL));