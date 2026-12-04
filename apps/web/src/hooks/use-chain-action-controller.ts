"use client";

/**
 * Reusable chain-action controller (§73 of the Terminal spec). Encapsulates
 * the wallet handoff every chain-action surface shares — load action, approve
 * review, switch/recheck the wallet, fetch the revalidated signing payload,
 * submit transaction, relay typed-data orders, record submitted hash,
 * poll/reconcile, handle wallet rejection and submission recovery.
 *
 * Used by TransactionConfirmationCard (agent chat), TerminalTradeReview and
 * TerminalTradeStatus (in-app Terminal). Presentation stays with each caller;
 * execution behavior is identical everywhere.
 */
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useConnection, useConnect, useConnectors, useDisconnect, type Connector } from "wagmi";
import { getAddress, isAddress, type Hex } from "viem";
import { apiFetch, apiErrorMessage, useQueryKeys, useApiQuery } from "@/lib/api";
import {
  ensureRobinhoodChain,
  providerFromConnector,
  sendTransaction,
  signTypedDataV4,
  WalletInteractionError,
} from "@/lib/browser-wallets";

export type ChainActionResponse = {
  id: string;
  kind: string;
  actionClass: string;
  chainId: number;
  status: string;
  normalizedPayload: { plan: unknown };
  originMetadata?: Record<string, unknown> | null;
  simulationPayload: unknown;
  approvalExpiresAt: string | null;
  quoteProvider?: string | null;
  quoteId?: string | null;
  quoteExpiresAt?: string | null;
  txHash?: string | null;
  executionAccountAddress?: string | null;
  errorCode?: string | null;
  errorMessage?: string | null;
};

type ChainActionEnvelope = { intent: ChainActionResponse; review?: unknown };

type SigningPayloadResponse = {
  intentId: string;
  chainId: number;
  chainName: string;
  explorerUrl: string;
  expiresAt: string | null;
  payload:
    | {
        type: "eth_sendTransaction";
        chainId: number;
        from: string;
        to: string;
        value: string;
        data: string;
        gas?: string;
        maxFeePerGas?: string;
        maxPriorityFeePerGas?: string;
      }
    | {
        type: "eth_signTypedData_v4";
        chainId: number;
        from: string;
        domain: Record<string, unknown>;
        types: Record<string, { name: string; type: string }[]>;
        primaryType: string;
        message: Record<string, unknown>;
        relay: { provider?: string } | null;
      }
    | {
        type: "provider_authorization";
        chainId: number;
        provider: string;
        authorizationType: string;
        signingPayload: unknown;
        expiresAt: string | null;
      }
    | { type: "unsupported"; chainId: number };
};

function unreportedTransactionStorageKey(intentId: string): string {
  return `archer:chain-action:${intentId}:unreported-tx`;
}

function storeUnreportedTransaction(intentId: string, txHash: Hex | null): void {
  try {
    if (txHash) localStorage.setItem(unreportedTransactionStorageKey(intentId), txHash);
    else localStorage.removeItem(unreportedTransactionStorageKey(intentId));
  } catch {
    // Storage can be unavailable in private browsing; component state still
    // prevents an immediate duplicate wallet request in the current render.
  }
}

