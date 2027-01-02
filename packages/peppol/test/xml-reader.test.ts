/**
 * The XML reader as the package exports it, and the encoding declaration: a
 * string is read as given, and bytes as UTF-8, whatever it declares. Bytes
 * that aren't valid UTF-8 are refused.
 */
import { describe, expect, test } from "bun:test";
import {
  attr,
  childElements,
  DEFAULT_XML_LIMITS,
  PeppolXmlError,
  parseXml,
  textOf,
  toJson,
  UBL_NAMESPACES,
  type XmlElement,
} from "../src/index";

const INVOICE = `<Invoice xmlns="${UBL_NAMESPACES.invoice}" xmlns:cbc="${UBL_NAMESPACES.cbc}"><cbc:ID>INV-1</cbc:ID><cbc:DocumentCurrencyCode listID="ISO4217">AUD</cbc:DocumentCurrencyCode></Invoice>`;

function codeOf(run: () => unknown): string | undefined {
  try {
    run();
  } catch (error) {
    if (error instanceof PeppolXmlError) return error.code;
    throw error;
  }
  return undefined;
}

describe("the exported XML reader", () => {
  test("reads a namespace-resolved tree the exported helpers walk", () => {
    const root: XmlElement = parseXml(INVOICE);
    expect(root.ns).toBe(UBL_NAMESPACES.invoice);
    expect(root.local).toBe("Invoice");
    const [id, currency] = childElements(root);
    expect(id?.ns).toBe(UBL_NAMESPACES.cbc);
    expect(id && textOf(id)).toBe("INV-1");
    expect(currency && attr(currency, "listID")).toBe("ISO4217");
  });

  test("reads strings and bytes alike", () => {
    expect(parseXml(new TextEncoder().encode(INVOICE))).toEqual(parseXml(INVOICE));
  });

  test("refuses what is neither a string nor bytes, as not well-formed", () => {
    for (const input of [null, undefined, 5, {}, ["<a/>"]]) {
      expect(codeOf(() => parseXml(input as unknown as string))).toBe("XML_NOT_WELL_FORMED");
    }
  });

  test("keeps the same safety checks and limits as toJson", () => {
    expect(codeOf(() => parseXml('<!DOCTYPE x [<!ENTITY e "e">]><x>&e;</x>'))).toBe("XML_DOCTYPE");
    expect(codeOf(() => parseXml("<a><b></a>"))).toBe("XML_NOT_WELL_FORMED");
    expect(codeOf(() => parseXml(`${"<a>".repeat(5)}${"</a>".repeat(5)}`, { maxDepth: 4 }))).toBe(
      "XML_TOO_DEEP",
    );
    expect(DEFAULT_XML_LIMITS.maxDepth).toBe(64);
  });

  test("does not require a UBL root: that check is toJson's", () => {
    expect(parseXml("<Order/>").local).toBe("Order");
    expect(codeOf(() => toJson("<Order/>"))).toBe("NOT_INVOICE_OR_CREDIT_NOTE");
  });
});

