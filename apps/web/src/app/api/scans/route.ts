import { z } from "zod";
import { createScan, getScannerFilterSpecs, getScans, ScanFilterSchema } from "@robinhood-agent/robinhood";
import { apiError, parseApiInput, parseJsonRequest } from "@/lib/api-errors";
import { marketDataLimiter, consumeOrThrow } from "@/lib/rate-limit";
import { requireSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const route = "/api/scans";
const viewSchema = z.enum(["saved", "filter-specs"]);
const createSchema = z.strictObject({
  name: z.string().trim().min(1).max(120),
  filters: z.array(ScanFilterSchema).max(40).optional(),
});

export async function GET(request: Request) {
  try {
    const session = await requireSession(request);
    const view = parseApiInput(viewSchema, new URL(request.url).searchParams.get("view") ?? "saved", {
      code: "validation_failed", source: "scan_view",
    });
    await consumeOrThrow(marketDataLimiter, `scans:${view}:${session.user.id}`);
    const body = view === "saved"
      ? { scans: await getScans(session.user.id) }
      : { filterSpecs: await getScannerFilterSpecs(session.user.id) };
    return Response.json(body, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return apiError(error, { route });
  }
}

export async function POST(request: Request) {
  try {
    const session = await requireSession(request);
    const input = await parseJsonRequest(request, createSchema, { maxBytes: 64_000, source: "scan_create" });
    const scan = await createScan(session.user.id, input);
    return Response.json({ scan }, { status: 201, headers: { "cache-control": "no-store" } });
  } catch (error) {
    return apiError(error, { route });
  }
}
