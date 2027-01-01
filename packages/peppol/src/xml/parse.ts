/**
 * A small, safe, namespace-aware XML parser for UBL.
 *
 * - No DTD processing: any DOCTYPE is refused, so no entity can be declared,
 *   nothing expands and nothing external is fetched (there is no fetch here).
 * - Only the five predefined entities and character references are read.
 * - Input size, nesting depth and element count are limited.
 * - Namespaces and attributes are read (UBL needs `schemeID`, `currencyID`
 *   and `unitCode`). Comments and processing instructions are dropped.
 * - Bytes must be UTF-8. Line endings are normalised as XML 1.0 requires.
 *
 * It uses only standard web APIs (TextDecoder), so it runs in Node, Bun,
 * browsers and Workers.
 */
import { PeppolXmlError } from "../errors";
import { shown } from "../shown";
import { NS, type XmlAttribute, type XmlElement } from "./tree";

/**
 * Limits for {@link parseXml}. Each is a positive safe integer; one left out
 * keeps its default. Any other value, of any type, is a `RangeError`, never
 * read as no limit.
 */
export interface XmlLimits {
  /** Largest input accepted, in bytes (UTF-8). Default 10 MiB. Over it: `XML_TOO_LARGE`. */
  maxBytes?: number;
  /** Deepest element nesting accepted. Default 64. Over it: `XML_TOO_DEEP`. */
  maxDepth?: number;
  /** Most elements accepted. Default 250,000. Over it: `XML_TOO_LARGE`. */
  maxElements?: number;
}

/** The default limits. */
export const DEFAULT_XML_LIMITS: Readonly<Required<XmlLimits>> = {
  maxBytes: 10 * 1024 * 1024,
  maxDepth: 64,
  maxElements: 250_000,
};

/** The namespace XML reserves for namespace declarations: no prefix may be bound to it. */
const XMLNS = "http://www.w3.org/2000/xmlns/";

const PREDEFINED: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

const NAME_START =
  "A-Za-z_\\u00C0-\\u00D6\\u00D8-\\u00F6\\u00F8-\\u02FF\\u0370-\\u037D\\u037F-\\u1FFF\\u200C-\\u200D\\u2070-\\u218F\\u2C00-\\u2FEF\\u3001-\\uD7FF\\uF900-\\uFDCF\\uFDF0-\\uFFFD";
const NAME_CHAR = `${NAME_START}\\-.0-9\\u00B7\\u0300-\\u036F\\u203F-\\u2040`;
const NCNAME = `[${NAME_START}][${NAME_CHAR}]*`;
/** An XML qualified name: an NCName, or two joined by one colon. */
const NAME = new RegExp(`${NCNAME}(?::${NCNAME})?`, "y");
const WHOLE_NCNAME = new RegExp(`^${NCNAME}$`);

/** True when the string is an XML NCName: a name with no colon. */
export function isNcName(name: string): boolean {
  return WHOLE_NCNAME.test(name);
}

/** True when the text holds a character XML 1.0 does not allow. */
export function hasForbiddenChar(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (
      code < 0x20
        ? code !== 0x9 && code !== 0xa && code !== 0xd
        : code === 0xfffe || code === 0xffff
    ) {
      return true;
    }
  }
  return false;
}

function fail(message: string): never {
  throw new PeppolXmlError("XML_NOT_WELL_FORMED", message);
}

function byteLength(text: string, stopAbove: number): number {
  let bytes = 0;
  for (let i = 0; i < text.length && bytes <= stopAbove; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      i++;
    } else bytes += 3;
  }
  return bytes;
}

function isXmlChar(code: number): boolean {
  return (
    code === 0x9 ||
    code === 0xa ||
    code === 0xd ||
    (code >= 0x20 && code <= 0xd7ff) ||
    (code >= 0xe000 && code <= 0xfffd) ||
    (code >= 0x10000 && code <= 0x10ffff)
  );
}

/**
 * Decode entity and character references in text or an attribute value.
 * Throws a PeppolXmlError for an undefined entity, or a character reference
 * to a character XML doesn't allow.
 */
export function decode(raw: string): string {
  if (!raw.includes("&")) return raw;
  let out = "";
  let index = 0;
  while (index < raw.length) {
    const amp = raw.indexOf("&", index);
    if (amp === -1) {
      out += raw.slice(index);
      break;
    }
    out += raw.slice(index, amp);
    const semi = raw.indexOf(";", amp);
    if (semi === -1) fail("An & is not part of a reference");
    const body = raw.slice(amp + 1, semi);
    if (body.startsWith("#")) {
      const hex = body.startsWith("#x");
      const digits = body.slice(hex ? 2 : 1);
      if (!(hex ? /^[0-9a-fA-F]+$/ : /^[0-9]+$/).test(digits)) {
        fail(`Bad character reference &${body};`);
      }
      const code = Number.parseInt(digits, hex ? 16 : 10);
      if (!isXmlChar(code)) fail(`Character reference &${body}; is not an XML character`);
      out += String.fromCodePoint(code);
    } else {
      const value = Object.hasOwn(PREDEFINED, body) ? PREDEFINED[body] : undefined;
      if (value === undefined) fail(`Entity &${body}; is not defined (DTDs are not read)`);
      out += value;
    }
    index = semi + 1;
  }
  return out;
}

