import { z } from "zod";
import {
  createChainActionIntentFromProposal,
  listChainActionActivity,
  prepareChainAction,
  resolveExecutionCapability,
} from "@robinhood-agent/chain-service";
import { robinhoodChainNetwork } from "@robinhood-agent/robinhood-chain";
import { apiError } from "@/lib/api-errors";
import { requireSession } from "@/lib/session";

const actionSchema = z.object({
  chainId: z.number().int(),
  actionClass: z.enum([
    "transfer",
    "swap",
    "token_approval",
    "bridge",
    "liquidity",
    "lending",
    "borrowing",
    "perpetuals",
    "contract_call",
    "contract_deployment",
    "token_launch",
  ]),
  kind: z.string().min(1),
  /** Opaque server-produced proposal id. The browser never transports
   * calldata, routes, or raw execution plans (§23). */
  proposalId: z.string().uuid(),
  slippageBps: z.number().int().min(0).max(10_000).optional(),
  clientIdempotencyKey: z.string().optional(),
});
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/chain/actions — the user's chain action activity (§39.6). */
export async function GET(request: Request) {
  try {
    const session = await requireSession(request);
    const url = new URL(request.url);
    const limit = Math.min(Math.max(Number(url.searchParams.get("limit") ?? 50), 1), 250);
    const rows = await listChainActionActivity(session.user.id, limit);
    return Response.json(
      { actions: rows.map((row) => ({ id: row.id, kind: row.kind, actionClass: row.actionClass, status: row.status, txHash: row.txHash, createdAt: row.createdAt })) },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (error) {
    return apiError(error);
  }
}

/**
 * POST /api/chain/actions — create an application-owned chain action intent
 * from an opaque server-generated proposal id, then run the full preparation
 * pipeline (simulation → policy → digest). The browser supplies ONLY the
 * proposal id plus safe request metadata; the execution account is resolved
 * server-side from the authenticated user's linked wallet records and must
 * match the wallet the proposal was built for (§24). A client-supplied
 * address, calldata, or raw transaction plan is never accepted as executable
 * material. Never submits anything.
 */
export async function POST(request: Request) {
  try {
    const session = await requireSession(request);
    const input = actionSchema.parse(await request.json());
    const network = robinhoodChainNetwork();
    if (input.chainId !== network.id) {
      return apiError(new Error("This action must target Robinhood Chain."));
    }

    // Server-side execution-account resolution by authenticated user + chain.
    const capability = await resolveExecutionCapability(session.user.id, network.id);
    const executionAccountAddress = capability.walletAddress;
    if (!executionAccountAddress) {
      return apiError(new Error("No linked execution wallet is available for this account."));
    }

    const intent = await createChainActionIntentFromProposal(session.user.id, input.proposalId, {
      chainId: network.id,
      ...(capability.executionAccountId ? { executionAccountId: capability.executionAccountId } : {}),
      actionClass: input.actionClass,
      kind: input.kind,
      executionAccountAddress,
      ...(input.clientIdempotencyKey ? { clientIdempotencyKey: input.clientIdempotencyKey } : {}),
      source: "direct_ui",
    });
    const prepared = await prepareChainAction(session.user.id, intent.id, {
      network,
      executionAccountAddress,
      ...(input.slippageBps !== undefined ? { slippageBps: input.slippageBps } : {}),
    });

    return Response.json(
      {
        id: prepared.intent.id,
        status: prepared.status,
        kind: prepared.intent.kind,
        digest: prepared.digest ?? null,
        denial: prepared.denial ?? null,
        expiresAt: prepared.intent.approvalExpiresAt?.toISOString() ?? null,
        message:
          prepared.status === "awaiting_approval"
            ? "The chain action is ready for your approval. Nothing has been submitted."
            : prepared.status === "approved"
              ? "The chain action is approved within your saved limits."
              : "The chain action could not be prepared.",
      },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (error) {
    return apiError(error);
  }
}
