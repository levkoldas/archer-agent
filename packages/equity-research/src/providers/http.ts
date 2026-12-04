/** Retry-After accepts either a delay in seconds or an HTTP date. */
export function parseRetryAfter(value: string | null, now = Date.now()): number | null {
  if (!value) return null;
  if (/^\d+(?:\.\d+)?$/.test(value)) return Math.min(Number(value), 3_600);
  if (!/^[A-Za-z]{3}/.test(value)) return null;
  const at = Date.parse(value);
  return Number.isFinite(at) ? Math.max(0, Math.min((at - now) / 1_000, 3_600)) : null;
}

type BoundedBodyReader = {
  read(): Promise<unknown>;
  cancel(): Promise<unknown>;
  releaseLock(): void;
};

type BoundedBodyStream = {
  getReader(): BoundedBodyReader;
};

function isBoundedBodyStream(value: unknown): value is BoundedBodyStream {
  return typeof value === "object" && value !== null && "getReader" in value && typeof value.getReader === "function";
}

function isByteReadResult(value: unknown): value is { done: boolean; value?: Uint8Array } {
  if (typeof value !== "object" || value === null || !("done" in value) || typeof value.done !== "boolean") {
    return false;
  }
  return value.done || ("value" in value && value.value instanceof Uint8Array);
}

/** Read a fetch body without ever buffering more than the configured limit. */
export async function readBoundedBody(
  response: Response,
  maxBytes: number,
  tooLarge: () => Error,
): Promise<Uint8Array> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) throw tooLarge();
  const body: unknown = response.body;
  if (!isBoundedBodyStream(body)) return new Uint8Array();
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const result = await reader.read();
      if (!isByteReadResult(result)) throw new TypeError("Fetch body returned a non-byte chunk");
      if (result.done) break;
      const value = result.value;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw tooLarge();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const result = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}
