import { z } from "zod";
import { getAddress } from "viem";
import { simulateTransaction } from "@robinhood-agent/chain";
import { robinhoodChainNetwork } from "@robinhood-agent/robinhood-chain";
import { apiError } from "@/lib/api-errors";
import { requireSession } from "@/lib/session";

const simulateSchema = z.object({
  from: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
  to: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
  value: z.string().optional(),
  data: z.string().regex(/^0x[0-9a-fA-F]*$/).optional(),
  abi: z.array(z.unknown()).optional(),
  functionName: z.string().optional(),
  args: z.array(z.unknown()).optional(),
});
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/chain/contracts/simulate — arbitrary explicit contract simulation
 * (§9.1). Deterministic; never a submission.
 */
export async function POST(request: Request) {
  try {
    await requireSession(request);
    const input = simulateSchema.parse(await request.json());
    const network = robinhoodChainNetwork();
    const result = await simulateTransaction(network, {
      from: getAddress(input.from),
      to: getAddress(input.to),
      ...(input.value ? { value: BigInt(input.value) } : {}),
      ...(input.data ? { data: input.data as `0x${string}` } : {}),
      ...(input.abi ? { abi: input.abi as never } : {}),
      ...(input.functionName ? { functionName: input.functionName } : {}),
      ...(input.args ? { args: input.args } : {}),
    });
    return Response.json(result, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return apiError(error);
  }
}
