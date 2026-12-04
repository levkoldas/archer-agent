import { createHash } from "node:crypto";
import { z } from "zod";
import type { CachePolicy } from "./policy.js";

export const readIdentitySchema = z.object({
  environment: z.string(), provider: z.string(), operation: z.string(),
  configuration: z.string(), decoderVersion: z.string(), scope: z.string(),
  revision: z.string().default("0"), arguments: z.json(),
}).strict();
export type ReadIdentity = z.infer<typeof readIdentitySchema>;

/** Ordered arrays and opaque strings remain ordered and case-sensitive. */
export function canonicalJson(value: unknown): string {
  if (value === undefined) return 'undefined';
  if (value === null || typeof value !== "object") {
    if (typeof value === "number" && !Number.isFinite(value)) throw new Error("Non-finite cache identity");
    const encoded = JSON.stringify(value);
    if (encoded === undefined) throw new Error("Non-JSON cache identity");
    return encoded;
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (Object.getPrototypeOf(value) !== Object.prototype) throw new Error("Cache identity must be a plain DTO");
  return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`).join(",")}}`;
}
export const fingerprint = (value: unknown): string => createHash("sha256").update(canonicalJson(value)).digest("hex");
export function cacheKeys(identity: ReadIdentity, policy: CachePolicy) {
  const digest = fingerprint([readIdentitySchema.parse(identity), policy]);
  const prefix = `rhac:cache:external:v2:{${digest}}`;
  return { digest, value: `${prefix}:value`, lease: `${prefix}:lease` };
}
