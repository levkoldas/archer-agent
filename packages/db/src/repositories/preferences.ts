import { eq, sql } from "drizzle-orm";
import { db } from "../client.js";
import * as schema from "../schema/index.js";

/** Get or lazily create a user's preferences row (§14.4). Single upsert
 * instead of SELECT-then-INSERT: `ON CONFLICT DO UPDATE` with a no-op set so
 * an existing row is returned unchanged. */
export async function getUserPreferences(userId: string) {
  const [row] = await db
    .insert(schema.userPreferences)
    .values({ userId })
    .onConflictDoUpdate({
      target: schema.userPreferences.userId,
      set: { updatedAt: sql`${schema.userPreferences.updatedAt}` },
    })
    .returning();
  if (!row) throw new Error("Unable to initialize user preferences");
  return row;
}

/** Merge application layout preferences (pane sizes, §17.3). */
export async function updateLayoutPreferences(userId: string, layout: Record<string, number>): Promise<void> {
  await db
    .update(schema.userPreferences)
    .set({ layoutPreferences: layout, updatedAt: new Date() })
    .where(eq(schema.userPreferences.userId, userId));
}
