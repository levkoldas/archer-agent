import { createHash } from "node:crypto";

/**
 * Nonsecret canonical auth-binding input used by protocol-specific credential
 * envelopes. Token plaintext never participates; only the nonsecret identity
 * tuple is hashed so a credential envelope can be bound to exactly one
 * connection/issuer/resource/scope/client configuration.
 */
export type CredentialBindingInput = {
  protocol: string;
  connectionId: string;
  endpointOrigin: string;
  authType: string;
  headerName?: string;
  issuer?: string;
  resource?: string;
  audience?: string;
  scopes?: readonly string[];
  clientId?: string;
  registrationIdentity?: string;
  tokenEndpointAuthMethod?: string;
  credentialType?: string;
  endpointPathHash?: string;
};

/** Deterministic nonsecret auth identity hash (hex SHA-256). */
export function credentialBindingFingerprint(input: CredentialBindingInput): string {
  const normalized: Record<string, string> = {
    protocol: input.protocol,
    connectionId: input.connectionId,
    endpointOrigin: input.endpointOrigin,
    authType: input.authType,
    headerName: input.headerName ?? "",
    issuer: input.issuer ?? "",
    resource: input.resource ?? "",
    audience: input.audience ?? "",
    scopes: [...(input.scopes ?? [])].sort().join(" "),
    clientId: input.clientId ?? "",
    registrationIdentity: input.registrationIdentity ?? "",
    tokenEndpointAuthMethod: input.tokenEndpointAuthMethod ?? "",
    credentialType: input.credentialType ?? "",
    endpointPathHash: input.endpointPathHash ?? "",
  };
  const canonical = Object.entries(normalized)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, value]) => `${key}\u0000${value}`)
    .join("\n");
  return createHash("sha256").update(canonical).digest("hex");
}
