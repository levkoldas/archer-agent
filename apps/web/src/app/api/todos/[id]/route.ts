import { z } from "zod";
import { deleteTodoItem, updateTodoItem } from "@robinhood-agent/db";
import { NotFound } from "@robinhood-agent/shared";
import { apiError, parseJsonRequest } from "@/lib/api-errors";
import { requireSession } from "@/lib/session";
import { todoTitle } from "@/lib/todo-input";

const paramsSchema = z.object({ id: z.uuid() });
const patchSchema = z
  .strictObject({
    title: todoTitle.optional(),
    completed: z.boolean().optional(),
  })
  .refine((value) => value.title !== undefined || value.completed !== undefined, {
    message: "At least one field is required",
  });
export const runtime = "nodejs";

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireSession(request);
    const { id } = paramsSchema.parse(await context.params);
    const input = await parseJsonRequest(request, patchSchema, { maxBytes: 2_048, source: "todo_update" });
    const patch: { title?: string; completed?: boolean } = {};
    if (input.title !== undefined) patch.title = input.title;
    if (input.completed !== undefined) patch.completed = input.completed;
    const todo = await updateTodoItem(session.user.id, id, patch);
    if (!todo) throw new NotFound();
    return Response.json({ todo }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return apiError(error);
  }
}

export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireSession(request);
    const { id } = paramsSchema.parse(await context.params);
    const removed = await deleteTodoItem(session.user.id, id);
    if (!removed) throw new NotFound();
    return Response.json({ removed: true }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return apiError(error);
  }
}
