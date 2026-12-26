/**
 * toJson: UBL → Bookkee JSON, receive-tolerant.
 *
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { BOOKKEE_VERSION } from "../src/document";
import { PeppolXmlError } from "../src/errors";
import { toJson } from "../src/to-json";
import { type ToUblResult, toUbl } from "../src/to-ubl";
import { VECTORS } from "./helpers";

/** A vector's UBL, as written to `vectors/converter/out`. */
function ubl(name: string): string {
  return readFileSync(new URL(`converter/out/${name}.xml`, VECTORS), "utf8");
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
    expect(errorCode(() => toJson("<Invoice"))).toBe("XML_NOT_WELL_FORMED");
  });
});

describe("toJson maps the document", () => {
  test("a plain invoice: header, parties, payment, totals, lines", () => {
    const { document, report, files } = toJson(new TextEncoder().encode(INVOICE), {
      target: "pint-aunz@1.1.4",
      id: "doc-1",
    });
    expect(document.bookkee).toBe(BOOKKEE_VERSION);
    expect(document.bookkee).toBe("0.3");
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
    expect(document.tax_codes).toEqual([
      { id: "S10", category: "GST", rate: "standard", percent: "10" },
    ]);
    expect(document.lines).toEqual([
      {
        id: "1",
        name: "Toner cartridge",
        description: "Printer toner",
        quantity: "2",
        unit: "each",
        unit_code: "EA",
        unit_price: "89.95",
        tax: { code: "S10", amount: "17.99" },
        net: "179.90",
      },
    ]);
    expect(document.taxes).toEqual([{ code: "S10", base: "179.90", amount: "17.99" }]);
    expect(document.totals).toMatchObject({ net: "179.90", tax: "17.99", total: "197.89" });
    expect(document).not.toHaveProperty("bookkeeping");
    expect(report.derived).toEqual([
      {
        ibt: "tax.amount",
        value: "17.99",
        reason: "net × 10%, rounded half away from zero",
        pointer: "/lines/0/tax/amount",
      },
    ]);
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

  test("values are trimmed; a buyer reference of n/a is read as given", () => {
    const xml = edit(
      edit(INVOICE, "<cbc:ID>INV-1004</cbc:ID>", "<cbc:ID>\n  INV-1004 \n</cbc:ID>"),
      "<cac:OrderReference>",
      "<cbc:BuyerReference> n/a </cbc:BuyerReference><cac:OrderReference>",
    );
    const { document, report } = toJson(xml);
    expect(document.number).toBe("INV-1004");
    expect(document.references?.buyer_reference).toBe("n/a");
    expect(report.warnings).toEqual([]);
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
    const read = toJson(k);
    expect(read.report.warnings).toContainEqual({
      code: "W_TAX_CATEGORY",
      detail: "Tax category K is not one PINT A-NZ uses",
      pointer: "/tax_codes/0/pint_category",
    });
    // K is outside the type's categories: kept as printed, for toUbl to refuse.
    expect(read.document.tax_codes as unknown[]).toEqual([
      { id: "K10", category: "other", percent: "10", pint_category: "K" },
    ]);
    expect(read.document.lines?.[0]?.tax).toEqual({ code: "K10" });
    expect(read.report.derived).toEqual([]);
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
    const varied = toJson(second);
    expect(varied.report.warnings.map((w) => w.code)).toEqual(["W_PAYMENT_ID_VARIES"]);
    // The second PaymentID is kept, and written back in its own payment means.
    const back = toUbl(varied.document, { target: "pint-aunz@1.1.4" }) as ToUblResult;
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

  test("ZZZ with an account id is read as given: code, text and account, never a wallet", () => {
    const xml = edit(
      INVOICE,
      "<cac:PaymentTerms>",
      '<cac:PaymentMeans><cbc:PaymentMeansCode name="USDC on ethereum">ZZZ</cbc:PaymentMeansCode><cac:PayeeFinancialAccount><cbc:ID>0x0000000000000000000000000000000000000001</cbc:ID></cac:PayeeFinancialAccount></cac:PaymentMeans><cac:PaymentTerms>',
    );
    const { document, report } = toJson(xml);
    expect(document.payment?.means?.[3]).toEqual({
      code: "ZZZ",
      text: "USDC on ethereum",
      account: { id: "0x0000000000000000000000000000000000000001" },
    });
    expect(report.preserved_unmapped).toBe(0);
  });

  test("ZZZ named BPAY in UBL is read as an ordinary payment means, and comes back the same", () => {
    const xml = edit(
      INVOICE,
      "<cac:PaymentTerms>",
      '<cac:PaymentMeans><cbc:PaymentMeansCode name="BPAY">ZZZ</cbc:PaymentMeansCode><cbc:PaymentID>INV-1004</cbc:PaymentID><cac:PayeeFinancialAccount><cbc:ID>123456</cbc:ID></cac:PayeeFinancialAccount></cac:PaymentMeans><cac:PaymentTerms>',
    );
    const { document } = toJson(xml);
    expect(document.payment?.means?.[3]).toEqual({
      code: "ZZZ",
      text: "BPAY",
      account: { id: "123456" },
    });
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
      base_quantity: "100",
      base_unit_code: "EA",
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

  test("a base quantity of zero is read as printed and not used in the net check", () => {
    const { document, report } = toJson(withPrice("8995", "0"));
    expect(document.lines?.[0]?.base_quantity).toBe("0");
    expect(report.warnings).toEqual([]);
  });
});

describe("toJson: lines carry the item", () => {
  test("name, description, sku, buyer item id, barcode and origin country are on the line", () => {
    const { document, report } = toJson(ubl("lines-and-items"));
    const line = document.lines?.[0];
    expect(line).toMatchObject({
      id: "A1",
      name: "Wall bracket",
      description: "Wall bracket, steel",
      sku: "WB-100",
      buyer_item_id: "STAT-009",
      barcode: { scheme: "0160", value: "09312345678907" },
      origin_country: "AU",
      order_line_ref: "3",
      tax: { code: "S10", amount: "6.00" },
      net: "60.00",
    });
    expect(line).not.toHaveProperty("item");
    expect(line).not.toHaveProperty("total");
    expect(report.preserved_unmapped).toBe(0);
  });

  test("line allowances and charges carry no tax", () => {
    const xml = edit(
      INVOICE,
      '<cbc:LineExtensionAmount currencyID="AUD">179.90</cbc:LineExtensionAmount>\n    <cac:Item>',
      '<cbc:LineExtensionAmount currencyID="AUD">179.90</cbc:LineExtensionAmount><cac:AllowanceCharge><cbc:ChargeIndicator>false</cbc:ChargeIndicator><cbc:AllowanceChargeReason>Promotion</cbc:AllowanceChargeReason><cbc:Amount currencyID="AUD">0.00</cbc:Amount></cac:AllowanceCharge><cac:Item>',
    );
    expect(toJson(xml).document.lines?.[0]?.allowances_charges).toEqual([
      { kind: "allowance", reason: "Promotion", amount: "0.00" },
    ]);
  });
});

/** A tax category in UBL. */
interface Cat {
  id: string;
  percent?: string;
}

const category = (tag: string, c: Cat) =>
  `<cac:${tag}><cbc:ID>${c.id}</cbc:ID>${
    c.percent === undefined ? "" : `<cbc:Percent>${c.percent}</cbc:Percent>`
  }<cac:TaxScheme><cbc:ID>GST</cbc:ID></cac:TaxScheme></cac:${tag}>`;

/** A bare invoice with the given lines, document allowances and charges, and breakdown rows. */
function invoice(spec: {
  currency?: string;
  lines: (Cat & { net: string })[];
  acs?: (Cat & { charge: boolean; amount: string })[];
  rows: (Cat & { base: string; amount: string })[];
}): string {
  const cur = spec.currency ?? "AUD";
  const amt = (tag: string, v: string) => `<cbc:${tag} currencyID="${cur}">${v}</cbc:${tag}>`;
  const acs = (spec.acs ?? [])
    .map(
      (ac) =>
        `<cac:AllowanceCharge><cbc:ChargeIndicator>${ac.charge}</cbc:ChargeIndicator>${amt("Amount", ac.amount)}${category("TaxCategory", ac)}</cac:AllowanceCharge>`,
    )
    .join("");
  const rows = spec.rows
    .map(
      (row) =>
        `<cac:TaxSubtotal>${amt("TaxableAmount", row.base)}${amt("TaxAmount", row.amount)}${category("TaxCategory", row)}</cac:TaxSubtotal>`,
    )
    .join("");
  const lines = spec.lines
    .map(
      (line, i) =>
        `<cac:InvoiceLine><cbc:ID>${i + 1}</cbc:ID>${amt("LineExtensionAmount", line.net)}<cac:Item><cbc:Name>Item ${i + 1}</cbc:Name>${category("ClassifiedTaxCategory", line)}</cac:Item></cac:InvoiceLine>`,
    )
    .join("");
  return `<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2" xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2" xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2"><cbc:ID>INV-1</cbc:ID><cbc:InvoiceTypeCode>380</cbc:InvoiceTypeCode><cbc:DocumentCurrencyCode>${cur}</cbc:DocumentCurrencyCode>${acs}<cac:TaxTotal>${rows}</cac:TaxTotal>${lines}</Invoice>`;
}

const S10 = { id: "S", percent: "10" };
const gst = (xml: string) => {
  const { document, report } = toJson(xml);
  return {
    lines: document.lines?.map((l) => l.tax.amount),
    acs: document.allowances_charges?.map((ac) => ac.tax?.amount),
    derived: report.derived,
    lineGst: report.warnings.filter((w) => w.code === "W_LINE_GST"),
  };
};

describe("toJson: tax codes by reference", () => {
  test("one code per category and percent as written, in the order lines, allowances and charges, rows", () => {
    const { document, report } = toJson(
      invoice({
        lines: [
          { id: "S", percent: "15", net: "10.00" },
          { ...S10, net: "10.00" },
          { id: "S", percent: "10.00", net: "10.00" },
          { id: "S", percent: "12.50", net: "8.00" },
          { id: "Z", percent: "0", net: "5.00" },
          { id: "E", percent: "0", net: "5.00" },
          { id: "G", percent: "0", net: "5.00" },
          { id: "O", net: "5.00" },
        ],
        acs: [
          { id: "Z", percent: "0", charge: true, amount: "1.00" },
          { charge: false, amount: "2.00", id: "S", percent: "5" },
        ],
        rows: [
          { id: "S", percent: "15", base: "10.00", amount: "1.50" },
          { ...S10, base: "20.00", amount: "2.00" },
          { id: "S", percent: "12.50", base: "8.00", amount: "1.00" },
          { id: "S", percent: "5", base: "-2.00", amount: "-0.10" },
          { id: "Z", percent: "0", base: "6.00", amount: "0.00" },
          { id: "E", percent: "0", base: "5.00", amount: "0.00" },
          { id: "G", percent: "0", base: "5.00", amount: "0.00" },
          { id: "O", base: "5.00", amount: "0.00" },
          { id: "S", percent: "20", base: "0.00", amount: "0.00" },
        ],
      }),
    );
    expect(document.tax_codes).toEqual([
      { id: "S15", category: "GST", rate: "standard", percent: "15" },
      { id: "S10", category: "GST", rate: "standard", percent: "10" },
      // 10.00 is the rate of S10, written otherwise: its own code, so the UBL comes back as written.
      { id: "S10-2", category: "GST", rate: "standard", percent: "10.00" },
      { id: "S12.5", category: "GST", rate: "standard", percent: "12.50" },
      { id: "Z", category: "GST", rate: "free", percent: "0" },
      { id: "E", category: "GST", rate: "input_taxed", percent: "0" },
      { id: "G", category: "GST", rate: "export", percent: "0" },
      { id: "O", category: "GST", rate: "out_of_scope" },
      { id: "S5", category: "GST", rate: "standard", percent: "5" },
      { id: "S20", category: "GST", rate: "standard", percent: "20" },
    ]);
    expect(document.lines?.map((l) => l.tax)).toEqual([
      { code: "S15", amount: "1.50" },
      { code: "S10", amount: "1.00" },
      { code: "S10-2", amount: "1.00" },
      { code: "S12.5", amount: "1.00" },
      { code: "Z", amount: "0.00" },
      { code: "E", amount: "0.00" },
      { code: "G", amount: "0.00" },
      { code: "O", amount: "0.00" },
    ]);
    expect(document.allowances_charges?.map((ac) => ac.tax)).toEqual([
      { code: "Z", amount: "0.00" },
      { code: "S5", amount: "0.10" },
    ]);
    expect(document.taxes?.map((row) => row.code)).toEqual([
      "S15",
      "S10",
      "S12.5",
      "S5",
      "Z",
      "E",
      "G",
      "O",
      "S20",
    ]);
    expect(report.warnings.filter((w) => w.code === "W_LINE_GST")).toEqual([]);
    expect(report.derived.find((d) => d.pointer === "/lines/4/tax/amount")).toEqual({
      ibt: "tax.amount",
      value: "0.00",
      reason: "free (Z): no GST",
      pointer: "/lines/4/tax/amount",
    });
    expect(report.derived).toHaveLength(10);
  });

  test("an O's percent is kept unmapped, not on its code", () => {
    const { document } = toJson(
      invoice({
        lines: [{ id: "O", percent: "0", net: "5.00" }],
        rows: [{ id: "O", base: "5.00", amount: "0.00" }],
      }),
    );
    expect(document.tax_codes).toEqual([{ id: "O", category: "GST", rate: "out_of_scope" }]);
    expect(document.ext?.["org.peppol"]?.unmapped?.map((u) => u.path)).toEqual([
      "/Invoice/cac:InvoiceLine[1]/cac:Item[1]/cac:ClassifiedTaxCategory[1]/cbc:Percent[1]",
    ]);
  });

  test("a standard rate other than 10% from an Australian seller is flagged at its code", () => {
    const read = toJson(
      edit(INVOICE, /<cbc:Percent>10<\/cbc:Percent>/g, "<cbc:Percent>15</cbc:Percent>"),
    );
    expect(read.report.warnings).toContainEqual({
      code: "W_GST_RATE",
      detail: "Standard rate of 15% from an Australian seller",
      pointer: "/tax_codes/0/percent",
    });
  });
});

describe("toJson: line GST, allocated to the breakdown", () => {
  test("rounded GST that sums to the row is written as is", () => {
    const r = gst(
      invoice({
        lines: [
          { ...S10, net: "10.03" },
          { ...S10, net: "10.04" },
        ],
        rows: [{ ...S10, base: "20.07", amount: "2.00" }],
      }),
    );
    expect(r.lines).toEqual(["1.00", "1.00"]);
    expect(r.lineGst).toEqual([]);
  });

  test("a cent is moved on the line with the largest rounding remainder", () => {
    const r = gst(
      invoice({
        lines: [
          { ...S10, net: "10.03" },
          { ...S10, net: "10.04" },
          { ...S10, net: "10.06" },
        ],
        rows: [{ ...S10, base: "30.13", amount: "3.02" }],
      }),
    );
    // 1.003, 1.004 and 1.006 round to 1.00, 1.00 and 1.01; the row needs a cent more.
    expect(r.lines).toEqual(["1.00", "1.01", "1.01"]);
    expect(r.derived).toEqual([
      {
        ibt: "tax.amount",
        value: "1.00",
        reason: "net × 10%, rounded half away from zero",
        pointer: "/lines/0/tax/amount",
      },
      {
        ibt: "tax.amount",
        value: "1.01",
        reason:
          "net × 10%, rounded half away from zero, then moved a cent so the items at S10 sum to the breakdown GST 3.02",
        pointer: "/lines/1/tax/amount",
      },
      {
        ibt: "tax.amount",
        value: "1.01",
        reason: "net × 10%, rounded half away from zero",
        pointer: "/lines/2/tax/amount",
      },
    ]);
  });

  test("a tie is broken by line order, in either direction", () => {
    const up = gst(
      invoice({
        lines: [
          { ...S10, net: "0.14" },
          { ...S10, net: "0.14" },
        ],
        rows: [{ ...S10, base: "0.28", amount: "0.03" }],
      }),
    );
    expect(up.lines).toEqual(["0.02", "0.01"]);
    const down = gst(
      invoice({
        lines: [
          { ...S10, net: "0.05" },
          { ...S10, net: "0.05" },
          { ...S10, net: "0.05" },
        ],
        rows: [{ ...S10, base: "0.15", amount: "0.02" }],
      }),
    );
    expect(down.lines).toEqual(["0.00", "0.01", "0.01"]);
    expect(down.lineGst).toEqual([]);
  });

  test("a document allowance at the rate comes off the row and takes part in the allocation", () => {
    const r = gst(
      invoice({
        lines: [{ ...S10, net: "100.04" }],
        acs: [{ ...S10, charge: false, amount: "0.05" }],
        rows: [{ ...S10, base: "99.99", amount: "10.00" }],
      }),
    );
    // 10.004 rounds to 10.00 and the allowance's 0.005 to 0.01: 9.99. The
    // allowance's remainder is the larger, so its GST moves to 0.00.
    expect(r.lines).toEqual(["10.00"]);
    expect(r.acs).toEqual(["0.00"]);
    expect(r.derived.map((d) => d.pointer)).toEqual([
      "/lines/0/tax/amount",
      "/allowances_charges/0/tax/amount",
    ]);
  });

  test("a document charge at the rate adds to the row", () => {
    const r = gst(
      invoice({
        lines: [{ ...S10, net: "100.00" }],
        acs: [{ ...S10, charge: true, amount: "15.00" }],
        rows: [{ ...S10, base: "115.00", amount: "11.50" }],
      }),
    );
    expect(r.lines).toEqual(["10.00"]);
    expect(r.acs).toEqual(["1.50"]);
  });

  test("a row that can't be met within a cent an item is a warning, and the lines keep their net only", () => {
    const xml = invoice({
      lines: [
        { ...S10, net: "100.00" },
        { id: "Z", percent: "0", net: "5.00" },
      ],
      rows: [
        { id: "Z", percent: "0", base: "5.00", amount: "0.00" },
        { ...S10, base: "100.00", amount: "12.00" },
      ],
    });
    const r = gst(xml);
    expect(r.lines).toEqual([undefined, "0.00"]);
    expect(r.lineGst).toEqual([
      {
        code: "W_LINE_GST",
        detail:
          "The GST of the items at S10, each rounded, sums to 10.00; it can't be made the breakdown's 12.00 by moving at most one cent an item, keeping each of its net's sign, so their GST is not written",
        pointer: "/taxes/1",
      },
    ]);
    expect(r.derived.map((d) => d.pointer)).toEqual(["/lines/1/tax/amount"]);
    expect(toJson(xml).document.lines?.[0]?.tax).toEqual({ code: "S10" });
  });

  test("a rate whose items' GST can't be worked out gets none, with a warning at its row or code", () => {
    // A standard rate with no percent: at the code, with no row.
    const noPercent = gst(invoice({ lines: [{ id: "S", net: "10.00" }], rows: [] }));
    expect(noPercent.lines).toEqual([undefined]);
    expect(noPercent.lineGst.map((w) => [w.detail, w.pointer])).toEqual([
      ["Tax code S has no percent: its items' GST is not written", "/tax_codes/0"],
    ]);
    // An item with no net: at the rate's row.
    const noNet = gst(
      edit(
        invoice({
          lines: [
            { ...S10, net: "10.00" },
            { ...S10, net: "20.00" },
          ],
          rows: [{ ...S10, base: "30.00", amount: "3.00" }],
        }),
        '<cbc:LineExtensionAmount currencyID="AUD">20.00</cbc:LineExtensionAmount>',
        "",
      ),
    );
    expect(noNet.lines).toEqual([undefined, undefined]);
    expect(noNet.lineGst.map((w) => [w.detail, w.pointer])).toEqual([
      ["An item at S10 has no net: its items' GST is not written", "/taxes/0"],
    ]);
    // A row's GST that isn't a number.
    const badRow = gst(
      invoice({
        lines: [{ ...S10, net: "10.00" }],
        rows: [{ ...S10, base: "10.00", amount: "1.0x" }],
      }),
    );
    expect(badRow.lines).toEqual([undefined]);
    expect(badRow.lineGst.map((w) => [w.detail, w.pointer])).toEqual([
      ["The breakdown GST at S10 is not a number: its items' GST is not written", "/taxes/0"],
    ]);
  });

  test("a tax scheme other than GST is read as GST, and a category with no id is kept as printed", () => {
    const vat = toJson(
      edit(
        invoice({
          lines: [{ ...S10, net: "10.00" }],
          rows: [{ ...S10, base: "10.00", amount: "1.00" }],
        }),
        /(<cac:ClassifiedTaxCategory>[\s\S]*?<cac:TaxScheme><cbc:ID>)GST/,
        "$1VAT",
      ),
    );
    expect(vat.report.warnings.map((w) => [w.code, w.pointer])).toEqual([
      ["W_TAX_SCHEME", "/lines/0/tax"],
    ]);
    expect(vat.document.lines?.[0]?.tax).toEqual({ code: "S10", amount: "1.00" });
    const noId = toJson(
      edit(
        invoice({
          lines: [{ ...S10, net: "10.00" }],
          rows: [{ ...S10, base: "10.00", amount: "1.00" }],
        }),
        /<cac:ClassifiedTaxCategory><cbc:ID>S<\/cbc:ID>/,
        "<cac:ClassifiedTaxCategory><cbc:ID> </cbc:ID>",
      ),
    );
    // The S row then has no item: W_ARITH_TOTAL too.
    expect(noId.report.warnings.map((w) => [w.code, w.pointer])).toEqual([
      ["W_TAX_CATEGORY", "/lines/0/tax"],
      ["W_ARITH_TOTAL", "/taxes/0/base"],
    ]);
  });

  test("a cent may move against an item's rounding: each stays within 0.01 of net × percent rounded, as toUbl checks", () => {
    // 1.006 rounds to 1.01; 1.02 is a cent from that.
    const r = gst(
      invoice({
        lines: [{ ...S10, net: "10.06" }],
        rows: [{ ...S10, base: "10.06", amount: "1.02" }],
      }),
    );
    expect(r.lines).toEqual(["1.02"]);
    expect(r.lineGst).toEqual([]);
  });

  test("a rate with no breakdown row keeps the rounded GST", () => {
    const r = gst(invoice({ lines: [{ ...S10, net: "10.05" }], rows: [] }));
    expect(r.lines).toEqual(["1.01"]);
    expect(r.derived[0]?.reason).toBe(
      "net × 10%, rounded half away from zero; no breakdown row at S10 to match",
    );
  });

  test("GST is rounded to the currency's minor unit", () => {
    const r = gst(
      invoice({
        currency: "JPY",
        lines: [
          { ...S10, net: "1005" },
          { ...S10, net: "1003" },
        ],
        rows: [{ ...S10, base: "2008", amount: "200" }],
      }),
    );
    // 100.5 and 100.3 round to 101 and 100; the row is 200.
    expect(r.lines).toEqual(["100", "100"]);
  });
});

describe("toJson: a cent moved keeps each item's GST of its net's sign", () => {
  const S15 = { id: "S", percent: "15" };

  test("a document toUbl wrote: the cent goes where it keeps the sign, and toUbl takes it back", () => {
    // S15; a line of 0.01 with GST 0.00, one of -0.25 with GST -0.05.
    const v = JSON.parse(readFileSync(new URL("converter/payment.json", VECTORS), "utf8"));
    const d = structuredClone(v.document);
    d.tax_codes = [{ id: "S15", category: "GST", rate: "standard", percent: "15" }];
    d.lines = [
      { name: "A", net: "0.01", tax: { code: "S15", amount: "0.00" } },
      { name: "B", net: "-0.25", tax: { code: "S15", amount: "-0.05" } },
    ];
    delete d.allowances_charges;
    d.taxes = [{ code: "S15", base: "-0.24", amount: "-0.05" }];
    d.totals = { net: "-0.24", tax: "-0.05", total: "-0.29" };
    const written = toUbl(d, { target: "pint-aunz@1.1.4" });
    if (!written.ok) throw new Error(JSON.stringify(written.refusals));
    const { document, report } = toJson(written.xml);
    const lineGst = report.warnings.filter((w) => w.code === "W_LINE_GST");
    const pairs = (document.lines ?? []).map((l) => [l.net, l.tax.amount]);
    // 0.0015 rounds to 0.00 and -0.0375 to -0.04: the cent goes to the
    // negative line, never to the positive one as -0.01.
    expect(lineGst).toEqual([]);
    expect(pairs).toEqual([
      ["0.01", "0.00"],
      ["-0.25", "-0.05"],
    ]);
    for (const [net, gst] of pairs) {
      const n = Math.sign(Number(net));
      const g = Math.sign(Number(gst));
      expect(g === 0 || g === n).toBe(true);
    }
    const again = toUbl(document, { target: "pint-aunz@1.1.4" });
    expect(again.ok ? [] : again.refusals).toEqual([]);
  });

  test("a row met only by flipping an item's sign, or a zero net's GST, is warned and not written", () => {
    // Two lines of 0.01, each 0.00 rounded; the row's -0.01 would make one -0.01.
    const flip = gst(
      invoice({
        lines: [
          { ...S15, net: "0.01" },
          { ...S15, net: "0.01" },
        ],
        rows: [{ ...S15, base: "0.02", amount: "-0.01" }],
      }),
    );
    expect(flip.lines).toEqual([undefined, undefined]);
    expect(flip.lineGst).toEqual([
      {
        code: "W_LINE_GST",
        detail:
          "The GST of the items at S15, each rounded, sums to 0.00; it can't be made the breakdown's -0.01 by moving at most one cent an item, keeping each of its net's sign, so their GST is not written",
        pointer: "/taxes/0",
      },
    ]);
    // A net of 0.00 never gets a cent: here the other line takes it.
    const zero = gst(
      invoice({
        lines: [
          { ...S15, net: "0.00" },
          { ...S15, net: "0.10" },
        ],
        rows: [{ ...S15, base: "0.10", amount: "0.01" }],
      }),
    );
    expect(zero.lines).toEqual(["0.00", "0.01"]);
    expect(zero.lineGst).toEqual([]);
    // Only a zero net to take it: warned.
    const only = gst(
      invoice({
        lines: [{ ...S15, net: "0.00" }],
        rows: [{ ...S15, base: "0.00", amount: "0.01" }],
      }),
    );
    expect(only.lines).toEqual([undefined]);
    expect(only.lineGst.map((w) => w.code)).toEqual(["W_LINE_GST"]);
  });
});