export function useChainActionController({
  intentId,
  onSubmitted,
}: {
  intentId: string;
  onSubmitted?: (txHash: string) => void;
}) {
  const queryKeys = useQueryKeys();
  const { address, connector } = useConnection();
  const connectors = useConnectors();
  const { mutateAsync: connectWallet } = useConnect();
  const { mutate: disconnectWallet } = useDisconnect();
  const query = useApiQuery<ChainActionEnvelope>(queryKeys.chainAction(intentId), `/api/chain/actions/${intentId}`, {
    staleTime: 5_000,
    refetchInterval: (query) => {
      const status = query?.state?.data?.intent.status;
      return status &&
        [
          "signing",
          "submitting",
          "submitted",
          "unknown",
          "reconciliation_required",
          "soft_confirmed",
          "posted_to_l1",
        ].includes(status)
        ? 8_000
        : false;
    },
  });
  const [busy, setBusy] = useState(false);
  const actionInFlight = useRef(false);
  const [connectingUid, setConnectingUid] = useState<string>();
  const [error, setError] = useState<string>();
  const [submissionRecovery, setSubmissionRecovery] = useState<{
    intentId: string;
    txHash?: Hex;
  }>();

  const intent = query.data?.intent;
  const walletMismatch = Boolean(
    address && intent?.executionAccountAddress && getAddress(address) !== getAddress(intent.executionAccountAddress),
  );
  const walletReady = Boolean(address && connector && intent?.executionAccountAddress && !walletMismatch);
  const recoveredTxHash = submissionRecovery?.intentId === intentId ? submissionRecovery.txHash : undefined;
  const submissionRecoveryLoaded = submissionRecovery?.intentId === intentId;
  const recoveredHashRecorded = Boolean(
    recoveredTxHash && intent?.txHash?.toLowerCase() === recoveredTxHash.toLowerCase(),
  );
  const recoveredSubmissionRejected = Boolean(
    recoveredTxHash && intent && ["failed", "reverted", "cancelled", "expired"].includes(intent.status),
  );
  const unreportedTxHash = recoveredHashRecorded || recoveredSubmissionRejected ? undefined : recoveredTxHash;

  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(() => {
      let txHash: Hex | undefined;
      try {
        const stored = localStorage.getItem(unreportedTransactionStorageKey(intentId));
        if (stored && /^0x[0-9a-fA-F]{64}$/.test(stored)) txHash = stored as Hex;
      } catch {
        // See storeUnreportedTransaction.
      }
      if (!cancelled) setSubmissionRecovery({ intentId, ...(txHash ? { txHash } : {}) });
    }, 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [intentId]);

  useEffect(() => {
    if (!recoveredTxHash || (!recoveredHashRecorded && !recoveredSubmissionRejected)) return;
    storeUnreportedTransaction(intentId, null);
  }, [intentId, recoveredHashRecorded, recoveredSubmissionRejected, recoveredTxHash]);

  const notifySubmitted = useEffectEvent((txHash: string) => onSubmitted?.(txHash));
  const notifiedIntentId = useRef<string | undefined>(undefined);
  const submittedHash = intent && ["submitted", "soft_confirmed", "posted_to_l1", "finalized", "reverted"].includes(intent.status)
    ? intent.txHash
    : undefined;
  useEffect(() => {
    if (submittedHash && notifiedIntentId.current !== intentId) {
      notifiedIntentId.current = intentId;
      notifySubmitted(submittedHash);
    }
  }, [intentId, submittedHash]);

  async function openWalletForApprovedIntent(intentIdToSign: string) {
    if (!address) throw new WalletInteractionError("Connect the linked execution wallet before signing this action.");
    const provider = await providerFromConnector(connector);

    // Put the wallet on the reviewed chain first, then re-read its active
    // account. The signing-payload request below performs the server's final
    // attestation and simulation only after those wallet prerequisites hold.
    await ensureRobinhoodChain(provider);
    const accounts = await provider.request({ method: "eth_accounts" });
    const activeAccount = Array.isArray(accounts) && typeof accounts[0] === "string" ? accounts[0] : undefined;
    if (!activeAccount || !isAddress(activeAccount) || getAddress(activeAccount) !== getAddress(address)) {
      throw new WalletInteractionError(
        "The wallet account changed while switching networks. Reconnect the wallet bound to this action and try again.",
      );
    }

    const signing = await apiFetch<SigningPayloadResponse>(`/api/chain/actions/${intentIdToSign}/signing-payload`, {
      method: "POST",
    });
    const payload = signing.payload;
    const quoteId = query.data?.intent.quoteId;
    if ("from" in payload && getAddress(payload.from) !== getAddress(address)) {
      throw new WalletInteractionError(
        `This action is bound to ${shortAddress(payload.from)}, but the connected wallet is ${shortAddress(address)}. Connect the bound wallet and try again.`,
      );
    }

    if (payload.type === "eth_sendTransaction") {
      const txHash = await sendTransaction(provider, {
        from: getAddress(payload.from),
        to: getAddress(payload.to),
        value: BigInt(payload.value),
        data: payload.data as Hex,
        ...(payload.gas ? { gas: BigInt(payload.gas) } : {}),
        ...(payload.maxFeePerGas ? { maxFeePerGas: BigInt(payload.maxFeePerGas) } : {}),
        ...(payload.maxPriorityFeePerGas
          ? { maxPriorityFeePerGas: BigInt(payload.maxPriorityFeePerGas) }
          : {}),
      });
      setSubmissionRecovery({ intentId: intentIdToSign, txHash });
      storeUnreportedTransaction(intentIdToSign, txHash);
      try {
        await reportSubmittedTransaction(intentIdToSign, txHash);
      } catch {
        throw new WalletInteractionError(
          "The wallet returned a transaction hash, but Archer could not record it yet. Do not submit again; use Retry status recording below.",
        );
      }
    } else if (payload.type === "eth_signTypedData_v4") {
      const relayProvider = typedDataRelayProvider(payload.relay?.provider);
      const signature = await signTypedDataV4(provider, getAddress(payload.from), {
        domain: payload.domain,
        types: payload.types,
        primaryType: payload.primaryType,
        message: payload.message,
      });
      await apiFetch(`/api/chain/actions/${intentIdToSign}/relay`, {
        method: "POST",
        body: JSON.stringify({
          signature,
          provider: relayProvider,
          ...(quoteId ? { quoteId } : {}),
        }),
      });
    } else if (payload.type === "provider_authorization") {
      throw new WalletInteractionError(
        `${payload.provider} provider authorizations use the provider's own signing flow and are not available here yet.`,
      );
    } else {
      throw new WalletInteractionError("This action requires a wallet execution path that is not available here yet.");
    }
  }

  async function reportSubmittedTransaction(intentIdToReport: string, txHash: Hex) {
    await apiFetch(`/api/chain/actions/${intentIdToReport}/submitted`, {
      method: "POST",
      body: JSON.stringify({ txHash }),
    });
  }

  async function signAndSubmit() {
    if (!intent || !submissionRecoveryLoaded || unreportedTxHash || actionInFlight.current) return;
    actionInFlight.current = true;
    setBusy(true);
    setError(undefined);
    try {
      if (!address || !walletReady) {
        throw new WalletInteractionError("Connect the action's linked execution wallet before signing.");
      }
      await openWalletForApprovedIntent(intent.id);
      await query.refetch();
    } catch (submitError) {
      setError(walletActionErrorMessage(submitError, "The wallet could not complete this action."));
      await query.refetch();
    } finally {
      actionInFlight.current = false;
      setBusy(false);
    }
  }

  async function approveAndSign() {
    if (!intent || !submissionRecoveryLoaded || unreportedTxHash || actionInFlight.current) return;
    actionInFlight.current = true;
    setBusy(true);
    setError(undefined);
    try {
      if (!address || !walletReady) {
        throw new WalletInteractionError("Connect the action's linked execution wallet before approving.");
      }
      await apiFetch(`/api/chain/actions/${intent.id}/approve`, { method: "POST" });
      await openWalletForApprovedIntent(intent.id);
      await query.refetch();
    } catch (approvalError) {
      setError(walletActionErrorMessage(approvalError, "The action could not be approved or signed."));
      await query.refetch();
    } finally {
      actionInFlight.current = false;
      setBusy(false);
    }
  }

  async function connectForIntent(walletConnector: Connector) {
    setConnectingUid(walletConnector.uid);
    setError(undefined);
    try {
      const result = await connectWallet({ connector: walletConnector });
      const connectedAddress = result.accounts[0];
      if (!connectedAddress) {
        throw new WalletInteractionError("The wallet did not provide an account.");
      }
      if (
        intent?.executionAccountAddress &&
        getAddress(connectedAddress) !== getAddress(intent.executionAccountAddress)
      ) {
        throw new WalletInteractionError(
          `Connected ${shortAddress(connectedAddress)}, but this action is bound to ${shortAddress(intent.executionAccountAddress)}. Switch accounts in the wallet and reconnect.`,
        );
      }
    } catch (connectError) {
      setError(walletActionErrorMessage(connectError, "Unable to connect the linked execution wallet."));
    } finally {
      setConnectingUid(undefined);
    }
  }

  async function rejectAction() {
    if (!intent || unreportedTxHash || actionInFlight.current) return;
    actionInFlight.current = true;
    setBusy(true);
    setError(undefined);
    try {
      await apiFetch(`/api/chain/actions/${intent.id}/cancel`, { method: "POST" });
      await query.refetch();
    } catch (rejectError) {
      setError(apiErrorMessage(rejectError, "The action could not be rejected."));
    } finally {
      actionInFlight.current = false;
      setBusy(false);
    }
  }

  async function retrySubmissionReport() {
    if (!unreportedTxHash || actionInFlight.current) return;
    actionInFlight.current = true;
    setBusy(true);
    setError(undefined);
    try {
      await reportSubmittedTransaction(intentId, unreportedTxHash);
      await query.refetch();
    } catch (reportError) {
      setError(
        apiErrorMessage(
          reportError,
          "The transaction hash still could not be recorded. Do not submit again; retry status recording.",
        ),
      );
      await query.refetch();
    } finally {
      actionInFlight.current = false;
      setBusy(false);
    }
  }

  return {
    query,
    intent,
    address,
    connectors,
    disconnectWallet,
    busy,
    connectingUid,
    error,
    walletMismatch,
    walletReady,
    submissionRecoveryLoaded,
    unreportedTxHash,
    signAndSubmit,
    approveAndSign,
    connectForIntent,
    rejectAction,
    retrySubmissionReport,
  };
}

function typedDataRelayProvider(value: string | undefined): "uniswapx" {
  if (value === "uniswapx") return value;
  throw new WalletInteractionError("The approved action does not specify a supported signed-order relay.");
}

function walletActionErrorMessage(error: unknown, fallback: string): string {
  return error instanceof WalletInteractionError ? error.message : apiErrorMessage(error, fallback);
}

export function shortAddress(value: string): string {
  return `${value.slice(0, 6)}…${value.slice(-4)}`;
}
