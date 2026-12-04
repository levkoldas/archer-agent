/**
 * Execution-plan abstraction (§11). Every protocol adapter must ultimately
 * produce one of these application-owned plans; no agent tool ever submits a
 * raw state-changing operation directly. Plans are immutable once approved.
 *
 * Validation boundary: `validateExecutionPlan` / `planFromStorage` /
 * `planFromTransport` are STRICT discriminated decoders. Unknown fields are
 * rejected, addresses/hex must match exact formats, bigints must be
 * non-negative, batch size and calldata length are bounded, and each plan
 * type's structural invariants are enforced. A plan that does not conform is
 * never persisted or executed.
 */
import { z } from "zod";
import type { Address, Hex } from "viem";
import { canonicalSerialize, domainHashedHex } from "./canonical.js";

const addressPattern = /^0x[0-9a-fA-F]{40}$/;
const hexPattern = /^0x(?:[0-9a-fA-F]{2})*$/;
const nonNegativeBigint = z.bigint().refine((value) => value >= 0n, "value must be non-negative");
const boundedHex = (maxBytes: number) =>
  z
    .string()
    .regex(hexPattern, "must be 0x-prefixed, byte-aligned hex")
    .refine((value) => (value.length - 2) / 2 <= maxBytes, `calldata exceeds ${maxBytes} bytes`);

const MAX_BATCH_CALLS = 32;
const MAX_CALL_DATA_BYTES = 64 * 1024; // per call
const MAX_BATCH_TOTAL_BYTES = 256 * 1024; // aggregate

const callSchema = z
  .object({
    to: z.string().regex(addressPattern, "must be a 40-hex address"),
    value: nonNegativeBigint,
    data: boundedHex(MAX_CALL_DATA_BYTES),
  })
  .strict();

const transactionPlanSchema = z
  .object({
    type: z.literal("transaction"),
    chainId: z.number().int().positive(),
    from: z.string().regex(addressPattern, "must be a 40-hex address"),
    to: z.string().regex(addressPattern, "must be a 40-hex address"),
    value: nonNegativeBigint,
    data: boundedHex(MAX_CALL_DATA_BYTES),
  })
  .strict();

const batchTransactionPlanSchema = z
  .object({
    type: z.literal("batch_transaction"),
    chainId: z.number().int().positive(),
    from: z.string().regex(addressPattern, "must be a 40-hex address"),
    calls: z
      .array(callSchema)
      .min(1, "batch must contain at least one call")
      .max(MAX_BATCH_CALLS, `batch exceeds ${MAX_BATCH_CALLS} calls`)
      .refine(
        (calls) => calls.reduce((total, call) => total + (call.data.length - 2) / 2, 0) <= MAX_BATCH_TOTAL_BYTES,
        `aggregate batch calldata exceeds ${MAX_BATCH_TOTAL_BYTES} bytes`,
      ),
    /** When true the batch is submitted through EIP-5792 wallet_sendCalls. */
    walletNative: z.boolean().optional(),
  })
  .strict();

const typedDataTypesSchema = z.record(
  z.string(),
  z.array(
    z
      .object({
        name: z.string().min(1),
        type: z.string().min(1),
      })
      .strict(),
  ),
);

const typedDataPlanSchema = z
  .object({
    type: z.literal("typed_data"),
    chainId: z.number().int().positive(),
    /** EIP-712 domain (name, version, chainId, verifyingContract, salt). */
    domain: z.record(z.string(), z.unknown()),
    types: typedDataTypesSchema,
    primaryType: z.string().min(1),
    message: z.record(z.string(), z.unknown()),
    relay: z
      .object({
        provider: z.string().min(1),
        submissionPayload: z.unknown(),
      })
      .strict()
      .optional(),
  })
  .strict()
  .refine((plan) => plan.types[plan.primaryType] !== undefined, "primaryType must be declared in types");

const userOperationCallSchema = z
  .object({
    to: z.string().regex(addressPattern, "must be a 40-hex address"),
    value: nonNegativeBigint,
    data: boundedHex(MAX_CALL_DATA_BYTES),
  })
  .strict();

const userOperationPlanSchema = z
  .object({
    type: z.literal("user_operation"),
    chainId: z.number().int().positive(),
    sender: z.string().regex(addressPattern, "must be a 40-hex address"),
    /** EntryPoint address when an explicit 4337 entrypoint is used. */
    entryPoint: z.string().regex(addressPattern, "must be a 40-hex address").optional(),
    calls: z
      .array(userOperationCallSchema)
      .min(1, "user operation must contain at least one call")
      .max(MAX_BATCH_CALLS, `user operation exceeds ${MAX_BATCH_CALLS} calls`),
    /** Gas sponsorship is requested through the configured sponsor policy. */
    sponsored: z.boolean().optional(),
    /** Pay ERC-20 gas when the bundler supports it. */
    erc20Gas: z
      .object({
        token: z.string().regex(addressPattern, "must be a 40-hex address"),
        maxCost: nonNegativeBigint,
      })
      .strict()
      .optional(),
  })
  .strict();

