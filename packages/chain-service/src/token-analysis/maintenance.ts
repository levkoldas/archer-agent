import { z } from "zod";
import { sql } from "drizzle-orm";
import { opendir, stat, unlink } from "node:fs/promises";
import { resolve, join } from "node:path";
import { getEnv } from "@robinhood-agent/config";
import type { ChainClients } from "@robinhood-agent/chain/client";
import { pool, replayOutboxBatch, withTransaction } from "@robinhood-agent/db";
import { createLogger } from "@robinhood-agent/logging";
import { getQueue, jobNames, outboxTopics, queueNames, tokenAnalysisJobSchema, tokenAnalysisJobId } from "@robinhood-agent/queue";
import {
  decodeAnalysisEvents,
  getRobinhoodChainClients,
  discoverTokenAnalysisCapabilities,
} from "@robinhood-agent/robinhood-chain";
import { analysisInputSchema, analysisMetricRegistry, analysisSnapshotSchema } from "@robinhood-agent/shared";
import { AnalysisMetricEngine, assembleSnapshot, contentHash, emptyTarget } from "@robinhood-agent/token-analysis";
import { enqueueTokenAnalysisRun, tokenAnalysisRepository } from "../token-analysis.js";
const log = createLogger({ service: "token-analysis" });

async function replayTokenAnalysisOutbox() {
  const result = await replayOutboxBatch({
    topics: [outboxTopics.tokenAnalysisCollectRequested, outboxTopics.tokenAnalysisIndexRequested],
    includeTopics: true,
    limit: 25,
    dispatch: async ({ topic, payload }) => {
      const data = tokenAnalysisJobSchema.parse(payload);
      if (topic === outboxTopics.tokenAnalysisIndexRequested) {
        await getQueue(queueNames.tokenAnalysisIndex).add(jobNames.tokenAnalysisIndex, data, {
          jobId: tokenAnalysisJobId("index", data.runId, data.expectedVersion),
          attempts: 5,
          backoff: { type: "exponential", delay: 5_000 },
        });
      } else {
        await enqueueTokenAnalysisRun(data.runId, data.expectedVersion);
      }
    },
  });
  if (result.leaseLost || result.deadLettered) log.warn(result, "analysis outbox replay encountered failures");
}
interface OrphanedBlock {
  number: bigint;
  hash: string;
  canonicalHash: string;
}

type AnalysisChainClient = ChainClients["public"];

async function findCommonAncestor(client: AnalysisChainClient, orphanHash: string) {
  let hash = z.string().regex(/^0x[\da-fA-F]{64}$/).parse(orphanHash) as `0x${string}`;
  // Follow the observed fork's own parent hashes. A newer canonical observation alone cannot prove a common ancestor.
  for (let depth = 0; depth < 32; depth++) {
    try {
      const retained = await client.getBlock({ blockHash: hash }),
        canonical = await client.getBlock({ blockNumber: retained.number });
      if (retained.hash === canonical.hash) return retained.number.toString();
      hash = retained.parentHash;
    } catch {
      // A pruned orphan header may leave no provable common ancestor.
      break;
    }
  }
  return null;
}

