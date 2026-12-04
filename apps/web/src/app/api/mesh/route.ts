import { buildMeshIndex, meshJsonResponse, meshOptionsResponse } from "@/lib/mesh-catalog";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/mesh — public Mesh IBAM index (free, unauthenticated). */
export function GET() {
  return meshJsonResponse(buildMeshIndex());
}

export function OPTIONS() {
  return meshOptionsResponse();
}
