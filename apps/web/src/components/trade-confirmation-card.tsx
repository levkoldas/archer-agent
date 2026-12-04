"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { AlertTriangle, Loader2, ShieldCheck, XCircle } from "lucide-react";
import { apiErrorMessage, useQueryKeys, useApiMutation, useApiQuery } from "@/lib/api";
import type { ApprovalDetails } from "@/lib/trade-approvals";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";

type TradeApprovalDetails = Extract<ApprovalDetails, { kind: "trade" }>;
type CancelApprovalDetails = Extract<ApprovalDetails, { kind: "cancel" }>;

function statusBadge(status: string): { label: string; variant: "default" | "secondary" | "destructive" } {
  switch (status) {
    case "awaiting_approval":
      return { label: "Awaiting your approval", variant: "secondary" };
    case "approved":
      return { label: "Approved", variant: "default" };
    case "approval_denied":
    case "rejected":
    case "approval_expired":
      return { label: status === "approval_expired" ? "Expired" : "Rejected", variant: "destructive" };
    case "submitted":
    case "executing":
      return { label: "Submitted to Robinhood", variant: "default" };
    case "submission_unknown":
    case "reconciliation_required":
      return { label: "Status being checked", variant: "secondary" };
    case "completed":
      return { label: "Completed", variant: "default" };
    default:
      return { label: status, variant: "secondary" };
  }
}

export function TradeConfirmationCard({ intentId }: { intentId: string }) {
  const queryKeys = useQueryKeys();

  const { data, isPending, error } = useApiQuery<ApprovalDetails>(
    queryKeys.approval(intentId),
    `/api/approvals/${encodeURIComponent(intentId)}`,
    { staleTime: 15_000 },
  );

  if (isPending) {
    return (
      <Card className="border-border/50 shadow-none">
        <CardContent className="flex items-center gap-3 p-4 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" aria-hidden /> Loading approval details…
        </CardContent>
      </Card>
    );
  }
  if (error || !data) {
    return (
      <Card className="border-destructive/40 shadow-none" role="alert">
        <CardHeader className="pb-3">
          <CardTitle className="text-destructive flex items-center gap-2 text-base">
            <AlertTriangle className="size-4" /> Approval details unavailable
          </CardTitle>
          <CardDescription>
            {error ? apiErrorMessage(error, "Unable to load the approval details.") : "The approval could not be loaded."}
          </CardDescription>
        </CardHeader>
      </Card>
    );
  }
  return <TradeApprovalCard details={data} />;
}

export function TradeApprovalCard({ details }: { details: ApprovalDetails }) {
  const queryKeys = useQueryKeys();
  const queryClient = useQueryClient();
  const [decisionError, setDecisionError] = useState<string | null>(null);
  const approvalKey = queryKeys.approval(details.id);
  const decisionMutation = useApiMutation<
    { ambiguous?: boolean },
    { decision: "approve" | "reject"; previewHash: string }
  >(`/api/approvals/${encodeURIComponent(details.id)}`, "POST", {
    invalidates: [
      approvalKey,
      queryKeys.pendingApprovals,
      queryKeys.orders("open"),
      queryKeys.orders("recent"),
      queryKeys.orders("history"),
      queryKeys.context,
      queryKeys.notifications,
    ],
    onSuccess: (payload) => {
      setDecisionError(payload.ambiguous
        ? "The submission result is uncertain. Check the order status before attempting anything else."
        : null);
    },
    onError: (caught) => {
      setDecisionError(approvalDecisionMessage(caught.code, caught.status));
      for (const key of [approvalKey, queryKeys.pendingApprovals]) {
        void queryClient.invalidateQueries({ queryKey: key });
      }
    },
  });

  const deciding = decisionMutation.isPending;

  function decide(decision: "approve" | "reject") {
    if (!details.previewHash) return;
    setDecisionError(null);
    decisionMutation.mutate({ decision, previewHash: details.previewHash });
  }

  return (
    <div className="my-2">
      {details.kind === "cancel" ? (
        <CancelCard details={details} deciding={deciding} onDecision={decide} />
      ) : (
        <TradeCard details={details} deciding={deciding} onDecision={decide} />
      )}
      {decisionError ? (
        <p
          className="mt-2 rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive"
          role="alert"
        >
          {decisionError}
        </p>
      ) : null}
    </div>
  );
}

