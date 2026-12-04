import { buildMeshCatalog, meshJsonResponse, meshOptionsResponse } from "@/lib/mesh-catalog";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/mesh/capabilities — public catalog of what Archer can do (free, unauthenticated). */
export function GET() {
  return meshJsonResponse(buildMeshCatalog());
}

export function OPTIONS() {
  return meshOptionsResponse();
}
