import { buildMeshOpenApiDocument, meshJsonResponse, meshOptionsResponse } from "@/lib/mesh-catalog";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/mesh/openapi.json — OpenAPI 3.1 discovery document for Mesh (free, unauthenticated). */
export function GET() {
  return meshJsonResponse(buildMeshOpenApiDocument());
}

export function OPTIONS() {
  return meshOptionsResponse();
}
