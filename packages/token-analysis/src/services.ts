import { createHmac, timingSafeEqual } from "node:crypto";
import {
  analysisInputSchema,
  analysisSectionModules,
  analysisSectionPageSchema,
  analysisMetricSchema,
  analysisSectionRequestSchema,
  analysisMetricSpec,
  NotFound,
  ValidationFailed,
  type AnalysisInput,
  type AnalysisSectionRequest,
  type AnalysisSnapshot,
  type AnalysisSectionPage,
  type AnalysisMetric,
  type AnalysisRow,
  type AnalysisEvidence,
} from "@robinhood-agent/shared";
import type { AnalysisRepository } from "./ports.js";
import { contentHash } from "./engine.js";

export class AnalysisRequestService {
  constructor(
    private readonly repository: AnalysisRepository,
    private readonly fingerprint: () => Promise<string>,
    private readonly enqueue: (workspaceId: string, analysisId: string) => Promise<void>,
  ) {}
  async request(workspaceId: string, input: AnalysisInput, idempotencyKey: string, supersedesAnalysisId?: string) {
    const handle = await this.repository.request(
      workspaceId,
      analysisInputSchema.parse(input),
      idempotencyKey,
      await this.fingerprint(),
      supersedesAnalysisId,
    );
    if (handle.status === "queued") await this.enqueue(workspaceId, handle.analysisId);
    return handle;
  }
  cancel(workspaceId: string, analysisId: string) {
    return this.repository.cancel(workspaceId, analysisId);
  }
}
export class AnalysisCursorCodec {
  constructor(
    private readonly secret: string,
    private readonly previousSecret?: string,
  ) {}
  encode(scope: unknown, position: string | number): string {
    const body = Buffer.from(JSON.stringify({ scope: contentHash(scope), position })).toString("base64url");
    return `${body}.${createHmac("sha256", this.secret).update(body).digest("base64url")}`;
  }
  decode(scope: unknown, cursor: string): string | number {
    const [body, signature, extra] = cursor.split(".");
    if (!body || !signature || extra) throw new ValidationFailed("Invalid analysis cursor");
    const actual = Buffer.from(signature, "base64url");
    const valid = [this.secret, this.previousSecret]
      .filter((s): s is string => Boolean(s))
      .some((s) => {
        const expected = createHmac("sha256", s).update(body).digest();
        return actual.length === expected.length && timingSafeEqual(actual, expected);
      });
    if (!valid) throw new ValidationFailed("Invalid analysis cursor");
    try {
      const value = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as { scope: string; position: unknown };
      if (value.scope !== contentHash(scope) || !["string", "number"].includes(typeof value.position))
        throw new Error();
      return value.position as string | number;
    } catch {
      throw new ValidationFailed("Cursor does not belong to this report query");
    }
  }
}
type PageEntry =
  | { metric: AnalysisMetric }
  | { row: AnalysisRow }
  | { evidence: AnalysisEvidence }
  | { finding: AnalysisSectionPage["findings"][number] }
  | { comparison: AnalysisSectionPage["comparison"][number] };