describe("text input with an encoding declaration", () => {
  const declared = (encoding: string, quote = '"') =>
    `<?xml version="1.0" encoding=${quote}${encoding}${quote}?>${INVOICE}`;
  const bytes = (text: string) => new TextEncoder().encode(text);

  for (const encoding of [
    "UTF-8",
    "utf8",
    "US-ASCII",
    "ISO-8859-1",
    "windows-1252",
    "UTF-16",
    "utf-16le",
  ]) {
    test(`a string declaring ${encoding} is read as given`, () => {
      expect(toJson(declared(encoding)).document.number).toBe("INV-1");
      expect(parseXml(declared(encoding))).toEqual(parseXml(INVOICE));
    });
  }

  test("a string's text is kept as given, whatever the declaration says", () => {
    const note = INVOICE.replace("</Invoice>", "<cbc:Note>Café £5 ✓</cbc:Note></Invoice>");
    const xml = `<?xml version="1.0" encoding="ISO-8859-1"?>${note}`;
    expect(toJson(xml).document.notes).toEqual(["Café £5 ✓"]);
  });

  test("a string is read after a byte order mark, and in single quotes", () => {
    expect(toJson(`\ufeff${declared("UTF-16")}`).document.number).toBe("INV-1");
    expect(toJson(declared("UTF-16", "'")).document.number).toBe("INV-1");
  });

  for (const encoding of [
    "UTF-8",
    "utf-8",
    "UTF8",
    "utf8",
    "ISO-8859-1",
    "windows-1252",
    "US-ASCII",
    "UTF-16",
    "utf-16le",
    "foo",
  ]) {
    test(`ASCII bytes declaring ${encoding} are read as UTF-8 by toJson and parseXml`, () => {
      expect(toJson(bytes(declared(encoding))).document.number).toBe("INV-1");
      expect(parseXml(bytes(declared(encoding)))).toEqual(parseXml(INVOICE));
    });
  }

  const note = (text: string) =>
    INVOICE.replace("</Invoice>", `<cbc:Note>${text}</cbc:Note></Invoice>`);

  test("UTF-8 bytes declaring ISO-8859-1 are read as UTF-8: an é is an é", () => {
    const xml = bytes(`<?xml version="1.0" encoding="ISO-8859-1"?>${note("Café £5 ✓")}`);
    expect(Buffer.from(xml).includes(Buffer.from([0x43, 0x61, 0x66, 0xc3, 0xa9]))).toBe(true);
    expect(toJson(xml).document.notes).toEqual(["Café £5 ✓"]);
  });

  test("UTF-8 bytes with a byte order mark declaring ISO-8859-1 are read, the mark dropped", () => {
    const xml = bytes(`\ufeff<?xml version="1.0" encoding="ISO-8859-1"?>${note("Café")}`);
    expect([...xml.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(toJson(xml).document.notes).toEqual(["Café"]);
  });

  test("ISO-8859-1 bytes with an é, declared as ISO-8859-1, are refused: they aren't UTF-8", () => {
    const text = `<?xml version="1.0" encoding="ISO-8859-1"?>${note("Café")}`;
    const latin1 = Uint8Array.from(text, (c) => c.charCodeAt(0));
    expect(latin1.includes(0xe9)).toBe(true);
    expect(codeOf(() => toJson(latin1))).toBe("XML_NOT_WELL_FORMED");
    expect(codeOf(() => parseXml(latin1))).toBe("XML_NOT_WELL_FORMED");
    expect(() => toJson(latin1)).toThrow("XML bytes are not UTF-8");
  });

  test("UTF-16 bytes declaring UTF-16 are refused: they aren't UTF-8", () => {
    const text = `<?xml version="1.0" encoding="UTF-16"?>${INVOICE}`;
    const utf16 = new Uint8Array(2 + text.length * 2);
    utf16.set([0xff, 0xfe]);
    for (let i = 0; i < text.length; i++) utf16[2 + 2 * i] = text.charCodeAt(i);
    expect(codeOf(() => toJson(utf16))).toBe("XML_NOT_WELL_FORMED");
    expect(() => parseXml(utf16)).toThrow("XML bytes are not UTF-8");
  });

  test("a declaration with no encoding, or no declaration, is read", () => {
    expect(toJson(`<?xml version="1.0"?>${INVOICE}`).document.number).toBe("INV-1");
    expect(toJson(bytes(`<?xml version="1.0"?>${INVOICE}`)).document.number).toBe("INV-1");
    expect(toJson(`\ufeff${INVOICE}`).document.number).toBe("INV-1");
  });

  test("a processing instruction whose name starts with xml is not the declaration", () => {
    const pi = `<?xml-stylesheet type="text/xsl" href="x.xsl" encoding="ISO-8859-1"?>${INVOICE}`;
    expect(codeOf(() => toJson(pi))).toBeUndefined();
    expect(codeOf(() => parseXml(bytes(pi)))).toBeUndefined();
  });

  test("an encoding named later in the document, not in the declaration, is text", () => {
    const note = INVOICE.replace(
      "</Invoice>",
      `<cbc:Note>encoding="ISO-8859-1"</cbc:Note></Invoice>`,
    );
    expect(codeOf(() => toJson(bytes(note)))).toBeUndefined();
  });
});
