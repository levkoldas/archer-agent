"use client";

import { useMemo, useState } from "react";
import type { Connector } from "wagmi";
import { AlertTriangle, CheckCircle2, Loader2, LogOut, Send, WalletCards, X } from "lucide-react";
import { planFromStorage, type ExecutionPlan } from "@robinhood-agent/chain/browser";
import { apiFetch, apiErrorMessage } from "@/lib/api";
import { shortAddress, useChainActionController, type ChainActionResponse } from "@/hooks/use-chain-action-controller";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

type ChainReviewAsset = { address: string; symbol?: string; decimals?: number };

type ChainReview = {
  kind: string;
  actionClass: string;
  protocol?: string;
  riskClass?: string;
  from: string;
  to?: string;
  nativeValueWei?: string;
  input?: { asset: ChainReviewAsset; maximum?: string };
  output?: { asset: ChainReviewAsset; minimum?: string };
  slippageBps?: number;
  allowance?: {
    token: string;
    spender: string;
    requestedAmount: string;
    unlimited: boolean;
    currentAllowance?: string;
    source: string;
  };
  bridge?: {
    destinationChainId: number;
    sourceToken: string;
    destinationToken: string;
    sourceAmount: string;
    minimumDestinationAmount?: string;
    provider: string;
  };
  quoteExpiresAt?: string;
  unverifiedTarget: boolean;
  restrictedCapabilities: string[];
};

const STATUS_LABELS: Record<string, string> = {
  draft: "Draft",
  normalizing: "Normalizing",
  quoting: "Quoting",
  simulating: "Simulating",
  simulation_failed: "Simulation failed",
  eligibility_denied: "Blocked by eligibility",
  awaiting_approval: "Approval pending",
  awaiting_wallet_signature: "Waiting for wallet signature",
  approved: "Approved — sign in wallet",
  signing: "Waiting for wallet",
  submitting: "Submitting",
  submitted: "Submitted",
  soft_confirmed: "Soft-confirmed (sequencer)",
  posted_to_l1: "Posted to Ethereum",
  finalized: "Finalized",
  reverted: "Reverted",
  failed: "Failed",
  unknown: "Submission status unknown",
  reconciliation_required: "Reconciliation required",
  expired: "Expired",
  cancelled: "Rejected",
  policy_denied: "Blocked by policy",
};

/**
 * Transaction confirmation card (§39.5): shows every material detail before a
 * wallet prompt — action, protocol, network, from/recipient, input/output
 * assets, minimum output, slippage, contract addresses, spender, allowance
 * change, gas, route, quote expiry, simulation result, risk warnings and
 * expected finality. For unknown contract calls it also shows the selector,
 * decoded function, raw target and proxy implementation.
 */
type TransactionConfirmationProps = {
  intentId: string;
  onSubmitted?: (txHash: string) => void;
};

export function TransactionConfirmationCard(props: TransactionConfirmationProps) {
  return <TransactionConfirmationContent key={props.intentId} {...props} />;
}

