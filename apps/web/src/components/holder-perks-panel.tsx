"use client";

import { ChevronDown, Lock, Sparkles } from "lucide-react";
import { useState } from "react";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { useQueryKeys, useApiQuery } from "@/lib/api";
import { type ArcherStatusResponse, ARCHER_PERKS_DOCS_PATH, formatArcherBalance } from "@/lib/archer-token";
import {
  ARCHER_HOLDER_TIERS,
  ARCHER_PERK_SUMMARY,
  formatTierCount,
  formatTierThreshold,
  resolveArcherHolderTierState,
  tierMarkerReached,
  TIER_MARKER_POSITIONS,
  unifiedTrackFill,
} from "@/lib/archer-holder-tiers";

type HolderPerksPanelProps = Readonly<{
  authenticated: boolean;
  className?: string;
}>;

function lockedHint(authenticated: boolean, hasWallet: boolean): string {
  if (!authenticated) {
    return "Sign in and link a wallet holding $ARCHER to unlock perks.";
  }
  if (!hasWallet) {
    return "Connect your Robinhood Chain wallet to verify holdings.";
  }
  return "Hold $ARCHER on Robinhood Chain to unlock tier perks.";
}

function statusLabel(
  authenticated: boolean,
  loading: boolean,
  unlocked: boolean,
  currentTier: string | null,
): string {
  if (loading && authenticated) return "…";
  if (unlocked && currentTier) return currentTier.toUpperCase();
  return "Locked";
}

export function HolderPerksPanel(props: HolderPerksPanelProps) {
  // Guest navigation has no private query provider. Keep its static panel
  // outside the component that reads account-scoped query keys.
  return props.authenticated ? <AccountHolderPerksPanel {...props} /> : <HolderPerksPanelContent {...props} />;
}

function AccountHolderPerksPanel(props: HolderPerksPanelProps) {
  const queryKeys = useQueryKeys();
  const status = useApiQuery<ArcherStatusResponse>(
    queryKeys.archerStatus,
    "/api/token/archer/status",
    { staleTime: 30_000 },
  );

  return <HolderPerksPanelContent {...props} status={status.data} loading={status.isLoading} />;
}

function HolderPerksPanelContent({ authenticated, className, status, loading = false }: HolderPerksPanelProps & {
  status?: ArcherStatusResponse | undefined;
  loading?: boolean;
}) {
  const [open, setOpen] = useState(false);

  const tierState = resolveArcherHolderTierState(status?.balance);
  const isHolder = Boolean(status?.isHolder);
  const unlocked = authenticated && isHolder;
  const locked = !unlocked;
  const hasWallet = Boolean(status?.wallet);
  const hint = lockedHint(authenticated, hasWallet);
  const badgeLabel = statusLabel(authenticated, loading, unlocked, tierState.currentTier);
  const trackFill = unifiedTrackFill(tierState.balance);
  const formattedBalance = formatArcherBalance(status?.balance ?? null);

  return (
    <Collapsible
      className={`holder-perks-collapsible ${className ?? ""}`.trim()}
      open={open}
      onOpenChange={setOpen}
    >
      <CollapsibleTrigger
        className={`holder-perks-trigger ${locked ? "holder-perks-trigger-locked" : "holder-perks-trigger-active"}`}
        aria-label="Holder perks"
        title={locked ? hint : undefined}
      >
        <span className="holder-perks-trigger-label">
          <Sparkles aria-hidden size={14} className="holder-perks-trigger-icon" />
          <span>Holder perks</span>
        </span>
        <span className="holder-perks-trigger-meta">
          {locked ? <Lock aria-hidden size={12} className="holder-perks-lock-icon" /> : null}
          <span className={`holder-perks-tier-badge ${unlocked ? "holder-perks-tier-badge-active" : ""}`}>
            {badgeLabel}
          </span>
          <ChevronDown aria-hidden size={15} className={open ? "holder-perks-chevron-open" : undefined} />
        </span>
      </CollapsibleTrigger>

      <CollapsibleContent className="holder-perks-content">
        <div className="holder-perks-body">
          <p className="holder-perks-hint">{hint}</p>

          {unlocked && formattedBalance ? (
            <p className="holder-perks-balance">{formattedBalance} $ARCHER</p>
          ) : null}

          <div className="holder-perks-track-shell" aria-label="Holder tier progress">
            <div className="holder-perks-track">
              <span className="holder-perks-track-fill" style={{ width: `${trackFill}%` }} />
              {ARCHER_HOLDER_TIERS.map((tier, index) => {
                const reached = tierMarkerReached(tierState.balance, index);
                const active = tierState.currentTier === tier.id;
                const position = TIER_MARKER_POSITIONS[index] ?? 0;

                return (
                  <span
                    key={tier.id}
                    className={`holder-perks-marker ${reached ? "is-reached" : ""} ${active ? "is-active" : ""}`}
                    style={{ left: `${position}%` }}
                    title={`${tier.label} · ${formatTierThreshold(tier.minTokens)}`}
                  />
                );
              })}
            </div>
            <div className="holder-perks-marker-labels">
              {ARCHER_HOLDER_TIERS.map((tier, index) => {
                const reached = tierMarkerReached(tierState.balance, index);
                const active = tierState.currentTier === tier.id;

                return (
                  <span
                    key={tier.id}
                    className={`holder-perks-marker-label ${reached ? "is-reached" : ""} ${active ? "is-active" : ""}`}
                    style={{ left: `${TIER_MARKER_POSITIONS[index] ?? 0}%` }}
                  >
                    <strong>{tier.label}</strong>
                    <span>{formatTierCount(tier.minTokens)}+</span>
                  </span>
                );
              })}
            </div>
          </div>

          <p className="holder-perks-summary">
            {ARCHER_PERK_SUMMARY}.{" "}
            <a className="holder-perks-learn-more" href={ARCHER_PERKS_DOCS_PATH} target="_blank" rel="noreferrer">
              Learn more
            </a>
          </p>
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}
