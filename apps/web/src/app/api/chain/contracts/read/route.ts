import { z } from "zod";
import { getAddress, isAddress } from "viem";
import { readContract } from "@robinhood-agent/chain";
import type { readContractMulti } from "@robinhood-agent/chain";
import { robinhoodChainNetwork } from "@robinhood-agent/robinhood-chain";
import { apiError } from "@/lib/api-errors";
import { requireSession } from "@/lib/session";

const readSchema = z.object({
  address: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
  abi: z.array(z.unknown()).min(1),
  functionName: z.string().min(1),
  args: z.array(z.unknown()).optional(),
  archive: z.boolean().optional(),
});
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/chain/contracts/read — arbitrary ABI-backed contract read (§9.1). */
export async function POST(request: Request) {
  try {
    await requireSession(request);
    const input = readSchema.parse(await request.json());
    const network = robinhoodChainNetwork();
    const result = await readContract(network, {
      address: getAddress(input.address),
      abi: input.abi as never,
      functionName: input.functionName,
      ...(input.args ? { args: input.args } : {}),
      ...(input.archive ? { archive: true } : {}),
    });
    return Response.json({ result: serializeResult(result) }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return apiError(error);
  }
}

function serializeResult(value: unknown): unknown {
  if (typeof value === "bigint") return value.toString();
  if (Array.isArray(value)) return value.map(serializeResult);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, item]) => [key, serializeResult(item)]));
  }
  return value;
}

export { isAddress };
export type { readContractMulti };
