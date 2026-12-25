/**
 * The XML reader as the package exports it, and the encoding check on text
 * input: a string has already been decoded, so a declaration naming another
 * encoding is false.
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

  for (const encoding of ["ISO-8859-1", "UTF-16", "windows-1252", "US-ASCII", "utf-16le"]) {
    test(`${encoding} is refused by toJson and parseXml`, () => {
      expect(codeOf(() => toJson(declared(encoding)))).toBe("XML_NOT_WELL_FORMED");
      expect(codeOf(() => parseXml(declared(encoding)))).toBe("XML_NOT_WELL_FORMED");
    });
  }

  test("the error names the declared encoding", () => {
    expect(() => toJson(declared("ISO-8859-1"))).toThrow(
      "XML declares encoding ISO-8859-1; only UTF-8 is read",
    );
  });

  test("is refused after a byte order mark, and in single quotes", () => {
    expect(codeOf(() => toJson(`\ufeff${declared("UTF-16")}`))).toBe("XML_NOT_WELL_FORMED");
    expect(codeOf(() => toJson(declared("UTF-16", "'")))).toBe("XML_NOT_WELL_FORMED");
  });

  for (const encoding of ["UTF-8", "utf-8", "UTF8", "utf8"]) {
    test(`${encoding} is read`, () => {
      expect(toJson(declared(encoding)).document.number).toBe("INV-1");
    });
  }

  test("a declaration with no encoding, or no declaration, is read", () => {
    expect(toJson(`<?xml version="1.0"?>${INVOICE}`).document.number).toBe("INV-1");
    expect(toJson(`\ufeff${INVOICE}`).document.number).toBe("INV-1");
  });

  test("a processing instruction whose name starts with xml is not the declaration", () => {
    const pi = `<?xml-stylesheet type="text/xsl" href="x.xsl" encoding="ISO-8859-1"?>${INVOICE}`;
    expect(codeOf(() => toJson(pi))).toBeUndefined();
    expect(codeOf(() => parseXml(new TextEncoder().encode(pi)))).toBeUndefined();
  });

  test("an encoding named later in the document, not in the declaration, is text", () => {
    const note = INVOICE.replace(
      "</Invoice>",
      `<cbc:Note>encoding="ISO-8859-1"</cbc:Note></Invoice>`,
    );
    expect(codeOf(() => toJson(note))).toBeUndefined();
  });
});
