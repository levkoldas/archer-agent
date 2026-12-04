import { automationDefinitionSchema, type AutomationDefinition, type AutomationRow } from "@robinhood-agent/automations";

export type AutomationView = {
  id: string;
  name: string;
  status: AutomationRow["status"];
  definition: AutomationDefinition | null;
  nextEvaluationAt: string | null;
  lastEvaluatedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

/**
 * Customer-safe automation projection. Scheduling identifiers, ownership,
 * internal version counters and other worker metadata stay server-side.
 */
export function toAutomationView(row: AutomationRow): AutomationView {
  const definition = automationDefinitionSchema.safeParse(row.definition);
  return {
    id: row.id,
    name: row.name,
    status: row.status,
    definition: definition.success && definition.data.type === row.definitionType ? definition.data : null,
    nextEvaluationAt: row.status === "active" ? row.nextEvaluationAt?.toISOString() ?? null : null,
    lastEvaluatedAt: row.lastEvaluatedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