function TransactionConfirmationContent({ intentId, onSubmitted }: TransactionConfirmationProps) {
  // Reusable chain-action controller (§73): identical wallet/signing/
  // submission behavior to the Terminal review surfaces.
  const controller = useChainActionController({ intentId, ...(onSubmitted ? { onSubmitted } : {}) });
  const [launchTermsAccepted, setLaunchTermsAccepted] = useState(false);
  const [irreversibleAccepted, setIrreversibleAccepted] = useState(false);
  const [classificationAccepted, setClassificationAccepted] = useState(false);
  const [creatorFeeTermsAccepted, setCreatorFeeTermsAccepted] = useState(false);
  const [termsBusy, setTermsBusy] = useState(false);
  const [termsError, setTermsError] = useState<string>();
  const {
    address,
    query,
    intent,
    busy,
    connectingUid,
    connectors,
    connectForIntent,
    disconnectWallet,
    error,
    signAndSubmit,
    approveAndSign,
    rejectAction,
    retrySubmissionReport,
    walletMismatch,
    walletReady,
    submissionRecoveryLoaded,
    unreportedTxHash,
  } = controller;
  const plan = useMemo<ExecutionPlan | null>(() => {
    if (!intent) return null;
    try {
      return planFromStorage(intent.normalizedPayload.plan);
    } catch {
      return null;
    }
  }, [intent]);

  if (query.isLoading) {
    return (
      <Card>
        <CardContent className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" /> Loading chain action…
        </CardContent>
      </Card>
    );
  }
  if (!intent) {
    return (
      <Card>
        <CardContent className="py-6 text-sm text-muted-foreground">
          {query.isError
            ? apiErrorMessage(query.error, "The chain action could not be loaded. Try again.")
            : "Chain action was not found."}
        </CardContent>
      </Card>
    );
  }

  const isBlocked = [
    "simulation_failed",
    "eligibility_denied",
    "policy_denied",
    "reverted",
    "failed",
    "expired",
    "cancelled",
  ].includes(intent.status);
  const needsApproval = intent.status === "awaiting_approval";
  const needsSignature = intent.status === "approved" || intent.status === "awaiting_wallet_signature";
  const needsAttention = intent.status === "unknown" || intent.status === "reconciliation_required";
  const inProgress = [
    "normalizing",
    "quoting",
    "simulating",
    "signing",
    "submitting",
    "submitted",
    "soft_confirmed",
    "posted_to_l1",
  ].includes(intent.status);
  const blockedReason = customerSafeIntentFailure(intent);
  const isTokenLaunch = intent.kind === "instant_token_launch";
  const isTokenLaunchOperation = intent.actionClass === "token_launch";
  const creatorFeesEnabled = intent.originMetadata?.["creatorFeesEnabled"] === true;
  const beneficiaryMode = intent.originMetadata?.["beneficiaryMode"];
  const tokenLaunchBeneficiary = typeof intent.originMetadata?.["feeBeneficiary"] === "string"
    ? intent.originMetadata["feeBeneficiary"]
    : null;
  const tokenLaunchPredictedAddress = typeof intent.originMetadata?.["predictedTokenAddress"] === "string"
    ? intent.originMetadata["predictedTokenAddress"]
    : null;
  const tokenLaunchNativeBps = typeof intent.originMetadata?.["beneficiaryNativeBps"] === "number"
    ? intent.originMetadata["beneficiaryNativeBps"]
    : undefined;
  const tokenLaunchTokenBps = typeof intent.originMetadata?.["beneficiaryTokenBps"] === "number"
    ? intent.originMetadata["beneficiaryTokenBps"]
    : undefined;
  const tokenLaunchFeeShares = tokenLaunchNativeBps !== undefined && tokenLaunchTokenBps !== undefined
    ? `${tokenLaunchNativeBps / 100}% native · ${tokenLaunchTokenBps / 100}% token-side`
    : undefined;

  async function acknowledgeTokenLaunchTerms() {
    if (
      !irreversibleAccepted ||
      !classificationAccepted ||
      (creatorFeesEnabled && !creatorFeeTermsAccepted) ||
      termsBusy
    ) return;
    setTermsBusy(true);
    setTermsError(undefined);
    try {
      await apiFetch("/api/token-launches/acknowledgement", {
        method: "POST",
        body: JSON.stringify({
          transactionPlanId: intentId,
          creatorFeeTermsAccepted: creatorFeesEnabled ? creatorFeeTermsAccepted : false,
        }),
      });
      setLaunchTermsAccepted(true);
    } catch (acknowledgementError) {
      setTermsError(apiErrorMessage(acknowledgementError, "The disclosures could not be recorded. Try again."));
    } finally {
      setTermsBusy(false);
    }
  }

  return (
    <Card className={isBlocked ? "border-destructive/40" : "border-amber-500/30"}>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          {needsApproval || needsSignature ? (
            <Send className="size-4" />
          ) : isBlocked || needsAttention ? (
            <AlertTriangle className="size-4" />
          ) : inProgress ? (
            <Loader2 className="size-4 animate-spin" />
          ) : (
            <CheckCircle2 className="size-4" />
          )}
          {intent.kind.replaceAll("_", " ")}
          <Badge variant={needsApproval || needsSignature ? "default" : "secondary"}>
            {STATUS_LABELS[intent.status] ?? intent.status}
          </Badge>
        </CardTitle>
        <CardDescription>
          Network: chain {intent.chainId} · {intent.actionClass}
          {intent.quoteProvider ? ` · route: ${intent.quoteProvider}` : ""}
          {intent.quoteExpiresAt ? ` · quote expires ${new Date(intent.quoteExpiresAt).toLocaleString()}` : ""}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        {query.data?.review ? (
          <ReviewDetails review={query.data.review as ChainReview} />
        ) : plan ? (
          <PlanDetails
            plan={plan}
            {...(intent.executionAccountAddress ? { executionAccountAddress: intent.executionAccountAddress } : {})}
          />
        ) : null}
        {isTokenLaunch ? (
          <div className="rounded-lg border border-primary/20 bg-primary/5 p-3 text-xs">
            <div className="font-medium">Immutable token-launch economics</div>
            <div className="mt-2 grid gap-1 text-muted-foreground sm:grid-cols-2">
              <span>Supply: 1,000,000,000 · 18 decimals</span>
              <span>Creator allocation: 0 tokens</span>
              <span>Pool: native ETH / token</span>
              <span>LP position: permanent protocol FeeSplitter custody</span>
              <span>
                Vault fee share: {creatorFeesEnabled ? tokenLaunchFeeShares ?? "Not available" : "no beneficiary vault"}
              </span>
              <span>
                Beneficiary: {tokenLaunchBeneficiary
                  ? `${tokenLaunchBeneficiary.slice(0, 10)}…${tokenLaunchBeneficiary.slice(-6)}`
                  : "none"}
              </span>
              {tokenLaunchPredictedAddress ? (
                <span className="sm:col-span-2">
                  Predicted token: {tokenLaunchPredictedAddress.slice(0, 10)}…{tokenLaunchPredictedAddress.slice(-6)}
                </span>
              ) : null}
            </div>
          </div>
        ) : null}
        {isTokenLaunchOperation && !isTokenLaunch && intent.originMetadata ? (
          <div className="rounded-lg border border-amber-500/20 bg-amber-500/5 p-3 text-xs">
            <div className="font-medium">User-configured launch operation</div>
            <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-all font-mono text-muted-foreground">
              {JSON.stringify(intent.originMetadata, null, 2).slice(0, 4_000)}
            </pre>
          </div>
        ) : null}
        {(query.data?.review as ChainReview | null | undefined)?.unverifiedTarget && intent.status === "approved" ? (
          <div
            className="rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive"
            role="alert"
          >
            This action targets an unverified contract. Autonomous/delegated execution is disabled for unverified
            targets; a fresh explicit approval is required.
          </div>
        ) : null}
        {intent.simulationPayload ? (
          <div className="rounded-lg bg-muted/50 p-3 text-xs">
            <div className="mb-1 font-medium">Simulation</div>
            <pre className="font-mono whitespace-pre-wrap text-muted-foreground">
              {JSON.stringify(intent.simulationPayload, null, 2).slice(0, 800)}
            </pre>
          </div>
        ) : null}
        {intent.approvalExpiresAt && (needsApproval || needsSignature) ? (
          <p className="text-xs text-muted-foreground">
            Approval expires {new Date(intent.approvalExpiresAt).toLocaleString()}.
          </p>
        ) : null}
        {isBlocked && blockedReason ? (
          <div
            className="rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive"
            role="alert"
          >
            <p className="font-medium">The action was not prepared for approval.</p>
            <p className="mt-1">{blockedReason}</p>
          </div>
        ) : null}
        {intent.txHash ? (
          <p className="text-xs text-muted-foreground">
            Transaction: <span className="font-mono">{intent.txHash.slice(0, 18)}…</span> — finality is tracked in
            stages (soft confirm → Ethereum posting → finality).
          </p>
        ) : null}
        {intent.status === "reconciliation_required" || intent.status === "unknown" ? (
          <div
            className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-300"
            role="status"
          >
            The wallet returned a transaction hash, but the network has not indexed it yet. Archer is reconciling the
            result. Do not submit this action again.
          </div>
        ) : null}
        {unreportedTxHash ? (
          <div
            className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-300"
            role="alert"
          >
            <p className="font-medium">Wallet submission returned a transaction hash</p>
            <p className="mt-1 text-muted-foreground">
              {unreportedTxHash.slice(0, 18)}… has not been recorded by Archer yet. Do not open the wallet again or
              resubmit the transaction.
            </p>
            <Button
              className="mt-2"
              size="sm"
              variant="outline"
              onClick={() => void retrySubmissionReport()}
              disabled={busy}
            >
              {busy ? <Loader2 className="size-3.5 animate-spin" /> : null}
              Retry status recording
            </Button>
          </div>
        ) : null}
        {isTokenLaunch && (needsApproval || needsSignature) && !launchTermsAccepted ? (
          <div className="space-y-3 rounded-lg border border-amber-500/30 bg-amber-500/5 p-3 text-xs">
            <p className="font-medium text-amber-300">Required token-launch acknowledgements</p>
            <label className="flex cursor-pointer items-start gap-2.5">
              <input
                type="checkbox"
                className="mt-0.5 size-4 accent-primary"
                checked={irreversibleAccepted}
                onChange={(event) => setIrreversibleAccepted(event.target.checked)}
              />
              <span>I understand that a confirmed token launch is irreversible.</span>
            </label>
            <label className="flex cursor-pointer items-start gap-2.5">
              <input
                type="checkbox"
                className="mt-0.5 size-4 accent-primary"
                checked={classificationAccepted}
                onChange={(event) => setClassificationAccepted(event.target.checked)}
              />
              <span>
                I understand this is an unverified community ERC-20, not a Robinhood listing, Stock Token,
                security, or official Robinhood asset.
              </span>
            </label>
            {creatorFeesEnabled ? (
              <label className="flex cursor-pointer items-start gap-2.5">
                <input
                  type="checkbox"
                  className="mt-0.5 size-4 accent-primary"
                  checked={creatorFeeTermsAccepted}
                  onChange={(event) => setCreatorFeeTermsAccepted(event.target.checked)}
                />
                <span>
                  {beneficiaryMode === "canonical_transferable_nft"
                    ? "I understand that the current holder of the transferable beneficiary NFT controls claims."
                    : "I understand that claims are controlled by the configured beneficiary vault."}
                  {" "}
                  {tokenLaunchFeeShares ? `The vault's configured share is ${tokenLaunchFeeShares}. ` : ""}
                  Fees are not guaranteed income.
                </span>
              </label>
            ) : null}
            <Button
              size="sm"
              variant="outline"
              disabled={
                !irreversibleAccepted ||
                !classificationAccepted ||
                (creatorFeesEnabled && !creatorFeeTermsAccepted) ||
                termsBusy
              }
              onClick={() => void acknowledgeTokenLaunchTerms()}
            >
              {termsBusy ? <Loader2 className="size-3.5 animate-spin" /> : <CheckCircle2 className="size-3.5" />}
              Record acknowledgements
            </Button>
            {termsError ? <p className="text-destructive" role="alert">{termsError}</p> : null}
          </div>
        ) : null}
        {(needsApproval || needsSignature) && (!isTokenLaunch || launchTermsAccepted) && !walletReady ? (
          <WalletConnectionRequirement
            connectors={connectors}
            boundAddress={intent.executionAccountAddress ?? undefined}
            connectedAddress={address}
            mismatch={walletMismatch}
            connectingUid={connectingUid}
            disabled={busy}
            onConnect={(walletConnector) => void connectForIntent(walletConnector)}
            onDisconnect={() => disconnectWallet()}
          />
        ) : null}
        {needsApproval ? (
          <>
            <div className="rounded-lg bg-amber-500/10 p-3 text-xs text-amber-300">
              <AlertTriangle className="mr-1 inline size-3" />
              Approval binds this exact simulated action. The wallet prompt opens only after approval, and nothing is
              broadcast unless you sign it in the connected wallet.
            </div>
            <div className="flex flex-wrap gap-2">
              {(!isTokenLaunch || launchTermsAccepted) && walletReady && submissionRecoveryLoaded && !unreportedTxHash ? (
                <Button onClick={() => void approveAndSign()} disabled={busy}>
                  {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Send className="size-3.5" />}
                  Approve & open wallet
                </Button>
              ) : null}
              <Button variant="outline" onClick={() => void rejectAction()} disabled={busy || Boolean(unreportedTxHash)}>
                <X className="size-3.5" /> Reject
              </Button>
            </div>
          </>
        ) : needsSignature ? (
          <>
            <div className="rounded-lg bg-amber-500/10 p-3 text-xs text-amber-300">
              <AlertTriangle className="mr-1 inline size-3" />
              This action is approved. The wallet will receive the exact server-bound signing payload; nothing is
              executed until your wallet signs.
            </div>
            {(!isTokenLaunch || launchTermsAccepted) && walletReady && submissionRecoveryLoaded && !unreportedTxHash ? (
              <Button onClick={() => void signAndSubmit()} disabled={busy}>
                {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Send className="size-3.5" />}
                Open wallet to sign
              </Button>
            ) : null}
          </>
        ) : null}
        {error ? (
          <p className="text-sm text-destructive" role="alert">
            {error}
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}

function WalletConnectionRequirement({
  connectors,
  boundAddress,
  connectedAddress,
  mismatch,
  connectingUid,
  disabled,
  onConnect,
  onDisconnect,
}: {
  connectors: readonly Connector[];
  boundAddress?: string | undefined;
  connectedAddress?: string | undefined;
  mismatch: boolean;
  connectingUid?: string | undefined;
  disabled: boolean;
  onConnect: (connector: Connector) => void;
  onDisconnect: () => void;
}) {
  if (!boundAddress) {
    return (
      <div
        className="rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive"
        role="alert"
      >
        This action is no longer bound to an active execution wallet. Reject it and create a fresh proposal after
        linking the wallet again.
      </div>
    );
  }

  if (mismatch && connectedAddress && boundAddress) {
    return (
      <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs" role="alert">
        <p className="font-medium text-amber-300">Connect the wallet bound to this action</p>
        <p className="mt-1 text-muted-foreground">
          Connected: {shortAddress(connectedAddress)} · required: {shortAddress(boundAddress)}. Disconnect, select the
          required account in your wallet, then reconnect.
        </p>
        <Button className="mt-2" size="sm" variant="outline" onClick={onDisconnect} disabled={disabled}>
          <LogOut className="size-3.5" /> Disconnect wallet
        </Button>
      </div>
    );
  }

  return (
    <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs">
      <p className="font-medium text-amber-300">Connect the linked execution wallet first</p>
      <p className="mt-1 text-muted-foreground">
        This action is bound to {shortAddress(boundAddress)}. Connecting here uses the same live wallet state as wallet
        linking and signing.
      </p>
      <div className="mt-2 flex flex-wrap gap-2">
        {connectors.map((walletConnector) => (
          <Button
            key={walletConnector.uid}
            size="sm"
            variant="outline"
            onClick={() => onConnect(walletConnector)}
            disabled={disabled || connectingUid !== undefined}
          >
            {connectingUid === walletConnector.uid ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <WalletCards className="size-3.5" />
            )}
            Connect {walletConnector.name}
          </Button>
        ))}
        {connectors.length === 0 ? (
          <p className="text-muted-foreground">No compatible wallet connector is available in this browser.</p>
        ) : null}
      </div>
    </div>
  );
}

function customerSafeIntentFailure(intent: ChainActionResponse): string | null {
  if (intent.status === "simulation_failed") {
    return intent.errorCode === "simulation_reverted" && intent.errorMessage
      ? `Simulation reverted: ${intent.errorMessage.slice(0, 300)}`
      : "Simulation could not confirm that this action would succeed. No approval was created.";
  }
  if (intent.status === "eligibility_denied") {
    return "This action is not available for the verified eligibility state on this account.";
  }
  if (intent.status === "policy_denied") {
    return intent.errorMessage?.slice(0, 300) ?? "The saved onchain policy blocked this action.";
  }
  if (intent.status === "reverted") {
    return intent.errorMessage?.slice(0, 300) ?? "The submitted transaction reverted onchain.";
  }
  if (["failed", "expired", "cancelled"].includes(intent.status)) {
    return STATUS_LABELS[intent.status] ?? "The action could not continue.";
  }
  return null;
}

function formatBaseUnits(value: string, decimals?: number): string {
  const raw = BigInt(value);
  if (decimals === undefined) return raw.toString();
  const divisor = 10n ** BigInt(decimals);
  const whole = raw / divisor;
  const fraction = raw % divisor;
  if (fraction === 0n) return whole.toString();
  const frac = fraction.toString().padStart(decimals, "0").replace(/0+$/, "");
  return `${whole}.${frac}`;
}

function assetLabel(asset: ChainReviewAsset | undefined): string {
  if (!asset) return "—";
  return asset.symbol ? `${asset.symbol} (${shortAddress(asset.address)})` : shortAddress(asset.address);
}

/**
 * Server-built immutable economic review (§14, §39.5). Shows human token
 * amounts, canonical identities, minimums, slippage, allowance semantics,
 * bridge economics and risk — not raw wei/calldata internals.
 */
function ReviewDetails({ review }: { review: ChainReview }) {
  const rows: Array<[string, string]> = [];
  rows.push(["From", shortAddress(review.from)]);
  if (review.to) rows.push(["To", shortAddress(review.to)]);
  if (review.nativeValueWei) rows.push(["Native value", `${formatBaseUnits(review.nativeValueWei, 18)} ETH`]);
  if (review.input) {
    rows.push([
      "You pay",
      `${formatBaseUnits(review.input.maximum ?? "0", review.input.asset.decimals)} ${assetLabel(review.input.asset)}`,
    ]);
  }
  if (review.output) {
    const label =
      review.output.minimum !== undefined
        ? `at least ${formatBaseUnits(review.output.minimum, review.output.asset.decimals)} ${assetLabel(review.output.asset)}`
        : assetLabel(review.output.asset);
    rows.push(["You receive", label]);
  }
  if (review.slippageBps !== undefined) rows.push(["Slippage", `${(review.slippageBps / 100).toFixed(2)}%`]);
  if (review.allowance) {
    const allowance = review.allowance;
    rows.push([
      "Allowance",
      allowance.unlimited
        ? `Unlimited ${shortAddress(allowance.token)} → ${shortAddress(allowance.spender)}`
        : `${formatBaseUnits(allowance.requestedAmount)} ${shortAddress(allowance.token)} → ${shortAddress(allowance.spender)}`,
    ]);
    if (allowance.unlimited) rows.push(["Unlimited approval", "Yes — verify the spender is trusted"]);
    rows.push(["Allowance source", allowance.source]);
  }
  if (review.bridge) {
    const bridge = review.bridge;
    rows.push([
      "Bridge",
      `${shortAddress(bridge.sourceToken)} → ${shortAddress(bridge.destinationToken)} (chain ${bridge.destinationChainId})`,
    ]);
    rows.push(["Source amount", formatBaseUnits(bridge.sourceAmount)]);
    if (bridge.minimumDestinationAmount)
      rows.push(["Minimum destination", formatBaseUnits(bridge.minimumDestinationAmount)]);
    rows.push(["Provider", bridge.provider]);
    rows.push(["Manual claim required", bridge.destinationChainId === 1 ? "Possible (canonical withdrawal)" : "No"]);
  }
  if (review.quoteExpiresAt) rows.push(["Quote expires", new Date(review.quoteExpiresAt).toLocaleString()]);
  if (review.riskClass) rows.push(["Risk class", review.riskClass]);
  if (review.protocol) rows.push(["Protocol", review.protocol]);
  if (review.restrictedCapabilities.length > 0) {
    rows.push(["Eligibility required", review.restrictedCapabilities.join(", ")]);
  }
  return (
    <div className="rounded-lg bg-muted/50 p-3">
      <div className="mb-1 text-xs font-medium">Economic review (server-verified)</div>
      <dl className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
        {rows.map(([label, value]) => (
          <div key={label}>
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="truncate text-xs">{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function PlanDetails({ plan, executionAccountAddress }: { plan: ExecutionPlan; executionAccountAddress?: string }) {
  const rows: Array<[string, string]> = [];
  const from =
    executionAccountAddress ??
    (plan.type === "transaction" || plan.type === "batch_transaction"
      ? plan.from
      : plan.type === "user_operation"
        ? plan.sender
        : undefined);
  if (from) rows.push(["From", from]);
  const to =
    plan.type === "transaction"
      ? plan.to
      : plan.type === "bridge"
        ? plan.sourceCall.to
        : plan.type === "batch_transaction"
          ? `${plan.calls.length} calls`
          : undefined;
  if (to) rows.push(["Recipient / target", to]);
  if (plan.type === "transaction") {
    rows.push(["Value", `${plan.value.toString()} wei`]);
    rows.push(["Network fee", "Requires ETH unless gas sponsorship is explicitly confirmed"]);
    rows.push(["Calldata", `${plan.data.slice(0, 18)}… (${plan.data.length / 2 - 1} bytes)`]);
    rows.push(["Selector", plan.data.length >= 10 ? plan.data.slice(0, 10) : "—"]);
  }
  if (plan.type === "batch_transaction") {
    rows.push(["Batch mode", plan.walletNative ? "EIP-5792 wallet_sendCalls (atomic)" : "sequential"]);
  }
  if (plan.type === "typed_data") {
    rows.push(["Primary type", plan.primaryType]);
    rows.push(["Relay", plan.relay?.provider ?? "none"]);
  }
  if (plan.type === "provider_authorization") {
    rows.push(["Provider", plan.provider]);
    rows.push(["Authorization", plan.authorizationType]);
  }
  if (plan.type === "bridge") {
    rows.push(["Destination chain", String(plan.destinationChainId)]);
    rows.push(["Provider", plan.provider]);
    rows.push(["Amount", plan.amount.toString()]);
  }
  return (
    <dl className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
      {rows.map(([label, value]) => (
        <div key={label}>
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="truncate font-mono text-xs">{value}</dd>
        </div>
      ))}
    </dl>
  );
}
