import { createHmac } from "node:crypto";
import { CompactEncrypt, compactDecrypt, decodeProtectedHeader } from "jose";
import { JWE_ALG, JWE_ENC, JWE_KEY_BYTES } from "@robinhood-agent/config";

type JweKeyMaterial = { kid: string; key: Uint8Array };

function collectRawKeys(): Array<{ kid: string; key: string }> {
  const env = process.env;
  const activeKid = env["TOKEN_JWE_ACTIVE_KID"];
  if (!activeKid) throw new Error("TOKEN_JWE_ACTIVE_KID is not configured");
  const entries: Array<{ kid: string; key: string }> = [];
  for (const [name, value] of Object.entries(env)) {
    const prefix = "TOKEN_JWE_KEY_";
    if (!name.startsWith(prefix) || !value) continue;
    entries.push({ kid: name.slice(prefix.length).replaceAll("_", "-"), key: value });
  }
  if (!entries.some((entry) => entry.kid === activeKid)) {
    const envName = `TOKEN_JWE_KEY_${activeKid.replaceAll("-", "_")}`;
    throw new Error(`TOKEN_JWE_ACTIVE_KID ${activeKid} has no matching ${envName} entry`);
  }
  return entries;
}

function decodeKey(kid: string, encoded: string): Uint8Array {
  const decoded = Buffer.from(encoded, "base64url");
  if (decoded.byteLength !== JWE_KEY_BYTES) {
    throw new Error(`JWE key ${kid} must decode to exactly ${JWE_KEY_BYTES} bytes for A256GCM`);
  }
  return new Uint8Array(decoded);
}

// The key ring is derived from environment variables that never change for the
// lifetime of the process. Previous code re-scanned `Object.entries(process.env)`
// and base64url-decoded every key on every encrypt/decrypt — which runs per
// remote A2A call, per push-delivery attempt, and per auth flow. Cache both the
// decoded ring and the active material once.
let ringCache: JweKeyMaterial[] | undefined;
let activeCache: JweKeyMaterial | undefined;

function jweKeyRing(): JweKeyMaterial[] {
  ringCache ??= collectRawKeys().map(({ kid, key }) => ({ kid, key: decodeKey(kid, key) }));
  return ringCache;
}

export function activeJweKid(): string {
  const activeKid = process.env["TOKEN_JWE_ACTIVE_KID"];
  if (!activeKid) throw new Error("TOKEN_JWE_ACTIVE_KID is not configured");
  return activeKid;
}

function activeKey(): JweKeyMaterial {
  if (!activeCache) {
    const kid = activeJweKid();
    const material = jweKeyRing().find((entry) => entry.kid === kid);
    if (!material) throw new Error(`No configured JWE key matches active kid ${kid}`);
    activeCache = material;
  }
  return activeCache;
}

/** One-way binding for credential-derived identity values. The encryption key
 * prevents an offline database reader from testing low-entropy API keys
 * against an unkeyed digest. This is an identity marker, never a verifier. */
export function keyedCredentialFingerprint(value: string): string {
  const fingerprintKey = createHmac("sha256", activeKey().key).update("archer:credential-fingerprint:key:v1").digest();
  return createHmac("sha256", fingerprintKey)
    .update("archer:credential-fingerprint:value:v1\u0000")
    .update(value)
    .digest("hex");
}

export async function encryptJsonEnvelope<T>(payload: T): Promise<string> {
  const active = activeKey();
  return new CompactEncrypt(Buffer.from(JSON.stringify(payload)))
    .setProtectedHeader({ alg: JWE_ALG, enc: JWE_ENC, kid: active.kid, typ: "application/json" })
    .encrypt(active.key);
}

type DecryptOutcome<T> = { payload: T; kid: string; reencryptWithActive: boolean };

export async function decryptJsonEnvelope<T>(jwe: string): Promise<T> {
  return (await decryptJsonEnvelopeWithMeta<T>(jwe)).payload;
}

/**
 * Decrypt with the full configured key ring. The caller may re-encrypt with the
 * active key when `reencryptWithActive` is true so old envelopes rotate forward
 * (§10.3 key rotation).
 */
export async function decryptJsonEnvelopeWithMeta<T>(jwe: string): Promise<DecryptOutcome<T>> {
  const header = decodeProtectedHeader(jwe);
  const kid = typeof header.kid === "string" ? header.kid : undefined;
  if (!kid) throw new Error("Encrypted envelope is missing a JWE key id");
  const ring = jweKeyRing();
  const material = ring.find((entry) => entry.kid === kid);
  if (!material) throw new Error(`No configured JWE key matches kid ${kid}`);
  const { plaintext } = await compactDecrypt(jwe, material.key);
  return {
    payload: JSON.parse(Buffer.from(plaintext).toString("utf8")) as T,
    kid,
    reencryptWithActive: kid !== activeJweKid(),
  };
}

export function activeTokenKeyId(): string {
  return activeJweKid();
}

