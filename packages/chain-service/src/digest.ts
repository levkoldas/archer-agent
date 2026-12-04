/**
 * Canonical approval digest (§14). An approval binds exact economics and
 * calldata: chain id, execution account, action kind/schema, protocol, target
 * addresses, calldata hashes, values, input/output bounds, slippage,
 * recipient, spender, allowance change, bridge destination, route provider,
 * quote id/expiry, simulation block/digest, deployment/version, policy
 * version, execution mode and session id.
 *
 * The digest is a domain-separated SHA-256 over the RFC 8785 canonical
 * serialization (recursively sorted keys, bigint → 0x-hex, lowercased byte
 * strings). `simulationHash` is one field inside the material — it is never
 * itself the approval digest. Every approval row, signing-payload endpoint
 * and execution endpoint verifies the exact same digest.
 */
import { canonicalSerialize, domainHashedHex, hashHex } from "@robinhood-agent/chain";

export { canonicalSerialize, hashHex };

interface ChainProtocolDeploymentIdentity {
  /** Registry/verification generation this binding refers to. */
  registryGeneration?: number;
  /** Runtime bytecode hash of the target contract. */
  bytecodeHash?: string;
  /** Proxy implementation address when the target is a proxy. */
  implementationAddress?: string;
}

export interface ChainApprovalMaterial {
  chainId: number;
  executionAccount: string;
  actionKind: string;
  schemaVersion: number;
  /** Canonical plan hash binding every byte that affects execution. */
  planHash: string;
  protocol?: string;
  target?: string;
  /** calldata hash for every call. */
  calldataHashes: string[];
  /** native value for every call. */
  nativeValues: string[];
  inputToken?: string;
  inputMaximum?: string;
  outputToken?: string;
  outputMinimum?: string;
  slippageBps?: number;
  recipient?: string;
  spender?: string;
  allowanceChange?: string;
  bridgeDestinationChainId?: number;
  routeProvider?: string;
  quoteId?: string;
  quoteExpiresAt?: string;
  simulationBlock?: string;
  simulationHash?: string;
  protocolDeploymentVersion?: string;
  protocolDeployment?: ChainProtocolDeploymentIdentity;
  policyVersion?: number;
  executionMode?: string;
  sessionId?: string;
  /** Effective approval expiry (min of application TTL / quote / authorization). */
  effectiveExpiresAt?: string;
}

/** Domain-separated SHA-256 approval digest over canonical material (§14). */
export function chainApprovalDigest(material: ChainApprovalMaterial): string {
  return domainHashedHex("archer:robinhood-chain:approval:v2:", material);
}

/** Stable fingerprint of a normalized document for comparison/validation. */
export function planInputHash(normalized: unknown): string {
  return domainHashedHex("archer:robinhood-chain:normalized:v1:", normalized);
}
