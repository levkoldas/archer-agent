import { activeJweKid, decryptJsonEnvelopeWithMeta, encryptJsonEnvelope } from "@robinhood-agent/crypto";
import { credentialBindingFingerprint, type CredentialBindingInput } from "@robinhood-agent/remote-security";
import { z } from "zod";
import { a2aCredentialHeaderNameSchema } from "./schemas.js";

/**
 * A2A credential envelopes (§10.3). Versioned JWE envelopes bound to the
 * connection/auth identity; token plaintext never touches persistence columns.
 * The auth fingerprint is the nonsecret canonical binding input.
 */

export function a2aCredentialBindingFingerprint(input: CredentialBindingInput): string {
  return credentialBindingFingerprint(input);
}

const a2aStaticCredentialEnvelopeSchema = z.discriminatedUnion("type", [
  z
    .object({
      version: z.literal(1),
      type: z.literal("bearer"),
      userId: z.string().uuid(),
      connectionId: z.string().uuid(),
      keyId: z.string().min(1).max(256),
      authFingerprint: z.string().length(64),
      token: z.string().min(1).max(16_384),
      issuedAt: z.string().datetime(),
      expiresAt: z.string().datetime().optional(),
    })
    .strict(),
  z
    .object({
      version: z.literal(1),
      type: z.literal("api_key_header"),
      userId: z.string().uuid(),
      connectionId: z.string().uuid(),
      keyId: z.string().min(1).max(256),
      authFingerprint: z.string().length(64),
      headerName: a2aCredentialHeaderNameSchema,
      token: z.string().min(1).max(16_384),
      issuedAt: z.string().datetime(),
      expiresAt: z.string().datetime().optional(),
    })
    .strict(),
]);
type A2aStaticCredentialEnvelope = z.infer<typeof a2aStaticCredentialEnvelopeSchema>;

const a2aOAuthCredentialEnvelopeSchema = z
  .object({
    version: z.literal(1),
    type: z.literal("oauth2"),
    userId: z.string().uuid(),
    connectionId: z.string().uuid(),
    keyId: z.string().min(1).max(256),
    authFingerprint: z.string().length(64),
    issuer: z.string().url(),
    resource: z.string().url(),
    accessToken: z.string().min(1).max(65_536),
    refreshToken: z.string().min(1).max(65_536).optional(),
    scope: z.string().max(4_096).optional(),
    expiresAt: z.string().datetime().optional(),
    clientId: z.string().max(4_096).optional(),
    clientSecret: z.string().max(16_384).optional(),
    tokenEndpoint: z.string().url().optional(),
    issuedAt: z.string().datetime(),
  })
  .strict();
type A2aOAuthCredentialEnvelope = z.infer<typeof a2aOAuthCredentialEnvelopeSchema>;

type A2aCredentialEnvelope = A2aStaticCredentialEnvelope | A2aOAuthCredentialEnvelope;
type WithoutKeyId<T> = T extends unknown ? Omit<T, "keyId"> & { keyId?: string } : never;
type A2aCredentialEnvelopeInput = WithoutKeyId<A2aCredentialEnvelope>;

export async function encryptA2aCredentialEnvelope(
  payload: A2aCredentialEnvelopeInput,
): Promise<{ envelope: string; kid: string }> {
  const kid = activeJweKid();
  const boundPayload = { ...payload, keyId: kid };
  const parsed =
    payload.type === "oauth2"
      ? a2aOAuthCredentialEnvelopeSchema.parse(boundPayload)
      : a2aStaticCredentialEnvelopeSchema.parse(boundPayload);
  return { envelope: await encryptJsonEnvelope(parsed), kid };
}

export async function decryptA2aCredentialEnvelope(
  encrypted: string,
  expected: {
    userId: string;
    connectionId: string;
    authFingerprint: string;
    credentialKid: string | null;
  },
): Promise<A2aCredentialEnvelope> {
  const decoded = await decryptJsonEnvelopeWithMeta<unknown>(encrypted);
  const staticParsed = a2aStaticCredentialEnvelopeSchema.safeParse(decoded.payload);
  const payload: A2aCredentialEnvelope = staticParsed.success
    ? staticParsed.data
    : a2aOAuthCredentialEnvelopeSchema.parse(decoded.payload);
  if (
    payload.keyId !== decoded.kid ||
    decoded.kid !== expected.credentialKid ||
    payload.userId !== expected.userId ||
    payload.connectionId !== expected.connectionId ||
    payload.authFingerprint !== expected.authFingerprint
  ) {
    throw new Error("A2A credential envelope binding mismatch");
  }
  return payload;
}
