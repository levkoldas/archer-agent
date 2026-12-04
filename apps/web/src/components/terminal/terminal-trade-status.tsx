"use client";

import { useEffect, useEffectEvent } from "react";
import { AlertTriangle, CheckCircle2, Loader2, LogOut, Send, WalletCards, X } from "lucide-react";
import { formatUnits } from "viem";
import { Button } from "@/components/ui/button";
import { useChainActionController, shortAddress } from "@/hooks/use-chain-action-controller";

const STATUS_LABELS: Record<string, string> = {
  draft: "Draft",
  simulation_failed: "Simulation failed",
  eligibility_denied: "Blocked by eligibility",
  policy_denied: "Blocked by policy",
  awaiting_approval: "Approval pending",
  approved: "Approved — sign in wallet",
  awaiting_wallet_signature: "Waiting for wallet signature",
  signing: "Waiting for wallet",
  submitting: "Submitting",
  submitted: "Submitted",
  soft_confirmed: "Soft-confirmed (sequencer)",
  posted_to_l1: "Posted to Ethereum",
  finalized: "Confirmed",
  reverted: "Reverted",
  failed: "Failed",
  unknown: "Submission status unknown",
  reconciliation_required: "Reconciliation required",
  expired: "Expired",
  cancelled: "Rejected",
};

/**
 * Terminal chain-action status panel (§73, §75). Reuses the shared
 * chain-action controller — identical wallet/signing/submission behavior to
 * the agent chat card, terminal presentation. "Submitted" and "Confirmed" are
 * distinct states; no transaction hash is invented before the wallet returns
 * one.
 */
export function TerminalTradeStatus({
  intentId,
  label,
  onConfirmed,
}: {
  intentId: string;
  label: string;
  onConfirmed?: () => void;
}) {
  const controller = useChainActionController({ intentId });
  const intent = controller.intent;

  const notifyConfirmed = useEffectEvent(() => onConfirmed?.());
  const finalizedIntentId = intent?.status === "finalized" ? intentId : undefined;
  useEffect(() => {
    if (finalizedIntentId !== undefined) notifyConfirmed();
  }, [finalizedIntentId]);

  if (controller.query.isLoading) {
    return (
      <div className="flex items-center gap-2 rounded-xl border border-border/55 bg-card/45 p-3 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" /> Loading {label}…
      </div>
    );
  }
  if (!intent) {
    return (
      <div className="rounded-xl border border-border/55 bg-card/45 p-3 text-sm text-muted-foreground">
        {controller.query.isError ? "The action could not be loaded. Try again." : "Action not found."}
      </div>
    );
  }

  const status = intent.status;
  const review = controller.query.data?.review as
    | {
        allowance?: {
          token?: string;
          spender?: string;
          requestedAmount?: string;
          unlimited?: boolean;
          currentAllowance?: string;
          source?: string;
        };
        input?: { asset?: { symbol?: string; address?: string; decimals?: number }; maximum?: string };
      }
    | null
    | undefined;
  const allowance = review?.allowance;
  const inputAsset = review?.input?.asset;
  const allowanceAsset = allowance?.token && inputAsset?.address?.toLowerCase() === allowance.token.toLowerCase()
    ? inputAsset
    : undefined;
  const allowanceAmount = allowance?.requestedAmount !== undefined
    ? allowanceAsset?.decimals === undefined
      ? `${allowance.requestedAmount} base units`
      : formatUnits(BigInt(allowance.requestedAmount), allowanceAsset.decimals)
    : "—";
  const blocked = [
    "simulation_failed",
    "eligibility_denied",
    "policy_denied",
    "reverted",
    "failed",
    "expired",
    "cancelled",
  ].includes(status);
  const needsApproval = status === "awaiting_approval";
  const needsSignature = status === "approved" || status === "awaiting_wallet_signature";
  const confirming = ["signing", "submitting", "submitted", "soft_confirmed", "posted_to_l1"].includes(status);
  const reconciled = status === "finalized";
  const attention = status === "unknown" || status === "reconciliation_required";

  return (
    <div className={`rounded-xl border border-border/55 bg-card/45 p-3 ${blocked ? "border-destructive/40" : ""}`}>
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="flex items-center gap-2 text-sm font-semibold">
          {confirming ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : blocked || attention ? (
            <AlertTriangle className="size-3.5 text-amber-300" />
          ) : reconciled ? (
            <CheckCircle2 className="size-3.5 text-[#45e884]" />
          ) : (
            <Send className="size-3.5" />
          )}
          {label}
        </span>
        <span className="rounded-full bg-secondary/60 px-2 py-0.5 text-[0.68rem] text-muted-foreground">
          {STATUS_LABELS[status] ?? status}
        </span>
      </div>

      {allowance && intent.actionClass === "token_approval" ? (
        <p className="mb-2 text-xs text-muted-foreground">
          Approval: {allowance.unlimited ? "Unlimited" : allowanceAmount}{" "}
          {allowanceAsset?.symbol ?? (allowance.token ? shortAddress(allowance.token) : "")}{" "}
          → spender {allowance.spender ? shortAddress(allowance.spender) : "—"}
        </p>
      ) : null}

      {intent.txHash ? (
        <p className="mb-2 text-xs text-muted-foreground">
          Transaction <span className="font-mono">{shortAddress(intent.txHash)}</span> — finality is tracked in stages
          (submitted → confirming → confirmed).
        </p>
      ) : null}

      {attention ? (
        <div
          className="mb-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-2 text-xs text-amber-300"
          role="status"
        >
          The wallet returned a result, but the network has not indexed it yet. Archer is reconciling. Do not submit
          again.
        </div>
      ) : null}

      {controller.unreportedTxHash ? (
        <div
          className="mb-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-2 text-xs text-amber-300"
          role="alert"
        >
          <p className="font-medium">Wallet submission returned a transaction hash</p>
          <p className="mt-0.5 text-muted-foreground">
            {controller.unreportedTxHash.slice(0, 18)}… has not been recorded yet. Do not resubmit.
          </p>
          <Button
            className="mt-2"
            size="sm"
            variant="outline"
            onClick={() => void controller.retrySubmissionReport()}
            disabled={controller.busy}
          >
            {controller.busy ? <Loader2 className="size-3.5 animate-spin" /> : null}
            Retry status recording
          </Button>
        </div>
      ) : null}

      {(needsApproval || needsSignature) && !controller.walletReady ? (
        <WalletRequirement controller={controller} />
      ) : null}

      {needsApproval ? (
        <div className="flex flex-wrap gap-2">
          {controller.walletReady && controller.submissionRecoveryLoaded && !controller.unreportedTxHash ? (
            <Button onClick={() => void controller.approveAndSign()} disabled={controller.busy}>
              {controller.busy ? <Loader2 className="size-3.5 animate-spin" /> : <Send className="size-3.5" />}
              Approve & open wallet
            </Button>
          ) : null}
          <Button variant="outline" onClick={() => void controller.rejectAction()} disabled={controller.busy || Boolean(controller.unreportedTxHash)}>
            <X className="size-3.5" /> Reject
          </Button>
        </div>
      ) : needsSignature ? (
        <div className="flex flex-wrap gap-2">
          {controller.walletReady && controller.submissionRecoveryLoaded && !controller.unreportedTxHash ? (
            <Button onClick={() => void controller.signAndSubmit()} disabled={controller.busy}>
              {controller.busy ? <Loader2 className="size-3.5 animate-spin" /> : <Send className="size-3.5" />}
              Open wallet to sign
            </Button>
          ) : null}
        </div>
      ) : confirming ? (
        <p className="text-xs text-muted-foreground" role="status">
          Confirming on Robinhood Chain…
        </p>
      ) : null}

      {controller.error ? (
        <p className="mt-2 text-xs text-destructive" role="alert">
          {controller.error}
        </p>
      ) : null}
    </div>
  );
}

