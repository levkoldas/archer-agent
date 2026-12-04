import { Role, type SendMessageRequest } from "@a2a-js/sdk";
import { normalizeInboundParts } from "./data-release.js";
import { A2aError } from "./errors.js";
import { inboundPolicyForSkill } from "./inbound-skill-policy.js";
import type { A2aPrincipalContext } from "./principal-context.js";
import { A2aTaskService } from "./task-service.js";
import { historyLimit } from "./task-store.js";

const taskService = new A2aTaskService();

/** Translates a wire message into a durable command; model execution is worker-owned. */
export async function submitMessage(principal: A2aPrincipalContext, request: SendMessageRequest) {
  const message = request.message;
  if (!message?.messageId || message.role !== Role.ROLE_USER || !message.parts.length) {
    throw new A2aError("a2a_malformed_request");
  }
  const metadata: Record<string, unknown> = request.metadata ?? {};
  const skillId = typeof metadata["skillId"] === "string" ? metadata["skillId"] : undefined;
  if (skillId && (!inboundPolicyForSkill(skillId) ||
      (skillId !== "archer-capabilities" && !principal.skillScopes.includes(`a2a:skill:${skillId}`)))) {
    throw new A2aError("a2a_insufficient_scope", { status: 403 });
  }
  const conf = request.configuration;
  if (conf?.taskPushNotificationConfig && !principal.operationScopes.includes("a2a:push:manage")) {
    throw new A2aError("a2a_insufficient_scope", { status: 403 });
  }
  const modes = conf?.acceptedOutputModes?.filter(
    (mode): mode is "text/plain" | "application/json" => mode === "text/plain" || mode === "application/json",
  );
  const idempotencyKey = metadata["idempotencyKey"];
  return taskService.createOrResumeTask(principal, {
    ...(message.taskId ? { taskId: message.taskId } : {}),
    ...(message.contextId ? { contextId: message.contextId } : {}),
    ...(skillId ? { skillId } : {}),
    ...(typeof idempotencyKey === "string" && idempotencyKey ? { idempotencyKey } : {}),
    messageId: message.messageId,
    initialMessageParts: normalizeInboundParts(message.parts),
    acceptedOutputModes: modes?.length ? modes : ["text/plain"],
    ...(conf?.historyLength === undefined ? {} : { historyLength: historyLimit(conf.historyLength) }),
    requestMetadata: metadata,
  }, conf?.taskPushNotificationConfig);
}
