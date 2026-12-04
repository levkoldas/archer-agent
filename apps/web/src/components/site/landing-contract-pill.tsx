"use client";

import { Check, Copy, TriangleAlert } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { ARCHER_TOKEN_ADDRESS } from "@/lib/archer-token";
import { copyTextToClipboard } from "@/lib/clipboard";

type CopyState = "idle" | "copied" | "failed";

const FEEDBACK_TEXT: Record<Exclude<CopyState, "idle">, string> = {
  copied: "Copied",
  failed: "Select to copy",
};

export function LandingContractPill() {
  const [state, setState] = useState<CopyState>("idle");
  const resetTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (resetTimer.current) clearTimeout(resetTimer.current);
    };
  }, []);

  const scheduleReset = useCallback(() => {
    if (resetTimer.current) clearTimeout(resetTimer.current);
    resetTimer.current = setTimeout(() => setState("idle"), 2200);
  }, []);

  const copy = useCallback(async () => {
    const ok = await copyTextToClipboard(ARCHER_TOKEN_ADDRESS);
    if (ok) {
      setState("copied");
    } else {
      // Clipboard is unavailable (insecure context or denied permission).
      // The full address remains visible and selectable in the pill, so the
      // user can still copy it manually; surface that instead of failing
      // silently.
      setState("failed");
    }
    scheduleReset();
  }, [scheduleReset]);

  const feedback = state === "copied" || state === "failed" ? FEEDBACK_TEXT[state] : null;

  return (
    <button
      type="button"
      className={cn("landing-ca-pill", state === "copied" && "is-copied", state === "failed" && "is-failed")}
      onClick={() => void copy()}
      title={ARCHER_TOKEN_ADDRESS}
      aria-label={
        state === "copied"
          ? "Contract address copied"
          : state === "failed"
            ? "Copy failed. Select the address to copy it manually."
            : "Copy contract address"
      }
    >
      <span className="landing-ca-pill-text">{ARCHER_TOKEN_ADDRESS}</span>
      <span className="landing-ca-pill-icon" aria-hidden>
        {state === "copied" ? <Check size={12} /> : state === "failed" ? <TriangleAlert size={12} /> : <Copy size={12} />}
      </span>
      <span className="landing-ca-pill-feedback" aria-live="polite">
        {feedback}
      </span>
    </button>
  );
}
