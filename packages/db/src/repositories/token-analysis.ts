import { z } from "zod";
import type { PoolClient } from "pg";
import { getEnv } from "@robinhood-agent/config";
import {
  analysisHandleSchema,
  analysisInputSchema,
  analysisLaunchSchema,
  analysisEvidenceSchema,
  ValidationFailed,
  analysisMetricRegistry,
  analysisModuleIds,
  analysisSnapshotSchema,
  analysisSummarySchema,
  Conflict,
  NotFound,
  RateLimited,
  type AnalysisInput,
  type AnalysisSnapshot,
  type AnalysisHandle,
  type AnalysisSummary,
} from "@robinhood-agent/shared";
import { contentHash, emptyCoverage, emptyTarget, type AnalysisRepository } from "@robinhood-agent/token-analysis";
import { pool } from "../client.js";

const requestRowSchema = z.object({
  id: z.string().uuid(),
  workspace_id: z.string().uuid(),
  run_id: z.string().uuid(),
  input: analysisInputSchema,
  input_hash: z.string(),
  latest_revision: z.number().int(),
  created_at: z.date(),
  cancelled_at: z.date().nullable(),
  deleted_at: z.date().nullable(),
  run_completed_at: z.date().nullable(),
  status: z.string(),
  data_validity: z.enum(["valid", "invalidated", "superseded"]),
});
type RequestRow = z.infer<typeof requestRowSchema>;
const requestSelect = `SELECT q.*, r.status, r.data_validity, r.completed_at AS run_completed_at
                       FROM token_analysis_requests q JOIN token_analysis_runs r ON r.id=q.run_id`;
async function transaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query<Record<string, unknown>>("BEGIN");
    const result = await fn(client);
    await client.query<Record<string, unknown>>("COMMIT");
    return result;
  } catch (error) {
    await client.query<Record<string, unknown>>("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

function analysisRunKey(input: AnalysisInput, configFingerprint: string) {
  return contentHash({
    chainId: input.chainId,
    address: input.address.toLowerCase(),
    historyDays: input.historyDays,
    configFingerprint,
    engine: "1",
  });
}

async function lockAnalysisTarget(client: PoolClient, key: string) {
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`analysis-target-${key}`]);
}
const active = (status: string) => ["queued", "collecting", "calculating"].includes(status);
function handle(row: RequestRow, reused: boolean): AnalysisHandle {
  return analysisHandleSchema.parse({
    analysisId: row.id,
    status: row.cancelled_at ? "cancelled" : row.status,
    revision: row.latest_revision || null,
    reused,
    cached: row.data_validity === "valid" && !active(row.status) && row.latest_revision > 0,
    reportUrl: `/token-analysis/reports/${row.id}`,
    pollAfterMs: Date.now() - row.created_at.getTime() > 15000 ? 10000 : 2000,
  });
}

