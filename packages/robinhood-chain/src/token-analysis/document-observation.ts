import { createHash } from "node:crypto";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { z } from "zod";
import { getEnv } from "@robinhood-agent/config";
import { boundedBody, externalReadCache, fingerprint, httpCacheAdmission, jsonCodec, policy } from "@robinhood-agent/cache";
import { createGuardedFetch } from "@robinhood-agent/remote-security";
import type { AnalysisCollectorContext } from "@robinhood-agent/token-analysis";
import { AnalysisProviderError } from "./http.js";

const descriptorSchema = z.object({ hash: z.string().regex(/^[a-f0-9]{64}$/), mediaType: z.string().nullable() }).strict();
type Source = { url: string; retainBody: boolean; cacheSeconds: number; format?: string };
/** Cache only a small content-addressed descriptor where reviewed policy permits retained bytes. */
export async function documentObservation(context: AnalysisCollectorContext, source: Source, revision: unknown, maxBytes: number, validate?: (bytes: Uint8Array) => void) {
  const identity = fingerprint([source, revision, context.target.addressLower, maxBytes, "document-parser-v2"]);
  return context.readMemo.read(`document:${identity}`, async signal => {
    const url = new URL(source.url);
    const directory = resolve(getEnv().TOKEN_ANALYSIS_OBJECT_STORE_DIRECTORY, "documents");
    const fetchBody = async (ownedSignal: AbortSignal) => {
      const fetcher = createGuardedFetch({ origin: url.origin, timeoutMs: 8000, maxResponseBytes: maxBytes, allowSameOriginRedirects: 2 });
      const started = performance.now();
      const response = await fetcher(url, { signal: ownedSignal, headers: { accept: source.format === "structured_facts" ? "application/json" : "application/atom+xml, application/rss+xml, text/xml, text/html, application/pdf" } });
      const timing = { receivedAt: Date.now(), responseDelayMs: performance.now() - started };
      if (!response.ok) { await response.body?.cancel(); throw new AnalysisProviderError(response.status === 429 ? "provider_rate_limited" : "provider_error", "documents"); }
      const bytes = await boundedBody(response, maxBytes, ownedSignal);
      validate?.(bytes);
      const hash = createHash("sha256").update(bytes).digest("hex");
      const observedAt = new Date().toISOString();
      const admission = httpCacheAdmission(response.headers, source.cacheSeconds * 1000, timing);
      const retained = source.retainBody && admission.persist;
      if (retained) {
        await mkdir(directory, { recursive: true, mode: 0o700 });
        await writeFile(join(directory, hash), bytes, { mode: 0o600 });
      }
      return { bytes, hash, observedAt, mediaType: response.headers.get("content-type"), admission, retained };
    };
    if (!source.retainBody || source.cacheSeconds === 0) return fetchBody(signal);
    let loaded: Awaited<ReturnType<typeof fetchBody>> | undefined;
    const cached = await externalReadCache.read({
      identity: { environment: getEnv().NODE_ENV, provider: "reviewed-document", operation: "descriptor", configuration: identity, decoderVersion: "2", scope: "public", revision: "0", arguments: {} },
      policy: policy("reviewed-document.descriptor", source.cacheSeconds * 1000), codec: jsonCodec(descriptorSchema), signal,
      loader: async ownedSignal => { loaded = await fetchBody(ownedSignal); return { payload: { hash: loaded.hash, mediaType: loaded.mediaType }, originObservedAt: loaded.observedAt, ...loaded.admission }; },
    });
    const descriptor = cached.observation.payload;
    const filename = join(directory, descriptor.hash);
    const size = await stat(filename).then(value => value.size, () => Infinity);
    const bytes = loaded?.bytes ?? (size <= maxBytes ? await readFile(filename).catch(() => null) : null);
    if (!bytes || bytes.byteLength > maxBytes || createHash("sha256").update(bytes).digest("hex") !== descriptor.hash) return fetchBody(signal);
    validate?.(bytes);
    return { bytes, hash: descriptor.hash, mediaType: descriptor.mediaType, observedAt: cached.observation.originObservedAt, retained: loaded?.retained ?? true };
  }, context.signal);
}
