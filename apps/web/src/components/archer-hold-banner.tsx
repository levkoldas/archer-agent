"use client";

import { Check, Copy, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  ARCHER_DEXSCREENER_URL,
  ARCHER_TOKEN_ADDRESS,
  archerHoldBannerDismissed,
  dismissArcherHoldBanner,
} from "@/lib/archer-token";

/** localStorage never notifies subscribers; dismissal is tracked in-component. */
const NO_DISMISS_SUBSCRIPTION = () => () => {};

export function ArcherHoldBanner() {
  const [dismissedNow, setDismissedNow] = useState(false);
  const [copied, setCopied] = useState(false);
  const resetTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Read the persisted dismissal from the external store. The server snapshot
  // keeps the banner hidden in SSR HTML; hydration re-reads the real value
  // without a hydration mismatch or a setState-in-effect.
  const dismissed = useSyncExternalStore(
    NO_DISMISS_SUBSCRIPTION,
    archerHoldBannerDismissed,
    () => true,
  );

  useEffect(() => {
    return () => {
      if (resetTimer.current) clearTimeout(resetTimer.current);
    };
  }, []);

  const visible = !dismissed && !dismissedNow;

  const copy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(ARCHER_TOKEN_ADDRESS);
      setCopied(true);
      if (resetTimer.current) clearTimeout(resetTimer.current);
      resetTimer.current = setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }, []);

  function dismiss() {
    dismissArcherHoldBanner();
    setDismissedNow(true);
  }

  if (!visible) return null;

  return (
    <aside className="archer-hold-banner" aria-label="$ARCHER membership">
      <div className="archer-hold-banner-copy">
        <strong>Hold $ARCHER on Robinhood Chain</strong>
        <span>Sign in and link your wallet for higher agent limits and member benefits.</span>
      </div>
      <div className="archer-hold-banner-actions">
        <button type="button" className="archer-hold-banner-button" onClick={() => void copy()}>
          {copied ? <Check aria-hidden size={14} /> : <Copy aria-hidden size={14} />}
          {copied ? "Copied" : "Copy CA"}
        </button>
        <a
          className="archer-hold-banner-button archer-hold-banner-cta"
          href={ARCHER_DEXSCREENER_URL}
          target="_blank"
          rel="noreferrer"
        >
          Buy $ARCHER
        </a>
        <button type="button" className="archer-hold-banner-dismiss" onClick={dismiss} aria-label="Dismiss banner">
          <X aria-hidden size={16} />
        </button>
      </div>
    </aside>
  );
}
