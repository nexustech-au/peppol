/**
 * The base quantity as `{value, unit}` on both sides, toUbl's refusal of a
 * kept base quantity PINT can't hold (ibr-087) and of taxes other than GST,
 * and `rule` on toUbl's warnings.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { BookkeeDocument, Line } from "../src/document";
import { toJson } from "../src/to-json";
import { type Refusal, type ToUblResult, toUbl } from "../src/to-ubl";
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
    const credit = toJson(withBase("0")).document;
    const fragment = credit.ext?.["org.peppol"]?.unmapped?.[0];
    if (fragment === undefined) throw new Error("no fragment");
    fragment.path = "/CreditNote/cac:CreditNoteLine[1]/cac:Price[1]/cbc:BaseQuantity[1]";
    expect(refused(credit).refusals.map((r) => r.rule)).toContain("ibr-087");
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
        rule: "ibt-118",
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
      ["ibt-151", ["/lines/0/tax/category"]],
      ["ibt-102", ["/allowances_charges/0/tax/category"]],
      ["ibt-095", ["/allowances_charges/1/tax/category"]],
      ["ibt-118", ["/taxes/0/category"]],
    ]);
    expect(notGst[0]?.message).toBe(
      "Line 1's tax is LCT, not GST: PINT A-NZ invoices carry GST only",
    );
  });

  test("GST, in any case, is not refused", () => {
    const doc = toJson(INVOICE).document;
    const line = doc.lines?.[0] as Line;
    line.tax = { ...line.tax, category: "GST" };
    expect(toUbl(doc, TARGET).ok).toBe(true);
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