const bridgeCallSchema = z
  .object({
    /** L2 target contract (e.g. L2GatewayRouter). */
    to: z.string().regex(addressPattern, "must be a 40-hex address"),
    data: boundedHex(MAX_CALL_DATA_BYTES),
    value: nonNegativeBigint,
  })
  .strict();

const bridgePlanSchema = z
  .object({
    type: z.literal("bridge"),
    chainId: z.number().int().positive(),
    destinationChainId: z.number().int().positive(),
    provider: z.string().min(1),
    sourceToken: z.string().regex(addressPattern, "must be a 40-hex address"),
    destinationToken: z.string().regex(addressPattern, "must be a 40-hex address"),
    amount: nonNegativeBigint,
    /** L1→L2 retryable parameters. */
    retryable: z
      .object({
        maxSubmissionFee: nonNegativeBigint,
        l2CallValue: nonNegativeBigint,
        l2CallData: boundedHex(MAX_CALL_DATA_BYTES),
        l2GasLimit: nonNegativeBigint,
      })
      .strict()
      .optional(),
    /** Underlying first-hop call (L1 deposit or L2 withdrawal). */
    sourceCall: bridgeCallSchema,
  })
  .strict();

const providerAuthorizationPlanSchema = z
  .object({
    type: z.literal("provider_authorization"),
    chainId: z.number().int().positive(),
    provider: z.enum(["lighter", "uniswapx"]),
    authorizationType: z.enum(["eip712", "provider_key", "custom"]),
    /** Provider-returned signing payload (EIP-712 document or opaque blob). */
    signingPayload: z.unknown(),
    /** Provider-specific payload for the relay/submit call after signing. */
    submissionPayload: z.unknown(),
    /** Provider-side quote/order expiry. */
    expiresAt: z.string().datetime().optional(),
  })
  .strict();

const executionPlanSchema = z.discriminatedUnion("type", [
  transactionPlanSchema,
  batchTransactionPlanSchema,
  typedDataPlanSchema,
  userOperationPlanSchema,
  bridgePlanSchema,
  providerAuthorizationPlanSchema,
]);

// ---------------------------------------------------------------------------
// Transport codec. Transport JSON represents bigints as 0x-hex strings; this
// schema-aware decode replaces the old field-name-driven heuristics.
// ---------------------------------------------------------------------------
const bigintHexTransport = z
  .string()
  .regex(/^0x(?:0|[0-9a-fA-F]+)$/, "bigint fields must be 0x-hex strings")
  .transform((value) => BigInt(value));

const transportCall = z
  .object({
    to: z.string().regex(addressPattern),
    value: bigintHexTransport,
    data: boundedHex(MAX_CALL_DATA_BYTES),
  })
  .strict();

const transactionPlanTransportSchema = z
  .object({
    type: z.literal("transaction"),
    chainId: z.number().int().positive(),
    from: z.string().regex(addressPattern),
    to: z.string().regex(addressPattern),
    value: bigintHexTransport,
    data: boundedHex(MAX_CALL_DATA_BYTES),
  })
  .strict();

const batchTransactionPlanTransportSchema = z
  .object({
    type: z.literal("batch_transaction"),
    chainId: z.number().int().positive(),
    from: z.string().regex(addressPattern),
    calls: z
      .array(transportCall)
      .min(1)
      .max(MAX_BATCH_CALLS)
      .refine(
        (calls) => calls.reduce((total, call) => total + (call.data.length - 2) / 2, 0) <= MAX_BATCH_TOTAL_BYTES,
        "aggregate batch calldata exceeds the bound",
      ),
    walletNative: z.boolean().optional(),
  })
  .strict();

const userOperationCallTransportSchema = z
  .object({
    to: z.string().regex(addressPattern),
    value: bigintHexTransport,
    data: boundedHex(MAX_CALL_DATA_BYTES),
  })
  .strict();

