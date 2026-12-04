import { db, agentRunA2aConnection } from "@robinhood-agent/db";
import { eq } from "drizzle-orm";

/**
 * Run snapshot for outbound delegation authority (§10.13): forensic proof of
 * what was authorized when an Archer run began. Mirrors the MCP run snapshot
 * pattern; resume reconciles the snapshot against current revocation state.
 */
export type A2aRunSnapshotInput = {
  runId: string;
  connectionId: string;
  source: "catalog" | "custom";
  catalogIdentity: string | null;
  configurationRevision: number;
  cardRevision: number;
  authRevision: number;
  cardFingerprint: string;
  interfaceFingerprint: string;
  selectedBinding: string;
  selectedProtocolVersion: string;
  approvedSkillIds: string[];
  approvedSkillFingerprints: Record<string, string>;
  allowedDataScopePolicy: string[];
  delegationDepthBudget: number;
};

export async function insertA2aRunSnapshot(input: A2aRunSnapshotInput): Promise<void> {
  await db
    .insert(agentRunA2aConnection)
    .values({
      runId: input.runId,
      connectionId: input.connectionId,
      source: input.source,
      catalogIdentity: input.catalogIdentity,
      configurationRevisionSnapshot: input.configurationRevision,
      cardRevisionSnapshot: input.cardRevision,
      authRevisionSnapshot: input.authRevision,
      cardFingerprintSnapshot: input.cardFingerprint,
      interfaceFingerprintSnapshot: input.interfaceFingerprint,
      selectedBindingSnapshot: input.selectedBinding,
      selectedProtocolVersionSnapshot: input.selectedProtocolVersion,
      approvedSkillIdsSnapshot: input.approvedSkillIds,
      approvedSkillFingerprintsSnapshot: input.approvedSkillFingerprints,
      allowedDataScopePolicySnapshot: input.allowedDataScopePolicy,
      delegationDepthBudgetSnapshot: input.delegationDepthBudget,
    })
    .onConflictDoNothing();
}

export async function listA2aRunSnapshots(runId: string): Promise<typeof agentRunA2aConnection.$inferSelect[]> {
  return db.select().from(agentRunA2aConnection).where(eq(agentRunA2aConnection.runId, runId));
}
