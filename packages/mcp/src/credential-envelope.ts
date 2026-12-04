import {
  activeJweKid,
  decryptJsonEnvelopeWithMeta,
  encryptJsonEnvelope,
  keyedCredentialFingerprint,
} from "@robinhood-agent/crypto";
import {
  oauthCredentialEnvelopeSchema,
  staticCredentialEnvelopeSchema,
  type OAuthCredentialEnvelope,
  type StaticCredentialEnvelope,
} from "./schemas.js";

export type McpCredentialEnvelope = OAuthCredentialEnvelope | StaticCredentialEnvelope;
type WithoutKeyId<T> = T extends unknown ? Omit<T, "keyId"> & { keyId?: string } : never;
type McpCredentialEnvelopeInput = WithoutKeyId<McpCredentialEnvelope>;

export function credentialFingerprint(input: {
  connectionId: string;
  endpointOrigin: string;
  authType: string;
  headerName?: string;
  secret?: string;
}): string {
  return keyedCredentialFingerprint(
    [input.connectionId, input.endpointOrigin, input.authType, input.headerName ?? "", input.secret ?? "none"].join(
      "\u0000",
    ),
  );
}

export async function encryptCredentialEnvelope(
  payload: McpCredentialEnvelopeInput,
): Promise<{ envelope: string; kid: string }> {
  const kid = activeJweKid();
  const boundPayload = { ...payload, keyId: kid };
  const parsed =
    payload.type === "oauth2"
      ? oauthCredentialEnvelopeSchema.parse(boundPayload)
      : staticCredentialEnvelopeSchema.parse(boundPayload);
  return { envelope: await encryptJsonEnvelope(parsed), kid };
}

export async function decryptCredentialEnvelope(
  encrypted: string,
  expected: {
    userId: string;
    connectionId: string;
    endpointOrigin: string;
    authType: Exclude<McpCredentialEnvelope["type"], "none">;
    authFingerprint: string;
    credentialKid: string | null;
  },
): Promise<{ payload: McpCredentialEnvelope; reencrypted?: { envelope: string; kid: string } }> {
  const decoded = await decryptJsonEnvelopeWithMeta<unknown>(encrypted);
  const parsed = staticCredentialEnvelopeSchema.safeParse(decoded.payload);
  const payload = parsed.success ? parsed.data : oauthCredentialEnvelopeSchema.parse(decoded.payload);
  if (
    payload.keyId !== decoded.kid ||
    decoded.kid !== expected.credentialKid ||
    payload.userId !== expected.userId ||
    payload.connectionId !== expected.connectionId ||
    payload.endpointOrigin !== expected.endpointOrigin ||
    payload.type !== expected.authType ||
    payload.authFingerprint !== expected.authFingerprint ||
    (payload.type === "oauth2" && new URL(payload.resource).origin !== expected.endpointOrigin)
  ) {
    throw new Error("MCP credential envelope binding mismatch");
  }
  return {
    payload,
    ...(decoded.reencryptWithActive ? { reencrypted: await encryptCredentialEnvelope(payload) } : {}),
  };
}
