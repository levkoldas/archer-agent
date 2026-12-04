import { createHash, timingSafeEqual } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import type { UserBuilder } from "@a2a-js/sdk/server/express";
import * as jose from "jose";
import { getEnv } from "@robinhood-agent/config";
import { A2aError } from "@robinhood-agent/a2a";
import { createLogger } from "@robinhood-agent/logging";
import {
  findActiveServiceTokenCandidates,
  markServiceTokenUsed,
  upsertPrincipal,
} from "@robinhood-agent/a2a/internal";
import type { A2aPrincipalContext } from "@robinhood-agent/a2a";

const log = createLogger({ component: "a2a-auth" });

/** Minimal authenticated-user contract (mirrors the SDK User shape). */
type A2aUser = {
  isAuthenticated: boolean;
  userName: string;
};

/**
 * Inbound authentication (§9): bearer JWT/OIDC from source-controlled trusted
 * issuers and Archer service API tokens. Browser Better Auth cookies are never
 * reused as public A2A authentication.
 */

export type AuthenticatedPrincipal = A2aPrincipalContext & { principalId: string };

export function headerValue(headers: Record<string, string | string[] | undefined>, name: string): string | undefined {
  const value = headers[name] ?? headers[name.toLowerCase()];
  if (Array.isArray(value)) return value[0];
  return value;
}

export async function authenticateRequest(
  headers: Record<string, string | string[] | undefined>,
): Promise<AuthenticatedPrincipal> {
  const authorization = headerValue(headers, "authorization");
  if (!authorization) throw new A2aError("a2a_unauthorized", { status: 401 });
  const parts = authorization.trim().split(/\s+/);
  const scheme = parts[0] ?? "";
  const rest = parts.slice(1);
  const value = rest.join(" ");
  if (!value) throw new A2aError("a2a_unauthorized", { status: 401 });
  if (scheme.toLowerCase() === "bearer" && value.startsWith(SERVICE_TOKEN_PREFIX)) {
    return authenticateServiceToken(value);
  }
  if (scheme.toLowerCase() === "bearer") {
    return authenticateJwt(value);
  }
  throw new A2aError("a2a_unauthorized", { status: 401 });
}

// ---------------------------------------------------------------------------
// Service API tokens (§9.3)
// ---------------------------------------------------------------------------

const SERVICE_TOKEN_PREFIX = "archer_a2a_";

async function authenticateServiceToken(token: string): Promise<AuthenticatedPrincipal> {
  const body = token.slice(SERVICE_TOKEN_PREFIX.length);
  if (!/^[A-Za-z0-9_-]{60,193}$/.test(body)) throw new A2aError("a2a_unauthorized", { status: 401 });
  // Underscores belong to both base64url segments. Query valid public-ID
  // candidates together and let the stored digest disambiguate the boundary.
  const publicIds: string[] = [];
  const minIdLength = Math.max(16, body.length - 129);
  const maxIdLength = Math.min(64, body.length - 44);
  for (let i = minIdLength; i <= maxIdLength; i++)
    if (body[i] === "_") publicIds.push(body.slice(0, i));
  if (!publicIds.length) throw new A2aError("a2a_unauthorized", { status: 401 });

  const candidates = await findActiveServiceTokenCandidates(publicIds);
  const match = candidates.find(({ token: row }) => {
    if (!/^[a-f0-9]{64}$/.test(row.secretDigest)) return false;
    const digest = createHash("sha256").update(`${row.id}\u0000${body.slice(row.publicId.length + 1)}`).digest();
    return timingSafeEqual(digest, Buffer.from(row.secretDigest, "hex"));
  });
  if (!match) throw new A2aError("a2a_unauthorized", { status: 401 });
  const { token: row, principal } = match;
  const granted = new Set(row.scopes);
  await markServiceTokenUsed(row.id).catch(() => {
    log.warn({ serviceTokenId: row.id }, "could not record service token usage");
  });
  return {
    principalId: principal.id,
    tenantId: principal.tenantId,
    kind: "service_token",
    ...(principal.userId ? { userId: principal.userId } : {}),
    operationScopes: scopeList(principal.scopePolicy, "operations").filter((scope) => granted.has(scope)),
    skillScopes: scopeList(principal.scopePolicy, "skills").filter((scope) => granted.has(scope)),
  };
}

