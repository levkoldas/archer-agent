import "server-only";

import { randomUUID } from "node:crypto";
import { decodeProtectedHeader, importJWK, importSPKI, jwtVerify, type JWTPayload } from "jose";
import { z } from "zod";
import { getEnv } from "@robinhood-agent/config";
import { ProviderHttpError } from "@/lib/provider-errors";

export type ProviderScope = "market:read" | "research:read" | "chain:read";
interface ProviderPrincipal {
  subject: string;
  scopes: ReadonlySet<string>;
  requestId: string;
  tokenId: string;
}

const requestIdSchema = z.string().regex(/^[A-Za-z0-9._:-]{8,128}$/);
const keyMapSchema = z.record(z.string().min(1), z.union([z.string().min(1), z.record(z.string(), z.unknown())]));
const jwksSchema = z.object({ keys: z.array(z.record(z.string(), z.unknown())).min(1) });
let cachedRaw: string | undefined;
let cachedKeys: Map<string, CryptoKey> | undefined;
const rateBuckets = new Map<string, { minute: number; count: number }>();

export function providerRequestId(request: Request): string {
  const supplied = request.headers.get("x-request-id");
  return requestIdSchema.safeParse(supplied).success ? supplied! : randomUUID();
}

export async function requireProviderAuthorization(
  request: Request,
  requiredScope: ProviderScope,
): Promise<ProviderPrincipal> {
  const env = getEnv();
  const authorization = request.headers.get("authorization");
  if (!authorization?.startsWith("Bearer "))
    throw new ProviderHttpError(401, "provider_unauthorized", "A valid Provider bearer token is required");
  const token = authorization.slice(7);
  try {
    const protectedHeader = decodeProtectedHeader(token);
    if (protectedHeader.alg !== "EdDSA") throw new Error("Unexpected algorithm");
    const keys = await trustedKeys(env.ARCHER_PROVIDER_PUBLIC_KEYS_JSON);
    const key = protectedHeader.kid
      ? keys.get(protectedHeader.kid)
      : keys.size === 1
        ? [...keys.values()][0]
        : undefined;
    if (!key) throw new Error("Unknown signing key");
    const verified = await jwtVerify(token, key, {
      algorithms: ["EdDSA"],
      issuer: env.ARCHER_PROVIDER_ISSUER,
      audience: env.ARCHER_PROVIDER_AUDIENCE,
      clockTolerance: 2,
    });
    validateLifetime(verified.payload, env.ARCHER_PROVIDER_MAX_TOKEN_LIFETIME_SECONDS);
    const scopes = parseScopes(verified.payload["scope"]);
    if (!scopes.has(requiredScope))
      throw new ProviderHttpError(403, "provider_forbidden", `Provider token lacks ${requiredScope}`);
    const subject = verified.payload.sub;
    const tokenId = verified.payload.jti;
    if (subject !== "gateway" || !tokenId) throw new Error("Invalid service identity");
    const claimedRequestId = verified.payload["requestId"];
    const suppliedRequestId = request.headers.get("x-request-id");
    if (
      typeof claimedRequestId !== "string" ||
      !requestIdSchema.safeParse(claimedRequestId).success ||
      claimedRequestId !== suppliedRequestId
    )
      throw new Error("Request ID is not bound to the service token");
    enforceRateLimit(subject, env.ARCHER_PROVIDER_RATE_LIMIT_PER_MINUTE);
    return { subject, scopes, requestId: claimedRequestId, tokenId };
  } catch (error) {
    if (error instanceof ProviderHttpError) throw error;
    throw new ProviderHttpError(401, "provider_unauthorized", "Provider bearer token is invalid");
  }
}

async function trustedKeys(raw: string): Promise<Map<string, CryptoKey>> {
  if (cachedKeys && cachedRaw === raw) return cachedKeys;
  const decoded = JSON.parse(raw) as unknown;
  const entries: Array<[string, string | Record<string, unknown>]> = [];
  const jwks = jwksSchema.safeParse(decoded);
  if (jwks.success) {
    for (const jwk of jwks.data.keys) {
      const kid = jwk["kid"];
      if (typeof kid !== "string" || kid.length === 0) throw new Error("Every Provider JWK needs kid");
      entries.push([kid, jwk]);
    }
  } else {
    entries.push(...Object.entries(keyMapSchema.parse(decoded)));
  }
  if (entries.length === 0) throw new Error("No trusted Provider keys configured");
  const keys = new Map<string, CryptoKey>();
  for (const [kid, material] of entries) {
    const imported =
      typeof material === "string"
        ? await importSPKI(material.replaceAll("\\n", "\n"), "EdDSA")
        : await importJWK(material, "EdDSA");
    if (!(imported instanceof CryptoKey)) throw new Error("Provider verification key must be asymmetric");
    keys.set(kid, imported);
  }
  cachedRaw = raw;
  cachedKeys = keys;
  return keys;
}

function validateLifetime(payload: JWTPayload, maximumSeconds: number): void {
  if (payload.iat === undefined || payload.exp === undefined || payload.nbf === undefined)
    throw new Error("Missing temporal claims");
  if (payload.exp <= payload.iat || payload.exp - payload.iat > maximumSeconds)
    throw new Error("Invalid token lifetime");
  const now = Math.floor(Date.now() / 1_000);
  if (payload.iat > now + 2 || payload.exp > now + maximumSeconds + 2)
    throw new Error("Token lifetime is not anchored to the current time");
}

function parseScopes(value: unknown): ReadonlySet<string> {
  if (typeof value === "string") return new Set(value.split(/\s+/).filter(Boolean));
  if (Array.isArray(value) && value.every((item) => typeof item === "string")) return new Set(value);
  return new Set();
}

function enforceRateLimit(subject: string, maximum: number): void {
  const minute = Math.floor(Date.now() / 60_000);
  const current = rateBuckets.get(subject);
  const next = current?.minute === minute ? { minute, count: current.count + 1 } : { minute, count: 1 };
  rateBuckets.set(subject, next);
  if (next.count > maximum)
    throw new ProviderHttpError(429, "provider_rate_limited", "Provider caller rate limit exceeded");
  if (rateBuckets.size > 100)
    for (const [key, value] of rateBuckets) if (value.minute < minute - 1) rateBuckets.delete(key);
}
