-- Better Auth 1.7 account identities are keyed by issuer + account_id.
-- Existing deployments only configure the credential provider today. The
-- conservative fallback below supports slug-like local OAuth provider ids and
-- deliberately aborts rather than inventing an incorrect issuer for an unsafe
-- provider id that would require percent-encoding.
ALTER TABLE "account" ADD COLUMN "issuer" text;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM "account"
    WHERE "provider_id" NOT IN ('credential', 'siwe')
      AND "provider_id" !~ '^[A-Za-z0-9._~-]+$'
  ) THEN
    RAISE EXCEPTION 'Cannot safely backfill Better Auth account issuer for non-slug provider_id';
  END IF;
END $$;
--> statement-breakpoint
UPDATE "account"
SET
  "issuer" = CASE
    WHEN "provider_id" = 'credential' THEN 'local:credential'
    WHEN "provider_id" = 'siwe' THEN 'local:siwe'
    ELSE 'local:oauth:' || "provider_id"
  END,
  "account_id" = CASE
    WHEN "provider_id" = 'credential' THEN "user_id"::text
    ELSE "account_id"
  END;
--> statement-breakpoint
ALTER TABLE "account" ALTER COLUMN "issuer" SET NOT NULL;
--> statement-breakpoint
DROP INDEX IF EXISTS "account_provider_account_unique";
--> statement-breakpoint
CREATE UNIQUE INDEX "account_issuer_account_unique" ON "account" USING btree ("issuer", "account_id");
--> statement-breakpoint

CREATE TABLE "wallet_address" (
  "id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
  "user_id" uuid NOT NULL,
  "address" text NOT NULL,
  "chain_id" integer NOT NULL,
  "is_primary" boolean DEFAULT false NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "wallet_address_format_check" CHECK ("wallet_address"."address" ~ '^0x[0-9A-Fa-f]{40}$'),
  CONSTRAINT "wallet_address_chain_check" CHECK ("wallet_address"."chain_id" > 0)
);
--> statement-breakpoint
ALTER TABLE "wallet_address" ADD CONSTRAINT "wallet_address_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "wallet_address_chain_unique" ON "wallet_address" USING btree (lower("address"), "chain_id");
--> statement-breakpoint
CREATE INDEX "wallet_address_user_idx" ON "wallet_address" USING btree ("user_id");
--> statement-breakpoint
CREATE INDEX "wallet_address_address_idx" ON "wallet_address" USING btree (lower("address"));
--> statement-breakpoint
CREATE UNIQUE INDEX "wallet_address_one_primary_per_user" ON "wallet_address" USING btree ("user_id") WHERE "is_primary" = true;
--> statement-breakpoint

-- Better Auth intentionally scopes SIWE identity by address + chain_id.
-- This matters for ERC-1271 smart accounts: the same hexadecimal address can
-- represent different contracts/owners on different chains. The expression
-- unique index above enforces that exact identity case-insensitively.

CREATE TABLE "wallet_link_challenges" (
  "id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
  "user_id" uuid NOT NULL,
  "nonce" text NOT NULL,
  "address" text NOT NULL,
  "chain_id" integer NOT NULL,
  "message" text NOT NULL,
  "expires_at" timestamp with time zone NOT NULL,
  "consumed_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "wallet_link_challenge_address_check" CHECK ("wallet_link_challenges"."address" ~ '^0x[0-9A-Fa-f]{40}$'),
  CONSTRAINT "wallet_link_challenge_chain_check" CHECK ("wallet_link_challenges"."chain_id" > 0)
);
--> statement-breakpoint
ALTER TABLE "wallet_link_challenges" ADD CONSTRAINT "wallet_link_challenges_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "wallet_link_challenge_nonce_unique" ON "wallet_link_challenges" USING btree ("nonce");
--> statement-breakpoint
CREATE INDEX "wallet_link_challenge_user_idx" ON "wallet_link_challenges" USING btree ("user_id", "created_at");
--> statement-breakpoint
CREATE INDEX "wallet_link_challenge_expiry_idx" ON "wallet_link_challenges" USING btree ("expires_at");
