import type { Job } from "bullmq";
import { createLogger, hashIdentity } from "@robinhood-agent/logging";
import { syncA2aRemoteTaskJobSchema } from "@robinhood-agent/queue";
import { processRemoteTaskSync } from "@robinhood-agent/a2a/internal";

const log = createLogger({ component: "processor-a2a-remote-sync" });

/** Outbound remote-task synchronization (§20.5). */
export async function processA2aRemoteSync(job: Job): Promise<void> {
  const payload = syncA2aRemoteTaskJobSchema.parse(job.data);
  await processRemoteTaskSync(payload).catch((error) => {
    log.warn({ err: error, taskHash: hashIdentity(payload.taskId) }, "A2A remote task sync attempt failed");
    throw error;
  });
}