function WalletRequirement({ controller }: { controller: ReturnType<typeof useChainActionController> }) {
  const boundAddress = controller.intent?.executionAccountAddress;
  const mismatch = controller.walletMismatch;
  if (!boundAddress) {
    return (
      <div className="mb-2 rounded-lg border border-destructive/30 bg-destructive/10 p-2 text-xs" role="alert">
        This action is no longer bound to an active execution wallet. Reject it and create a fresh proposal after
        linking the wallet again.
      </div>
    );
  }
  if (mismatch && controller.address && boundAddress) {
    return (
      <div className="mb-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-2 text-xs" role="alert">
        <p className="font-medium text-amber-300">Connect the wallet bound to this action</p>
        <p className="mt-1 text-muted-foreground">
          Connected: {shortAddress(controller.address)} · required: {shortAddress(boundAddress)}. Disconnect, select the
          required account in your wallet, then reconnect.
        </p>
        <Button
          className="mt-2"
          size="sm"
          variant="outline"
          onClick={() => controller.disconnectWallet()}
          disabled={controller.busy}
        >
          <LogOut className="size-3.5" /> Disconnect wallet
        </Button>
      </div>
    );
  }
  return (
    <div className="mb-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-2 text-xs">
      <p className="font-medium text-amber-300">Connect the linked execution wallet first</p>
      <p className="mt-1 text-muted-foreground">This action is bound to {shortAddress(boundAddress)}.</p>
      <div className="mt-2 flex flex-wrap gap-2">
        {controller.connectors.map((walletConnector) => (
          <Button
            key={walletConnector.uid}
            size="sm"
            variant="outline"
            onClick={() => void controller.connectForIntent(walletConnector)}
            disabled={controller.busy || controller.connectingUid !== undefined}
          >
            {controller.connectingUid === walletConnector.uid ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <WalletCards className="size-3.5" />
            )}
            Connect {walletConnector.name}
          </Button>
        ))}
        {controller.connectors.length === 0 ? (
          <p className="text-muted-foreground">No compatible wallet connector is available in this browser.</p>
        ) : null}
      </div>
    </div>
  );
}
