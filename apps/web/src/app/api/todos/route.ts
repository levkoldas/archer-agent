import { z } from "zod";
import { createTodoItem, getTodoList } from "@robinhood-agent/db";
import { apiError, parseJsonRequest } from "@/lib/api-errors";
import { requireSession } from "@/lib/session";
import { todoTitle } from "@/lib/todo-input";

const createSchema = z.strictObject({ title: todoTitle });
export const runtime = "nodejs";

export async function GET(request: Request) {
  try {
    const session = await requireSession(request);
    return Response.json(await getTodoList(session.user.id), { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return apiError(error);
  }
}

export async function POST(request: Request) {
  try {
    const session = await requireSession(request);
    const input = await parseJsonRequest(request, createSchema, { maxBytes: 2_048, source: "todo_create" });
    const todo = await createTodoItem(session.user.id, input.title);
    return Response.json({ todo }, { status: 201, headers: { "cache-control": "no-store" } });
  } catch (error) {
    return apiError(error);
  }
}