function scopeList(policy: Record<string, unknown>, key: string): string[] {
  const value = policy[key];
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

// ---------------------------------------------------------------------------
// JWT / OIDC (§9.2)
// ---------------------------------------------------------------------------

type IssuerProfile = {
  issuer: string;
  jwksUrl: string;
  audiences: string[];
  allowedAlgorithms: string[];
  clockSkewSeconds: number;
  tenantClaim: string;
  scopeClaims: string[];
};

const JWKS_CACHE_TTL_MS = 300_000;
type JwksCacheEntry = { keys: jose.JWK[]; jwksSet: jose.LocalJWKSet; expiresAt: number };
const JWKS_CACHE = new Map<string, JwksCacheEntry>();

// The issuer profile (env-derived or the first entry of the issuers file) is
// stable for the lifetime of a deployment; cache it with the same 5-minute TTL
// as the JWKS cache so per-request authentication stops re-reading the file.
const ISSUER_PROFILE_CACHE_TTL_MS = 300_000;
let issuerProfileCache: { profile: IssuerProfile; expiresAt: number } | undefined;

async function authenticateJwt(token: string): Promise<AuthenticatedPrincipal> {
  const profile = await resolveIssuerProfile();
  const jwks = await cachedJwks(profile.jwksUrl);
  const { payload } = await jose.jwtVerify(token, jwks.jwksSet, {
    issuer: profile.issuer,
    audience: profile.audiences,
    algorithms: profile.allowedAlgorithms,
    clockTolerance: profile.clockSkewSeconds,
  });
  if (typeof payload.sub !== "string" || payload.sub.length === 0 || payload.sub.length > 256) {
    throw new A2aError("a2a_unauthorized", { status: 401 });
  }
  const subject = payload.sub;
  const tenantId = typeof payload[profile.tenantClaim] === "string" ? (payload[profile.tenantClaim] as string) : "default";
  const scopes = readScopes(payload, profile.scopeClaims);
  const operationScopes = scopes.filter((scope) => scope.startsWith("a2a:"));
  const skillScopes = scopes.filter((scope) => scope.startsWith("a2a:skill:"));
  const principal = await upsertPrincipal({
    kind: "oidc_subject",
    issuer: profile.issuer,
    subject,
    tenantId,
    status: "active",
    scopePolicy: { operations: operationScopes, skills: skillScopes },
    revision: 1,
    lastSeenAt: new Date(),
  });
  return {
    principalId: principal.id,
    tenantId: principal.tenantId,
    kind: "oidc_subject",
    ...(principal.userId ? { userId: principal.userId } : {}),
    operationScopes,
    skillScopes,
  };
}

async function resolveIssuerProfile(): Promise<IssuerProfile> {
  const now = Date.now();
  if (issuerProfileCache && issuerProfileCache.expiresAt > now) return issuerProfileCache.profile;
  const env = getEnv();
  let profile: IssuerProfile = {
    issuer: env.A2A_SERVICE_TOKEN_ISSUER,
    jwksUrl: new URL("/.well-known/jwks.json", env.A2A_PUBLIC_ORIGIN).href,
    audiences: [env.A2A_SERVICE_TOKEN_AUDIENCE],
    allowedAlgorithms: ["ES256", "RS256", "EdDSA"],
    clockSkewSeconds: 30,
    tenantClaim: "tenant_id",
    scopeClaims: ["scope", "scp"],
  };
  if (env.A2A_JWT_ISSUERS_FILE) {
    const fs = await import("node:fs/promises");
    const raw = await fs.readFile(env.A2A_JWT_ISSUERS_FILE, "utf8");
    const parsed = JSON.parse(raw) as { issuers?: IssuerProfile[] };
    if (parsed.issuers && parsed.issuers.length > 0) profile = parsed.issuers[0]!;
  }
  issuerProfileCache = { profile, expiresAt: Date.now() + ISSUER_PROFILE_CACHE_TTL_MS };
  return profile;
}

async function cachedJwks(jwksUrl: string): Promise<JwksCacheEntry> {
  const cached = JWKS_CACHE.get(jwksUrl);
  if (cached && cached.expiresAt > Date.now()) return cached;
  const { validateUrlForEgress, createSameOriginProtocolFetch } = await import("@robinhood-agent/remote-security");
  const validated = await validateUrlForEgress(jwksUrl);
  const fetchImpl = createSameOriginProtocolFetch({
    origin: validated.origin,
    allowSameOriginRedirects: 0,
    timeoutMs: getEnv().MCP_INITIALIZATION_TIMEOUT_MS,
    maxResponseBytes: 262_144,
  });
  const response = await fetchImpl(validated.url, { headers: { accept: "application/json" } });
  if (!response.ok) throw new A2aError("a2a_unauthorized", { status: 401 });
  const body = (await response.json()) as { keys?: jose.JWK[] };
  const keys = body.keys ?? [];
  // Build the LocalJWKSet once per fetched key set so per-request
  // verification reuses the parsed set instead of re-parsing the same keys.
  const entry: JwksCacheEntry = {
    keys,
    jwksSet: jose.createLocalJWKSet({ keys }),
    expiresAt: Date.now() + JWKS_CACHE_TTL_MS,
  };
  JWKS_CACHE.set(jwksUrl, entry);
  return entry;
}

function readScopes(payload: jose.JWTPayload, claims: string[]): string[] {
  const result: string[] = [];
  for (const claim of claims) {
    const value = payload[claim];
    if (typeof value === "string") {
      result.push(...value.split(/\s+/).filter(Boolean));
    } else if (Array.isArray(value)) {
      result.push(...value.filter((item): item is string => typeof item === "string"));
    }
  }
  return [...new Set(result)];
}

// ---------------------------------------------------------------------------
// SDK user builder + context wiring
// ---------------------------------------------------------------------------

/**
 * Transport-level auth middleware (§8.4): runs before the SDK handlers so a
 * missing/invalid credential returns the binding's unauthenticated status
 * (401) instead of being swallowed into a 500 by the SDK handler catch.
 */
export async function a2aAuthMiddleware(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const headers = req.headers as unknown as Record<string, string | string[] | undefined>;
    const principal = await authenticateRequest(headers);
    res.locals["archer.a2a.principal"] = principal;
    next();
  } catch {
    res.status(401).json({
      error: { code: 401, status: "UNAUTHENTICATED", message: "Authentication is required." },
    });
  }
}

export const a2aUserBuilder: UserBuilder = async (req) => {
  const existing = (req as unknown as { res?: { locals?: Record<string, unknown> } }).res?.locals?.[
    "archer.a2a.principal"
  ] as AuthenticatedPrincipal | undefined;
  if (existing) return new A2aPrincipalUser(existing);
  const headers = req.headers as unknown as Record<string, string | string[] | undefined>;
  const principal = await authenticateRequest(headers);
  return new A2aPrincipalUser(principal);
};

export class A2aPrincipalUser implements A2aUser {
  readonly principal: AuthenticatedPrincipal;
  constructor(principal: AuthenticatedPrincipal) {
    this.principal = principal;
  }
  get isAuthenticated(): boolean {
    return true;
  }
  get userName(): string {
    return this.principal.principalId;
  }
}

/** Normalize the A2A-Version header; the gateway enforces exactly "1.0". */
export function assertSupportedVersion(requestedVersion: string | undefined): void {
  if (requestedVersion !== "1.0") {
    throw new A2aError("a2a_version_not_supported", { status: 400 });
  }
}
