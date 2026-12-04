/**
 * Provider preflight persistence (§31.1). Startup/status preflight results are
 * written to chain_provider_preflight so the operator/status UI reflects
 * proven provider health — not mere configuration presence. Only the latest
 * row per provider is retained.
 */
import { sql } from "drizzle-orm";
import { db, schema } from "@robinhood-agent/db";
import type { ProviderPreflightReport } from "@robinhood-agent/robinhood-chain";

export async function persistProviderPreflight(report: ProviderPreflightReport): Promise<void> {
  if (!report || report.checks.length === 0) return;
  await db.transaction(async (tx) => {
    const providers = [...new Set(report.checks.map((check) => check.provider))];
    // One delete + one multi-row insert instead of delete+insert per check.
    if (providers.length > 0) {
      await tx
        .delete(schema.chainProviderPreflight)
        .where(sql`${schema.chainProviderPreflight.provider} in (${sql.join(providers.map((provider) => sql`${provider}`), sql`, `)})`);
    }
    await tx.insert(schema.chainProviderPreflight).values(
      report.checks.map((check) => ({
        provider: check.provider,
        ok: check.ok,
        ...(check.detail ? { detail: check.detail.slice(0, 500) } : {}),
        checkedAt: new Date(check.checkedAt),
      })),
    );
  });
}

