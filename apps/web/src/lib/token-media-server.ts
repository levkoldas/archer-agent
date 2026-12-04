import "server-only";

import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { createRequire } from "node:module";
import { Worker } from "node:worker_threads";
import { and, count, eq, gt, or, sql } from "drizzle-orm";
import { getEnv } from "@robinhood-agent/config";
import { db, schema } from "@robinhood-agent/db";
import { createLogger } from "@robinhood-agent/logging";
import { DomainError } from "@robinhood-agent/shared";
import { z } from "zod";

const log = createLogger({ component: "token-media" });
const require = createRequire(import.meta.url);
const SHARP_PATH = require.resolve("sharp");
const CID_SCHEMA = z.string().regex(/^b[a-z2-7]{20,120}$/);
const KUBO_ADD_RESPONSE = z.object({ Hash: CID_SCHEMA });
const MEDIA_RESERVATION_TTL_MS = 60_000;

type NormalizedImage = {
  data: Uint8Array;
  width: number;
  height: number;
  bytes: number;
};

function exactArrayBuffer(value: Uint8Array): ArrayBuffer {
  return value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength) as ArrayBuffer;
}

function mediaError(code: "token_media_disabled" | "token_media_invalid" | "token_media_quota" | "token_media_unavailable", status: number): DomainError {
  const messages = {
    token_media_disabled: "Token media upload is disabled",
    token_media_invalid: "The uploaded token image is invalid",
    token_media_quota: "The token media workspace quota has been reached",
    token_media_unavailable: "Token media storage is unavailable",
  } as const;
  return new DomainError(code, messages[code], status);
}

function detectedMime(bytes: Uint8Array): "image/png" | "image/jpeg" | "image/webp" | null {
  if (bytes.length >= 8 && timingSafeEqual(bytes.subarray(0, 8), Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]))) return "image/png";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length >= 12 && new TextDecoder().decode(bytes.subarray(0, 4)) === "RIFF" && new TextDecoder().decode(bytes.subarray(8, 12)) === "WEBP") return "image/webp";
  return null;
}

async function readBounded(stream: ReadableStream<Uint8Array> | null, limit: number): Promise<Uint8Array> {
  if (!stream) throw mediaError("token_media_invalid", 400);
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const result = await reader.read();
      if (result.done) break;
      total += result.value.byteLength;
      if (total > limit) {
        await reader.cancel().catch(() => undefined);
        throw mediaError("token_media_invalid", 413);
      }
      chunks.push(result.value);
    }
  } finally {
    reader.releaseLock();
  }
  const output = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return output;
}

export async function readTokenMediaUpload(request: Request): Promise<{ bytes: Uint8Array; declaredMime: string }> {
  const env = getEnv();
  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().startsWith("multipart/form-data;")) throw mediaError("token_media_invalid", 400);
  const wireLimit = env.TOKEN_MEDIA_MAX_BYTES + 64 * 1024;
  const declaredLength = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declaredLength) && declaredLength > wireLimit) throw mediaError("token_media_invalid", 413);
  const body = await readBounded(request.body, wireLimit);
  const form = await new Response(exactArrayBuffer(body), { headers: { "content-type": contentType } }).formData().catch(() => {
    throw mediaError("token_media_invalid", 400);
  });
  const file = form.get("file");
  if (!(file instanceof File) || file.size < 1 || file.size > env.TOKEN_MEDIA_MAX_BYTES) throw mediaError("token_media_invalid", 400);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const mime = detectedMime(bytes);
  if (!mime || (file.type && file.type !== mime)) throw mediaError("token_media_invalid", 400);
  return { bytes, declaredMime: mime };
}

export async function normalizeTokenImage(input: Uint8Array): Promise<NormalizedImage> {
  const env = getEnv();
  const source = exactArrayBuffer(input);
  return new Promise((resolve, reject) => {
    const worker = new Worker(
      `const { parentPort, workerData } = require("node:worker_threads");
       const sharp = require(workerData.sharpPath);
       sharp.cache(false); sharp.concurrency(1);
       parentPort.once("message", async ({ source, maxDimension, maxPixels }) => {
         try {
           const result = await sharp(Buffer.from(source), { limitInputPixels: maxPixels, pages: 1, failOn: "error" })
             .rotate()
             .resize({ width: maxDimension, height: maxDimension, fit: "inside", withoutEnlargement: true })
             .webp({ quality: 90, effort: 4 })
             .timeout({ seconds: 8 })
             .toBuffer({ resolveWithObject: true });
           const exact = result.data.buffer.slice(result.data.byteOffset, result.data.byteOffset + result.data.byteLength);
           parentPort.postMessage({ data: exact, width: result.info.width, height: result.info.height, bytes: result.info.size }, [exact]);
         } catch (error) { parentPort.postMessage({ error: error instanceof Error ? error.message : "image processing failed" }); }
       });`,
      { eval: true, workerData: { sharpPath: SHARP_PATH }, resourceLimits: { maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 32, stackSizeMb: 4 } },
    );
    const timeout = setTimeout(() => { void worker.terminate(); reject(mediaError("token_media_invalid", 422)); }, 10_000);
    worker.once("message", (message: { data?: ArrayBuffer; width?: number; height?: number; bytes?: number; error?: string }) => {
      clearTimeout(timeout);
      void worker.terminate();
      if (message.error || !message.data || !message.width || !message.height || !message.bytes) {
        reject(mediaError("token_media_invalid", 422));
        return;
      }
      const data = new Uint8Array(message.data);
      if (data.byteLength > env.TOKEN_MEDIA_MAX_BYTES) {
        reject(mediaError("token_media_invalid", 413));
        return;
      }
      resolve({ data, width: message.width, height: message.height, bytes: message.bytes });
    });
    worker.once("error", () => { clearTimeout(timeout); reject(mediaError("token_media_invalid", 422)); });
    worker.postMessage({ source, maxDimension: env.TOKEN_MEDIA_MAX_DIMENSION, maxPixels: env.TOKEN_MEDIA_MAX_DIMENSION ** 2 }, [source]);
  });
}