async function recoverAnalysisAnchor(
  client: AnalysisChainClient,
  runId: string,
  address: string,
  orphan: OrphanedBlock,
  orphanedCursor?: IndexCursor,
) {
  const ancestor = await findCommonAncestor(client, orphan.hash);
  const cursor = orphanedCursor ?? (await readIndexCursor(contentHash([4663, address, "standard_events_v1"])));
  if (cursor) {
    // Reset only a verified orphaned cursor, and only if its observed lease still owns the stream.
    const tip = cursor.coverage;
    let reset = orphanedCursor !== undefined;
    if (!reset) {
      try {
        const hash = tip.toBlock === orphan.number
          ? orphan.canonicalHash
          : (await client.getBlock({ blockNumber: tip.toBlock })).hash;
        reset = tip.toHash !== hash;
      } catch (error) {
        log.warn({ err: error, runId, address }, "Could not verify analysis index during reorg recovery");
      }
    }
    if (reset) await tokenAnalysisRepository.resetOrphanedIndex(address, cursor.lease);
  }

  const { rows: candidates } = await pool.query<{ id: string; anchor_block: string; anchor_hash: string }>(
    `SELECT id, anchor_block, anchor_hash FROM token_analysis_runs
       WHERE address=$1 AND data_validity='valid' AND anchor_hash IS NOT NULL AND anchor_block IS NOT NULL
         AND ($2::numeric IS NULL OR anchor_block>$2)
       ORDER BY anchor_block, id`,
    [address, ancestor],
  );
  const canonicalByHeight = new Map([[orphan.number.toString(), orphan.canonicalHash]]);
  for (const row of candidates) {
    let canonical = canonicalByHeight.get(row.anchor_block);
    if (canonical === undefined) {
      try {
        canonical = (await client.getBlock({ blockNumber: BigInt(row.anchor_block) })).hash;
        canonicalByHeight.set(row.anchor_block, canonical);
      } catch (error) {
        log.warn({ err: error, block: row.anchor_block }, "Could not verify analysis anchor during reorg recovery");
        continue;
      }
    }
    if (canonical !== row.anchor_hash) await tokenAnalysisRepository.invalidateAndReplace(row.id, row.anchor_hash);
  }
  log.warn(
    {
      runId,
      commonAncestorBlock: ancestor,
      recovery: ancestor
        ? "retained canonical ancestor; checking later report anchors"
        : "no retained common ancestor; source reconstruction with an explicit history gap",
    },
    "Analysis canonical history recovery",
  );
}
const indexCursorRow = z.object({
  from_block: z.string().transform(BigInt),
  last_block: z.string().transform(BigInt),
  last_hash: z.string(),
  state_version: z.number().int().positive(),
  lease: z.string(),
  coverage: z.object({ toBlock: z.string().transform(BigInt), toHash: z.string() }),
});
type IndexCursor = z.infer<typeof indexCursorRow>;

async function readIndexCursor(stream: string): Promise<IndexCursor | null> {
  const { rows: [row] } = await pool.query<Record<string, unknown>>(
    "SELECT from_block,last_block,last_hash,state_version,coverage,touched_at::text AS lease FROM token_analysis_index_cursors WHERE stream_id=$1",
    [stream],
  );
  return row ? indexCursorRow.parse(row) : null;
}

