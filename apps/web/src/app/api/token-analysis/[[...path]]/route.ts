import { z } from "zod";
import { tokenAnalysisServices, tokenAnalysisCursorCodec } from "@robinhood-agent/chain-service";
import { tokenAnalysisCapabilities } from "@robinhood-agent/robinhood-chain";
import {
  analysisInputSchema,
  analysisSectionRequestSchema,
  analysisAddressSchema,
  analysisStatusSchema,
  NotFound,
  ValidationFailed,
} from "@robinhood-agent/shared";
import { requireSession } from "@/lib/session";
import { apiError, parseJsonRequest } from "@/lib/api-errors";
import {
  consumeOrThrow,
  tokenAnalysisReadLimiter,
  tokenAnalysisMutationLimiter,
  tokenAnalysisExportLimiter,
} from "@/lib/rate-limit";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const positive = z.coerce.number().int().positive();
const uuid = z.string().uuid();
const historySchema = z
  .object({
    cursor: z.string().max(2048).optional(),
    limit: z.coerce.number().int().min(1).max(50).default(20),
    address: analysisAddressSchema.optional(),
    status: analysisStatusSchema.optional(),
  })
  .strict();
type Context = { params: Promise<{ path?: string[] }> };
const headers = { "cache-control": "private, no-store", vary: "Cookie" };
async function handle(request: Request, context: Context) {
  try {
    const session = await requireSession(request),
      actor = session.user.id;
    const path = (await context.params).path ?? [],
      method = request.method,
      url = new URL(request.url);
    const { repository, requests, reads, exports } = tokenAnalysisServices();
    await consumeOrThrow(method === "GET" ? tokenAnalysisReadLimiter : tokenAnalysisMutationLimiter, actor);
    if (method === "GET" && path.length === 1 && path[0] === "capabilities")
      return Response.json({ chainId: 4663, providers: await tokenAnalysisCapabilities() }, { headers });
    if (path.length === 0 && method === "GET") {
      const { cursor, ...query } = historySchema.parse(Object.fromEntries(url.searchParams)),
        codec = tokenAnalysisCursorCodec(),
        scope = { actor, resource: "analysis-history", ...query };
      const before = cursor ? uuid.parse(codec.decode(scope, cursor)) : undefined;
      const result = await repository.history(actor, {
        limit: query.limit,
        ...(query.address ? { address: query.address } : {}),
        ...(query.status ? { status: query.status } : {}),
        ...(before ? { before } : {}),
      });
      return Response.json(
        {
          items: result.items.map(
            ({ analysisId, status, revision, reportUrl, target, createdAt, completedAt, coverage, dataValidity }) => ({
              analysisId,
              status,
              revision,
              reportUrl,
              target,
              createdAt,
              completedAt,
              coverage,
              dataValidity,
            }),
          ),
          nextCursor: result.nextPosition ? codec.encode(scope, result.nextPosition) : null,
        },
        { headers },
      );
    }
    if (path.length === 0 && method === "POST") {
      const key = uuid.parse(request.headers.get("idempotency-key"));
      const input = await parseJsonRequest(request, analysisInputSchema, { maxBytes: 2048 });
      return Response.json(await requests.request(actor, input, key), { status: 202, headers });
    }
    const id = uuid.parse(path[0]);
    if (method === "DELETE" && path.length === 1) {
      await repository.remove(actor, id);
      return new Response(null, { status: 204, headers });
    }
    if (method === "POST" && path.length === 2 && path[1] === "cancel") {
      await requests.cancel(actor, id);
      return Response.json(await reads.summary(actor, id), { headers });
    }
    if (method === "POST" && path.length === 2 && path[1] === "refresh") {
      const key = uuid.parse(request.headers.get("idempotency-key")),
        input = await repository.inputForRequest(actor, id);
      return Response.json(await requests.request(actor, { ...input, refresh: true }, key, id), {
        status: 202,
        headers,
      });
    }
    if (method === "GET" && (path.length === 1 || (path.length === 2 && path[1] === "summary"))) {
      const query = z.object({ revision: positive.optional() }).strict().parse(Object.fromEntries(url.searchParams));
      // This private, no-store representation includes live invalidation and
      // replacement state in addition to the immutable report revision.
      return Response.json(await reads.summary(actor, id, query.revision), { headers });
    }
    if (method === "GET" && path.length === 3 && path[1] === "sections") {
      const params: Record<string, unknown> = Object.fromEntries(url.searchParams);
      for (const field of ["revision", "limit", "rangeDays", "previousRevision"])
        if (field in params) params[field] = positive.parse(params[field]);
      const input = analysisSectionRequestSchema.parse({ ...params, analysisId: id, section: path[2] });
      return Response.json(await reads.section(actor, input), { headers });
    }
    if (method === "GET" && path.length === 3 && path[1] === "evidence") {
      const query = z.object({ revision: positive }).strict().parse(Object.fromEntries(url.searchParams));
      return Response.json(await reads.evidence(actor, id, query.revision, z.string().max(100).parse(path[2])), {
        headers,
      });
    }
    if (method === "GET" && path.length === 2 && path[1] === "export") {
      await consumeOrThrow(tokenAnalysisExportLimiter, actor);
      const query = z
        .object({ revision: positive, format: z.enum(["json", "markdown"]).default("json") })
        .strict()
        .parse(Object.fromEntries(url.searchParams));
      const body = await exports.export(actor, id, query.revision, query.format);
      return new Response(body, {
        headers: {
          ...headers,
          "content-type": query.format === "json" ? "application/json; charset=utf-8" : "text/markdown; charset=utf-8",
          "content-disposition": `attachment; filename="token-analysis-${id}-r${query.revision}.${query.format === "json" ? "json" : "md"}"`,
          "x-content-type-options": "nosniff",
        },
      });
    }
    if (!["GET", "POST", "DELETE"].includes(method)) throw new ValidationFailed("Unsupported method");
    throw new NotFound();
  } catch (error) {
    const response = apiError(error, { route: "/api/token-analysis" });
    response.headers.set("cache-control", "private, no-store");
    return response;
  }
}
export { handle as GET, handle as POST, handle as DELETE };
