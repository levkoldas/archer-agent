import type { ReadMemo } from "@robinhood-agent/cache";
import type {
  AnalysisInput,
  AnalysisHandle,
  AnalysisSummary,
  AnalysisSnapshot,
  AnalysisSectionRequest,
  AnalysisSectionPage,
  AnalysisModule,
  AnalysisTarget,
  AnalysisAnchor,
  AnalysisMetric,
  AnalysisRow,
  AnalysisEvidence,
} from "@robinhood-agent/shared";

export interface AnalysisRepository {
  request(
    workspaceId: string,
    input: AnalysisInput,
    idempotencyKey: string,
    configFingerprint: string,
    supersedesAnalysisId?: string,
  ): Promise<AnalysisHandle>;
  summary(workspaceId: string, analysisId: string, revision?: number): Promise<AnalysisSummary>;
  snapshot(workspaceId: string, analysisId: string, revision: number): Promise<{
    report: AnalysisSnapshot;
    dataValidity: AnalysisSummary["dataValidity"];
  }>;
  cancel(workspaceId: string, analysisId: string): Promise<void>;
  remove(workspaceId: string, analysisId: string): Promise<void>;
}
export interface AnalysisCollectorContext {
  readMemo: ReadMemo;
  cutoff: string;
  input: AnalysisInput;
  target: AnalysisTarget;
  anchor: AnalysisAnchor | null;
  signal: AbortSignal;
  priorMetrics: AnalysisMetric[];
  priorRows: AnalysisRow[];
  /** Parsed by the provider boundary; one immutable configuration snapshot per run. */
  sourceRegistry?: unknown;
  checkpoint?: (read: () => AnalysisCollectorResult) => void;
}
export interface AnalysisCollectorResult {
  moduleId: AnalysisModule;
  metrics: AnalysisMetric[];
  evidence: AnalysisEvidence[];
  rows: AnalysisRow[];
  target?: AnalysisTarget;
  anchor?: AnalysisAnchor | null;
}
export interface AnalysisCollector {
  moduleId: AnalysisModule;
  collect(context: AnalysisCollectorContext): Promise<AnalysisCollectorResult>;
}
export interface TokenAnalysisGateway {
  request(input: AnalysisInput, toolCallId: string): Promise<AnalysisSummary>;
  get(input: { analysisId: string; revision?: number }): Promise<AnalysisSummary>;
  section(input: AnalysisSectionRequest): Promise<AnalysisSectionPage>;
}
