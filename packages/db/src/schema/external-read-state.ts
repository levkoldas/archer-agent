import { sql } from "drizzle-orm";
import { bigint, check, index, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";

export const externalReadRevision = pgTable("external_read_revisions", {
  scopeKind: text("scope_kind").notNull(), scopeId: text("scope_id").notNull(),
  revision: bigint("revision", { mode: "bigint" }).notNull().default(sql`0`),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [primaryKey({ columns: [table.scopeKind, table.scopeId] }),
  check("external_read_revision_nonnegative", sql`${table.revision} >= 0`),
  check("external_read_revision_scope", sql`${table.scopeKind} in ('broker_connection', 'chain_registry', 'dex_projection')`)]);

export const externalReadMutation = pgTable("external_read_mutations", {
  id: uuid("id").primaryKey().default(sql`uuidv7()`), connectionId: uuid("connection_id").notNull(),
  operationReference: text("operation_reference").notNull(), operationType: text("operation_type").notNull(),
  state: text("state").notNull().default("open"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [uniqueIndex("external_read_mutation_operation").on(table.operationReference),
  index("external_read_mutation_unresolved").on(table.connectionId, table.createdAt).where(sql`${table.state} <> 'settled'`),
  check("external_read_mutation_state", sql`${table.state} in ('open', 'ambiguous', 'settled')`)]);