interface Frame {
  element: XmlElement;
  qname: string;
  scope: Map<string, string>;
}

function decodeInput(input: string | Uint8Array, maxBytes: number): string {
  if (typeof input === "string") {
    if (input.length > maxBytes || byteLength(input, maxBytes) > maxBytes) {
      throw new PeppolXmlError("XML_TOO_LARGE", `XML is larger than ${maxBytes} bytes`);
    }
    // A string has no bytes, so its declared encoding doesn't apply: it is
    // read as given.
    return input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  }
  // Anything else, such as null or a number, is no XML.
  if (!(input instanceof Uint8Array)) fail("XML must be a string or UTF-8 bytes");
  if (input.byteLength > maxBytes) {
    throw new PeppolXmlError("XML_TOO_LARGE", `XML is larger than ${maxBytes} bytes`);
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(input);
  } catch {
    fail("XML bytes are not UTF-8");
  }
  refuseNonUtf8Declaration(text);
  return text;
}

/**
 * Refuse bytes whose XML declaration names an encoding other than UTF-8.
 * Bytes are read as UTF-8, so such a declaration would be read wrongly.
 */
function refuseNonUtf8Declaration(text: string): void {
  const declared = /^<\?xml\s[^>]*\bencoding\s*=\s*["']([^"']+)["']/.exec(text)?.[1];
  if (declared !== undefined && !/^utf-?8$/i.test(declared)) {
    fail(`XML declares encoding ${declared}; only UTF-8 is read`);
  }
}

/** A limit given, as a positive safe integer, else its default; anything else throws. */
function limitOf(limits: XmlLimits, key: keyof XmlLimits): number {
  const value: unknown = limits[key];
  if (value === undefined) return DEFAULT_XML_LIMITS[key];
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1)
    throw new RangeError(`${key} must be a positive whole number, not ${shown(value)}`);
  return value;
}

/**
 * Parse an XML document into a namespace-resolved tree and return the root
 * element. Throws {@link PeppolXmlError} when it is not well-formed, has a
 * DOCTYPE, or breaks a limit, and a `RangeError` for a
 * limit that isn't a positive safe integer.
 */
