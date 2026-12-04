"use client";

import { AlertTriangle, Loader2 } from "lucide-react";
import { terminalErrorCopy } from "@/lib/terminal";

/** Terminal empty state (§101). */
export function TerminalEmptyState({ title, detail }: { title: string; detail?: string }) {
  return (
    <div className="empty-panel flex flex-col items-center justify-center gap-1 py-12 text-center">
      <p className="text-sm font-medium text-muted-foreground">{title}</p>
      {detail ? <p className="max-w-sm text-xs text-muted-foreground">{detail}</p> : null}
    </div>
  );
}

/** Terminal loading state. */
export function TerminalLoadingState({ label = "Loading…" }: { label?: string }) {
  return (
    <div className="empty-panel flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground">
      <Loader2 className="size-4 animate-spin" />
      {label}
    </div>
  );
}

/** Terminal error state (§94). Only customer-safe copy is rendered. */
export function TerminalErrorState({
  title = "Something went wrong",
  error,
  onRetry,
}: {
  title?: string;
  error?: { code?: string; status?: number; message?: string } | null;
  onRetry?: () => void;
}) {
  const copy = terminalErrorCopy(error?.code, error?.status ?? 500, error?.message ?? title);
  return (
    <div className="empty-panel flex flex-col items-center gap-2 py-10 text-center">
      <AlertTriangle className="size-5 text-amber-300" aria-hidden />
      <p className="text-sm font-medium">{copy}</p>
      {onRetry ? (
        <button type="button" className="text-xs text-primary underline-offset-2 hover:underline" onClick={onRetry}>
          Try again
        </button>
      ) : null}
    </div>
  );
}
