/**
 * toJson: UBL → Bookkee JSON, receive-tolerant.
 *
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { BookkeeDocument, TaxBreakdown } from "../src/document";
import { PeppolXmlError } from "../src/errors";
import { toJson } from "../src/to-json";
import { type ToUblResult, toUbl } from "../src/to-ubl";
import { HAVE_ARTEFACTS, officialExamples, VECTORS } from "./helpers";

function vector(name: string): { document: BookkeeDocument; options: Record<string, unknown> } {
  return JSON.parse(readFileSync(new URL(`converter/${name}.json`, VECTORS), "utf8"));
}

function ubl(name: string): string {
  const v = vector(name);
  return (toUbl(v.document, v.options) as ToUblResult).xml;
}

const INVOICE = ubl("payment");
const CREDIT_NOTE = ubl("credit-note-two-references");

function edit(xml: string, from: string | RegExp, to: string): string {
  const out = xml.replace(from, to);
  if (out === xml) throw new Error(`edit: ${String(from)} not found`);
  return out;
}

const codes = (xml: string) => toJson(xml).report.warnings.map((w) => w.code);

function errorCode(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    if (error instanceof PeppolXmlError) return error.code;
    throw error;
  }
  return "none";
}

describe("toJson refuses what isn't a UBL invoice or credit note", () => {
  test("another root, or Invoice in another namespace", () => {
    expect(
      errorCode(() =>
        toJson('<Order xmlns="urn:oasis:names:specification:ubl:schema:xsd:Order-2"/>'),
      ),
    ).toBe("NOT_INVOICE_OR_CREDIT_NOTE");
    expect(errorCode(() => toJson('<Invoice xmlns="urn:example"/>'))).toBe(
      "NOT_INVOICE_OR_CREDIT_NOTE",
    );
  });

  test("hostile XML is refused with its reason", () => {
    expect(
      errorCode(() => toJson(`<!DOCTYPE Invoice>${INVOICE.slice(INVOICE.indexOf("<Invoice"))}`)),
    ).toBe("XML_DOCTYPE");
    expect(errorCode(() => toJson(INVOICE, { maxBytes: 100 }))).toBe("XML_TOO_LARGE");
    expect(errorCode(() => toJson(INVOICE, { maxDepth: 3 }))).toBe("XML_TOO_DEEP");
    // Too many elements is a size limit, as the error code docs say.
    expect(errorCode(() => toJson(INVOICE, { maxElements: 10 }))).toBe("XML_TOO_LARGE");
    expect(errorCode(() => toJson("<Invoice"))).toBe("XML_NOT_WELL_FORMED");
  });
});

describe("toJson maps the document", () => {
  test("a plain invoice: header, parties, payment, totals, lines", () => {
    const { document, report, files } = toJson(new TextEncoder().encode(INVOICE), {
      target: "pint-aunz@1.1.4",
      id: "doc-1",
    });
    expect(document.id).toBe("doc-1");
    expect(document.type).toBe("invoice");
    expect(document.number).toBe("INV-1004");
    expect(document.supplier?.endpoint).toEqual({ scheme: "0151", value: "51824753556" });
    expect(document.payment?.means?.[1]).toEqual({
      code: "30",
      account: {
        scheme: "AU:BSB",
        branch: "082-001",
        id: "87654321",
        name: "Harbour Office Supplies",
      },
    });
    expect(document.payment?.means?.[0]?.account?.scheme).toBe("AU:BSB");
    expect(document.payment?.reference).toBe("INV-1004");
    expect(report.direction).toBe("ubl_to_bookkee");
    expect(report.target).toBe("pint-aunz@1.1.4");
    expect(report.validation).toEqual({ engine: null, official: null });
    expect(report.warnings).toEqual([]);
    expect(files).toEqual([]);
  });

  test("the report's target is null unless given: toJson reads every version the same", () => {
    expect(toJson(INVOICE).report.target).toBeNull();
  });

  test("a credit note: type, the due date from the first payment means, two preceding invoices", () => {
    const { document } = toJson(CREDIT_NOTE);
    expect(document.type).toBe("credit_note");
    expect(document.preceding?.map((p) => p.number)).toEqual(["INV-1001", "INV-1002"]);
    const withDue = toJson(
      edit(
        CREDIT_NOTE,
        "<cac:TaxTotal>",
        "<cac:PaymentMeans><cbc:PaymentMeansCode>30</cbc:PaymentMeansCode><cbc:PaymentDueDate>2027-01-12</cbc:PaymentDueDate><cac:PayeeFinancialAccount><cbc:ID>12345678</cbc:ID></cac:PayeeFinancialAccount></cac:PaymentMeans><cac:PaymentMeans><cbc:PaymentMeansCode>30</cbc:PaymentMeansCode><cbc:PaymentDueDate>2027-01-19</cbc:PaymentDueDate><cac:PayeeFinancialAccount><cbc:ID>12345678</cbc:ID></cac:PayeeFinancialAccount></cac:PaymentMeans><cac:TaxTotal>",
      ),
    );
    expect(withDue.document.due_date).toBe("2027-01-12");
    expect(withDue.document.ext?.["org.peppol"]?.unmapped?.map((u) => u.path)).toEqual([
      "/CreditNote/cac:PaymentMeans[2]/cbc:PaymentDueDate[1]",
    ]);
    const back = toUbl(withDue.document, { target: "pint-aunz@1.1.4" }) as ToUblResult;
    expect(back.xml.match(/<cbc:PaymentDueDate>/g)?.length).toBe(2);
    expect(back.xml).not.toContain("<cbc:DueDate>");
  });

  test("a credit note's project is its AdditionalDocumentReference with type code 50", () => {
    const xml = edit(
      CREDIT_NOTE,
      "<cac:AccountingSupplierParty>",
      "<cac:AdditionalDocumentReference><cbc:ID>PRJ-9</cbc:ID><cbc:DocumentTypeCode>50</cbc:DocumentTypeCode></cac:AdditionalDocumentReference><cac:AccountingSupplierParty>",
    );
    const { document, report } = toJson(xml);
    expect(document.references?.project).toBe("PRJ-9");
    expect(report.preserved_unmapped).toBe(0);
  });

  test("type codes: 383 is a debit note, others are kept", () => {
    expect(toJson(edit(INVOICE, ">380<", ">383<")).document.type).toBe("debit_note");
    const other = toJson(edit(INVOICE, ">380<", ">386<")).document;
    expect(other.type).toBe("other");
    expect(other.ext?.["org.peppol"]?.typeCode).toBe("386");
  });

  test("self-billing and other specifications are flagged", () => {
    const self = toJson(edit(INVOICE, ">380<", ">389<"));
    expect(self.document.ext?.["org.peppol"]?.selfBilling).toBe(true);
    expect(self.report.warnings.map((w) => w.code)).toEqual(["W_SELF_BILLING"]);
    expect(
      codes(edit(INVOICE, "urn:peppol:pint:billing-1@aunz-1", "urn:cen.eu:en16931:2017")),
    ).toEqual(["W_CUSTOMIZATION"]);
  });

  test("values are trimmed; a buyer reference of n/a is dropped", () => {
    const xml = edit(
      edit(INVOICE, "<cbc:ID>INV-1004</cbc:ID>", "<cbc:ID>\n  INV-1004 \n</cbc:ID>"),
      "<cac:OrderReference>",
      "<cbc:BuyerReference> n/a </cbc:BuyerReference><cac:OrderReference>",
    );
    const { document, report } = toJson(xml);
    expect(document.number).toBe("INV-1004");
    expect(document.references?.buyer_reference).toBeUndefined();
    expect(report.warnings.map((w) => w.code)).toEqual(["W_PLACEHOLDER_BUYER_REFERENCE"]);
  });

  test("embedded files become attachments, with their bytes and SHA-256", () => {
    const pdf = btoa("%PDF-1.4 fictitious");
    const xml = edit(
      INVOICE,
      "<cac:AccountingSupplierParty>",
      `<cac:AdditionalDocumentReference><cbc:ID>1</cbc:ID><cac:Attachment><cbc:EmbeddedDocumentBinaryObject mimeCode="application/pdf" filename="INV-1004.pdf">${pdf}</cbc:EmbeddedDocumentBinaryObject></cac:Attachment></cac:AdditionalDocumentReference><cac:AdditionalDocumentReference><cbc:ID>2</cbc:ID><cac:Attachment><cbc:EmbeddedDocumentBinaryObject>${btoa("x")}</cbc:EmbeddedDocumentBinaryObject></cac:Attachment></cac:AdditionalDocumentReference><cac:AdditionalDocumentReference><cbc:ID>3</cbc:ID><cac:Attachment><cbc:EmbeddedDocumentBinaryObject mimeCode="image/png">not base64!</cbc:EmbeddedDocumentBinaryObject></cac:Attachment></cac:AdditionalDocumentReference><cac:AccountingSupplierParty>`,
    );
    const { document, files, report } = toJson(xml);
    expect(document.attachments).toEqual([
      {
        role: "source",
        media_type: "application/pdf",
        sha256: files[0]?.sha256 as string,
        name: "INV-1004.pdf",
      },
      {
        role: "supporting",
        media_type: "application/octet-stream",
        sha256: files[1]?.sha256 as string,
      },
    ]);
    expect(new TextDecoder().decode(files[0]?.bytes)).toBe("%PDF-1.4 fictitious");
    expect(report.warnings.map((w) => w.code)).toEqual(["W_ATTACHMENT_NOT_BASE64"]);
    // The ADRs themselves are kept in UBL form, so the UBL can be rebuilt.
    expect(report.preserved_unmapped).toBe(3);
    const back = toUbl(document, { target: "pint-aunz@1.1.4" }) as ToUblResult;
    expect(back.xml).toContain('filename="INV-1004.pdf"');
    expect(back.report.warnings.map((w) => w.code)).toEqual(["W_NOT_WRITTEN"]);
  });

  test("a second tax total in the tax currency is kept unmapped", () => {
    const xml = edit(
      INVOICE,
      "<cac:LegalMonetaryTotal>",
      '<cac:TaxTotal><cbc:TaxAmount currencyID="NZD">19.50</cbc:TaxAmount></cac:TaxTotal><cac:LegalMonetaryTotal>',
    );
    const { document } = toJson(xml);
    expect(document.totals?.tax).toBe("17.99");
    expect(document.ext?.["org.peppol"]?.unmapped?.map((u) => u.path)).toEqual([
      "/Invoice/cac:TaxTotal[2]",
    ]);
  });

  test("a tax total with no breakdown is still read", () => {
    const xml = INVOICE.replace(/<cac:TaxSubtotal>[\s\S]*<\/cac:TaxSubtotal>/, "");
    expect(toJson(xml).document.totals?.tax).toBe("17.99");
  });

  test("amounts in another currency are kept with their currency", () => {
    const xml = edit(
      INVOICE,
      '<cbc:PayableAmount currencyID="AUD">',
      '<cbc:PayableAmount currencyID="NZD">',
    );
    const { document } = toJson(xml);
    expect(document.totals?.due).toBe("197.89");
    expect(document.ext?.["org.peppol"]?.unmapped).toEqual([
      {
        path: "/Invoice/cac:LegalMonetaryTotal[1]/cbc:PayableAmount[1]/@currencyID",
        xml: 'currencyID="NZD"',
      },
    ]);
    const back = toUbl(document, { target: "pint-aunz@1.1.4" }) as ToUblResult;
    expect(back.xml).toContain('<cbc:PayableAmount currencyID="NZD">197.89</cbc:PayableAmount>');
  });

  test("warnings: GST rate, tax category, arithmetic, charge indicator, differing payment ids", () => {
    expect(
      codes(edit(INVOICE, /<cbc:Percent>10<\/cbc:Percent>/g, "<cbc:Percent>15</cbc:Percent>")),
    ).toContain("W_GST_RATE");
    const k = INVOICE.replace(/<cbc:ID>S<\/cbc:ID>/g, "<cbc:ID>K</cbc:ID>");
    expect(codes(k)).toContain("W_TAX_CATEGORY");
    expect(toJson(k).document.lines?.[0]?.tax).toEqual({
      category: "GST",
      rate: "other",
      code: "K",
      percent: "10",
    });
    expect(
      codes(edit(INVOICE, ">197.89</cbc:PayableAmount>", ">198.89</cbc:PayableAmount>")),
    ).toEqual(["W_ARITH_TOTAL"]);
    const ac = ubl("allowances-charges");
    expect(
      codes(
        edit(
          ac,
          "<cbc:ChargeIndicator>false</cbc:ChargeIndicator>",
          "<cbc:ChargeIndicator>no</cbc:ChargeIndicator>",
        ),
      ),
    ).toContain("W_CHARGE_INDICATOR");
    const last = INVOICE.lastIndexOf("<cbc:PaymentID>INV-1004</cbc:PaymentID>");
    const second = `${INVOICE.slice(0, last)}<cbc:PaymentID>OTHER</cbc:PaymentID>${INVOICE.slice(last + 39)}`;
    const read = toJson(second);
    expect(read.report.warnings.map((w) => w.code)).toEqual(["W_PAYMENT_ID_VARIES"]);
    // The second PaymentID is kept, and written back in its own payment means.
    const back = toUbl(read.document, { target: "pint-aunz@1.1.4" }) as ToUblResult;
    expect(back.xml).toContain("<cbc:PaymentID>OTHER</cbc:PaymentID>");
    expect(back.xml.match(/<cbc:PaymentID>/g)?.length).toBe(3);
  });

  test("BPAY as A-NZ Guidance Note 02 writes it is read back as a BPAY entry", () => {
    const { document, report } = toJson(INVOICE);
    expect(document.payment?.means?.[2]).toEqual({
      code: "BPAY",
      bpay: { biller_code: "123456", crn: "1004000017" },
    });
    // Its CRN is that entry's own PaymentID, not a differing payment reference.
    expect(report.warnings.map((w) => w.code)).not.toContain("W_PAYMENT_ID_VARIES");
    expect(document.payment?.reference).toBe("INV-1004");
    // A named account at a branch called BPAY is an ordinary account.
    const named = toJson(
      edit(
        INVOICE,
        "<cbc:ID>123456</cbc:ID>",
        "<cbc:ID>123456</cbc:ID><cbc:Name>Gully Lane Plumbing</cbc:Name>",
      ),
    );
    expect(named.document.payment?.means?.[2]?.code).toBe("30");
  });

  test("ZZZ named BPAY in UBL is read as an ordinary payment means, and comes back the same", () => {
    const xml = edit(
      INVOICE,
      "<cac:PaymentTerms>",
      '<cac:PaymentMeans><cbc:PaymentMeansCode name="BPAY">ZZZ</cbc:PaymentMeansCode><cbc:PaymentID>INV-1004</cbc:PaymentID><cac:PayeeFinancialAccount><cbc:ID>123456</cbc:ID></cac:PayeeFinancialAccount></cac:PaymentMeans><cac:PaymentTerms>',
    );
    const { document } = toJson(xml);
    expect(document.payment?.means?.[3]).toEqual({ code: "ZZZ", account: { id: "123456" } });
    const back = toUbl(document, { target: "pint-aunz@1.1.4" }) as ToUblResult;
    expect(back.xml).toContain('<cbc:PaymentMeansCode name="BPAY">ZZZ</cbc:PaymentMeansCode>');
  });

  test("a legal registration with no scheme, and an unknown element and attribute, are kept", () => {
    const parties = ubl("parties");
    const xml = edit(
      parties,
      '<cbc:CompanyID schemeID="0151">51824753556</cbc:CompanyID>',
      '<cbc:CompanyID foo="bar">ACN 004 085 616</cbc:CompanyID><q:Extra xmlns:q="urn:example">x</q:Extra>',
    );
    const { document } = toJson(xml);
    expect(document.supplier?.identifiers?.find((i) => i.legal)).toEqual({
      value: "ACN 004 085 616",
      legal: true,
    });
    expect(document.ext?.["org.peppol"]?.unmapped).toEqual([
      {
        path: "/Invoice/cac:AccountingSupplierParty[1]/cac:Party[1]/cac:PartyLegalEntity[1]/cbc:CompanyID[1]/@foo",
        xml: 'foo="bar"',
      },
      {
        path: "/Invoice/cac:AccountingSupplierParty[1]/cac:Party[1]/cac:PartyLegalEntity[1]/Q{urn:example}Extra[1]",
        xml: '<ns1:Extra xmlns:ns1="urn:example">x</ns1:Extra>',
      },
    ]);
    const back = toUbl(document, { target: "pint-aunz@1.1.4" }) as ToUblResult;
    expect(back.xml).toContain('<cbc:CompanyID foo="bar">ACN 004 085 616</cbc:CompanyID>');
    expect(back.xml).toContain(">x</ns1:Extra>");
  });

  test("a seller identifier with no schemeID is kept as received, with a warning", () => {
    const xml = edit(
      INVOICE,
      '<cbc:EndpointID schemeID="0151">51824753556</cbc:EndpointID>',
      '<cbc:EndpointID schemeID="0151">51824753556</cbc:EndpointID>' +
        "<cac:PartyIdentification><cbc:ID>SUP-0042</cbc:ID></cac:PartyIdentification>" +
        '<cac:PartyIdentification><cbc:ID schemeID="0151">51100000170</cbc:ID></cac:PartyIdentification>',
    );
    const { document, report } = toJson(xml);
    const path = "/Invoice/cac:AccountingSupplierParty[1]/cac:Party[1]/cac:PartyIdentification[1]";
    expect(document.supplier?.identifiers?.filter((i) => i.legal !== true)).toEqual([
      { scheme: "AU:ABN", value: "51100000170" },
    ]);
    const unmapped = document.ext?.["org.peppol"]?.unmapped ?? [];
    expect(unmapped.map((u) => u.path)).toEqual([path]);
    expect(unmapped[0]?.xml).toMatch(/^<cac:PartyIdentification [^>]*><cbc:ID>SUP-0042<\/cbc:ID>/);
    expect(report.warnings).toEqual([
      {
        code: "W_ID_NO_SCHEME",
        detail: "A seller identifier has no schemeID: kept as received, not as an identifier",
        pointer: "/supplier/identifiers",
        path,
      },
    ]);
    expect(report.preserved_unmapped).toBe(1);
    // toUbl writes it back unchanged, beside the mapped one.
    const back = toUbl(document, { target: "pint-aunz@1.1.4" }) as ToUblResult;
    expect(back.ok).toBe(true);
    expect(back.xml).toMatch(
      /<cac:PartyIdentification>\s*<cbc:ID>SUP-0042<\/cbc:ID>\s*<\/cac:PartyIdentification>/,
    );
    expect(back.xml).toContain('<cbc:ID schemeID="0151">51100000170</cbc:ID>');
    expect(back.report.warnings.map((w) => w.code)).not.toContain("W_NOT_WRITTEN");
    // Read again, the same terms come back. toUbl appends kept fragments after the mapped
    // siblings, so the fragment's index among its siblings can change; the terms don't.
    const again = toJson(back.xml).document;
    expect(again.supplier).toEqual(document.supplier);
    expect(again.ext?.["org.peppol"]?.unmapped?.map((u) => u.xml)).toEqual(
      unmapped.map((u) => u.xml),
    );
  });

  test("a blank schemeID counts as none", () => {
    const xml = edit(
      INVOICE,
      '<cbc:EndpointID schemeID="0151">51824753556</cbc:EndpointID>',
      '<cbc:EndpointID schemeID="0151">51824753556</cbc:EndpointID>' +
        '<cac:PartyIdentification><cbc:ID schemeID=" ">SUP-0042</cbc:ID></cac:PartyIdentification>',
    );
    const { document, report } = toJson(xml);
    expect(document.supplier?.identifiers?.filter((i) => i.legal !== true)).toEqual([]);
    expect(report.warnings.map((w) => w.code)).toEqual(["W_ID_NO_SCHEME"]);
    expect(document.ext?.["org.peppol"]?.unmapped?.[0]?.xml).toContain('schemeID=" "');
    const buyer = edit(
      INVOICE,
      /(<cac:AccountingCustomerParty>\s*<cac:Party>\s*<cbc:EndpointID[^>]*>[^<]*<\/cbc:EndpointID>)/,
      '$1<cac:PartyIdentification><cbc:ID schemeID="">CUST-7</cbc:ID></cac:PartyIdentification>',
    );
    expect(toJson(buyer).document.buyer?.identifiers).toContainEqual({
      scheme: "seller_assigned",
      value: "CUST-7",
    });
  });

  test("a buyer identifier with no schemeID is still the seller-assigned one", () => {
    const xml = edit(
      INVOICE,
      /(<cac:AccountingCustomerParty>\s*<cac:Party>\s*<cbc:EndpointID[^>]*>[^<]*<\/cbc:EndpointID>)/,
      "$1<cac:PartyIdentification><cbc:ID>CUST-7</cbc:ID></cac:PartyIdentification>",
    );
    const { document, report } = toJson(xml);
    expect(document.buyer?.identifiers).toContainEqual({
      scheme: "seller_assigned",
      value: "CUST-7",
    });
    expect(document.references?.customer_account).toBe("CUST-7");
    expect(report.warnings.map((w) => w.code)).not.toContain("W_ID_NO_SCHEME");
  });

  test.skipIf(!HAVE_ARTEFACTS)("no official example gives an identifier with no scheme", () => {
    let warned = 0;
    for (const example of officialExamples()) {
      const { document, report } = toJson(example.xml);
      for (const party of [document.supplier, document.buyer]) {
        for (const id of party?.identifiers ?? []) {
          if (id.legal !== true) expect(id.scheme).toBeDefined();
        }
      }
      warned += report.warnings.filter((w) => w.code === "W_ID_NO_SCHEME").length;
    }
    // Every 1.1.3 and 1.1.4 AU seller example that prints its id with no scheme: one each.
    expect(warned).toBe(24);
  });

  test("a one-cent gap in a total is warned, noting it is within the rule's tolerance", () => {
    const xml = edit(
      edit(INVOICE, ">197.89</cbc:TaxInclusiveAmount>", ">197.90</cbc:TaxInclusiveAmount>"),
      ">197.89</cbc:PayableAmount>",
      ">197.90</cbc:PayableAmount>",
    );
    expect(toJson(xml).report.warnings).toEqual([
      {
        code: "W_ARITH_TOTAL",
        rule: "ibr-co-15",
        detail:
          "[ibr-co-15] /totals/total is 197.90; the formula gives 197.89 (within the rule's 0.02 tolerance)",
        pointer: "/totals/total",
      },
    ]);
    // A gap beyond the tolerance carries no such note.
    const far = edit(
      edit(INVOICE, ">197.89</cbc:TaxInclusiveAmount>", ">197.92</cbc:TaxInclusiveAmount>"),
      ">197.89</cbc:PayableAmount>",
      ">197.92</cbc:PayableAmount>",
    );
    expect(toJson(far).report.warnings.map((w) => w.detail)).toEqual([
      "[ibr-co-15] /totals/total is 197.92; the formula gives 197.89",
    ]);
    // No gap, no warning.
    expect(codes(INVOICE)).toEqual([]);
  });

  test("the issue's GST-inclusive example: net 9.14, GST 0.90, total 10.05", () => {
    // The issue's totals (three lines of 3.35 including GST), set on the test invoice.
    let xml = INVOICE.replace(/>179\.90</g, ">9.14<").replace(/>17\.99</g, ">0.90<");
    xml = xml.replace(/>197\.89</g, ">10.05<");
    const gap = toJson(xml).report.warnings.filter((w) => w.detail.startsWith("[ibr-co-15]"));
    expect(gap).toEqual([
      {
        code: "W_ARITH_TOTAL",
        rule: "ibr-co-15",
        detail:
          "[ibr-co-15] /totals/total is 10.05; the formula gives 10.04 (within the rule's 0.02 tolerance)",
        pointer: "/totals/total",
      },
    ]);
  });

  test("an amount valid in UBL but not a plain decimal is written plainly, with a warning", () => {
    const xml = edit(
      edit(
        INVOICE,
        '<cbc:PriceAmount currencyID="AUD">89.95</cbc:PriceAmount>',
        '<cbc:PriceAmount currencyID="AUD">+89.95</cbc:PriceAmount>',
      ),
      '<cbc:PayableAmount currencyID="AUD">197.89</cbc:PayableAmount>',
      '<cbc:PrepaidAmount currencyID="AUD">0.</cbc:PrepaidAmount><cbc:PayableAmount currencyID="AUD">0197.89</cbc:PayableAmount>',
    );
    const { document, report } = toJson(xml);
    expect(document.lines?.[0]?.unit_price).toBe("89.95");
    expect(document.totals?.paid).toBe("0");
    expect(document.totals?.due).toBe("197.89");
    expect(report.warnings).toEqual([
      {
        code: "W_AMOUNT_FORM",
        detail: 'The amount "0." is not a plain decimal: written as 0',
        path: "/Invoice/cac:LegalMonetaryTotal[1]/cbc:PrepaidAmount[1]",
      },
      {
        code: "W_AMOUNT_FORM",
        detail: 'The amount "0197.89" is not a plain decimal: written as 197.89',
        path: "/Invoice/cac:LegalMonetaryTotal[1]/cbc:PayableAmount[1]",
      },
      {
        code: "W_AMOUNT_FORM",
        detail: 'The amount "+89.95" is not a plain decimal: written as 89.95',
        path: "/Invoice/cac:InvoiceLine[1]/cac:Price[1]/cbc:PriceAmount[1]",
      },
    ]);
    // What isn't a decimal at all is still copied as printed.
    const bad = edit(INVOICE, ">89.95</cbc:PriceAmount>", ">about 90</cbc:PriceAmount>");
    expect(toJson(bad).document.lines?.[0]?.unit_price).toBe("about 90");
    expect(codes(bad)).not.toContain("W_AMOUNT_FORM");
  });

  test('payment terms of "n/a" are read as absent, with a warning', () => {
    const terms = (note: string) =>
      edit(
        INVOICE,
        "</cac:PaymentMeans>",
        `</cac:PaymentMeans><cac:PaymentTerms><cbc:Note>${note}</cbc:Note></cac:PaymentTerms>`,
      );
    const { document, report } = toJson(terms("  n/a "));
    expect(document.payment).not.toHaveProperty("terms");
    expect(report.warnings).toEqual([
      {
        code: "W_PLACEHOLDER_PAYMENT_TERMS",
        detail: 'The payment terms (ibt-020) are "n/a", a placeholder: read as absent',
        pointer: "/payment/terms",
      },
    ]);
    expect(toJson(terms("Net 30")).document.payment?.terms).toBe("Net 30");
    expect(codes(terms("N/A, see contract"))).toEqual([]);
  });

  describe("the seller's GST id", () => {
    const sellerTax = (value: string) =>
      toJson(
        edit(
          INVOICE,
          /(<cac:AccountingSupplierParty>[\s\S]*?<cac:PartyTaxScheme>\s*<cbc:CompanyID>)[^<]*/,
          `$1${value}`,
        ),
      ).document.supplier;

    test("a valid ABN is written as its 11 digits", () => {
      for (const printed of ["51 100 000 170", "ABN 51100000170", "51100000170"]) {
        expect(sellerTax(printed)?.tax_id).toEqual({ scheme: "AU:ABN", value: "51100000170" });
      }
      // Not a valid ABN: kept as printed.
      expect(sellerTax("51 100 000 171")?.tax_id).toEqual({
        scheme: "AU:ABN",
        value: "51 100 000 171",
      });
    });

    test("an ABN with a GST branch number is split, spaced or not", () => {
      for (const printed of ["51100000170002", "51 100 000 170 002"]) {
        const supplier = sellerTax(printed);
        expect(supplier?.tax_id).toEqual({ scheme: "AU:ABN", value: "51100000170" });
        expect(supplier?.identifiers).toContainEqual({ scheme: "AU:GST_BRANCH", value: "002" });
      }
    });
  });

  test("the currencies option refuses a document in another currency", () => {
    expect(toJson(INVOICE, { currencies: ["AUD"] }).document.currency).toBe("AUD");
    expect(toJson(INVOICE, { currencies: ["NZD", "AUD"] }).document.currency).toBe("AUD");
    expect(errorCode(() => toJson(INVOICE, { currencies: ["NZD"] }))).toBe("CURRENCY_NOT_ACCEPTED");
    expect(() => toJson(INVOICE, { currencies: [] })).toThrow(
      "The document currency is AUD, not one of none",
    );
    // Unset accepts any currency; a document that states none is not refused.
    const nzd = INVOICE.replaceAll('"AUD"', '"NZD"').replace(
      "<cbc:DocumentCurrencyCode>AUD<",
      "<cbc:DocumentCurrencyCode>NZD<",
    );
    expect(toJson(nzd).document.currency).toBe("NZD");
    const none = edit(INVOICE, /<cbc:DocumentCurrencyCode>AUD<\/cbc:DocumentCurrencyCode>/, "");
    expect(toJson(none, { currencies: ["AUD"] }).document).not.toHaveProperty("currency");
    const blank = edit(INVOICE, "<cbc:DocumentCurrencyCode>AUD<", "<cbc:DocumentCurrencyCode> <");
    expect(toJson(blank, { currencies: ["AUD"] }).document).not.toHaveProperty("currency");
  });

  describe("taxes other than GST", () => {
    const WET =
      '<cac:TaxSubtotal><cbc:TaxableAmount currencyID="AUD">179.90</cbc:TaxableAmount>' +
      '<cbc:TaxAmount currencyID="AUD">29.00</cbc:TaxAmount><cac:TaxCategory><cbc:ID>S</cbc:ID>' +
      "<cbc:Percent>29</cbc:Percent><cac:TaxScheme><cbc:ID>WET</cbc:ID></cac:TaxScheme></cac:TaxCategory></cac:TaxSubtotal>";
    const GST_ROW: TaxBreakdown = {
      category: "GST",
      rate: "standard",
      percent: "10",
      base: "179.90",
      amount: "17.99",
    };
    const total = (xml: string, amount: string) =>
      edit(
        edit(xml, ">197.89</cbc:TaxInclusiveAmount>", `>${amount}</cbc:TaxInclusiveAmount>`),
        ">197.89</cbc:PayableAmount>",
        `>${amount}</cbc:PayableAmount>`,
      );

    test("a WET subtotal in the GST tax total is kept out of the GST taxes and sums", () => {
      const xml = total(
        edit(
          edit(
            INVOICE,
            '<cbc:TaxAmount currencyID="AUD">17.99</cbc:TaxAmount>',
            '<cbc:TaxAmount currencyID="AUD">46.99</cbc:TaxAmount>',
          ),
          "</cac:TaxSubtotal>",
          `</cac:TaxSubtotal>${WET}`,
        ),
        "226.89",
      );
      const { document, report } = toJson(xml);
      expect(document.taxes).toEqual([GST_ROW]);
      // The printed tax total is copied as printed; it is the GST rows plus the WET, so no ibr-co-14.
      expect(document.totals?.tax).toBe("46.99");
      const path = "/Invoice/cac:TaxTotal[1]/cac:TaxSubtotal[2]";
      expect(document.ext?.["org.peppol"]?.unmapped?.map((u) => u.path)).toEqual([path]);
      expect(report.warnings).toEqual([
        {
          code: "W_TAX_NOT_GST",
          rule: "aligned-ibrp-047-aunz",
          detail:
            "A WET subtotal in category S of 29.00 is not GST: kept as received, out of the GST taxes",
          pointer: "/taxes",
          path,
        },
      ]);
      // A tax total that is neither the GST rows nor the GST rows and the others still fails ibr-co-14.
      const off = edit(xml, ">46.99</cbc:TaxAmount>", ">47.99</cbc:TaxAmount>");
      expect(toJson(off).report.warnings.map((w) => w.rule)).toContain("ibr-co-14");
    });

    test("the GST tax total is read wherever it sits", () => {
      const xml = edit(
        INVOICE,
        "<cac:TaxTotal>",
        `<cac:TaxTotal><cbc:TaxAmount currencyID="AUD">29.00</cbc:TaxAmount>${WET}</cac:TaxTotal><cac:TaxTotal>`,
      );
      const { document, report } = toJson(xml);
      expect(document.taxes).toEqual([GST_ROW]);
      expect(document.totals?.tax).toBe("17.99");
      expect(document.ext?.["org.peppol"]?.unmapped?.map((u) => u.path)).toEqual([
        "/Invoice/cac:TaxTotal[1]",
      ]);
      expect(report.warnings.map((w) => [w.code, w.path])).toEqual([
        ["W_TAX_NOT_GST", "/Invoice/cac:TaxTotal[1]/cac:TaxSubtotal[1]"],
      ]);
    });

    test("with no GST breakdown at all, the breakdown is read as before, with a warning", () => {
      // All category K; a VAT scheme; WET only. Each converts as it did before. toUbl writes
      // the K one back with one tax total, inventing no GST one, and refuses VAT and WET.
      const cases = [
        {
          xml: INVOICE.replace(/<cbc:ID>S<\/cbc:ID>/g, "<cbc:ID>K</cbc:ID>"),
          row: { category: "GST", rate: "other", code: "K" },
          detail: "A GST subtotal in category K of 17.99 is not GST",
          rule: undefined,
          refused: false,
        },
        {
          xml: INVOICE.replace(
            /(<cac:TaxSubtotal>[\s\S]*?<cac:TaxScheme>\s*<cbc:ID>)GST</,
            "$1VAT<",
          ),
          row: { category: "VAT", rate: "standard" },
          detail: "A VAT subtotal in category S of 17.99 is not GST",
          rule: "aligned-ibrp-047-aunz",
          refused: true,
        },
        {
          xml: INVOICE.replace(
            /<cac:TaxSubtotal>[\s\S]*<\/cac:TaxSubtotal>/,
            WET.replace(">29.00<", ">17.99<").replace(">29<", ">10<"),
          ),
          row: { category: "WET", rate: "standard" },
          detail: "A WET subtotal in category S of 17.99 is not GST",
          rule: "aligned-ibrp-047-aunz",
          refused: true,
        },
      ];
      for (const c of cases) {
        const { document, report } = toJson(c.xml);
        expect(document.totals?.tax).toBe("17.99");
        expect(document.taxes).toEqual([
          { ...c.row, percent: "10", base: "179.90", amount: "17.99" } as TaxBreakdown,
        ]);
        expect(document.ext?.["org.peppol"]?.unmapped).toBeUndefined();
        expect(report.warnings.filter((w) => w.code === "W_TAX_NOT_GST")).toEqual([
          {
            code: "W_TAX_NOT_GST",
            ...(c.rule === undefined ? {} : { rule: c.rule }),
            detail: `${c.detail}: no GST breakdown is printed, so it is read as the tax breakdown`,
            pointer: "/taxes/0",
          },
        ]);
        const back = toUbl(document, { target: "pint-aunz@1.1.4" });
        if (c.refused) {
          // A tax other than GST is refused by name (#15 point 3).
          if (back.ok) throw new Error("expected tax_not_gst");
          expect(back.refusals).toContainEqual(
            expect.objectContaining({
              rule: "aligned-ibrp-047-aunz",
              reason: "tax_not_gst",
              pointers: ["/taxes/0/category"],
            }),
          );
          // Only that refusal, and toJson gave only the warning: no false aligned-ibrp-s-08-aunz.
          expect(back.refusals.map((r) => r.reason)).toEqual(["tax_not_gst"]);
          expect(report.warnings.map((w) => w.code)).toEqual(["W_TAX_NOT_GST"]);
          continue;
        }
        if (!back.ok) throw new Error(JSON.stringify(back.refusals));
        expect(back.xml.match(/<cac:TaxTotal>/g)?.length).toBe(1);
        expect(back.xml.match(/<cac:TaxSubtotal>/g)?.length).toBe(1);
      }
      // A tax total with no breakdown, in the document currency, is still the one read.
      const bare = INVOICE.replace(/<cac:TaxSubtotal>[\s\S]*<\/cac:TaxSubtotal>/, "");
      expect(toJson(bare).document.totals?.tax).toBe("17.99");
    });

    test("a WET tax total of its own may be in the document total (ibr-co-15)", () => {
      const withWet = edit(
        INVOICE,
        "<cac:TaxTotal>",
        `<cac:TaxTotal><cbc:TaxAmount currencyID="AUD">29.00</cbc:TaxAmount>${WET}</cac:TaxTotal><cac:TaxTotal>`,
      );
      expect(codes(total(withWet, "226.89"))).toEqual(["W_TAX_NOT_GST"]);
      // Neither net + GST nor net + GST + WET: still a gap.
      expect(codes(total(withWet, "226.95"))).toContain("W_ARITH_TOTAL");
    });
  });

  test("warnings from a PINT rule name it in rule", () => {
    const line = toJson(edit(INVOICE, ">89.95</cbc:PriceAmount>", ">89.97</cbc:PriceAmount>"));
    expect(line.report.warnings.map((w) => [w.code, w.rule])).toEqual([
      ["W_ARITH_LINE", "aligned-ibrp-053"],
    ]);
    const totalGap = toJson(
      edit(INVOICE, ">197.89</cbc:PayableAmount>", ">198.89</cbc:PayableAmount>"),
    );
    expect(totalGap.report.warnings.map((w) => [w.code, w.rule])).toEqual([
      ["W_ARITH_TOTAL", "ibr-co-16"],
    ]);
    // A warning that comes from no PINT rule has none.
    const placeholder = toJson(
      edit(
        INVOICE,
        "</cac:PaymentMeans>",
        "</cac:PaymentMeans><cac:PaymentTerms><cbc:Note>n/a</cbc:Note></cac:PaymentTerms>",
      ),
    );
    expect(placeholder.report.warnings.map((w) => w.code)).toEqual(["W_PLACEHOLDER_PAYMENT_TERMS"]);
    expect(placeholder.report.warnings[0]).not.toHaveProperty("rule");
  });

  test("is pure: the same input gives the same output", () => {
    expect(JSON.stringify(toJson(INVOICE))).toBe(JSON.stringify(toJson(INVOICE)));
  });
});

