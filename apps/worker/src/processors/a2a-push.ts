import type { Job } from "bullmq";
import { deliverPush } from "@robinhood-agent/a2a/internal";
import { deliverA2aPushJobSchema } from "@robinhood-agent/queue";

export async function processA2aPush(job: Job): Promise<void> {
  const { deliveryId, expectedAttempt } = deliverA2aPushJobSchema.parse(job.data);
  await deliverPush(deliveryId, expectedAttempt);
}
