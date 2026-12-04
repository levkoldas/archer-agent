import { z } from "zod";
import { getAddress } from "viem";
import { robinhoodChainNetwork } from "@robinhood-agent/robinhood-chain";
import {
  createSmartAccountClient,
  prepareUserOperation,
  resolveSmartAccountSigner,
  smartAccountCapabilities,
} from "@robinhood-agent/chain-service";
import { apiError } from "@/lib/api-errors";
import { requireSession } from "@/lib/session";

const bodySchema = z.object({
  account: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
  calls: z
    .array(
      z.object({
        to: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
        value: z.string().optional(),
        data: z.string().regex(/^0x[0-9a-fA-F]*$/).optional(),
      }),
    )
    .min(1),
  executionAccountId: z.string().uuid().optional(),
});
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/chain/smart-account/prepare — smart-account preparation (§8.1).
 * Requires operator-configured Alchemy infrastructure AND an operator-provided
 * signer for the execution account. When either is missing the route reports
 * the capability state instead of fabricating execution.
 */
export async function POST(request: Request) {
  try {
    const session = await requireSession(request);
    const input = bodySchema.parse(await request.json());
    const network = robinhoodChainNetwork();
    const capabilities = smartAccountCapabilities(network);
    if (!capabilities.supported) {
      return Response.json(
        { prepared: false, capabilities, reason: capabilities.reason ?? "smart accounts not configured" },
        { headers: { "cache-control": "no-store" } },
      );
    }
    const signer = await resolveSmartAccountSigner(
      session.user.id,
      input.executionAccountId ?? input.account,
    );
    if (!signer) {
      return Response.json(
        {
          prepared: false,
          capabilities,
          reason: "No smart-account signer is available for this execution account",
          note: "Register an operator-managed signer (SmartAccountSignerProvider) for prepared-call execution.",
        },
        { headers: { "cache-control": "no-store" } },
      );
    }
    const client = createSmartAccountClient(network, signer);
    const prepared = await prepareUserOperation(
      network,
      client,
      getAddress(input.account),
      input.calls.map((call) => ({
        to: getAddress(call.to),
        value: call.value ? BigInt(call.value) : 0n,
        data: (call.data ?? "0x") as `0x${string}`,
      })),
    );
    return Response.json(
      {
        prepared: true,
        capabilities,
        requestPayload: prepared.requestPayload,
        note: "Prepared calls are ready for signing/submission with the resolved signer.",
      },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (error) {
    return apiError(error);
  }
}
