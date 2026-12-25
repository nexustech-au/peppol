/**
 * The base quantity as `{value, unit}` on both sides, toUbl's refusal of a
 * kept base quantity PINT can't hold (ibr-087) and of taxes other than GST,
 * and `rule` on toUbl's warnings.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { BookkeeDocument, Line } from "../src/document";
import { toJson } from "../src/to-json";
import { type Refusal, type RefusalEntry, type ToUblResult, toUbl } from "../src/to-ubl";
import { VECTORS } from "./helpers";

const TARGET = { target: "pint-aunz@1.1.4" } as const;

function document(name: string): BookkeeDocument {
  return structuredClone(
    JSON.parse(readFileSync(new URL(`converter/${name}.json`, VECTORS), "utf8")).document,
  );
}

const INVOICE = (toUbl(document("payment"), TARGET) as ToUblResult).xml;

function edit(xml: string, from: string | RegExp, to: string): string {
  const out = xml.replace(from, to);
  if (out === xml) throw new Error(`edit: ${String(from)} not found`);
  return out;
}

function refused(doc: BookkeeDocument): Refusal {
  const out = toUbl(doc, TARGET);
  if (out.ok) throw new Error("expected a refusal");
  return out;
}

const withBase = (base: string, unit = "EA") =>
  edit(
    edit(INVOICE, ">89.95</cbc:PriceAmount>", ">8995</cbc:PriceAmount>"),
    "</cbc:PriceAmount>",
    `</cbc:PriceAmount><cbc:BaseQuantity unitCode="${unit}">${base}</cbc:BaseQuantity>`,
  );

describe("base quantity as {value, unit}", () => {
  test("toJson writes it as an object and toUbl writes it back", () => {
    const { document: doc, report } = toJson(withBase("100"));
    expect(doc.lines?.[0]?.base_quantity).toEqual({ value: "100", unit: "EA" });
    expect(doc.lines?.[0]).not.toHaveProperty("base_unit_code");
    expect(report.warnings).toEqual([]);
    const back = toUbl(doc, TARGET) as ToUblResult;
    expect(back.ok).toBe(true);
    expect(back.xml).toContain('<cbc:BaseQuantity unitCode="EA">100</cbc:BaseQuantity>');
    expect(back.paths).toMatchObject({
      "/Invoice/cac:InvoiceLine[1]/cac:Price[1]/cbc:BaseQuantity[1]":
        "/lines/0/base_quantity/value",
    });
  });

  test("with no unit, toUbl writes the line's and says it derived it", () => {
    const doc = toJson(withBase("100")).document;
    (doc.lines?.[0] as Line).base_quantity = { value: "100" };
    const out = toUbl(doc, TARGET) as ToUblResult;
    expect(out.xml).toContain('<cbc:BaseQuantity unitCode="EA">100</cbc:BaseQuantity>');
    expect(out.report.derived).toContainEqual(
      expect.objectContaining({
        ibt: "ibt-150",
        value: "EA",
        pointer: "/lines/0/base_quantity/unit",
      }),
    );
  });

  test("a unit other than the line's: toJson warns at the unit, toUbl refuses (ibr-088)", () => {
    const { document: doc, report } = toJson(withBase("100", "KGM"));
    expect(report.warnings).toEqual([
      {
        code: "W_BASE_QUANTITY",
        rule: "ibr-088",
        detail: "[ibr-088] The base quantity's unit KGM is not the quantity's unit EA",
        pointer: "/lines/0/base_quantity/unit",
      },
    ]);
    expect(refused(doc).refusals).toContainEqual(
      expect.objectContaining({
        rule: "ibr-088",
        reason: "invalid_value",
        pointers: ["/lines/0/base_quantity/unit", "/lines/0/unit_code"],
      }),
    );
  });

  test("a kept base quantity that fails ibr-087 is refused on the way back", () => {
    for (const base of ["0", "-1", "lots"]) {
      const { document: doc } = toJson(withBase(base));
      expect(doc.lines?.[0]).not.toHaveProperty("base_quantity");
      expect(refused(doc).refusals).toContainEqual({
        rule: "ibr-087",
        reason: "invalid_value",
        kind: "structural",
        pointers: ["/lines/0", "/ext/org.peppol/unmapped/0"],
        message: `Line 1's kept base quantity (ibt-149) is "${base}"; it must be a decimal above zero`,
      });
    }
    // On a credit note line too.
    const creditXml = (toUbl(document("credit-note-two-references"), TARGET) as ToUblResult).xml;
    const credit = toJson(
      edit(
        creditXml,
        "</cbc:PriceAmount>",
        '</cbc:PriceAmount><cbc:BaseQuantity unitCode="EA">0</cbc:BaseQuantity>',
      ),
    ).document;
    expect(credit.ext?.["org.peppol"]?.unmapped?.[0]?.path).toBe(
      "/CreditNote/cac:CreditNoteLine[1]/cac:Price[1]/cbc:BaseQuantity[1]",
    );
    expect(refused(credit).refusals).toContainEqual(
      expect.objectContaining({
        rule: "ibr-087",
        pointers: ["/lines/0", "/ext/org.peppol/unmapped/0"],
      }),
    );
  });

  test("a kept fragment that isn't a base quantity, or holds a valid one, isn't refused for it", () => {
    const doc = toJson(withBase("100")).document;
    doc.ext = {
      "org.peppol": {
        unmapped: [
          {
            path: "/Invoice/cac:InvoiceLine[1]/cac:Price[1]/cbc:BaseQuantity[1]",
            xml: '<cbc:BaseQuantity xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2" unitCode="EA">100</cbc:BaseQuantity>',
          },
          { path: "/Invoice/cbc:Note[9]", xml: "not xml <" },
        ],
      },
    };
    const line = doc.lines?.[0] as Line;
    line.base_quantity = undefined;
    line.unit_price = "89.95";
    const out = toUbl(doc, TARGET);
    if (!out.ok) throw new Error(JSON.stringify(out.refusals));
    expect(out.report.warnings.map((w) => w.code)).toEqual(["W_UNMAPPED_NOT_PLACED"]);
  });
});

describe("the string form of the base quantity is refused by name", () => {
  const base = (change: (line: Record<string, unknown>) => void) => {
    const doc = toJson(INVOICE).document;
    change(doc.lines?.[0] as unknown as Record<string, unknown>);
    return refused(doc).refusals;
  };
  const shape: RefusalEntry = {
    rule: "ibt-149",
    reason: "invalid_value",
    kind: "structural",
    pointers: ["/lines/0/base_quantity"],
    message:
      "Line 1's base_quantity must be an object { value, unit? } with string values; the string form is no longer read",
  };

  test("a string, with or without a price, and a number value or unit", () => {
    // With no price: refused rather than written without its per-100 pricing.
    expect(
      base((l) => {
        l.base_quantity = "100";
      }),
    ).toEqual([shape]);
    // With a price: the named refusal, not only arithmetic.
    expect(
      base((l) => {
        l.base_quantity = "100";
        l.unit_price = "8995";
      }),
    ).toContainEqual(shape);
    // Neither throws.
    expect(
      base((l) => {
        l.base_quantity = { value: 100 };
      }),
    ).toEqual([shape]);
    expect(
      base((l) => {
        l.base_quantity = { value: "1", unit: 7 };
      }),
    ).toEqual([shape]);
    expect(
      base((l) => {
        l.base_quantity = null;
      }),
    ).toEqual([shape]);
    expect(
      base((l) => {
        l.base_quantity = 100;
      }),
    ).toEqual([shape]);
  });

  test("base_unit_code is refused, alone or beside the object", () => {
    const unitCode: RefusalEntry = {
      rule: "ibt-150",
      reason: "invalid_value",
      kind: "structural",
      pointers: ["/lines/0/base_unit_code"],
      message: "Line 1's base_unit_code is no longer read: give the unit as base_quantity.unit",
    };
    expect(
      base((l) => {
        l.base_unit_code = "EA";
      }),
    ).toEqual([unitCode]);
    expect(
      base((l) => {
        l.base_quantity = { value: "1", unit: "EA" };
        l.base_unit_code = "EA";
      }),
    ).toEqual([unitCode]);
  });
});

describe("taxes other than GST are refused (tax_not_gst)", () => {
  const WET =
    '<cac:TaxSubtotal><cbc:TaxableAmount currencyID="AUD">179.90</cbc:TaxableAmount>' +
    '<cbc:TaxAmount currencyID="AUD">29.00</cbc:TaxAmount><cac:TaxCategory><cbc:ID>S</cbc:ID>' +
    "<cbc:Percent>29</cbc:Percent><cac:TaxScheme><cbc:ID>WET</cbc:ID></cac:TaxScheme></cac:TaxCategory></cac:TaxSubtotal>";

  test("a WET subtotal toJson kept is refused, not written back", () => {
    const xml = edit(
      INVOICE,
      "<cac:TaxTotal>",
      `<cac:TaxTotal><cbc:TaxAmount currencyID="AUD">29.00</cbc:TaxAmount>${WET}</cac:TaxTotal><cac:TaxTotal>`,
    );
    const { document: doc } = toJson(xml);
    expect(refused(doc).refusals).toEqual([
      {
        rule: "aligned-ibrp-047-aunz",
        reason: "tax_not_gst",
        kind: "structural",
        pointers: ["/ext/org.peppol/unmapped/0"],
        message: "A kept tax subtotal is WET, not GST: PINT A-NZ invoices carry GST only",
      },
    ]);
    // A kept tax total in the tax currency, with no scheme, is still written back.
    const taxCurrency = edit(
      INVOICE,
      "<cac:LegalMonetaryTotal>",
      '<cac:TaxTotal><cbc:TaxAmount currencyID="NZD">19.50</cbc:TaxAmount></cac:TaxTotal><cac:LegalMonetaryTotal>',
    );
    expect(toUbl(toJson(taxCurrency).document, TARGET).ok).toBe(true);
  });

  test("the issue's example, a WET subtotal inside the GST tax total, is refused as not GST", () => {
    const xml = edit(
      edit(
        edit(
          INVOICE,
          '<cbc:TaxAmount currencyID="AUD">17.99</cbc:TaxAmount>',
          '<cbc:TaxAmount currencyID="AUD">46.99</cbc:TaxAmount>',
        ),
        "</cac:TaxSubtotal>",
        `</cac:TaxSubtotal>${WET}`,
      ),
      ">197.89</cbc:TaxInclusiveAmount>",
      ">226.89</cbc:TaxInclusiveAmount>",
    ).replace(">197.89</cbc:PayableAmount>", ">226.89</cbc:PayableAmount>");
    const { document: doc, report } = toJson(xml);
    expect(report.warnings.map((w) => w.code)).toEqual(["W_TAX_NOT_GST"]);
    expect(refused(doc).refusals).toContainEqual(
      expect.objectContaining({
        rule: "aligned-ibrp-047-aunz",
        reason: "tax_not_gst",
        pointers: ["/ext/org.peppol/unmapped/0"],
      }),
    );
  });

  test("toJson warns on a line, document charge or allowance in another tax", () => {
    const wetLine = INVOICE.replace(
      /(<cac:ClassifiedTaxCategory>[\s\S]*?<cac:TaxScheme>\s*<cbc:ID>)GST</,
      "$1WET<",
    );
    const { document: doc, report } = toJson(wetLine);
    expect(doc.lines?.[0]?.tax?.category).toBe("WET");
    // Only the warning: the line still counts in the S breakdown's base, as aligned-ibrp-s-08-aunz
    // matches lines on category and percent.
    expect(report.warnings).toEqual([
      {
        code: "W_TAX_NOT_GST",
        rule: "aligned-ibrp-050-aunz",
        detail: "Line 1's tax is in WET, not GST: PINT A-NZ invoices carry GST only",
        pointer: "/lines/0/tax/category",
      },
    ]);
    const lineRefusals = refused(doc).refusals;
    expect(lineRefusals.map((r) => r.reason)).toEqual(["tax_not_gst"]);
    expect(lineRefusals).toContainEqual(
      expect.objectContaining({
        rule: "aligned-ibrp-050-aunz",
        reason: "tax_not_gst",
        pointers: ["/lines/0/tax/category"],
      }),
    );
    // A GST line is unchanged.
    expect(toJson(INVOICE).report.warnings).toEqual([]);

    const ac = (indicator: string, scheme: string) =>
      edit(
        INVOICE,
        "<cac:TaxTotal>",
        `<cac:AllowanceCharge><cbc:ChargeIndicator>${indicator}</cbc:ChargeIndicator><cbc:AllowanceChargeReason>Freight</cbc:AllowanceChargeReason>` +
          '<cbc:Amount currencyID="AUD">0.00</cbc:Amount><cac:TaxCategory><cbc:ID>S</cbc:ID><cbc:Percent>10</cbc:Percent>' +
          `<cac:TaxScheme><cbc:ID>${scheme}</cbc:ID></cac:TaxScheme></cac:TaxCategory></cac:AllowanceCharge><cac:TaxTotal>`,
      );
    expect(toJson(ac("true", "LCT")).report.warnings).toEqual([
      {
        code: "W_TAX_NOT_GST",
        rule: "aligned-ibrp-037-aunz",
        detail: "Document charge 1's tax is in LCT, not GST: PINT A-NZ invoices carry GST only",
        pointer: "/allowances_charges/0/tax/category",
      },
    ]);
    expect(toJson(ac("false", "WET")).report.warnings).toEqual([
      {
        code: "W_TAX_NOT_GST",
        rule: "aligned-ibrp-032-aunz",
        detail: "Document allowance 1's tax is in WET, not GST: PINT A-NZ invoices carry GST only",
        pointer: "/allowances_charges/0/tax/category",
      },
    ]);
    // GST in lower case is still GST.
    expect(toJson(ac("true", "gst")).report.warnings).toEqual([]);
  });

  test("a line, document charge or breakdown row in another tax is refused at its category", () => {
    const doc = toJson(INVOICE).document;
    const line = doc.lines?.[0] as Line;
    line.tax = { ...line.tax, category: "LCT" };
    doc.taxes = doc.taxes?.map((row) => ({ ...row, category: "WET" }));
    doc.allowances_charges = [
      {
        kind: "charge",
        amount: "0.00",
        reason: "Freight",
        tax: { category: "WET", rate: "standard", percent: "10" },
      },
      {
        kind: "allowance",
        amount: "0.00",
        reason: "Discount",
        tax: { category: "WET", rate: "standard", percent: "10" },
      },
    ];
    const notGst = refused(doc).refusals.filter((r) => r.reason === "tax_not_gst");
    expect(notGst.map((r) => [r.rule, r.pointers])).toEqual([
      ["aligned-ibrp-050-aunz", ["/lines/0/tax/category"]],
      ["aligned-ibrp-037-aunz", ["/allowances_charges/0/tax/category"]],
      ["aligned-ibrp-032-aunz", ["/allowances_charges/1/tax/category"]],
      ["aligned-ibrp-047-aunz", ["/taxes/0/category"]],
    ]);
    expect(notGst[0]?.message).toBe(
      "Line 1's tax is LCT, not GST: PINT A-NZ invoices carry GST only",
    );
  });

  test("GST, in any case, is not refused", () => {
    for (const category of ["GST", "gst", " Gst "]) {
      const doc = toJson(INVOICE).document;
      const line = doc.lines?.[0] as Line;
      line.tax = { ...line.tax, category };
      expect(toUbl(doc, TARGET).ok).toBe(true);
    }
  });

  test("a blank scheme on a line or a charge is refused", () => {
    for (const category of ["", "  "]) {
      const doc = toJson(INVOICE).document;
      const line = doc.lines?.[0] as Line;
      line.tax = { ...line.tax, category };
      doc.allowances_charges = [
        {
          kind: "charge",
          amount: "0.00",
          reason: "Freight",
          tax: { category, rate: "standard", percent: "10" },
        },
      ];
      const notGst = refused(doc).refusals.filter((r) => r.reason === "tax_not_gst");
      expect(notGst).toEqual([
        {
          rule: "aligned-ibrp-050-aunz",
          reason: "tax_not_gst",
          kind: "structural",
          pointers: ["/lines/0/tax/category"],
          message: "Line 1's tax is blank, not GST: PINT A-NZ invoices carry GST only",
        },
        {
          rule: "aligned-ibrp-037-aunz",
          reason: "tax_not_gst",
          kind: "structural",
          pointers: ["/allowances_charges/0/tax/category"],
          message: "Document charge 1's tax is blank, not GST: PINT A-NZ invoices carry GST only",
        },
      ]);
    }
  });
});

test("toUbl's warnings from a PINT rule name it in rule", () => {
  const doc = toJson(INVOICE).document;
  doc.supplier = {
    ...doc.supplier,
    identifiers: [
      { scheme: "AU:ABN", value: "51100000170", legal: true },
      { scheme: "AU:ABN", value: "51100000170", legal: true },
    ],
  };
  const out = toUbl(doc, TARGET) as ToUblResult;
  expect(out.report.warnings.find((w) => w.detail.includes("ibr-100"))).toEqual({
    code: "W_NOT_WRITTEN",
    rule: "ibr-100",
    detail: "Only the first legal identifier is written (ibr-100)",
    pointer: "/supplier/identifiers",
  });
  expect(out.report.warnings.filter((w) => w.rule === undefined).length).toBe(
    out.report.warnings.length - 1,
  );
});
