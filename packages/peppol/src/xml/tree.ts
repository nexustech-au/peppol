/** A namespace-resolved XML tree: what the parser reads and the writer writes. */

/** UBL 2.1 namespaces. */
export const NS = {
  invoice: "urn:oasis:names:specification:ubl:schema:xsd:Invoice-2",
  creditNote: "urn:oasis:names:specification:ubl:schema:xsd:CreditNote-2",
  cac: "urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2",
  cbc: "urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2",
  ext: "urn:oasis:names:specification:ubl:schema:xsd:CommonExtensionComponents-2",
  xml: "http://www.w3.org/XML/1998/namespace",
  xsi: "http://www.w3.org/2001/XMLSchema-instance",
} as const;

/** An attribute. `ns` is "" for an attribute with no prefix. */
export interface XmlAttribute {
  ns: string;
  local: string;
  value: string;
}

/** An element. */
export interface XmlElement {
  kind: "element";
  ns: string;
  local: string;
  attrs: XmlAttribute[];
  children: XmlNode[];
}

/** A run of character data (CDATA is read as text). */
export interface XmlText {
  kind: "text";
  value: string;
}

/** A child of an element. */
export type XmlNode = XmlElement | XmlText;

/** A string with outer XML whitespace (space, tab, CR, LF) trimmed, as XPath's normalize-space does at the ends. */
export function xmlTrim(value: string): string {
  // Index scans from each end: a regex with a `[ \t\n\r]+$` alternative
  // backtracks over every whitespace run inside the value, which is quadratic.
  let start = 0;
  let end = value.length;
  while (start < end && isXmlSpace(value.charCodeAt(start))) start++;
  while (end > start && isXmlSpace(value.charCodeAt(end - 1))) end--;
  return start === 0 && end === value.length ? value : value.slice(start, end);
}

/** Space, tab, LF or CR. */
function isXmlSpace(code: number): boolean {
  return code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d;
}

/** The element's children named `local` in `ns`. */
export function childrenNamed(el: XmlElement | undefined, ns: string, local: string): XmlElement[] {
  return (el?.children ?? []).filter(
    (c): c is XmlElement => c.kind === "element" && c.ns === ns && c.local === local,
  );
}

/** Make an element. */
export function element(
  ns: string,
  local: string,
  children: XmlNode[] = [],
  attrs: XmlAttribute[] = [],
): XmlElement {
  return { kind: "element", ns, local, attrs, children };
}

/** The element children of an element. */
export function childElements(parent: XmlElement): XmlElement[] {
  return parent.children.filter((child): child is XmlElement => child.kind === "element");
}

/** The text of an element: its text children joined. */
export function textOf(el: XmlElement): string {
  let text = "";
  for (const child of el.children) if (child.kind === "text") text += child.value;
  return text;
}

/** An attribute's value, or `undefined`. */
export function attr(el: XmlElement, local: string, ns = ""): string | undefined {
  return el.attrs.find((a) => a.local === local && a.ns === ns)?.value;
}

/** Prefixes the writer uses for the UBL namespaces. */
export const KNOWN_PREFIXES: ReadonlyMap<string, string> = new Map([
  [NS.cac, "cac"],
  [NS.cbc, "cbc"],
  [NS.ext, "ext"],
]);

const PREFIX_TO_NS: ReadonlyMap<string, string> = new Map([
  ["cac", NS.cac],
  ["cbc", NS.cbc],
  ["ext", NS.ext],
]);

/**
 * The name of a path step: "cac:Party" for UBL namespaces, the bare local name
 * for the document root's namespace, and "Q{uri}local" otherwise.
 */
export function stepName(el: XmlElement, rootNs: string): string {
  const prefix = KNOWN_PREFIXES.get(el.ns);
  if (prefix !== undefined) return `${prefix}:${el.local}`;
  if (el.ns === rootNs) return el.local;
  return `Q{${el.ns}}${el.local}`;
}

/** Read a step name back into a namespace and local name. */
export function parseStepName(step: string, rootNs: string): { ns: string; local: string } {
  if (step.startsWith("Q{")) {
    const close = step.indexOf("}");
    return { ns: step.slice(2, close), local: step.slice(close + 1) };
  }
  const colon = step.indexOf(":");
  if (colon === -1) return { ns: rootNs, local: step };
  return {
    ns: PREFIX_TO_NS.get(step.slice(0, colon)) ?? "",
    local: step.slice(colon + 1),
  };
}
