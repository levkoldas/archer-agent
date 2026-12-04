-- Better Auth 1.7.3+ identifies accounts by provider_id and account_id again.
-- Install the new key first so duplicate identities cannot be merged or lost.
CREATE UNIQUE INDEX "account_provider_account_unique" ON "account" USING btree ("provider_id","account_id");--> statement-breakpoint
DROP INDEX "account_issuer_account_unique";--> statement-breakpoint
ALTER TABLE "account" DROP COLUMN "issuer";