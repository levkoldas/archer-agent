import { z } from "zod";
export const observationSchema = z
  .object({
    originRequestStartedAt: z.iso.datetime(),
    originObservedAt: z.iso.datetime(),
    sourceAsOf: z.iso.datetime().nullable(),
    freshUntil: z.iso.datetime(),
    sourceBlock: z
      .object({ number: z.string(), hash: z.string(), selector: z.enum(["hash", "height"]) })
      .strict()
      .optional(),
    payload: z.json(),
  })
  .strict();
export type ProviderObservation<T> = Omit<z.infer<typeof observationSchema>, "payload"> & { payload: T };
export type CacheOutcome =
  | "fresh_hit"
  | "local_join"
  | "lease_wait"
  | "miss"
  | "bypass_strict"
  | "bypass_sample"
  | "bypass_policy"
  | "bypass_mutation"
  | "bypass_isolated"
  | "rejected_schema"
  | "rejected_semantic"
  | "skipped_oversize"
  | "cache_unavailable"
  | "lease_lost"
  | "origin_error"
  | "overload"
  | "origin_call"
  | "origin_success"
  | "rate_limit_error"
  | "revision_retry"
  | "transport_attempt";
export type ReadResult<T> = { observation: ProviderObservation<T>; cacheOutcome: CacheOutcome };
export type CacheCodec<T> = { encode(value: T): unknown; decode(value: unknown): T };
export function jsonCodec<T>(schema: z.ZodType<T>): CacheCodec<T> {
  return { encode: (value) => schema.parse(value), decode: (value) => schema.parse(value) };
}
export const envelopeSchema = z
  .object({
    schemaVersion: z.literal(2),
    policyVersion: z.number().int().positive(),
    keyDigest: z.string().regex(/^[a-f0-9]{64}$/),
    kind: z.literal("success"),
    observation: observationSchema,
  })
  .strict();
