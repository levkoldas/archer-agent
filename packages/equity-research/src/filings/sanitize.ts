import { parseFragment, type DefaultTreeAdapterTypes } from "parse5";

export const FILING_SANITIZER_VERSION = "plain-text-v3-parse5";

type FilingNode = DefaultTreeAdapterTypes.ChildNode | DefaultTreeAdapterTypes.DocumentFragment;

const DROPPED_ELEMENTS = new Set([
  "audio",
  "button",
  "canvas",
  "datalist",
  "embed",
  "footer",
  "form",
  "head",
  "iframe",
  "input",
  "link",
  "math",
  "meta",
  "nav",
  "noscript",
  "object",
  "option",
  "script",
  "select",
  "style",
  "svg",
  "template",
  "textarea",
  "video",
  "ix:header",
  "ix:hidden",
  "ix:references",
  "ix:resources",
]);
const BLOCK_ELEMENTS = new Set([
  "address",
  "article",
  "aside",
  "blockquote",
  "caption",
  "dd",
  "div",
  "dl",
  "dt",
  "fieldset",
  "figcaption",
  "figure",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "header",
  "hr",
  "li",
  "main",
  "ol",
  "p",
  "pre",
  "section",
  "table",
  "tbody",
  "tfoot",
  "thead",
  "tr",
  "ul",
]);

const UNWANTED_CONTROL_RE = new RegExp(
  `[${String.fromCharCode(0x00)}-${String.fromCharCode(0x08)}${String.fromCharCode(0x0b)}${String.fromCharCode(0x0c)}${String.fromCharCode(0x0e)}-${String.fromCharCode(0x1f)}${String.fromCharCode(0x7f)}]`,
  "g",
);
const HIDDEN_DISPLAY_RE = /(?:^|;)\s*display\s*:\s*none(?:\s*!important)?\s*(?:;|$)/i;
const HIDDEN_VISIBILITY_RE = /(?:^|;)\s*visibility\s*:\s*hidden(?:\s*!important)?\s*(?:;|$)/i;

function stripUnsafeControlCharacters(input: string): string {
  return input.replace(UNWANTED_CONTROL_RE, "");
}

function isElement(node: FilingNode): node is DefaultTreeAdapterTypes.Element {
  return "tagName" in node;
}

function isText(node: FilingNode): node is DefaultTreeAdapterTypes.TextNode {
  return node.nodeName === "#text";
}

function elementHidden(element: DefaultTreeAdapterTypes.Element): boolean {
  let hidden = false;
  let ariaHidden = false;
  let style = "";
  for (const attribute of element.attrs) {
    const name = attribute.name.toLowerCase();
    if (name === "hidden") hidden = true;
    else if (name === "aria-hidden") ariaHidden = attribute.value.trim().toLowerCase() === "true";
    else if (name === "style") style = attribute.value;
  }
  if (hidden || ariaHidden) return true;
  return HIDDEN_DISPLAY_RE.test(style) || HIDDEN_VISIBILITY_RE.test(style);
}

function appendText(node: FilingNode, output: string[]): void {
  if (isText(node)) {
    output.push(node.value);
    return;
  }
  if (!isElement(node)) {
    if ("childNodes" in node) node.childNodes.forEach((child) => appendText(child, output));
    return;
  }
  const tag = node.tagName.toLowerCase();
  if (DROPPED_ELEMENTS.has(tag) || elementHidden(node)) return;
  if (tag === "br") {
    output.push("\n");
    return;
  }
  const block = BLOCK_ELEMENTS.has(tag);
  if (block) output.push("\n");
  if (tag === "td" || tag === "th") output.push("\t");
  node.childNodes.forEach((child) => appendText(child, output));
  if (block) output.push("\n");
}

/**
 * Convert SEC filing markup to display-safe plain text. The product never
 * renders the source markup, which removes the XSS and active-inline-XBRL
 * boundary entirely while retaining readable headings/table cells.
 */
export function sanitizeFilingMarkup(input: string): string {
  const output: string[] = [];
  appendText(parseFragment(input), output);
  const normalized = output
    .join("")
    .replace(/[\t ]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n");
  return stripUnsafeControlCharacters(normalized).trim();
}

/** Notes are stored/rendered as plain text; strip controls and cap whitespace. */
export function sanitizeResearchNote(input: string): string {
  return stripUnsafeControlCharacters(input)
    .replace(/\r\n?/g, "\n")
    .replace(/\n{4,}/g, "\n\n\n")
    .trim();
}