export function parseXml(input: string | Uint8Array, limits: XmlLimits = {}): XmlElement {
  const maxBytes = limitOf(limits, "maxBytes");
  const maxDepth = limitOf(limits, "maxDepth");
  const maxElements = limitOf(limits, "maxElements");
  const xml = decodeInput(input, maxBytes).replace(/\r\n?/g, "\n");
  if (hasForbiddenChar(xml)) fail("XML contains a character XML does not allow");

  const rootScope = new Map<string, string>([["xml", NS.xml]]);
  const stack: Frame[] = [];
  let root: XmlElement | undefined;
  let elements = 0;
  let index = 0;

  const appendText = (raw: string) => {
    const top = stack[stack.length - 1];
    if (top === undefined) {
      if (raw.trim() !== "") fail("Text outside the root element");
      return;
    }
    if (raw.includes("]]>")) fail("']]>' is not allowed in text");
    const value = decode(raw);
    const last = top.element.children[top.element.children.length - 1];
    if (last?.kind === "text") last.value += value;
    else top.element.children.push({ kind: "text", value });
  };

  while (index < xml.length) {
    const open = xml.indexOf("<", index);
    if (open === -1) {
      appendText(xml.slice(index));
      break;
    }
    if (open > index) appendText(xml.slice(index, open));

    if (xml.startsWith("<!--", open)) {
      const end = xml.indexOf("-->", open + 4);
      if (end === -1) fail("Unclosed comment");
      if (xml.slice(open + 4, end).includes("--")) fail("'--' is not allowed in a comment");
      index = end + 3;
    } else if (xml.startsWith("<![CDATA[", open)) {
      if (stack.length === 0) fail("CDATA outside the root element");
      const end = xml.indexOf("]]>", open + 9);
      if (end === -1) fail("Unclosed CDATA section");
      const top = stack[stack.length - 1] as Frame;
      const value = xml.slice(open + 9, end);
      const last = top.element.children[top.element.children.length - 1];
      if (last?.kind === "text") last.value += value;
      else top.element.children.push({ kind: "text", value });
      index = end + 3;
    } else if (xml.startsWith("<!DOCTYPE", open)) {
      throw new PeppolXmlError("XML_DOCTYPE", "A DOCTYPE is not allowed: DTDs are never processed");
    } else if (xml.startsWith("<!", open)) {
      fail("Declarations are not allowed");
    } else if (xml.startsWith("<?", open)) {
      const end = xml.indexOf("?>", open + 2);
      if (end === -1) fail("Unclosed processing instruction");
      const target = /^[^\s?]+/.exec(xml.slice(open + 2, end))?.[0] ?? "";
      if (target === "") fail("Processing instruction has no target");
      if (target.toLowerCase() === "xml" && open !== 0) {
        fail("The XML declaration must be at the very start");
      }
      index = end + 2;
    } else if (xml[open + 1] === "/") {
      NAME.lastIndex = open + 2;
      const name = NAME.exec(xml)?.[0];
      if (name === undefined) fail("Missing end tag name");
      let end = open + 2 + name.length;
      while (/[ \t\n]/.test(xml[end] ?? "")) end++;
      if (xml[end] !== ">") fail(`Bad end tag </${name}`);
      const frame = stack.pop();
      if (frame === undefined || frame.qname !== name) fail(`Unexpected end tag </${name}>`);
      index = end + 1;
    } else {
      index = readStartTag(open);
    }
  }

  if (stack.length > 0) fail(`Unclosed element <${(stack[stack.length - 1] as Frame).qname}>`);
  if (root === undefined) fail("No root element");
  return root;

  function readStartTag(open: number): number {
    NAME.lastIndex = open + 1;
    const qname = NAME.exec(xml)?.[0];
    if (qname === undefined) fail("Missing element name");
    let i = open + 1 + qname.length;
    const raw: { name: string; value: string }[] = [];
    let selfClosing = false;
    for (;;) {
      const before = i;
      while (/[ \t\n]/.test(xml[i] ?? "")) i++;
      const char = xml[i];
      if (char === undefined) fail(`Unclosed start tag <${qname}`);
      if (char === ">") {
        i++;
        break;
      }
      if (char === "/") {
        if (xml[i + 1] !== ">") fail(`Bad start tag <${qname}`);
        selfClosing = true;
        i += 2;
        break;
      }
      if (i === before) fail(`Attributes of <${qname}> must be separated by spaces`);
      NAME.lastIndex = i;
      const name = NAME.exec(xml)?.[0];
      if (name === undefined) fail(`Bad attribute in <${qname}>`);
      i += name.length;
      while (/[ \t\n]/.test(xml[i] ?? "")) i++;
      if (xml[i] !== "=") fail(`Attribute ${name} has no value`);
      i++;
      while (/[ \t\n]/.test(xml[i] ?? "")) i++;
      const quote = xml[i];
      if (quote !== '"' && quote !== "'") fail(`Attribute ${name} value is not quoted`);
      const close = xml.indexOf(quote, i + 1);
      if (close === -1) fail(`Unclosed attribute value for ${name}`);
      const value = xml.slice(i + 1, close);
      if (value.includes("<")) fail(`'<' is not allowed in attribute ${name}`);
      raw.push({ name, value: decode(value.replace(/[\t\n]/g, " ")) });
      i = close + 1;
    }

    const parent = stack[stack.length - 1];
    if (parent === undefined && root !== undefined) fail("More than one root element");
    if (stack.length >= maxDepth) {
      throw new PeppolXmlError("XML_TOO_DEEP", `XML is nested deeper than ${maxDepth}`);
    }
    elements++;
    if (elements > maxElements) {
      throw new PeppolXmlError("XML_TOO_LARGE", `XML has more than ${maxElements} elements`);
    }

    const scope = new Map(parent?.scope ?? rootScope);
    for (const { name, value } of raw) {
      if (name === "xmlns") {
        // The default namespace is never the xml or xmlns one (Namespaces in XML, 3).
        if (value === NS.xml || value === XMLNS) fail(`Namespace ${value} is reserved`);
        scope.set("", value);
      } else if (name.startsWith("xmlns:")) {
        const prefix = name.slice(6);
        if (value === "") fail(`Namespace prefix ${prefix} can't be undeclared`);
        if (prefix === "xmlns" || (prefix === "xml") !== (value === NS.xml) || value === XMLNS) {
          fail(`Namespace prefix ${prefix} is reserved`);
        }
        scope.set(prefix, value);
      }
    }
    const resolve = (name: string, isAttribute: boolean) => {
      const colon = name.indexOf(":");
      if (colon === -1) return { ns: isAttribute ? "" : (scope.get("") ?? ""), local: name };
      const prefix = name.slice(0, colon);
      const ns = scope.get(prefix);
      if (ns === undefined) fail(`Namespace prefix ${prefix} is not declared`);
      return { ns, local: name.slice(colon + 1) };
    };

    const attrs: XmlAttribute[] = [];
    const seen = new Set<string>();
    for (const { name, value } of raw) {
      if (name === "xmlns" || name.startsWith("xmlns:")) continue;
      const { ns, local } = resolve(name, true);
      const key = `${ns} ${local}`;
      if (seen.has(key)) fail(`Attribute ${name} appears twice in <${qname}>`);
      seen.add(key);
      attrs.push({ ns, local, value });
    }
    const { ns, local } = resolve(qname, false);
    const element: XmlElement = { kind: "element", ns, local, attrs, children: [] };
    if (parent === undefined) root = element;
    else parent.element.children.push(element);
    if (!selfClosing) stack.push({ element, qname, scope });
    return i;
  }
}