/** Freeze the workspace projection inside the same transaction as its public binding. No private lookup happens at read time. */
async function bindRevision(
  client: PoolClient,
  requestId: string,
  runId: string,
  publicRevision: number,
  revision: number,
  report: AnalysisSnapshot,
) {
  const launch = report.anchor
    ? (
        await client.query<Record<string, unknown>>(
          `SELECT l.* FROM token_launches l JOIN token_analysis_requests q ON q.workspace_id=l.workspace_id
           WHERE q.id=$1 AND l.chain_id=4663 AND lower(l.predicted_token_address)=q.address
             AND l.status IN ('confirmed','finalized') AND l.receipt_block_number<=$2
             AND (l.receipt_block_number<$2 OR lower(l.receipt_block_hash)=lower($3))
             AND l.receipt_block_hash IS NOT NULL AND l.transaction_hash IS NOT NULL
           ORDER BY l.created_at DESC, l.id DESC LIMIT 1`,
          [requestId, report.anchor.blockNumber, report.anchor.blockHash],
        )
      ).rows[0]
    : null;
  let privateId: string | null = null,
    projection = report;
  if (launch) {
    const strategy = z
      .object({ strategyCodeHash: z.string().regex(/^0x[\da-fA-F]{64}$/) })
      .safeParse(launch["strategy_snapshot_json"]);
    const parsed = strategy.success
      ? analysisLaunchSchema.safeParse({
          kind: "launch",
          launchId: launch["id"],
          visibility: "workspace",
          strategy: launch["strategy_address"],
          feeSplitter: launch["fee_splitter_address"],
          beneficiaryVault: launch["beneficiary_vault_address"],
          strategyCodeHash: strategy.data.strategyCodeHash,
          poolId: launch["pool_id"],
          receiptBlockNumber: String(launch["receipt_block_number"]),
          receiptBlockHash: launch["receipt_block_hash"],
          transactionHash: launch["transaction_hash"],
          supplyRaw: launch["total_supply_raw"],
          feePips: launch["lp_fee_pips"],
          tickSpacing: launch["tick_spacing"],
          initialTick: launch["initial_tick"],
          beneficiaryTokenId: launch["beneficiary_token_id"],
          feeSplits: launch["fee_splits_json"],
          evidenceIds: [],
        })
      : null;
    if (parsed?.success) {
      const row = parsed.data,
        hash = contentHash(row),
        now = new Date().toISOString();
      const evidence = analysisEvidenceSchema.parse({
        id: `private-launch-${requestId}-${hash.slice(0, 24)}`,
        provider: "archer-confirmed-launch",
        adapterVersion: "1",
        sourceUrl: null,
        observedAt: now,
        sourceAsOf: z.date().nullable().parse(launch["confirmed_at"])?.toISOString() ?? null,
        chainId: 4663,
        blockNumber: row.receiptBlockNumber,
        blockHash: row.receiptBlockHash,
        transactionHash: row.transactionHash,
        logIndex: null,
        scope: "workspace",
        payloadHash: hash,
        normalizedHash: hash,
        sourceKind: "onchain_event",
        coverage: {
          fromBlock: row.receiptBlockNumber,
          toBlock: row.receiptBlockNumber,
          from: null,
          to: null,
          complete: false,
          observations: 1,
          policy:
            "Frozen workspace launch receipt and attestation; confirmed state at publication, not a live fee or ownership assertion",
        },
        licensePolicyId: "workspace-owned",
        exportAllowed: true,
        originalEvidenceExpired: true,
        excerpt: null,
      });
      row.evidenceIds = [evidence.id];
      const body = { target: {}, rows: [row], evidence: [evidence] };
      privateId = z
        .string()
        .uuid()
        .parse(
          (
            await client.query<Record<string, unknown>>(
              "INSERT INTO token_analysis_private_revisions(request_id,revision,body,content_hash) VALUES($1,$2,$3,$4) RETURNING id",
              [requestId, revision, body, contentHash(body)],
            )
          ).rows[0]!["id"],
        );
      projection = { ...report, rows: [...report.rows, row], evidence: [...report.evidence, evidence] };
    }
  }
  const projectionHash = contentHash({ ...projection, snapshotHash: undefined });
  await client.query<Record<string, unknown>>(
    "INSERT INTO token_analysis_request_revisions(request_id,revision,run_id,public_revision,private_revision_id,projection_hash) VALUES($1,$2,$3,$4,$5,$6)",
    [requestId, revision, runId, publicRevision, privateId, projectionHash],
  );
}

