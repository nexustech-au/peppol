/**
 * Category O (outside the scope of GST) mixed with another category: toUbl
 * refuses, because PINT A-NZ fails such a document (aligned-ibrp-o-11-aunz to
 * o-14-aunz). A document wholly in O, or with no O, is written as before.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { BookkeeDocument } from "../src/document";
import { toJson } from "../src/to-json";
import { type Refusal, type ToUblOptions, type ToUblResult, toUbl } from "../src/to-ubl";
import { VECTORS } from "./helpers";

const S10 = { category: "GST", rate: "standard", percent: "10" } as const;
const Z = { category: "GST", rate: "free", percent: "0" } as const;
const O = { category: "GST", rate: "out_of_scope" } as const;

const vectorDoc = (name: string) =>
  JSON.parse(readFileSync(new URL(`converter/${name}.json`, VECTORS), "utf8"))
    .document as BookkeeDocument;

function base(name = "payment"): BookkeeDocument {
  const d = vectorDoc(name);
  d.supplier = { ...d.supplier, tax_id: { scheme: "AU:ABN", value: "51100000170" } };
  d.buyer = {
    name: "Example Buyer Pty Ltd",
    tax_id: { scheme: "AU:ABN", value: "89111111111" },
  };
  return d;
}

const line = (net: string, tax: NonNullable<BookkeeDocument["lines"]>[number]["tax"]) => ({
  description: "Item",
  quantity: "1",
  unit_price: net,
  net,
  tax,
});

/** The issue's example: three lines of 100.00 at 10% and one of 50.00 at O. */
function threeS10AndOneO(printBreakdown: boolean): BookkeeDocument {
  const d = base();
  d.lines = [line("100.00", S10), line("100.00", S10), line("100.00", S10), line("50.00", O)];
  if (printBreakdown)
    d.taxes = [
      { ...S10, base: "300.00", amount: "30.00" },
      { ...O, base: "50.00", amount: "0.00" },
    ];
  else delete d.taxes;
  d.totals = { lines: "350.00", net: "350.00", tax: "30.00", total: "380.00", due: "380.00" };
  return d;
}

const NS_DECL =
  'xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2" ' +
  'xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2"';
const oCategory =
  "<cac:TaxCategory><cbc:ID>O</cbc:ID><cac:TaxScheme><cbc:ID>GST</cbc:ID></cac:TaxScheme></cac:TaxCategory>";
const oSubtotal = (amount: string) =>
  `<cac:TaxSubtotal ${NS_DECL}><cbc:TaxableAmount currencyID="AUD">${amount}</cbc:TaxableAmount>` +
  `<cbc:TaxAmount currencyID="AUD">0.00</cbc:TaxAmount>${oCategory}</cac:TaxSubtotal>`;
const oTaxTotal = (amount: string) =>
  `<cac:TaxTotal ${NS_DECL}><cbc:TaxAmount currencyID="AUD">0.00</cbc:TaxAmount>` +
  `${oSubtotal(amount).replace(` ${NS_DECL}`, "")}</cac:TaxTotal>`;

/** The document with these kept fragments. */
function keep(d: BookkeeDocument, ...unmapped: { path: string; xml: string }[]): BookkeeDocument {
  d.ext = { ...d.ext, "org.peppol": { ...d.ext?.["org.peppol"], unmapped } };
  return d;
}

const TARGETS: ToUblOptions[] = [{ target: "pint-aunz@1.1.3" }, { target: "pint-aunz@1.1.4" }];

function refused(document: BookkeeDocument, options: ToUblOptions): Refusal {
  const result = toUbl(document, options);
  if (result.ok) throw new Error("expected a refusal");
  return result;
}

function ok(document: BookkeeDocument, options: ToUblOptions): ToUblResult & { ok: true } {
  const result = toUbl(document, options);
  if (!result.ok) throw new Error(JSON.stringify(result.refusals, null, 2));
  return result;
}

const findings = (r: Refusal) => r.refusals.map((x) => [x.rule, x.pointers]);

