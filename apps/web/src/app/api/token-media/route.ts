import { apiError } from "@/lib/api-errors";
import { recordTokenLaunchMediaUploadMetric } from "@robinhood-agent/chain-service";
import { consumeOrThrow, tokenMediaUploadLimiter } from "@/lib/rate-limit";
import { requireSession } from "@/lib/session";
import { normalizeTokenImage, readTokenMediaUpload, storeTokenMedia } from "@/lib/token-media-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  let mime: "png" | "jpeg" | "webp" | "unknown" = "unknown";
  try {
    const session = await requireSession(request);
    await consumeOrThrow(tokenMediaUploadLimiter, `user:${session.user.id}`);
    const upload = await readTokenMediaUpload(request);
    mime = upload.declaredMime === "image/png" ? "png" : upload.declaredMime === "image/jpeg" ? "jpeg" : "webp";
    const image = await normalizeTokenImage(upload.bytes);
    const stored = await storeTokenMedia(session.user.id, image);
    await recordTokenLaunchMediaUploadMetric(stored.deduplicated ? "deduplicated" : "success", mime).catch(() => undefined);
    return Response.json(stored, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    await recordTokenLaunchMediaUploadMetric("failure", mime).catch(() => undefined);
    return apiError(error, { route: "/api/token-media" });
  }
}
