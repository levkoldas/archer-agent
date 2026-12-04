import type {
  ListTaskPushNotificationConfigsRequest, ListTaskPushNotificationConfigsResponse, TaskPushNotificationConfig,
} from "@a2a-js/sdk";
import { getEnv } from "@robinhood-agent/config";
import { db } from "@robinhood-agent/db";
import { z } from "zod";
import { A2aError } from "./errors.js";
import type { A2aPrincipalContext } from "./principal-context.js";
import { deleteStoredPushConfig, preparePushConfig, registerPushConfig, verifyPushConfig } from "./push-repository.js";
import { getScopedTask, listPushConfigs, lockTask, type A2aPushConfigRow, type A2aTaskRow } from "./task-repository.js";

const configPageTokenSchema = z.uuid();

export const a2aPushService = {
  async create(context: A2aPrincipalContext, input: TaskPushNotificationConfig, signal?: AbortSignal): Promise<TaskPushNotificationConfig> {
    signal?.throwIfAborted();
    const task = await getScopedTask({ principalId: context.principalId, tenantId: context.tenantId, taskId: input.taskId });
    if (task.direction !== "inbound") throw new A2aError("a2a_task_not_found", { status: 404 });
    const prepared = await preparePushConfig(input);
    const pending = await db.transaction(async (tx) => {
      const locked = await lockTask(tx, task.id);
      signal?.throwIfAborted();
      if (locked.principalId !== context.principalId || locked.tenantId !== context.tenantId) {
        throw new A2aError("a2a_task_not_found", { status: 404 });
      }
      return registerPushConfig(tx, locked, prepared);
    });
    const config = await verifyPushConfig(pending, prepared.challenge, signal);
    return publicPushConfig(config, task);
  },

  async get(context: A2aPrincipalContext, taskId: string, configId: string): Promise<TaskPushNotificationConfig> {
    const task = await getScopedTask({ principalId: context.principalId, tenantId: context.tenantId, taskId });
    const config = (await listPushConfigs(task)).find((entry) => entry.configId === configId && entry.status === "active");
    if (!config) throw new A2aError("a2a_task_not_found", { status: 404 });
    return publicPushConfig(config, task);
  },

  async list(
    context: A2aPrincipalContext,
    { taskId, pageToken, pageSize }: ListTaskPushNotificationConfigsRequest,
  ): Promise<ListTaskPushNotificationConfigsResponse> {
    const maximum = getEnv().A2A_MAX_PUSH_CONFIGS_PER_TASK;
    if (!Number.isSafeInteger(pageSize) || pageSize < 0 ||
        (pageToken && !configPageTokenSchema.safeParse(pageToken).success)) {
      throw new A2aError("a2a_malformed_request", { detail: "Invalid push configuration pagination." });
    }
    const limit = pageSize === 0 ? maximum : Math.min(pageSize, maximum);
    const cursor = pageToken.toLowerCase();
    const task = await getScopedTask({ principalId: context.principalId, tenantId: context.tenantId, taskId });
    const active = (await listPushConfigs(task)).filter((config) => config.status === "active" && config.id > cursor);
    const nextPageToken = active.length > limit ? active[limit - 1]!.id : "";
    if (active.length > limit) active.length = limit;
    return { configs: active.map((config) => publicPushConfig(config, task)), nextPageToken };
  },

  async delete(context: A2aPrincipalContext, taskId: string, configId: string) {
    const task = await getScopedTask({ principalId: context.principalId, tenantId: context.tenantId, taskId });
    await db.transaction(async (tx) => {
      const locked = await lockTask(tx, task.id);
      if (locked.principalId !== context.principalId || locked.tenantId !== context.tenantId) {
        throw new A2aError("a2a_task_not_found", { status: 404 });
      }
      const config = (await listPushConfigs(locked, tx)).find((entry) => entry.configId === configId);
      if (config) await deleteStoredPushConfig(tx, config);
    });
  },
};

function publicPushConfig(config: A2aPushConfigRow, task: A2aTaskRow): TaskPushNotificationConfig {
  const scheme = config.authType.toLowerCase();
  return { tenant: task.tenantId, id: config.configId, taskId: task.localTaskId, url: config.callbackUrl, token: "",
    authentication: scheme === "basic" || scheme === "bearer" || scheme === "hmac"
      ? { scheme: config.authType, credentials: "" } : undefined };
}
