import { apiError } from "@/lib/api-errors";
import { researchFilingParamsSchema } from "@/lib/equity-research-api";
import { equityResearchReads, researchPublicResponse } from "@/lib/equity-research";
import { requireSession } from "@/lib/session";

export const runtime = "nodejs";

export async function GET(request: Request, context: { params: Promise<{ securityId: string; accession: string }> }) {
  try {
    await requireSession(request);
    const { securityId, accession } = researchFilingParamsSchema.parse(await context.params);
    const envelope = await equityResearchReads.filing(securityId, accession);
    // The JSON API serves filing metadata + section anchors only; the full
    // sanitized document text is multi-MB and is rendered server-side by the
    // filing viewer, never shipped to the client as JSON.
    const trimmed = {
      ...envelope,
      data: {
        ...envelope.data,
        documents: envelope.data.documents.map((document) => ({
          id: document.id,
          filingId: document.filingId,
          sequence: document.sequence,
          filename: document.filename,
          documentType: document.documentType,
          description: document.description,
          sourceUrl: document.sourceUrl,
          mimeType: document.mimeType,
          extractionStatus: document.extractionStatus,
          retrievedAt: document.retrievedAt,
          anchors: document.anchors,
          anchorsTruncated: document.anchorsTruncated,
        })),
      },
    };
    return researchPublicResponse(
      request,
      trimmed,
      envelope.data.filing.contentState === "queued"
        ? { status: 202, headers: { "cache-control": "private, no-store", "retry-after": "15" } }
        : {},
    );
  } catch (error) {
    return apiError(error, { route: "/api/equity-research/securities/:securityId/filings/:accession" });
  }
}
