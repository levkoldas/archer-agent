import { UnrecoverableError, type Job } from "bullmq";
import {
  indexTokenAnalysisRun,
  maintainTokenAnalyses,
  processTokenAnalysisRun,
  reconcileTokenAnalyses,
} from "@robinhood-agent/chain-service";
import { jobNames, tokenAnalysisJobSchema } from "@robinhood-agent/queue";
export async function processTokenAnalysis(job: Job) {
  switch (job.name) {
    case jobNames.tokenAnalysisCollect:
    case jobNames.tokenAnalysisIndex: {
      const input = tokenAnalysisJobSchema.safeParse(job.data);
      if (!input.success) throw new UnrecoverableError(`Invalid ${job.name} payload; expected a run ID and version`);
      const { runId, expectedVersion } = input.data;
      return job.name === jobNames.tokenAnalysisCollect
        ? processTokenAnalysisRun(runId, expectedVersion)
        : indexTokenAnalysisRun(runId, expectedVersion);
    }
    case jobNames.tokenAnalysisReconcile:
      return reconcileTokenAnalyses();
    case jobNames.tokenAnalysisMaintenance:
      return maintainTokenAnalyses();
    default:
      throw new UnrecoverableError(`Unknown token analysis job: ${job.name}`);
  }
}
