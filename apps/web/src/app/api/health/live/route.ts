export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Minimal machine-readable liveness probe. */
export function GET() {
  return Response.json({ status: "ok" }, { headers: { "cache-control": "no-store" } });
}
