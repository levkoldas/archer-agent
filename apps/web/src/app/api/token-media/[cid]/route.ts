import { z } from "zod";
import { apiError } from "@/lib/api-errors";
import { readStoredTokenMedia } from "@/lib/token-media-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const paramsSchema = z.object({ cid: z.string().regex(/^b[a-z2-7]{20,120}$/) });

export async function GET(_request: Request, context: { params: Promise<{ cid: string }> }) {
  try {
    const { cid } = paramsSchema.parse(await context.params);
    const media = await readStoredTokenMedia(cid);
    if (!media) return Response.json({ error: "Image not found", code: "not_found" }, { status: 404 });
    const body = media.data.buffer.slice(media.data.byteOffset, media.data.byteOffset + media.data.byteLength) as ArrayBuffer;
    return new Response(body, {
      headers: {
        "cache-control": "public, max-age=31536000, immutable",
        "content-disposition": `inline; filename="${cid}.webp"`,
        "content-security-policy": "default-src 'none'; sandbox",
        "content-type": "image/webp",
        etag: `"sha256-${media.sha256}"`,
        "x-content-type-options": "nosniff",
      },
    });
  } catch (error) {
    return apiError(error, { route: "/api/token-media/[cid]" });
  }
}
