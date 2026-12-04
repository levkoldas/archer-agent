"use client";

import { useState } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { apiErrorMessage, apiFetch, useQueryKeys } from "@/lib/api";
import { A2aTaskDetail } from "./a2a-task-detail";

export type A2aTaskSummary = {
  id: string;
  localTaskId: string;
  direction: "inbound" | "outbound";
  skillId: string | null;
  state: string;
  stateRevision: number;
  contextId: string;
  submittedAt: string;
  startedAt: string | null;
  terminalAt: string | null;
  failureCode: string | null;
  connectionId: string | null;
  remoteTaskId: string | null;
};

function stateVariant(state: string): "default" | "secondary" | "destructive" {
  if (state === "completed") return "default";
  if (state === "working" || state === "submitted" || state === "input_required" || state === "auth_required") {
    return "secondary";
  }
  return "destructive";
}

/** Activity UI (§18.6): inbound/outbound A2A tasks with direction, skill,
 *  state, timestamps, and safe status. Internal lease/queue/prompt/token
 *  details are never shown. */
export function A2aTaskList() {
  const keys = useQueryKeys();
  const [selected, setSelected] = useState<A2aTaskSummary | null>(null);
  const activity = useInfiniteQuery({
    queryKey: keys.a2aTasks,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => {
      const query = new URLSearchParams({ limit: "50" });
      if (pageParam) query.set("cursor", pageParam);
      return apiFetch<{ tasks: A2aTaskSummary[]; nextCursor: string | null }>(`/api/a2a/tasks?${query}`, { signal });
    },
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  });
  // Tasks can move between pages as they are updated.
  const tasks = new Map<string, A2aTaskSummary>();
  for (const page of activity.data?.pages ?? []) {
    for (const task of page.tasks) if (!tasks.has(task.id)) tasks.set(task.id, task);
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <p className="text-sm text-muted-foreground">Agent-to-agent task activity for your account.</p>
        <Button size="sm" variant="outline" disabled={activity.isFetching} onClick={() => void activity.refetch()}>
          Refresh
        </Button>
      </div>
      {activity.isError && (
        <p role="alert" className="text-sm text-destructive">{apiErrorMessage(activity.error, "Unable to load A2A activity.")}</p>
      )}
      {activity.isPending ? (
        <div className="bg-secondary/50 h-32 animate-pulse rounded-2xl" />
      ) : activity.isError && tasks.size === 0 ? null : tasks.size === 0 ? (
        <Card>
          <CardContent className="p-6 text-sm text-muted-foreground">No A2A activity yet.</CardContent>
        </Card>
      ) : (
        <div className="space-y-2">
          {Array.from(tasks.values(), (task) => (
            <button
              key={task.id}
              type="button"
              onClick={() => setSelected(task)}
              className="w-full rounded-xl border p-4 text-left hover:bg-secondary/40 focus:outline-none focus-visible:ring-2"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Badge variant="secondary">{task.direction}</Badge>
                  <Badge variant={stateVariant(task.state)}>{task.state.replaceAll("_", " ")}</Badge>
                  {task.skillId && <Badge variant="secondary">{task.skillId}</Badge>}
                </div>
                <span className="text-xs text-muted-foreground">
                  {new Date(task.submittedAt).toLocaleString()}
                </span>
              </div>
              {task.failureCode && <p className="mt-2 text-xs text-destructive">{task.failureCode}</p>}
            </button>
          ))}
        </div>
      )}
      {activity.hasNextPage && (
        <Button size="sm" variant="outline" disabled={activity.isFetching} onClick={() => void activity.fetchNextPage()}>
          {activity.isFetchingNextPage ? "Loading…" : "Load older tasks"}
        </Button>
      )}
      {selected && <A2aTaskDetail key={selected.id} task={selected} onClose={() => setSelected(null)} />}
    </div>
  );
}