describe.each(TARGETS)("O mixed with another category, $target", (options) => {
  test("lines at 10% beside an O line: o-11 for the breakdown, o-12 for each line not in O", () => {
    const r = refused(threeS10AndOneO(true), options);
    expect(r.code).toBe("PEPPOL_RULES_FAILED");
    expect(findings(r)).toEqual([
      ["aligned-ibrp-o-11-aunz", ["/taxes/0"]],
      ["aligned-ibrp-o-12-aunz", ["/lines/0/tax"]],
      ["aligned-ibrp-o-12-aunz", ["/lines/1/tax"]],
      ["aligned-ibrp-o-12-aunz", ["/lines/2/tax"]],
    ]);
    for (const x of r.refusals) {
      expect(x.reason).toBe("unsupported");
      expect(x.kind).toBe("structural");
    }
    expect(r.refusals[0]?.message).toContain("mixes O with other categories");
    expect(r.refusals[1]?.message).toContain("Line 1 is in category S");
  });

  test("with no breakdown given, the o-11 finding points at the breakdown as a whole", () => {
    const r = refused(threeS10AndOneO(false), options);
    expect(findings(r)[0]).toEqual(["aligned-ibrp-o-11-aunz", ["/taxes"]]);
    expect(r.refusals.filter((x) => x.rule === "aligned-ibrp-o-12-aunz")).toHaveLength(3);
  });

  test("a zero-rated line counts as another category too", () => {
    const d = base();
    d.lines = [line("100.00", Z), line("50.00", O)];
    delete d.taxes;
    d.totals = { lines: "150.00", net: "150.00", tax: "0.00", total: "150.00", due: "150.00" };
    expect(findings(refused(d, options))).toEqual([
      ["aligned-ibrp-o-11-aunz", ["/taxes"]],
      ["aligned-ibrp-o-12-aunz", ["/lines/0/tax"]],
    ]);
  });

  test("O lines beside an allowance (o-13) and a charge (o-14) in S", () => {
    const d = base();
    d.lines = [line("100.00", O)];
    d.allowances_charges = [
      { kind: "allowance", reason: "Discount", amount: "10.00", tax: S10 },
      { kind: "charge", reason: "Freight", amount: "20.00", tax: S10 },
    ];
    delete d.taxes;
    d.totals = {
      lines: "100.00",
      allowances: "10.00",
      charges: "20.00",
      net: "110.00",
      tax: "1.00",
      total: "111.00",
      due: "111.00",
    };
    expect(findings(refused(d, options))).toEqual([
      ["aligned-ibrp-o-11-aunz", ["/taxes"]],
      ["aligned-ibrp-o-13-aunz", ["/allowances_charges/0/tax"]],
      ["aligned-ibrp-o-14-aunz", ["/allowances_charges/1/tax"]],
    ]);
  });

  test("an O charge beside S lines names the lines, not the O charge", () => {
    const d = base();
    d.lines = [line("100.00", S10)];
    d.allowances_charges = [{ kind: "charge", reason: "Levy", amount: "5.00", tax: O }];
    delete d.taxes;
    d.totals = {
      lines: "100.00",
      charges: "5.00",
      net: "105.00",
      tax: "10.00",
      total: "115.00",
      due: "115.00",
    };
    expect(findings(refused(d, options))).toEqual([
      ["aligned-ibrp-o-11-aunz", ["/taxes"]],
      ["aligned-ibrp-o-12-aunz", ["/lines/0/tax"]],
    ]);
  });

  test("an O breakdown row beside S lines is refused as well", () => {
    const d = base();
    d.taxes = [...(d.taxes ?? []), { ...O, base: "0.00", amount: "0.00" }];
    const r = refused(d, options);
    expect(findings(r)).toEqual([
      ["aligned-ibrp-o-11-aunz", ["/taxes/0"]],
      ["aligned-ibrp-o-12-aunz", ["/lines/0/tax"]],
    ]);
  });

  test("an O line with no O row in the printed breakdown: o-01 only", () => {
    const d = base();
    d.lines = [line("100.00", S10), line("50.00", O)];
    d.taxes = [{ ...S10, base: "100.00", amount: "10.00" }];
    d.totals = { lines: "150.00", net: "150.00", tax: "10.00", total: "160.00", due: "160.00" };
    const r = refused(d, options);
    expect(findings(r)).toEqual([["aligned-ibrp-o-01-aunz", ["/taxes"]]]);
    expect(r.refusals[0]?.reason).toBe("unsupported");
  });

  test("two O rows beside an S row: o-01 for the O rows, as well as o-11 and o-12", () => {
    const d = base();
    d.lines = [line("100.00", S10), line("50.00", O)];
    d.taxes = [
      { ...S10, base: "100.00", amount: "10.00" },
      { ...O, base: "30.00", amount: "0.00" },
      { ...O, base: "20.00", amount: "0.00" },
    ];
    d.totals = { lines: "150.00", net: "150.00", tax: "10.00", total: "160.00", due: "160.00" };
    // Each O row's base also fails aligned-ibrp-o-08-aunz, which toUbl already refused.
    const o = findings(refused(d, options)).filter(([rule]) => rule !== "aligned-ibrp-o-08-aunz");
    expect(o).toEqual([
      ["aligned-ibrp-o-01-aunz", ["/taxes/1", "/taxes/2"]],
      ["aligned-ibrp-o-11-aunz", ["/taxes/0"]],
      ["aligned-ibrp-o-12-aunz", ["/lines/0/tax"]],
    ]);
  });

  test("a document wholly in O with two O rows: o-01 only", () => {
    const d = base();
    d.lines = [line("50.00", O), line("30.00", O)];
    d.taxes = [
      { ...O, base: "50.00", amount: "0.00" },
      { ...O, base: "30.00", amount: "0.00" },
    ];
    d.totals = { lines: "80.00", net: "80.00", tax: "0.00", total: "80.00", due: "80.00" };
    // Each O row's base also fails aligned-ibrp-o-08-aunz, which toUbl already refused.
    const r = refused(d, options);
    const o01 = r.refusals.filter((x) => x.rule === "aligned-ibrp-o-01-aunz");
    expect(o01.map((x) => x.pointers)).toEqual([["/taxes/0", "/taxes/1"]]);
    expect(o01[0]?.message).toContain("2 O rows");
    expect(
      r.refusals
        .map((x) => x.rule)
        .filter((x) => x.startsWith("aligned-ibrp-o-") && x !== "aligned-ibrp-o-08-aunz"),
    ).toEqual(["aligned-ibrp-o-01-aunz"]);
  });

  test("a breakdown wholly in O beside a line in another category: o-12, no o-11", () => {
    const d = base();
    d.lines = [line("0.00", Z), line("50.00", O)];
    d.taxes = [{ ...O, base: "50.00", amount: "0.00" }];
    d.totals = { lines: "50.00", net: "50.00", tax: "0.00", total: "50.00", due: "50.00" };
    expect(findings(refused(d, options))).toEqual([["aligned-ibrp-o-12-aunz", ["/lines/0/tax"]]]);
  });

  test("an O subtotal kept as a fragment, beside an S line and S row: o-11 at the fragment, o-12", () => {
    const written = toUbl(vectorDoc("payment"), options);
    if (!written.ok) throw new Error("the payment vector converts");
    const subtotal =
      '<cac:TaxSubtotal><cbc:TaxableAmount currencyID="AUD">0.00</cbc:TaxableAmount>' +
      '<cbc:TaxAmount currencyID="AUD">0.00</cbc:TaxAmount><cac:TaxCategory><cbc:ID>O</cbc:ID>' +
      "<cac:TaxScheme><cbc:ID>GST</cbc:ID></cac:TaxScheme></cac:TaxCategory></cac:TaxSubtotal>";
    const xml = written.xml.replace(
      "<cac:LegalMonetaryTotal>",
      `<cac:TaxTotal><cbc:TaxAmount currencyID="AUD">0.00</cbc:TaxAmount>${subtotal}</cac:TaxTotal><cac:LegalMonetaryTotal>`,
    );
    const { document } = toJson(xml);
    expect(document.ext?.["org.peppol"]?.unmapped?.map((u) => u.path)).toEqual([
      "/Invoice/cac:TaxTotal[2]",
    ]);
    expect(findings(refused(document, options))).toEqual([
      ["aligned-ibrp-o-11-aunz", ["/taxes/0"]],
      ["aligned-ibrp-o-12-aunz", ["/lines/0/tax"]],
    ]);
    // A kept subtotal in S beside S rows, or one in a scheme other than GST, is not an O mix.
    const s = toJson(xml.replace("<cbc:ID>O</cbc:ID>", "<cbc:ID>S</cbc:ID>")).document;
    const rules = (d: BookkeeDocument) => {
      const r = toUbl(d, options);
      return r.ok ? [] : r.refusals.map((x) => x.rule);
    };
    expect(rules(s).filter((x) => x.startsWith("aligned-ibrp-o-"))).toEqual([]);
  });

  test("an O subtotal kept as a fragment counts as the O row for an O line: o-11 and o-12, not o-01", () => {
    const d = base();
    d.lines = [line("100.00", S10), line("50.00", O)];
    d.taxes = [{ ...S10, base: "100.00", amount: "10.00" }];
    d.totals = { lines: "150.00", net: "150.00", tax: "10.00", total: "160.00", due: "160.00" };
    d.ext = {
      ...d.ext,
      "org.peppol": {
        ...d.ext?.["org.peppol"],
        unmapped: [
          {
            path: "/Invoice/cac:TaxTotal[2]",
            xml:
              '<cac:TaxTotal xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2" xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">' +
              '<cbc:TaxAmount currencyID="AUD">0.00</cbc:TaxAmount><cac:TaxSubtotal><cbc:TaxableAmount currencyID="AUD">50.00</cbc:TaxableAmount>' +
              '<cbc:TaxAmount currencyID="AUD">0.00</cbc:TaxAmount><cac:TaxCategory><cbc:ID>O</cbc:ID>' +
              "<cac:TaxScheme><cbc:ID>GST</cbc:ID></cac:TaxScheme></cac:TaxCategory></cac:TaxSubtotal></cac:TaxTotal>",
          },
        ],
      },
    };
    // With the O row kept, the mix is o-11 and o-12, not o-01.
    expect(findings(refused(d, options))).toEqual([
      ["aligned-ibrp-o-11-aunz", ["/taxes/0"]],
      ["aligned-ibrp-o-12-aunz", ["/lines/0/tax"]],
    ]);
  });

  test("a kept tax total that can't be read is skipped here: placing it warns", () => {
    const d = base();
    d.ext = {
      ...d.ext,
      "org.peppol": {
        ...d.ext?.["org.peppol"],
        unmapped: [{ path: "/Invoice/cac:TaxTotal[2]", xml: "<cac:TaxTotal" }],
      },
    };
    const r = toUbl(d, options);
    expect(r.ok).toBe(true);
    expect(r.ok && r.report.warnings.map((w) => w.code)).toContain("W_UNMAPPED_NOT_PLACED");
  });

  test("a kept O fragment that is never written is not counted", () => {
    // A subtotal of a TaxTotal the output doesn't have, the other root, a line the document doesn't have.
    for (const path of [
      "/Invoice/cac:TaxTotal[3]/cac:TaxSubtotal[1]",
      "/CreditNote/cac:TaxTotal[2]",
      "/Invoice/cac:InvoiceLine[5]/cac:TaxTotal[1]",
    ]) {
      const xml = path.endsWith("TaxSubtotal[1]") ? oSubtotal("0.00") : oTaxTotal("0.00");
      const r = toUbl(keep(base(), { path, xml }), options);
      expect(r.ok).toBe(true);
      expect(r.ok && r.report.warnings.map((w) => w.code)).toContain("W_UNMAPPED_NOT_PLACED");
    }
  });

  test("a kept O tax total on a line: o-01, as the breakdown has no O row", () => {
    const d = keep(base(), {
      path: "/Invoice/cac:InvoiceLine[1]/cac:TaxTotal[1]",
      xml: oTaxTotal("0.00"),
    });
    expect(findings(refused(d, options))).toEqual([
      ["aligned-ibrp-o-01-aunz", ["/taxes", "/ext/org.peppol/unmapped/0"]],
    ]);
  });

  test("wholly in O, but two O rows as written: o-01", () => {
    const oLine = (net: string) => {
      const d = base();
      d.lines = [line(net, O)];
      d.totals = { lines: net, net, tax: "0.00", total: net, due: net };
      return d;
    };
    const cases: [string, BookkeeDocument, string[]][] = [];
    // Two printed O rows with the same base as the O line.
    for (const net of ["50.00", "0.00"]) {
      const d = oLine(net);
      d.taxes = [
        { ...O, base: net, amount: "0.00" },
        { ...O, base: net, amount: "0.00" },
      ];
      cases.push([`two printed rows at ${net}`, d, ["/taxes/0", "/taxes/1"]]);
    }
    // A derived O row and a kept O subtotal in the written TaxTotal.
    const derived = oLine("50.00");
    delete derived.taxes;
    keep(derived, { path: "/Invoice/cac:TaxTotal[1]/cac:TaxSubtotal[2]", xml: oSubtotal("50.00") });
    cases.push([
      "a derived row and a kept subtotal",
      derived,
      ["/taxes", "/ext/org.peppol/unmapped/0"],
    ]);
    // A printed O row and a kept TaxTotal holding an O subtotal.
    const printed = oLine("50.00");
    printed.taxes = [{ ...O, base: "50.00", amount: "0.00" }];
    keep(printed, { path: "/Invoice/cac:TaxTotal[2]", xml: oTaxTotal("50.00") });
    cases.push([
      "a printed row and a kept tax total",
      printed,
      ["/taxes/0", "/ext/org.peppol/unmapped/0"],
    ]);
    for (const [, d, pointers] of cases)
      expect(findings(refused(d, options))).toEqual([["aligned-ibrp-o-01-aunz", pointers]]);
  });

  test("a credit note mixing O is refused the same way", () => {
    const d = base("credit-note-two-references");
    d.lines = [...(d.lines ?? []), line("20.00", O)];
    d.taxes = [...(d.taxes ?? []), { ...O, base: "20.00", amount: "0.00" }];
    d.totals = { lines: "70.00", net: "70.00", tax: "5.00", total: "75.00", due: "75.00" };
    expect(findings(refused(d, options))).toEqual([
      ["aligned-ibrp-o-11-aunz", ["/taxes/0"]],
      ["aligned-ibrp-o-12-aunz", ["/lines/0/tax"]],
    ]);
  });

  test("a GST-inclusive invoice mixing O is refused the same way", () => {
    const d = base("gst-inclusive");
    const lines = d.lines ?? [];
    d.lines = lines.map((l, i) => (i === 2 ? { ...l, tax: O } : l));
    d.taxes = [
      ...(d.taxes ?? []).filter((t) => t.rate !== "free"),
      { ...O, base: "5.00", amount: "0.00" },
    ];
    expect(findings(refused(d, options))).toEqual([
      ["aligned-ibrp-o-11-aunz", ["/taxes/0"]],
      ["aligned-ibrp-o-12-aunz", ["/lines/0/tax"]],
      ["aligned-ibrp-o-12-aunz", ["/lines/1/tax"]],
    ]);
  });

  test("an O allowance beside an S line names the line", () => {
    const d = base();
    d.lines = [line("100.00", S10)];
    d.allowances_charges = [{ kind: "allowance", reason: "Rebate", amount: "5.00", tax: O }];
    delete d.taxes;
    d.totals = {
      lines: "100.00",
      allowances: "5.00",
      net: "95.00",
      tax: "10.00",
      total: "105.00",
      due: "105.00",
    };
    expect(findings(refused(d, options))).toEqual([
      ["aligned-ibrp-o-11-aunz", ["/taxes"]],
      ["aligned-ibrp-o-12-aunz", ["/lines/0/tax"]],
    ]);
  });

  test("the O findings are listed with the document's other refusals", () => {
    const d = threeS10AndOneO(true);
    d.totals = { ...d.totals, total: "390.00", due: "390.00" };
    const rules = refused(d, options).refusals.map((x) => x.rule);
    expect(rules).toContain("ibr-co-15");
    expect(rules).toContain("aligned-ibrp-o-11-aunz");
  });
});

