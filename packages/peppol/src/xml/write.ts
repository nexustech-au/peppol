/**
 * The XML writer. Every value goes through escaping here; no XML is ever
 * built by joining strings elsewhere.
 */
import { hasForbiddenChar } from "./parse";
import { KNOWN_PREFIXES, NS, type XmlAttribute, type XmlElement, type XmlNode } from "./tree";

/** Options for {@link writeXml}. */
export interface WriteXmlOptions {
  /** Write `<?xml version="1.0" encoding="UTF-8"?>` first. Default true. */
  declaration?: boolean;
  /** Indent element-only content with this string; `null` writes no extra whitespace. Default two spaces. */
  indent?: string | null;
  /** Sort attributes by namespace and name, as the canonical form does. Default false. */
  sortAttributes?: boolean;
}

/** True when a string can be written as XML text. */
export function isXmlSafe(value: string): boolean {
  return !hasForbiddenChar(value);
}

function checked(value: string): string {
  if (!isXmlSafe(value)) throw new TypeError("Value has a character XML can't hold");
  return value;
}

/** Escape character data. */
export function escapeText(value: string): string {
  return checked(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("\r", "&#13;");
}

/** Escape an attribute value written in double quotes. */
export function escapeAttribute(value: string): string {
  return checked(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll('"', "&quot;")
    .replaceAll("\t", "&#9;")
    .replaceAll("\n", "&#10;")
    .replaceAll("\r", "&#13;");
}

function isWhitespaceText(node: XmlNode): boolean {
  return node.kind === "text" && /^[ \t\n\r]*$/.test(node.value);
}

/** Give each namespace in the tree a prefix ("" for the root's default). */
function assignPrefixes(root: XmlElement): Map<string, string> {
  const prefixes = new Map<string, string>();
  const hasUnqualified = (el: XmlElement): boolean =>
    el.children.some((c) => c.kind === "element" && (c.ns === "" || hasUnqualified(c)));
  if (
    root.ns === "" ||
    ((root.ns === NS.invoice || root.ns === NS.creditNote) && !hasUnqualified(root))
  ) {
    prefixes.set(root.ns, "");
  }
  let next = 1;
  const visit = (ns: string) => {
    if (ns === "" || ns === NS.xml || prefixes.has(ns)) return;
    // xsi is never a generated prefix (ns1, ns2, ...) nor a UBL one, so it can't clash.
    const known = ns === NS.xsi ? "xsi" : KNOWN_PREFIXES.get(ns);
    prefixes.set(ns, known ?? `ns${next++}`);
  };
  const walk = (el: XmlElement) => {
    visit(el.ns);
    for (const a of el.attrs) visit(a.ns);
    for (const child of el.children) if (child.kind === "element") walk(child);
  };
  walk(root);
  return prefixes;
}

function qualified(ns: string, local: string, prefixes: Map<string, string>): string {
  if (ns === NS.xml) return `xml:${local}`;
  const prefix = prefixes.get(ns) ?? "";
  return prefix === "" ? local : `${prefix}:${local}`;
}

function attributeName(a: XmlAttribute, prefixes: Map<string, string>): string {
  return a.ns === "" ? a.local : qualified(a.ns, a.local, prefixes);
}

/** Serialise an element tree as XML. */
export function writeXml(root: XmlElement, options: WriteXmlOptions = {}): string {
  const indent = options.indent === undefined ? "  " : options.indent;
  const prefixes = assignPrefixes(root);
  const parts: string[] = [];
  if (options.declaration ?? true) {
    parts.push('<?xml version="1.0" encoding="UTF-8"?>');
    if (indent !== null) parts.push("\n");
  }

  const declarations = [...prefixes]
    .filter(([ns]) => ns !== "")
    .sort(([, a], [, b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([ns, prefix]) =>
      prefix === ""
        ? ` xmlns="${escapeAttribute(ns)}"`
        : ` xmlns:${prefix}="${escapeAttribute(ns)}"`,
    );

  const write = (el: XmlElement, depth: number, isRoot: boolean) => {
    const name = qualified(el.ns, el.local, prefixes);
    parts.push(`<${name}`);
    if (isRoot) parts.push(...declarations);
    const attrs = options.sortAttributes
      ? [...el.attrs].sort((a, b) => {
          const x = `${a.ns} ${a.local}`;
          const y = `${b.ns} ${b.local}`;
          return x < y ? -1 : x > y ? 1 : 0;
        })
      : el.attrs;
    for (const a of attrs)
      parts.push(` ${attributeName(a, prefixes)}="${escapeAttribute(a.value)}"`);

    const hasElements = el.children.some((c) => c.kind === "element");
    const children = hasElements ? el.children.filter((c) => !isWhitespaceText(c)) : el.children;
    if (children.length === 0) {
      parts.push("/>");
      return;
    }
    parts.push(">");
    const elementOnly = children.every((c) => c.kind === "element");
    for (const child of children) {
      if (child.kind === "text") parts.push(escapeText(child.value));
      else {
        if (elementOnly && indent !== null) parts.push(`\n${indent.repeat(depth + 1)}`);
        write(child, depth + 1, false);
      }
    }
    if (elementOnly && indent !== null) parts.push(`\n${indent.repeat(depth)}`);
    parts.push(`</${name}>`);
  };

  write(root, 0, true);
  if (indent !== null) parts.push("\n");
  return parts.join("");
}

/**
 * The canonical form of a fragment: no declaration, no added whitespace,
 * whitespace between elements dropped, attributes sorted, the UBL prefixes
 * (cac, cbc, ext) and every namespace declared on the fragment's root.
 */
export function canonicalXml(el: XmlElement): string {
  return writeXml(el, { declaration: false, indent: null, sortAttributes: true });
}
