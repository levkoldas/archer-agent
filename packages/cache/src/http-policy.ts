/** Conservative admission for explicitly approved HTTP adapters, not a general HTTP cache. */
export function httpCacheAdmission(
  headers: Headers,
  freshForMs: number,
  { receivedAt, responseDelayMs }: { receivedAt: number; responseDelayMs: number },
  requestHeaderNames: readonly string[] = [],
) {
  const reject = () => ({ persist: false, freshUntil: new Date(receivedAt).toISOString() });
  if (headers.has("set-cookie")) return reject();
  const vary = headers.get("vary");
  if (vary) {
    // Adapters may supply additional names only when their values are keyed.
    const keyed = new Set(["accept", "accept-encoding", ...requestHeaderNames.map(name => name.toLowerCase())]);
    if (vary.split(",").some(part => {
      const name = part.trim().toLowerCase();
      return name === "*" || !keyed.has(name);
    })) return reject();
  }

  const directives = headers.get("cache-control") ?? "";
  // Parse a list without treating commas inside quoted values as delimiters.
  const directive = /[ \t]*(?:([!#$%&'*+.^_`|~\w-]+)(?:[ \t]*=[ \t]*(?:"((?:[^"\\]|\\.)*)"|([!#$%&'*+.^_`|~\w-]+)))?)?[ \t]*(?:,|$)/gy;
  const seenLifetimes = new Set<string>();
  let lifetime = freshForMs;
  while (directive.lastIndex < directives.length) {
    const part = directive.exec(directives);
    if (!part) return reject();
    const name = part[1]?.toLowerCase();
    if (name === "no-store" || name === "no-cache" || name === "private") return reject();
    if (name === "max-age" || name === "s-maxage") {
      const seconds = part[2] ?? part[3];
      if (!seconds || !/^\d+$/.test(seconds) || seenLifetimes.has(name)) return reject();
      seenLifetimes.add(name);
      lifetime = Math.min(lifetime, Number(seconds) * 1000);
    }
  }

  const ageHeader = headers.get("age");
  if (ageHeader !== null && !/^\d+$/.test(ageHeader)) return reject();
  const age = Number(ageHeader ?? 0) * 1000;
  const date = headers.get("date");
  const originDate = date === null ? receivedAt : cacheHttpDate(date);
  if (!Number.isFinite(originDate)) return reject();
  // Explicit max-age/s-maxage take precedence over Expires. Apply the
  // reviewed application cap even if the provider authorizes a longer TTL.
  const expires = headers.get("expires");
  if (!seenLifetimes.size && expires !== null) {
    const expiry = cacheHttpDate(expires);
    if (!Number.isFinite(expiry)) return reject();
    lifetime = Math.min(lifetime, expiry - originDate);
  }
  const correctedAge = Math.max(receivedAt - originDate, age + responseDelayMs);
  const remaining = Math.max(0, lifetime - correctedAge);
  return { persist: true, freshUntil: new Date(receivedAt + remaining).toISOString() };
}

// This is an admission check, not an HTTP transport parser. Unrecognized or
// malformed dates make a response non-reusable without failing the live read.
function cacheHttpDate(value: string): number {
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toUTCString() === value ? time : NaN;
}

export async function boundedBody(response: Response, maxBytes: number, signal: AbortSignal): Promise<Uint8Array> {
  signal.throwIfAborted();
  if (Number(response.headers.get("content-length") ?? 0) > maxBytes) { await response.body?.cancel(); throw new Error("Provider response exceeds body budget"); }
  const reader = (response.body as ReadableStream<Uint8Array> | null)?.getReader();
  if (!reader) throw new Error("Provider returned an empty body");
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  let complete = false;
  const abort = () => { void reader.cancel(signal.reason).catch(() => undefined); };
  signal.addEventListener("abort", abort, { once: true });
  try {
    for (;;) {
      signal.throwIfAborted();
      const result = await reader.read();
      if (result.done) { complete = true; break; }
      const chunk: unknown = result.value;
      if (!(chunk instanceof Uint8Array)) throw new Error("Invalid provider body chunk");
      if (chunk.byteLength === 0) continue;
      bytes += chunk.byteLength;
      if (bytes > maxBytes) throw new Error("Provider response exceeds body budget");
      chunks.push(chunk);
    }
    signal.throwIfAborted();
    return chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks, bytes);
  } finally {
    signal.removeEventListener("abort", abort);
    if (!complete) await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
