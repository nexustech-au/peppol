/**
 * The base quantity as `{value, unit}` on both sides, toUbl's refusal of a
 * kept base quantity PINT can't hold (ibr-087), of taxes other than GST and
 * of tax categories PINT A-NZ doesn't use, and `rule` on toUbl's warnings.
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

describe("toUbl reads the 0.2.x base quantity form too", () => {
  const line = (change: (l: Record<string, unknown>) => void) => {
    const doc = toJson(INVOICE).document;
    const l = doc.lines?.[0] as unknown as Record<string, unknown>;
    l.unit_price = "8995";
    change(l);
    return doc;
  };
  const xmlOf = (doc: BookkeeDocument) => {
    const out = toUbl(doc, TARGET);
    if (!out.ok) throw new Error(JSON.stringify(out.refusals));
    return out;
  };
  const written = '<cbc:BaseQuantity unitCode="EA">100</cbc:BaseQuantity>';

  test("each form writes the same XML", () => {
    const forms = [
      (l: Record<string, unknown>) => {
        l.base_quantity = { value: "100", unit: "EA" };
      },
      (l: Record<string, unknown>) => {
        l.base_quantity = { value: "100" };
      },
      (l: Record<string, unknown>) => {
        l.base_quantity = "100";
        l.base_unit_code = "EA";
      },
      (l: Record<string, unknown>) => {
        l.base_quantity = "100";
      },
      // Units that agree, given both ways.
      (l: Record<string, unknown>) => {
        l.base_quantity = { value: "100", unit: "EA" };
        l.base_unit_code = "EA";
      },
      // The object with the unit in base_unit_code only.
      (l: Record<string, unknown>) => {
        l.base_quantity = { value: "100" };
        l.base_unit_code = "EA";
      },
    ];
    const xmls = forms.map((f) => xmlOf(line(f)).xml);
    expect(xmls[0]).toContain(written);
    for (const xml of xmls) expect(xml).toBe(xmls[0] as string);
  });

  test("the 0.2.x form round-trips to identical XML", () => {
    const first = xmlOf(
      line((l) => {
        l.base_quantity = "100";
        l.base_unit_code = "EA";
      }),
    );
    expect(first.paths).toMatchObject({
      "/Invoice/cac:InvoiceLine[1]/cac:Price[1]/cbc:BaseQuantity[1]": "/lines/0/base_quantity",
    });
    const read = toJson(first.xml).document;
    expect(read.lines?.[0]?.base_quantity).toEqual({ value: "100", unit: "EA" });
    expect(xmlOf(read).xml).toBe(first.xml);
    // With no unit, the line's is written, derived at base_unit_code.
    const derived = xmlOf(
      line((l) => {
        l.base_quantity = "100";
      }),
    );
    expect(derived.report.derived).toContainEqual(
      expect.objectContaining({ ibt: "ibt-150", value: "EA", pointer: "/lines/0/base_unit_code" }),
    );
  });

  test("conflicting units are refused at base_unit_code; agreeing ones pass", () => {
    const out = toUbl(
      line((l) => {
        l.base_quantity = { value: "100", unit: "EA" };
        l.base_unit_code = "KGM";
      }),
      TARGET,
    );
    if (out.ok) throw new Error("expected a refusal");
    expect(out.refusals).toContainEqual({
      rule: "ibt-150",
      reason: "invalid_value",
      kind: "structural",
      pointers: ["/lines/0/base_unit_code"],
      message: "Line 1's base_unit_code KGM and base_quantity.unit EA differ: give one unit",
    });
    // A 0.2.x unit that isn't the line's: ibr-088, at base_unit_code.
    const other = toUbl(
      line((l) => {
        l.base_quantity = "100";
        l.base_unit_code = "KGM";
      }),
      TARGET,
    );
    if (other.ok) throw new Error("expected a refusal");
    expect(other.refusals).toContainEqual(
      expect.objectContaining({
        rule: "ibr-088",
        pointers: ["/lines/0/base_unit_code", "/lines/0/unit_code"],
      }),
    );
    // base_unit_code alone, with no base quantity, writes none, and says so.
    const alone = xmlOf(
      line((l) => {
        l.unit_price = "89.95";
        l.base_unit_code = "EA";
      }),
    );
    expect(alone.xml).not.toContain("BaseQuantity");
    expect(alone.report.warnings).toContainEqual({
      code: "W_NOT_WRITTEN",
      detail: "Line 1's base_unit_code EA has no base_quantity: not written",
      pointer: "/lines/0/base_unit_code",
    });
    const empty = xmlOf(
      line((l) => {
        l.unit_price = "89.95";
        l.base_unit_code = "";
      }),
    );
    expect(empty.report.warnings.map((w) => w.detail)).toContain(
      "Line 1's base_unit_code has no base_quantity: not written",
    );
    // With a base quantity, no such warning.
    const both = xmlOf(
      line((l) => {
        l.base_quantity = "100";
        l.base_unit_code = "EA";
      }),
    );
    expect(both.report.warnings.map((w) => w.code)).not.toContain("W_NOT_WRITTEN");
  });

  test("a bad decimal is refused at its own pointer, in either form", () => {
    const refusalsOf = (change: (l: Record<string, unknown>) => void) => {
      const out = toUbl(line(change), TARGET);
      if (out.ok) throw new Error("expected a refusal");
      return out.refusals;
    };
    expect(
      refusalsOf((l) => {
        l.base_quantity = "ten";
      }),
    ).toContainEqual(
      expect.objectContaining({ reason: "not_a_decimal", pointers: ["/lines/0/base_quantity"] }),
    );
    expect(
      refusalsOf((l) => {
        l.base_quantity = { value: "ten" };
      }),
    ).toContainEqual(
      expect.objectContaining({
        reason: "not_a_decimal",
        pointers: ["/lines/0/base_quantity/value"],
      }),
    );
    expect(
      refusalsOf((l) => {
        l.base_quantity = "0";
      }),
    ).toContainEqual(
      expect.objectContaining({ rule: "ibr-087", pointers: ["/lines/0/base_quantity"] }),
    );
  });

  test("a shape that is neither form is refused, and nothing throws", () => {
    const shape: RefusalEntry = {
      rule: "ibt-149",
      reason: "invalid_value",
      kind: "structural",
      pointers: ["/lines/0/base_quantity"],
      message:
        "Line 1's base_quantity must be a decimal string or an object { value, unit? } with string values",
    };
    for (const bad of [100, null, { value: 100 }, { value: "1", unit: 7 }]) {
      const out = toUbl(
        line((l) => {
          l.unit_price = "89.95";
          l.base_quantity = bad;
        }),
        TARGET,
      );
      if (out.ok) throw new Error("expected a refusal");
      expect(out.refusals).toEqual([shape]);
    }
    const code = toUbl(
      line((l) => {
        l.unit_price = "89.95";
        l.base_unit_code = 7;
      }),
      TARGET,
    );
    if (code.ok) throw new Error("expected a refusal");
    expect(code.refusals).toEqual([
      {
        rule: "ibt-150",
        reason: "invalid_value",
        kind: "structural",
        pointers: ["/lines/0/base_unit_code"],
        message: "Line 1's base_unit_code must be a unit code string",
      },
    ]);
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

  test("a kept non-GST subtotal at a path toUbl never writes isn't refused", () => {
    const NS_ATTRS =
      'xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2" ' +
      'xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2"';
    const subtotal = (scheme: string) =>
      WET.replace("<cac:TaxSubtotal>", `<cac:TaxSubtotal ${NS_ATTRS}>`).replace(
        ">WET<",
        `>${scheme}<`,
      );
    const category = (scheme: string) =>
      `<cac:TaxCategory ${NS_ATTRS}><cbc:ID>S</cbc:ID><cbc:Percent>10</cbc:Percent><cac:TaxScheme><cbc:ID>${scheme}</cbc:ID></cac:TaxScheme></cac:TaxCategory>`;
    const total = (scheme: string) =>
      `<cac:TaxTotal ${NS_ATTRS}><cbc:TaxAmount currencyID="AUD">0.00</cbc:TaxAmount>${subtotal(scheme).replace(` ${NS_ATTRS}`, "")}</cac:TaxTotal>`;
    const cases: { path: string; xml: (scheme: string) => string; written: boolean }[] = [
      // Never written: the output has one TaxTotal, its rows, and no line TaxTotal.
      { path: "/Invoice/cac:TaxTotal[2]/cac:TaxSubtotal[1]", xml: subtotal, written: false },
      {
        path: "/Invoice/cac:TaxTotal[1]/cac:TaxSubtotal[9]/cac:TaxCategory[1]",
        xml: category,
        written: false,
      },
      { path: "/Invoice/cac:InvoiceLine[9]/cac:TaxTotal[1]", xml: total, written: false },
      {
        path: "/Invoice/cac:InvoiceLine[1]/cac:TaxTotal[1]/cac:TaxSubtotal[1]",
        xml: subtotal,
        written: false,
      },
      { path: "/CreditNote/cac:TaxTotal[1]/cac:TaxSubtotal[2]", xml: subtotal, written: false },
      // Written: still refused.
      { path: "/Invoice/cac:TaxTotal[1]/cac:TaxSubtotal[2]", xml: subtotal, written: true },
      {
        path: "/Invoice/cac:TaxTotal[1]/cac:TaxSubtotal[1]/cac:TaxCategory[2]",
        xml: category,
        written: true,
      },
      { path: "/Invoice/cac:TaxTotal[2]", xml: total, written: true },
      { path: "/Invoice/cac:InvoiceLine[1]/cac:TaxTotal[1]", xml: total, written: true },
    ];
    const withFragment = (path: string, xml: string) => {
      const doc = toJson(INVOICE).document;
      doc.ext = { "org.peppol": { unmapped: [{ path, xml }] } };
      return toUbl(doc, TARGET);
    };
    for (const { path, xml, written } of cases) {
      // The rule agrees with placement: with GST, the fragment is placed exactly when it's written.
      const gst = withFragment(path, xml("GST"));
      if (!gst.ok) throw new Error(`${path}: ${JSON.stringify(gst.refusals)}`);
      const notPlaced = gst.report.warnings.some((w) => w.code === "W_UNMAPPED_NOT_PLACED");
      expect([path, notPlaced]).toEqual([path, !written]);
      // With WET: refused exactly when written; otherwise it converts, with the not-placed warning.
      const wet = withFragment(path, xml("WET"));
      if (written) {
        if (wet.ok) throw new Error(`${path}: expected tax_not_gst`);
        expect([path, wet.refusals]).toEqual([
          path,
          [
            expect.objectContaining({
              rule: "aligned-ibrp-047-aunz",
              reason: "tax_not_gst",
              pointers: ["/ext/org.peppol/unmapped/0"],
            }),
          ],
        ]);
      } else {
        if (!wet.ok) throw new Error(`${path}: ${JSON.stringify(wet.refusals)}`);
        expect(wet.report.warnings.map((w) => w.code)).toEqual(["W_UNMAPPED_NOT_PLACED"]);
      }
    }
    // A written path whose XML can't be read isn't refused for its scheme: placing it warns.
    const broken = withFragment(
      "/Invoice/cac:TaxTotal[1]/cac:TaxSubtotal[2]",
      "<cac:TaxSubtotal>WET <",
    );
    if (!broken.ok) throw new Error(JSON.stringify(broken.refusals));
    expect(broken.report.warnings.map((w) => w.code)).toEqual(["W_UNMAPPED_NOT_PLACED"]);
  });

  test("a kept non-GST tax total is refused wherever placement writes it, and only there", () => {
    const NS_ATTRS =
      'xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2" ' +
      'xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2"';
    const total = (scheme: string) =>
      `<cac:TaxTotal ${NS_ATTRS}><cbc:TaxAmount currencyID="AUD">0.00</cbc:TaxAmount>${WET.replace(">WET<", `>${scheme}<`)}</cac:TaxTotal>`;
    const subtotal = (scheme: string) =>
      WET.replace("<cac:TaxSubtotal>", `<cac:TaxSubtotal ${NS_ATTRS}>`).replace(
        ">WET<",
        `>${scheme}<`,
      );
    const base = toJson(
      (toUbl(document("allowances-charges"), TARGET) as ToUblResult).xml,
    ).document;
    const withFragment = (path: string, xml: string) => {
      const doc = structuredClone(base);
      doc.ext = { "org.peppol": { unmapped: [{ path, xml }] } };
      return toUbl(doc, TARGET);
    };
    const cases: { path: string; xml: (scheme: string) => string; written: boolean }[] = [
      // Under a document's or a line's allowance or charge: its parent is written.
      { path: "/Invoice/cac:AllowanceCharge[1]/cac:TaxTotal[1]", xml: total, written: true },
      {
        path: "/Invoice/cac:InvoiceLine[2]/cac:AllowanceCharge[1]/cac:TaxTotal[1]",
        xml: total,
        written: true,
      },
      // Inside TaxTotal[1], under a parent the output doesn't have.
      {
        path: "/Invoice/cac:TaxTotal[1]/cac:Foo[1]/cac:TaxSubtotal[1]",
        xml: subtotal,
        written: false,
      },
      // A whole subtotal past the last row: its parent, TaxTotal[1], is written.
      { path: "/Invoice/cac:TaxTotal[1]/cac:TaxSubtotal[9]", xml: subtotal, written: true },
      // A withholding tax total, as toJson keeps it from received XML; its contents aren't written.
      {
        path: "/Invoice/cac:WithholdingTaxTotal[1]",
        xml: (scheme: string) => total(scheme).replace(/cac:TaxTotal/g, "cac:WithholdingTaxTotal"),
        written: true,
      },
      {
        path: "/Invoice/cac:WithholdingTaxTotal[1]/cac:TaxSubtotal[1]",
        xml: subtotal,
        written: false,
      },
    ];
    for (const { path, xml, written } of cases) {
      const gst = withFragment(path, xml("GST"));
      if (!gst.ok) throw new Error(`${path}: ${JSON.stringify(gst.refusals)}`);
      const notPlaced = gst.report.warnings.some((w) => w.code === "W_UNMAPPED_NOT_PLACED");
      expect([path, notPlaced]).toEqual([path, !written]);
      const wet = withFragment(path, xml("WET"));
      expect([path, wet.ok ? [] : wet.refusals.map((r) => [r.rule, r.reason, r.pointers])]).toEqual(
        [
          path,
          written ? [["aligned-ibrp-047-aunz", "tax_not_gst", ["/ext/org.peppol/unmapped/0"]]] : [],
        ],
      );
    }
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

describe("a tax category PINT A-NZ doesn't use is refused (aligned-ibrp-cl-01-aunz)", () => {
  const other = { category: "GST", rate: "other", code: "K", percent: "10" } as const;

  test("on a line, a document charge or allowance and a breakdown row, at its code", () => {
    const doc = toJson(INVOICE).document;
    const line = doc.lines?.[0] as Line;
    line.tax = { ...other };
    doc.taxes = doc.taxes?.map((row) => ({ ...row, rate: "other", code: "AE" }));
    doc.allowances_charges = [
      { kind: "charge", amount: "0.00", reason: "Freight", tax: { ...other } },
      // No rate at all: the code is still the category.
      {
        kind: "allowance",
        amount: "0.00",
        reason: "Discount",
        tax: { category: "GST", code: "L" },
      },
    ];
    const cl = refused(doc).refusals.filter((r) => r.rule === "aligned-ibrp-cl-01-aunz");
    expect(cl.map((r) => [r.reason, r.pointers, r.message])).toEqual([
      [
        "invalid_value",
        ["/lines/0/tax/code"],
        "Line 1's tax category K is not one PINT A-NZ uses (S, Z, E, G or O)",
      ],
      [
        "invalid_value",
        ["/allowances_charges/0/tax/code"],
        "Document charge 1's tax category K is not one PINT A-NZ uses (S, Z, E, G or O)",
      ],
      [
        "invalid_value",
        ["/allowances_charges/1/tax/code"],
        "Document allowance 2's tax category L is not one PINT A-NZ uses (S, Z, E, G or O)",
      ],
      [
        "invalid_value",
        ["/taxes/0/code"],
        "Tax breakdown 1's category AE is not one PINT A-NZ uses (S, Z, E, G or O)",
      ],
    ]);
  });

  test("a code PINT A-NZ uses, given with rate other, is written as given", () => {
    const doc = toJson(INVOICE).document;
    const line = doc.lines?.[0] as Line;
    line.tax = { ...other, code: "S" };
    doc.taxes = doc.taxes?.map((row) => ({ ...row, rate: "other", code: "S" }));
    const out = toUbl(doc, TARGET) as ToUblResult;
    expect(out.ok).toBe(true);
    expect(out.xml).toBe(INVOICE);
  });

  test("spaces around a code are ignored, as the validator ignores them; it's written as given", () => {
    for (const code of [" S", "S "]) {
      const doc = toJson(INVOICE).document;
      const line = doc.lines?.[0] as Line;
      line.tax = { ...other, code };
      const out = toUbl(doc, TARGET) as ToUblResult;
      expect(out.ok).toBe(true);
      expect(out.xml).toContain(`<cbc:ID>${code}</cbc:ID>`);
      // The line and a breakdown row spaced differently are the same category (s-08).
      const row = code === " S" ? "S " : "\tS\n";
      doc.taxes = doc.taxes?.map((r) => ({ ...r, rate: "other", code: row }));
      const both = toUbl(doc, TARGET) as ToUblResult;
      expect(both.ok).toBe(true);
      expect(both.xml).toContain(`<cbc:ID>${code}</cbc:ID>`);
      expect(both.xml).toContain(`<cbc:ID>${row}</cbc:ID>`);
    }
  });

  test("a blank code is no category, as the validator reads it, never cl-01", () => {
    for (const code of ["", "  ", "\t"]) {
      // On a charge and a breakdown row: refused as missing (aligned-ibrp-037, -047).
      const doc = toJson(INVOICE).document;
      const line = doc.lines?.[0] as Line;
      line.tax = { ...other, code };
      doc.taxes = doc.taxes?.map((row) => ({ ...row, rate: "other", code }));
      doc.allowances_charges = [
        { kind: "charge", amount: "0.00", reason: "Freight", tax: { ...other, code } },
      ];
      const out = refused(doc).refusals;
      expect(out.filter((r) => r.rule === "aligned-ibrp-cl-01-aunz")).toEqual([]);
      expect(
        out.filter((r) => r.reason === "missing_tax_category").map((r) => [r.rule, r.pointers]),
      ).toEqual([
        ["aligned-ibrp-037-aunz", ["/allowances_charges/0/tax"]],
        ["aligned-ibrp-047-aunz", ["/taxes/0"]],
      ]);
      // On a line alone: derived from the document, as a line with no code is.
      const one = toJson(INVOICE).document;
      (one.lines?.[0] as Line).tax = { ...other, code };
      const back = toUbl(one, TARGET) as ToUblResult;
      expect(back.ok).toBe(true);
      expect(back.xml).toBe(INVOICE);
      expect(back.report.derived.filter((d) => d.ibt === "ibt-151")).toMatchObject([
        { value: "S", pointer: "/lines/0/tax" },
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
