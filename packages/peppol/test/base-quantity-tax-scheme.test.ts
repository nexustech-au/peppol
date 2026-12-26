/**
 * The base quantity as `{value, unit, unit_code}` on both sides, toUbl's
 * refusal of a kept base quantity PINT can't hold (ibr-087), and of a kept
 * tax scheme other than GST (tax_not_gst), and of a tax category PINT A-NZ
 * doesn't use (aligned-ibrp-cl-01-aunz).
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
    expect(report.warnings.map((w) => w.code)).toEqual(["W_TAX_NOT_GST"]);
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
    expect(refused(row.document).refusals.map((r) => [r.rule, r.reason, r.message])).toEqual([
      [
        "aligned-ibrp-047-aunz",
        "tax_not_gst",
        "A kept tax subtotal is blank, not GST: PINT A-NZ invoices carry GST only",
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
    const cases: { path: string; xml: (id: string) => string; rule?: string; at?: string }[] = [
      // Never written: the output has one TaxTotal, its rows, and no line TaxTotal.
      { path: "/Invoice/cac:TaxTotal[2]/cac:TaxSubtotal[1]", xml: subtotal },
      { path: "/Invoice/cac:TaxTotal[1]/cac:TaxSubtotal[9]/cac:TaxCategory[1]", xml: category },
      { path: "/Invoice/cac:InvoiceLine[9]/cac:TaxTotal[1]", xml: total },
      { path: "/Invoice/cac:InvoiceLine[1]/cac:TaxTotal[1]/cac:TaxSubtotal[1]", xml: subtotal },
      { path: "/CreditNote/cac:TaxTotal[1]/cac:TaxSubtotal[2]", xml: subtotal },
      { path: "/Invoice/cac:TaxTotal[1]/cac:Foo[1]/cac:TaxSubtotal[1]", xml: subtotal },
      // A withholding tax total's contents on their own: its parent isn't written.
      { path: "/Invoice/cac:WithholdingTaxTotal[1]/cac:TaxSubtotal[1]", xml: subtotal },
      { path: "/Invoice/cac:InvoiceLine[9]/cac:Item[1]/cac:ClassifiedTaxCategory[1]", xml: scheme },
      // Written: refused, under the rule the validator fires there.
      { path: "/Invoice/cac:TaxTotal[1]/cac:TaxSubtotal[9]", xml: subtotal, rule: "047" },
      {
        path: "/Invoice/cac:TaxTotal[1]/cac:TaxSubtotal[1]/cac:TaxCategory[1]",
        xml: scheme,
        rule: "047",
        at: "/taxes/0",
      },
      { path: "/Invoice/cac:TaxTotal[2]", xml: total, rule: "047" },
      // A whole withholding tax total, as toJson keeps it from received XML.
      {
        path: "/Invoice/cac:WithholdingTaxTotal[1]",
        xml: (id: string) => total(id).replace(/cac:TaxTotal/g, "cac:WithholdingTaxTotal"),
        rule: "047",
      },
      { path: "/Invoice/cac:InvoiceLine[1]/cac:TaxTotal[1]", xml: total, rule: "047" },
      { path: "/Invoice/cac:AllowanceCharge[1]/cac:TaxTotal[1]", xml: total, rule: "047" },
      {
        path: "/Invoice/cac:InvoiceLine[2]/cac:Item[1]/cac:ClassifiedTaxCategory[1]",
        xml: scheme,
        rule: "050",
        at: "/lines/1/tax",
      },
      {
        path: "/Invoice/cac:AllowanceCharge[1]/cac:TaxCategory[1]",
        xml: scheme,
        rule: base.allowances_charges?.[0]?.kind === "charge" ? "037" : "032",
        at: "/allowances_charges/0/tax",
      },
    ];
    // A whole allowance or charge kept as received: its own ChargeIndicator names the rule.
    const kept = (indicator: string) => (id: string) =>
      `<cac:AllowanceCharge ${NS_ATTRS}><cbc:ChargeIndicator>${indicator}</cbc:ChargeIndicator><cbc:Amount currencyID="AUD">0.00</cbc:Amount>${category(id).replace(` ${NS_ATTRS}`, "")}</cac:AllowanceCharge>`;
    cases.push(
      { path: "/Invoice/cac:AllowanceCharge[9]", xml: kept("true"), rule: "037" },
      { path: "/Invoice/cac:AllowanceCharge[9]", xml: kept("false"), rule: "032" },
    );
    expect(rows).toBeLessThan(9);
    for (const { path, xml, rule, at } of cases) {
      // With GST, the fragment is placed exactly when it's written.
      const gst = withFragment(path, xml("GST"));
      if (!gst.ok) throw new Error(`${path}: ${JSON.stringify(gst.refusals)}`);
      const notPlaced = gst.report.warnings.some((w) => w.code === "W_UNMAPPED_NOT_PLACED");
      expect([path, notPlaced]).toEqual([path, rule === undefined]);
      // With WET: refused exactly when written; otherwise it converts, with the not-placed warning.
      const wet = withFragment(path, xml("WET"));
      expect([path, wet.ok ? [] : wet.refusals.map((r) => [r.rule, r.reason, r.pointers])]).toEqual(
        [
          path,
          rule === undefined
            ? []
            : [
                [
                  `aligned-ibrp-${rule}-aunz`,
                  "tax_not_gst",
                  ["/ext/org.peppol/unmapped/0", ...(at === undefined ? [] : [at])],
                ],
              ],
        ],
      );
    }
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

  test("outer XML whitespace passes PINT, so the category is written as given", () => {
    const plain = toUbl(withCode("S").doc, TARGET) as ToUblResult;
    expect(plain.ok).toBe(true);
    for (const pint of [" S", "S ", "\tS\n"]) {
      const out = toUbl(withCode(pint).doc, TARGET) as ToUblResult;
      expect([pint, out.ok]).toEqual([pint, true]);
      expect(out.xml).toContain(`<cbc:ID>${pint}</cbc:ID>`);
      // Only the category differs.
      expect(out.xml.replaceAll(`<cbc:ID>${pint}</cbc:ID>`, "<cbc:ID>S</cbc:ID>")).toBe(plain.xml);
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
