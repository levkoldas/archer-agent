import { z } from "zod";
import { getNextMillis } from "bullmq";
import { executionPlanTransportSchema } from "@robinhood-agent/chain/plans";
import { STOCK_TOKEN_CHAIN_ID } from "@robinhood-agent/db";
import { strictTradeIntentInputSchema } from "@robinhood-agent/trading";

const thresholdSchema = z.string().trim().max(64)
  .regex(/^(?:0*[1-9]\d*)(?:\.\d+)?$|^0\.0*[1-9]\d*$/, "must be a positive decimal string");
/**
 * Supported deterministic automation definitions (§12.1, §40). Ambiguous
 * strategies are rejected with an explanation of the supported deterministic
 * form. Chain automations reuse the same scheduler/evaluation machinery as
 * brokerage automations.
 */

const cronScheduleSchema = z.strictObject({
  kind: z.literal("cron"),
  pattern: z.string().trim().min(9).max(128),
  timezone: z.string().trim().min(1).max(128),
}).superRefine(({ pattern, timezone }, ctx) => {
  try {
    new Intl.DateTimeFormat("en", { timeZone: timezone });
  } catch {
    ctx.addIssue({ code: "custom", path: ["timezone"], message: "Use a valid IANA time zone" });
    return;
  }
  // BullMQ does not pass a seed to cron-parser; H picks a new value on
  // each parse, so the scheduler and the stored cursor would disagree.
  if (/(?:^|[^A-Z])H(?=$|[^A-Z])/i.test(pattern)) {
    ctx.addIssue({ code: "custom", path: ["pattern"], message: "Use fixed cron fields; randomized H fields are not supported" });
    return;
  }
  try {
    if (getNextMillis(Date.now(), { pattern, tz: timezone }) !== undefined) return;
  } catch {
    // BullMQ uses this same parser to schedule cron jobs.
  }
  ctx.addIssue({ code: "custom", path: ["pattern"], message: "Use a valid recurring cron expression" });
});

const cronOrIntervalSchema = z.discriminatedUnion("kind", [
  cronScheduleSchema,
  z.strictObject({ kind: z.literal("interval"), every: z.number().int().min(60_000).max(86_400_000) }),
]);

const automationTradeActionSchema = strictTradeIntentInputSchema.refine(
  (action) => !("extendedHours" in action && action.extendedHours),
  { path: ["extendedHours"], message: "Automation trade intents only support regular trading hours" },
);

const scheduledOrderDefinitionSchema = z.strictObject({
  type: z.literal("scheduled_order"),
  schedule: cronOrIntervalSchema,
  action: automationTradeActionSchema,
});

const priceConditionDefinitionSchema = z.strictObject({
  type: z.literal("price_condition"),
  symbol: z
    .string()
    .trim()
    .min(1)
    .max(64),
  comparator: z.enum(["lte", "gte"]),
  threshold: thresholdSchema,
  evaluationIntervalSeconds: z.number().int().min(60).max(86_400).default(300),
  action: automationTradeActionSchema,
  oneShot: z.boolean().default(true),
}).superRefine((definition, ctx) => {
  const { action, symbol } = definition;
  if (action.assetClass === "option") {
    ctx.addIssue({ code: "custom", path: ["action", "assetClass"], message: "Option quotes cannot trigger automations" });
  } else if (action.assetClass === "crypto" && action.currencyPairId.toLowerCase() !== symbol.toLowerCase()) {
    ctx.addIssue({ code: "custom", path: ["symbol"], message: "Use the order's Robinhood crypto currency pair ID as the price source" });
  } else if (action.assetClass === "equity" && symbol.length > 16) {
    ctx.addIssue({ code: "custom", path: ["symbol"], message: "Use a valid equity symbol" });
  }
});
export type PriceConditionDefinition = z.infer<typeof priceConditionDefinitionSchema>;

export const brokerageAutomationDefinitionSchema = z.discriminatedUnion("type", [
  scheduledOrderDefinitionSchema,
  priceConditionDefinitionSchema,
]);

// ---------------------------------------------------------------------------
// Chain automation definitions (§40)
// ---------------------------------------------------------------------------

// Validate the canonical transport but keep its hex strings for JSON persistence.
const chainPlanSchema = z.custom<z.input<typeof executionPlanTransportSchema>>(
  (plan) => executionPlanTransportSchema.safeParse(plan).success, "Invalid chain execution plan",
).refine((plan) => plan.chainId === STOCK_TOKEN_CHAIN_ID &&
  plan.type !== "provider_authorization" && !(plan.type === "batch_transaction" && plan.walletNative),
  "This execution plan is not supported for Robinhood Chain automation");

const chainActionDefinitionBaseSchema = z.object({
  chainId: z.number().int().positive().optional(),
  from: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
  actionClass: z.enum([
    "transfer",
    "swap",
    "token_approval",
    "bridge",
    "liquidity",
    "lending",
    "borrowing",
    "perpetuals",
    "contract_call",
    "contract_deployment",
    "token_launch",
  ]),
  kind: z.string().min(1),
  protocol: z.string().optional(),
  target: z.string().optional(),
  plan: chainPlanSchema,
}).strict().superRefine(({ chainId, from, plan }, ctx) => {
  if (chainId !== undefined && chainId !== plan.chainId) {
    ctx.addIssue({ code: "custom", path: ["chainId"], message: "Action chain must match its execution plan" });
  }
  const signer = plan.type === "user_operation" ? plan.sender : "from" in plan ? plan.from : undefined;
  if (signer && signer.toLowerCase() !== from.toLowerCase()) {
    ctx.addIssue({ code: "custom", path: ["from"], message: "Action wallet must match its execution plan" });
  }
});

const scheduledChainActionDefinitionSchema = z.strictObject({
  type: z.literal("scheduled_chain_action"),
  schedule: cronOrIntervalSchema,
  action: chainActionDefinitionBaseSchema,
});

const chainPriceConditionDefinitionSchema = z.strictObject({
  type: z.literal("chain_price_condition"),
  symbol: z.string().trim().min(1).max(32),
  comparator: z.enum(["lte", "gte"]),
  threshold: thresholdSchema,
  evaluationIntervalSeconds: z.number().int().min(60).max(86_400).default(300),
  action: chainActionDefinitionBaseSchema,
  oneShot: z.boolean().default(true),
});

const dcaSwapDefinitionSchema = z.object({
  type: z.literal("dca_swap"),
  schedule: cronOrIntervalSchema,
  sellToken: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
  buyToken: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
  amount: thresholdSchema,
  provider: z.enum(["best", "uniswap", "uniswapx"]).default("best"),
  maxSlippageBps: z.number().int().min(0).max(10_000).default(100),
  endCondition: z.literal("never").default("never"),
}).strict().refine(({ sellToken, buyToken }) => sellToken.toLowerCase() !== buyToken.toLowerCase(),
  "DCA source and destination tokens must differ");

export const chainAutomationDefinitionSchema = z.discriminatedUnion("type", [
  scheduledChainActionDefinitionSchema,
  chainPriceConditionDefinitionSchema,
  dcaSwapDefinitionSchema,
]);
export type ChainAutomationDefinition = z.infer<typeof chainAutomationDefinitionSchema>;

export const automationDefinitionSchema = z.discriminatedUnion("type", [
  ...brokerageAutomationDefinitionSchema.options,
  ...chainAutomationDefinitionSchema.options,
]);
export type AutomationDefinition = z.infer<typeof automationDefinitionSchema>;

export function isChainAutomationDefinition(def: AutomationDefinition): def is ChainAutomationDefinition {
  return def.type !== "scheduled_order" && def.type !== "price_condition";
}