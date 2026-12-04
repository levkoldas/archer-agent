/**
 * Operator/development smoke validation (§1, §23): validated configuration,
 * provider file + model aliases, PostgreSQL reachability, and both Valkey
 * instances. Production deployment uses /api/health/ready after process start.
 * External providers (LLM, Robinhood MCP) are never contacted.
 *
 * Usage: corepack pnpm smoke
 */
import { getEnv, loadProviderFile, resolveConfiguredModel } from "@robinhood-agent/config";
import { checkDatabase, closeDatabase } from "@robinhood-agent/db";
import { checkValkey, closeValkeyConnections } from "@robinhood-agent/queue";
import { createLogger } from "@robinhood-agent/logging";

const log = createLogger({ component: "smoke" });

async function step(label: string, fn: () => Promise<void>): Promise<void> {
  try {
    await fn();
    log.info({ step: label }, "ok");
  } catch (error) {
    log.error({ step: label, err: error }, "FAILED");
    process.exitCode = 1;
    throw error;
  }
}

async function main(): Promise<void> {
  await step("env-validation", async () => {
    getEnv();
  });
  await step("provider-config", async () => {
    const file = loadProviderFile();
    resolveConfiguredModel(file);
  });
  await step("postgresql", async () => {
    await checkDatabase();
  });
  await step("valkey-queue-and-cache", async () => {
    await checkValkey();
  });
  log.info({}, "smoke validation passed");
}

main()
  .catch(() => {
    process.exitCode = 1;
  })
  .finally(async () => {
    await Promise.allSettled([closeValkeyConnections(), closeDatabase()]);
  });
