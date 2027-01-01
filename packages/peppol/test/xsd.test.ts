// The UBL 2.1 schema check of a kept fragment, judged alone (src/xsd.ts).
import { describe, expect, test } from "bun:test";
import { keptSchemaFailures, schemaFailures } from "../src/kept-fragments";
import { parseXml } from "../src/xml/parse";
import { attributeProblems, elementType, lexicalHolds, schemaProblems } from "../src/xsd";

const CBC = 'xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2"';
const CAC = 'xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2"';

describe("lexical forms, as XML Schema reads them, after whitespace collapse", () => {
  test.each([
    ["decimal", " 1.50 ", true],
    ["decimal", "1e3", false],
    ["boolean", "1", true],
    ["boolean", "yes", false],
    ["date", "2024-02-29", true],
    ["date", "2023-02-29", false],
    ["date", "1900-02-29", false],
    ["date", "2000-02-29", true],
    ["date", "2024-04-31", false],
    ["date", "2024-13-01", false],
    ["date", "2024-01-01Z", true],
    ["time", "10:00:00", true],
    ["time", "24:00:01", false],
    ["dateTime", "2024-01-01T10:00:00+10:00", true],
    ["dateTime", "2024-01-01 10:00:00", false],
    ["base64Binary", "QUJD", true],
    ["base64Binary", "QU JD", true],
    ["base64Binary", "QUJ", false],
    ["language", "en-AU", true],
    ["language", "en_AU", false],
    ["normalizedString", "anything", true],
  ] as const)("%s %p: %p", (type, value, holds) => {
    expect(lexicalHolds(type, value)).toBe(holds);
  });
});

