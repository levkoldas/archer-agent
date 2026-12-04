import { z } from "zod";
import { and, desc, eq } from "drizzle-orm";
import { planFromStorage } from "@robinhood-agent/chain";
import { ChainApprovalExpiredError, ChainApprovalMismatchError } from "@robinhood-agent/chain";
import { getChainActionIntent, revalidateBeforeSigning } from "@robinhood-agent/chain-service";
import { NotFound, Conflict, DomainError } from "@robinhood-agent/shared";
import { db, schema } from "@robinhood-agent/db";
import { robinhoodChainNetwork } from "@robinhood-agent/robinhood-chain";
import { toHex } from "viem";
import { apiError } from "@/lib/api-errors";
import { requireSession } from "@/lib/session";

const paramsSchema = z.object({ id: z.uuid() });
const simulationGasSchema = z
  .object({
    gasLimit: z.string().regex(/^\d+$/).optional(),
    feeData: z
      .object({
        maxFeePerGas: z.string().regex(/^\d+$/).optional(),
        maxPriorityFeePerGas: z.string().regex(/^\d+$/).optional(),
      })
      .optional(),
  })
  .passthrough();
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/chain/actions/:id/signing-payload — prepare the exact payload the
 * browser wallet must sign/broadcast (external-wallet mode, §38). The payload
 * is bound to the approved intent's canonical approval digest, and the action
 * is revalidated just-in-time (quote/approval expiry, policy version,
 * eligibility, execution wallet, protocol deployment and fresh simulation)
 * before any payload is returned. A stale quote never reaches the wallet.
 */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireSession(request);
    const { id } = paramsSchema.parse(await context.params);
    let intent = await getChainActionIntent(session.user.id, id);
    if (!intent) throw new NotFound("Chain action was not found");
    if (intent.executionMode === "delegated_session") {
      throw new DomainError("chain_session_unavailable", "Prepare a new action to sign with your wallet.", 409);
    }
    if (intent.executionMode !== "external_wallet") {
      throw new Conflict("This chain action does not use browser-wallet signing");
    }
    if (!["approved", "awaiting_wallet_signature"].includes(intent.status)) {
      throw new Conflict(`Chain action is not ready for signing (${intent.status})`);
    }
    if (!intent.executionAccountId) {
      throw new Conflict("Chain action is not bound to an execution wallet; create a fresh proposal");
    }
    const network = robinhoodChainNetwork();

    // JIT revalidation: quote/approval expiry, policy version, eligibility,
    // live execution wallet, protocol deployment identity, fresh simulation.
    await revalidateBeforeSigning(session.user.id, intent.id, network);

    // Revalidation may refresh gas/fee evidence. Return only that fresh,
    // server-derived gas policy to the wallet; the client never supplies it.
    const refreshedIntent = await getChainActionIntent(session.user.id, intent.id);
    if (
      !refreshedIntent ||
      refreshedIntent.executionMode !== "external_wallet" ||
      !["approved", "awaiting_wallet_signature"].includes(refreshedIntent.status) ||
      refreshedIntent.approvalDigest !== intent.approvalDigest
    ) {
      throw new ChainApprovalMismatchError("The chain action changed during signing-time revalidation.");
    }
    intent = refreshedIntent;
    if (!intent.executionAccountId) {
      throw new ChainApprovalMismatchError("The execution wallet binding changed during revalidation.");
    }

    const approval = (
      await db
        .select({
          boundDigest: schema.chainActionApproval.boundDigest,
          expiresAt: schema.chainActionApproval.expiresAt,
        })
        .from(schema.chainActionApproval)
        .where(
          and(
            eq(schema.chainActionApproval.chainActionIntentId, intent.id),
            eq(schema.chainActionApproval.userId, session.user.id),
            eq(schema.chainActionApproval.status, "approved"),
          ),
        )
        .orderBy(desc(schema.chainActionApproval.createdAt))
        .limit(1)
    )[0];
    // The one canonical invariant: approval.boundDigest === intent.approvalDigest.
    if (!approval || approval.boundDigest !== intent.approvalDigest) {
      throw new ChainApprovalMismatchError();
    }
    if (approval.expiresAt <= new Date()) {
      throw new ChainApprovalExpiredError();
    }
    const executionAccount = (
      await db
        .select({ address: schema.chainExecutionAccount.address })
        .from(schema.chainExecutionAccount)
        .where(
          and(
            eq(schema.chainExecutionAccount.id, intent.executionAccountId),
            eq(schema.chainExecutionAccount.userId, session.user.id),
            eq(schema.chainExecutionAccount.chainId, intent.chainId),
            eq(schema.chainExecutionAccount.mode, "external_wallet"),
            eq(schema.chainExecutionAccount.status, "active"),
          ),
        )
        .limit(1)
    )[0];
    if (!executionAccount) {
      throw new Conflict("The execution wallet for this chain action is no longer available");
    }
    const plan = planFromStorage((intent.normalizedPayload as { plan?: unknown }).plan);
    const simulationResult = simulationGasSchema.safeParse(intent.simulationEvidence);
    const simulation = simulationResult.success ? simulationResult.data : null;
    const gasPolicy = simulation
      ? {
          ...(simulation.gasLimit ? { gas: toHex(BigInt(simulation.gasLimit)) } : {}),
          ...(simulation.feeData?.maxFeePerGas
            ? { maxFeePerGas: toHex(BigInt(simulation.feeData.maxFeePerGas)) }
            : {}),
          ...(simulation.feeData?.maxPriorityFeePerGas
            ? { maxPriorityFeePerGas: toHex(BigInt(simulation.feeData.maxPriorityFeePerGas)) }
            : {}),
        }
      : {};
    const payload =
      plan.type === "transaction"
        ? {
            type: "eth_sendTransaction",
            chainId: plan.chainId,
            from: executionAccount.address,
            to: plan.to,
            value: `0x${plan.value.toString(16)}`,
            data: plan.data,
            ...gasPolicy,
          }
        : plan.type === "bridge"
          ? {
              type: "eth_sendTransaction",
              chainId: plan.chainId,
              from: executionAccount.address,
              to: plan.sourceCall.to,
              value: `0x${plan.sourceCall.value.toString(16)}`,
              data: plan.sourceCall.data,
              ...gasPolicy,
            }
          : plan.type === "typed_data"
            ? {
                type: "eth_signTypedData_v4",
                chainId: plan.chainId,
                from: executionAccount.address,
                domain: plan.domain,
                types: plan.types,
                primaryType: plan.primaryType,
                message: plan.message,
                relay: plan.relay ?? null,
              }
            : plan.type === "provider_authorization"
              ? {
                  type: "provider_authorization",
                  chainId: plan.chainId,
                  provider: plan.provider,
                  authorizationType: plan.authorizationType,
                  signingPayload: plan.signingPayload,
                  expiresAt: plan.expiresAt ?? null,
                }
              : { type: "unsupported", chainId: plan.chainId };
    return Response.json(
      {
        intentId: intent.id,
        chainId: intent.chainId,
        chainName: network.name,
        explorerUrl: network.explorerUrl,
        digest: intent.approvalDigest,
        expiresAt: intent.approvalExpiresAt?.toISOString() ?? null,
        payload,
      },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (error) {
    return apiError(error);
  }
}