describe.each(TARGETS)("documents without a mix are written as before, $target", (options) => {
  test("wholly in O", () => {
    const d = base();
    d.lines = [line("50.00", O), line("30.00", O)];
    d.allowances_charges = [{ kind: "charge", reason: "Freight", amount: "20.00", tax: O }];
    d.taxes = [{ ...O, base: "100.00", amount: "0.00" }];
    d.totals = {
      lines: "80.00",
      charges: "20.00",
      net: "100.00",
      tax: "0.00",
      total: "100.00",
      due: "100.00",
    };
    const out = ok(d, options);
    expect(out.xml).toMatch(/<cbc:ID>O<\/cbc:ID>\s*<cac:TaxScheme>/);
    expect(out.xml).not.toContain("<cbc:ID>S</cbc:ID>");
  });

  test("no O at all", () => {
    const d = base();
    d.lines = [line("100.00", S10), line("50.00", Z)];
    d.taxes = [
      { ...S10, base: "100.00", amount: "10.00" },
      { ...Z, base: "50.00", amount: "0.00" },
    ];
    d.totals = { lines: "150.00", net: "150.00", tax: "10.00", total: "160.00", due: "160.00" };
    const out = ok(d, options);
    expect(out.xml).toContain("<cbc:ID>S</cbc:ID>");
    expect(out.xml).toContain("<cbc:ID>Z</cbc:ID>");
  });
});
