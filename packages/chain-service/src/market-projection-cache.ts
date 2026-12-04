import type { z } from "zod";
import { getEnv } from "@robinhood-agent/config";
import { readExternalRevision } from "@robinhood-agent/db";
import { externalReadCache, recordExternalReadEvent, fingerprint, jsonCodec, policy } from "@robinhood-agent/cache";

export async function withMarketRevisions<T>(chainId: number, resource: string, read: (revision: string) => Promise<T>): Promise<T> {
  const id = `chain:${chainId}`;
  const revisions = async () => (await Promise.all([
    readExternalRevision({ kind: "chain_registry", id }),
    readExternalRevision({ kind: "dex_projection", id }),
  ])).join(":");
  for (let attempt = 0; attempt < 2; attempt++) {
    const before = await revisions();
    const result = await read(before);
    if (before === await revisions()) return result;
    recordExternalReadEvent({ policy: `projection.${resource}`, provider: "local-market", outcome: "revision_retry", durationMs: 0 });
  }
  throw new Error("Market projection changed concurrently; retry shortly");
}

export function marketProjection<T>(
  chainId: number,
  resource: string,
  args: unknown,
  decoder: z.ZodType<T>,
  loader: () => Promise<T>,
  freshnessDeadline: (value: T) => number,
): Promise<T> {
  const identity = {
    environment: getEnv().NODE_ENV, provider: "local-market", operation: resource,
    configuration: fingerprint(chainId), decoderVersion: "2", scope: "public" as const,
    arguments: { request: fingerprint(args) },
  };
  return withMarketRevisions(chainId, resource, async revision => {
    const result = await externalReadCache.read({
      identity: { ...identity, revision },
      policy: policy(`projection.${resource}`, 60_000), codec: jsonCodec(decoder),
      loader: async () => {
        const payload = await loader();
        return { payload, freshUntil: new Date(freshnessDeadline(payload)).toISOString() };
      },
    });
    return result.observation.payload;
  });
}
