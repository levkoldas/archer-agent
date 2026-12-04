"use client";

import type { ChatStatus } from "ai";
import { CornerDownLeftIcon, SquareIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { InputGroupButton } from "@/components/ui/input-group";

/** Text-only prompt input adapted from Vercel AI Elements (Apache-2.0). */
export function PromptInput({
  initialDraft,
  label,
  placeholder,
  status,
  onSubmit,
  onStop,
}: {
  initialDraft: string;
  label: string;
  placeholder: string;
  status: ChatStatus;
  onSubmit: (text: string) => boolean;
  onStop: () => void;
}) {
  const [draft, setDraft] = useState(initialDraft);
  const generating = status === "submitted" || status === "streaming";
  const SubmitIcon = generating ? SquareIcon : CornerDownLeftIcon;

  return (
    <form
      className="agent-composer flex w-full flex-col gap-2 rounded-2xl border border-border/60 bg-card/70 p-2 shadow-[inset_0_1px_0_rgb(255_255_255/0.035),0_14px_42px_rgb(0_0_0/0.16)] backdrop-blur-lg transition-[border-color,box-shadow] focus-within:border-primary/30 focus-within:shadow-[inset_0_1px_0_rgb(255_255_255/0.04),0_14px_42px_rgb(0_0_0/0.16)]"
      onSubmit={(event) => {
        event.preventDefault();
        if (!generating && draft.trim() && onSubmit(draft)) setDraft("");
      }}
    >
      <div className="agent-composer-body flex items-center gap-2">
        <textarea
          className="agent-composer-textarea min-h-10 w-full resize-none bg-transparent px-2.5 py-2 text-sm leading-6 outline-none placeholder:text-muted-foreground"
          aria-label={label}
          placeholder={placeholder}
          rows={1}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
            event.preventDefault();
            if (!generating) event.currentTarget.form?.requestSubmit();
          }}
        />
        <div className="flex items-center gap-1">
          <InputGroupButton
            aria-label={generating ? "Stop" : "Submit"}
            className="agent-composer-submit size-8 rounded-lg border border-primary/70 bg-primary text-primary-foreground shadow-[0_1px_0_rgb(255_255_255/0.24)_inset,0_5px_14px_oklch(0.79_0.205_151_0.14)] hover:bg-primary/90 disabled:opacity-50"
            disabled={!generating && !draft.trim()}
            onClick={generating ? onStop : undefined}
            type={generating ? "button" : "submit"}
          >
            {status === "submitted" ? <XIcon className="size-4 animate-spin" /> : <SubmitIcon className="size-4" />}
          </InputGroupButton>
        </div>
      </div>
    </form>
  );
}
