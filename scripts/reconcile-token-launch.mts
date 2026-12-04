import { eq, or } from "drizzle-orm";
import { z } from "zod";
import { closeDatabase, db, schema } from "@robinhood-agent/db";
import { reconcileTokenLaunch } from "@robinhood-agent/chain-service";
import { closeValkeyConnections } from "@robinhood-agent/queue";

const hashSchema = z.string().regex(/^0x[0-9a-fA-F]{64}$/).transform((value) => value.toLowerCase());
const hashIndex = process.argv.indexOf("--hash");
const hash = hashSchema.parse(hashIndex >= 0 ? process.argv[hashIndex + 1] : undefined);

try {
  const launch = (
    await db
      .select({ id: schema.tokenLaunch.id, status: schema.tokenLaunch.status })
      .from(schema.tokenLaunch)
      .leftJoin(schema.chainActionIntent, eq(schema.chainActionIntent.id, schema.tokenLaunch.transactionPlanId))
      .where(or(eq(schema.tokenLaunch.transactionHash, hash), eq(schema.chainActionIntent.txHash, hash)))
      .limit(1)
  )[0];
  if (!launch) throw new Error("No token launch is recorded for that transaction hash");
  const outcome = await reconcileTokenLaunch(launch.id);
  process.stdout.write(`${JSON.stringify({ hash, previousStatus: launch.status, outcome })}\n`);
} finally {
  await Promise.allSettled([closeDatabase(), closeValkeyConnections()]);
}