describe("schemaFailures", () => {
  test("a kept attribute: declared and of its type, or not", () => {
    const at = "/Invoice/cac:InvoiceLine[1]/cbc:InvoicedQuantity[1]";
    expect(schemaFailures({ path: `${at}/@unitCode`, xml: 'unitCode="EA"' })).toEqual([]);
    expect(schemaFailures({ path: `${at}/@foo`, xml: 'foo="1"' })).toEqual([
      "cbc:InvoicedQuantity/@foo: not an attribute of Quantity",
    ]);
    // References are decoded before the value is read; one undefined isn't well-formed: placing warns.
    const amount = "/Invoice/cac:LegalMonetaryTotal[1]/cbc:PayableAmount[1]";
    expect(
      schemaFailures({ path: `${amount}/@currencyID`, xml: 'currencyID="&#65;&#x55;D"' }),
    ).toEqual([]);
    expect(schemaFailures({ path: `${amount}/@currencyID`, xml: 'currencyID="&bad;"' })).toEqual(
      [],
    );
    expect(schemaFailures({ path: `${amount}/@currencyID`, xml: "not an attribute" })).toEqual([]);
    // On an aggregate, or on the root, no attribute is declared.
    expect(attributeProblems("cac:Party", { ns: "", local: "a", value: "1" })).toEqual([
      "cac:Party/@a: not an attribute of cac:Party",
    ]);
    // In the XML Schema instance namespace, as any element takes it.
    const xsi = "http://www.w3.org/2001/XMLSchema-instance";
    expect(
      attributeProblems("Invoice", { ns: xsi, local: "schemaLocation", value: " a  b " }),
    ).toEqual([]);
    expect(
      attributeProblems("cac:Party", { ns: xsi, local: "schemaLocation", value: "a" }),
    ).toEqual([`cac:Party/@Q{${xsi}}schemaLocation: not pairs of a namespace and a location`]);
    // On an element UBL doesn't have, it is never placed.
    expect(attributeProblems("cbc:Nope", { ns: "", local: "a", value: "1" })).toEqual([]);
    expect(attributeProblems("cac:Nope", { ns: "", local: "a", value: "1" })).toEqual([]);
  });

  test("a kept element's xsi attributes: a schemaLocation or noNamespaceSchemaLocation anywhere; nil or another, never; a type is the library's limit", () => {
    const XSI = 'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"';
    const q = "Q{http://www.w3.org/2001/XMLSchema-instance}";
    const party = (party: string, name: string) => ({
      path: "/Invoice/cac:PayeeParty[1]",
      xml: `<cac:PayeeParty ${CAC} ${CBC} ${XSI} ${party}><cac:PartyName><cbc:Name ${name}>Payee</cbc:Name></cac:PartyName></cac:PayeeParty>`,
    });
    expect(
      schemaFailures(party('xsi:schemaLocation="a b"', 'xsi:noNamespaceSchemaLocation="n"')),
    ).toEqual([]);
    expect(schemaFailures(party('xsi:nil="true" a="1"', 'xsi:type="x" xsi:other="1"'))).toEqual([
      `cac:PayeeParty/@${q}nil: no UBL element is nillable`,
      "cac:PayeeParty/@a: not an attribute of PartyType",
      `cac:PayeeParty/cac:PartyName/cbc:Name/@${q}other: not an attribute XML Schema defines`,
    ]);
  });

  test("a kept element: its children, their order and number, its text and attributes", () => {
    const party = (inner: string) => ({
      path: "/Invoice/cac:PayeeParty[1]",
      xml: `<cac:PayeeParty ${CAC} ${CBC}>${inner}</cac:PayeeParty>`,
    });
    expect(
      schemaFailures(party("<cac:PartyName><cbc:Name>Payee</cbc:Name></cac:PartyName>")),
    ).toEqual([]);
    expect(
      schemaFailures(
        party(
          '<cac:PartyName><cbc:Name>P</cbc:Name></cac:PartyName><cac:PartyIdentification><cbc:ID x="1">1</cbc:ID></cac:PartyIdentification>',
        ),
      ),
    ).toEqual([
      "cac:PayeeParty/cac:PartyIdentification: out of schema order",
      "cac:PayeeParty/cac:PartyIdentification/cbc:ID/@x: not an attribute of Identifier",
    ]);
    expect(schemaFailures(party("<cac:PartyName/>"))).toEqual([
      "cac:PayeeParty/cac:PartyName/cbc:Name: required",
    ]);
    expect(schemaFailures(party("text"))).toEqual(["cac:PayeeParty: holds text"]);
    expect(schemaFailures(party("<cbc:Nope>1</cbc:Nope>"))).toEqual([
      "cac:PayeeParty/cbc:Nope: not a child of PartyType",
    ]);
    // Two TaxAmounts in a total.
    const total = `<cac:TaxTotal ${CAC} ${CBC}><cbc:TaxAmount currencyID="AUD">1</cbc:TaxAmount><cbc:TaxAmount currencyID="AUD">1</cbc:TaxAmount></cac:TaxTotal>`;
    expect(schemaFailures({ path: "/Invoice/cac:TaxTotal[2]", xml: total })).toEqual([
      "cac:TaxTotal/cbc:TaxAmount: at most 1",
    ]);
    // A basic element: a child, an extra attribute, a missing required one, content not of its type.
    const base = (xml: string) =>
      schemaFailures({ path: "/Invoice/cac:InvoiceLine[1]/cac:Price[1]/cbc:BaseQuantity[1]", xml });
    expect(base(`<cbc:BaseQuantity ${CBC} foo="1">1<cbc:ID>1</cbc:ID></cbc:BaseQuantity>`)).toEqual(
      ["cbc:BaseQuantity: holds an element", "cbc:BaseQuantity/@foo: not an attribute of Quantity"],
    );
    expect(
      schemaFailures({
        path: "/Invoice/cac:AllowanceCharge[1]/cbc:Amount[1]",
        xml: `<cbc:Amount ${CBC}>abc</cbc:Amount>`,
      }),
    ).toEqual(["cbc:Amount: not a decimal", "cbc:Amount/@currencyID: required"]);
    // An attribute of its type's that doesn't hold its form; one in another namespace, or xml:.
    expect(
      schemaFailures({
        path: "/Invoice/cac:AdditionalDocumentReference[1]/cac:Attachment[1]/cbc:EmbeddedDocumentBinaryObject[1]",
        xml: `<cbc:EmbeddedDocumentBinaryObject ${CBC} mimeCode="application/pdf" filename="a.pdf" uri="x" xmlns:q="urn:q" q:a="1" xml:lang="en">QUJD</cbc:EmbeddedDocumentBinaryObject>`,
      }),
    ).toEqual([
      "cbc:EmbeddedDocumentBinaryObject/@Q{urn:q}a: not an attribute of BinaryObject",
      "cbc:EmbeddedDocumentBinaryObject/@xml:lang: not an attribute of BinaryObject",
    ]);
    expect(
      schemaFailures({
        path: "/Invoice/cbc:Note[1]",
        xml: `<cbc:Note ${CBC} languageID="en AU">x</cbc:Note>`,
      }),
    ).toEqual(["cbc:Note/@languageID: not a language"]);
    // Under a parent that can't hold it, or outside UBL.
    expect(
      schemaFailures({
        path: "/Invoice/cac:Delivery[1]/cbc:Note[1]",
        xml: `<cbc:Note ${CBC}>x</cbc:Note>`,
      }),
    ).toEqual(["cbc:Note: not a child of DeliveryType"]);
    expect(
      schemaFailures({ path: "/Invoice/Q{urn:x/y}Z[1]", xml: '<Z xmlns="urn:x/y">z</Z>' }),
    ).toEqual(["Q{urn:x/y}Z: not a child of InvoiceType"]);
    // A project reference on a credit note, which CreditNoteType has no place for.
    expect(
      schemaFailures({
        path: "/CreditNote/cac:ProjectReference[1]",
        xml: `<cac:ProjectReference ${CAC} ${CBC}><cbc:ID>P-1</cbc:ID></cac:ProjectReference>`,
      }),
    ).toEqual(["cac:ProjectReference: not a child of CreditNoteType"]);
    // An attached document with no mimeCode, which the schema requires.
    const attachment = (attrs: string) =>
      schemaFailures({
        path: "/Invoice/cac:AdditionalDocumentReference[1]",
        xml: `<cac:AdditionalDocumentReference ${CAC} ${CBC}><cbc:ID>REF-1</cbc:ID><cac:Attachment><cbc:EmbeddedDocumentBinaryObject${attrs}>QUJD</cbc:EmbeddedDocumentBinaryObject></cac:Attachment></cac:AdditionalDocumentReference>`,
      });
    expect(attachment(' filename="a.pdf"')).toEqual([
      "cac:AdditionalDocumentReference/cac:Attachment/cbc:EmbeddedDocumentBinaryObject/@mimeCode: required",
    ]);
    expect(attachment("")).toEqual([
      "cac:AdditionalDocumentReference/cac:Attachment/cbc:EmbeddedDocumentBinaryObject/@mimeCode: required",
    ]);
    // The extension wrappers are judged; an element no schema declares, in extension content, isn't.
    const EXT =
      'xmlns:ext="urn:oasis:names:specification:ubl:schema:xsd:CommonExtensionComponents-2"';
    expect(
      schemaFailures({
        path: "/Invoice/ext:UBLExtensions[1]",
        xml: `<ext:UBLExtensions ${EXT}><Z xmlns="urn:x" a="1"/></ext:UBLExtensions>`,
      }),
    ).toEqual([
      "ext:UBLExtensions/Q{urn:x}Z: not a child of UBLExtensionsType",
      "ext:UBLExtensions/ext:UBLExtension: required",
    ]);
    expect(
      schemaFailures({
        path: "/Invoice/ext:UBLExtensions[1]",
        xml: `<ext:UBLExtensions ${EXT}><ext:UBLExtension><ext:ExtensionContent><Z xmlns="urn:x" a="1"/></ext:ExtensionContent></ext:UBLExtension></ext:UBLExtensions>`,
      }),
    ).toEqual([]);
    // An aggregate or extension element the schema doesn't declare, judged alone.
    for (const [prefix, uri] of [
      ["cac", "urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2"],
      ["ext", "urn:oasis:names:specification:ubl:schema:xsd:CommonExtensionComponents-2"],
    ])
      expect(schemaProblems(parseXml(`<${prefix}:Nope xmlns:${prefix}="${uri}"/>`))).toEqual([
        `${prefix}:Nope: not an element an Invoice or CreditNote holds`,
      ]);
    // An extension element the schema doesn't declare.
    expect(
      schemaFailures({
        path: "/Invoice/ext:UBLExtensions[1]",
        xml: `<ext:UBLExtensions ${EXT}><ext:UBLExtension><ext:Nope/><ext:ExtensionContent><Z xmlns="urn:x"/></ext:ExtensionContent></ext:UBLExtension></ext:UBLExtensions>`,
      }),
    ).toEqual(["ext:UBLExtensions/ext:UBLExtension/ext:Nope: not a child of UBLExtensionType"]);
  });

  test("keptSchemaFailures: the indexes of the kept fragments the schema refuses", () => {
    expect(
      keptSchemaFailures([
        { path: "/Invoice/cbc:Note[1]", xml: `<cbc:Note ${CBC}>ok</cbc:Note>` },
        { path: "/Invoice/cbc:ID[1]/@foo", xml: 'foo="1"' },
        { path: "/Invoice/cbc:Note[2]", xml: "<unclosed>" },
        { path: "/Invoice/cac:PayeeParty[1]", xml: `<cac:PayeeParty ${CAC}/>` },
      ]),
    ).toEqual([1]);
  });
});

test("elementType: a root's type, an aggregate's, and none for another", () => {
  expect(elementType(parseXml(`<cac:Party ${CAC}/>`), false)).toBe("PartyType");
  expect(elementType(parseXml(`<cbc:Note ${CBC}/>`), false)).toBeUndefined();
  expect(elementType(parseXml(`<Invoice xmlns="urn:x"/>`), true)).toBe("InvoiceType");
});

test("a kept time toUbl refuses is warned by toJson, as toUbl refuses it", async () => {
  const { toJson } = await import("../src/to-json");
  const { readFileSync } = await import("node:fs");
  const { VECTORS } = await import("./helpers");
  const xml = readFileSync(new URL("converter/out/payment.xml", VECTORS), "utf8").replace(
    "</cbc:IssueDate>",
    "</cbc:IssueDate><cbc:IssueTime>25:00:00</cbc:IssueTime>",
  );
  const { report } = toJson(xml);
  expect(report.warnings.filter((w) => w.code === "W_UNMAPPED_REFUSED").map((w) => w.path)).toEqual(
    ["/Invoice/cbc:IssueTime[1]"],
  );
});
