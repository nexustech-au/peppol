/**
 * Category O (outside the scope of GST) mixed with another category: toUbl
 * refuses, because PINT A-NZ fails such a document (aligned-ibrp-o-11-aunz to
 * o-14-aunz). A document wholly in O, or with no O, is written as before.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { BookkeeDocument } from "../src/document";
import { type Refusal, type ToUblOptions, type ToUblResult, toUbl } from "../src/to-ubl";
import { VECTORS } from "./helpers";

const S10 = { category: "GST", rate: "standard", percent: "10" } as const;
const Z = { category: "GST", rate: "free", percent: "0" } as const;
const O = { category: "GST", rate: "out_of_scope" } as const;

function base(): BookkeeDocument {
  const d = JSON.parse(readFileSync(new URL("converter/payment.json", VECTORS), "utf8"))
    .document as BookkeeDocument;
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

  test("a breakdown wholly in O beside a line in another category: o-12, no o-11", () => {
    const d = base();
    d.lines = [line("0.00", Z), line("50.00", O)];
    d.taxes = [{ ...O, base: "50.00", amount: "0.00" }];
    d.totals = { lines: "50.00", net: "50.00", tax: "0.00", total: "50.00", due: "50.00" };
    expect(findings(refused(d, options))).toEqual([["aligned-ibrp-o-12-aunz", ["/lines/0/tax"]]]);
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
