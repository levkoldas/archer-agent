import { fileURLToPath } from "node:url";
import type { PoolClient } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { readMigrationFiles, type MigrationMeta } from "drizzle-orm/migrator";
import { pool } from "./client.js";

const migrationsFolder = fileURLToPath(new URL("../drizzle/", import.meta.url));

function orderedMigrations() {
  const migrations = readMigrationFiles({ migrationsFolder });
  let latest;
  for (const migration of migrations) {
    if (!Number.isSafeInteger(migration.folderMillis) || migration.folderMillis <= 0) {
      throw new Error(`Invalid migration journal timestamp: ${migration.folderMillis}`);
    }
    if (latest && migration.folderMillis <= latest.folderMillis) {
      throw new Error(
        `Migration journal timestamps must increase strictly: ${migration.folderMillis} is not newer than ${latest.folderMillis}`,
      );
    }
    latest = migration;
  }
  if (!latest) throw new Error("The packaged migration journal is empty");
  return migrations;
}

async function verifyAppliedMigrations(client: PoolClient, migrations: readonly MigrationMeta[]): Promise<number> {
  const { rows } = await client.query<{ hash: string; created_at: string | null }>(
    "select hash, created_at::text from drizzle.__drizzle_migrations order by created_at asc nulls first limit $1",
    [migrations.length + 1],
  );
  for (const [index, applied] of rows.entries()) {
    const expected = migrations[index];
    if (!expected || applied.created_at !== String(expected.folderMillis) || applied.hash !== expected.hash) {
      throw new Error(`Migration ledger entry ${index + 1} (${applied.created_at}) does not match the packaged history`);
    }
  }
  return rows.length;
}

/**
 * Production migration entrypoint. Runs once during deployment before process
 * restart; it never runs automatically from web/worker startup (§14.2).
 */
async function main(): Promise<void> {
  const migrations = orderedMigrations();
  const client = await pool.connect();
  try {
    // Drizzle reads its ledger before opening the migration transaction.
    // Keep the lock, DDL and final ledger read on the same backend.
    const { rows: [server] } = await client.query<{ version: number; locked: boolean; ledger_exists: boolean }>(
      `select current_setting('server_version_num')::integer as version,
              pg_try_advisory_lock(hashtext('robinhood-agent'), hashtext('drizzle-migrations')) as locked,
              to_regclass('drizzle.__drizzle_migrations') is not null as ledger_exists`,
    );
    if (!server || server.version < 180000) {
      throw new Error("Migrations require PostgreSQL 18 or later for native UUIDv7");
    }
    if (!server.locked) throw new Error("Another process is applying database migrations");

    // Drizzle chooses pending entries using only the latest timestamp. A
    // matching tip alone would miss edited, duplicated, or skipped ancestors.
    if (server.ledger_exists && (await verifyAppliedMigrations(client, migrations)) === migrations.length) return;

    await migrate(drizzle({ client }), { migrationsFolder });

    if ((await verifyAppliedMigrations(client, migrations)) !== migrations.length) {
      throw new Error("Migration ledger does not cover the full packaged history");
    }
  } finally {
    // Close, rather than recycle, the session that owns the advisory lock.
    client.release(true);
  }
}

main()
  .finally(() => pool.end())
  .then(() => console.log("Migrations applied successfully."))
  .catch((error: unknown) => {
    console.error("Migration failed:", error);
    process.exitCode = 1;
  });
