import { UnrecoverableError, type Job } from "bullmq";
import { getEnv } from "@robinhood-agent/config";
import { createLogger, hashIdentity } from "@robinhood-agent/logging";
import { deliverA2aPushJobId, executeA2aTaskJobId, getQueue, jobNames, maintainA2aConnectionJobSchema, queueNames,
  syncA2aRemoteTaskJobId } from "@robinhood-agent/queue";
import { a2aConnectionService } from "@robinhood-agent/a2a";
import { expireA2aStagedRotations, expirePushConfigs, getAgentConnectionById, taskWithinRetention } from "@robinhood-agent/a2a/internal";
import { db, schema } from "@robinhood-agent/db";
import { and, eq, inArray, isNotNull, isNull, lt, lte, ne, or, sql } from "drizzle-orm";

const log = createLogger({ component: "processor-a2a-maintenance" });

/** A2A maintenance (§20.5): agent card revalidation, credential-expiry review,
 *  staged-auth expiry, and retention purge. */
export async function processA2aMaintenance(job: Job): Promise<void> {
  const kind = job.name;
  switch (kind) {
    case jobNames.maintainA2aConnection: {
      const data = maintainA2aConnectionJobSchema.parse(job.data);
      const connection = await getAgentConnectionById(data.connectionId);
      if (!connection?.userId || connection.revokedAt || String(connection.configurationRevision) !== data.expectedConfigurationRevision) return;
      try {
        await a2aConnectionService.discover(connection.userId, connection.id, data.expectedConfigurationRevision);
      } catch (error) {
        log.warn({ connectionHash: hashIdentity(connection.id) }, "A2A connection revalidation failed");
        throw error;
      }
      return;
    }
    case "a2a-lease-recovery": {
      // Cover both expired leases and tasks whose dispatch never reached a worker.
      const stale = await db
        .select({ id: schema.a2aTask.id, stateRevision: schema.a2aTask.stateRevision })
        .from(schema.a2aTask)
        .where(
          and(
            eq(schema.a2aTask.direction, "inbound"),
            inArray(schema.a2aTask.state, ["submitted", "working"]),
            taskWithinRetention,
            or(lt(schema.a2aTask.leaseExpiresAt, sql`statement_timestamp()`),
              and(isNull(schema.a2aTask.leaseExpiresAt), lt(schema.a2aTask.updatedAt, sql`now() - interval '2 minutes'`))),
            isNull(schema.a2aTask.terminalAt),
          ),
        )
        .orderBy(sql`coalesce(${schema.a2aTask.leaseExpiresAt}, ${schema.a2aTask.updatedAt})`, schema.a2aTask.id)
        .limit(50);
      // One addBulk instead of a sequential queue.add per task.
      const queue = getQueue(queueNames.a2aTaskExecution);
      await queue.addBulk(
        stale.map((task) => {
          const expected = String(task.stateRevision);
          return {
            name: jobNames.executeA2aTask,
            data: { taskId: task.id, expectedStateRevision: expected },
            opts: { jobId: `${executeA2aTaskJobId(task.id, expected)}-recovery`, attempts: 1,
              removeOnComplete: true, removeOnFail: true },
          };
        }),
      );
      log.info({ recovered: stale.length }, "A2A lease recovery re-enqueued expired tasks");
      return;
    }
    case "a2a-card-revalidation": {
      const connection = schema.a2aAgentConnection;
      const interval = getEnv().A2A_CARD_REVALIDATE_SECONDS;
      const due = await db
        .select({ id: connection.id, configurationRevision: connection.configurationRevision })
        .from(connection)
        .where(and(
          isNotNull(connection.userId), isNull(connection.deletedAt), isNull(connection.revokedAt),
          sql`(${connection.enabled} or ${connection.status} = 'pending')`,
          or(isNull(connection.lastTestedAt), lte(connection.lastTestedAt, sql`
            statement_timestamp() - (case when ${connection.status} = 'pending' then 60 else ${interval}::int end) * interval '1 second'
          `)),
        ))
        .orderBy(sql`${connection.lastTestedAt} asc nulls first`, connection.id)
        .limit(100);
      if (due.length === 0) return;
      await getQueue(queueNames.a2aMaintenance).addBulk(due.map(({ id, configurationRevision }) => ({
        name: jobNames.maintainA2aConnection,
        data: { connectionId: id, expectedConfigurationRevision: String(configurationRevision) },
        opts: {
          // Unprioritized sweep jobs run ahead of this network-work backlog.
          priority: 1,
          deduplication: { id: `a2a-revalidate-${id}-${configurationRevision}` },
          attempts: 2, backoff: { type: "exponential", delay: 5_000 },
        },
      })));
      log.info({ scheduled: due.length }, "A2A card checks scheduled");
      return;
    }
    case "a2a-stale-outbound-sync": {
      // Successful polls refresh updatedAt even if the remote state is unchanged.
      const stale = await db
        .select({ id: schema.a2aTask.id, stateRevision: schema.a2aTask.stateRevision })
        .from(schema.a2aTask)
        .where(and(
          eq(schema.a2aTask.direction, "outbound"),
          inArray(schema.a2aTask.state, ["submitted", "working", "input_required", "auth_required"]),
          isNotNull(schema.a2aTask.userId),
          eq(schema.a2aTask.tenantId, sql`${schema.a2aTask.userId}::text`),
          isNotNull(schema.a2aTask.connectionId),
          isNotNull(schema.a2aTask.remoteTaskId),
          isNull(schema.a2aTask.failureCode),
          taskWithinRetention,
          lt(schema.a2aTask.updatedAt, sql`now() - interval '2 minutes'`),
        ))
        .orderBy(schema.a2aTask.updatedAt, schema.a2aTask.id)
        .limit(50);
      await getQueue(queueNames.a2aRemoteTaskSync).addBulk(stale.map((task) => {
        const expected = String(task.stateRevision);
        return {
          name: jobNames.syncA2aRemoteTask,
          data: { taskId: task.id, expectedStateRevision: expected },
          opts: {
            jobId: `${syncA2aRemoteTaskJobId(task.id, expected)}-recovery`,
            attempts: 8,
            backoff: { type: "exponential", delay: 30_000 },
            removeOnComplete: true,
            removeOnFail: true,
          },
        };
      }));
      log.info({ stale: stale.length }, "A2A stale outbound tasks re-enqueued for sync");
      return;
    }
    case "a2a-push-retry": {
      await expirePushConfigs();
      // Recover missed dispatch for both initial and retry attempts. The worker
      // locks the exact attempt, so racing with the outbox is harmless.
      const due = await db
        .select({ id: schema.a2aPushDelivery.id, attempt: schema.a2aPushDelivery.attempt,
          status: schema.a2aPushDelivery.status })
        .from(schema.a2aPushDelivery)
        .where(
          and(
            inArray(schema.a2aPushDelivery.status, ["pending", "retrying"]),
            lt(schema.a2aPushDelivery.nextAttemptAt, sql`now() - interval '1 minute'`),
            isNull(schema.a2aPushDelivery.completedAt),
          ),
        )
        .orderBy(schema.a2aPushDelivery.nextAttemptAt, schema.a2aPushDelivery.id)
        .limit(50);
      // One addBulk instead of a sequential queue.add per delivery.
      const queue = getQueue(queueNames.a2aPushDelivery);
      await queue.addBulk(
        due.map((delivery) => {
          const expectedAttempt = delivery.attempt + Number(delivery.status === "retrying");
          return {
            name: jobNames.deliverA2aPush,
            data: { deliveryId: delivery.id, expectedAttempt },
            opts: {
              jobId: `${deliverA2aPushJobId(delivery.id, expectedAttempt)}-recovery`,
              attempts: 3, backoff: { type: "exponential", delay: 5_000 },
              removeOnComplete: true, removeOnFail: true,
            },
          };
        }),
      );
      log.info({ due: due.length }, "A2A push retry backstop scheduled deliveries");
      return;
    }
    case "a2a-retention-purge": {
      // Skip tasks being modified and rely on their foreign-key cascades.
      // Close the owning mapped run as part of the same statement.
      const { rows: [result] } = await db.execute<{ purged: number }>(sql`
        with expired as (
          select id from a2a_tasks
          where retention_expires_at <= statement_timestamp()
            and (lease_expires_at is null or lease_expires_at <= statement_timestamp())
          order by retention_expires_at, id
          limit 200 for update skip locked
        ), purged as (
          delete from a2a_tasks as task using expired where task.id = expired.id
          returning task.agent_run_id, task.user_id, task.direction
        ), closed_runs as (
          update agent_runs as run
          set status = 'failed', completed_at = statement_timestamp(),
              error_code = 'a2a_task_expired', error_summary = 'The inbound A2A task expired'
          from purged where purged.direction = 'inbound' and run.status = 'running'
            and run.id = purged.agent_run_id and run.user_id = purged.user_id
        )
        select count(*)::int as purged from purged
      `);
      log.info({ purged: result?.purged }, "A2A retention purge complete");
      return;
    }
    case "expire-a2a-staged-auth": {
      const { expireStagedRotations: expireMcpRotations } = await import("@robinhood-agent/mcp/internal");
      const mcpExpired = await expireMcpRotations("mcp");
      const a2aExpired = await expireA2aStagedRotations();
      log.info({ mcpExpired, a2aExpired }, "expired staged OAuth rotation state");
      return;
    }
    case "a2a-credential-review": {
      const connection = schema.a2aAgentConnection;
      const result = await db.update(connection)
        .set({
          status: "auth_required",
          configurationRevision: sql`${connection.configurationRevision} + 1`,
          updatedAt: sql`statement_timestamp()`,
        })
        .where(and(
          eq(connection.status, "connected"), isNull(connection.deletedAt), isNull(connection.revokedAt),
          ne(connection.authType, "none"), lte(connection.credentialExpiresAt, sql`statement_timestamp()`),
        ));
      log.info({ updated: result.rowCount }, "marked A2A connections with expired credentials");
      return;
    }
    default:
      throw new UnrecoverableError(`Unknown A2A maintenance job: ${kind}`);
  }
}
