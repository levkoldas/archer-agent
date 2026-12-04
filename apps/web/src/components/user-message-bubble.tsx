"use client";

import type { UIMessage } from "ai";
import { Check, Pencil, RotateCw, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Message, MessageAction, MessageActions, MessageContent, MessageResponse } from "@/components/ai-elements/message";
import { cn } from "@/lib/utils";

function userMessageText(message: UIMessage): string {
  return message.parts
    .filter((part): part is Extract<UIMessage["parts"][number], { type: "text" }> => part.type === "text")
    .map((part) => part.text)
    .join("\n")
    .trim();
}

export function UserMessageBubble({
  message,
  canMutate,
  disabled,
  onReprompt,
}: {
  message: UIMessage;
  canMutate: boolean;
  disabled: boolean;
  onReprompt: (messageId: string, text: string) => Promise<void>;
}) {
  const text = userMessageText(message);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(text);
  const [resending, setResending] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // Sync the draft whenever the underlying message text changes while not
  // editing (React's documented "adjust state during render" pattern —
  // avoids cascading renders from setState inside an effect).
  const [lastSyncedText, setLastSyncedText] = useState(text);
  if (!editing && text !== lastSyncedText) {
    setLastSyncedText(text);
    setDraft(text);
  }

  useEffect(() => {
    if (!editing) return;
    const node = textareaRef.current;
    if (!node) return;
    node.focus();
    node.setSelectionRange(node.value.length, node.value.length);
  }, [editing]);

  async function handleResend() {
    if (!canMutate || disabled || !text) return;
    setResending(true);
    try {
      await onReprompt(message.id, text);
    } finally {
      window.setTimeout(() => setResending(false), 600);
    }
  }

  async function handleConfirmEdit() {
    const next = draft.trim();
    if (!canMutate || disabled || !next || next === text) {
      setEditing(false);
      setDraft(text);
      return;
    }
    setEditing(false);
    await onReprompt(message.id, next);
  }

  return (
    <Message from="user">
      <div className="chat-user-message-wrap">
        <MessageContent className={cn(editing && "chat-user-edit-bubble")}>
          {editing ? (
            <textarea
              ref={textareaRef}
              className="chat-user-edit"
              value={draft}
              rows={Math.min(8, Math.max(2, draft.split("\n").length))}
              aria-label="Edit message"
              disabled={disabled}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.preventDefault();
                  setEditing(false);
                  setDraft(text);
                }
                if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                  event.preventDefault();
                  void handleConfirmEdit();
                }
              }}
            />
          ) : (
            <MessageResponse>{text}</MessageResponse>
          )}
        </MessageContent>

        {editing ? (
          <MessageActions className="chat-user-actions">
            <MessageAction
              tooltip="Cancel edit"
              label="Cancel edit"
              disabled={disabled}
              onClick={() => {
                setEditing(false);
                setDraft(text);
              }}
            >
              <X className="size-3.5" aria-hidden />
            </MessageAction>
            <MessageAction
              tooltip="Send edited message"
              label="Send edited message"
              disabled={disabled || !draft.trim()}
              onClick={() => void handleConfirmEdit()}
            >
              <Check className="size-3.5" aria-hidden />
            </MessageAction>
          </MessageActions>
        ) : null}

        {!editing && canMutate ? (
          <MessageActions className="chat-user-actions">
            <MessageAction
              tooltip="Edit message"
              label="Edit message"
              disabled={disabled}
              onClick={() => setEditing(true)}
            >
              <Pencil className="size-3.5" aria-hidden />
            </MessageAction>
            <MessageAction
              tooltip="Resend message"
              label="Resend message"
              disabled={disabled || !text}
              className={cn(resending && "is-resending")}
              onClick={() => void handleResend()}
            >
              <RotateCw className="size-3.5" aria-hidden />
            </MessageAction>
          </MessageActions>
        ) : null}
      </div>
    </Message>
  );
}
