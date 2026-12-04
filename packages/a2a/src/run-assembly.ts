import type { ToolSet } from "ai";
import { A2aError } from "./errors.js";
import { createDelegationTool, delegationToolName } from "./delegation-tool.js";
import type { DelegationToolRuntime } from "./delegation-tool.js";
import { selectedOutboundInterface } from "./interface-selector.js";
import { listAgentConnections, listAgentInterfaces, listAgentSkills } from "./repository.js";
import { insertA2aRunSnapshot } from "./run-snapshot.js";

/**
 * Run assembly for outbound A2A delegation (§16.4): at run creation, load
 * runtime-eligible A2A skills in aggregate queries, snapshot exact revisions/
 * fingerprints into agent_run_a2a_connections, and construct Archer-owned
 * delegation tools bound to the run/user/revision context. Disabled, deleted,
 * revoked, drifted, or revision-mismatched capabilities are excluded — the
 * invocation-time authorization check remains defense in depth (§15.9).
 */
export async function assembleA2aDelegationTools(input: {
  userId: string;
  runId: string;
}): Promise<{ tools: ToolSet }> {
  const tools: ToolSet = {};
  const connections = await listAgentConnections(input.userId);
  const eligible = connections.filter(
    (connection) =>
      connection.enabled &&
      connection.status === "connected" &&
      !connection.deletedAt &&
      !connection.revokedAt &&
      connection.trustStatus !== "verification_failed",
  );
  for (const connection of eligible) {
    const skills = await listAgentSkills(connection.id);
    const approved = skills.filter(
      (skill) =>
        skill.cardRevision === connection.cardRevision &&
        skill.permission === "allow_delegate" &&
        skill.enabled &&
        skill.driftStatus === "approved" &&
        !skill.removedAt &&
        skill.approvedFingerprint === skill.aggregateFingerprint &&
        skill.allowedDataScopes.includes("user_instruction") &&
        (skill.risk === "public_read_context" || skill.risk === "private_read_context"),
    );
    if (approved.length === 0) continue;
    const interfaces = await listAgentInterfaces(connection.id);
    const selected = selectedOutboundInterface(connection, interfaces);
    if (!selected) continue;
    const skillFingerprints = Object.fromEntries(approved.map((skill) => [skill.skillId, skill.aggregateFingerprint]));
    const runSnapshot = {
      configurationRevision: connection.configurationRevision,
      cardRevision: connection.cardRevision,
      authRevision: connection.authRevision,
      interfaceFingerprint: selected.interfaceFingerprint,
      cardFingerprint: connection.publicCardFingerprint ?? "",
      skillFingerprints,
      allowedDataScopes: ["user_instruction"],
      delegationDepthBudget: 1,
    };
    await insertA2aRunSnapshot({
      runId: input.runId,
      connectionId: connection.id,
      source: connection.source,
      catalogIdentity: connection.catalogKey ?? null,
      configurationRevision: connection.configurationRevision,
      cardRevision: connection.cardRevision,
      authRevision: connection.authRevision,
      cardFingerprint: connection.publicCardFingerprint ?? "",
      interfaceFingerprint: selected.interfaceFingerprint,
      selectedBinding: selected.binding,
      selectedProtocolVersion: selected.protocolVersion,
      approvedSkillIds: approved.map((skill) => skill.skillId),
      approvedSkillFingerprints: skillFingerprints,
      allowedDataScopePolicy: runSnapshot.allowedDataScopes,
      delegationDepthBudget: 1,
    });
    for (const skill of approved) {
      const runtime: DelegationToolRuntime = {
        userId: input.userId,
        runId: input.runId,
        connectionId: connection.id,
        skill,
        runSnapshot,
      };
      const name = delegationToolName(connection.id, skill.skillId, skill.aggregateFingerprint);
      if (tools[name]) throw new A2aError("a2a_internal_error", { status: 409, detail: "duplicate delegation tool" });
      tools[name] = createDelegationTool(runtime);
    }
  }
  return { tools };
}
