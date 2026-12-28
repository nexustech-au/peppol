/**
 * The base quantity as `{value, unit, unit_code}` on both sides, toUbl's
 * refusal of a kept base quantity PINT can't hold (ibr-087), and of a kept
 * tax scheme other than GST (tax_not_gst), and of a tax category PINT A-NZ
 * doesn't use (aligned-ibrp-cl-01-aunz).
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { BookkeeDocument, Line } from "../src/document";
import { keptUnchecked } from "../src/kept-fragments";
import { type Refusal, type ToUblResult, toUbl } from "../src/to-ubl";
import { toJson, VECTORS } from "./helpers";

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

const BASE_100 = '<cbc:BaseQuantity unitCode="EA">100</cbc:BaseQuantity>';

describe("base quantity as {value, unit, unit_code}", () => {
  test("toJson writes it as an object and toUbl writes it back", () => {
    const { document: doc, report } = toJson(withBase("100"));
    expect(doc.lines?.[0]?.base_quantity).toEqual({ value: "100", unit: "each", unit_code: "EA" });
    expect(report.warnings).toEqual([]);
    const back = toUbl(doc, TARGET) as ToUblResult;
    expect(back.ok).toBe(true);
    expect(back.xml).toContain(BASE_100);
    expect(back.paths).toMatchObject({
      "/Invoice/cac:InvoiceLine[1]/cac:Price[1]/cbc:BaseQuantity[1]":
        "/lines/0/base_quantity/value",
    });
  });

  test("with no unit code, toUbl writes the line's and says it derived it", () => {
    const doc = toJson(withBase("100")).document;
    (doc.lines?.[0] as Line).base_quantity = { value: "100" };
    const out = toUbl(doc, TARGET) as ToUblResult;
    expect(out.xml).toContain(BASE_100);
    expect(out.report.derived).toContainEqual(
      expect.objectContaining({
        ibt: "ibt-150",
        value: "EA",
        pointer: "/lines/0/base_quantity/unit_code",
      }),
    );
  });

  test("the printed unit isn't written", () => {
    const doc = toJson(withBase("100")).document;
    (doc.lines?.[0] as Line).base_quantity = { value: "100", unit: "per hundred", unit_code: "EA" };
    const xml = (toUbl(doc, TARGET) as ToUblResult).xml;
    expect(xml).toContain(BASE_100);
    expect(xml).not.toContain("per hundred");
  });

  test("a unit code other than the line's: toJson warns at it, toUbl refuses (ibr-088)", () => {
    const { document: doc, report } = toJson(withBase("100", "KGM"));
    expect(report.warnings).toEqual([
      {
        code: "W_BASE_QUANTITY",
        rule: "ibr-088",
        detail: "[ibr-088] The base quantity's unit KGM is not the quantity's unit EA",
        pointer: "/lines/0/base_quantity/unit_code",
      },
    ]);
    expect(refused(doc).refusals).toContainEqual(
      expect.objectContaining({
        rule: "ibr-088",
        reason: "invalid_value",
        pointers: ["/lines/0/base_quantity/unit_code", "/lines/0/unit_code"],
      }),
    );
  });

  test("the 0.2 forms are refused: a decimal string, and base_unit_code", () => {
    const line = (change: (l: Record<string, unknown>) => void) => {
      const doc = toJson(withBase("100")).document;
      change(doc.lines?.[0] as unknown as Record<string, unknown>);
      return refused(doc).refusals.map((r) => [r.rule, r.reason, r.pointers]);
    };
    expect(line((l) => (l.base_quantity = "100"))).toEqual([
      ["ibg-30", "invalid_value", ["/lines/0/base_quantity"]],
    ]);
    expect(line((l) => (l.base_unit_code = "EA"))).toEqual([
      ["ibt-150", "invalid_value", ["/lines/0/base_unit_code"]],
    ]);
    // An object with no value is refused once, as missing.
    expect(line((l) => (l.base_quantity = { unit_code: "EA" }))).toEqual([
      ["ibt-149", "missing_term", ["/lines/0/base_quantity/value"]],
    ]);
  });

  test("a kept base quantity PINT can't hold is refused on the way back: ibr-087, or unmapped, alone, where the schema fails first", () => {
    for (const base of ["lots", "1e2"]) {
      const { document: doc } = toJson(withBase(base));
      expect(doc.lines?.[0]).not.toHaveProperty("base_quantity");
      expect(refused(doc).refusals).toEqual([
        {
          rule: "unmapped",
          reason: "invalid_value",
          kind: "structural",
          pointers: ["/ext/org.peppol/unmapped/0"],
          message: `The kept fragment at /Invoice/cac:InvoiceLine[1]/cac:Price[1]/cbc:BaseQuantity[1] isn't what the UBL 2.1 schema allows: cbc:BaseQuantity: not a decimal`,
        },
      ]);
    }
    for (const [base, rule, must] of [
      ["0", "ibr-087", "above zero"],
      ["-1", "ibr-087", "above zero"],
    ] as const) {
      const { document: doc } = toJson(withBase(base));
      expect(doc.lines?.[0]).not.toHaveProperty("base_quantity");
      expect(refused(doc).refusals).toContainEqual({
        rule,
        reason: "invalid_value",
        kind: "structural",
        pointers: ["/lines/0", "/ext/org.peppol/unmapped/0"],
        message: `Line 1's kept base quantity (ibt-149) is "${base}"; it must be ${must}`,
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
    // On a line the input doesn't have, or line 0: not refused at a line that isn't there.
    for (const n of [0, 9]) {
      const doc = toJson(withBase("100")).document;
      doc.ext = {
        "org.peppol": {
          unmapped: [
            {
              path: `/Invoice/cac:InvoiceLine[${n}]/cac:Price[1]/cbc:BaseQuantity[1]`,
              xml: '<cbc:BaseQuantity xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2" unitCode="EA">0</cbc:BaseQuantity>',
            },
          ],
        },
      };
      const out = toUbl(doc, TARGET);
      if (!out.ok) throw new Error(JSON.stringify(out.refusals));
      expect(out.report.warnings.map((w) => w.code)).toEqual(["W_UNMAPPED_NOT_PLACED"]);
    }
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
    line.unit_price = "8995";
    const out = toUbl(doc, TARGET);
    if (!out.ok) throw new Error(JSON.stringify(out.refusals));
    expect(out.report.warnings.map((w) => w.code)).toEqual(["W_UNMAPPED_NOT_PLACED"]);
  });

  test("a valid kept base quantity counts in the line's price check, as the validator counts it", () => {
    const kept = (path: string, attrs: string, value: string) => {
      const doc = toJson(withBase("100")).document;
      const line = doc.lines?.[0] as Line;
      line.base_quantity = undefined;
      doc.ext = {
        "org.peppol": {
          unmapped: [
            {
              path,
              xml: `<cbc:BaseQuantity xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2"${attrs}>${value}</cbc:BaseQuantity>`,
            },
          ],
        },
      };
      return { doc, line };
    };
    const at = "/Invoice/cac:InvoiceLine[1]/cac:Price[1]/cbc:BaseQuantity[1]";
    const rules = (doc: object) => {
      const out = toUbl(doc as never, TARGET);
      return out.ok ? [] : out.refusals.map((r) => r.rule);
    };
    // The price for 100 holds; the price for 1 doesn't.
    expect(rules(kept(at, ' unitCode="EA"', "100").doc)).toEqual([]);
    const wrong = kept(at, ' unitCode="EA"', "100");
    wrong.line.unit_price = "89.95";
    expect(rules(wrong.doc)).toEqual(["aligned-ibrp-053"]);
    // A unit other than the quantity's: ibr-088.
    expect(rules(kept(at, ' unitCode="KGM"', "100").doc)).toEqual(["ibr-088"]);
    // Not a decimal as XML reads it, a no-break space included: the schema fails it,
    // so it is refused under unmapped, the price unchecked.
    expect(rules(kept(at, ' unitCode="EA"', "100\u00a0").doc)).toEqual(["unmapped"]);
    // A second base quantity beside the line's own: the schema allows one.
    const second = kept(at, ' unitCode="EA"', "100");
    second.line.base_quantity = { value: "100" };
    expect(rules(second.doc)).toEqual(["ibt-149"]);
    // At any index: it is placed after what the line has.
    expect(
      rules(kept(at.replace("[1]$", "[2]").replace(/\[1\]$/, "[2]"), ' unitCode="EA"', "100").doc),
    ).toEqual([]);
    // Or at none: placement reads no index in the last step, so each check
    // runs on it as at [1].
    const bare = at.replace(/\[1\]$/, "");
    expect(rules(kept(bare, ' unitCode="EA"', "100").doc)).toEqual([]);
    const wrongBare = kept(bare, ' unitCode="EA"', "100");
    wrongBare.line.unit_price = "89.95";
    expect(rules(wrongBare.doc)).toEqual(["aligned-ibrp-053"]);
    expect(rules(kept(bare, ' unitCode="KGM"', "100").doc)).toEqual(["ibr-088"]);
    expect(rules(kept(bare, ' unitCode="EA"', "0").doc)).toEqual(["ibr-087"]);
    // Two kept: the second is refused.
    const two = kept(at, ' unitCode="EA"', "100");
    two.doc.ext?.["org.peppol"]?.unmapped?.push({
      ...(two.doc.ext?.["org.peppol"]?.unmapped?.[0] as { path: string; xml: string }),
      path: at.replace(/\[1\]$/, "[2]"),
    });
    expect(rules(two.doc)).toEqual(["ibt-149"]);
    // Where it is never written (a credit note's path on an invoice, another element, or
    // a line not given), the price is checked without it.
    for (const [path, xml] of [
      ["/CreditNote/cac:CreditNoteLine[1]/cac:Price[1]/cbc:BaseQuantity[1]", undefined],
      [
        at,
        '<cbc:Note xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">100</cbc:Note>',
      ],
    ] as const) {
      const off = kept(path, ' unitCode="EA"', "100");
      if (xml !== undefined)
        (off.doc.ext?.["org.peppol"]?.unmapped?.[0] as { xml: string }).xml = xml;
      off.line.unit_price = "8995";
      // Another element at its path is refused as such (`unmapped`).
      const expected = xml === undefined ? ["aligned-ibrp-053"] : ["unmapped", "aligned-ibrp-053"];
      expect({ path, rules: rules(off.doc) }).toEqual({ path, rules: expected });
    }
  });
});

const NS_ATTRS =
  'xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2" ' +
  'xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2"';

describe("taxes other than GST are refused (tax_not_gst)", () => {
  const WET =
    '<cac:TaxSubtotal><cbc:TaxableAmount currencyID="AUD">179.90</cbc:TaxableAmount>' +
    '<cbc:TaxAmount currencyID="AUD">29.00</cbc:TaxAmount><cac:TaxCategory><cbc:ID>S</cbc:ID>' +
    "<cbc:Percent>29</cbc:Percent><cac:TaxScheme><cbc:ID>WET</cbc:ID></cac:TaxScheme></cac:TaxCategory></cac:TaxSubtotal>";
  const lineScheme = (scheme: string) =>
    edit(
      INVOICE,
      /(<cac:ClassifiedTaxCategory>[\s\S]*?<cac:TaxScheme>\s*<cbc:ID>)GST</,
      `$1${scheme}<`,
    );
  const ac = (indicator: string, scheme: string) =>
    edit(
      INVOICE,
      "<cac:TaxTotal>",
      `<cac:AllowanceCharge><cbc:ChargeIndicator>${indicator}</cbc:ChargeIndicator><cbc:AllowanceChargeReason>Freight</cbc:AllowanceChargeReason>` +
        '<cbc:Amount currencyID="AUD">0.00</cbc:Amount><cac:TaxCategory><cbc:ID>S</cbc:ID><cbc:Percent>10</cbc:Percent>' +
        `<cac:TaxScheme><cbc:ID>${scheme}</cbc:ID></cac:TaxScheme></cac:TaxCategory></cac:AllowanceCharge><cac:TaxTotal>`,
    );

  test("a WET subtotal toJson kept is refused, not written back", () => {
    const xml = edit(
      INVOICE,
      "<cac:TaxTotal>",
      `<cac:TaxTotal><cbc:TaxAmount currencyID="AUD">29.00</cbc:TaxAmount>${WET}</cac:TaxTotal><cac:TaxTotal>`,
    );
    const { document: doc } = toJson(xml);
    expect(refused(doc).refusals).toEqual([
      // A second tax total with a breakdown: aligned-ibrp-021 allows one.
      {
        rule: "aligned-ibrp-021",
        reason: "invalid_value",
        kind: "structural",
        pointers: ["/ext/org.peppol/unmapped/0"],
        message: "A second tax total with a tax breakdown, kept as received: PINT A-NZ allows one",
      },
      {
        rule: "aligned-ibrp-047-aunz",
        reason: "tax_not_gst",
        kind: "structural",
        pointers: ["/ext/org.peppol/unmapped/0"],
        message: "A kept tax subtotal is WET, not GST: PINT A-NZ invoices carry GST only",
      },
      // No GST rate (048), and a tax amount (051): as the validator fires.
      {
        rule: "aligned-ibrp-048-aunz",
        reason: "tax_not_gst",
        kind: "structural",
        pointers: ["/ext/org.peppol/unmapped/0"],
        message: "A kept tax subtotal in another scheme has no GST rate",
      },
      {
        rule: "aligned-ibrp-051-aunz",
        reason: "tax_not_gst",
        kind: "structural",
        pointers: ["/ext/org.peppol/unmapped/0"],
        message:
          "A kept tax subtotal in another scheme has a tax amount, which isn't GST on its taxable amount",
      },
      // At 1.1.4 it is a second total in the document's currency, too.
      {
        rule: "ibr-sr-65",
        reason: "invalid_value",
        kind: "structural",
        pointers: ["/ext/org.peppol/unmapped/0"],
        message: "More than one tax total is in the document's currency",
      },
    ]);
    // A kept tax total in the tax currency, with no scheme, is still written back.
    const taxCurrency = edit(
      edit(
        INVOICE,
        /(<cbc:DocumentCurrencyCode>[^<]*<\/cbc:DocumentCurrencyCode>)/,
        "$1<cbc:TaxCurrencyCode>NZD</cbc:TaxCurrencyCode>",
      ),
      "<cac:LegalMonetaryTotal>",
      '<cac:TaxTotal><cbc:TaxAmount currencyID="NZD">19.50</cbc:TaxAmount></cac:TaxTotal><cac:LegalMonetaryTotal>',
    );
    expect(toUbl(toJson(taxCurrency).document, TARGET).ok).toBe(true);
  });

  test("a subtotal with no tax scheme, in a category PINT A-NZ doesn't use, is named by its category", () => {
    const xml = edit(
      INVOICE.replace(/<cbc:ID>S<\/cbc:ID>/g, "<cbc:ID>K</cbc:ID>"),
      /(<cac:TaxSubtotal>[\s\S]*?)<cac:TaxScheme>[\s\S]*?<\/cac:TaxScheme>/,
      "$1",
    );
    const { report } = toJson(xml);
    expect(report.warnings.filter((w) => w.code === "W_TAX_NOT_GST").map((w) => w.detail)).toEqual([
      "A tax subtotal in category K of 17.99 is not GST: no GST breakdown is printed, so it is read as the tax breakdown",
    ]);
  });

  test("a fragment at a row's path that isn't a row doesn't count in ibr-co-14's sum", () => {
    const doc = toJson(INVOICE).document;
    doc.ext = {
      "org.peppol": {
        unmapped: [
          {
            path: "/Invoice/cac:TaxTotal[1]/cac:TaxSubtotal[9]",
            xml: `<cac:TaxCategory ${NS_ATTRS}><cbc:ID>S</cbc:ID><cbc:Percent>10</cbc:Percent><cac:TaxScheme><cbc:ID>WET</cbc:ID></cac:TaxScheme></cac:TaxCategory>`,
          },
        ],
      },
    };
    expect(refused(doc).refusals.map((r) => r.rule)).not.toContain("ibr-co-14");
  });

  test("a WET withholding tax total toJson kept is refused", () => {
    const xml = edit(
      INVOICE,
      "<cac:TaxTotal>",
      `<cac:WithholdingTaxTotal><cbc:TaxAmount currencyID="AUD">29.00</cbc:TaxAmount>${WET}</cac:WithholdingTaxTotal><cac:TaxTotal>`,
    );
    const { document: doc, report } = toJson(xml);
    expect(doc.ext?.["org.peppol"]?.unmapped?.map((u) => u.path)).toEqual([
      "/Invoice/cac:WithholdingTaxTotal[1]",
    ]);
    expect(report.warnings).toEqual([]);
    expect(refused(doc).refusals).toEqual([
      {
        rule: "aligned-ibrp-047-aunz",
        reason: "tax_not_gst",
        kind: "structural",
        pointers: ["/ext/org.peppol/unmapped/0"],
        message: "A kept tax subtotal is WET, not GST: PINT A-NZ invoices carry GST only",
      },
      // No GST rate (048), and a tax amount (051): as the validator fires.
      {
        rule: "aligned-ibrp-048-aunz",
        reason: "tax_not_gst",
        kind: "structural",
        pointers: ["/ext/org.peppol/unmapped/0"],
        message: "A kept tax subtotal in another scheme has no GST rate",
      },
      {
        rule: "aligned-ibrp-051-aunz",
        reason: "tax_not_gst",
        kind: "structural",
        pointers: ["/ext/org.peppol/unmapped/0"],
        message:
          "A kept tax subtotal in another scheme has a tax amount, which isn't GST on its taxable amount",
      },
    ]);
  });

  test("a WET subtotal inside the GST tax total is refused as not GST", () => {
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
    // Not GST (047), with no GST rate (048) and a tax amount (051): as the validator fires.
    expect(report.warnings.map((w) => w.rule)).toEqual([
      "aligned-ibrp-047-aunz",
      "aligned-ibrp-048-aunz",
      "aligned-ibrp-051-aunz",
    ]);
    expect(refused(doc).refusals).toContainEqual(
      expect.objectContaining({
        rule: "aligned-ibrp-047-aunz",
        reason: "tax_not_gst",
        pointers: ["/ext/org.peppol/unmapped/0"],
      }),
    );
  });

  test("toJson keeps a line's, document charge's or allowance's scheme that isn't GST, and warns", () => {
    const { document: doc, report } = toJson(lineScheme("WET"));
    // The line keeps its category and rate; it still counts in the S row's base, as
    // aligned-ibrp-s-08-aunz matches lines on category and percent, whatever their scheme.
    expect(doc.lines?.[0]?.tax?.code).toBe("S10");
    expect(report.warnings).toEqual([
      {
        code: "W_TAX_NOT_GST",
        rule: "aligned-ibrp-050-aunz",
        detail:
          "Line 1's tax is WET, not GST: kept as received, as PINT A-NZ invoices carry GST only",
        pointer: "/lines/0/tax",
        path: "/Invoice/cac:InvoiceLine[1]/cac:Item[1]/cac:ClassifiedTaxCategory[1]/cac:TaxScheme[1]",
      },
    ]);
    expect(doc.ext?.["org.peppol"]?.unmapped).toEqual([
      {
        path: "/Invoice/cac:InvoiceLine[1]/cac:Item[1]/cac:ClassifiedTaxCategory[1]/cac:TaxScheme[1]",
        xml: `<cac:TaxScheme ${NS_ATTRS}><cbc:ID>WET</cbc:ID></cac:TaxScheme>`,
      },
    ]);
    expect(refused(doc).refusals).toEqual([
      {
        rule: "aligned-ibrp-050-aunz",
        reason: "tax_not_gst",
        kind: "structural",
        pointers: ["/ext/org.peppol/unmapped/0", "/lines/0/tax"],
        message: "Line 1's kept tax scheme is WET, not GST: PINT A-NZ invoices carry GST only",
      },
    ]);
    // A GST line is unchanged.
    expect(toJson(INVOICE).report.warnings).toEqual([]);

    const charge = toJson(ac("true", "LCT"));
    expect(charge.report.warnings.map((w) => [w.code, w.rule, w.detail, w.pointer])).toEqual([
      [
        "W_TAX_NOT_GST",
        "aligned-ibrp-037-aunz",
        "Document charge 1's tax is LCT, not GST: kept as received, as PINT A-NZ invoices carry GST only",
        "/allowances_charges/0/tax",
      ],
    ]);
    expect(refused(charge.document).refusals.map((r) => [r.rule, r.reason, r.pointers])).toEqual([
      [
        "aligned-ibrp-037-aunz",
        "tax_not_gst",
        ["/ext/org.peppol/unmapped/0", "/allowances_charges/0/tax"],
      ],
    ]);
    const allowance = toJson(ac("false", "WET"));
    expect(allowance.report.warnings.map((w) => [w.rule, w.detail])).toEqual([
      [
        "aligned-ibrp-032-aunz",
        "Document allowance 1's tax is WET, not GST: kept as received, as PINT A-NZ invoices carry GST only",
      ],
    ]);
    expect(refused(allowance.document).refusals.map((r) => r.rule)).toEqual([
      "aligned-ibrp-032-aunz",
    ]);
  });

  test("GST is read as the validator reads it: outer XML whitespace and case aside", () => {
    for (const scheme of ["gst", " Gst ", "\tGST\n"]) {
      const { document: doc, report } = toJson(lineScheme(scheme));
      expect([scheme, report.warnings]).toEqual([scheme, []]);
      expect(doc.ext?.["org.peppol"]?.unmapped).toBeUndefined();
      const out = toUbl(doc, TARGET) as ToUblResult;
      expect(out.xml).toBe((toUbl(toJson(INVOICE).document, TARGET) as ToUblResult).xml);
    }
    expect(toJson(ac("true", "gst")).report.warnings).toEqual([]);
    // A no-break space isn't XML whitespace: the validator fires aligned-ibrp-050-aunz.
    expect(toJson(lineScheme("GST\u00a0")).report.warnings.map((w) => w.code)).toEqual([
      "W_TAX_NOT_GST",
    ]);
  });

  test("a blank scheme isn't GST: kept, warned and refused on a line, a charge and a row", () => {
    for (const blank of ["", "  "]) {
      const { document: doc, report } = toJson(
        ac("true", blank).replace(
          /(<cac:ClassifiedTaxCategory>[\s\S]*?<cac:TaxScheme>\s*<cbc:ID>)GST</,
          `$1${blank}<`,
        ),
      );
      expect(report.warnings.map((w) => [w.rule, w.detail])).toEqual([
        [
          "aligned-ibrp-050-aunz",
          "Line 1's tax is blank, not GST: kept as received, as PINT A-NZ invoices carry GST only",
        ],
        [
          "aligned-ibrp-037-aunz",
          "Document charge 1's tax is blank, not GST: kept as received, as PINT A-NZ invoices carry GST only",
        ],
      ]);
      // In document order: the charge comes before the line.
      expect(refused(doc).refusals).toEqual([
        {
          rule: "aligned-ibrp-037-aunz",
          reason: "tax_not_gst",
          kind: "structural",
          pointers: ["/ext/org.peppol/unmapped/0", "/allowances_charges/0/tax"],
          message:
            "Document charge 1's kept tax scheme is blank, not GST: PINT A-NZ invoices carry GST only",
        },
        {
          rule: "aligned-ibrp-050-aunz",
          reason: "tax_not_gst",
          kind: "structural",
          pointers: ["/ext/org.peppol/unmapped/1", "/lines/0/tax"],
          message: "Line 1's kept tax scheme is blank, not GST: PINT A-NZ invoices carry GST only",
        },
        // A blank scheme is an empty element, too.
        {
          rule: "ibr-079",
          reason: "invalid_value",
          kind: "structural",
          pointers: ["/ext/org.peppol/unmapped/0", "/ext/org.peppol/unmapped/1"],
          message: "A kept fragment holds an empty ID: PINT A-NZ refuses an empty element",
        },
      ]);
    }
    // A blank-scheme subtotal beside the GST one is kept out of the breakdown, and refused.
    const row = toJson(
      edit(INVOICE, "</cac:TaxSubtotal>", `</cac:TaxSubtotal>${WET.replace(">WET<", "><")}`),
    );
    expect(row.document.taxes?.length).toBe(1);
    expect(row.report.warnings.map((w) => [w.code, w.rule])).toContainEqual([
      "W_TAX_NOT_GST",
      "aligned-ibrp-047-aunz",
    ]);
    // Its tax counts in the tax total's rows (ibr-co-14), and it has no GST
    // rate (048) and a tax amount (051): as the validator fires.
    expect(refused(row.document).refusals.map((r) => [r.rule, r.reason, r.message])).toEqual([
      [
        "ibr-co-14",
        "arithmetic",
        "The GST total is 17.99; the rows in its tax total, the kept ones in another scheme included, sum to 46.99",
      ],
      [
        "aligned-ibrp-047-aunz",
        "tax_not_gst",
        "A kept tax subtotal is blank, not GST: PINT A-NZ invoices carry GST only",
      ],
      [
        "aligned-ibrp-048-aunz",
        "tax_not_gst",
        "A kept tax subtotal in another scheme has no GST rate",
      ],
      [
        "aligned-ibrp-051-aunz",
        "tax_not_gst",
        "A kept tax subtotal in another scheme has a tax amount, which isn't GST on its taxable amount",
      ],

      [
        "ibr-079",
        "invalid_value",
        "A kept fragment holds an empty ID: PINT A-NZ refuses an empty element",
      ],
    ]);
  });

  test("a kept non-GST scheme is refused where it is written, and only there", () => {
    const subtotal = (scheme: string) =>
      WET.replace("<cac:TaxSubtotal>", `<cac:TaxSubtotal ${NS_ATTRS}>`).replace(
        ">WET<",
        `>${scheme}<`,
      );
    const category = (scheme: string) =>
      `<cac:TaxCategory ${NS_ATTRS}><cbc:ID>S</cbc:ID><cbc:Percent>10</cbc:Percent><cac:TaxScheme><cbc:ID>${scheme}</cbc:ID></cac:TaxScheme></cac:TaxCategory>`;
    const scheme = (id: string) =>
      `<cac:TaxScheme ${NS_ATTRS}><cbc:ID>${id}</cbc:ID></cac:TaxScheme>`;
    const total = (id: string) =>
      `<cac:TaxTotal ${NS_ATTRS}><cbc:TaxAmount currencyID="AUD">0.00</cbc:TaxAmount>${subtotal(id).replace(` ${NS_ATTRS}`, "")}</cac:TaxTotal>`;
    const base = toJson(
      (toUbl(document("allowances-charges"), TARGET) as ToUblResult).xml,
    ).document;
    const withFragment = (path: string, xml: string) => {
      const doc = structuredClone(base);
      doc.ext = { "org.peppol": { unmapped: [{ path, xml }] } };
      return toUbl(doc, TARGET);
    };
    const rows = (base.taxes ?? []).length;
    const lines = (base.lines ?? []).length;
    const acKind = base.allowances_charges?.[0]?.kind;
    const classified = (id: string) =>
      category(id).replace(/cac:TaxCategory/g, "cac:ClassifiedTaxCategory");
    // A whole allowance or charge kept as received: its own ChargeIndicator names the rule.
    const kept = (indicator: string) => (id: string) =>
      `<cac:AllowanceCharge ${NS_ATTRS}><cbc:ChargeIndicator>${indicator}</cbc:ChargeIndicator><cbc:Amount currencyID="AUD">0.00</cbc:Amount>${category(id).replace(` ${NS_ATTRS}`, "")}</cac:AllowanceCharge>`;
    const keptLine = (id: string) =>
      `<cac:InvoiceLine ${NS_ATTRS}><cbc:ID>9</cbc:ID><cbc:LineExtensionAmount currencyID="AUD">0.00</cbc:LineExtensionAmount><cac:Item><cbc:Name>Extra</cbc:Name>${classified(id).replace(` ${NS_ATTRS}`, "")}</cac:Item></cac:InvoiceLine>`;
    const F = "/ext/org.peppol/unmapped/0";
    // A whole allowance or charge kept in GST isn't a kind the library checks (`unmapped`).
    // In another scheme its row rules (-08) are read as written: of 0.00, it holds.
    const counted = ["unmapped", "invalid_value", [F]];
    const ibr082 = ["ibr-082", "invalid_value", [F]];
    const tns = (rule: string, ...at: string[]) => [
      `aligned-ibrp-${rule}-aunz`,
      "tax_not_gst",
      [F, ...at],
    ];
    // A kept subtotal in another scheme: no GST rate (048), and a tax amount
    // (051), as the validator fires at every place it is written.
    const row = [tns("047"), tns("048"), tns("051")];
    type Case = {
      path: string;
      xml: (id: string) => string;
      placed: boolean;
      wet?: unknown[];
      gst?: unknown[];
      /** In GST, where its rules are left unchecked: what it is refused for. */
      unchecked?: unknown[];
    };
    const cases: Case[] = [
      // Never written: the output has one TaxTotal, its rows, and no line TaxTotal.
      { path: "/Invoice/cac:TaxTotal[2]/cac:TaxSubtotal[1]", xml: subtotal, placed: false },
      {
        path: "/Invoice/cac:TaxTotal[1]/cac:TaxSubtotal[9]/cac:TaxCategory[1]",
        xml: category,
        placed: false,
      },
      { path: "/Invoice/cac:InvoiceLine[9]/cac:TaxTotal[1]", xml: total, placed: false },
      {
        path: "/Invoice/cac:InvoiceLine[1]/cac:TaxTotal[1]/cac:TaxSubtotal[1]",
        xml: subtotal,
        placed: false,
      },
      { path: "/CreditNote/cac:TaxTotal[1]/cac:TaxSubtotal[2]", xml: subtotal, placed: false },
      {
        path: "/Invoice/cac:TaxTotal[1]/cac:Foo[1]/cac:TaxSubtotal[1]",
        xml: subtotal,
        placed: false,
      },
      // A withholding tax total's contents on their own: its parent isn't written.
      {
        path: "/Invoice/cac:WithholdingTaxTotal[1]/cac:TaxSubtotal[1]",
        xml: subtotal,
        placed: false,
      },
      // No line 9, and no line 0: nothing named at a line the input doesn't have.
      {
        path: "/Invoice/cac:InvoiceLine[9]/cac:Item[1]/cac:ClassifiedTaxCategory[1]/cac:TaxScheme[1]",
        xml: scheme,
        placed: false,
      },
      {
        path: "/Invoice/cac:InvoiceLine[0]/cac:Item[1]/cac:ClassifiedTaxCategory[1]/cac:TaxScheme[1]",
        xml: scheme,
        placed: false,
      },
      // Written: refused, under the rule the validator fires there.
      {
        path: "/Invoice/cac:TaxTotal[1]/cac:TaxSubtotal[9]",
        xml: subtotal,
        placed: true,
        // In the GST tax total, its 29.00 counts in ibr-co-14's sum, whatever its scheme.
        unchecked: [counted, ["ibr-co-14", "arithmetic", ["/totals/tax", "/taxes", F]]],
        wet: [["ibr-co-14", "arithmetic", ["/totals/tax", "/taxes", F]], ...row],
      },
      {
        path: "/Invoice/cac:TaxTotal[1]/cac:TaxSubtotal[1]/cac:TaxCategory[1]/cac:TaxScheme[1]",
        xml: scheme,
        placed: true,
        wet: [tns("047", "/taxes/0")],
      },
      // A second tax total with a breakdown fails aligned-ibrp-021, whatever its scheme.
      {
        path: "/Invoice/cac:TaxTotal[2]",
        xml: total,
        placed: true,
        // In GST its breakdown leaves the category rows unchecked: refused as
        // such, beside what is read on it. At 1.1.4 it is a second total in
        // the document's currency, too. Its 0.00 isn't its row's 29.00 (ibr-co-14).
        unchecked: [counted, ["ibr-co-14", "arithmetic", [F]], ["ibr-sr-65", "invalid_value", [F]]],
        gst: [
          ["aligned-ibrp-021", "invalid_value", [F]],
          ["ibr-co-14", "arithmetic", [F]],
          ["ibr-sr-65", "invalid_value", [F]],
        ],
        wet: [
          ["aligned-ibrp-021", "invalid_value", [F]],
          ...row,
          ["ibr-co-14", "arithmetic", [F]],
          ["ibr-sr-65", "invalid_value", [F]],
        ],
      },
      // A whole withholding tax total, as toJson keeps it from received XML.
      {
        path: "/Invoice/cac:WithholdingTaxTotal[1]",
        xml: (id: string) => total(id).replace(/cac:TaxTotal/g, "cac:WithholdingTaxTotal"),
        placed: true,
        wet: row,
      },
      {
        path: "/Invoice/cac:InvoiceLine[1]/cac:TaxTotal[1]",
        xml: total,
        placed: true,
        wet: row,
      },
      {
        path: "/Invoice/cac:AllowanceCharge[1]/cac:TaxTotal[1]",
        xml: total,
        placed: true,
        wet: row,
      },
      {
        path: "/Invoice/cac:InvoiceLine[2]/cac:Item[1]/cac:ClassifiedTaxCategory[1]/cac:TaxScheme[1]",
        xml: scheme,
        placed: true,
        wet: [tns("050", "/lines/1/tax")],
      },
      {
        path: "/Invoice/cac:AllowanceCharge[1]/cac:TaxCategory[1]/cac:TaxScheme[1]",
        xml: scheme,
        placed: true,
        // A second scheme in the written category: the schema allows one.
        gst: [counted],
        wet: [tns(acKind === "charge" ? "037" : "032", "/allowances_charges/0/tax")],
      },
      // A second category on a line: aligned-ibrp-059 fires, whatever its scheme.
      ...[1, 2].map((n) => {
        const second = [["aligned-ibrp-059", "invalid_value", [F, `/lines/${n - 1}/tax`]]];
        return {
          path: `/Invoice/cac:InvoiceLine[${n}]/cac:Item[1]/cac:ClassifiedTaxCategory[2]`,
          xml: classified,
          placed: true,
          gst: second,
          wet: second,
        };
      }),
      // Beside the GST category written, another passes 032 and 037: not refused.
      { path: "/Invoice/cac:AllowanceCharge[1]/cac:TaxCategory[2]", xml: category, placed: true },
      // A line's own allowance or charge has no tax rule: not refused.
      {
        path: "/Invoice/cac:InvoiceLine[2]/cac:AllowanceCharge[1]/cac:TaxCategory[1]",
        xml: category,
        placed: true,
      },
      // Whole ones kept: named by their own content, at the fragment only.
      {
        path: "/Invoice/cac:AllowanceCharge[9]",
        xml: kept("true"),
        placed: true,
        gst: [counted],
        wet: [tns("037")],
      },
      {
        path: "/Invoice/cac:AllowanceCharge[9]",
        xml: kept(" 1 "),
        placed: true,
        // 1.1.4 tests the indicator as true or false (ibr-082).
        gst: [counted, ibr082],
        wet: [tns("037"), ibr082],
      },
      {
        path: "/Invoice/cac:AllowanceCharge[9]",
        xml: kept("false"),
        placed: true,
        gst: [counted],
        wet: [tns("032")],
      },
      {
        path: "/Invoice/cac:AllowanceCharge[9]",
        xml: kept("0"),
        placed: true,
        // 1.1.4 tests the indicator as true or false (ibr-082).
        gst: [counted, ibr082],
        wet: [tns("032"), ibr082],
      },
      { path: "/Invoice/cac:InvoiceLine[9]", xml: keptLine, placed: true, wet: [tns("050")] },
      // A whole line kept with two categories: 059, and 050 when neither is GST.
      {
        path: "/Invoice/cac:InvoiceLine[9]",
        xml: (id: string) =>
          keptLine(id).replace(
            "</cac:ClassifiedTaxCategory>",
            `</cac:ClassifiedTaxCategory>${classified(id).replace(` ${NS_ATTRS}`, "")}`,
          ),
        placed: true,
        gst: [["aligned-ibrp-059", "invalid_value", [F]]],
        wet: [tns("050"), ["aligned-ibrp-059", "invalid_value", [F]]],
      },
    ];
    expect(rows).toBeLessThan(9);
    expect(lines).toBeLessThan(9);
    expect(lines).toBeGreaterThan(1);
    const refusals = (out: ReturnType<typeof toUbl>) =>
      out.ok ? [] : out.refusals.map((r) => [r.rule, r.reason, r.pointers]);
    // In GST, every one but a root tax total isn't a kind of kept fragment
    // the library checks: refused as such (`unmapped`), placed or not. In
    // another scheme, each takes the non-GST path above.
    let unchecked = 0;
    for (const { path, xml, placed, wet = [], gst = [], unchecked: asUnchecked } of cases) {
      const withGst = withFragment(path, xml("GST"));
      const asKept = keptUnchecked({ path, xml: xml("GST") }).length > 0;
      if (asKept) unchecked++;
      expect([path, refusals(withGst)] as unknown[]).toEqual([
        path,
        asKept ? (asUnchecked ?? [counted]) : gst,
      ]);
      if (withGst.ok) {
        const notPlaced = withGst.report.warnings.some((w) => w.code === "W_UNMAPPED_NOT_PLACED");
        expect([path, notPlaced]).toEqual([path, !placed]);
      }
      expect([path, refusals(withFragment(path, xml("WET")))] as unknown[]).toEqual([path, wet]);
    }
    expect(unchecked).toBeGreaterThan(cases.length - 4);
    // Placement reads no index in the last step: one without is read as [1].
    // In GST it is refused just as that one is; in another scheme it is
    // refused wherever that one is.
    for (const { path, xml } of cases) {
      const first = path.replace(/\[\d+\]$/, "[1]");
      const bare = path.replace(/\[\d+\]$/, "");
      expect([bare, refusals(withFragment(bare, xml("GST")))] as unknown[]).toEqual([
        bare,
        refusals(withFragment(first, xml("GST"))),
      ]);
      if (refusals(withFragment(first, xml("WET"))).length > 0)
        expect([bare, refusals(withFragment(bare, xml("WET"))).length > 0]).toEqual([bare, true]);
    }
    // A ChargeIndicator that isn't an xs:boolean fails the schema: refused under `unmapped`,
    // in GST or not, on the document, on a line, or inside a kept line.
    const unmapped = [["unmapped", "invalid_value", [F]]];
    const noIndicator = (id: string) =>
      kept("x")(id).replace(/<cbc:ChargeIndicator>x<\/cbc:ChargeIndicator>/, "");
    for (const make of [kept("TRUE"), kept("yes"), kept("2"), kept(""), noIndicator])
      for (const id of ["GST", "WET"]) {
        expect(refusals(withFragment("/Invoice/cac:AllowanceCharge[9]", make(id)))).toEqual(
          unmapped,
        );
        expect(
          refusals(withFragment("/Invoice/cac:InvoiceLine[1]/cac:AllowanceCharge[9]", make(id))),
        ).toEqual(unmapped);
      }
    const lineWithAc = keptLine("GST").replace(
      "<cac:Item>",
      `${kept("TRUE")("GST").replace(` ${NS_ATTRS}`, "")}<cac:Item>`,
    );
    expect(refusals(withFragment("/Invoice/cac:InvoiceLine[9]", lineWithAc))).toEqual(unmapped);
    // An element other than the one its path names: refused under `unmapped`, whatever it is.
    for (const [path, xml] of [
      ["/Invoice/cac:InvoiceLine[1]/cac:Item[1]/cbc:Foo[1]", classified("WET")],
      ["/Invoice/cac:AllowanceCharge[3]", keptLine("WET")],
      ["/Invoice/cac:InvoiceLine[9]", kept("true")("WET")],
      ["/Invoice/cac:AllowanceCharge[9]", classified("GST")],
      [
        "/Invoice/cbc:Note[2]",
        '<cbc:Note xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">x</cbc:Note>'
          .replace("Note", "Notes")
          .replace("</cbc:Note>", "</cbc:Notes>"),
      ],
    ] as const)
      expect([path, refusals(withFragment(path, xml))] as unknown[]).toEqual([path, unmapped]);
    // The element its path names, under another prefix's namespace: not refused for it.
    expect(
      withFragment(
        "/Invoice/cbc:Note[2]",
        '<cbc:Note xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">x</cbc:Note>',
      ).ok,
    ).toBe(true);
    // A written path whose XML can't be read isn't refused for its scheme: placing it warns.
    const broken = withFragment(
      "/Invoice/cac:TaxTotal[1]/cac:TaxSubtotal[2]",
      "<cac:TaxSubtotal>WET <",
    );
    if (!broken.ok) throw new Error(JSON.stringify(broken.refusals));
    expect(broken.report.warnings.map((w) => w.code)).toEqual(["W_UNMAPPED_NOT_PLACED"]);
  });
});

