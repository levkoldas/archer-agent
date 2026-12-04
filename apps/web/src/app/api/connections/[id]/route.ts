import { z } from "zod";
import { mcpConnectionService } from "@robinhood-agent/mcp";
import {
  getRobinhoodConnection,
  listRobinhoodConnectionTools,
  setRobinhoodConnectionEnabled,
} from "@robinhood-agent/robinhood";
import { apiError } from "@/lib/api-errors";
import { consumeOrThrow, mcpConnectionMutationLimiter } from "@/lib/rate-limit";
import { disconnectRobinhoodAndDisableAutomations, hasAutonomousRobinhoodTrading } from "@/lib/robinhood-disconnect";
import { requireRecentAuthentication, requireSession, requireStepUpWithin } from "@/lib/session";

const paramsSchema = z.object({ id: z.uuid() });
const robinhoodPatchSchema = z.object({ enabled: z.boolean() }).strict();
export const runtime = "nodejs";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireSession(request);
    const { id } = paramsSchema.parse(await context.params);
    const robinhood = await getRobinhoodConnection(session.user.id);
    if (robinhood?.id === id) {
      const detail = await listRobinhoodConnectionTools(session.user.id);
      if (!detail) throw new Error("Robinhood connection was not found");
      return Response.json(detail, { headers: { "cache-control": "no-store" } });
    }
    return Response.json(await mcpConnectionService.get(session.user.id, id), {
      headers: { "cache-control": "no-store" },
    });
  } catch (error) {
    return apiError(error, { route: "/api/connections/[id]" });
  }
}

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const input: unknown = await request.json();
    const hasSensitiveChange = Boolean(
      input &&
      typeof input === "object" &&
      ("credential" in input ||
        "auth" in input ||
        "authConfig" in input ||
        "authType" in input ||
        "endpointUrl" in input),
    );
    const session = hasSensitiveChange ? await requireRecentAuthentication(request) : await requireSession(request);
    await consumeOrThrow(mcpConnectionMutationLimiter, `mcp:${session.user.id}`);
    const { id } = paramsSchema.parse(await context.params);
    const robinhood = await getRobinhoodConnection(session.user.id);
    if (robinhood?.id === id) {
      const robinhoodInput = robinhoodPatchSchema.parse(input);
      await setRobinhoodConnectionEnabled(session.user.id, robinhoodInput.enabled);
      return Response.json(await listRobinhoodConnectionTools(session.user.id), {
        headers: { "cache-control": "no-store" },
      });
    }
    return Response.json(await mcpConnectionService.update(session.user.id, id, input), {
      headers: { "cache-control": "no-store" },
    });
  } catch (error) {
    return apiError(error, { route: "/api/connections/[id]" });
  }
}

export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireRecentAuthentication(request);
    await consumeOrThrow(mcpConnectionMutationLimiter, `mcp:${session.user.id}`);
    const { id } = paramsSchema.parse(await context.params);
    const robinhood = await getRobinhoodConnection(session.user.id);
    if (robinhood?.id === id) {
      if (await hasAutonomousRobinhoodTrading(session.user.id)) requireStepUpWithin(session);
      const disabledAutomations = await disconnectRobinhoodAndDisableAutomations(session.user.id);
      return Response.json({ disconnected: true, disabledAutomations }, { headers: { "cache-control": "no-store" } });
    }
    await mcpConnectionService.remove(session.user.id, id);
    return Response.json({ disconnected: true }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return apiError(error, { route: "/api/connections/[id]" });
  }
}