function TradeCard({
  details,
  deciding,
  onDecision,
}: {
  details: TradeApprovalDetails;
  deciding: boolean;
  onDecision: (decision: "approve" | "reject") => void;
}) {
  const badge = statusBadge(details.status);
  const canReject = details.previewHash !== null && details.status === "awaiting_approval";
  const canApprove = details.previewHash !== null && (canReject || details.canRetryApproval);
  const preview = details.preview;
  const warnings = preview?.warnings ?? [];
  return (
    <Card className="border-border/50 shadow-none">
      <CardHeader className="pb-3">
        <div className="flex items-start justify-between gap-3">
          <CardTitle className="text-base">
            {details.side === "buy" ? "Buy" : "Sell"} {details.symbol}
          </CardTitle>
          <Badge variant={badge.variant}>{badge.label}</Badge>
        </div>
        <CardDescription>
          {details.assetClass} · {details.orderType} order
          {details.timeInForce ? ` · ${details.timeInForce}` : ""}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-1.5 text-sm">
        {details.quantity ? (
          <DetailRow label="Quantity" value={details.quantity} />
        ) : details.notionalUsd ? (
          <DetailRow label="Notional" value={`$${details.notionalUsd}`} />
        ) : null}
        {details.limitPrice ? <DetailRow label="Limit price" value={`$${details.limitPrice}`} /> : null}
        {details.stopPrice ? <DetailRow label="Stop price" value={`$${details.stopPrice}`} /> : null}
        {preview?.estimatedPrice && <DetailRow label="Estimated price" value={`$${preview.estimatedPrice}`} />}
        {preview?.estimatedNotionalUsd && <DetailRow label="Estimated notional" value={`$${preview.estimatedNotionalUsd}`} />}
        {preview?.estimatedFeesUsd && <DetailRow label="Estimated fees" value={`$${preview.estimatedFeesUsd}`} />}
        {details.previewExpiresAt ? (
          <DetailRow label="Review expires" value={new Date(details.previewExpiresAt).toLocaleString()} />
        ) : null}
        {warnings.length > 0 ? (
          <div className="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-700">
            {warnings.map((warning, index) => (
              <p key={index}>{warning}</p>
            ))}
          </div>
        ) : null}
      </CardContent>
      {canApprove ? (
        <CardFooter className="flex gap-2">
          <Button type="button" size="sm" onClick={() => onDecision("approve")} disabled={deciding}>
            {deciding ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <ShieldCheck className="size-4" aria-hidden />}
            {details.canRetryApproval ? "Continue submission" : "Approve trade"}
          </Button>
          {canReject && (
            <Button type="button" size="sm" variant="secondary" onClick={() => onDecision("reject")} disabled={deciding}>
              Reject
            </Button>
          )}
        </CardFooter>
      ) : (
        <CardFooter>
          <p className="text-muted-foreground text-xs">No further action is available for this request.</p>
        </CardFooter>
      )}
    </Card>
  );
}

function CancelCard({
  details,
  deciding,
  onDecision,
}: {
  details: CancelApprovalDetails;
  deciding: boolean;
  onDecision: (decision: "approve" | "reject") => void;
}) {
  const badge = statusBadge(details.status);
  const canReject = details.previewHash !== null && details.status === "awaiting_approval";
  const canApprove = details.previewHash !== null && (canReject || details.canRetryApproval);
  return (
    <Card className="border-border/50 shadow-none">
      <CardHeader className="pb-3">
        <div className="flex items-start justify-between gap-3">
          <CardTitle className="text-base">Cancel {details.symbol} order</CardTitle>
          <Badge variant={badge.variant}>{badge.label}</Badge>
        </div>
        <CardDescription>Robinhood order cancellation · approval required</CardDescription>
      </CardHeader>
      <CardContent className="space-y-1.5 text-sm">
        <DetailRow label="Robinhood order id" value={details.robinhoodOrderId ?? "—"} mono />
        {details.quantity ? <DetailRow label="Quantity" value={details.quantity} /> : null}
        {details.side ? <DetailRow label="Side" value={details.side} /> : null}
        {details.orderType ? <DetailRow label="Order type" value={details.orderType} /> : null}
        {details.observedState ? <DetailRow label="Observed order state" value={details.observedState} /> : null}
        {details.previewExpiresAt ? (
          <DetailRow label="Review expires" value={new Date(details.previewExpiresAt).toLocaleString()} />
        ) : null}
        <p className="text-muted-foreground pt-1 text-xs">
          The order was revalidated against Robinhood when this cancellation was proposed. Nothing has been cancelled
          yet.
        </p>
      </CardContent>
      {canApprove ? (
        <CardFooter className="flex gap-2">
          <Button type="button" size="sm" onClick={() => onDecision("approve")} disabled={deciding}>
            {deciding ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <XCircle className="size-4" aria-hidden />}
            {details.canRetryApproval ? "Continue cancellation" : "Approve cancellation"}
          </Button>
          {canReject && (
            <Button type="button" size="sm" variant="secondary" onClick={() => onDecision("reject")} disabled={deciding}>
              Reject
            </Button>
          )}
        </CardFooter>
      ) : (
        <CardFooter>
          <p className="text-muted-foreground text-xs">No further action is available for this request.</p>
        </CardFooter>
      )}
    </Card>
  );
}

function DetailRow({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-4">
      <span className="text-muted-foreground">{label}</span>
      <span className={mono ? "font-mono text-xs" : "font-medium"}>{value}</span>
    </div>
  );
}

/**
 * Financial lifecycle outcomes are surfaced with precise, safe copy (§31).
 * Ambiguous submission states never encourage a blind retry.
 */
function approvalDecisionMessage(code: string, status: number): string {
  switch (code) {
    case "approval_expired":
    case "chain_approval_expired":
      return "This proposal has expired. Ask the agent to create a fresh quote.";
    case "approval_conflict":
    case "invalid_state":
    case "chain_approval_mismatch":
      return "This request changed while you were reviewing it. Reload the current status and try again.";
    case "trade_submission_unknown":
    case "chain_submission_ambiguous":
    case "chain_submission_failed":
      return "The submission result is uncertain. Check the order status before attempting anything else.";
    case "cancel_already_attempted":
      return "Cancellation was already attempted. Check the original order status.";
    case "robinhood_tool_unavailable":
    case "external_dependency_unavailable":
    case "robinhood_not_connected":
      return "Robinhood is temporarily unavailable. Nothing was resubmitted automatically.";
    default:
      if (status === 503) return "Robinhood is temporarily unavailable. Nothing was resubmitted automatically.";
      if (status === 410) return "This proposal has expired. Ask the agent to create a fresh quote.";
      return "The request could not be completed. Try again.";
  }
}
