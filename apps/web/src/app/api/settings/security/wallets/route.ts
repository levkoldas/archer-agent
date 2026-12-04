import { apiError } from "@/lib/api-errors";
import { requireSession } from "@/lib/session";
import { userAuthenticationMethods } from "@/lib/wallet-security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const session = await requireSession(request);
    const methods = await userAuthenticationMethods(session.user.id);
    return Response.json(
      {
        wallets: methods.wallets,
        hasCredential: methods.hasCredential,
        hasPasskey: methods.hasPasskey,
      },
      { headers: { "cache-control": "private, no-store" } },
    );
  } catch (error) {
    return apiError(error);
  }
}
