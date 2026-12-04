-- Some pre-greenfield installations used publishing/published outbox states.
-- Preserve their rows while enabling the canonical worker lease state.
ALTER TYPE "public"."outbox_status" ADD VALUE IF NOT EXISTS 'processing';
--> statement-breakpoint
DO $$
BEGIN
  -- Legacy event keys were mandatory, whereas current producers use stable
  -- queue IDs and transactional run keys. Give retained legacy keys a unique
  -- default without dropping the column or its existing uniqueness constraint.
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='outbox_events' AND column_name='idempotency_key' AND data_type='uuid') THEN
    ALTER TABLE "public"."outbox_events" ALTER COLUMN "idempotency_key" SET DEFAULT uuidv7();
  ELSIF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='outbox_events' AND column_name='idempotency_key') THEN
    ALTER TABLE "public"."outbox_events" ALTER COLUMN "idempotency_key" SET DEFAULT uuidv7()::text;
  END IF;
END $$;
