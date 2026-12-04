"use client";

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer";
import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { apiErrorMessage, apiFetch, useApiQuery, useQueryKeys } from "@/lib/api";
import type { A2aTaskSummary } from "./a2a-task-list";

type TaskTimelineEvent = {
  sequence: number;
  eventType: string;
  stateAfter: string | null;
  createdAt: string;
};

type TaskMessage = {
  messageId: string;
  role: string;
  parts: unknown[];
  createdAt: string;
};

type TaskDetail = {
  task: A2aTaskSummary & { cancelRequestedAt: string | null };
  timeline: TaskTimelineEvent[];
  messages: TaskMessage[];
};

export function A2aTaskDetail(props: { task: A2aTaskSummary; onClose: () => void }) {
  const keys = useQueryKeys();
  const queryClient = useQueryClient();
  const [response, setResponse] = useState("");
  const path = `/api/a2a/tasks/${props.task.id}`;
  const detail = useApiQuery<TaskDetail>(keys.a2aTask(props.task.id), path);
  const action = useMutation({
    mutationFn: (input: { type: "cancel" } | { type: "respond"; response: string }) =>
      apiFetch<{ ok: boolean }>(`${path}/${input.type}`, {
        method: "POST", ...(input.type === "respond" ? { body: JSON.stringify({ response: input.response }) } : {}),
      }),
    onSuccess: (_, input) => { if (input.type === "respond") setResponse(""); },
    onSettled: async () => {
      const affected = { queryKey: keys.a2aTasks };
      await queryClient.cancelQueries(affected);
      await queryClient.invalidateQueries(affected);
    },
  });
  const task = detail.data?.task ?? props.task;
  const timeline = detail.data?.timeline ?? [];
  const messages = detail.data?.messages ?? [];
  const cancelRequested = !!detail.data?.task.cancelRequestedAt && task.state !== "canceled";
  const canRespond = task.direction === "inbound" && task.state === "input_required" && !cancelRequested;
  const canCancel = !cancelRequested && !["completed", "failed", "canceled", "rejected"].includes(task.state);

  return (
    <Drawer open onOpenChange={(open) => !open && props.onClose()}>
      <DrawerContent>
        <DrawerHeader>
          <DrawerTitle>
            {props.task.direction} task · {props.task.skillId ?? "no skill"}
          </DrawerTitle>
          <DrawerDescription>
            Correlation reference: {props.task.localTaskId}. Internal lease, queue, prompt, token, and model-reasoning
            details are hidden.
          </DrawerDescription>
        </DrawerHeader>
        <div className="max-h-[60vh] space-y-4 overflow-y-auto px-4">
          {detail.isPending && <p role="status" className="text-sm text-muted-foreground">Loading task detail…</p>}
          {detail.isError && <p role="alert" className="text-sm text-destructive">{apiErrorMessage(detail.error, "Unable to load task detail.")}</p>}
          {action.isError && <p role="alert" className="text-sm text-destructive">{apiErrorMessage(action.error, "Unable to update this task.")}</p>}
          <div className="flex flex-wrap gap-2">
            <Badge>{task.state.replaceAll("_", " ")}</Badge>
            <Badge variant="secondary">revision {task.stateRevision}</Badge>
            {cancelRequested && <Badge variant="secondary">Cancellation requested</Badge>}
            {task.failureCode && <Badge variant="destructive">{task.failureCode}</Badge>}
          </div>
          <div>
            <p className="mb-2 text-sm font-medium">Timeline</p>
            <div className="space-y-1">
              {timeline.map((event) => (
                <div key={event.sequence} className="flex items-center justify-between rounded border px-3 py-1.5 text-sm">
                  <span>
                    #{event.sequence} · {event.eventType.replaceAll("_", " ")}
                    {event.stateAfter ? ` → ${event.stateAfter.replaceAll("_", " ")}` : ""}
                  </span>
                  <span className="text-xs text-muted-foreground">{new Date(event.createdAt).toLocaleString()}</span>
                </div>
              ))}
            </div>
          </div>
          {messages.length > 0 && (
            <div>
              <p className="mb-2 text-sm font-medium">Messages</p>
              <div className="space-y-1">
                {messages.map((message) => (
                  <div key={message.messageId} className="rounded border px-3 py-2 text-sm">
                    <Badge variant="secondary" className="mb-1">
                      {message.role}
                    </Badge>
                    <p className="text-muted-foreground">{JSON.stringify(message.parts).slice(0, 400)}</p>
                  </div>
                ))}
              </div>
            </div>
          )}
          {detail.isSuccess && canRespond && (
            <form className="space-y-2" onSubmit={(event) => {
              event.preventDefault();
              const current = response.trim();
              if (current && !action.isPending) action.mutate({ type: "respond", response: current });
            }}>
              <Label htmlFor="a2a-task-response">Response to this task</Label>
              <Textarea id="a2a-task-response" value={response} maxLength={16_384}
                disabled={action.isPending} onChange={(event) => setResponse(event.target.value)} />
              <Button type="submit" disabled={action.isPending || !response.trim()}>Send response</Button>
            </form>
          )}
        </div>
        <div className="flex gap-2 p-4">
          {detail.isSuccess && canCancel && (
            <Button variant="outline" disabled={action.isPending} onClick={() => action.mutate({ type: "cancel" })}>
              Cancel task
            </Button>
          )}
          <Button variant="ghost" onClick={props.onClose}>
            Close
          </Button>
        </div>
      </DrawerContent>
    </Drawer>
  );
}
