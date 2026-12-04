import { z } from "zod";
import { getUserPreferences, updateLayoutPreferences } from "@robinhood-agent/db";
import { apiError } from "@/lib/api-errors";
import { requireSession } from "@/lib/session";

const putSchema = z.object({
  layout: z.record(z.string().min(1).max(64), z.number().int().min(100).max(2000)),
});
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const session = await requireSession(request);
    const preferences = await getUserPreferences(session.user.id);
    return Response.json(
      {
        timezone: preferences.timezone,
        currencyDisplay: preferences.currencyDisplay,
        appearance: preferences.appearance,
        layout: preferences.layoutPreferences,
      },
      { headers: { "cache-control": "private, no-store" } },
    );
  } catch (error) {
    return apiError(error);
  }
}

export async function PUT(request: Request) {
  try {
    const session = await requireSession(request);
    const input = putSchema.parse(await request.json());
    await updateLayoutPreferences(session.user.id, input.layout);
    return Response.json({ updated: true }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return apiError(error);
  }
}