const userOperationPlanTransportSchema = z
  .object({
    type: z.literal("user_operation"),
    chainId: z.number().int().positive(),
    sender: z.string().regex(addressPattern),
    entryPoint: z.string().regex(addressPattern).optional(),
    calls: z.array(userOperationCallTransportSchema).min(1).max(MAX_BATCH_CALLS),
    sponsored: z.boolean().optional(),
    erc20Gas: z
      .object({
        token: z.string().regex(addressPattern),
        maxCost: bigintHexTransport,
      })
      .strict()
      .optional(),
  })
  .strict();

const bridgeCallTransportSchema = z
  .object({
    to: z.string().regex(addressPattern),
    data: boundedHex(MAX_CALL_DATA_BYTES),
    value: bigintHexTransport,
  })
  .strict();

const bridgePlanTransportSchema = z
  .object({
    type: z.literal("bridge"),
    chainId: z.number().int().positive(),
    destinationChainId: z.number().int().positive(),
    provider: z.string().min(1),
    sourceToken: z.string().regex(addressPattern),
    destinationToken: z.string().regex(addressPattern),
    amount: bigintHexTransport,
    retryable: z
      .object({
        maxSubmissionFee: bigintHexTransport,
        l2CallValue: bigintHexTransport,
        l2CallData: boundedHex(MAX_CALL_DATA_BYTES),
        l2GasLimit: bigintHexTransport,
      })
      .strict()
      .optional(),
    sourceCall: bridgeCallTransportSchema,
  })
  .strict();

const typedDataPlanTransportSchema = z
  .object({
    type: z.literal("typed_data"),
    chainId: z.number().int().positive(),
    domain: z.record(z.string(), z.unknown()),
    types: typedDataTypesSchema,
    primaryType: z.string().min(1),
    message: z.record(z.string(), z.unknown()),
    relay: z
      .object({
        provider: z.string().min(1),
        submissionPayload: z.unknown(),
      })
      .strict()
      .optional(),
  })
  .strict()
  .refine((plan) => plan.types[plan.primaryType] !== undefined, "primaryType must be declared in types");

const providerAuthorizationPlanTransportSchema = z
  .object({
    type: z.literal("provider_authorization"),
    chainId: z.number().int().positive(),
    provider: z.enum(["lighter", "uniswapx"]),
    authorizationType: z.enum(["eip712", "provider_key", "custom"]),
    signingPayload: z.unknown(),
    submissionPayload: z.unknown(),
    expiresAt: z.string().datetime().optional(),
  })
  .strict();

export const executionPlanTransportSchema = z.discriminatedUnion("type", [
  transactionPlanTransportSchema,
  batchTransactionPlanTransportSchema,
  typedDataPlanTransportSchema,
  userOperationPlanTransportSchema,
  bridgePlanTransportSchema,
  providerAuthorizationPlanTransportSchema,
]);

// ---------------------------------------------------------------------------
// Storage codec. PostgreSQL jsonb cannot hold bigint, so plans are encoded
// with a $bigint tag on the way in and decoded on the way out. The decoded
// document is then validated against the strict schema.
// ---------------------------------------------------------------------------
type StorageValue = unknown;

function encodeValue(value: unknown): StorageValue {
  if (typeof value === "bigint") return { $bigint: `0x${value.toString(16)}` };
  if (Array.isArray(value)) return value.map(encodeValue);
  if (value && typeof value === "object") {
    const result: Record<string, StorageValue> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      result[key] = encodeValue(item);
    }
    return result;
  }
  return value;
}

function decodeValue(value: StorageValue): unknown {
  if (Array.isArray(value)) return value.map(decodeValue);
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    if (typeof record["$bigint"] === "string" && Object.keys(record).length === 1) {
      return BigInt(record["$bigint"]);
    }
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(record)) result[key] = decodeValue(item);
    return result;
  }
  return value;
}

/** Encode a plan for jsonb persistence. */
export function planToStorage(plan: ExecutionPlan): Record<string, unknown> {
  validateExecutionPlan(plan); // never persist an invalid plan
  return encodeValue(plan) as Record<string, unknown>;
}

/** Decode a plan from jsonb persistence. Throws on malformed or invalid input.
 * Memoized per decoded object reference: the same stored plan is decoded and
 * re-validated many times within one execution lifecycle (execution,
 * revalidation, intents, reconciliation, proposals); the decoded value is
 * immutable, so a WeakMap keyed on the source object is safe and bounded. */
const planFromStorageCache = new WeakMap<object, ExecutionPlan>();

export function planFromStorage(value: unknown): ExecutionPlan {
  if (value !== null && typeof value === "object") {
    const cached = planFromStorageCache.get(value);
    if (cached) return cached;
    const plan = validateExecutionPlan(decodeValue(value));
    planFromStorageCache.set(value, plan);
    return plan;
  }
  return validateExecutionPlan(decodeValue(value));
}

