import { chainPolicyUpdateSchema, currentChainPolicy, updateChainPolicy } from "@robinhood-agent/chain-service";
import { apiError } from "@/lib/api-errors";
import { requireSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/settings/chain-policy — the user's chain policy (§16). */
export async function GET(request: Request) {
  try {
    const session = await requireSession(request);
    const policy = await currentChainPolicy(session.user.id);
    return Response.json({ policy }, { headers: { "cache-control": "private, no-store" } });
  } catch (error) {
    return apiError(error);
  }
}

/** POST /api/settings/chain-policy — update chain policy (version bump). */
export async function POST(request: Request) {
  try {
    const session = await requireSession(request);
    const input = chainPolicyUpdateSchema.parse(await request.json());
    const policy = await updateChainPolicy(session.user.id, input);
    return Response.json({ policy }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return apiError(error);
  }
}
