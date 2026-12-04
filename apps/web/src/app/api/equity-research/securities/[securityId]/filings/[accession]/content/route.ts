import { EquityResearchError, filingContentPolicyAllows } from "@robinhood-agent/equity-research";
import { equityResearchFilingFetchJobSchema, equityResearchJobIds, getQueue, jobNames, queueNames } from "@robinhood-agent/queue";
import { apiError } from "@/lib/api-errors";
import { researchFilingParamsSchema } from "@/lib/equity-research-api";
import { equityResearchRepository, researchPrivateResponse } from "@/lib/equity-research";
import { consumeOrThrow, equityResearchDocumentRequestLimiter } from "@/lib/rate-limit";
import { requireSession } from "@/lib/session";

export const runtime = "nodejs";

type FilingRequestState = {
  status: "metadata_only" | "queued" | "available" | "failed" | "too_large" | "paused" | "unavailable";
  jobId?: string;
};

function filingStatusResponse(filingId: string, state: FilingRequestState, accepted = false): Response {
  return researchPrivateResponse(
    { accepted, filingId, ...state },
    state.status === "queued" ? { status: 202, headers: { "retry-after": "15" } } : {},
  );
}

async function filingJobStatus(filingId: string, jobId: string): Promise<FilingRequestState | null> {
  if (jobId.length > 240 || !jobId.startsWith(equityResearchJobIds.filingFetch(filingId, ""))) return null;
  const queue = getQueue(queueNames.equityResearch);
  const job = await queue.getJob(jobId);
  const payload = equityResearchFilingFetchJobSchema.safeParse(job?.data);
  if (!job || job.name !== jobNames.equityResearchFilingFetch || !payload.success || payload.data.filingId !== filingId) return null;
  const state = await job.getState();
  if (state === "unknown") return null;
  if (state === "failed") return { status: "failed" };
  if (state !== "completed") return { status: "queued", jobId };

  const filing = await equityResearchRepository.getFilingById(filingId);
  if (filing && filing.contentState !== "metadata_only") return { status: filing.contentState };
  const result: unknown = (await queue.getJob(jobId))?.returnvalue;
  if (result && typeof result === "object") {
    if ("retryJobId" in result && typeof result.retryJobId === "string") {
      return { status: "queued", jobId: result.retryJobId };
    }
    if ("skipped" in result && result.skipped === "provider_paused") return { status: "paused" };
  }
  return { status: "unavailable" };
}

export async function GET(request: Request, context: { params: Promise<{ securityId: string; accession: string }> }) {
  try {
    await requireSession(request);
    const { securityId, accession } = researchFilingParamsSchema.parse(await context.params);
    const filing = await equityResearchRepository.getFilingMetadata(securityId, accession);
    if (!filing) throw new EquityResearchError("data_not_ingested", "The requested filing is not indexed");
    if (filing.contentState !== "metadata_only") return filingStatusResponse(filing.id, { status: filing.contentState });
    const jobId = new URL(request.url).searchParams.get("jobId");
    const state = jobId ? await filingJobStatus(filing.id, jobId) : null;
    return filingStatusResponse(filing.id, state ?? { status: "metadata_only" });
  } catch (error) {
    return apiError(error, { route: "/api/equity-research/securities/:securityId/filings/:accession/content" });
  }
}

/** Explicit metadata-to-content boundary for older eligible filings. The
 * request validates a locally stored stable filing, enqueues bounded worker
 * work, and performs no SEC call in the interactive web process. */
export async function POST(request: Request, context: { params: Promise<{ securityId: string; accession: string }> }) {
  try {
    const session = await requireSession(request);
    const { securityId, accession } = researchFilingParamsSchema.parse(await context.params);
    const filing = await equityResearchRepository.getFilingMetadata(securityId, accession);
    if (!filing) throw new EquityResearchError("data_not_ingested", "The requested filing is not indexed");
    if (!filingContentPolicyAllows(filing.form, filing.items)) {
      throw new EquityResearchError("coverage_unsupported", "Document content is not supported for this filing form");
    }
    if (filing.contentState === "available" || filing.contentState === "queued") {
      return filingStatusResponse(filing.id, { status: filing.contentState });
    }
    if (filing.contentState === "too_large") {
      throw new EquityResearchError("document_too_large", "The filing exceeded the configured extraction limit");
    }
    if (filing.contentState === "failed") {
      throw new EquityResearchError(
        "coverage_unsupported",
        "This filing has a terminal extraction failure and requires operator review",
      );
    }
    if (await equityResearchRepository.isProviderPaused("sec")) {
      throw new EquityResearchError("provider_unavailable", "SEC ingestion is paused by an operator");
    }
    const requestBucket = new Date().toISOString().slice(0, 13);
    const queue = getQueue(queueNames.equityResearch);
    const jobId = equityResearchJobIds.filingFetch(filing.id, `on-demand-v1-${requestBucket}`);
    const existing = await filingJobStatus(filing.id, jobId);
    if (existing?.status === "available" || existing?.status === "queued") return filingStatusResponse(filing.id, existing);
    if (existing?.status === "too_large") {
      throw new EquityResearchError("document_too_large", "The filing exceeded the configured extraction limit");
    }
    if (existing) {
      throw new EquityResearchError(
        "provider_unavailable",
        existing.status === "paused"
          ? "SEC ingestion was paused when this request ran. Retry in a later request window."
          : "The previous filing content request did not complete. Contact an operator if the issue persists.",
      );
    }
    await consumeOrThrow(equityResearchDocumentRequestLimiter, session.user.id);
    await queue.add(
      jobNames.equityResearchFilingFetch,
      { filingId: filing.id },
      {
        jobId,
        attempts: 4,
        backoff: { type: "equity-research" },
        removeOnComplete: { age: 86_400, count: 5_000 },
        removeOnFail: { age: 1_209_600, count: 10_000 },
      },
    );
    return filingStatusResponse(filing.id, { status: "queued", jobId }, true);
  } catch (error) {
    return apiError(error, { route: "/api/equity-research/securities/:securityId/filings/:accession/content" });
  }
}
