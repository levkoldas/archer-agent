/**
 * BullMQ Job Scheduler helpers (§12.4). PostgreSQL remains authoritative; the
 * scheduler key is derived from the automation UUID so reconciliation can
 * repair drift when the queue Valkey instance is rebuilt.
 */
export function automationSchedulerKey(automationId: string): string {
  return `automation:${automationId}`;
}