export class AnalysisReadService {
  constructor(
    private readonly repository: AnalysisRepository,
    private readonly cursors: AnalysisCursorCodec,
    private readonly evidenceRetentionDays = 90,
  ) {}
  async summary(workspaceId: string, analysisId: string, revision?: number, audience: "ui" | "agent" = "ui") {
    const summary = await this.repository.summary(workspaceId, analysisId, revision);
    if (summary.revision) {
      const { report } = await this.repository.snapshot(workspaceId, analysisId, summary.revision),
        allowed = new Set(
          report.evidence
            .filter((e) => (audience === "agent" ? e.summarizationAllowed : e.displayAllowed))
            .map((e) => e.id),
        );
      summary.headlineMetrics = summary.headlineMetrics.filter((m) => m.evidenceIds.every((id) => allowed.has(id)));
      summary.findings = summary.findings.filter((f) => f.evidenceIds.every((id) => allowed.has(id)));
    }
    return summary;
  }
  async section(
    workspaceId: string,
    value: AnalysisSectionRequest,
    maxBytes = 256 * 1024,
    audience: "ui" | "agent" = "ui",
  ): Promise<AnalysisSectionPage> {
    const input = analysisSectionRequestSchema.parse(value),
      { report, dataValidity } = await this.repository.snapshot(workspaceId, input.analysisId, input.revision);
    const allowed = new Set(
      report.evidence
        .filter((e) => (audience === "agent" ? e.summarizationAllowed : e.displayAllowed))
        .map((e) => e.id),
    );
    report.metrics = report.metrics.map((m) =>
      m.evidenceIds.every((id) => allowed.has(id)) || !("value" in m)
        ? m
        : analysisMetricSchema.parse({ ...m, availability: "unavailable", reasonCode: "license_restricted" }),
    );
    report.rows = report.rows
      .filter((r) => r.kind === "document" || r.evidenceIds.every((id) => allowed.has(id)))
      .map((r) =>
        r.kind === "document" && !r.evidenceIds.every((id) => allowed.has(id)) ? { ...r, excerpt: null } : r,
      );
    report.findings = report.findings.filter((f) => f.evidenceIds.every((id) => allowed.has(id)));
    report.evidence = report.evidence.map((e) => (allowed.has(e.id) ? e : { ...e, excerpt: null }));
    const { cursor, ...query } = input,
      scope = { workspaceId, audience, maxBytes, ...query },
      position = cursor ? this.cursors.decode(scope, cursor) : 0;
    if (typeof position !== "number" || !Number.isSafeInteger(position) || position < 0)
      throw new ValidationFailed("Invalid page position");
    const modules = analysisSectionModules[input.section] ?? [];
    const activityFrom = input.section === "activity" && input.from ? Date.parse(input.from) : -Infinity;
    const activityTo = input.section === "activity" && input.to ? Date.parse(input.to) : Infinity;
    let metrics = report.metrics.filter((m) =>
      input.section === "sources" ? m.moduleId === "context" : modules.includes(m.moduleId),
    );
    let rows = report.rows.filter((r) => {
      if (input.section === "markets") {
        if (input.poolId && "poolId" in r && r.poolId !== input.poolId) return false;
        return input.view === "series"
          ? r.kind === "series"
          : input.view === "pools"
            ? r.kind === "pool"
            : input.view === "depth"
              ? r.kind === "depth"
              : false;
      }
      if (input.section === "holders")
        return input.view === "flows"
          ? r.kind === "event" && ["transfer", "mint", "burn"].includes(r.eventType)
          : r.kind === "holder";
      if (input.section === "security")
        return r.kind === "relation" || (r.kind === "document" && r.documentType === "audit");
      if (input.section === "underlying")
        return (
          r.kind === "fund" ||
          r.kind === "corporate_action" ||
          (r.kind === "document" && !["audit", "announcement", "repository"].includes(r.documentType))
        );
      if (input.section === "tokenomics") return r.kind === "launch";
      if (input.section === "activity") {
        if (r.kind !== "trade" && r.kind !== "event") return false;
        const type = r.kind === "trade" ? "swap" : r.eventType;
        const timestamp = Date.parse(r.timestamp);
        return (!input.eventType || type === input.eventType) && timestamp >= activityFrom && timestamp <= activityTo;
      }
      if (input.section === "sources") return r.kind === "document";
      return false;
    });
    if (input.section === "overview")
      metrics = metrics.filter(
        (m) =>
          (analysisMetricSpec(m.id)?.priority ?? 10) === 0 || report.findings.some((f) => f.metricIds.includes(m.id)),
      );
    if (input.section === "markets") {
      if (input.poolId && !report.rows.some((r) => r.kind === "pool" && r.id === input.poolId))
        throw new NotFound("Pool does not belong to this revision");
      if (input.seriesId && !report.rows.some((r) => r.kind === "series" && r.id === input.seriesId))
        throw new NotFound("Series does not belong to this revision");
      metrics = metrics.filter((m) =>
        input.view === "indicators"
          ? m.moduleId === "technicals"
          : input.view === "prices"
            ? m.moduleId === "market"
            : ["pools", "depth"].includes(input.view)
              ? m.moduleId === "liquidity"
              : false,
      );
      if (input.view === "series")
        rows = rows
          .filter((r) => r.kind === "series" && (!input.seriesId || r.id === input.seriesId))
          .flatMap((r) => {
            if (r.kind !== "series") return [];
            if (!input.seriesId) return [{ ...r, candles: [] }];
            const cutoff =
              input.rangeDays && report.anchor
                ? Date.parse(report.anchor.blockTimestamp) - input.rangeDays * 86400000
                : 0;
            return r.candles.filter((b) => Date.parse(b.timestamp) >= cutoff).map((b) => ({ ...r, candles: [b] }));
          });
    }
    rows = rows.flatMap((r) =>
      r.kind === "fund" && r.holdings.length > 20
        ? Array.from({ length: Math.ceil(r.holdings.length / 20) }, (_, i) => ({
            ...r,
            holdings: r.holdings.slice(i * 20, i * 20 + 20),
            distributions: i === 0 ? r.distributions : [],
          }))
        : [r],
    );
    const evidence =
      input.section === "sources"
        ? report.evidence.filter((e) => !input.provider || e.provider === input.provider)
        : [];
    const metricEntries = metrics.flatMap((metric) => {
      if (
        !("value" in metric) ||
        !Array.isArray(metric.value) ||
        Buffer.byteLength(JSON.stringify(metric)) < maxBytes / 3
      )
        return [{ metric }];
      const values = metric.value;
      return Array.from({ length: Math.ceil(values.length / 4) }, (_, offset) => ({
        metric: {
          ...metric,
          value: values.slice(offset * 4, offset * 4 + 4),
          qualityFlags: [
            ...metric.qualityFlags.slice(0, 19),
            `Paginated list fragment ${offset * 4 + 1}-${Math.min(values.length, offset * 4 + 4)} of ${values.length}`,
          ],
        },
      }));
    });
    const entries: PageEntry[] = [
      ...metricEntries,
      ...rows.map((row) => ({ row })),
      ...evidence.map((evidence) => ({ evidence })),
    ];
    const page: AnalysisSectionPage = {
      analysisId: input.analysisId,
      revision: input.revision,
      section: input.section,
      metrics: [],
      rows: [],
      evidence: [],
      findings: [],
      nextCursor: null,
      truncated: false,
      coverage: report.coverage,
      comparison: [],
    };
    if (input.section === "overview" || input.section === "security")
      entries.unshift(
        ...report.findings
          .filter((f) => input.section === "overview" || modules.includes(f.moduleId))
          .map((finding) => ({ finding })),
      );
    if (input.section === "overview" && input.previousAnalysisId) {
      if (!input.previousRevision) throw new ValidationFailed("Comparison requires an exact previous revision");
      const { report: previous, dataValidity: previousValidity } = await this.repository.snapshot(
        workspaceId,
        input.previousAnalysisId,
        input.previousRevision,
      );
      const valid = dataValidity === "valid" && previousValidity === "valid";
      const previousAllowed = new Set(
        previous.evidence
          .filter((e) => (audience === "agent" ? e.summarizationAllowed : e.displayAllowed))
          .map((e) => e.id),
      );
      for (const current of metrics.slice(0, 100)) {
        const old = previous.metrics.find((m) => m.id === current.id);
        const previousVisible = old?.evidenceIds.every((id) => previousAllowed.has(id));
        const comparable =
          valid &&
          previousVisible === true &&
          previous.target.addressLower === report.target.addressLower &&
          previous.target.chainId === report.target.chainId &&
          previous.historyDays === report.historyDays &&
          old?.basis === current.basis &&
          old.formulaVersion === current.formulaVersion &&
          "value" in old &&
          "value" in current;
        entries.push({
          comparison: {
            metricId: current.id,
            current: "value" in current ? current.value : null,
            previous: previousVisible && old && "value" in old ? old.value : null,
            comparable,
            reason: !valid
              ? "One or both report revisions are no longer valid"
              : comparable
                ? null
                : "Target, window, formula or economic basis is incompatible, or evidence is unavailable",
          },
        });
      }
    }
    let index = position;
    for (; index < entries.length && index - position < input.limit; index++) {
      const entry = entries[index]!;
      if (Buffer.byteLength(JSON.stringify(page)) + Buffer.byteLength(JSON.stringify(entry)) > maxBytes - 2200) break;
      if ("metric" in entry) page.metrics.push(entry.metric);
      else if ("row" in entry) page.rows.push(entry.row);
      else if ("evidence" in entry) page.evidence.push(entry.evidence);
      else if ("finding" in entry) page.findings.push(entry.finding);
      else page.comparison.push(entry.comparison);
    }
    if (index < entries.length) {
      if (index === position) throw new ValidationFailed("Page budget is too small for this row");
      page.nextCursor = this.cursors.encode(scope, index);
      page.truncated = true;
    }
    return analysisSectionPageSchema.parse(page);
  }
  async evidence(workspaceId: string, analysisId: string, revision: number, evidenceId: string) {
    const { report } = await this.repository.snapshot(workspaceId, analysisId, revision),
      evidence = report.evidence.find((e) => e.id === evidenceId);
    if (!evidence) throw new NotFound();
    return {
      ...evidence,
      originalEvidenceExpired:
        evidence.originalEvidenceExpired ||
        Date.now() > Date.parse(evidence.observedAt) + this.evidenceRetentionDays * 86400000,
      excerpt: evidence.displayAllowed ? evidence.excerpt : null,
    };
  }
}
const escapeMarkdown = (value: unknown) =>
  String(value)
    .replace(/[<>]/g, "")
    .replace(/([\\`*_{}[\]()#+.!|])/g, "\\$1")
    .replace(/[\r\n]+/g, " ");
export class AnalysisExportService {
  constructor(
    private readonly repository: AnalysisRepository,
    private readonly evidenceRetentionDays = 90,
  ) {}
  async export(workspaceId: string, analysisId: string, revision: number, format: "json" | "markdown") {
    const { report: source } = await this.repository.snapshot(workspaceId, analysisId, revision),
      report = this.filterRights(source);
    const result = {
      kind: "token_analysis_report",
      analysisId,
      revision,
      ...report,
      exportContentHash: contentHash(report),
      originalEvidenceAvailability: report.evidence.map((e) => ({
        id: e.id,
        originalEvidenceExpired:
          e.originalEvidenceExpired || Date.now() > Date.parse(e.observedAt) + this.evidenceRetentionDays * 86400000,
      })),
    };
    if (format === "json") return JSON.stringify(result, null, 2);
    const lines = [
      `# Token analysis · revision ${revision}`,
      "",
      `Contract: ${report.target.address} · Robinhood Chain 4663`,
      `Name: ${escapeMarkdown(report.target.name ?? "Unknown")} (${escapeMarkdown(report.target.symbol ?? "Unknown")})`,
      `Source cutoff: ${report.sourceCutoff.oldest ?? "unknown"} — ${report.sourceCutoff.newest ?? "unknown"}`,
      `Snapshot SHA-256: ${report.snapshotHash}`,
      `Coverage: ${report.coverage.known}/${report.coverage.applicable} known applicable; ${report.coverage.unknownApplicability} unknown applicability`,
      "",
      "## Findings",
      "",
    ];
    for (const f of report.findings)
      lines.push(
        `- ${escapeMarkdown(f.severity)} · ${escapeMarkdown(f.title)}: ${escapeMarkdown(f.explanation)} [${f.evidenceIds.join(", ")}]`,
      );
    lines.push(
      "",
      "## Metrics",
      "",
      "| Metric | Result | Unit / basis | As of | Formula | Evidence |",
      "| --- | --- | --- | --- | --- | --- |",
    );
    for (const m of report.metrics)
      lines.push(
        `| ${escapeMarkdown(m.id)} | ${escapeMarkdown("value" in m ? (Array.isArray(m.value) ? m.value.join("; ") : m.value) : m.reasonCode)} (${m.availability}, ${m.freshness}) | ${escapeMarkdown(m.unit)} / ${escapeMarkdown(m.basis)} | ${m.asOf ?? "unknown"} | ${m.formulaId} v${m.formulaVersion} | ${m.evidenceIds.join(", ")} |`,
      );
    lines.push("", "## Sources", "");
    for (const e of report.evidence)
      lines.push(
        `- ${escapeMarkdown(e.id)} · ${escapeMarkdown(e.provider)} · ${e.sourceUrl ?? "onchain observation"} · source ${e.sourceAsOf ?? "unknown"} · retrieved ${e.observedAt} · SHA-256 ${e.payloadHash} · ${escapeMarkdown(e.coverage.policy)}${e.originalEvidenceExpired || Date.now() > Date.parse(e.observedAt) + this.evidenceRetentionDays * 86400000 ? " · original body not retained or expired" : ""}`,
      );
    lines.push("", "## Tables and series", "");
    for (const row of report.rows) lines.push(`- ${escapeMarkdown(JSON.stringify(row))}`);
    return lines.join("\n");
  }
  private filterRights(source: AnalysisSnapshot): AnalysisSnapshot {
    const permitted = new Set(source.evidence.filter((e) => e.exportAllowed).map((e) => e.id));
    return {
      ...source,
      evidence: source.evidence.map((e) => ({ ...e, excerpt: e.exportAllowed ? e.excerpt : null })),
      rows: source.rows.flatMap((r) => {
        if (r.evidenceIds.every((id) => permitted.has(id))) return [r];
        if (r.kind === "document") return [{ ...r, excerpt: null }];
        if (r.kind === "series")
          return [
            {
              ...r,
              candles: [],
              coverage: {
                ...r.coverage,
                complete: false,
                observations: 0,
                policy: "Original series excluded by source export rights; permitted derived metrics remain attributed",
              },
            },
          ];
        if (r.kind === "fund") return [{ ...r, holdings: [], distributions: [] }];
        return [];
      }),
    };
  }
}
