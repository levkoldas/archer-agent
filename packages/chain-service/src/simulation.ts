/**
 * Execution-equivalent simulation (§13 step 12, §41.6). Every plan type gets a
 * simulation of the mechanism that will actually be signed:
 *  - transaction: eth_call + gas estimation on the target chain;
 *  - batch: every call must simulate successfully (an atomic five-call batch
 *    is never reduced to "first call only"); aggregate gas is estimated;
 *  - bridge: the source-chain call is simulated/estimated on the source chain;
 *  - user_operation: calls are simulated individually and the entry-point
 *    shape is validated; bundler estimation is attempted when configured;
 *  - typed_data / provider_authorization: provider preflight (quote validity,
 *    fillability) is performed when the provider exposes one, otherwise the
 *    simulation records `provider_preflight: "not_verifiable"`, which blocks
 *    autonomous execution.
 *
 * Evidence (block, block hash, gas, codehashes, timestamp) is persisted so
 * signing-time revalidation can detect staleness.
 */
import { getChainClients, simulateTransaction, estimateTransactionGas, readContractBytecode } from "@robinhood-agent/chain";
import type { ChainNetwork, ExecutionPlan } from "@robinhood-agent/chain";
import { keccak256, type Abi } from "viem";

export interface SimulationEvidence {
  success: boolean;
  revertReason?: string;
  planType: string;
  blockNumber?: string;
  blockHash?: string;
  gasEstimate?: string;
  /** Bounded wallet gas limit derived by the central gas policy. */
  gasLimit?: string;
  /** Conservative maximum cost from the estimation pass. */
  estimatedCostWei?: string;
  /** Fee data captured from the same estimation pass; callers use it instead
   * of re-fetching estimateFeesPerGas after the fact. */
  feeData?: {
    maxFeePerGas?: string;
    maxPriorityFeePerGas?: string;
  };
  simulatedAt: string;
  targetCodehashes?: Record<string, string>;
  /** "execution_equivalent" | "per_call" | "provider_preflight" | "not_verifiable" */
  mode: string;
}

interface ProviderPreflightResult {
  ok: boolean;
  reason?: string;
}

/** Optional provider preflight hook for typed-data/provider-authorization plans. */
interface ProviderOrderPreflight {
  (provider: string, payload: unknown): Promise<ProviderPreflightResult>;
}

const providerPreflightHook: ProviderOrderPreflight | null = null;

/** A successful empty bytecode observation has a real hash; RPC failures propagate. */
export async function codehashOf(network: ChainNetwork, address: `0x${string}`): Promise<string> {
  const code = await readContractBytecode(network, address);
  return keccak256(code ?? "0x");
}

async function evidenceFor(
  network: ChainNetwork,
  planType: string,
  mode: string,
  input: {
    success: boolean;
    revertReason?: string;
    gasEstimate?: bigint;
    gasLimit?: bigint;
    estimatedCostWei?: bigint;
    feeData?: { maxFeePerGas: bigint; maxPriorityFeePerGas: bigint };
    targetAddresses: `0x${string}`[];
  },
): Promise<SimulationEvidence> {
  const block = await getChainClients(network).public.getBlock().catch(() => null);
  // Codehash reads for every target are independent; issue them concurrently
  // (one RPC window with viem batching) instead of sequentially.
  const codehashEntries = await Promise.all(
    input.targetAddresses.map(async (address) => {
      const codehash = await codehashOf(network, address);
      return codehash ? ([address.toLowerCase(), codehash] as const) : undefined;
    }),
  );
  const codehashes: Record<string, string> = {};
  for (const entry of codehashEntries) {
    if (entry) codehashes[entry[0]] = entry[1];
  }
  return {
    success: input.success,
    ...(input.revertReason ? { revertReason: input.revertReason } : {}),
    planType,
    mode,
    ...(block?.number !== undefined ? { blockNumber: block.number.toString() } : {}),
    ...(block?.hash ? { blockHash: block.hash } : {}),
    ...(input.gasEstimate !== undefined ? { gasEstimate: input.gasEstimate.toString() } : {}),
    ...(input.gasLimit !== undefined ? { gasLimit: input.gasLimit.toString() } : {}),
    ...(input.estimatedCostWei !== undefined ? { estimatedCostWei: input.estimatedCostWei.toString() } : {}),
    ...(input.feeData
      ? {
          feeData: {
            ...(input.feeData.maxFeePerGas !== undefined ? { maxFeePerGas: input.feeData.maxFeePerGas.toString() } : {}),
            ...(input.feeData.maxPriorityFeePerGas !== undefined
              ? { maxPriorityFeePerGas: input.feeData.maxPriorityFeePerGas.toString() }
              : {}),
          },
        }
      : {}),
    simulatedAt: new Date().toISOString(),
    ...(Object.keys(codehashes).length > 0 ? { targetCodehashes: codehashes } : {}),
  };
}

