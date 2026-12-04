import { z } from "zod";
import { createGuardedFetch } from "@robinhood-agent/remote-security";
import { boundedBody, fingerprint } from "@robinhood-agent/cache";
import { verifyAgentCardSignature, type AgentCard } from "@a2a-js/sdk";
import { getEnv } from "@robinhood-agent/config";
import type * as jose from "jose";
import { A2aError } from "./errors.js";
import type { A2aTrustStatus } from "./constants.js";

/**
 * Agent Card signature trust (§15.4):
 * - Curated agents must have at least one valid signature chained to an
 *   expected signer/key policy.
 * - Custom agents may be unsigned only when product policy allows; they are
 *   labeled unverified and require manual review.
 * - A failed signature is NOT equivalent to unsigned — it is an integrity
 *   failure and blocks execution.
 * - Keys are fetched only through guarded HTTPS egress; `jku` origins must be
 *   source-controlled.
 */

type SignatureVerificationResult = {
  trustStatus: A2aTrustStatus;
  verifiedKids: string[];
  keySourceIdentity: string | null;
  failureDetail?: string;
};

function trustedJkuOrigins(): string[] {
  const raw = getEnv().A2A_TRUSTED_JKU_ORIGINS;
  if (!raw) return [];
  return raw
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
}

export async function verifyAgentCardSignatures(
  card: AgentCard,
  options: {
    requireVerifiedSignerKids?: string[];
    allowUnsigned: boolean;
    keyFetcher?: (kid: string, jku?: string) => Promise<jose.CryptoKey | jose.KeyObject | jose.JWK>;
  },
): Promise<SignatureVerificationResult> {
  const signatures = card.signatures ?? [];
  if (signatures.length === 0) {
    if (!options.allowUnsigned) {
      throw new A2aError("a2a_card_unsigned");
    }
    return { trustStatus: "unsigned", verifiedKids: [], keySourceIdentity: null };
  }
  const allowedOrigins = trustedJkuOrigins();
  if (signatures.length > 100) throw new A2aError("a2a_card_signature_failed");
  const keySets = new Map<string, Promise<jose.JWK[]>>();
  const signal = AbortSignal.timeout(10_000);
  const jwksSchema = z.object({ keys: z.array(z.object({ kty: z.string().min(1), kid: z.string().min(1) }).passthrough()).min(1).max(100) });
  const fetchKey = async (kid: string, jku?: string): Promise<jose.CryptoKey | jose.KeyObject | jose.JWK> => {
    if (options.keyFetcher) return options.keyFetcher(kid, jku);
    if (!jku) throw new A2aError("a2a_card_signature_failed");
    const jkuUrl = new URL(jku);
    if (jkuUrl.protocol !== "https:" || jkuUrl.username || jkuUrl.password || jkuUrl.hash || !allowedOrigins.includes(jkuUrl.origin)) throw new A2aError("a2a_card_signature_failed");
    const identity = jkuUrl.toString();
    let promise = keySets.get(identity);
    if (!promise) {
      if (keySets.size >= 32) throw new A2aError("a2a_card_signature_failed");
      promise = (async () => {
        const guarded = createGuardedFetch({ origin: jkuUrl.origin, timeoutMs: 8000, maxResponseBytes: 262_144 });
        const response = await guarded(jkuUrl, { redirect: "error", signal });
        if (!response.ok) { await response.body?.cancel(); throw new A2aError("a2a_card_signature_failed"); }
        const bytes = await boundedBody(response, 262_144, signal);
        return jwksSchema.parse(JSON.parse(new TextDecoder().decode(bytes))).keys;
      })();
      keySets.set(identity, promise);
    }
    const keys = await promise;
    const matching = keys.filter(candidate => candidate.kid === kid);
    if (matching.length !== 1) throw new A2aError("a2a_card_signature_failed");
    const key = structuredClone(matching[0]!);
    return key;
  };
  const verifiedKids: string[] = [];
  let lastFailure: unknown;
  try {
    const verifier = verifyAgentCardSignature(fetchKey);
    await verifier(card);
    // At least one signature verified; collect the set of kids that verify.
    for (const signature of signatures) {
      try {
        const single = { ...card, signatures: [signature] };
        await verifyAgentCardSignature(fetchKey)(single);
        verifiedKids.push(signature.protected);
      } catch {
        // Individual signature may be stale; the aggregate verifier succeeded.
      }
    }
    const kidFromProtected = (protectedValue: string): string | null => {
      try {
        const header = JSON.parse(Buffer.from(protectedValue, "base64url").toString("utf8")) as { kid?: string };
        return header.kid ?? null;
      } catch {
        return null;
      }
    };
    if (verifiedKids.length === 0) throw new A2aError("a2a_card_signature_failed");
    const verifiedProtected = verifiedKids;
    const verifiedKidsResolved = verifiedProtected
      .map(kidFromProtected)
      .filter((kid): kid is string => kid !== null);
    if (options.requireVerifiedSignerKids && options.requireVerifiedSignerKids.length > 0) {
      const missing = options.requireVerifiedSignerKids.filter((kid) => !verifiedKidsResolved.includes(kid));
      if (missing.length > 0) {
        throw new A2aError("a2a_card_signature_failed", { detail: "expected signer kid not verified" });
      }
    }
    return {
      trustStatus: "verified",
      verifiedKids: verifiedKidsResolved,
      keySourceIdentity: keySets.size ? fingerprint([...keySets.keys()].sort()) : null,
    };
  } catch (error) {
    lastFailure = error;
    if (error instanceof A2aError && error.code === "a2a_card_unsigned") throw error;
    const result: SignatureVerificationResult = {
      trustStatus: "verification_failed",
      verifiedKids: [],
      keySourceIdentity: null,
    };
    if (lastFailure instanceof Error) result.failureDetail = lastFailure.message.slice(0, 500);
    return result;
  } finally { keySets.clear(); }
}
