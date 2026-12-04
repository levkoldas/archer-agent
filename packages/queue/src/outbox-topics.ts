/**
 * Typed outbox topics (§20.3). Each payload references aggregate ID/revision
 * only; the consumer loads canonical state and no-ops stale events.
 */
export const outboxTopics = {
  tokenAnalysisCollectRequested: "token.analysis.collect.requested",
  tokenAnalysisIndexRequested: "token.analysis.index.requested",
  tradeOrderReconcileRequested: "order.reconciliation.requested",
  emailDeliveryRequested: "email.delivery.requested",
  conversationSummaryRequested: "conversation.summary.requested",
  chainActionReconcileRequested: "chain.action.reconciliation.requested",
  chainActionExecutionRequested: "chain.action.execution.requested",
  a2aTaskExecuteRequested: "a2a.task.execute.requested",
  a2aTaskCancelRequested: "a2a.task.cancel.requested",
  a2aRemoteTaskSyncRequested: "a2a.remote_task.sync.requested",
  a2aPushDeliverRequested: "a2a.push.deliver.requested",
} as const;
