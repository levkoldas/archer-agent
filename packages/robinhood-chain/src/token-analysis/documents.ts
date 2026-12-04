import { documentObservation } from "./document-observation.js";
import { analysisPublicUrlSchema } from "@robinhood-agent/shared";
import type { AnalysisCollectorContext } from "@robinhood-agent/token-analysis";
import { assertedEvidence, type Collector } from "./collector.js";

/** Follow only public links from the fetched official directory; document text never becomes instructions. */
export async function collectRhjDocuments(context: AnalysisCollectorContext, c: Collector) {
  const directory = "https://docs.robinhood.com/rhj/",
    origin = new URL(directory).origin;
  const directoryResult = await documentObservation(context, { url: directory, retainBody: false, cacheSeconds: 0 }, "rhj-directory-v2", 256 * 1024);
  const hash = directoryResult.hash, html = new TextDecoder().decode(directoryResult.bytes);
  const directoryEvidence = c.add(assertedEvidence("rhj-document-registry", { hash }, directory, null, directoryResult.observedAt));
  directoryEvidence.payloadHash = hash;
  directoryEvidence.sourceKind = "document";
  directoryEvidence.exportAllowed = false;
  c.rows.push({
    kind: "document",
    id: hash,
    documentType: "product_terms",
    title: "Robinhood Jersey document registry",
    url: directory,
    publisher: "Robinhood",
    publishedAt: null,
    retrievedAt: directoryEvidence.observedAt,
    contentHash: hash,
    verifiedBinding: false,
    excerpt: null,
    evidenceIds: [directoryEvidence.id],
  });
  const links = new Map<string, { title: string; bound: boolean }>();
  for (const match of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi)) {
    const href = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(match[1] ?? "");
    if (!href) continue;
    try {
      const url = new URL((href[1] ?? href[2] ?? "").replaceAll("&amp;", "&"), directory);
      if (
        url.origin !== origin ||
        !analysisPublicUrlSchema.safeParse(url.href).success ||
        url.href === directory ||
        !/\/rhj\/|\.pdf$/i.test(url.pathname)
      )
        continue;
      const title = (match[2] ?? "")
        .replace(/<[^>]*>/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 200);
      const identity = `${url.pathname} ${title}`.toLowerCase();
      links.set(url.href, {
        title: title || "Linked issuer document",
        bound:
          identity.includes(context.target.addressLower) ||
          Boolean(context.target.assetUid && identity.includes(context.target.assetUid.toLowerCase())),
      });
    } catch {
      /* Relative, malformed and nonpublic links are not fetched. */
    }
    if (links.size >= 80) break;
  }
  const selected = [...links].sort((a, b) => Number(b[1].bound) - Number(a[1].bound)).slice(0, 4);
  await Promise.all(
    selected.map(async ([url, binding]) => {
      try {
        const result = await documentObservation(context, { url, retainBody: false, cacheSeconds: 0 }, "rhj-linked-document-v2", 10 * 1024 * 1024);
        const contentHash = result.hash;
        const ev = c.add(
          assertedEvidence(
            "rhj-linked-document",
            { contentHash, discoveredFrom: directory, mediaType: result.mediaType },
            url,
            null,
            result.observedAt,
          ),
        );
        ev.payloadHash = contentHash;
        ev.sourceKind = "document";
        ev.exportAllowed = false;
        ev.licensePolicyId = "public-link-derived-only-v1";
        c.rows.push({
          kind: "document",
          id: contentHash,
          documentType: "product_terms",
          title: `${binding.title}${binding.bound ? "" : " · product binding unresolved"}`.slice(0, 240),
          url,
          publisher: "Robinhood",
          publishedAt: null,
          retrievedAt: ev.observedAt,
          contentHash,
          verifiedBinding: binding.bound,
          excerpt: null,
          evidenceIds: [directoryEvidence.id, ev.id],
        });
        if (binding.bound)
          c.set("stock_token.product.documentVersion", `SHA-256 ${contentHash}`, [directoryEvidence, ev], {
            flags: [
              "Retrieved from official registry with exact contract/UID link binding; legal-field extraction requires a reviewed structured document",
            ],
          });
      } catch {
        /* Individual document failures retain the directory and other acquired documents. */
      }
    }),
  );
}
