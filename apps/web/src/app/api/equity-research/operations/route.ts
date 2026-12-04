import { getQueue, jobNames, queueNames, equityResearchJobIds } from "@robinhood-agent/queue";
import { NORMALIZER_VERSION } from "@robinhood-agent/equity-research";
import { Conflict, NotFound, equityOperationsActionSchema } from "@robinhood-agent/shared";
import { apiError } from "@/lib/api-errors";
import { parseResearchJson } from "@/lib/equity-research-api";
import {
  equityResearchRepository,
  getEquityResearchOperationsSnapshot,
  requireEquityResearchAdmin,
  researchPrivateResponse,
} from "@/lib/equity-research";
import { requireSession } from "@/lib/session";

export const runtime = "nodejs";
const retainedJobOptions = {
  attempts: 5,
  backoff: { type: "equity-research" as const },
  removeOnComplete: { age: 86_400, count: 2_000 },
  removeOnFail: { age: 1_209_600, count: 5_000 },
};

export async function GET(request: Request) {
  try {
    const session = await requireSession(request);
    requireEquityResearchAdmin(session.user.id);
    return researchPrivateResponse(await getEquityResearchOperationsSnapshot());
  } catch (error) {
    return apiError(error, { route: "/api/equity-research/operations" });
  }
}

export async function POST(request: Request) {
  try {
    const session = await requireSession(request);
    requireEquityResearchAdmin(session.user.id);
    const input = await parseResearchJson(request, equityOperationsActionSchema);
    const queue = getQueue(queueNames.equityResearch);
    const briefQueue = getQueue(queueNames.equityResearchBriefs);
    const nonce = `ops-${Date.now()}`;
    switch (input.action) {
      case "requeue_identity":
        await queue.add(
          jobNames.equityResearchIdentityResolve,
          { linkId: input.linkId },
          {
            ...retainedJobOptions,
            jobId: equityResearchJobIds.identityResolve(input.linkId, nonce),
          },
        );
        break;
      case "rebuild_security":
        await queue.add(
          jobNames.equityResearchMetricsRebuild,
          { securityId: input.securityId },
          {
            ...retainedJobOptions,
            jobId: equityResearchJobIds.metrics(input.securityId, nonce),
          },
        );
        break;
      case "rebuild_issuer": {
        const target = await equityResearchRepository.getIssuerSyncTarget(input.issuerId);
        if (!target) throw new NotFound("Equity Research issuer was not found");
        const companyFacts = await equityResearchRepository.getSyncState("sec", "company_facts", input.issuerId);
        if (companyFacts?.contentHash) {
          await queue.add(
            jobNames.equityResearchNormalize,
            {
              issuerId: input.issuerId,
              sourcePayloadHash: companyFacts.contentHash,
            },
            {
              ...retainedJobOptions,
              jobId: equityResearchJobIds.normalize(
                input.issuerId,
                `${companyFacts.contentHash}-${NORMALIZER_VERSION}-${nonce}`,
              ),
            },
          );
        } else {
          await Promise.all(
            target.securityIds.map((securityId) =>
              queue.add(
                jobNames.equityResearchMetricsRebuild,
                { securityId },
                {
                  ...retainedJobOptions,
                  jobId: equityResearchJobIds.metrics(securityId, nonce),
                },
              ),
            ),
          );
        }
        break;
      }
      case "sync_issuer":
        // This is the explicit operator requeue boundary for terminal parser,
        // policy, and historical-shard failures. Normal schedulers never clear
        // these states or blindly retry them.
        await equityResearchRepository.resetIssuerSyncFailures(input.issuerId);
        await Promise.all([
          queue.add(
            jobNames.equityResearchSecSubmissionsSync,
            { issuerId: input.issuerId },
            {
              ...retainedJobOptions,
              jobId: equityResearchJobIds.submissions(input.issuerId, nonce),
            },
          ),
          queue.add(
            jobNames.equityResearchSecCompanyFactsSync,
            { issuerId: input.issuerId },
            {
              ...retainedJobOptions,
              jobId: equityResearchJobIds.companyFacts(input.issuerId, nonce),
            },
          ),
        ]);
        break;
      case "retry_failed_job": {
        const ingestionJob = await queue.getJob(input.jobId);
        const failedJob = ingestionJob ?? (await briefQueue.getJob(input.jobId));
        if (!failedJob) throw new NotFound("Equity Research job not found");
        if (!(await failedJob.isFailed())) throw new Conflict("Only failed Equity Research jobs can be retried");
        await failedJob.retry("failed", { resetAttemptsMade: true });
        break;
      }
      case "pause_provider":
        await equityResearchRepository.setProviderPaused(
          input.provider,
          input.pausedUntil ? new Date(input.pausedUntil) : null,
        );
        break;
    }
    return researchPrivateResponse({ accepted: true, action: input.action }, { status: 202 });
  } catch (error) {
    return apiError(error, { route: "/api/equity-research/operations" });
  }
}