describe("a tax category PINT A-NZ doesn't use is refused (aligned-ibrp-cl-01-aunz)", () => {
  const withCode = (pint: unknown) => {
    const doc = toJson(INVOICE).document;
    const codes = doc.tax_codes ?? [];
    const index = codes.findIndex((c) => c.id === doc.lines?.[0]?.tax?.code);
    codes[index] = {
      id: codes[index]?.id as string,
      category: "other",
      pint_category: pint as string,
      percent: "10",
    };
    return { doc, index };
  };

  test("an off-list category is refused at its code, and its items' refusals follow from it", () => {
    for (const pint of ["K", "AE", "s", "S S"]) {
      const { doc, index } = withCode(pint);
      expect([pint, refused(doc).refusals]).toEqual([
        pint,
        [
          {
            rule: "aligned-ibrp-cl-01-aunz",
            reason: "invalid_value",
            kind: "structural",
            pointers: [`/tax_codes/${index}/pint_category`],
            message: `Tax code ${index + 1}'s PINT category ${pint} is not one PINT A-NZ uses (S, Z, E, G or O)`,
          },
        ],
      ]);
    }
  });

  test("a padded category is refused at it, once: the JSON form is the code with nothing around it", () => {
    const plain = toUbl(withCode("S").doc, TARGET) as ToUblResult;
    expect(plain.ok).toBe(true);
    for (const pint of [" S", "S ", "\tS\n"]) {
      const { doc, index } = withCode(pint);
      expect([pint, refused(doc).refusals]).toEqual([
        pint,
        [
          {
            rule: "tax_codes",
            reason: "invalid_value",
            kind: "structural",
            pointers: [`/tax_codes/${index}/pint_category`],
            message: `Tax code ${index + 1}'s PINT category ${JSON.stringify(pint)} isn't S, Z, E, G or O with nothing around it`,
          },
        ],
      ]);
    }
    // A no-break space isn't XML whitespace.
    expect(refused(withCode("S\u00a0").doc).refusals.map((r) => r.rule)).toEqual([
      "aligned-ibrp-cl-01-aunz",
    ]);
  });

  test("a blank category is missing, and one that isn't a string is refused by type", () => {
    for (const pint of ["", "  "]) {
      const { doc, index } = withCode(pint);
      expect(refused(doc).refusals.map((r) => [r.rule, r.reason, r.pointers])).toEqual([
        ["tax_codes", "missing_term", [`/tax_codes/${index}/pint_category`]],
      ]);
    }
    const { doc, index } = withCode(7);
    expect(refused(doc).refusals.map((r) => [r.rule, r.reason, r.pointers])).toEqual([
      ["tax_codes", "invalid_value", [`/tax_codes/${index}/pint_category`]],
    ]);
  });
});

