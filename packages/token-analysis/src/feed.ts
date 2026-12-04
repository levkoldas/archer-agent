import { z } from "zod";
export const publicFeedItemSchema = z.object({
  id: z.string().max(500),
  title: z.string().max(240),
  url: z.string().url().nullable(),
  publishedAt: z.iso.datetime().nullable(),
  updatedAt: z.iso.datetime().nullable(),
  excerpt: z.string().max(1200),
});
export type PublicFeedItem = z.infer<typeof publicFeedItemSchema>;
type Node = { name: string; attributes: Map<string, string>; parts: Array<Node | string> };
const localName = (node: Node) => node.name.slice(node.name.lastIndexOf(":") + 1);
const decode = (value: string) =>
  value.replace(/&(amp|lt|gt|quot|apos|#\d+|#x[\da-f]+);/gi, (whole, code: string) => {
    const named: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
    if (named[code]) return named[code];
    const number = code.startsWith("#x") ? parseInt(code.slice(2), 16) : Number(code.slice(1));
    return Number.isInteger(number) && number > 0 && number <= 0x10ffff && !(number >= 0xd800 && number <= 0xdfff)
      ? String.fromCodePoint(number)
      : whole;
  });
/** Bounded non-validating XML tree: no DTD, entity declarations or external resolution. */
export function parsePublicFeed(xml: string): PublicFeedItem[] {
  if (Buffer.byteLength(xml) > 256 * 1024 || /<!DOCTYPE|<!ENTITY/i.test(xml))
    throw new Error("Unsupported or oversized feed XML");
  const root: Node = { name: "", attributes: new Map(), parts: [] };
  const stack = [root];
  const tokens = xml.matchAll(/<!\[CDATA\[[\s\S]*?\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<\/?[\w:.-]+(?:[^<>"']|"[^"<]*"|'[^'<]*')*>|[^<]+/gy);
  let count = 0;
  let consumed = 0;
  for (const [token] of tokens) {
    if (++count > 20_000) throw new Error("Feed exceeds token budget");
    consumed += token.length;
    if (token.startsWith("<!--") || token.startsWith("<?")) continue;
    const current = stack[stack.length - 1]!;
    if (token.startsWith("<![CDATA[")) {
      current.parts.push(token.slice(9, -3));
      continue;
    }
    if (token.startsWith("</")) {
      if (stack.length <= 1 || current.name !== token.slice(2, -1).trim())
        throw new Error("Malformed XML nesting");
      stack.pop();
      continue;
    }
    if (token.startsWith("<")) {
      const match = /^<([\w:.-]+)((?:\s+[\w:.-]+\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>$/.exec(token);
      if (!match) throw new Error("Malformed XML opening tag");
      const node: Node = { name: match[1]!, attributes: new Map(), parts: [] };
      for (const attribute of match[2]!.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
        if (node.attributes.has(attribute[1]!)) throw new Error("Duplicate XML attribute");
        node.attributes.set(attribute[1]!, decode(attribute[2] ?? attribute[3] ?? ""));
      }
      current.parts.push(node);
      if (!match[3]) stack.push(node);
      if (stack.length > 32) throw new Error("XML nesting limit");
    } else current.parts.push(decode(token));
  }
  if (consumed !== xml.length || stack.length !== 1) throw new Error("Malformed or incomplete XML");
  const document = root.parts.filter((part): part is Node => typeof part !== "string");
  if (document.length !== 1 || root.parts.some((part) => typeof part === "string" && part.trim()))
    throw new Error("Feed XML must have one root element");
  const text = (node: Node): string =>
    node.parts.map((part) => typeof part === "string" ? part : text(part))
      .join("");
  const normalizedText = (node: Node): string => text(node)
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const child = (node: Node, name: string) =>
    node.parts.find((part): part is Node => typeof part !== "string" && localName(part) === name);
  const field = (node: Node, name: string) => {
    const found = child(node, name);
    return found ? normalizedText(found) : "";
  };
  const date = (value: string) => {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
  };
  const items: Node[] = [];
  const walk = (node: Node) => {
    if (items.length >= 100) return;
    const name = localName(node);
    if (name === "item" || name === "entry") items.push(node);
    else for (const part of node.parts) if (typeof part !== "string") walk(part);
  };
  walk(document[0]!);
  return [
    ...new Map(
      items.map((node) => {
        const link = localName(node) === "entry"
          ? node.parts.find((part): part is Node =>
              typeof part !== "string" && localName(part) === "link" &&
              (part.attributes.get("rel") ?? "alternate") === "alternate",
            )
          : child(node, "link");
        const urlValue = link?.attributes.get("href") ?? (link ? normalizedText(link) : "");
        const parsed = URL.parse(urlValue);
        let url: string | null = null;
        if (parsed?.protocol === "https:" && !parsed.username && !parsed.password) {
          parsed.search = "";
          parsed.hash = "";
          url = parsed.href;
        }
        const id = (field(node, "id") || field(node, "guid") || url || field(node, "title")).slice(0, 500);
        const item = publicFeedItemSchema.parse({
          id,
          title: field(node, "title").slice(0, 240),
          url,
          publishedAt: date(field(node, "published") || field(node, "pubDate")),
          updatedAt: date(field(node, "updated")),
          excerpt: (field(node, "summary") || field(node, "description") || field(node, "content")).slice(0, 1200),
        });
        return [id, item] as const;
      }),
    ).values(),
  ];
}
