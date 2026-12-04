"use client";

import { Badge } from "@/components/ui/badge";
import { healthPresentation, type StockTokenReferenceHealth } from "@/lib/stocks";

/**
 * Stock Token reference-health badge (§25). Concise user-facing wording on
 * the row; the internal diagnostic wording is exposed through the native
 * tooltip. States: Healthy / Delayed / Halted / Unavailable / Initializing.
 * There is no "No feed" concept — RHJ is the only reference source.
 */
export function StockTokenHealthBadge({
  health,
}: {
  health: StockTokenReferenceHealth | null | undefined;
}) {
  const presentation = healthPresentation(health);
  return (
    <Badge variant={presentation.variant} className="cursor-default whitespace-nowrap" title={presentation.detail}>
      {presentation.label}
    </Badge>
  );
}