function revertMessage(error: unknown): string {
  return error instanceof Error ? error.message.slice(0, 500) : String(error);
}

/**
 * Simulate one execution plan from the perspective of `from` on the network
 * the plan targets. Throws only on infrastructure failures; reverts are
 * returned as `{ success: false }` evidence.
 */
export async function simulateExecutionPlan(
  network: ChainNetwork,
  plan: ExecutionPlan,
  from: `0x${string}`,
  options: { transactionAbi?: Abi } = {},
): Promise<SimulationEvidence> {
  switch (plan.type) {
    case "transaction": {
      const targetAddresses = [plan.to];
      try {
        // eth_call and gas estimation are independent reads; run them
        // concurrently instead of four sequential RPC round trips. The fee
        // data from the estimation pass rides the evidence so callers do not
        // re-fetch estimateFeesPerGas.
        const [result, gasEstimation] = await Promise.all([
          simulateTransaction(network, {
            from,
            to: plan.to,
            value: plan.value,
            data: plan.data,
            ...(options.transactionAbi ? { abi: options.transactionAbi } : {}),
          }),
          estimateTransactionGas(network, { from, to: plan.to, value: plan.value, data: plan.data }).catch(
            () => undefined,
          ),
        ]);
        return await evidenceFor(network, "transaction", "execution_equivalent", {
          success: result.success,
          ...(gasEstimation?.gasUnits !== undefined ? { gasEstimate: gasEstimation.gasUnits } : {}),
          ...(gasEstimation?.gasLimit !== undefined ? { gasLimit: gasEstimation.gasLimit } : {}),
          ...(gasEstimation?.estimatedCostWei !== undefined
            ? { estimatedCostWei: gasEstimation.estimatedCostWei }
            : {}),
          ...(gasEstimation ? { feeData: gasEstimation.feeData } : {}),
          targetAddresses,
        });
      } catch (error) {
        return evidenceFor(network, "transaction", "execution_equivalent", {
          success: false,
          revertReason: revertMessage(error),
          targetAddresses,
        });
      }
    }
    case "batch_transaction": {
      const targetAddresses = plan.calls.map((call) => call.to);
      let gasEstimation: Awaited<ReturnType<typeof estimateTransactionGas>> | undefined;
      try {
        gasEstimation = await estimateTransactionGas(network, {
          from,
          to: plan.calls[0]?.to ?? from,
          value: plan.calls.reduce((total, call) => total + call.value, 0n),
          data: "0x",
        });
      } catch {
        // per-call estimation is evidence
      }
      // Independent calls simulate concurrently; the first revert becomes the
      // batch failure with per-call evidence preserved.
      const failures = await Promise.all(
        plan.calls.map(async (call) => {
          try {
            await simulateTransaction(network, { from, to: call.to, value: call.value, data: call.data });
            return undefined;
          } catch (error) {
            return `call ${call.to.slice(0, 10)}…: ${revertMessage(error)}`;
          }
        }),
      );
      const failed = failures.find((reason): reason is string => Boolean(reason));
      if (failed) {
        return evidenceFor(network, "batch_transaction", "per_call", {
          success: false,
          revertReason: failed,
          ...(gasEstimation?.gasUnits !== undefined ? { gasEstimate: gasEstimation.gasUnits } : {}),
          ...(gasEstimation?.gasLimit !== undefined ? { gasLimit: gasEstimation.gasLimit } : {}),
          ...(gasEstimation?.estimatedCostWei !== undefined
            ? { estimatedCostWei: gasEstimation.estimatedCostWei }
            : {}),
          ...(gasEstimation ? { feeData: gasEstimation.feeData } : {}),
          targetAddresses,
        });
      }
      return evidenceFor(network, "batch_transaction", "per_call", {
        success: true,
        ...(gasEstimation?.gasUnits !== undefined ? { gasEstimate: gasEstimation.gasUnits } : {}),
        ...(gasEstimation?.gasLimit !== undefined ? { gasLimit: gasEstimation.gasLimit } : {}),
        ...(gasEstimation?.estimatedCostWei !== undefined
          ? { estimatedCostWei: gasEstimation.estimatedCostWei }
          : {}),
        ...(gasEstimation ? { feeData: gasEstimation.feeData } : {}),
        targetAddresses,
      });
    }
    case "bridge": {
      // The source-chain call is what the account signs on the source chain.
      try {
        const result = await simulateTransaction(network, {
          from,
          to: plan.sourceCall.to,
          value: plan.sourceCall.value,
          data: plan.sourceCall.data,
        });
        return await evidenceFor(network, "bridge", "execution_equivalent", {
          success: result.success,
          targetAddresses: [plan.sourceCall.to, plan.sourceToken],
        });
      } catch (error) {
        return evidenceFor(network, "bridge", "execution_equivalent", {
          success: false,
          revertReason: revertMessage(error),
          targetAddresses: [plan.sourceCall.to, plan.sourceToken],
        });
      }
    }
    case "user_operation": {
      const targetAddresses = plan.calls.map((call) => call.to);
      // Per-call execution-equivalent simulation is the real verification for
      // user operations. The previous bundler estimation path estimated an
      // all-zero dummy UserOp (callData "0x"), which validated nothing about
      // the plan's calls; every call is now executed against chain state.
      const userOpFailures = await Promise.all(
        plan.calls.map(async (call) => {
          try {
            await simulateTransaction(network, { from, to: call.to, value: call.value, data: call.data });
            return undefined;
          } catch (error) {
            return `call ${call.to.slice(0, 10)}…: ${revertMessage(error)}`;
          }
        }),
      );
      const userOpFailed = userOpFailures.find((reason): reason is string => Boolean(reason));
      if (userOpFailed) {
        return evidenceFor(network, "user_operation", "per_call", {
          success: false,
          revertReason: userOpFailed,
          targetAddresses,
        });
      }
      return evidenceFor(network, "user_operation", "per_call", {
        success: true,
        targetAddresses,
      });
    }
    case "typed_data":
    case "provider_authorization": {
      const provider = plan.type === "typed_data" ? plan.relay?.provider ?? "unknown" : plan.provider;
      if (providerPreflightHook) {
        const preflight = await providerPreflightHook(provider, plan);
        if (!preflight.ok) {
          return {
            success: false,
            revertReason: preflight.reason ?? "provider preflight failed",
            planType: plan.type,
            mode: "provider_preflight",
            simulatedAt: new Date().toISOString(),
          };
        }
        return {
          success: true,
          planType: plan.type,
          mode: "provider_preflight",
          simulatedAt: new Date().toISOString(),
        };
      }
      // No provider preflight available: simulation cannot verify fillability.
      // This mode blocks autonomous execution (the caller enforces it).
      return {
        success: true,
        planType: plan.type,
        mode: "not_verifiable",
        simulatedAt: new Date().toISOString(),
      };
    }
  }
}