export async function indexTokenAnalysisRun(runId: string, expectedVersion: number) {
  const { rows: [run] } = await pool.query<{ address: string; input: unknown; anchor_block: string | null; anchor_hash: string | null }>(
    "SELECT address,input,anchor_block,anchor_hash FROM token_analysis_runs WHERE id=$1 AND data_validity='valid'",
    [runId],
  );
  if (!run?.anchor_block || !run.anchor_hash) return { skipped: "anchor_unavailable" };
  const active = await pool.query(
    "SELECT 1 FROM token_analysis_requests WHERE address=$1 AND deleted_at IS NULL AND cancelled_at IS NULL AND created_at>now()-($2 * interval '1 day') LIMIT 1",
    [run.address, getEnv().TOKEN_ANALYSIS_INDEX_IDLE_DAYS],
  );
  if (!active.rowCount) return { skipped: "inactive_target" };
  const input = analysisInputSchema.parse(run.input);
  const address = input.address.toLowerCase();
  const stream = contentHash([4663, address, "standard_events_v1"]);
  let observedCursor = await readIndexCursor(stream);
  // Job versions deduplicate enqueueing; the observed cursor lease fences writes.
  // A delayed job can still have a wider window or a later anchor than the current cursor.
  const nextVersion = Math.max(expectedVersion, observedCursor?.state_version ?? 0) + 1;

  const signal = AbortSignal.timeout(270_000);
  const client = getRobinhoodChainClients().public;
  if ((await client.getChainId()) !== 4663) throw new Error("Analysis index RPC chain mismatch");
  const anchorNumber = BigInt(run.anchor_block);
  const anchor = await client.getBlock({ blockNumber: anchorNumber });
  if (anchor.hash !== run.anchor_hash) {
    await recoverAnalysisAnchor(client, runId, address, { number: anchorNumber, hash: run.anchor_hash, canonicalHash: anchor.hash });
    return { invalidated: true, reason: "reorg_invalidated" };
  }
  if (observedCursor) {
    for (const [number, hash] of [
      [observedCursor.last_block, observedCursor.last_hash],
      [observedCursor.coverage.toBlock, observedCursor.coverage.toHash],
    ] as const) {
      const block = number === anchorNumber ? anchor : await client.getBlock({ blockNumber: number });
      if (block.hash === hash) continue;
      await recoverAnalysisAnchor(client, runId, address, { number, hash, canonicalHash: block.hash }, observedCursor);
      // The report is still canonical. Rebuild its index without superseding it.
      observedCursor = null;
      break;
    }
  }

  const cursor = observedCursor;
  const forward = cursor !== null && cursor.coverage.toBlock < anchorNumber;
  let from: bigint;
  let to: bigint;
  if (forward) {
    from = cursor.coverage.toBlock + 1n;
    to = from + 19_999n < anchorNumber ? from + 19_999n : anchorNumber;
  } else {
    if (cursor?.from_block === 0n) return { complete: true };
    to = cursor?.last_block ?? anchorNumber;
    const boundary = to === anchorNumber ? anchor : await client.getBlock({ blockNumber: to });
    if (boundary.timestamp < anchor.timestamp - BigInt(input.historyDays) * 86_400n)
      return { complete: true, policy: "requested_window_only" };
    from = to >= 19_999n ? to - 19_999n : 0n;
  }

  let result: Awaited<ReturnType<typeof decodeAnalysisEvents>>;
  let end = to === anchorNumber ? anchor : await client.getBlock({ blockNumber: to });
  for (;;) {
    result = await decodeAnalysisEvents(input.address, from, to, signal);
    if (result.complete || from === to) break;
    if (forward) {
      to = from + (to - from) / 2n;
      end = await client.getBlock({ blockNumber: to });
    } else {
      from = to - (to - from) / 2n;
    }
  }
  if (!result.complete) throw new Error(`Analysis index could not complete block ${to}`);
  const next = forward ? cursor.last_block : from > 0n ? from - 1n : 0n;
  const lastHash = forward ? cursor.last_hash : (await client.getBlock({ blockNumber: next })).hash;
  const checkpoints = new Map<bigint, string>([[anchorNumber, anchor.hash], [to, end.hash]]);
  if (cursor) checkpoints.set(cursor.coverage.toBlock, cursor.coverage.toHash);
  for (const [number, hash] of checkpoints) {
    if ((await client.getBlock({ blockNumber: number })).hash !== hash) {
      throw new Error(`Analysis index checkpoint ${number} changed while collecting logs`);
    }
  }
  signal.throwIfAborted();

  const oldest = forward ? cursor.from_block : from;
  const newest = forward ? to : cursor?.coverage.toBlock ?? anchorNumber;
  const newestHash = forward ? end.hash : cursor?.coverage.toHash ?? anchor.hash;
  const committed = await withTransaction(async (tx) => {
    const { rowCount } = await tx.execute(sql`
      SELECT id FROM token_analysis_runs WHERE id = ${runId} AND data_validity = 'valid' FOR SHARE
    `);
    if (!rowCount) return "invalidated";
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${stream}, 0))`);
    const { rows: [locked] } = await tx.execute<{ lease: string }>(sql`
      SELECT touched_at::text AS lease FROM token_analysis_index_cursors WHERE stream_id = ${stream} FOR UPDATE
    `);
    if (locked?.lease !== cursor?.lease) return "stale";
    if (!cursor) {
      // A previous cursor may have expired while its event rows were still cached.
      // Re-establish canonical flags only for chunks this cursor has actually checked.
      await tx.execute(sql`
        UPDATE token_analysis_events SET canonical=false
        WHERE chain_id=4663 AND address=${address} AND canonical
      `);
    }
    if (result.events.length) {
      await tx.execute(sql`
        INSERT INTO token_analysis_events(chain_id,address,block_number,block_hash,transaction_hash,log_index,timestamp,body)
        SELECT 4663,${address},(event->>'blockNumber')::numeric,event->>'blockHash',event->>'transactionHash',
               (event->>'logIndex')::int,(event->>'timestamp')::timestamptz,event
        FROM jsonb_array_elements(${JSON.stringify(result.events)}::jsonb) AS event
        ON CONFLICT(chain_id,block_hash,transaction_hash,log_index) DO UPDATE SET canonical=true,body=excluded.body
      `);
    }
    const coverage = {
      direction: forward ? "forward" : "backward",
      fromBlock: oldest.toString(),
      toBlock: newest.toString(),
      toHash: newestHash,
      complete: oldest === 0n,
      policy: "complete chunks of standard event ABIs; accounting completeness requires deployment-to-anchor reconciliation",
    };
    const { rows: [updated] } = await tx.execute<{ state_version: number }>(sql`
      INSERT INTO token_analysis_index_cursors(stream_id,chain_id,address,index_type,from_block,last_block,last_hash,coverage,state_version)
      VALUES(${stream},4663,${address},'standard_events_v1',${oldest.toString()},${next.toString()},${lastHash},${JSON.stringify(coverage)}::jsonb,${nextVersion})
      ON CONFLICT(stream_id) DO UPDATE SET from_block=excluded.from_block,last_block=excluded.last_block,last_hash=excluded.last_hash,
        coverage=excluded.coverage,state_version=excluded.state_version,touched_at=statement_timestamp()
      RETURNING state_version
    `);
    if (!updated) throw new Error("Unable to advance analysis index cursor");
    if (oldest > 0n || newest < anchorNumber) {
      const payload = { runId, expectedVersion: updated.state_version };
      await tx.execute(sql`
        INSERT INTO outbox_events(topic,aggregate_type,aggregate_id,payload)
        VALUES(${outboxTopics.tokenAnalysisIndexRequested},'token_analysis_run',${runId},${JSON.stringify(payload)}::jsonb)
      `);
    }
    return "indexed";
  });
  if (committed === "invalidated") return { skipped: "invalidated" };
  if (committed === "stale") throw new Error("Analysis index cursor advanced concurrently");
  return { indexed: result.events.length, direction: forward ? "forward" : "backward", from: from.toString(), to: to.toString() };
}
export async function reconcileTokenAnalyses() {
  await replayTokenAnalysisOutbox();
  await withTransaction(async (tx) => {
    const { rows } = await tx.execute<{ id: string }>(sql`
      SELECT r.id FROM token_analysis_runs r
      WHERE r.status IN ('queued','collecting','calculating') AND r.data_validity = 'valid'
        AND NOT EXISTS(SELECT 1 FROM token_analysis_requests q WHERE q.run_id = r.id AND q.cancelled_at IS NULL AND q.deleted_at IS NULL)
      ORDER BY r.created_at, r.id LIMIT 50 FOR UPDATE SKIP LOCKED
    `);
    if (rows.length) {
      // New readers take a shared run lock. Recheck the audience in a new
      // statement in case a reader committed while the candidate scan ran.
      await tx.execute(sql`
        UPDATE token_analysis_runs r SET status='cancelled',state_version=state_version+1,completed_at=now()
        WHERE r.id = ANY(${sql.param(rows.map(({ id }) => id))}::uuid[])
          AND NOT EXISTS(SELECT 1 FROM token_analysis_requests q WHERE q.run_id=r.id AND q.cancelled_at IS NULL AND q.deleted_at IS NULL)
      `);
    }
  });
  let recovered = 0;
  for (let i = 0; i < 20; i++) {
    const { rows: [row] } = await pool.query<Record<string, unknown>>(`
      WITH candidate AS (
        SELECT id FROM token_analysis_runs
        WHERE status IN ('collecting', 'calculating') AND data_validity = 'valid' AND lease_until <= now()
        ORDER BY lease_until, id LIMIT 1 FOR UPDATE SKIP LOCKED
      )
      UPDATE token_analysis_runs AS run
      SET state_version = run.state_version + 1, lease_until = now() + interval '30 seconds'
      FROM candidate WHERE run.id = candidate.id
      RETURNING run.*
    `);
    if (!row) break;
    const stored = (
      await pool.query<Record<string, unknown>>(
        "SELECT body FROM token_analysis_report_revisions WHERE run_id=$1 ORDER BY revision DESC LIMIT 1",
        [row["id"]],
      )
    ).rows[0];
    const previous = stored ? analysisSnapshotSchema.parse(stored["body"]) : null,
      input = analysisInputSchema.parse(row["input"]);
    const target = previous?.target ?? emptyTarget(input.address);
    const now = new Date().toISOString();
    const missing = new AnalysisMetricEngine(target, now);
    const settled = previous?.modules.filter(({ status }) => status !== "collecting").map(({ moduleId }) => moduleId) ?? [];
    const observed = new Set(previous?.metrics.filter((metric) =>
      metric.availability !== "unavailable" ||
      (metric.reasonCode !== "not_indexed" && metric.reasonCode !== "insufficient_observations"),
    ).map(({ id }) => id));
    for (const metric of analysisMetricRegistry)
      if (!observed.has(metric.id) && !settled.includes(metric.moduleId)) missing.missing(metric.id, "budget_exhausted");
    const terminal = assembleSnapshot({
      target,
      anchor: previous?.anchor ?? null,
      metrics: [...(previous?.metrics.filter((metric) => !missing.metrics.has(metric.id)) ?? []), ...missing.metrics.values()],
      evidence: previous?.evidence ?? [],
      rows: previous?.rows ?? [],
      historyDays: input.historyDays,
      configFingerprint: String(row["config_fingerprint"]),
      createdAt: new Date(z.date().parse(row["created_at"])).toISOString(),
      startedAt: previous?.startedAt ?? z.date().nullable().parse(row["started_at"])?.toISOString() ?? null,
      now,
      settled,
      terminal: true,
    });
    if (await tokenAnalysisRepository.publish(String(row["id"]), Number(row["state_version"]), terminal)) recovered++;
  }
  const queued = (
    await pool.query<Record<string, unknown>>(
      `SELECT r.id,r.state_version FROM token_analysis_runs r
       WHERE r.status='queued' AND r.data_validity='valid' AND r.created_at<now()-interval '10 seconds'
         AND EXISTS (SELECT 1 FROM token_analysis_requests q WHERE q.run_id=r.id AND q.cancelled_at IS NULL AND q.deleted_at IS NULL)
       ORDER BY r.created_at,r.id LIMIT 25`,
    )
  ).rows;
  for (const row of queued) await enqueueTokenAnalysisRun(String(row["id"]), Number(row["state_version"]));
  return { recovered, queued: queued.length };
}
export async function maintainTokenAnalyses() {
  const env = getEnv();
  await discoverTokenAnalysisCapabilities().catch((error: unknown) => {
    log.warn({ err: error }, "Could not refresh token analysis capabilities");
  });
  await pool.query<Record<string, unknown>>(
    "DELETE FROM token_analysis_requests WHERE created_at<now()-($1 * interval '1 day') OR deleted_at<now()-interval '1 day'",
    [env.TOKEN_ANALYSIS_REPORT_RETENTION_DAYS],
  );
  await pool.query<Record<string, unknown>>(
    "UPDATE token_analysis_evidence SET storage_ref=NULL,body=jsonb_set(body,'{originalEvidenceExpired}','true') WHERE expires_at<now() AND body->>'originalEvidenceExpired'='false'",
  );
  await pool.query<Record<string, unknown>>(
    `WITH expired AS (
       DELETE FROM token_analysis_index_cursors c WHERE touched_at<now()-($1 * interval '1 day')
       AND NOT EXISTS(SELECT 1 FROM token_analysis_requests q WHERE q.address=c.address
                      AND q.created_at>now()-($1 * interval '1 day') AND q.deleted_at IS NULL AND q.cancelled_at IS NULL)
       RETURNING chain_id,address
     )
     UPDATE token_analysis_events e SET canonical=false FROM expired c
     WHERE c.chain_id=e.chain_id AND c.address=e.address AND e.canonical`,
    [env.TOKEN_ANALYSIS_INDEX_IDLE_DAYS],
  );
  await withTransaction(async (tx) => {
    const { rows } = await tx.execute<{ id: string }>(sql`
      SELECT r.id FROM token_analysis_runs r WHERE created_at<now()-(${env.TOKEN_ANALYSIS_REPORT_RETENTION_DAYS}::int * interval '1 day')
      AND NOT EXISTS(SELECT 1 FROM token_analysis_requests q WHERE q.run_id=r.id) FOR UPDATE SKIP LOCKED
    `);
    if (rows.length) {
      await tx.execute(sql`
        DELETE FROM token_analysis_runs r WHERE r.id=ANY(${sql.param(rows.map(({ id }) => id))}::uuid[])
        AND NOT EXISTS(SELECT 1 FROM token_analysis_requests q WHERE q.run_id=r.id)
      `);
    }
  });
  await pool.query<Record<string, unknown>>(
    "DELETE FROM token_analysis_events WHERE timestamp<now()-($1 * interval '1 day')",
    [env.TOKEN_ANALYSIS_MAX_HISTORY_DAYS],
  );
  // Immutable report bodies retain their declared revision; these tables are acquisition caches.
  await pool.query("DELETE FROM token_analysis_documents WHERE expires_at<now()");
  await pool.query("DELETE FROM token_analysis_holder_snapshots WHERE created_at<now()-($1 * interval '1 day')", [
    env.TOKEN_ANALYSIS_MAX_HISTORY_DAYS,
  ]);
  await pool.query("DELETE FROM token_analysis_fund_snapshots WHERE as_of<now()-($1 * interval '1 day')", [
    env.TOKEN_ANALYSIS_MAX_HISTORY_DAYS,
  ]);
  await pool.query("DELETE FROM token_analysis_candles WHERE bucket<now()-($1 * interval '1 day')", [
    env.TOKEN_ANALYSIS_MAX_HISTORY_DAYS + 220,
  ]);
  await pool.query(
    "DELETE FROM token_analysis_series s WHERE created_at<now()-($1 * interval '1 day') AND NOT EXISTS(SELECT 1 FROM token_analysis_candles c WHERE c.series_id=s.id)",
    [env.TOKEN_ANALYSIS_MAX_HISTORY_DAYS],
  );
  await pruneEvidenceObjects(env.TOKEN_ANALYSIS_OBJECT_STORE_DIRECTORY, env.TOKEN_ANALYSIS_EVIDENCE_RETENTION_DAYS);
  const { rows: recent } = await pool.query<{ id: string; anchor_block: string; anchor_hash: string; address: string }>(
    `SELECT DISTINCT ON (anchor_block,address,anchor_hash) id,anchor_block,anchor_hash,address
     FROM token_analysis_runs
     WHERE data_validity='valid' AND anchor_block IS NOT NULL AND anchor_hash IS NOT NULL
       AND created_at>now()-interval '1 day'
     ORDER BY anchor_block,address,anchor_hash,id`,
  );
  if (!recent.length) return { maintained: true };
  const client = getRobinhoodChainClients().public;
  if ((await client.getChainId()) !== 4663) throw new Error("Analysis maintenance RPC chain mismatch");
  // Check every recent anchor, not just the newest reports on busy targets.
  // The ordered scan reuses the canonical block across all reports at a height.
  let checkedBlock: string | undefined;
  let canonicalHash: string | undefined;
  for (const row of recent) {
    const number = BigInt(row.anchor_block);
    if (checkedBlock !== row.anchor_block) {
      checkedBlock = row.anchor_block;
      canonicalHash = undefined;
      try {
        canonicalHash = (await client.getBlock({ blockNumber: number })).hash;
      } catch (error) {
        log.warn({ err: error, block: checkedBlock }, "Could not verify analysis anchor during maintenance");
      }
    }
    if (canonicalHash !== undefined && canonicalHash !== row.anchor_hash) {
      await recoverAnalysisAnchor(client, row.id, row.address, { number, hash: row.anchor_hash, canonicalHash });
    }
  }
  return { maintained: true };
}

async function pruneEvidenceObjects(root: string, retentionDays: number) {
  const directory = resolve(root, "documents");
  const entries = await opendir(directory).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  if (!entries) return;
  const cutoff = Date.now() - retentionDays * 86_400_000;
  for await (const entry of entries) {
    if (!entry.isFile() || !/^[\da-f]{64}$/.test(entry.name)) continue;
    const path = join(directory, entry.name);
    try {
      if ((await stat(path)).mtimeMs < cutoff) await unlink(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
}