/** Decode a JSON-transported plan (hex-string bigints) into an ExecutionPlan. */
export function planFromTransport(value: unknown): ExecutionPlan {
  const parsed = executionPlanTransportSchema.parse(value);
  return validateExecutionPlan(parsed);
}

// ---------------------------------------------------------------------------
// Validation and hashing
// ---------------------------------------------------------------------------

/** Strictly validate a decoded plan; throws on any structural violation. */
export function validateExecutionPlan(value: unknown): ExecutionPlan {
  return executionPlanSchema.parse(value) as unknown as ExecutionPlan;
}

/**
 * Canonical plan hash (§14). Binds every byte that affects execution for the
 * plan type: calldata/values for transaction families, the canonical EIP-712
 * domain/types/primary/message plus relay payload for typed-data intents, the
 * signing+submission payloads for provider authorizations, and the sender /
 * entry point / calls / gas fields for user operations.
 */
export function planHash(plan: ExecutionPlan): string {
  return domainHashedHex("archer:robinhood-chain:plan:v1:", plan);
}

export { canonicalSerialize };

// ---------------------------------------------------------------------------
// Types (unchanged surface; validated by the schemas above)
// ---------------------------------------------------------------------------
export interface TransactionPlan {
  type: "transaction";
  chainId: number;
  from: Address;
  to: Address;
  value: bigint;
  data: Hex;
}

interface BatchCall {
  to: Address;
  value: bigint;
  data: Hex;
}

export interface BatchTransactionPlan {
  type: "batch_transaction";
  chainId: number;
  from: Address;
  calls: BatchCall[];
  /** When true the batch is submitted through EIP-5792 wallet_sendCalls. */
  walletNative?: boolean;
}

export interface TypedDataPlan {
  type: "typed_data";
  chainId: number;
  /** EIP-712 domain (name, version, chainId, verifyingContract, salt). */
  domain: Record<string, unknown>;
  types: Record<string, { name: string; type: string }[]>;
  primaryType: string;
  message: Record<string, unknown>;
  /**
   * Intent-based orders (UniswapX) are relayed rather than
   * broadcast as transactions. `submissionPayload` is provider-specific.
   */
  relay?: {
    provider: string;
    submissionPayload: unknown;
  };
}

interface UserOperationCall {
  to: Address;
  value: bigint;
  data: Hex;
}

export interface UserOperationPlan {
  type: "user_operation";
  chainId: number;
  sender: Address;
  /** EntryPoint address when an explicit 4337 entrypoint is used. */
  entryPoint?: Address;
  calls: UserOperationCall[];
  /** Gas sponsorship is requested through the configured sponsor policy. */
  sponsored?: boolean;
  /** Pay ERC-20 gas when the bundler supports it. */
  erc20Gas?: { token: Address; maxCost: bigint };
}

interface BridgeCall {
  /** L2 target contract (e.g. L2GatewayRouter). */
  to: Address;
  data: Hex;
  value: bigint;
}

export interface BridgePlan {
  type: "bridge";
  chainId: number;
  destinationChainId: number;
  provider: string;
  sourceToken: Address;
  destinationToken: Address;
  amount: bigint;
  /** L1→L2 retryable parameters. */
  retryable?: {
    maxSubmissionFee: bigint;
    l2CallValue: bigint;
    l2CallData: Hex;
    l2GasLimit: bigint;
  };
  /** Underlying first-hop call (L1 deposit or L2 withdrawal). */
  sourceCall: BridgeCall;
}

/**
 * Protocol-native authorization plans (Lighter, UniswapX). These are NOT
 * ordinary EVM transactions: they are signed provider orders/authorizations
 * relayed to the provider's own API. The signing payload is always
 * provider-returned verbatim — the application never invents EIP-712
 * payloads. `submissionPayload` is what the relay endpoint posts to the
 * provider.
 */
interface ProviderAuthorizationPlan {
  type: "provider_authorization";
  chainId: number;
  provider: "lighter" | "uniswapx";
  authorizationType: "eip712" | "provider_key" | "custom";
  /** Provider-returned signing payload (EIP-712 document or opaque blob). */
  signingPayload: unknown;
  /** Provider-specific payload for the relay/submit call after signing. */
  submissionPayload: unknown;
  /** Provider-side quote/order expiry. */
  expiresAt?: string;
}

export type ExecutionPlan =
  | TransactionPlan
  | BatchTransactionPlan
  | TypedDataPlan
  | UserOperationPlan
  | BridgePlan
  | ProviderAuthorizationPlan;
