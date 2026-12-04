import { createHash } from "node:crypto";
import { and, asc, eq, sql } from "drizzle-orm";
import { db } from "../client.js";
import * as schema from "../schema/index.js";
import { withTransaction, type Transaction } from "../transactions.js";

type TodoRow = typeof schema.todoItem.$inferSelect;

function withTodoOrderLock<T>(userId: string, callback: (tx: Transaction) => Promise<T>): Promise<T> {
  return withTransaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('todo-order'), hashtext(${userId}))`);
    return callback(tx);
  });
}

function inTodoOrder() {
  const table = schema.todoItem;
  return [asc(table.sortOrder), asc(table.createdAt), asc(table.id)];
}

/** An order-only revision; checking off or renaming a task does not invalidate it. */
function orderRevision(todos: readonly { id: string }[]) {
  const hash = createHash("sha256");
  for (const { id } of todos) hash.update(id).update("\0");
  return hash.digest("hex");
}

export async function getTodoList(userId: string) {
  const table = schema.todoItem;
  const todos = await db
    .select({ id: table.id, title: table.title, completed: table.completed })
    .from(table)
    .where(eq(table.userId, userId))
    .orderBy(...inTodoOrder());
  return { todos, revision: orderRevision(todos) };
}

export type TodoList = Awaited<ReturnType<typeof getTodoList>>;

export async function createTodoItem(userId: string, title: string): Promise<TodoRow> {
  return withTodoOrderLock(userId, async (tx) => {
    const [order] = await tx
      .select({ next: sql<number>`coalesce(max(${schema.todoItem.sortOrder}), -1) + 1` })
      .from(schema.todoItem)
      .where(eq(schema.todoItem.userId, userId));
    if (!order) throw new Error("Unable to determine todo order");
    const [row] = await tx.insert(schema.todoItem).values({ userId, title, sortOrder: order.next }).returning();
    if (!row) throw new Error("Unable to create todo item");
    return row;
  });
}

export async function updateTodoItem(
  userId: string,
  id: string,
  patch: { title?: string; completed?: boolean },
): Promise<TodoRow | null> {
  const [row] = await db
    .update(schema.todoItem)
    .set({ ...patch, updatedAt: new Date() })
    .where(and(eq(schema.todoItem.id, id), eq(schema.todoItem.userId, userId)))
    .returning();
  return row ?? null;
}

export async function deleteTodoItem(userId: string, id: string): Promise<boolean> {
  return withTodoOrderLock(userId, async (tx) => {
    const deleted = await tx
      .delete(schema.todoItem)
      .where(and(eq(schema.todoItem.id, id), eq(schema.todoItem.userId, userId)))
      .returning({ id: schema.todoItem.id });
    return deleted.length > 0;
  });
}

export async function reorderTodoItems(
  userId: string,
  move: { id: string; beforeId: string | null; revision: string },
): Promise<boolean> {
  return withTodoOrderLock(userId, async (tx) => {
    const rows = await tx
      .select({ id: schema.todoItem.id })
      .from(schema.todoItem)
      .where(eq(schema.todoItem.userId, userId))
      .orderBy(...inTodoOrder());
    if (move.revision !== orderRevision(rows)) return false;
    const source = rows.findIndex(({ id }) => id === move.id);
    const anchor = move.beforeId === null ? rows.length : rows.findIndex(({ id }) => id === move.beforeId);
    if (source < 0 || anchor < 0 || source === anchor) return false;
    const target = source < anchor ? anchor - 1 : anchor;
    if (source === target) return true;

    const ids = rows.map(({ id }) => id);
    ids.splice(source, 1);
    ids.splice(target, 0, move.id);

    await tx.execute(sql`
      update todo_items as todo
      set sort_order = (ordering.position - 1)::int, updated_at = now()
      from unnest(${sql.param(ids)}::uuid[]) with ordinality as ordering(id, position)
      where todo.user_id = ${userId} and todo.id = ordering.id
        and todo.sort_order <> ordering.position - 1
    `);

    return true;
  });
}
