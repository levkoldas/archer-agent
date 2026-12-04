import { db, oauthClientIdentity } from "@robinhood-agent/db";
import { and, eq } from "drizzle-orm";
import { McpError } from "./errors.js";
import type { OAuthClientIdentityRow, NewOAuthClientIdentity } from "./repository.js";

/**
 * OAuth client identity lifecycle (C-06): Client ID Metadata Document →
 * source-controlled/administrator pre-registered client → reusable managed DCR
 * registration. Registrations are reused, updated, and retired deliberately;
 * Archer never registers an unmanaged client per flow.
 */

export const OAUTH_CLIENT_IDENTITY_PROTOCOLS = ["mcp", "a2a"] as const;
type OAuthClientIdentityProtocol = (typeof OAUTH_CLIENT_IDENTITY_PROTOCOLS)[number];

export type OAuthClientIdentityKey = {
  protocol: OAuthClientIdentityProtocol;
  issuer: string;
  resource: string;
  archerOrigin: string;
  tokenEndpointAuthMethod: string;
};

export async function findClientIdentity(
  key: OAuthClientIdentityKey,
): Promise<OAuthClientIdentityRow | undefined> {
  const rows = await db
    .select()
    .from(oauthClientIdentity)
    .where(
      and(
        eq(oauthClientIdentity.protocol, key.protocol),
        eq(oauthClientIdentity.issuer, key.issuer),
        eq(oauthClientIdentity.resource, key.resource),
        eq(oauthClientIdentity.archerOrigin, key.archerOrigin),
        eq(oauthClientIdentity.tokenEndpointAuthMethod, key.tokenEndpointAuthMethod),
      ),
    )
    .limit(1);
  return rows[0];
}

export async function upsertClientIdentity(
  key: OAuthClientIdentityKey,
  values: Omit<NewOAuthClientIdentity, keyof OAuthClientIdentityKey | "id" | "createdAt" | "updatedAt">,
): Promise<OAuthClientIdentityRow> {
  const existing = await findClientIdentity(key);
  if (existing) {
    if (existing.status === "retired") {
      throw new McpError("mcp_oauth_failed", { status: 409 });
    }
    const [updated] = await db
      .update(oauthClientIdentity)
      .set({
        ...values,
        status: "registered",
        lastUsedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(oauthClientIdentity.id, existing.id))
      .returning();
    if (!updated) throw new McpError("mcp_oauth_failed", { status: 409 });
    return updated;
  }
  const [created] = await db
    .insert(oauthClientIdentity)
    .values({ ...key, ...values, status: "registered", source: values.source ?? "dcr" })
    .returning();
  if (!created) throw new McpError("mcp_oauth_failed", { status: 409 });
  return created;
}
