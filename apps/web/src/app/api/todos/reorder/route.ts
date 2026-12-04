import { reorderTodoItems } from "@robinhood-agent/db";
import { ApiConflictError, apiError, parseJsonRequest } from "@/lib/api-errors";
import { requireSession } from "@/lib/session";
import { todoMoveSchema } from "@/lib/todo-input";

export const runtime = "nodejs";

export async function PUT(request: Request) {
  try {
    const session = await requireSession(request);
    const input = await parseJsonRequest(request, todoMoveSchema, { maxBytes: 512, source: "todo_order" });
    if (!(await reorderTodoItems(session.user.id, input))) {
      throw new ApiConflictError("todo_list_changed");
    }
    return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
  } catch (error) {
    return apiError(error);
  }
}
