"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { TodoList } from "@robinhood-agent/db";
import { Check, ChevronDown, Plus, Trash2 } from "lucide-react";
import { useRef, useState } from "react";
import { SortableList } from "@/components/sortable-list";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { apiErrorMessage, apiFetch, useQueryKeys, useApiQuery } from "@/lib/api";
import type { TodoMoveRequest } from "@/lib/todo-input";
import { cn } from "@/lib/utils";

type AgentTodoPanelProps = {
  className?: string;
  defaultOpen?: boolean;
  variant?: "sidebar" | "drawer" | "page";
};

export function AgentTodoPanel({ className, defaultOpen = true, variant = "sidebar" }: AgentTodoPanelProps) {
  const queryKeys = useQueryKeys();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(defaultOpen);
  const [newTitle, setNewTitle] = useState("");
  const [message, setMessage] = useState<string>();
  const changeInFlight = useRef(false);

  const todosQuery = useApiQuery<TodoList>(queryKeys.todos, "/api/todos", { staleTime: 5_000 });
  const todos = todosQuery.data?.todos ?? [];

  async function reconcileTodos() {
    const filters = { queryKey: queryKeys.todos, exact: true };
    try {
      await queryClient.cancelQueries(filters);
      await queryClient.invalidateQueries(filters);
    } finally {
      changeInFlight.current = false;
    }
  }

  const createMutation = useMutation({
    mutationFn: (input: { title: string }) =>
      apiFetch("/api/todos", { method: "POST", body: JSON.stringify(input) }),
    onSuccess: () => setNewTitle(""),
    onError: (error) => setMessage(apiErrorMessage(error, "Unable to add task.")),
    onSettled: reconcileTodos,
  });

  const updateMutation = useMutation({
    mutationFn: ({ id, completed }: { id: string; completed: boolean }) =>
      apiFetch(`/api/todos/${id}`, { method: "PATCH", body: JSON.stringify({ completed }) }),
    onError: (error) => setMessage(apiErrorMessage(error, "Unable to update task.")),
    onSettled: reconcileTodos,
  });

  const deleteMutation = useMutation({
    mutationFn: ({ id }: { id: string }) => apiFetch(`/api/todos/${id}`, { method: "DELETE" }),
    onError: (error) => setMessage(apiErrorMessage(error, "Unable to delete task.")),
    onSettled: reconcileTodos,
  });

  const reorderMutation = useMutation({
    mutationFn: (input: TodoMoveRequest) =>
      apiFetch<void>("/api/todos/reorder", { method: "PUT", body: JSON.stringify(input) }),
    onError: (error) => setMessage(apiErrorMessage(error, "Unable to reorder tasks.")),
    onSettled: reconcileTodos,
  });

  const changingTasks = createMutation.isPending || updateMutation.isPending || deleteMutation.isPending || reorderMutation.isPending;
  function beginChange() {
    if (changeInFlight.current || changingTasks) return false;
    changeInFlight.current = true;
    setMessage(undefined);
    return true;
  }

  function addTodo() {
    const title = newTitle.trim();
    if (!title || title.length > 240 || !beginChange()) return;
    createMutation.mutate({ title });
  }

  function renderBody() {
    return (
      <>
        {message ? <p className="agent-todo-message" role="alert">{message}</p> : null}
        {todosQuery.isPending ? (
          <p className="agent-todo-empty">Loading tasks…</p>
        ) : todosQuery.isError && !todosQuery.data ? (
          <p className="agent-todo-message" role="alert">{apiErrorMessage(todosQuery.error, "Unable to load tasks.")}</p>
        ) : todos.length === 0 ? (
          <p className="agent-todo-empty">No tasks yet.</p>
        ) : (
          <SortableList
            items={todos}
            getId={(todo) => todo.id}
            className="agent-todo-list"
            disabled={changingTasks || todos.length < 2}
            onMove={(id, beforeId) => {
              if (!todosQuery.data || !beginChange()) return;
              reorderMutation.mutate({ id, beforeId, revision: todosQuery.data.revision });
            }}
            renderItem={(todo, { dragHandle }) => (
              <>
                {dragHandle}
                <button
                  type="button"
                  className={cn("agent-todo-check", todo.completed && "is-complete")}
                  aria-label={todo.completed ? `Mark "${todo.title}" incomplete` : `Mark "${todo.title}" complete`}
                  disabled={changingTasks}
                  onClick={() => {
                    if (!beginChange()) return;
                    updateMutation.mutate({ id: todo.id, completed: !todo.completed });
                  }}
                >
                  {todo.completed ? <Check size={12} aria-hidden /> : null}
                </button>
                <span className={cn("agent-todo-title", todo.completed && "is-complete")}>{todo.title}</span>
                <button
                  type="button"
                  className="agent-todo-delete"
                  aria-label={`Delete "${todo.title}"`}
                  disabled={changingTasks}
                  onClick={() => {
                    if (!beginChange()) return;
                    deleteMutation.mutate({ id: todo.id });
                  }}
                >
                  <Trash2 size={12} aria-hidden />
                </button>
              </>
            )}
          />
        )}
        <div className="agent-todo-add">
          <input
            aria-label="New task"
            placeholder="Add a task…"
            maxLength={240}
            disabled={createMutation.isPending}
            value={newTitle}
            onChange={(event) => setNewTitle(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing) addTodo();
            }}
            className="agent-todo-input"
          />
          <button type="button" className="agent-todo-add-button" aria-label="Add task" onClick={addTodo} disabled={changingTasks || !newTitle.trim()}>
            <Plus size={14} aria-hidden />
          </button>
        </div>
      </>
    );
  }

  if (variant === "drawer" || variant === "page") {
    return <div className={cn("agent-todo-panel", className)}>{renderBody()}</div>;
  }

  return (
    <Collapsible open={open} onOpenChange={setOpen} className={cn("agent-todo-panel", className)}>
      <CollapsibleTrigger className="agent-todo-trigger" type="button">
        <span>To-do</span>
        <span className="agent-todo-count">{todos.filter((todo) => !todo.completed).length}</span>
        <ChevronDown size={14} className={cn("agent-todo-chevron", open && "is-open")} aria-hidden />
      </CollapsibleTrigger>
      <CollapsibleContent className="agent-todo-content">{renderBody()}</CollapsibleContent>
    </Collapsible>
  );
}