describe("an amount-only line's price is per the base quantity written, given or kept", () => {
  const amountOnly = (base: string) => {
    const d = document("payment");
    const line = d.lines?.[0] as Line;
    delete line.quantity;
    delete line.unit_price;
    delete line.base_quantity;
    const unit = line.unit_code ?? "EA";
    d.ext = {
      "org.peppol": {
        unmapped: [
          {
            path: "/Invoice/cac:InvoiceLine[1]/cac:Price[1]/cbc:BaseQuantity[1]",
            xml: `<cbc:BaseQuantity xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2" unitCode="${unit}">${base}</cbc:BaseQuantity>`,
          },
        ],
      },
    };
    return { d, net: line.net as string };
  };

  test("a kept base quantity of 100: the price is the net × 100, and the line meets 053", () => {
    const { d, net } = amountOnly("100");
    const out = toUbl(d, TARGET);
    expect(out.ok ? [] : out.refusals).toEqual([]);
    const xml = (out as ToUblResult).xml;
    const price = (Number(net) * 100).toFixed(2);
    expect(xml).toMatch(new RegExp(`<cbc:PriceAmount currencyID="AUD">${price}</cbc:PriceAmount>`));
    expect(xml).toContain(">100</cbc:BaseQuantity>");
  });

  test("a kept base quantity that makes the price inexact is refused at the price, as a given one is", () => {
    const { d } = amountOnly("0.0000001");
    expect(refused(d).refusals.map((r) => [r.rule, r.reason, r.pointers])).toEqual([
      ["ibt-146", "missing_term", ["/lines/0/unit_price"]],
    ]);
  });
});
