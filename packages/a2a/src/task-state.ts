import { A2A_TASK_TERMINAL_STATES, type A2aTaskState } from "./constants.js";
import { A2aError } from "./errors.js";

/**
 * Task state machine (§11.2). Externally the exact A2A states are supported;
 * `UNSPECIFIED` is a query/default sentinel and is never persisted as an
 * active state. `INPUT_REQUIRED`/`AUTH_REQUIRED` are interrupted (nonterminal)
 * and only resume from explicit valid follow-up.
 */

const TERMINAL = new Set<string>(A2A_TASK_TERMINAL_STATES);

const ALLOWED: Record<A2aTaskState, readonly A2aTaskState[]> = {
  submitted: ["working", "rejected", "canceled"],
  working: ["completed", "failed", "canceled", "input_required", "auth_required"],
  input_required: ["working", "canceled"],
  auth_required: ["working", "canceled"],
  completed: [],
  failed: [],
  canceled: [],
  rejected: [],
};

export function isTerminalState(state: A2aTaskState): boolean {
  return TERMINAL.has(state);
}

export function isInterruptedState(state: A2aTaskState): boolean {
  return state === "input_required" || state === "auth_required";
}

export function assertTransition(current: A2aTaskState, next: A2aTaskState): void {
  if (current === next) return;
  if (!ALLOWED[current]?.includes(next)) {
    throw new A2aError("a2a_task_state_conflict", { status: 409, detail: `${current} -> ${next}` });
  }
}

/** Remote snapshots can omit intermediate transitions, including a resume. */
export function canObserveOutboundState(current: A2aTaskState, observed: A2aTaskState): boolean {
  return current === observed || (!isTerminalState(current) && observed !== "submitted");
}

export function normalizedState(state: string): A2aTaskState {
  switch (state) {
    case "TASK_STATE_SUBMITTED":
    case "submitted":
      return "submitted";
    case "TASK_STATE_WORKING":
    case "working":
      return "working";
    case "TASK_STATE_COMPLETED":
    case "completed":
      return "completed";
    case "TASK_STATE_FAILED":
    case "failed":
      return "failed";
    case "TASK_STATE_CANCELED":
    case "canceled":
      return "canceled";
    case "TASK_STATE_INPUT_REQUIRED":
    case "input_required":
      return "input_required";
    case "TASK_STATE_REJECTED":
    case "rejected":
      return "rejected";
    case "TASK_STATE_AUTH_REQUIRED":
    case "auth_required":
      return "auth_required";
    default:
      throw new A2aError("a2a_malformed_request");
  }
}
