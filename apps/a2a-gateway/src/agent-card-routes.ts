import { getEnv } from "@robinhood-agent/config";
import { activeAgentCardSigningKids, agentCardSigningKeyMaterial } from "./agent-card-signing.js";

/**
 * JWKS endpoint (§7.5): publishes public keys for Agent Card signing at a
 * stable well-known path. Private key material never leaves the gateway.
 */
export function buildJwksResponse(): { keys: unknown[] } {
  const env = getEnv();
  const keys: Record<string, unknown>[] = [];
  for (const kid of activeAgentCardSigningKids(env.A2A_AGENT_CARD_SIGNING_ACTIVE_KID)) {
    const keyMaterial = agentCardSigningKeyMaterial(kid);
    if (!keyMaterial) continue;
    try {
      const jwk = JSON.parse(keyMaterial) as { x?: string; y?: string; crv?: string; kty?: string; alg?: string };
      keys.push({
        kid,
        kty: jwk.kty,
        ...(jwk.crv ? { crv: jwk.crv } : {}),
        ...(jwk.x ? { x: jwk.x } : {}),
        ...(jwk.y ? { y: jwk.y } : {}),
        ...(jwk.alg ? { alg: jwk.alg } : {}),
        use: "sig",
      });
    } catch {
      continue;
    }
  }
  return { keys };
}
