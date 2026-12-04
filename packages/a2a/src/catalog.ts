import { A2A_CATALOG_REVISION } from "./constants.js";
import { a2aCatalogEntrySchema, type A2aCatalogEntry } from "./schemas.js";
export { a2aCatalogEntrySchema };

/**
 * Source-controlled curated A2A catalog (§15.2). There is no plugin
 * marketplace; the catalog is code-reviewed and revisioned. Catalog trust
 * never means "approve whatever this URL serves" — discovery must match
 * source-controlled identity, signer, origin, protocol, and skill
 * constraints.
 */
const entries = a2aCatalogEntrySchema.array().parse([]);

const A2A_CATALOG: readonly A2aCatalogEntry[] = Object.freeze(entries);
export { A2A_CATALOG_REVISION };

export function getA2aCatalogEntry(key: string): A2aCatalogEntry | undefined {
  return A2A_CATALOG.find((entry) => entry.key === key);
}

export function a2aCatalogMatchesConnection(
  entry: A2aCatalogEntry,
  connection: {
    cardOrigin: string;
    selectedBinding: string | null;
    selectedProtocolVersion: string | null;
    cardUrl: string;
    trustStatus: string;
    signatureMetadata: Record<string, unknown>;
  },
): string | null {
  if (new URL(entry.cardUrl).origin !== connection.cardOrigin) return "card_origin_mismatch";
  if (!entry.supportedBindings.some((binding) => binding === connection.selectedBinding)) {
    return "binding_not_supported";
  }
  if (!entry.supportedProtocolVersions.some((version) => version === connection.selectedProtocolVersion)) {
    return "protocol_version_not_supported";
  }
  if (connection.trustStatus !== "verified") return "signer_not_verified";
  const verifiedKids = Array.isArray(connection.signatureMetadata["verifiedKids"])
    ? (connection.signatureMetadata["verifiedKids"] as string[])
    : [];
  const missing = entry.requiredVerifiedSignerKids.filter((kid) => !verifiedKids.includes(kid));
  if (missing.length > 0) return "signer_kid_mismatch";
  return null;
}
