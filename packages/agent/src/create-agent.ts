import { ToolLoopAgent, type LanguageModel, type PrepareStepFunction, type ToolLoopAgentSettings, type ToolSet } from "ai";
import { AGENT_MAX_OUTPUT_TOKENS_PER_STEP, AGENT_MAX_STEPS } from "@robinhood-agent/config";
import { maxInteractiveSteps, PROPOSE_CHAIN_TOOL, stopWhenAwaitingApproval } from "./approvals.js";
import {
  defaultStepGroups,
  groupForStep,
  resultContainsProposalReference,
  type ToolGroup,
} from "./tool-groups.js";

type RobinhoodAgentOptions = {
  model: LanguageModel;
  tools: ToolSet;
  instructions: string;
  /**
   * Tool names grouped by risk group so prepareStep can expose only the
   * relevant group per step (§9.3).
   */
  groupTools?: Partial<Record<ToolGroup, string[]>>;
  pinned?: boolean;
  /** Force a concrete chain proposal on the first model step when the latest
   * request confirms an already-prepared immutable proposal. */
  forceChainProposalOnFirstStep?: boolean;
  /** After an execution-requested quote returns an immutable proposal, force
   * the next step to persist and prepare it instead of allowing narration. */
  forceChainProposalAfterQuote?: boolean;
  onStepEnd?: (event: unknown) => void | Promise<void>;
  onEnd?: ToolLoopAgentSettings<never, ToolSet>["onEnd"];
};

function groupToToolNames(groups: ToolGroup[], groupTools?: RobinhoodAgentOptions["groupTools"]): string[] {
  const selected = new Set<string>();
  for (const group of groups) {
    for (const name of groupTools?.[group] ?? []) selected.add(name);
  }
  if (selected.size === 0) return [];
  return [...selected];
}

/**
 * Trusted server-generated proposal detection (§6.2): only results from
 * application-owned Chain proposal tools may prepare the Chain proposal path.
 * An MCP result that merely matches a field shape is ignored.
 */
function latestStepPreparedChainProposal(steps: readonly unknown[]): boolean {
  const latest = steps[steps.length - 1] as
    | { toolResults?: Array<{ toolName?: string; output?: unknown }> }
    | undefined;
  return Boolean(
    latest?.toolResults?.some((result) => resultContainsProposalReference(result.output, result.toolName)),
  );
}

/**
 * Construct the fixed ToolLoopAgent for one run (§9.3):
 * - maximum 16 model steps;
 * - stopWhen conditions: final answer, pending user approval, step limit;
 * - prepareStep exposes only the relevant security-aware tool groups;
 * - onStepFinish/onFinish persist step and usage events (caller-supplied).
 */
export function createRobinhoodAgent(options: RobinhoodAgentOptions): ToolLoopAgent<never, ToolSet> {
  const {
    model,
    tools,
    instructions,
    groupTools,
    forceChainProposalOnFirstStep = false,
    forceChainProposalAfterQuote = false,
    onStepEnd,
    onEnd,
  } = options;
  const agent = new ToolLoopAgent<never, ToolSet>({
    id: "robinhood-agent-v1",
    model,
    maxOutputTokens: AGENT_MAX_OUTPUT_TOKENS_PER_STEP,
    instructions,
    tools,
    stopWhen: [maxInteractiveSteps(AGENT_MAX_STEPS), stopWhenAwaitingApproval()],
    prepareStep: (() => {
      // Tool-name sets are rebuilt once per agent instance instead of once per
      // model step: `Object.keys(tools)` + Set construction previously ran on
      // every step (up to AGENT_MAX_STEPS per run).
      const available = new Set(Object.keys(tools));
      const defaultGroups = defaultStepGroups();
      const defaultToolNames = new Set(groupToToolNames(defaultGroups, groupTools));
      const prepare: PrepareStepFunction<ToolSet> = ({ steps }) => {
        const forceChainProposal =
          available.has(PROPOSE_CHAIN_TOOL) &&
          ((steps.length === 0 && forceChainProposalOnFirstStep) ||
            (forceChainProposalAfterQuote && latestStepPreparedChainProposal(steps)));
        if (forceChainProposal) {
          return {
            activeTools: [PROPOSE_CHAIN_TOOL],
            toolChoice: { type: "tool" as const, toolName: PROPOSE_CHAIN_TOOL },
          };
        }

        const latestStep = steps[steps.length - 1];
        const group = latestStep ? groupForStep(latestStep) : undefined;
        const active = group ? new Set(groupToToolNames([group], groupTools)) : defaultToolNames;
        // Never expose a tool name that is not actually present in this run
        // (e.g. brokerage tools when no MCP session was established).
        return { activeTools: [...active].filter((name) => available.has(name)) };
      };
      return prepare;
    })(),
    ...(onStepEnd ? { onStepEnd } : {}),
    ...(onEnd ? { onEnd } : {}),
  });
  return agent;
}