describe("toJson: base quantity and line nets", () => {
  const withPrice = (amount: string, base?: string) =>
    edit(
      INVOICE,
      '<cbc:PriceAmount currencyID="AUD">89.95</cbc:PriceAmount>',
      `<cbc:PriceAmount currencyID="AUD">${amount}</cbc:PriceAmount>${
        base === undefined ? "" : `<cbc:BaseQuantity unitCode="EA">${base}</cbc:BaseQuantity>`
      }`,
    );

  test("the base quantity and its unit are read", () => {
    const { document, report } = toJson(withPrice("8995", "100"));
    expect(document.lines?.[0]).toMatchObject({
      unit_price: "8995",
      base_quantity: { value: "100", unit: "EA" },
    });
    expect(report.warnings).toEqual([]);
    expect(toJson(INVOICE).document.lines?.[0]).not.toHaveProperty("base_quantity");
  });

  test("a line net the formula doesn't give is a warning (aligned-ibrp-053)", () => {
    expect(codes(withPrice("8995"))).toEqual(["W_ARITH_LINE"]);
    expect(toJson(withPrice("9000", "100")).report.warnings[0]?.detail).toBe(
      "[aligned-ibrp-053] /lines/0/net is 179.90; the formula gives 180.00",
    );
    expect(codes(withPrice("89.96"))).toEqual([]);
    expect(codes(withPrice("89.97"))).toEqual(["W_ARITH_LINE"]);
  });

  test("a base quantity of zero or less, or not a decimal, is kept as received with a warning (ibr-087)", () => {
    const path = "/Invoice/cac:InvoiceLine[1]/cac:Price[1]/cbc:BaseQuantity[1]";
    for (const base of ["0", "-1", "lots"]) {
      const { document, report } = toJson(withPrice("8995", base));
      expect(document.lines?.[0]).not.toHaveProperty("base_quantity");
      expect(document.lines?.[0]).not.toHaveProperty("base_unit_code");
      expect(document.ext?.["org.peppol"]?.unmapped?.map((u) => u.path)).toEqual([path]);
      // The net check is skipped: the formula needs a base quantity above zero.
      expect(report.warnings).toEqual([
        {
          code: "W_BASE_QUANTITY",
          rule: "ibr-087",
          detail: `[ibr-087] The base quantity "${base}" is not a decimal above zero: kept as received`,
          pointer: "/lines/0",
          path,
        },
      ]);
      expect(document.ext?.["org.peppol"]?.unmapped?.[0]?.xml).toContain(
        `unitCode="EA">${base}</cbc:BaseQuantity>`,
      );
    }
  });

  test("a base quantity in another unit than the quantity is a warning (ibr-088)", () => {
    const xml = edit(
      withPrice("8995", "100"),
      '<cbc:BaseQuantity unitCode="EA">',
      '<cbc:BaseQuantity unitCode="KGM">',
    );
    const { document, report } = toJson(xml);
    expect(document.lines?.[0]?.base_quantity).toEqual({ value: "100", unit: "KGM" });
    expect(report.warnings).toEqual([
      {
        code: "W_BASE_QUANTITY",
        rule: "ibr-088",
        detail: "[ibr-088] The base quantity's unit KGM is not the quantity's unit EA",
        pointer: "/lines/0/base_quantity/unit",
      },
    ]);
    // A unit on the base quantity only, with none on the quantity, also differs.
    const noUnit = edit(
      withPrice("8995", "100"),
      '<cbc:InvoicedQuantity unitCode="EA">',
      "<cbc:InvoicedQuantity>",
    );
    expect(toJson(noUnit).report.warnings.map((w) => w.detail)).toEqual([
      "[ibr-088] The base quantity's unit EA is not the quantity's unit (none given)",
    ]);
    // No quantity element at all: the rule doesn't apply.
    const noQuantity = INVOICE.replace(
      /<cbc:InvoicedQuantity[^>]*>[^<]*<\/cbc:InvoicedQuantity>/,
      "",
    );
    const bare = edit(
      edit(noQuantity, ">89.95</cbc:PriceAmount>", ">8995</cbc:PriceAmount>"),
      "</cbc:PriceAmount>",
      '</cbc:PriceAmount><cbc:BaseQuantity unitCode="EA">100</cbc:BaseQuantity>',
    );
    expect(codes(bare)).not.toContain("W_BASE_QUANTITY");
    // A quantity with its unit but no value: the units are compared all the same.
    const empty = edit(
      withPrice("8995", "100"),
      /<cbc:InvoicedQuantity unitCode="EA">[^<]*</,
      '<cbc:InvoicedQuantity unitCode="EA"><',
    );
    expect(codes(empty)).not.toContain("W_BASE_QUANTITY");
    const emptyOther = edit(
      empty,
      '<cbc:BaseQuantity unitCode="EA">',
      '<cbc:BaseQuantity unitCode="KGM">',
    );
    expect(codes(emptyOther)).toContain("W_BASE_QUANTITY");
  });
});