function kuboUrl(path: string): URL {
  const base = getEnv().KUBO_API_URL;
  if (!base) throw mediaError("token_media_disabled", 503);
  return new URL(path, base.endsWith("/") ? base : `${base}/`);
}

function kuboHeaders(): Headers {
  const headers = new Headers();
  const token = getEnv().KUBO_API_BEARER_TOKEN;
  if (token) headers.set("authorization", `Bearer ${token}`);
  return headers;
}

function publicGatewayUrl(cid: string): string {
  const base = getEnv().TOKEN_MEDIA_PUBLIC_GATEWAY;
  if (!base) throw mediaError("token_media_disabled", 503);
  return new URL(cid, base.endsWith("/") ? base : `${base}/`).href;
}

async function addToKubo(image: NormalizedImage): Promise<string> {
  const url = kuboUrl("api/v0/add");
  url.searchParams.set("pin", "true");
  url.searchParams.set("cid-version", "1");
  url.searchParams.set("raw-leaves", "true");
  url.searchParams.set("wrap-with-directory", "false");
  const form = new FormData();
  form.set("file", new Blob([exactArrayBuffer(image.data)], { type: "image/webp" }), "token.webp");
  try {
    const response = await fetch(url, {
      method: "POST",
      body: form,
      headers: kuboHeaders(),
      redirect: "error",
      signal: AbortSignal.timeout(12_000),
    });
    if (!response.ok) throw new Error(`Kubo returned ${response.status}`);
    const text = await response.text();
    const line = text.trim().split("\n").at(-1);
    return KUBO_ADD_RESPONSE.parse(JSON.parse(line ?? "{}")).Hash;
  } catch (error) {
    log.error({ err: error }, "Kubo token media add failed");
    throw mediaError("token_media_unavailable", 503);
  }
}

type TokenMediaRow = typeof schema.tokenLaunchMedia.$inferSelect;
type MediaReservation =
  | { kind: "existing"; row: TokenMediaRow }
  | { kind: "reserved"; id: string; marker: string };