export class TokenAnalysisDbRepository implements AnalysisRepository {
  async request(
    workspaceId: string,
    inputValue: AnalysisInput,
    idempotencyKey: string,
    configFingerprint: string,
    supersedesAnalysisId?: string,
  ): Promise<AnalysisHandle> {
    const input = analysisInputSchema.parse(inputValue),
      env = getEnv();
    z.string().uuid().parse(idempotencyKey);
    if (input.historyDays > env.TOKEN_ANALYSIS_MAX_HISTORY_DAYS)
      throw new ValidationFailed("Requested history exceeds configured coverage window");
    const inputHash = contentHash({
      ...input,
      address: input.address.toLowerCase(),
      supersedesAnalysisId: supersedesAnalysisId ?? null,
    });
    const key = analysisRunKey(input, configFingerprint);
    return transaction(async (client) => {
      // Same actor lock serializes idempotency and quotas even across different targets.
      await client.query<Record<string, unknown>>("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
        `analysis-user-${workspaceId}`,
      ]);
      const replay = (
        await client.query<Record<string, unknown>>(
          `${requestSelect} WHERE q.workspace_id=$1 AND q.idempotency_key=$2`,
          [workspaceId, idempotencyKey],
        )
      ).rows[0];
      if (replay) {
        const row = requestRowSchema.parse(replay);
        if (row.input_hash !== inputHash)
          throw new Conflict("Idempotency key was already used for different analysis input");
        if (row.deleted_at) throw new NotFound();
        return handle(row, true);
      }
      if (supersedesAnalysisId) {
        const previous = (
          await client.query<Record<string, unknown>>(
            "SELECT address FROM token_analysis_requests WHERE id=$1 AND workspace_id=$2 AND deleted_at IS NULL",
            [supersedesAnalysisId, workspaceId],
          )
        ).rows[0];
        if (!previous) throw new NotFound();
        if (previous["address"] !== input.address.toLowerCase())
          throw new Conflict("Refresh target differs from the original report");
      }
      const quota = (
        await client.query<Record<string, unknown>>(
          "SELECT count(*) FILTER (WHERE created_at > now()-interval '1 minute')::int AS minute, count(*)::int AS day FROM token_analysis_requests WHERE workspace_id=$1 AND created_at > now()-interval '1 day'",
          [workspaceId],
        )
      ).rows[0]!;
      if (Number(quota["minute"]) >= env.TOKEN_ANALYSIS_REQUESTS_PER_MINUTE) throw new RateLimited(60);
      if (Number(quota["day"]) >= env.TOKEN_ANALYSIS_REQUESTS_PER_DAY)
        throw new RateLimited(3600, "Daily analysis request limit reached");
      if (input.refresh) {
        const recent = (
          await client.query<Record<string, unknown>>(
            "SELECT 1 FROM token_analysis_requests WHERE workspace_id=$1 AND address=$2 AND (input->>'refresh')::boolean AND created_at > now()-($3 * interval '1 second') LIMIT 1",
            [workspaceId, input.address.toLowerCase(), env.TOKEN_ANALYSIS_REFRESH_COOLDOWN_SECONDS],
          )
        ).rowCount;
        if (recent)
          throw new RateLimited(env.TOKEN_ANALYSIS_REFRESH_COOLDOWN_SECONDS, "Wait before refreshing this token again");
      }
      await lockAnalysisTarget(client, key);
      // Synchronize attachment with publication, which locks the run before
      // reading its subscriber list. The target advisory lock guards the key.
      let run = (
        await client.query<Record<string, unknown>>(
          "SELECT r.*, k.expires_at FROM token_analysis_run_keys k JOIN token_analysis_runs r ON r.id=k.run_id WHERE k.key=$1 FOR SHARE OF r",
          [key],
        )
      ).rows[0];
      const reusable =
        run &&
        run["data_validity"] === "valid" &&
        (active(z.string().parse(run["status"])) ||
          (!input.refresh &&
            z.date().parse(run["expires_at"]).getTime() > Date.now() &&
            ["completed", "partial"].includes(z.string().parse(run["status"]))));
      if (!reusable) {
        run = (
          await client.query<Record<string, unknown>>(
            "INSERT INTO token_analysis_runs(address,input,config_fingerprint) VALUES($1,$2,$3) RETURNING *",
            [input.address.toLowerCase(), input, configFingerprint],
          )
        ).rows[0]!;
        await client.query<Record<string, unknown>>(
          "INSERT INTO token_analysis_run_keys(key,run_id,expires_at) VALUES($1,$2,now()+interval '15 seconds') ON CONFLICT(key) DO UPDATE SET run_id=excluded.run_id, expires_at=excluded.expires_at, revision=token_analysis_run_keys.revision+1",
          [key, z.string().uuid().parse(run["id"])],
        );
        for (const moduleId of analysisModuleIds)
          await client.query<Record<string, unknown>>(
            "INSERT INTO token_analysis_modules(run_id,module_id) VALUES($1,$2)",
            [z.string().uuid().parse(run["id"]), moduleId],
          );
        await client.query<Record<string, unknown>>(
          "INSERT INTO outbox_events(topic,aggregate_type,aggregate_id,payload) VALUES('token.analysis.collect.requested','token_analysis_run',$1,$2)",
          [z.string().uuid().parse(run["id"]), { runId: z.string().uuid().parse(run["id"]), expectedVersion: 0 }],
        );
      }
      const request = (
        await client.query<Record<string, unknown>>(
          "INSERT INTO token_analysis_requests(workspace_id,run_id,address,input,input_hash,idempotency_key,supersedes_analysis_id) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *",
          [
            workspaceId,
            z.string().uuid().parse(run!["id"]),
            input.address.toLowerCase(),
            input,
            inputHash,
            idempotencyKey,
            supersedesAnalysisId ?? null,
          ],
        )
      ).rows[0]!;
      if (Number(run!["latest_revision"]) > 0) {
        const revision = (
          await client.query<Record<string, unknown>>(
            "SELECT body FROM token_analysis_report_revisions WHERE run_id=$1 AND revision=$2",
            [z.string().uuid().parse(run!["id"]), run!["latest_revision"]],
          )
        ).rows[0]!;
        await bindRevision(
          client,
          z.string().uuid().parse(request["id"]),
          z.string().uuid().parse(run!["id"]),
          Number(run!["latest_revision"]),
          1,
          analysisSnapshotSchema.parse(revision["body"]),
        );
        await client.query<Record<string, unknown>>(
          "UPDATE token_analysis_requests SET latest_revision=1 WHERE id=$1",
          [z.string().uuid().parse(request["id"])],
        );
        request["latest_revision"] = 1;
      }
      return handle(
        requestRowSchema.parse({
          ...request,
          status: run!["status"],
          data_validity: run!["data_validity"],
          run_completed_at: run!["completed_at"],
        }),
        Boolean(reusable),
      );
    });
  }
  private async owned(workspaceId: string, analysisId: string): Promise<RequestRow> {
    const row = (
      await pool.query<Record<string, unknown>>(
        `${requestSelect} WHERE q.id=$1 AND q.workspace_id=$2 AND q.deleted_at IS NULL`,
        [analysisId, workspaceId],
      )
    ).rows[0];
    if (!row) throw new NotFound();
    return requestRowSchema.parse(row);
  }
  async snapshot(workspaceId: string, analysisId: string, revision: number) {
    const row = (
      await pool.query<Record<string, unknown>>(
        `SELECT p.body, v.body AS private_body, b.projection_hash, r.data_validity
         FROM token_analysis_request_revisions b
         JOIN token_analysis_requests q ON q.id=b.request_id
         JOIN token_analysis_runs r ON r.id=b.run_id
         JOIN token_analysis_report_revisions p ON p.run_id=b.run_id AND p.revision=b.public_revision
         LEFT JOIN token_analysis_private_revisions v ON v.id=b.private_revision_id AND v.request_id=q.id
         WHERE b.request_id=$1 AND b.revision=$2 AND q.workspace_id=$3 AND q.deleted_at IS NULL`,
        [analysisId, revision, workspaceId],
      )
    ).rows[0];
    if (!row) throw new NotFound("This exact report revision is unavailable");
    const report = analysisSnapshotSchema.parse(row["body"]);
    const privateBody = z
      .object({ rows: z.array(analysisLaunchSchema), evidence: z.array(analysisEvidenceSchema) })
      .nullable()
      .parse(row["private_body"] ?? null);
    return {
      report: analysisSnapshotSchema.parse({
        ...report,
        rows: [...report.rows, ...(privateBody?.rows ?? [])],
        evidence: [...report.evidence, ...(privateBody?.evidence ?? [])],
        snapshotHash: row["projection_hash"],
      }),
      dataValidity: requestRowSchema.shape.data_validity.parse(row["data_validity"]),
    };
  }
  async summary(workspaceId: string, analysisId: string, revision?: number): Promise<AnalysisSummary> {
    const row = await this.owned(workspaceId, analysisId),
      selected = revision ?? row.latest_revision;
    const report = selected > 0 ? (await this.snapshot(workspaceId, analysisId, selected)).report : null;
    const headline =
      report?.metrics
        .filter((m) => "value" in m)
        .sort(
          (a, b) =>
            (analysisMetricRegistry.find((s) => s.id === a.id)?.priority ?? 10) -
              (analysisMetricRegistry.find((s) => s.id === b.id)?.priority ?? 10) || a.id.localeCompare(b.id),
        )
        .slice(0, 12) ?? [];
    const result = analysisSummarySchema.parse({
      ...handle(row, true),
      revision: selected || null,
      status: row.cancelled_at ? "cancelled" : revision && report ? report.status : row.status,
      kind: "token_analysis_summary",
      schemaVersion: 1,
      target: report?.target ?? emptyTarget(row.input.address),
      createdAt: row.created_at.toISOString(),
      completedAt:
        report?.completedAt ??
        row.cancelled_at?.toISOString() ??
        (revision === undefined ? row.run_completed_at?.toISOString() : undefined) ??
        null,
      dataValidity: row.data_validity,
      replacementAnalysisId: null,
      anchor: report?.anchor ?? null,
      coverage: report?.coverage ?? emptyCoverage(),
      findings: report?.findings.slice(0, 8) ?? [],
      headlineMetrics: headline,
      modules:
        report?.modules ??
        analysisModuleIds.map((moduleId) => ({
          moduleId,
          status: "queued",
          reasonCode: null,
          coverage: emptyCoverage(),
        })),
      sourceCutoff: report?.sourceCutoff ?? { oldest: null, newest: null },
      snapshotHash: report?.snapshotHash ?? null,
    });
    if (row.data_validity !== "valid") {
      const replacement = (
        await pool.query<Record<string, unknown>>(
          `SELECT successor.id FROM token_analysis_requests original
           JOIN token_analysis_runs run ON run.id=original.run_id
           JOIN token_analysis_requests successor
             ON successor.run_id=run.replacement_run_id AND successor.supersedes_analysis_id=original.id
             AND successor.workspace_id=original.workspace_id
           WHERE original.workspace_id=$1 AND original.id=$2
             AND successor.deleted_at IS NULL AND successor.cancelled_at IS NULL`,
          [workspaceId, analysisId],
        )
      ).rows[0];
      result.replacementAnalysisId = z
        .string()
        .uuid()
        .nullable()
        .parse(replacement?.["id"] ?? null);
    }
    while (Buffer.byteLength(JSON.stringify(result)) > 24 * 1024 && result.headlineMetrics.length)
      result.headlineMetrics.pop();
    while (Buffer.byteLength(JSON.stringify(result)) > 24 * 1024 && result.findings.length) result.findings.pop();
    return result;
  }
  async cancel(workspaceId: string, analysisId: string) {
    const updated = await pool.query(
      "UPDATE token_analysis_requests SET cancelled_at=coalesce(cancelled_at,now()) WHERE id=$1 AND workspace_id=$2 AND deleted_at IS NULL",
      [analysisId, workspaceId],
    );
    if (!updated.rowCount) throw new NotFound();
  }
  async remove(workspaceId: string, analysisId: string) {
    await transaction(async (client) => {
      const updated = await client.query(
        "UPDATE token_analysis_requests SET deleted_at=now(),cancelled_at=coalesce(cancelled_at,now()),latest_revision=0 WHERE id=$1 AND workspace_id=$2 AND deleted_at IS NULL",
        [analysisId, workspaceId],
      );
      if (!updated.rowCount) throw new NotFound();
      await client.query("DELETE FROM token_analysis_request_revisions WHERE request_id=$1", [analysisId]);
      await client.query<Record<string, unknown>>("DELETE FROM token_analysis_private_revisions WHERE request_id=$1", [
        analysisId,
      ]);
      await client.query<Record<string, unknown>>("DELETE FROM token_analysis_evidence WHERE request_id=$1", [
        analysisId,
      ]);
      await client.query<Record<string, unknown>>("DELETE FROM token_analysis_documents WHERE request_id=$1", [
        analysisId,
      ]);
    });
  }
  async history(workspaceId: string, input: { before?: string; limit: number; address?: string; status?: string }) {
    const rows = (
      await pool.query<Record<string, unknown>>(
        `${requestSelect} WHERE q.workspace_id=$1 AND q.deleted_at IS NULL AND ($2::uuid IS NULL OR q.id<$2::uuid) AND ($3::text IS NULL OR q.address=$3) AND ($4::text IS NULL OR CASE WHEN q.cancelled_at IS NOT NULL THEN 'cancelled' ELSE r.status END=$4) ORDER BY q.id DESC LIMIT $5`,
        [
          workspaceId,
          input.before ?? null,
          input.address?.toLowerCase() ?? null,
          input.status ?? null,
          input.limit + 1,
        ],
      )
    ).rows;
    const page = rows.slice(0, input.limit).map((r) => requestRowSchema.parse(r));
    return {
      items: await Promise.all(page.map((r) => this.summary(workspaceId, r.id))),
      nextPosition: rows.length > input.limit ? page[page.length - 1]!.id : null,
    };
  }
  async runForRequest(workspaceId: string, analysisId: string) {
    return (await this.owned(workspaceId, analysisId)).run_id;
  }
  async inputForRequest(workspaceId: string, analysisId: string) {
    return (await this.owned(workspaceId, analysisId)).input;
  }
  async claim(runId: string, expectedVersion: number) {
    const env = getEnv();
    const row = (
      await pool.query<Record<string, unknown>>(
        `UPDATE token_analysis_runs
         SET status = 'collecting', state_version = state_version + 1, started_at = now(),
             deadline = now() + $3 * interval '1 millisecond',
             lease_until = now() + ($3 + 30000) * interval '1 millisecond'
         WHERE id = $1 AND state_version = $2 AND status = 'queued' AND data_validity = 'valid'
           AND EXISTS (SELECT 1 FROM token_analysis_requests q WHERE q.run_id = token_analysis_runs.id
                       AND q.cancelled_at IS NULL AND q.deleted_at IS NULL)
         RETURNING *, EXTRACT(EPOCH FROM deadline - clock_timestamp())::float8 * 1000 AS remaining_ms`,
        [runId, expectedVersion, env.TOKEN_ANALYSIS_DEADLINE_MS],
      )
    ).rows[0];
    if (!row) return null;
    return {
      runId,
      version: Number(row["state_version"]),
      input: analysisInputSchema.parse(row["input"]),
      configFingerprint: String(row["config_fingerprint"]),
      createdAt: new Date(z.date().parse(row["created_at"])).toISOString(),
      startedAt: z.date().parse(row["started_at"]).toISOString(),
      remainingMs: z.number().parse(row["remaining_ms"]),
    };
  }
  async resetOrphanedIndex(address: string, cursorLease: string) {
    const stream = contentHash([4663, address, "standard_events_v1"]);
    return transaction(async (client) => {
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [stream]);
      const deleted = await client.query(
        "DELETE FROM token_analysis_index_cursors WHERE stream_id=$1 AND touched_at=$2::timestamptz",
        [stream, cursorLease],
      );
      if (deleted.rowCount) {
        // No cursor covers these events until a new canonical scan re-attests them.
        await client.query(
          "UPDATE token_analysis_events SET canonical=false WHERE chain_id=4663 AND address=$1 AND canonical",
          [address],
        );
      }
    });
  }

  async invalidateAndReplace(runId: string, orphanHash: string) {
    return transaction(async (client) => {
      const old = (
        await client.query<{ address: string; input: AnalysisInput; config_fingerprint: string }>(
          "SELECT address, input, config_fingerprint FROM token_analysis_runs WHERE id=$1 AND anchor_hash=$2 AND data_validity='valid'",
          [runId, orphanHash],
        )
      ).rows[0];
      if (!old) return null;
      const key = analysisRunKey(old.input, old.config_fingerprint);
      await lockAnalysisTarget(client, key);
      const invalidated = await client.query<{ latest_revision: number }>(
        `UPDATE token_analysis_runs SET data_validity='invalidated',failure_code='reorg_invalidated',
           state_version=state_version+1,
           status=CASE WHEN status IN ('queued','collecting','calculating') THEN 'failed' ELSE status END,
           completed_at=coalesce(completed_at,now())
         WHERE id=$1 AND anchor_hash=$2 AND data_validity='valid' RETURNING latest_revision`,
        [runId, orphanHash],
      );
      const invalidatedRun = invalidated.rows[0];
      if (!invalidatedRun) return null;
      const published = (
        await client.query<{ body: AnalysisSnapshot }>(
          "SELECT body FROM token_analysis_report_revisions WHERE run_id=$1 AND revision=$2",
          [runId, invalidatedRun.latest_revision],
        )
      ).rows[0];
      for (const row of published?.body.rows ?? []) {
        if (row.kind !== "series" || row.provider !== "canonical-pool-events" || !row.candles.length) continue;
        await client.query(
          "UPDATE token_analysis_candles SET canonical=false WHERE series_id=$1 AND source_revision=$2 AND canonical",
          [contentHash([4663, old.address, row.id]), contentHash(row)],
        );
      }

      const requests = (
        await client.query<Record<string, unknown>>(
          "SELECT * FROM token_analysis_requests WHERE run_id=$1 AND cancelled_at IS NULL AND deleted_at IS NULL ORDER BY id FOR UPDATE",
          [runId],
        )
      ).rows;
      if (requests.length === 0) return null;
      // A fork can invalidate several saved runs with the same input. Share a
      // queued replacement, but never attach to a collector that may already
      // have pinned the orphaned chain.
      const { rows: [queued] } = await client.query<{ id: string }>(
        `SELECT id FROM token_analysis_runs
         WHERE chain_id=4663 AND address=$1 AND config_fingerprint=$2 AND (input->>'historyDays')::int=$3
           AND status='queued' AND data_validity='valid'
         ORDER BY created_at,id LIMIT 1 FOR SHARE`,
        [old.address, old.config_fingerprint, old.input.historyDays],
      );
      const successor = queued?.id ?? (
        await client.query<{ id: string }>(
          "INSERT INTO token_analysis_runs(address,input,config_fingerprint) VALUES($1,$2,$3) RETURNING id",
          [old.address, old.input, old.config_fingerprint],
        )
      ).rows[0]!.id;
      await client.query<Record<string, unknown>>(
        "UPDATE token_analysis_runs SET replacement_run_id=$2 WHERE id=$1",
        [runId, successor],
      );
      // Only a key still pointing to the orphan may move; a newer refresh keeps its own key.
      await client.query(
        `UPDATE token_analysis_run_keys SET run_id=$2, expires_at=now()+interval '15 seconds', revision=revision+1
         WHERE key=$1 AND run_id=$3`,
        [key, successor, runId],
      );
      if (!queued) {
        await client.query(
          "INSERT INTO token_analysis_modules(run_id,module_id) SELECT $1, unnest($2::text[])",
          [successor, analysisModuleIds],
        );
        await client.query(
          "INSERT INTO outbox_events(topic,aggregate_type,aggregate_id,payload) VALUES('token.analysis.collect.requested','token_analysis_run',$1,$2)",
          [successor, { runId: successor, expectedVersion: 0 }],
        );
      }
      for (const q of requests)
        await client.query<Record<string, unknown>>(
          "INSERT INTO token_analysis_requests(workspace_id,run_id,address,input,input_hash,idempotency_key,supersedes_analysis_id) VALUES($1,$2,$3,$4,$5,$6,$7)",
          [
            q["workspace_id"],
            successor,
            q["address"],
            q["input"],
            q["input_hash"],
            `reorg-${z.string().uuid().parse(q["id"])}`,
            z.string().uuid().parse(q["id"]),
          ],
        );
      return successor;
    });
  }
  async publish(runId: string, fence: number, value: AnalysisSnapshot) {
    const report = analysisSnapshotSchema.parse(value);
    if (
      report.evidence.some((e) => e.scope !== "public") ||
      report.rows.some((r) => r.kind === "launch" && (r.visibility !== "public" || r.launchId !== null))
    )
      throw new Error("Workspace evidence or launch data cannot enter a public snapshot");
    return transaction(async (client) => {
      const run = (
        await client.query<Record<string, unknown>>(
          "SELECT * FROM token_analysis_runs WHERE id=$1 AND state_version=$2 AND status IN ('collecting','calculating') AND data_validity='valid' AND lease_until>now() FOR UPDATE",
          [runId, fence],
        )
      ).rows[0];
      if (!run) return false;
      // Lock the audience before spending work on a revision. New subscribers
      // take a shared run lock, so an empty audience stays empty until commit.
      const { rows: requests } = await client.query<{ id: string; latest_revision: number }>(
        "SELECT id,latest_revision FROM token_analysis_requests WHERE run_id=$1 AND cancelled_at IS NULL AND deleted_at IS NULL ORDER BY id FOR UPDATE",
        [runId],
      );
      if (!requests.length) {
        await client.query(
          "UPDATE token_analysis_runs SET status='cancelled',state_version=state_version+1,completed_at=now() WHERE id=$1",
          [runId],
        );
        return false;
      }
      const latestRevision = Number(run["latest_revision"]);
      if (latestRevision > 0) {
        const { rows: [latest] } = await client.query<{ snapshot_hash: string }>(
          "SELECT snapshot_hash FROM token_analysis_report_revisions WHERE run_id=$1 AND revision=$2",
          [runId, latestRevision],
        );
        if (latest?.snapshot_hash === report.snapshotHash) return true;
      }
      const revision = latestRevision + 1;
      await client.query<Record<string, unknown>>(
        "INSERT INTO token_analysis_report_revisions(run_id,revision,snapshot_hash,body) VALUES($1,$2,$3,$4)",
        [runId, revision, report.snapshotHash, report],
      );
      for (const module of report.modules)
        await client.query<Record<string, unknown>>(
          "UPDATE token_analysis_modules SET state_version=$3,status=$4,progress=$5,reason_code=$6,result_hash=$7,lease_until=$8 WHERE run_id=$1 AND module_id=$2 AND state_version <= $3",
          [
            runId,
            module.moduleId,
            fence,
            module.status,
            module.coverage,
            module.reasonCode,
            contentHash(report.metrics.filter((m) => m.moduleId === module.moduleId)),
            run["lease_until"],
          ],
        );
      if (report.evidence.length)
        await client.query(
          `INSERT INTO token_analysis_evidence(run_id,evidence_id,scope,body,expires_at)
           SELECT $1, e->>'id', 'public', e, (e->>'observedAt')::timestamptz + $3::int * interval '1 day'
           FROM jsonb_array_elements($2::jsonb) AS e ON CONFLICT(run_id,evidence_id) DO NOTHING`,
          [runId, JSON.stringify(report.evidence), getEnv().TOKEN_ANALYSIS_EVIDENCE_RETENTION_DAYS],
        );
      for (const request of requests) {
        const next = request.latest_revision + 1;
        await bindRevision(client, request.id, runId, revision, next, report);
        await client.query(
          "UPDATE token_analysis_requests SET latest_revision=$2 WHERE id=$1",
          [request.id, next],
        );
      }
      await client.query<Record<string, unknown>>(
        "UPDATE token_analysis_runs SET latest_revision=$3,status=$4,completed_at=$5,anchor_block=$6,anchor_hash=$7 WHERE id=$1 AND state_version=$2",
        [
          runId,
          fence,
          revision,
          report.status,
          report.completedAt,
          report.anchor?.blockNumber ?? null,
          report.anchor?.blockHash ?? null,
        ],
      );
      if (report.completedAt && report.anchor) {
        const holders = report.rows.filter((r) => r.kind === "holder");
        if (holders.length)
          await client.query<Record<string, unknown>>(
            `INSERT INTO token_analysis_holder_snapshots(chain_id,token_address,block_hash,block_number,address,balance_raw,body,completeness_version)
             SELECT 4663,$1,$2,$3,h->>'address',(h->>'balanceRaw')::numeric,h,$5 FROM jsonb_array_elements($4::jsonb) h
             ON CONFLICT(chain_id,token_address,block_hash,address) DO UPDATE
               SET balance_raw=excluded.balance_raw,body=excluded.body,completeness_version=excluded.completeness_version
             WHERE token_analysis_holder_snapshots.completeness_version='partial-v1'
               AND excluded.completeness_version='complete-v1'`,
            [
              report.target.addressLower,
              report.anchor.blockHash,
              report.anchor.blockNumber,
              JSON.stringify(holders),
              report.metrics.find((m) => m.id === "holders.concentration.gini" && m.availability === "available")
                ? "complete-v1"
                : "partial-v1",
            ],
          );
        for (const row of report.rows) {
          if (row.kind === "series") {
            const id = contentHash([4663, report.target.addressLower, row.id]);
            await client.query<Record<string, unknown>>(
              "INSERT INTO token_analysis_series(id,chain_id,address,venue,currency,basis,sampling_method,interval_seconds,adjustment_version,coverage) VALUES($1,4663,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT(id) DO UPDATE SET coverage=excluded.coverage",
              [
                id,
                report.target.addressLower,
                row.provider,
                row.currency,
                row.basis,
                row.semantics,
                row.intervalSeconds,
                row.adjustmentVersion,
                row.coverage,
              ],
            );
            if (row.candles.length)
              await client.query<Record<string, unknown>>(
                `INSERT INTO token_analysis_candles(series_id,bucket,source_revision,open,high,low,close,volume,complete)
                 SELECT DISTINCT ON (bucket) $1,(c->>'timestamp')::timestamptz AS bucket,$2,
                   (c->>'open')::numeric,(c->>'high')::numeric,(c->>'low')::numeric,(c->>'close')::numeric,
                   (c->>'volume')::numeric,(c->>'complete')::boolean
                 FROM jsonb_array_elements($3::jsonb) WITH ORDINALITY AS bars(c,position)
                 ORDER BY bucket,position
                 ON CONFLICT(series_id,bucket,source_revision) DO UPDATE SET canonical=true
                 WHERE NOT token_analysis_candles.canonical`,
                [id, contentHash(row), JSON.stringify(row.candles)],
              );
          } else if (row.kind === "fund")
            await client.query<Record<string, unknown>>(
              "INSERT INTO token_analysis_fund_snapshots(id,chain_id,address,as_of,currency,nav,aum,expense_ratio_pct,body) VALUES($1,4663,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING",
              [row.id, report.target.addressLower, row.asOf, row.currency, row.nav, row.aum, row.expenseRatioPct, row],
            );
          else if (row.kind === "document")
            await client.query<Record<string, unknown>>(
              "INSERT INTO token_analysis_documents(chain_id,address,source_url,content_hash,document_type,verified_binding,body,expires_at) VALUES(4663,$1,$2,$3,$4,$5,$6,now()+($7 * interval '1 day')) ON CONFLICT DO NOTHING",
              [
                report.target.addressLower,
                row.url,
                row.contentHash,
                row.documentType,
                row.verifiedBinding,
                row,
                getEnv().TOKEN_ANALYSIS_EVIDENCE_RETENTION_DAYS,
              ],
            );
        }
        await client.query<Record<string, unknown>>(
          "INSERT INTO outbox_events(topic,aggregate_type,aggregate_id,payload) VALUES('token.analysis.index.requested','token_analysis_run',$1,$2)",
          [runId, { runId, expectedVersion: 0 }],
        );
      }
      if (report.completedAt)
        await client.query<Record<string, unknown>>(
          "UPDATE token_analysis_run_keys SET expires_at=now()+interval '15 seconds' WHERE run_id=$1",
          [runId],
        );
      return true;
    });
  }
}
