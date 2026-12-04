import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { getEnv } from "@robinhood-agent/config";
import * as schema from "./schema/index.js";
const { Pool } = pg;

function createPool(): pg.Pool {
  const env = getEnv();
  const processKind = process.env["ROBINHOOD_AGENT_PROCESS"];
  let max =
    processKind === "worker"
      ? env.DATABASE_WORKER_POOL_MAX
      : processKind === "migration"
        ? 1
        : env.DATABASE_WEB_POOL_MAX;
  // Worker-role isolation (§85, §87 of the Terminal spec): role-specific pool
  // budgets keep the total application connection count inside a documented
  // host budget when critical/market/research workers run as separate
  // processes on the same VPS.
  if (processKind === "worker") {
    if (env.WORKER_ROLE === "critical") max = env.DATABASE_CRITICAL_WORKER_POOL_MAX;
    else if (env.WORKER_ROLE === "market") max = env.DATABASE_MARKET_WORKER_POOL_MAX;
    else if (env.WORKER_ROLE === "research") max = env.DATABASE_RESEARCH_WORKER_POOL_MAX;
    else if (env.WORKER_ROLE === "analysis") max = env.DATABASE_ANALYSIS_WORKER_POOL_MAX;
  }
  const pool = new Pool({
    connectionString: env.DATABASE_URL,
    max,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    application_name: `robinhood-agent-${processKind ?? "app"}-${processKind === "worker" ? env.WORKER_ROLE : "default"}`,
    allowExitOnIdle: false,
    options: "-c timezone=UTC",
  });
  // node-postgres evicts broken idle connections. Report the background
  // failure without crashing the process; in-flight queries still reject.
  pool.on("error", (error) => console.error("PostgreSQL idle connection failed:", error));
  return pool;
}

export const pool = createPool();
export const db = drizzle({ client: pool, schema, casing: "snake_case" });

export async function checkDatabase(): Promise<void> {
  await pool.query("select 1");
}

export async function closeDatabase(): Promise<void> {
  await pool.end();
}