async function reserveTokenMedia(userId: string, sha256: string, image: NormalizedImage): Promise<MediaReservation> {
  const env = getEnv();
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`token-media:${userId}`}, 0))`);
    const prior = (
      await tx
        .select()
        .from(schema.tokenLaunchMedia)
        .where(and(eq(schema.tokenLaunchMedia.workspaceId, userId), eq(schema.tokenLaunchMedia.sha256, sha256)))
        .limit(1)
    )[0];
    if (prior?.status === "active") return { kind: "existing", row: prior };

    const reservedAt = new Date();
    const freshAfter = new Date(reservedAt.getTime() - MEDIA_RESERVATION_TTL_MS);
    if (prior?.status === "pending" && prior.createdAt > freshAfter) {
      throw mediaError("token_media_unavailable", 409);
    }
    const [usage] = await tx
      .select({ value: count() })
      .from(schema.tokenLaunchMedia)
      .where(
        and(
          eq(schema.tokenLaunchMedia.workspaceId, userId),
          or(
            eq(schema.tokenLaunchMedia.status, "active"),
            and(eq(schema.tokenLaunchMedia.status, "pending"), gt(schema.tokenLaunchMedia.createdAt, freshAfter)),
          ),
        ),
      );
    if ((usage?.value ?? 0) >= env.TOKEN_MEDIA_MAX_ITEMS_PER_WORKSPACE) {
      throw mediaError("token_media_quota", 409);
    }

    const marker = `pending:${randomUUID()}`;
    const [reserved] = await tx
      .insert(schema.tokenLaunchMedia)
      .values({
        workspaceId: userId,
        userId,
        sha256,
        cid: marker,
        mimeType: "image/webp",
        byteLength: image.bytes,
        width: image.width,
        height: image.height,
        status: "pending",
        createdAt: reservedAt,
      })
      .onConflictDoUpdate({
        target: [schema.tokenLaunchMedia.workspaceId, schema.tokenLaunchMedia.sha256],
        set: {
          userId,
          cid: marker,
          mimeType: "image/webp",
          byteLength: image.bytes,
          width: image.width,
          height: image.height,
          status: "pending",
          createdAt: reservedAt,
        },
      })
      .returning({ id: schema.tokenLaunchMedia.id });
    if (!reserved) throw mediaError("token_media_unavailable", 503);
    return { kind: "reserved", id: reserved.id, marker };
  });
}

async function failTokenMediaReservation(id: string, marker: string): Promise<void> {
  await db
    .update(schema.tokenLaunchMedia)
    .set({ status: "failed" })
    .where(
      and(
        eq(schema.tokenLaunchMedia.id, id),
        eq(schema.tokenLaunchMedia.status, "pending"),
        eq(schema.tokenLaunchMedia.cid, marker),
      ),
    );
}

async function activateTokenMedia(
  userId: string,
  sha256: string,
  cid: string,
  image: NormalizedImage,
  reservation: Extract<MediaReservation, { kind: "reserved" }>,
): Promise<TokenMediaRow> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`token-media:${userId}`}, 0))`);
    const [stored] = await tx
      .update(schema.tokenLaunchMedia)
      .set({ cid, status: "active" })
      .where(
        and(
          eq(schema.tokenLaunchMedia.id, reservation.id),
          eq(schema.tokenLaunchMedia.status, "pending"),
          eq(schema.tokenLaunchMedia.cid, reservation.marker),
        ),
      )
      .returning();
    if (!stored) {
      const existing = (
        await tx
          .select()
          .from(schema.tokenLaunchMedia)
          .where(
            and(
              eq(schema.tokenLaunchMedia.workspaceId, userId),
              eq(schema.tokenLaunchMedia.sha256, sha256),
              eq(schema.tokenLaunchMedia.status, "active"),
            ),
          )
          .limit(1)
      )[0];
      if (existing) return existing;
      throw mediaError("token_media_unavailable", 503);
    }
    await tx.insert(schema.auditEvent).values({
      userId,
      actorType: "user",
      eventType: "token_media.stored",
      entityType: "token_launch_media",
      entityId: stored.id,
      metadataRedacted: { sha256, cid, bytes: image.bytes, width: image.width, height: image.height },
    });
    return stored;
  });
}

export async function storeTokenMedia(userId: string, image: NormalizedImage) {
  const env = getEnv();
  if (env.TOKEN_MEDIA_MODE !== "kubo") throw mediaError("token_media_disabled", 503);
  const sha256 = createHash("sha256").update(image.data).digest("hex");
  const existing = (await db.select().from(schema.tokenLaunchMedia).where(and(eq(schema.tokenLaunchMedia.workspaceId, userId), eq(schema.tokenLaunchMedia.sha256, sha256))).limit(1))[0];
  if (existing?.status === "active") return mediaView(existing.cid, existing.width, existing.height, existing.byteLength, true);
  const reservation = await reserveTokenMedia(userId, sha256, image);
  if (reservation.kind === "existing") {
    return mediaView(reservation.row.cid, reservation.row.width, reservation.row.height, reservation.row.byteLength, true);
  }
  let cid: string;
  try {
    cid = await addToKubo(image);
  } catch (error) {
    await failTokenMediaReservation(reservation.id, reservation.marker).catch((reservationError) => {
      log.error({ err: reservationError, sha256 }, "Failed to release token media reservation");
    });
    throw error;
  }
  const stored = await activateTokenMedia(userId, sha256, cid, image, reservation);
  log.info({ sha256, cid, bytes: image.bytes }, "Token media stored");
  return mediaView(stored.cid, stored.width, stored.height, stored.byteLength, false);
}

function mediaView(cid: string, width: number, height: number, bytes: number, deduplicated: boolean) {
  return { cid, uri: `ipfs://${cid}`, displayUrl: publicGatewayUrl(cid), width, height, bytes, deduplicated };
}

export async function readStoredTokenMedia(cidInput: string): Promise<{ data: Uint8Array; sha256: string } | null> {
  const cid = CID_SCHEMA.parse(cidInput);
  const row = (await db.select().from(schema.tokenLaunchMedia).where(and(eq(schema.tokenLaunchMedia.cid, cid), eq(schema.tokenLaunchMedia.status, "active"))).limit(1))[0];
  if (!row) return null;
  const url = kuboUrl("api/v0/cat");
  url.searchParams.set("arg", cid);
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: kuboHeaders(),
      redirect: "error",
      signal: AbortSignal.timeout(12_000),
    });
    if (!response.ok) throw new Error(`Kubo returned ${response.status}`);
    const data = await readBounded(response.body, Math.min(getEnv().TOKEN_MEDIA_MAX_BYTES, row.byteLength + 1_024));
    const actual = createHash("sha256").update(data).digest("hex");
    if (actual !== row.sha256) throw new Error("Kubo content hash mismatch");
    return { data, sha256: row.sha256 };
  } catch (error) {
    log.error({ err: error, cid }, "Kubo token media read failed");
    throw mediaError("token_media_unavailable", 503);
  }
}
