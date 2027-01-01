/**
 * toUbl: Bookkee JSON 0.3 → UBL, send-strict.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { checkArithmetic } from "../src/arithmetic";
import type {
  AllowanceCharge,
  BookkeeDocument,
  Line,
  Party,
  PaymentMeans,
  TaxCode,
  Totals,
} from "../src/document";
import {
  isIgnorableFailure,
  type Refusal,
  type ToUblOptions,
  type ToUblResult,
  toUbl,
} from "../src/to-ubl";
import { bestMs, growth, toJson, VECTORS } from "./helpers";

interface Vector {
  document: BookkeeDocument;
  options: ToUblOptions;
}

function vector(name: string): Vector {
  return JSON.parse(readFileSync(new URL(`converter/${name}.json`, VECTORS), "utf8"));
}

const TARGET: ToUblOptions = { target: "pint-aunz@1.1.4" };

/** A valid document from a vector, changed by `change`. */
function doc(name: string, change: (d: BookkeeDocument) => void = () => {}): BookkeeDocument {
  const d = structuredClone(vector(name).document);
  change(d);
  return d;
}

function ok(document: BookkeeDocument, options: ToUblOptions = TARGET): ToUblResult {
  const result = toUbl(document, options);
  if (!result.ok) throw new Error(JSON.stringify(result.refusals, null, 2));
  return result;
}

function refused(document: BookkeeDocument, options: ToUblOptions = TARGET): Refusal {
  const result = toUbl(document, options);
  if (result.ok) throw new Error("expected a refusal");
  return result;
}

/** Delete a key the types require, as a document given directly can leave out. */
const drop = (value: unknown, key: string) => {
  delete (value as Record<string, unknown>)[key];
};

const rules = (r: Refusal) => r.refusals.map((x) => `${x.rule}:${x.reason}`);
/** Each refusal's rule, reason and pointers. */
const refusalsOf = (r: Refusal) => r.refusals.map((x) => [x.rule, x.reason, x.pointers]);
/** Each derived term's pointer and value, for one business term. */
const derivedOf = (r: ToUblResult, ibt: string) =>
  r.report.derived.filter((x) => x.ibt === ibt).map((x) => `${x.pointer}=${x.value}`);
const valuesOf = (r: ToUblResult, ibt: string) =>
  r.report.derived.filter((x) => x.ibt === ibt).map((x) => x.value);
const amountOf = (r: ToUblResult, element: string) =>
  new RegExp(`<cbc:${element} currencyID="AUD">([^<]+)<`).exec(r.xml)?.[1];
/** Each tax breakdown row written, as "base/amount". */
const rowsOf = (r: ToUblResult) =>
  [...r.xml.matchAll(/<cac:TaxSubtotal>[\s\S]*?<\/cac:TaxSubtotal>/g)].map((m) => {
    const [, base] = /TaxableAmount[^>]*>([^<]+)</.exec(m[0]) ?? [];
    const [, amount] = /TaxAmount[^>]*>([^<]+)</.exec(m[0]) ?? [];
    const [, id] = /<cac:TaxCategory>\s*<cbc:ID>([^<]+)</.exec(m[0]) ?? [];
    return `${id} ${base}/${amount}`;
  });

// --- Hand-built documents ---------------------------------------------------------
/** The tax codes the hand-built documents use: 0 S10, 1 S15, 2 Z, 3 E, 4 G, 5 O. */
const CODES: readonly TaxCode[] = [
  { id: "S10", name: "GST on income", category: "GST", rate: "standard", percent: "10" },
  { id: "S15", category: "GST", rate: "standard", percent: "15" },
  { id: "Z", category: "GST", rate: "free", percent: "0" },
  { id: "E", category: "GST", rate: "input_taxed", percent: "0" },
  { id: "G", category: "GST", rate: "export", percent: "0" },
  { id: "O", category: "GST", rate: "out_of_scope" },
];
/** An item's figures: its net or total, its GST if given, and its code (S10 by default). */
type Figures = { net?: string; gst?: string; total?: string; code?: string };
const taxOf = ({ gst, code = "S10" }: Figures) =>
  gst === undefined ? { code } : { code, amount: gst };
const lineOf = (f: Figures, k = 0): Line => ({
  name: `Item ${k + 1}`,
  ...(f.net === undefined ? {} : { net: f.net }),
  ...(f.total === undefined ? {} : { total: f.total }),
  tax: taxOf(f),
});
const acOf = (kind: AllowanceCharge["kind"], f: Figures): AllowanceCharge => ({
  kind,
  reason: kind === "charge" ? "Freight" : "Discount",
  ...(f.net === undefined ? {} : { amount: f.net }),
  ...(f.total === undefined ? {} : { total: f.total }),
  tax: taxOf(f),
});
const T = (net: string, tax: string, total: string): Totals => ({ net, tax, total });
/** The payment vector with these lines and totals, the codes above and no rows. */
const figuresDoc = (
  figures: Figures[],
  totals: Partial<Totals>,
  change: (d: BookkeeDocument) => void = () => {},
) =>
  doc("payment", (d) => {
    d.tax_codes = structuredClone(CODES) as TaxCode[];
    d.lines = figures.map(lineOf);
    delete d.taxes;
    delete d.allowances_charges;
    d.totals = totals as Totals;
    change(d);
  });

describe("options", () => {
  test("the target defaults to the latest, 1.1.4; 1.1.3 is written when asked for", () => {
    const d = doc("payment");
    expect(ok(d).report.target).toBe("pint-aunz@1.1.4");
    expect(ok(d, {}).report.target).toBe("pint-aunz@1.1.4");
    expect(JSON.stringify(toUbl(d))).toBe(JSON.stringify(toUbl(d, { target: "pint-aunz@1.1.4" })));
    expect(ok(d, { target: "pint-aunz@1.1.3" }).report.target).toBe("pint-aunz@1.1.3");
  });

  test("an unknown target throws", () => {
    expect(() => toUbl(doc("payment"), { target: "pint-aunz@2" as never })).toThrow(RangeError);
  });

  test("is pure: the same input gives the same output, and the input is not changed", () => {
    const d = doc("gst-inclusive");
    const before = JSON.stringify(d);
    expect(JSON.stringify(toUbl(d, TARGET))).toBe(JSON.stringify(toUbl(d, TARGET)));
    expect(JSON.stringify(d)).toBe(before);
  });
});

describe("the version and the tax codes", () => {
  test("only bookkee 0.3 is read: any other version, or none, is the only refusal", () => {
    // Nothing else is read: a document with no number and no lines is refused
    // for its version alone.
    const at = (version: unknown) =>
      refusalsOf(
        refused(
          doc("multi-rate", (d) => {
            if (version === undefined) drop(d, "bookkee");
            else (d as { bookkee: unknown }).bookkee = version;
            drop(d, "number");
            d.lines = [];
            drop(d, "tax_codes");
          }),
        ),
      );
    expect(at(undefined)).toEqual([["bookkee", "missing_term", ["/bookkee"]]]);
    for (const version of ["0.2", "0.4", "", "0.3.0"])
      expect(at(version)).toEqual([["bookkee", "unsupported", ["/bookkee"]]]);
    // A version that isn't a string is outside the types, refused once.
    expect(at(0.3)).toEqual([["bookkee", "invalid_value", ["/bookkee"]]]);
    const r = refused(doc("refusal-version"));
    expect(r.refusals[0]?.message).toBe(
      "The document is version 0.2: this converter reads 0.3 only",
    );
  });

  test("every tax code fault is refused at the code, under tax_codes, and nothing for its items", () => {
    const at = (change: (codes: TaxCode[]) => void) =>
      refusalsOf(refused(doc("multi-rate", (d) => change(d.tax_codes))));
    // multi-rate's codes: 0 S10, 1 Z, 2 E; one line and one row each.
    // No list, or an empty one.
    expect(refusalsOf(refused(doc("multi-rate", (d) => drop(d, "tax_codes"))))).toEqual([
      ["tax_codes", "missing_term", ["/tax_codes"]],
    ]);
    expect(at((c) => c.splice(0))).toEqual([["tax_codes", "missing_term", ["/tax_codes"]]]);
    // A duplicate id: at it and at the first. Neither is used.
    expect(at((c) => c.push({ id: "Z", category: "GST", rate: "free" }))).toEqual([
      ["tax_codes", "invalid_value", ["/tax_codes/3/id", "/tax_codes/1/id"]],
    ]);
    // No category; GST with no rate; GST with a PINT category; other with none.
    expect(at((c) => drop(c[1], "category"))).toEqual([
      ["tax_codes", "missing_term", ["/tax_codes/1/category"]],
    ]);
    expect(at((c) => drop(c[1], "rate"))).toEqual([
      ["tax_codes", "missing_term", ["/tax_codes/1/rate"]],
    ]);
    expect(at((c) => Object.assign(c[1] as TaxCode, { pint_category: "Z" }))).toEqual([
      ["tax_codes", "invalid_value", ["/tax_codes/1/pint_category"]],
    ]);
    expect(at((c) => (c[1] = { id: "Z", category: "other" }))).toEqual([
      ["tax_codes", "missing_term", ["/tax_codes/1/pint_category"]],
    ]);
    // Two faults in one code are each refused.
    expect(at((c) => (c[0] = { id: "S10", category: "GST", pint_category: "S" }))).toEqual([
      ["tax_codes", "missing_term", ["/tax_codes/0/rate"]],
      ["tax_codes", "invalid_value", ["/tax_codes/0/pint_category"]],
    ]);
    // Every code faulty: one refusal each, and none for the lines or rows.
    expect(
      at((c) => {
        for (const code of c) drop(code, "category");
      }),
    ).toEqual([0, 1, 2].map((k) => ["tax_codes", "missing_term", [`/tax_codes/${k}/category`]]));
    const message = refused(doc("multi-rate", (d) => d.tax_codes.push({ ...CODES[2] } as never)));
    expect(message.refusals[0]?.message).toBe(
      "Tax code 4's id Z is tax code 2's too: each id is unique",
    );
  });

  test("a code of category other is written with its PINT category", () => {
    const out = ok(
      doc("multi-rate", (d) => {
        d.tax_codes[1] = { id: "Z", name: "Basic food", category: "other", pint_category: "Z" };
      }),
    );
    expect(rowsOf(out)).toEqual(["S 100.00/10.00", "Z 25.00/0.00", "E 40.00/0.00"]);
    // An other code's percent: S needs one.
    const s = ok(
      doc("payment", (d) => {
        d.tax_codes = [{ id: "S10", category: "other", pint_category: "S", percent: "10" }];
      }),
    );
    expect(s.xml).toMatch(/<cac:ClassifiedTaxCategory>\s*<cbc:ID>S<\/cbc:ID>\s*<cbc:Percent>10</);
  });

  test("an item or row whose code names no entry is refused under its category term", () => {
    expect(
      refusalsOf(
        refused(doc("multi-rate", (d) => (((d.lines as Line[])[2] as Line).tax.code = "ITX"))),
      ),
    ).toEqual([["ibt-151", "invalid_value", ["/lines/2/tax/code"]]]);
    const acs = refused(
      doc("allowances-charges", (d) => {
        for (const ac of d.allowances_charges ?? []) if (ac.tax) ac.tax.code = "X";
      }),
    );
    expect(refusalsOf(acs)).toEqual([
      ["ibt-095", "invalid_value", ["/allowances_charges/0/tax/code"]],
      ["ibt-102", "invalid_value", ["/allowances_charges/1/tax/code"]],
    ]);
    expect(acs.refusals[1]?.message).toBe("Document charge 2's tax code X is not in tax_codes");
    expect(
      refusalsOf(
        refused(doc("multi-rate", (d) => ((d.taxes?.[1] as { code: string }).code = "X"))),
      ),
    ).toEqual([["ibt-118", "invalid_value", ["/taxes/1/code"]]]);
    // A code with no id may be the one any item or row names: no reference
    // is refused, and nothing for the items and rows.
    expect(refusalsOf(refused(doc("multi-rate", (d) => drop(d.tax_codes[1], "id"))))).toEqual([
      ["tax_codes", "missing_term", ["/tax_codes/1/id"]],
    ]);
    // The vector: a duplicate and an unknown code, each refused once.
    expect(refusalsOf(refused(doc("refusal-tax-codes")))).toEqual([
      ["tax_codes", "invalid_value", ["/tax_codes/3/id", "/tax_codes/1/id"]],
      ["ibt-151", "invalid_value", ["/lines/2/tax/code"]],
    ]);
  });

  test("a line, allowance or charge with no tax at all is missing its category", () => {
    expect(refusalsOf(refused(doc("multi-rate", (d) => drop(d.lines?.[0], "tax"))))).toEqual([
      ["aligned-ibrp-050-aunz", "missing_tax_category", ["/lines/0/tax"]],
    ]);
    const acs = refused(
      doc("allowances-charges", (d) => {
        for (const ac of d.allowances_charges ?? []) delete ac.tax;
      }),
    );
    expect(refusalsOf(acs)).toEqual([
      ["aligned-ibrp-032-aunz", "missing_tax_category", ["/allowances_charges/0/tax"]],
      ["aligned-ibrp-037-aunz", "missing_tax_category", ["/allowances_charges/1/tax"]],
    ]);
    expect(acs.refusals.map((x) => x.message)).toEqual([
      "Document allowance 1 has no tax code (ibt-095)",
      "Document charge 2 has no tax code (ibt-102)",
    ]);
  });

  test("the per-rate rules run for each item and row, at the code's percent, once", () => {
    // Two lines, an allowance and a charge on a code: each rule once.
    const on = (code: TaxCode, gst = "0.00") =>
      figuresDoc(
        [
          { net: "100.00", gst, code: "X" },
          { net: "50.00", gst, code: "X" },
        ],
        {},
        (d) => {
          d.tax_codes = [code];
          d.allowances_charges = [
            acOf("allowance", { net: "10.00", gst, code: "X" }),
            acOf("charge", { net: "20.00", gst, code: "X" }),
          ];
          d.totals = T("160.00", "0.00", "160.00");
        },
      );
    // A standard rate of 0: s-05 (lines), -06 (allowances), -07 (charges).
    expect(
      refusalsOf(refused(on({ id: "X", category: "GST", rate: "standard", percent: "0" }))),
    ).toEqual(
      ["05", "06", "07"].map((n) => [
        `aligned-ibrp-s-${n}-aunz`,
        "invalid_value",
        ["/tax_codes/0/percent"],
      ]),
    );
    // Z, E and G have a rate of 0. The row added at 5% with no GST fails 051
    // as written, at the items it came from.
    for (const [rate, c] of [
      ["free", "z"],
      ["input_taxed", "e"],
      ["export", "g"],
    ] as const)
      expect(refusalsOf(refused(on({ id: "X", category: "GST", rate, percent: "5" })))).toEqual([
        ...["05", "06", "07"].map((n) => [
          `aligned-ibrp-${c}-${n}-aunz`,
          "invalid_value",
          ["/tax_codes/0/percent"],
        ]),
        [
          "aligned-ibrp-051-aunz",
          "arithmetic",
          ["/lines/0", "/lines/1", "/allowances_charges/0", "/allowances_charges/1"],
        ],
      ]);
    // O has none: a rate given is refused at the item's rate term, ibt-152
    // (lines), ibt-096 (allowances) and ibt-103 (charges).
    expect(
      refusalsOf(refused(on({ id: "X", category: "GST", rate: "out_of_scope", percent: "10" }))),
    ).toEqual(
      ["ibt-152", "ibt-096", "ibt-103"].map((ibt) => [
        ibt,
        "invalid_value",
        ["/tax_codes/0/percent"],
      ]),
    );
    // A standard rate with no percent: s-05, s-06 and s-07, naming ibt-152,
    // ibt-096 and ibt-103.
    const none = refused(on({ id: "X", category: "GST", rate: "standard" }));
    expect(refusalsOf(none)).toEqual([
      ["aligned-ibrp-s-05-aunz", "missing_term", ["/tax_codes/0/percent"]],
      ["aligned-ibrp-s-06-aunz", "missing_term", ["/tax_codes/0/percent"]],
      ["aligned-ibrp-s-07-aunz", "missing_term", ["/tax_codes/0/percent"]],
      // No printed row: the row added for its items has no rate either.
      ["aligned-ibrp-048-aunz", "missing_term", ["/tax_codes/0/percent"]],
    ]);
    expect(none.refusals.map((x) => /\((ibt-\d+)\)/.exec(x.message)?.[1])).toEqual([
      "ibt-152",
      "ibt-096",
      "ibt-103",
      "ibt-119",
    ]);
    // A printed row on such a code: aligned-ibrp-048-aunz, at the code too.
    const row = refused(
      doc("payment", (d) => {
        drop(d.tax_codes[0], "percent");
      }),
    );
    expect(refusalsOf(row)).toContainEqual([
      "aligned-ibrp-048-aunz",
      "missing_term",
      ["/tax_codes/0/percent"],
    ]);
    // A printed Z row whose code has a rate: ibt-119, at the code.
    const zRow = refused(
      doc("multi-rate", (d) => {
        (d.tax_codes[1] as TaxCode).percent = "5";
      }),
    );
    expect(refusalsOf(zRow)).toEqual([
      ["aligned-ibrp-z-05-aunz", "invalid_value", ["/tax_codes/1/percent"]],
      ["ibt-119", "invalid_value", ["/tax_codes/1/percent"]],
      ["aligned-ibrp-051-aunz", "arithmetic", ["/taxes/1/amount", "/taxes/1/base"]],
    ]);
  });

  test("a rate of 0 for Z, E and G, and O's left-out rate, are recorded at the code, once", () => {
    for (const rate of ["free", "input_taxed", "export"] as const) {
      const out = ok(
        figuresDoc(
          [
            { net: "100.00", gst: "0.00", code: "X" },
            { net: "50.00", gst: "0.00", code: "X" },
          ],
          T("140.00", "0.00", "140.00"),
          (d) => {
            d.tax_codes = [{ id: "X", category: "GST", rate }];
            d.allowances_charges = [
              acOf("allowance", { net: "30.00", gst: "0.00", code: "X" }),
              acOf("charge", { net: "20.00", gst: "0.00", code: "X" }),
            ];
          },
        ),
      );
      expect(
        out.report.derived.filter((x) => x.value === "0").map((x) => [x.ibt, x.pointer]),
      ).toEqual([
        ["ibt-152", "/tax_codes/0/percent"],
        ["ibt-096", "/tax_codes/0/percent"],
        ["ibt-103", "/tax_codes/0/percent"],
      ]);
      expect(out.xml).toContain("<cbc:Percent>0</cbc:Percent>");
    }
    // A printed Z, E or G row whose code has no percent is written at 0 too
    // (aligned-ibrp-048-aunz needs a row's rate).
    for (const rate of ["free", "input_taxed", "export"] as const) {
      const out = ok(
        figuresDoc([{ net: "90.00", gst: "0.00", code: "X" }], T("90.00", "0.00", "90.00"), (d) => {
          d.tax_codes = [{ id: "X", category: "GST", rate }];
          d.taxes = [{ code: "X", base: "90.00", amount: "0.00" }];
        }),
      );
      expect(derivedOf(out, "ibt-119")).toEqual(["/tax_codes/0/percent=0"]);
      const row = /<cac:TaxSubtotal>[\s\S]*?<\/cac:TaxSubtotal>/.exec(out.xml)?.[0] ?? "";
      expect(row).toContain("<cbc:Percent>0</cbc:Percent>");
    }
    // O: a rate of 0 is left out, on the lines, allowances, charges and rows.
    const o = ok(
      doc("out-of-scope-only", (d) => {
        (d.tax_codes[0] as TaxCode).percent = "0";
        d.lines?.push({ ...(d.lines[0] as Line), id: "2" });
        d.allowances_charges = [acOf("charge", { net: "20.00", gst: "0.00", code: "O" })];
        d.taxes = [{ code: "O", base: "380.00", amount: "0.00" }];
        d.totals = { lines: "360.00", charges: "20.00", ...T("380.00", "0.00", "380.00") };
      }),
    );
    expect(o.report.derived.filter((x) => x.value === "").map((x) => [x.ibt, x.pointer])).toEqual([
      ["ibt-152", "/tax_codes/0/percent"],
      ["ibt-103", "/tax_codes/0/percent"],
      ["ibt-119", "/tax_codes/0/percent"],
    ]);
    expect(o.xml).not.toContain("<cbc:Percent>");
  });
});

describe("refusals: every reason at once, no partial output", () => {
  test("GST-exclusive totals are tested exactly, as the validator does: a cent off is refused", () => {
    // payment: lines 179.90, net 179.90, GST 17.99, total 197.89, due 197.89.
    const withTotals = (totals: Record<string, string>) =>
      doc("payment", (d) => (d.totals = { ...d.totals, ...totals } as Totals));
    const cases = [
      // A total 0.01 off net + GST.
      [
        { total: "197.90", due: "197.90" },
        "ibr-co-15",
        "/totals/total is 197.90; the formula gives 197.89",
      ],
      // A net 0.01 off the lines (total and due follow it).
      [
        { net: "179.89", total: "197.88", due: "197.88" },
        "ibr-co-13",
        "/totals/net is 179.89; the formula gives 179.90",
      ],
      [
        { net: "179.92", total: "197.91", due: "197.91" },
        "ibr-co-13",
        "/totals/net is 179.92; the formula gives 179.90",
      ],
      // An amount due 0.01 under the total.
      [{ due: "197.88" }, "ibr-co-16", "/totals/due is 197.88; the formula gives 197.89"],
      // A GST total 0.01 off the rows.
      [
        { tax: "18.00", total: "197.90", due: "197.90" },
        "ibr-co-14",
        "/totals/tax is 18.00; the formula gives 17.99",
      ],
    ] as const;
    for (const [totals, rule, message] of cases) {
      const r = refused(withTotals(totals));
      expect(rules(r)).toEqual([`${rule}:arithmetic`]);
      expect(r.refusals[0]?.message).toBe(message);
    }
    // ibr-co-10: the lines total a cent off the line nets.
    expect(rules(refused(withTotals({ lines: "179.91" })))[0]).toBe("ibr-co-10:arithmetic");
    // The figures as printed still convert.
    expect(ok(withTotals({})).xml).toContain(">197.89</cbc:PayableAmount>");
  });

  test("a line given by its total at a rate of -100% is refused as at any other rate below zero", () => {
    // Its GST-inclusive share divides by 100 + rate: at -100% there is none
    // to work out, and the rate is refused (s-05) as -99% is.
    const at = (percent: string) =>
      doc("multi-rate", (d) => {
        d.tax_codes = [{ id: "S10", category: "GST", rate: "standard", percent }];
        d.lines = [{ id: "1", name: "X", unit_code: "EA", total: "110.00", tax: { code: "S10" } }];
        d.totals = T("100.00", "10.00", "110.00");
      });
    for (const target of ["pint-aunz@1.1.3", "pint-aunz@1.1.4"] as const) {
      const minus99 = refusalsOf(refused(at("-99"), { target }));
      expect(minus99).toContainEqual([
        "aligned-ibrp-s-05-aunz",
        "invalid_value",
        ["/tax_codes/0/percent"],
      ]);
      for (const percent of ["-100", "-100.00"])
        expect(refusalsOf(refused(at(percent), { target }))).toEqual(minus99);
    }
  });

  test("a printed row's GST that 051 and s-09 pass is still its items' sum (ibt-117)", () => {
    // minimal-r-line-nets-sum: two S10 lines, 180.00/18.00 and 120.00/12.00.
    // 051 and s-09 compare the GST's absolute value with round(base × rate)
    // / 100, within 1.00, so neither fires on a negated GST, nor on one
    // exactly 1.00 off: the row is refused as off its items, at both targets.
    const withRow = (net: string, base: string, amount: string, totals: Totals) =>
      doc("minimal-r-line-nets-sum", (d) => {
        (d.lines?.[0] as Line).net = net;
        d.taxes = [{ code: "S10", base, amount }];
        d.totals = totals;
      });
    const negated = withRow("180.00", "300.00", "-30.00", T("300.00", "-30.00", "270.00"));
    const oneOff = withRow("180.04", "300.04", "29.00", T("300.04", "29.00", "329.04"));
    const valid = withRow("180.04", "300.04", "30.00", T("300.04", "30.00", "330.04"));
    for (const target of ["pint-aunz@1.1.3", "pint-aunz@1.1.4"] as const) {
      for (const shape of [negated, oneOff])
        expect(refusalsOf(refused(shape, { target }))).toEqual([
          ["ibt-117", "arithmetic", ["/taxes/0/amount", "/lines/0", "/lines/1"]],
        ]);
      const written = ok(valid, { target });
      expect(written.report.warnings).toEqual([]);
      expect(amountOf(written, "TaxAmount")).toBe("30.00");
    }
  });

  test("a printed row is its items' sums exactly: its base (ibt-116) and its GST (ibt-117)", () => {
    // multi-rate rows: 0 S10 100.00/10.00 (line 0), 1 Z 25.00/0.00 (line 1), 2 E 40.00/0.00 (line 2).
    const withRow = (k: number, row: object, totals: object = {}) =>
      refused(
        doc("multi-rate", (d) => {
          Object.assign(d.taxes?.[k] as object, row);
          d.totals = { ...d.totals, ...totals } as Totals;
        }),
      );
    // An S base within 1.00 of its items' sum passes aligned-ibrp-s-08-aunz:
    // ibt-116 at the row and its items.
    for (const base of ["100.01", "100.50"])
      expect(refusalsOf(withRow(0, { base }))).toEqual([
        ["ibt-116", "arithmetic", ["/taxes/0/base", "/lines/0"]],
      ]);
    // A Z or E base a cent off fails the exact -08 rule, which alone is named.
    expect(refusalsOf(withRow(1, { base: "25.01" }))).toEqual([
      ["aligned-ibrp-z-08-aunz", "arithmetic", ["/taxes/1/base", "/lines"]],
    ]);
    expect(refusalsOf(withRow(2, { base: "39.99" }))).toEqual([
      ["aligned-ibrp-e-08-aunz", "arithmetic", ["/taxes/2/base", "/lines"]],
    ]);
    expect(withRow(0, { base: "100.01" }).refusals[0]?.message).toBe(
      "Tax breakdown 1's taxable amount is 100.01; the nets of the items at 10%, less allowances and plus charges, sum to 100.00",
    );
    // An O row too: aligned-ibrp-o-08-aunz is exact.
    expect(
      refusalsOf(
        refused(
          doc("out-of-scope-only", (d) => ((d.taxes?.[0] as { base: string }).base = "180.50")),
        ),
      ),
    ).toEqual([["aligned-ibrp-o-08-aunz", "arithmetic", ["/taxes/0/base", "/lines"]]]);
    // An S row's GST is within 0.01 an item of its items' GST: a cent off
    // its one item passes, two cents is refused under ibt-117, where 051 and
    // s-09 pass. A Z, E, G or O row's GST is zero exactly (the -09 rules),
    // which alone are named, and 051 holds a row within 1.00 of base × rate.
    ok(
      doc("multi-rate", (d) => {
        (d.taxes?.[0] as { amount: string }).amount = "10.01";
        d.totals = { ...d.totals, tax: "10.01", total: "175.01", due: "175.01" } as Totals;
      }),
    );
    expect(
      refusalsOf(withRow(0, { amount: "10.02" }, { tax: "10.02", total: "175.02", due: "175.02" })),
    ).toEqual([["ibt-117", "arithmetic", ["/taxes/0/amount", "/lines/0"]]]);
    const z = withRow(1, { amount: "0.01" }, { tax: "10.01", total: "175.01", due: "175.01" });
    expect(refusalsOf(z)).toEqual([["aligned-ibrp-z-09-aunz", "arithmetic", ["/taxes/1/amount"]]]);
    expect(z.refusals[0]?.message).toBe("/taxes/1/amount is 0.01; the formula gives 0.00");
    expect(
      refused(
        doc("multi-rate", (d) => {
          (d.taxes?.[0] as { amount: string }).amount = "10.02";
          d.totals = { ...d.totals, tax: "10.02", total: "175.02", due: "175.02" } as Totals;
        }),
      ).refusals[0]?.message,
    ).toBe(
      "Tax breakdown 1's GST is 10.02; the GST of the items at 10%, less allowances and plus charges, sums to 10.00, more than 0.01 an item away (1 item)",
    );
    // 0.50 rounds to 1 in XPath, so 051 fires too; 0.49 doesn't.
    expect(
      rules(withRow(2, { amount: "0.50" }, { tax: "10.50", total: "175.50", due: "175.50" })),
    ).toEqual(["aligned-ibrp-e-09-aunz:arithmetic", "aligned-ibrp-051-aunz:arithmetic"]);
    expect(
      rules(withRow(2, { amount: "0.49" }, { tax: "10.49", total: "175.49", due: "175.49" })),
    ).toEqual(["aligned-ibrp-e-09-aunz:arithmetic"]);
    // A group of several items points at each.
    const group = refused(
      doc("allowances-charges", (d) => ((d.taxes?.[0] as { base: string }).base = "160.01")),
    );
    expect(refusalsOf(group)).toEqual([
      [
        "ibt-116",
        "arithmetic",
        ["/taxes/0/base", "/lines/0", "/lines/1", "/allowances_charges/0", "/allowances_charges/1"],
      ],
    ]);
  });

  test("a rate with items and no printed row gets one, after the printed rows", () => {
    // multi-rate with its Z row left out: Z is added at /taxes/2.
    const out = ok(doc("multi-rate", (d) => d.taxes?.splice(1, 1)));
    expect(rowsOf(out)).toEqual(["S 100.00/10.00", "E 40.00/0.00", "Z 25.00/0.00"]);
    expect(
      out.report.derived
        .filter((x) => x.pointer?.startsWith("/taxes/"))
        .map((x) => `${x.ibt} ${x.pointer}=${x.value}`),
    ).toEqual([
      "ibt-118 /taxes/2/code=Z",
      "ibt-116 /taxes/2/base=25.00",
      "ibt-117 /taxes/2/amount=0.00",
    ]);
    expect(out.paths["/Invoice/cac:TaxTotal[1]/cac:TaxSubtotal[3]/cbc:TaxableAmount[1]"]).toBe(
      "/taxes/2/base",
    );
    // With no rows printed: one a rate, in the order first seen, each the
    // signed sum of its items' nets (an allowance comes off), and its GST
    // that × its rate.
    const all = ok(
      figuresDoc(
        [
          { net: "10.05", gst: "1.01" },
          { net: "10.05", gst: "1.51", code: "S15" },
          { net: "5.00", gst: "0.00", code: "Z" },
          { net: "2.00", gst: "0.20" },
        ],
        { lines: "27.10", charges: "1.00", allowances: "3.00", ...T("25.10", "2.52", "27.62") },
        (d) => {
          d.allowances_charges = [
            acOf("charge", { net: "1.00", gst: "0.10" }),
            acOf("allowance", { net: "3.00", gst: "0.30", code: "S10" }),
          ];
        },
      ),
    );
    // 10%: 10.05 + 2.00 + 1.00 − 3.00, and its GST 10.05 × 10%, rounded.
    expect(rowsOf(all)).toEqual(["S 10.05/1.01", "S 10.05/1.51", "Z 5.00/0.00"]);
    expect(derivedOf(all, "ibt-118")).toEqual([
      "/taxes/0/code=S10",
      "/taxes/1/code=S15",
      "/taxes/2/code=Z",
    ]);
    expect(derivedOf(all, "ibt-116")).toEqual([
      "/taxes/0/base=10.05",
      "/taxes/1/base=10.05",
      "/taxes/2/base=5.00",
    ]);
    expect(derivedOf(all, "ibt-117")).toEqual([
      "/taxes/0/amount=1.01",
      "/taxes/1/amount=1.51",
      "/taxes/2/amount=0.00",
    ]);
    // Two codes at one rate: a row each, written as one, their sum, under the first.
    const shared = ok(
      figuresDoc(
        [
          { net: "100.00", gst: "10.00" },
          { net: "50.00", gst: "5.00", code: "GST" },
        ],
        T("150.00", "15.00", "165.00"),
        (d) => {
          d.tax_codes.push({ id: "GST", category: "GST", rate: "standard", percent: "10.0" });
        },
      ),
    );
    expect(rowsOf(shared)).toEqual(["S 150.00/15.00"]);
    expect(derivedOf(shared, "ibt-118")).toEqual(["/taxes/0/code=S10", "/taxes/1/code=GST"]);
    expect(derivedOf(shared, "ibt-116")).toEqual([
      "/taxes/0/base=100.00",
      "/taxes/1/base=50.00",
      "/taxes/0/base=150.00",
    ]);
    // An added row's GST is its base × rate, rounded: its items' GST may
    // differ from it by 0.01 an item, and the GST total is the row's.
    const many = Array.from({ length: 150 }, () => ({ net: "1.00", gst: "0.11" }));
    expect(rowsOf(ok(figuresDoc(many, T("150.00", "15.00", "165.00"))))).toEqual([
      "S 150.00/15.00",
    ]);
    // The GST total is the only code's row within 0.01 an item, but PINT's
    // 051 and s-09 hold a row within 1.00 of base × rate: past that, they
    // fire, at the items.
    expect(rules(refused(figuresDoc(many, T("150.00", "16.50", "166.50"))))).toEqual([
      "aligned-ibrp-051-aunz:arithmetic",
      "aligned-ibrp-s-09-aunz:arithmetic",
    ]);
    expect(rowsOf(ok(figuresDoc(many, T("150.00", "16.00", "166.00"))))).toEqual([
      "S 150.00/16.00",
    ]);
    // Past 0.01 an item, it is refused at the items it came from: two nets
    // of 0.05, each GST 0.02 (within 0.01 of its 0.005, rounded to 0.01),
    // and the row's round(0.10 × 10%), 0.01.
    const two = [
      { net: "0.05", gst: "0.02" },
      { net: "0.05", gst: "0.02" },
    ];
    const drift = refused(figuresDoc(two, T("0.10", "0.01", "0.11")));
    expect(refusalsOf(drift)).toEqual([["ibt-117", "arithmetic", ["/lines/0", "/lines/1"]]]);
    expect(drift.refusals[0]?.message).toBe(
      "The tax breakdown row added for tax code S10 at 10%: its GST is 0.01, the GST total; the GST of its items, less allowances and plus charges, sums to 0.04, more than 0.01 an item away (2 items)",
    );
    // An item refused already: only its refusal.
    expect(
      rules(
        refused(
          figuresDoc(
            [
              { net: "0.05", gst: "0.03" },
              { net: "0.05", gst: "0.02" },
            ],
            T("0.10", "0.01", "0.11"),
          ),
        ),
      ),
    ).toEqual(["ibt-152:arithmetic"]);
  });

  test("one code with GST and no printed row: its row's GST is the GST total less the other rows", () => {
    const sums = (out: ToUblResult) =>
      out.report.derived
        .filter((x) => x.ibt === "ibt-117")
        .map((x) => [x.pointer, x.value, x.from ?? []]);
    // 0.05 × 10% is 0.005: each item's GST, and the row's, rounds to 0.01,
    // and a GST total of 0.00, 0.01 or 0.02 is within 0.01 an item of it.
    for (const tax of ["0.00", "0.01", "0.02"])
      expect(
        sums(ok(figuresDoc([{ net: "0.05" }], T("0.05", tax, (0.05 + Number(tax)).toFixed(2))))),
      ).toEqual([["/taxes/0/amount", tax, ["/totals/tax"]]]);
    // Line GSTs printed and summed, as an invoice with no breakdown does:
    // 3 × 10.01 + 5.60 is 35.63; 356.10 × 10% is 35.61.
    const printed = ok(
      figuresDoc(
        [
          { net: "100.05", gst: "10.01" },
          { net: "100.05", gst: "10.01" },
          { net: "100.05", gst: "10.01" },
          { net: "55.95", gst: "5.60" },
        ],
        T("356.10", "35.63", "391.73"),
      ),
    );
    expect(rowsOf(printed)).toEqual(["S 356.10/35.63"]);
    expect(printed.report.derived.find((x) => x.ibt === "ibt-117")?.reason).toBe(
      "The only code with GST and no printed row: the GST total, within 0.01 an item of its taxable amount × its rate at 10%",
    );
    // A credit: −100.05 × 10% is −10.005, −10.01 an item; the row's −20.01.
    expect(
      rowsOf(
        ok(figuresDoc([{ net: "-100.05" }, { net: "-100.05" }], T("-200.10", "-20.02", "-220.12"))),
      ),
    ).toEqual(["S -200.10/-20.02"]);
    // The Z, E, G and O rows beside it are 0.00; an allowance and a charge
    // count as items of the code.
    const beside = ok(
      figuresDoc(
        [{ net: "0.05" }, { net: "5.00", code: "Z" }],
        { charges: "0.05", allowances: "0.05", ...T("5.05", "0.03", "5.08") },
        (d) => {
          d.allowances_charges = [
            acOf("charge", { net: "0.05" }),
            acOf("allowance", { net: "0.05" }),
          ];
        },
      ),
    );
    expect(rowsOf(beside)).toEqual(["S 0.05/0.03", "Z 5.00/0.00"]);
    // Past 0.01 an item: refused at the GST total and the code's items.
    const off = refused(figuresDoc([{ net: "0.05" }, { net: "0.05" }], T("0.10", "0.05", "0.15")));
    expect(refusalsOf(off)).toEqual([
      ["ibt-117", "arithmetic", ["/totals/tax", "/lines/0", "/lines/1"]],
    ]);
    expect(off.refusals[0]?.message).toBe(
      "The GST total is 0.05, and tax code S10 the only one with GST and no printed row: its taxable amount 0.10 × 10% is 0.01, more than 0.01 an item away (2 items)",
    );
    expect(
      rules(
        refused(
          figuresDoc([{ net: "-100.05" }, { net: "-100.05" }], T("-200.10", "-20.04", "-220.14")),
        ),
      ),
    ).toEqual(["ibt-117:arithmetic"]);
    // The items' GST is checked against the row's, now the GST total.
    const items = refused(
      figuresDoc(
        [
          { net: "0.05", gst: "0.00" },
          { net: "0.05", gst: "0.00" },
        ],
        T("0.10", "0.03", "0.13"),
      ),
    );
    expect(refusalsOf(items)).toEqual([["ibt-117", "arithmetic", ["/lines/0", "/lines/1"]]]);
    expect(items.refusals[0]?.message).toContain("its GST is 0.03, the GST total;");
    // Two codes, even at one rate, or two rates: each row is base × rate.
    const two = (code: string, tax: string) =>
      figuresDoc(
        [{ net: "0.05" }, { net: "0.05", code }],
        T("0.10", tax, (0.1 + Number(tax)).toFixed(2)),
        (d) => {
          d.tax_codes.push({ id: "S10b", category: "GST", rate: "standard", percent: "10" });
        },
      );
    // At one rate, a row each (0.05 × 10% is 0.01), written as one.
    expect(rules(refused(two("S10b", "0.01")))).toEqual(["ibr-co-14:arithmetic"]);
    expect(rowsOf(ok(two("S10b", "0.02")))).toEqual(["S 0.10/0.02"]);
    expect(rowsOf(ok(two("S15", "0.02")))).toEqual(["S 0.05/0.01", "S 0.05/0.01"]);
    // A printed row for that code: unchanged, its GST is its own.
    expect(
      rules(
        refused(
          figuresDoc([{ net: "0.05" }, { net: "0.05" }], T("0.10", "0.02", "0.12"), (d) => {
            d.taxes = [{ code: "S10", base: "0.10", amount: "0.01" }];
          }),
        ),
      ),
    ).toEqual(["ibr-co-14:arithmetic"]);
    // Other rows printed, and that code's not: the GST total less them.
    const zPrinted = ok(
      figuresDoc(
        [{ net: "0.05" }, { net: "0.05" }, { net: "5.00", code: "Z" }],
        T("5.10", "0.02", "5.12"),
        (d) => {
          d.taxes = [{ code: "Z", base: "5.00", amount: "0.00" }];
        },
      ),
    );
    expect(rowsOf(zPrinted)).toEqual(["Z 5.00/0.00", "S 0.10/0.02"]);
    expect(zPrinted.report.derived.find((x) => x.pointer === "/taxes/1/amount")).toEqual({
      ibt: "ibt-117",
      value: "0.02",
      reason:
        "The only code with GST and no printed row: the GST total less the printed rows, within 0.01 an item of its taxable amount × its rate at 10%",
      pointer: "/taxes/1/amount",
      from: ["/totals/tax", "/taxes/0/amount"],
    });
    // A printed S15 row, and S10's missing: 0.17 less 0.15 is S10's 0.02.
    const s15 = (tax: string) =>
      figuresDoc(
        [{ net: "0.05" }, { net: "0.05" }, { net: "1.00", code: "S15" }],
        T("1.10", tax, (1.1 + Number(tax)).toFixed(2)),
        (d) => {
          d.taxes = [{ code: "S15", base: "1.00", amount: "0.15" }];
        },
      );
    expect(rowsOf(ok(s15("0.17")))).toEqual(["S 1.00/0.15", "S 0.10/0.02"]);
    const s15Off = refused(s15("0.20"));
    expect(refusalsOf(s15Off)).toEqual([
      ["ibt-117", "arithmetic", ["/totals/tax", "/taxes/0/amount", "/lines/0", "/lines/1"]],
    ]);
    expect(s15Off.refusals[0]?.message).toBe(
      "The GST total is 0.20, 0.05 less the printed rows, and tax code S10 the only one with GST and no printed row: its taxable amount 0.10 × 10% is 0.01, more than 0.01 an item away (2 items)",
    );
    // Two codes with GST and no printed row: each is base × rate.
    expect(
      rules(
        refused(
          figuresDoc(
            [{ net: "0.05" }, { net: "0.05", code: "S15" }, { net: "1.00", code: "Z" }],
            T("1.10", "0.03", "1.13"),
            (d) => {
              d.taxes = [{ code: "Z", base: "1.00", amount: "0.00" }];
            },
          ),
        ),
      ),
    ).toEqual(["ibr-co-14:arithmetic"]);
  });

  test("an item's and a row's GST in a currency of 3 decimals (BHD)", () => {
    const bhd = (figures: Figures[], totals: Totals) =>
      figuresDoc(figures, totals, (d) => {
        d.currency = "BHD";
      });
    // 1.005 × 10% is 0.1005: 0.101 to 3 decimals.
    const one = ok(bhd([{ net: "1.005" }], T("1.005", "0.101", "1.106")));
    expect(derivedOf(one, "tax.amount")).toEqual(["/lines/0/tax/amount=0.101"]);
    expect(one.report.derived.find((x) => x.ibt === "tax.amount")?.reason).toBe(
      "The net × 10%, rounded half away from zero to 3 decimals",
    );
    // 1.106 × 10 ÷ 110 is 0.10054…: 0.101, and the net 1.005.
    expect(
      derivedOf(ok(bhd([{ total: "1.106" }], T("1.005", "0.101", "1.106"))), "ibt-131"),
    ).toEqual(["/lines/0/net=1.005"]);
    expect(
      rowsOf(ok(bhd([{ net: "1.005" }, { net: "1.005" }], T("2.010", "0.201", "2.211")))),
    ).toEqual(["S 2.010/0.201"]);
    // The allowance is one minor unit, 0.001, not 0.01: an item's GST of
    // 0.102 passes beside its 0.101, and 0.103 doesn't.
    ok(bhd([{ net: "1.005", gst: "0.102" }], T("1.005", "0.101", "1.106")));
    const item = refused(bhd([{ net: "1.005", gst: "0.103" }], T("1.005", "0.101", "1.106")));
    expect(refusalsOf(item)).toEqual([["ibt-152", "arithmetic", ["/lines/0/tax/amount"]]]);
    expect(item.refusals[0]?.message).toBe(
      "Line 1's GST is 0.103; its net 1.005 × 10% is 0.101, more than 0.001 away",
    );
    // The only code's row: the GST total within 0.001 an item of 0.201.
    expect(
      rowsOf(ok(bhd([{ net: "1.005" }, { net: "1.005" }], T("2.010", "0.203", "2.213")))),
    ).toEqual(["S 2.010/0.203"]);
    const row = refused(bhd([{ net: "1.005" }, { net: "1.005" }], T("2.010", "0.204", "2.214")));
    expect(refusalsOf(row)).toEqual([
      ["ibt-117", "arithmetic", ["/totals/tax", "/lines/0", "/lines/1"]],
    ]);
    expect(row.refusals[0]?.message).toContain("more than 0.001 an item away (2 items)");
    // A printed row: within 0.001 an item of its items' GST, 0.101.
    const printed = (amount: string, tax: string, total: string) =>
      figuresDoc([{ net: "1.005" }], T("1.005", tax, total), (d) => {
        d.currency = "BHD";
        d.taxes = [{ code: "S10", base: "1.005", amount }];
      });
    ok(printed("0.102", "0.102", "1.107"));
    expect(rules(refused(printed("0.103", "0.103", "1.108")))).toEqual(["ibt-117:arithmetic"]);
  });

  test("the category rules: an S row with no S item, two rows in Z, E, G or O", () => {
    // Every printed row in S with no S item: s-01 at the rows.
    const s = refused(
      figuresDoc(
        [{ net: "100.00", gst: "0.00", code: "Z" }],
        T("100.00", "0.00", "100.00"),
        (d) => {
          d.taxes = [
            { code: "S10", base: "0.00", amount: "0.00" },
            { code: "Z", base: "100.00", amount: "0.00" },
          ];
        },
      ),
    );
    // s-08 too, which tests an S row against the S items.
    expect(refusalsOf(s)).toEqual([
      ["aligned-ibrp-s-01-aunz", "invalid_value", ["/taxes/0"]],
      ["aligned-ibrp-s-08-aunz", "arithmetic", ["/taxes/0/base", "/lines"]],
    ]);
    // Two printed rows in Z: z-01 at both. Each row's base is its items' sum,
    // so z-08 passes; together they are twice it (ibt-116).
    for (const [code, c] of [
      ["Z", "z"],
      ["E", "e"],
      ["G", "g"],
      ["O", "o"],
    ] as const) {
      const two = refused(
        figuresDoc([{ net: "25.00", gst: "0.00", code }], T("25.00", "0.00", "25.00"), (d) => {
          d.taxes = [
            { code, base: "25.00", amount: "0.00" },
            { code, base: "25.00", amount: "0.00" },
          ];
        }),
      );
      expect(refusalsOf(two)).toEqual([
        [`aligned-ibrp-${c}-01-aunz`, "invalid_value", ["/taxes/0", "/taxes/1"]],
        ["ibt-116", "arithmetic", ["/taxes/0/base", "/taxes/1/base", "/lines/0"]],
      ]);
      expect(two.refusals[1]?.message).toBe(
        `The rows' taxable amounts sum to 50.00; the nets of the items${c === "o" ? "" : " at 0%"}, less allowances and plus charges, sum to 25.00`,
      );
    }
    // A category with items and no printed row is never refused: its row is added.
    expect(rowsOf(ok(doc("multi-rate", (d) => d.taxes?.splice(0, 1))))).toEqual([
      "Z 25.00/0.00",
      "E 40.00/0.00",
      "S 100.00/10.00",
    ]);
  });

  test("ibr-co-14 runs only when every item's rate has a row", () => {
    // The 15% item gives only its GST: it is refused, has no row, and the
    // GST total isn't tested against the rows.
    const r = refused(
      figuresDoc(
        [
          { net: "100.00", gst: "10.00" },
          { gst: "15.00", code: "S15" },
        ],
        T("200.00", "99.00", "299.00"),
        (d) => {
          d.taxes = [{ code: "S10", base: "100.00", amount: "10.00" }];
        },
      ),
    );
    expect(refusalsOf(r)).toEqual([
      ["ibt-131", "missing_term", ["/lines/1/net", "/lines/1/total"]],
    ]);
    // With its row printed, it is.
    const printed = refused(
      figuresDoc(
        [
          { net: "100.00", gst: "10.00" },
          { gst: "15.00", code: "S15" },
        ],
        T("200.00", "99.00", "299.00"),
        (d) => {
          d.taxes = [
            { code: "S10", base: "100.00", amount: "10.00" },
            { code: "S15", base: "100.00", amount: "15.00" },
          ];
        },
      ),
    );
    expect(rules(printed)).toEqual(["ibt-131:missing_term", "ibr-co-14:arithmetic"]);
    // With every item's figures, against the added rows: at the GST total and the items.
    const added = refused(
      figuresDoc(
        [
          { net: "100.00", gst: "10.00" },
          { net: "50.00", gst: "7.50", code: "S15" },
        ],
        T("150.00", "17.00", "167.00"),
      ),
    );
    expect(refusalsOf(added)).toEqual([
      ["ibr-co-14", "arithmetic", ["/totals/tax", "/lines/0", "/lines/1"]],
    ]);
  });

  test("documents that are not PINT billing", () => {
    // Only the four types: an order or a delivery docket is no type at all.
    for (const type of ["purchase_order", "delivery_docket", "Invoice"])
      expect(
        refusalsOf(refused(doc("payment", (d) => ((d as { type: string }).type = type)))),
      ).toEqual([["ibt-003", "invalid_value", ["/type"]]]);
    expect(
      rules(refused(doc("payment", (d) => (d.ext = { "org.peppol": { selfBilling: true } })))),
    ).toEqual(["ibt-024:unsupported"]);
    // No type code: ibr-004 fires, naming ibt-003.
    const noCode = refused(doc("payment", (d) => (d.type = "other")));
    expect(refusalsOf(noCode)).toEqual([["ibr-004", "missing_term", ["/type_code"]]]);
    expect(noCode.refusals[0]?.message).toBe(
      "The type code of a document of type other (ibt-003) is missing and can't be derived",
    );
    // A type code for any other type: refused, as it applies only to other.
    for (const type of ["invoice", "credit_note", "debit_note"] as const) {
      const r = refused(
        doc("payment", (d) => {
          d.type = type;
          d.type_code = "380";
        }),
      );
      expect(refusalsOf(r)).toEqual([["ibt-003", "invalid_value", ["/type_code"]]]);
      expect(r.refusals[0]?.message).toBe(
        `type_code (ibt-003) applies only to type "other": this document's type, ${type}, gives its code`,
      );
    }
    // The 0.2 place for it was removed.
    expect(
      refusalsOf(
        refused(
          doc("payment", (d) => {
            d.type = "other";
            d.type_code = "386";
            d.ext = { "org.peppol": { typeCode: "386" } as never };
          }),
        ),
      ),
    ).toEqual([["ibt-003", "invalid_value", ["/ext/org.peppol/typeCode"]]]);
  });

  test("type codes ibr-cl-01 rejects are refused: self-billed ones as unsupported", () => {
    const withCode = (typeCode: string) =>
      doc("payment", (x) => {
        x.type = "other";
        x.type_code = typeCode;
      });
    // Self-billed invoice, credit note and debit note: received only.
    for (const code of ["389", "261", "527"]) {
      const r = refused(withCode(code));
      // The validator fires ibr-cl-01 on the code.
      expect(rules(r)).toEqual(["ibr-cl-01:unsupported"]);
      expect(r.refusals[0]?.pointers).toEqual(["/type_code"]);
    }
    // A self-billed document flagged as such is refused once, as ibt-024.
    const flagged = withCode("389");
    flagged.ext = { "org.peppol": { selfBilling: true } };
    expect(rules(refused(flagged))).toEqual(["ibt-024:unsupported"]);
    // Outer XML whitespace is trimmed to match the code, as PINT reads it, and
    // the code is written as given; any other space is part of the code.
    expect(ok(withCode(" 381 ")).xml).toContain("<cbc:CreditNoteTypeCode> 381 <");
    expect(ok(withCode("\t380\n")).xml).toContain("<cbc:InvoiceTypeCode>\t380\n<");
    for (const code of ["380\u00a0", "\u2009381"])
      expect(rules(refused(withCode(code)))).toEqual(["ibr-cl-01:invalid_value"]);
    // Not a PINT A-NZ type code: an unknown code, a blank one, two codes.
    for (const code of ["999", " ", "80 82"]) {
      expect(rules(refused(withCode(code)))).toEqual(["ibr-cl-01:invalid_value"]);
    }
    // "" is no code given: the type code is missing.
    expect(rules(refused(withCode("")))).toEqual(["ibr-004:missing_term"]);
    // Every allowed code converts, on the root it belongs to.
    for (const code of "71 80 82 84 102 218 219 331 380 382 383 386 388 393 395 480 553 575 623 780 817 870 875 876 877".split(
      " ",
    )) {
      expect(ok(withCode(code)).xml).toContain(`<cbc:InvoiceTypeCode>${code}<`);
    }
    for (const code of ["81", "83", "381", "396", "532"]) {
      expect(ok(withCode(code)).xml).toContain(`<cbc:CreditNoteTypeCode>${code}<`);
    }
  });

  test("an 'other' document keeps its type code; a credit-note code makes a CreditNote", () => {
    const d = doc("payment", (x) => {
      x.type = "other";
      x.type_code = "396";
    });
    const out = ok(d);
    expect(out.xml).toContain("<CreditNote ");
    expect(out.xml).toContain("<cbc:CreditNoteTypeCode>396</cbc:CreditNoteTypeCode>");
    expect(ok(doc("payment", (x) => (x.type = "debit_note"))).xml).toContain(
      "<cbc:InvoiceTypeCode>383<",
    );
  });

  test("missing header terms", () => {
    const r = refused(
      doc("payment", (d) => {
        drop(d, "number");
        delete d.issue_date;
        delete d.currency;
        delete d.supplier?.name;
        delete d.supplier?.address?.country;
        delete d.buyer?.name;
        delete d.buyer?.address?.country;
      }),
    );
    expect(refusalsOf(r)).toEqual([
      ["ibt-001", "missing_term", ["/number"]],
      ["ibt-002", "missing_term", ["/issue_date"]],
      ["ibt-005", "missing_term", ["/currency"]],
      ["ibr-006", "missing_term", ["/supplier/name"]],
      ["ibr-007", "buyer_name_missing", ["/buyer/name"]],
      ["ibr-009", "missing_term", ["/supplier/address/country"]],
      ["ibr-011", "missing_term", ["/buyer/address/country"]],
    ]);
    for (const x of r.refusals) expect(x.kind).toBe("structural");
    // ibr-006 fires, naming ibt-027.
    expect(r.refusals[3]?.message).toBe(
      "The seller name (ibt-027) is missing and can't be derived",
    );
    // The vector: an invoice with no number.
    expect(refusalsOf(refused(doc("refusal-no-number")))).toEqual([
      ["ibt-001", "missing_term", ["/number"]],
    ]);
  });

  test("a buyer reference or a purchase order reference (aligned-ibrp-003); n/a is written as given", () => {
    expect(refusalsOf(refused(doc("refusal-no-references")))).toEqual([
      [
        "aligned-ibrp-003",
        "missing_term",
        ["/references/buyer_reference", "/references/purchase_order"],
      ],
    ]);
    expect(refusalsOf(refused(doc("multi-rate", (d) => (d.references = {}))))).toEqual([
      [
        "aligned-ibrp-003",
        "missing_term",
        ["/references/buyer_reference", "/references/purchase_order"],
      ],
    ]);
    const na = ok(doc("multi-rate", (d) => (d.references = { buyer_reference: "n/a" })));
    expect(na.xml).toContain("<cbc:BuyerReference>n/a</cbc:BuyerReference>");
    expect(na.xml).not.toContain("OrderReference");
    expect(na.report.derived.map((x) => x.ibt)).not.toContain("ibt-010");
    const po = ok(doc("multi-rate"));
    expect(po.xml).not.toContain("BuyerReference");
    expect(po.xml).toContain("<cbc:ID>PO-7781</cbc:ID>");
  });

  test("an invoice with an amount due gives a due date or terms (aligned-ibrp-061)", () => {
    const noTerms = refused(doc("refusal-no-terms"));
    expect(refusalsOf(noTerms)).toEqual([
      ["aligned-ibrp-061", "missing_term", ["/due_date", "/payment/terms"]],
    ]);
    expect(noTerms.refusals[0]?.message).toBe(
      "The amount due is 175.00, with no due date (ibt-009) and no payment terms (ibt-020): give one",
    );
    // Either one is enough, and no terms are invented.
    const terms = ok(doc("refusal-no-terms", (d) => (d.payment = { terms: "7 days" })));
    expect(terms.xml).toContain("<cbc:Note>7 days</cbc:Note>");
    const due = ok(doc("refusal-no-terms", (d) => (d.due_date = "2026-12-28")));
    expect(due.xml).not.toContain("PaymentTerms");
    expect(due.xml).not.toContain("n/a");
    // Nothing due: none needed.
    const paid = ok(
      doc(
        "refusal-no-terms",
        (d) => (d.totals = { ...(d.totals as Totals), paid: "175.00", due: "0.00" }),
      ),
    );
    expect(paid.xml).not.toContain("PaymentTerms");
    // A derived amount due counts as one.
    expect(rules(refused(doc("refusal-no-terms", (d) => delete d.totals?.due)))).toEqual([
      "aligned-ibrp-061:missing_term",
    ]);
    // Not on a credit note.
    const cn = ok(
      doc("credit-note-two-references", (d) => {
        delete d.payment;
        delete d.due_date;
      }),
    );
    expect(cn.xml).not.toContain("PaymentTerms");
  });

  test("missing line terms", () => {
    const r = refused(
      doc("allowances-charges", (d) => {
        const line = d.lines?.[1] as Line;
        delete line.quantity;
        delete line.net;
        delete line.unit_price;
        delete line.description;
        drop(line, "name");
        delete line.tax.amount;
        delete line.allowances_charges?.[0]?.amount;
      }),
    );
    expect(refusalsOf(r)).toEqual([
      ["ibr-025", "missing_term", ["/lines/1/name"]],
      ["ibt-136", "missing_term", ["/lines/1/allowances_charges/0/amount"]],
      ["ibt-131", "missing_term", ["/lines/1/net", "/lines/1/total"]],
    ]);
    // The description is never the name.
    const described = refused(doc("payment", (d) => drop(d.lines?.[0], "name")));
    expect(refusalsOf(described)).toEqual([["ibr-025", "missing_term", ["/lines/0/name"]]]);
  });

  test("the totals' net, GST and total are given; the sums of the items are added", () => {
    expect(refusalsOf(refused(doc("refusal-totals-missing")))).toEqual([
      ["ibr-013", "missing_term", ["/totals/net"]],
      ["ibt-110", "missing_term", ["/totals/tax"]],
      ["ibr-014", "missing_term", ["/totals/total"]],
    ]);
    // Each alone: ibr-013 and ibr-014 fire for the net and total, naming
    // their terms; the GST total has no rule of its own.
    for (const [key, rule, ibt] of [
      ["net", "ibr-013", "ibt-109"],
      ["tax", "ibt-110", "ibt-110"],
      ["total", "ibr-014", "ibt-112"],
    ] as const) {
      const r = refused(doc("payment", (d) => drop(d.totals, key)));
      expect(refusalsOf(r)).toEqual([[rule, "missing_term", [`/totals/${key}`]]]);
      expect(r.refusals[0]?.message).toContain(`(${ibt}) is missing`);
    }
    // The sums of the lines, allowances and charges, and the amount due, are
    // added when absent, as exact sums.
    const out = ok(
      doc("allowances-charges", (d) => {
        d.totals = T("160.00", "16.00", "176.00");
      }),
    );
    expect([
      derivedOf(out, "ibt-106"),
      derivedOf(out, "ibt-107"),
      derivedOf(out, "ibt-108"),
      derivedOf(out, "ibt-115"),
    ]).toEqual([
      ["/totals/lines=155.00"],
      ["/totals/allowances=10.00"],
      ["/totals/charges=15.00"],
      ["/totals/due=176.00"],
    ]);
    expect(amountOf(out, "AllowanceTotalAmount")).toBe("10.00");
    // An allowance given by its total and GST counts at its net.
    const fromTotal = ok(
      doc("allowances-charges", (d) => {
        const ac = d.allowances_charges?.[0] as AllowanceCharge;
        delete ac.amount;
        delete ac.base;
        delete ac.percent;
        ac.total = "11.00";
        d.totals = T("160.00", "16.00", "176.00");
      }),
    );
    expect(derivedOf(fromTotal, "ibt-107")).toEqual(["/totals/allowances=10.00"]);
    expect(derivedOf(fromTotal, "ibt-092")).toEqual(["/allowances_charges/0/amount=10.00"]);
    // The amount due is the total less the paid amount, plus rounding.
    const due = ok(
      doc(
        "payment",
        (d) => (d.totals = { ...T("179.90", "17.99", "197.89"), paid: "100.00", rounding: "0.01" }),
      ),
    );
    expect(derivedOf(due, "ibt-115")).toEqual(["/totals/due=97.90"]);
    // A printed amount due is never rewritten.
    expect(
      refusalsOf(refused(doc("payment", (d) => ((d.totals as Totals).due = "197.00")))),
    ).toEqual([["ibr-co-16", "arithmetic", ["/totals/due", "/totals/total"]]]);
    // An added sum that isn't the net's is refused at the items it came from.
    const off = refused(
      doc("allowances-charges", (d) => (d.totals = T("161.00", "16.00", "177.00"))),
    );
    expect(refusalsOf(off)).toEqual([["ibr-co-13", "arithmetic", ["/totals/net", "/lines"]]]);
  });

  test("no lines, and tax breakdowns without terms", () => {
    const r = refused(
      doc("payment", (d) => {
        d.lines = [];
        d.taxes = [{ code: "S10" } as never];
      }),
    );
    // No line is made from the totals; the breakdown rows still need their terms.
    expect(refusalsOf(r)).toEqual([
      ["ibg-25", "missing_term", ["/lines"]],
      ["ibt-116", "missing_term", ["/taxes/0/base"]],
      ["ibt-117", "missing_term", ["/taxes/0/amount"]],
      ["aligned-ibrp-s-01-aunz", "invalid_value", ["/taxes/0"]],
    ]);
  });

  test("values that aren't decimals, and characters XML can't hold", () => {
    const r = refused(
      doc("allowances-charges", (d) => {
        (d.totals as unknown as Record<string, string>).due = "1,000.00";
        (d.tax_codes[0] as TaxCode).percent = "ten";
        (d.lines?.[0] as Line).quantity = "2 boxes";
        (d.allowances_charges?.[0] as AllowanceCharge).percent = "10%";
        d.notes = ["bell \u0007"];
      }),
    );
    expect(refusalsOf(r)).toEqual([
      ["xml-char", "invalid_value", ["/notes/0"]],
      ["decimal", "not_a_decimal", ["/totals/due"]],
      ["decimal", "not_a_decimal", ["/tax_codes/0/percent"]],
      ["decimal", "not_a_decimal", ["/allowances_charges/0/percent"]],
      ["decimal", "not_a_decimal", ["/lines/0/quantity"]],
    ]);
  });

  test("a decimal in another xs:decimal form is refused: JSON has one form", () => {
    // An optional minus, digits with no leading zero, and an optional fraction.
    for (const form of ["+1", ".5", "10.", "0100", "-.5", "00.5", " 1", "1 "])
      for (const [pointer, set] of [
        ["/totals/due", (d: BookkeeDocument) => ((d.totals as { due?: string }).due = form)],
        [
          "/tax_codes/0/percent",
          (d: BookkeeDocument) => ((d.tax_codes[0] as TaxCode).percent = form),
        ],
        ["/lines/0/quantity", (d: BookkeeDocument) => ((d.lines?.[0] as Line).quantity = form)],
        ["/lines/0/net", (d: BookkeeDocument) => ((d.lines?.[0] as Line).net = form)],
        ["/lines/0/unit_price", (d: BookkeeDocument) => ((d.lines?.[0] as Line).unit_price = form)],
        [
          "/taxes/0/base",
          (d: BookkeeDocument) => (((d.taxes ?? [])[0] as { base: string }).base = form),
        ],
      ] as const)
        expect({ form, pointer, refusals: refusalsOf(refused(doc("payment", set))) }).toEqual({
          form,
          pointer,
          refusals: [["decimal", "not_a_decimal", [pointer]]],
        });
    expect(
      refused(doc("payment", (d) => ((d.totals as { due?: string }).due = "+1"))).refusals[0]
        ?.message,
    ).toBe(
      "+1 is not a decimal in the JSON form: an optional minus, digits with no leading zero, and an optional fraction",
    );
  });

  test("each item figure is a decimal string with the currency's decimals, or it is refused", () => {
    const S = { code: "S10" };
    const oneLine = (line: object) =>
      figuresDoc([], T("100.00", "10.00", "110.00"), (d) => {
        d.lines = [{ name: "Item", quantity: "1", ...line } as never];
      });
    const charged = (ac: object) =>
      figuresDoc(
        [{ net: "100.00", gst: "10.00" }],
        { charges: "10.00", ...T("110.00", "11.00", "121.00") },
        (d) => {
          d.allowances_charges = [{ kind: "charge", reason: "Freight", ...ac } as never];
        },
      );
    const cases: [BookkeeDocument, string, string][] = [
      [
        oneLine({ total: "abc", tax: { ...S, amount: "10.00" } }),
        "/lines/0/total",
        "not_a_decimal",
      ],
      [oneLine({ net: "100.00", total: "abc", tax: S }), "/lines/0/total", "not_a_decimal"],
      [
        oneLine({ net: "100.00", tax: { ...S, amount: "abc" } }),
        "/lines/0/tax/amount",
        "not_a_decimal",
      ],
      [
        oneLine({ net: "100.00", tax: { ...S, amount: "10.001" } }),
        "/lines/0/tax/amount",
        "too_many_decimals",
      ],
      [oneLine({ net: "100.00", total: "110.005", tax: S }), "/lines/0/total", "too_many_decimals"],
      // A number, not a string: refused, never an exception.
      [oneLine({ net: "100.00", total: 110, tax: S }), "/lines/0/total", "not_a_decimal"],
      [
        oneLine({ net: "100.00", tax: { ...S, amount: 10 } }),
        "/lines/0/tax/amount",
        "not_a_decimal",
      ],
      [oneLine({ net: 100, tax: { ...S, amount: "10.00" } }), "/lines/0/net", "not_a_decimal"],
      [
        charged({ total: "abc", tax: { ...S, amount: "1.00" } }),
        "/allowances_charges/0/total",
        "not_a_decimal",
      ],
      [
        charged({ amount: "10.00", tax: { ...S, amount: "1.005" } }),
        "/allowances_charges/0/tax/amount",
        "too_many_decimals",
      ],
      [
        charged({ total: 11, tax: { ...S, amount: "1.00" } }),
        "/allowances_charges/0/total",
        "not_a_decimal",
      ],
      [
        charged({ amount: "10.001", tax: { ...S, amount: "1.00" } }),
        "/allowances_charges/0/amount",
        "too_many_decimals",
      ],
    ];
    for (const [document, pointer, reason] of cases) {
      const r = refused(document);
      expect(r.refusals.map((x) => [x.reason as string, x.pointers])).toEqual([
        [reason, [pointer]],
      ]);
    }
  });

  test("a figure that isn't a decimal hides no other refusal", () => {
    // The amount due is tested against the printed total all the same.
    expect(
      rules(
        refused(
          figuresDoc(
            [
              { net: "100.005", gst: "10.00" },
              { net: "100.00", gst: "10.00" },
            ],
            { ...T("200.00", "20.00", "220.00"), due: "5.00" },
          ),
        ),
      ),
    ).toEqual(["aligned-ibrp-005:too_many_decimals", "ibr-co-16:arithmetic"]);
    // ... but not when a figure it uses is the bad one.
    expect(
      rules(
        refused(
          figuresDoc([{ net: "100.00", gst: "10.00" }], {
            ...T("100.00", "10.00", "110.00"),
            paid: "x",
            due: "10.00",
          }),
        ),
      ),
    ).toEqual(["decimal:not_a_decimal"]);
    // Another line's rate, and its own checks, are still tested.
    const r = refused(
      figuresDoc(
        [
          { net: "100.00", gst: "10.00" },
          { net: "100.00", gst: "0.00", code: "Z10" },
          { net: "100.00", gst: "12.00" },
        ],
        T("300.00", "22.00", "322.00"),
        (d) => {
          (d.lines?.[0] as Line).unit_price = "1.2x";
          (d.lines?.[0] as Line).quantity = "1";
          d.tax_codes.push({ id: "Z10", category: "GST", rate: "free", percent: "10" });
        },
      ),
    );
    expect(refusalsOf(r)).toEqual([
      ["decimal", "not_a_decimal", ["/lines/0/unit_price"]],
      ["aligned-ibrp-z-05-aunz", "invalid_value", ["/tax_codes/6/percent"]],
      ["ibt-152", "arithmetic", ["/lines/2/tax/amount"]],
      // The S row added from lines 0 and 2 is 200.00 × 10%, 20.00, and the
      // GST total 22.00, more than 0.01 an item from it. Line 0's price
      // isn't read by it.
      ["ibt-117", "arithmetic", ["/totals/tax", "/lines/0", "/lines/2"]],
      // The Z row added at 10% with no GST.
      ["aligned-ibrp-051-aunz", "arithmetic", ["/lines/1"]],
    ]);
  });

  test("a row's checks read its items' net and GST, not their price or description", () => {
    // A printed row's sum checks read its items' net and GST, not their price
    // or description.
    const rowOff = (change: (line: Record<string, unknown>) => void) =>
      refusalsOf(
        refused(
          doc("payment", (d) => {
            change(d.lines?.[0] as unknown as Record<string, unknown>);
            (d.taxes?.[0] as { amount: string }).amount = "18.99";
            d.totals = { ...(d.totals as Totals), tax: "18.99", total: "198.89", due: "198.89" };
          }),
        ),
      );
    const ibt117 = ["ibt-117", "arithmetic", ["/taxes/0/amount", "/lines/0"]];
    expect(rowOff(() => {})).toEqual([ibt117]);
    expect(rowOff((line) => (line.unit_price = "1.2x"))).toEqual([
      ["decimal", "not_a_decimal", ["/lines/0/unit_price"]],
      ibt117,
    ]);
    expect(rowOff((line) => (line.description = 5))).toEqual([
      ["ibt-154", "invalid_value", ["/lines/0/description"]],
      ibt117,
    ]);
  });

  test("amounts have the decimals PINT A-NZ allows at the target, never rounded", () => {
    // PINT A-NZ allows two decimals in JPY, as in any currency but a few.
    for (const target of ["pint-aunz@1.1.3", "pint-aunz@1.1.4"] as const)
      ok(
        doc("payment", (d) => (d.currency = "JPY")),
        { target },
      );
    // Three in BHD at 1.1.4; two in every currency at 1.1.3.
    const bhd = (): BookkeeDocument => {
      const d = JSON.parse(
        JSON.stringify(doc("payment")).replace(/"(-?\d+\.\d\d)"/g, '"$10"'),
      ) as BookkeeDocument;
      d.currency = "BHD";
      return d;
    };
    ok(bhd(), { target: "pint-aunz@1.1.4" });
    const r = refused(bhd(), { target: "pint-aunz@1.1.3" });
    expect(r.refusals.length).toBeGreaterThan(0);
    expect(r.refusals.every((x) => x.reason === "too_many_decimals")).toBe(true);
    // Four in CLF at 1.1.4, and one more is refused; in AUD, three is one too many.
    const at = (currency: string, add: string) => {
      const d = JSON.parse(
        JSON.stringify(doc("payment")).replace(/"(-?\d+\.\d\d)"/g, `"$1${add}"`),
      ) as BookkeeDocument;
      d.currency = currency;
      return d;
    };
    ok(at("CLF", "00"), { target: "pint-aunz@1.1.4" });
    for (const [currency, add] of [
      ["CLF", "000"],
      ["BHD", "00"],
      ["AUD", "0"],
    ] as const) {
      const over = refused(at(currency, add), { target: "pint-aunz@1.1.4" });
      expect(over.refusals.length).toBeGreaterThan(0);
      expect(over.refusals.every((x) => x.reason === "too_many_decimals")).toBe(true);
    }
  });

  test("a row or due the library adds is the exact sum, never rounded", () => {
    // BHD at 1.1.4 allows three decimals: two zero-rated lines of 1.001.
    const zero = (strip: (d: BookkeeDocument) => void): BookkeeDocument =>
      doc("payment", (d) => {
        d.currency = "BHD";
        d.tax_codes = [{ id: "Z", category: "GST", rate: "free", percent: "0" }];
        const line = d.lines?.[0] as unknown as Record<string, unknown>;
        d.lines = [1, 2].map((n) => ({
          ...line,
          id: String(n),
          quantity: "1",
          unit_price: "1.001",
          net: "1.001",
          tax: { code: "Z", amount: "0.000" },
        })) as BookkeeDocument["lines"];
        d.taxes = [{ code: "Z", base: "2.002", amount: "0.000" }];
        d.totals = { lines: "2.002", net: "2.002", tax: "0.000", total: "2.002", due: "2.002" };
        strip(d);
      });
    const target = "pint-aunz@1.1.4" as const;
    for (const strip of [
      () => {},
      (d: BookkeeDocument) => {
        delete d.taxes;
      },
      (d: BookkeeDocument) => {
        delete (d.totals as { due?: string }).due;
      },
    ]) {
      const xml = ok(zero(strip), { target }).xml;
      expect(xml).toContain('<cbc:TaxableAmount currencyID="BHD">2.002</cbc:TaxableAmount>');
      expect(xml).toContain('<cbc:PayableAmount currencyID="BHD">2.002</cbc:PayableAmount>');
    }
  });

  test('"" in a field that can\'t be left out is refused as missing, as if left out', () => {
    const at = (value?: string) =>
      refusalsOf(
        refused(
          doc("payment", (d) => {
            ((d.lines as Line[])[0] as Line).base_quantity = {
              ...(value === undefined ? {} : { value }),
              unit_code: "EA",
            } as Line["base_quantity"];
          }),
        ),
      );
    expect(at("")).toEqual(at());
    expect(at("")).toEqual([["ibt-149", "missing_term", ["/lines/0/base_quantity/value"]]]);
  });

  test('"" is no value given in a string field only', () => {
    for (const key of ["delivery", "taxes", "payment"]) {
      const r = refused(
        doc("payment", (d) => ((d as unknown as Record<string, unknown>)[key] = "")),
      );
      expect(r.refusals.map((x) => [x.reason, x.pointers])).toEqual([
        ["invalid_value", [`/${key}`]],
      ]);
    }
    ok(doc("payment", (d) => ((d as unknown as Record<string, unknown>).note = "")));
  });

  test("arithmetic refusals are the invoice's fault", () => {
    const r = refused(
      doc("allowances-charges", (d) => {
        d.totals = {
          lines: "150.00",
          allowances: "11.00",
          charges: "16.00",
          net: "160.00",
          tax: "17.00",
          total: "176.00",
          due: "100.00",
        };
        (d.taxes?.[0] as { amount: string }).amount = "13.00";
      }),
    );
    // The row's GST fails 051 and s-09, so ibt-117 isn't named as well.
    expect(rules(r)).toEqual([
      "ibr-co-10:arithmetic",
      "ibr-co-11:arithmetic",
      "ibr-co-12:arithmetic",
      "ibr-co-13:arithmetic",
      "ibr-co-14:arithmetic",
      "ibr-co-15:arithmetic",
      "ibr-co-16:arithmetic",
      "aligned-ibrp-051-aunz:arithmetic",
      "aligned-ibrp-s-09-aunz:arithmetic",
    ]);
    for (const x of r.refusals) expect(x.kind).toBe("invoice_invalid");
  });

  test("an electronic address with no EAS scheme", () => {
    const r = refused(
      doc("parties", (d) => {
        d.supplier = { ...d.supplier, endpoint: { scheme: "   ", value: "004085616" } };
        d.buyer = { ...d.buyer, endpoint: { value: "99000000032" } };
      }),
    );
    expect(rules(r)).toEqual(["ibr-062:invalid_value", "ibr-063:invalid_value"]);
  });

  test("an electronic address scheme is an EAS code as given: a scheme name is off the list", () => {
    for (const scheme of ["AU:ABN", "NZ:NZBN", "GLN", "AU:ACN", "seller_assigned"]) {
      const r = refused(
        doc("parties", (d) => {
          d.supplier = { ...d.supplier, endpoint: { scheme, value: "51824753556" } };
        }),
      );
      expect([scheme, refusalsOf(r)]).toEqual([
        scheme,
        [["ibr-cl-25", "invalid_value", ["/supplier/endpoint/scheme"]]],
      ]);
    }
  });
});

describe("each item's figures: its net or total, and its GST or rate", () => {
  test("net and GST: the total isn't recorded; a given total is checked", () => {
    const out = ok(
      figuresDoc(
        [
          { net: "0.05", gst: "0.01" },
          { net: "0.05", gst: "0.00" },
        ],
        T("0.10", "0.01", "0.11"),
      ),
    );
    expect(rowsOf(out)).toEqual(["S 0.10/0.01"]);
    expect(out.report.derived.filter((x) => x.pointer?.endsWith("/total"))).toEqual([]);
    expect(
      out.report.derived.filter(
        (x) =>
          x.pointer?.startsWith("/lines/0/") &&
          x.ibt !== "ibt-129" &&
          x.ibt !== "ibt-146" &&
          x.ibt !== "ibt-126" &&
          x.ibt !== "ibt-130",
      ),
    ).toEqual([]);
    // All three given: net + GST = total exactly, or arithmetic under the net
    // term at all three.
    ok(figuresDoc([{ net: "10.00", gst: "1.00", total: "11.00" }], T("10.00", "1.00", "11.00")));
    const sum = refused(
      figuresDoc([{ net: "10.00", gst: "1.00", total: "11.01" }], T("10.00", "1.00", "11.00")),
    );
    expect(refusalsOf(sum)).toEqual([
      ["ibt-131", "arithmetic", ["/lines/0/net", "/lines/0/tax/amount", "/lines/0/total"]],
    ]);
    expect(sum.refusals[0]?.message).toBe(
      "Line 1's net 10.00 + GST 1.00 is 11.00, not its total 11.01",
    );
    // A document allowance and charge: under ibt-092 and ibt-099.
    const acs = refused(
      figuresDoc(
        [{ net: "100.00", gst: "10.00" }],
        { allowances: "10.00", charges: "20.00", ...T("110.00", "11.00", "121.00") },
        (d) => {
          d.allowances_charges = [
            acOf("allowance", { net: "10.00", gst: "1.00", total: "11.10" }),
            acOf("charge", { net: "20.00", gst: "2.00", total: "21.00" }),
          ];
        },
      ),
    );
    expect(refusalsOf(acs)).toEqual([
      [
        "ibt-092",
        "arithmetic",
        [
          "/allowances_charges/0/amount",
          "/allowances_charges/0/tax/amount",
          "/allowances_charges/0/total",
        ],
      ],
      [
        "ibt-099",
        "arithmetic",
        [
          "/allowances_charges/1/amount",
          "/allowances_charges/1/tax/amount",
          "/allowances_charges/1/total",
        ],
      ],
    ]);
  });

  test("total and GST: the net is the total less the GST, recorded", () => {
    const out = ok(
      figuresDoc(
        [
          { total: "11.00", gst: "1.00" },
          { total: "-5.50", gst: "-0.50" },
        ],
        T("5.00", "0.50", "5.50"),
      ),
    );
    expect(out.xml).toMatch(
      /<cac:InvoiceLine>\s*<cbc:ID>1<\/cbc:ID>\s*<cbc:InvoicedQuantity[^>]*>1<\/cbc:InvoicedQuantity>\s*<cbc:LineExtensionAmount currencyID="AUD">10\.00</,
    );
    expect(derivedOf(out, "ibt-131")).toEqual(["/lines/0/net=10.00", "/lines/1/net=-5.00"]);
    expect(out.report.derived.find((x) => x.ibt === "ibt-131")?.reason).toBe(
      "The total less the GST",
    );
    // A document charge: its amount is written, and recorded under ibt-099.
    const c = ok(
      figuresDoc([{ net: "100.00", gst: "10.00" }], T("110.00", "11.00", "121.00"), (d) => {
        d.allowances_charges = [acOf("charge", { total: "11.00", gst: "1.00" })];
      }),
    );
    expect(c.xml).toMatch(/<cbc:Amount currencyID="AUD">10\.00<\/cbc:Amount>/);
    expect(derivedOf(c, "ibt-099")).toEqual(["/allowances_charges/0/amount=10.00"]);
    expect(derivedOf(c, "ibt-108")).toEqual(["/totals/charges=10.00"]);
    expect(rowsOf(c)).toEqual(["S 110.00/11.00"]);
  });

  test("net and total: the GST is the total less the net, recorded", () => {
    const out = ok(figuresDoc([{ net: "10.00", total: "11.00" }], T("10.00", "1.00", "11.00")));
    expect(derivedOf(out, "tax.amount")).toEqual(["/lines/0/tax/amount=1.00"]);
    expect(out.report.derived.find((x) => x.ibt === "tax.amount")?.reason).toBe(
      "The total less the net",
    );
    expect(rowsOf(out)).toEqual(["S 10.00/1.00"]);
    // An allowance's too; it comes off its rate's row.
    const allowance = ok(
      figuresDoc([{ net: "100.00", gst: "10.00" }], T("90.00", "9.00", "99.00"), (d) => {
        d.allowances_charges = [acOf("allowance", { net: "10.00", total: "11.00" })];
      }),
    );
    expect(derivedOf(allowance, "tax.amount")).toEqual(["/allowances_charges/0/tax/amount=1.00"]);
    expect(rowsOf(allowance)).toEqual(["S 90.00/9.00"]);
  });

  test("net and rate: the GST is net × percent, rounded half away from zero, recorded", () => {
    const fill = (f: Figures, totals: Totals) => {
      const out = ok(figuresDoc([f], totals));
      const term = out.report.derived.find((x) => x.ibt === "tax.amount");
      return [term?.value, term?.reason, term?.from];
    };
    // 10.05 × 10% is 1.005: 1.01, and −1.01 for a credit.
    expect(fill({ net: "10.05" }, T("10.05", "1.01", "11.06"))).toEqual([
      "1.01",
      "The net × 10%, rounded half away from zero to 2 decimals",
      ["/lines/0/net", "/tax_codes/0/percent"],
    ]);
    expect(fill({ net: "-10.05" }, T("-10.05", "-1.01", "-11.06"))[0]).toBe("-1.01");
    // 10.05 × 15% is 1.5075: 1.51.
    expect(fill({ net: "10.05", code: "S15" }, T("10.05", "1.51", "11.56"))[0]).toBe("1.51");
    // Z, E, G and O: no GST.
    for (const code of ["Z", "E", "G", "O"])
      expect(fill({ net: "5.00", code }, T("5.00", "0.00", "5.00"))).toEqual([
        "0.00",
        `Category ${code}: no GST`,
        ["/lines/0/net"],
      ]);
    // A document allowance's too; it comes off its rate's row.
    const allowance = ok(
      figuresDoc([{ net: "100.00", gst: "10.00" }], T("90.00", "9.00", "99.00"), (d) => {
        d.allowances_charges = [acOf("allowance", { net: "10.00" })];
      }),
    );
    expect(derivedOf(allowance, "tax.amount")).toEqual(["/allowances_charges/0/tax/amount=1.00"]);
    expect(rowsOf(allowance)).toEqual(["S 90.00/9.00"]);
  });

  test("gross and rate: the GST is total × percent ÷ (100 + percent), the net total − GST", () => {
    // 11.06 × 10 ÷ 110 is 1.00545…: 1.01, and the net 10.05.
    const out = ok(figuresDoc([{ total: "11.06" }], T("10.05", "1.01", "11.06")));
    expect(derivedOf(out, "tax.amount")).toEqual(["/lines/0/tax/amount=1.01"]);
    expect(derivedOf(out, "ibt-131")).toEqual(["/lines/0/net=10.05"]);
    expect(out.report.derived.map((x) => [x.ibt, x.reason, x.from]).slice(0, 2)).toEqual([
      [
        "tax.amount",
        "The total × 10 ÷ 110, rounded half away from zero to 2 decimals",
        ["/lines/0/total", "/tax_codes/0/percent"],
      ],
      ["ibt-131", "The total less the GST", ["/lines/0/total", "/lines/0/tax/amount"]],
    ]);
    expect(out.xml).toMatch(/<cbc:LineExtensionAmount currencyID="AUD">10\.05</);
    // 15%: 115.00 is 100.00 and 15.00.
    const s15 = ok(figuresDoc([{ total: "115.00", code: "S15" }], T("100.00", "15.00", "115.00")));
    expect(rowsOf(s15)).toEqual(["S 100.00/15.00"]);
    // Z: its total is its net.
    const z = ok(figuresDoc([{ total: "5.00", code: "Z" }], T("5.00", "0.00", "5.00")));
    expect(derivedOf(z, "ibt-131")).toEqual(["/lines/0/net=5.00"]);
    // A document charge: its amount is written, and recorded under ibt-099.
    const c = ok(
      figuresDoc([{ net: "100.00", gst: "10.00" }], T("105.00", "10.50", "115.50"), (d) => {
        d.allowances_charges = [acOf("charge", { total: "5.50" })];
      }),
    );
    expect(derivedOf(c, "ibt-099")).toEqual(["/allowances_charges/0/amount=5.00"]);
    expect(rowsOf(c)).toEqual(["S 105.00/10.50"]);
    // The vector: one line by its net and code, one by its total and code.
    const v = ok(doc("lines-net-or-total-and-rate"));
    expect(derivedOf(v, "tax.amount")).toEqual([
      "/lines/0/tax/amount=10.00",
      "/lines/1/tax/amount=2.50",
    ]);
  });

  test("a GST alone, or no figure, is refused under the net's term", () => {
    const at = (f: Figures) => refused(figuresDoc([f], T("100.00", "10.00", "110.00")));
    for (const f of [{ gst: "10.00" }, {}])
      expect(refusalsOf(at(f))).toEqual([
        ["ibt-131", "missing_term", ["/lines/0/net", "/lines/0/total"]],
      ]);
    expect([{ gst: "10.00" }, {}].map((f) => at(f).refusals[0]?.message)).toEqual([
      "Line 1 gives only its GST: give its net (ibt-131) or its total",
      "Line 1 gives no amount: give its net (ibt-131) or its total",
    ]);
    // A document allowance and charge: the amount's terms, ibt-092 and ibt-099.
    const acs = refused(
      figuresDoc([{ net: "100.00", gst: "10.00" }], T("100.00", "10.00", "110.00"), (d) => {
        d.allowances_charges = [acOf("allowance", { gst: "0.50" }), acOf("charge", {})];
      }),
    );
    expect(refusalsOf(acs)).toEqual([
      ["ibt-092", "missing_term", ["/allowances_charges/0/amount", "/allowances_charges/0/total"]],
      ["ibt-099", "missing_term", ["/allowances_charges/1/amount", "/allowances_charges/1/total"]],
    ]);
    expect(refusalsOf(refused(doc("refusal-gst-alone")))).toEqual([
      ["ibt-131", "missing_term", ["/lines/0/net", "/lines/0/total"]],
    ]);
  });
  test("the GST is within 0.01 of net × rate, and 0.00 in Z, E, G and O", () => {
    // round(10.04 × 10%) is 1.00: 1.01 and 0.99 are within it, 1.02 isn't.
    // The row's GST is its base × rate, 1.00, and the GST total is that.
    for (const gst of ["0.99", "1.00", "1.01"])
      ok(figuresDoc([{ net: "10.04", gst }], T("10.04", "1.00", "11.04")));
    const off = refused(figuresDoc([{ net: "10.04", gst: "1.02" }], T("10.04", "1.00", "11.04")));
    expect(refusalsOf(off)).toEqual([["ibt-152", "arithmetic", ["/lines/0/tax/amount"]]]);
    expect(off.refusals[0]?.message).toBe(
      "Line 1's GST is 1.02; its net 10.04 × 10% is 1.00, more than 0.01 away",
    );
    // A GST worked out as the total less the net is held to it too, at those two.
    const gap = refused(
      figuresDoc([{ net: "100.00", total: "110.90" }], T("100.00", "10.00", "110.00")),
    );
    expect(refusalsOf(gap)).toEqual([
      ["ibt-152", "arithmetic", ["/lines/0/net", "/lines/0/total"]],
    ]);
    expect(gap.refusals[0]?.message).toBe(
      "Line 1's GST is 10.90, its total less its net; its net 100.00 × 10% is 10.00, more than 0.01 away",
    );
    // A half cent rounds away from zero: 0.05 × 10% is 0.005 → 0.01; 0.00 and 0.02 are within it.
    for (const gst of ["0.00", "0.01", "0.02"])
      ok(figuresDoc([{ net: "0.05", gst }], T("0.05", "0.01", "0.06")));
    // 15%: 10.05 × 15% is 1.5075, the row's 1.51.
    ok(figuresDoc([{ net: "10.05", gst: "1.52", code: "S15" }], T("10.05", "1.51", "11.56")));
    expect(
      rules(
        refused(
          figuresDoc([{ net: "10.05", gst: "1.49", code: "S15" }], T("10.05", "1.51", "11.56")),
        ),
      ),
    ).toEqual(["ibt-152:arithmetic"]);
    // A document charge: under ibt-103; an allowance, ibt-096.
    const acs = refused(
      figuresDoc([{ net: "100.00", gst: "10.00" }], T("100.00", "10.00", "110.00"), (d) => {
        d.allowances_charges = [
          acOf("allowance", { net: "10.00", gst: "1.02" }),
          acOf("charge", { net: "10.00", gst: "0.98" }),
        ];
        d.totals = { allowances: "10.00", charges: "10.00", ...T("100.00", "10.00", "110.00") };
      }),
    );
    expect(refusalsOf(acs)).toEqual([
      ["ibt-096", "arithmetic", ["/allowances_charges/0/tax/amount"]],
      ["ibt-103", "arithmetic", ["/allowances_charges/1/tax/amount"]],
    ]);
    // Z, E, G and O: a GST other than 0 is refused under the category term.
    for (const code of ["Z", "E", "G", "O"]) {
      const r = refused(
        figuresDoc([{ net: "10.00", gst: "0.01", code }], T("10.00", "0.01", "10.01")),
      );
      expect(refusalsOf(r)[0]).toEqual(["ibt-151", "arithmetic", ["/lines/0/tax/amount"]]);
      expect(r.refusals[0]?.message).toBe(
        `Line 1 is in category ${code}, with no GST; its GST is 0.01`,
      );
    }
    const zDiffer = refused(
      figuresDoc([{ net: "100.00", total: "110.00", code: "Z" }], T("100.00", "10.00", "110.00")),
    );
    expect(refusalsOf(zDiffer)[0]).toEqual([
      "ibt-151",
      "arithmetic",
      ["/lines/0/net", "/lines/0/total"],
    ]);
    expect(zDiffer.refusals[0]?.message).toBe(
      "Line 1 is in category Z, with no GST; its net 100.00 and total 110.00 differ by 10.00",
    );
    const acZ = refused(
      figuresDoc([{ net: "100.00", gst: "0.00", code: "Z" }], T("90.00", "0.00", "90.00"), (d) => {
        d.allowances_charges = [
          acOf("allowance", { net: "10.00", gst: "0.50", code: "Z" }),
          acOf("charge", { net: "10.00", gst: "0.50", code: "Z" }),
        ];
        d.totals = T("100.00", "0.00", "100.00");
      }),
    );
    expect(refusalsOf(acZ).slice(0, 2)).toEqual([
      ["ibt-095", "arithmetic", ["/allowances_charges/0/tax/amount"]],
      ["ibt-102", "arithmetic", ["/allowances_charges/1/tax/amount"]],
    ]);
  });

  test("a Z item given by its total and GST: its net is recorded", () => {
    const zTotal = ok(
      figuresDoc([{ total: "100.00", gst: "0.00", code: "Z" }], T("100.00", "0.00", "100.00")),
    );
    expect(valuesOf(zTotal, "ibt-131")).toEqual(["100.00"]);
    expect(rowsOf(zTotal)).toEqual(["Z 100.00/0.00"]);
    // An O item's GST is 0.00 from its category; its row has no rate.
    const o = ok(
      figuresDoc([{ net: "10.00", total: "10.00", code: "O" }], T("10.00", "0.00", "10.00")),
    );
    expect(valuesOf(o, "tax.amount")).toEqual(["0.00"]);
    expect(rowsOf(o)).toEqual(["O 10.00/0.00"]);
  });

  test("a bad figure in one item leaves the others checked", () => {
    const r = refused(
      figuresDoc(
        [{ net: "1x", gst: "1.00" }, { net: "10.00", gst: "1.50" }, { gst: "1.00" }],
        T("20.00", "2.50", "22.50"),
      ),
    );
    expect(refusalsOf(r)).toEqual([
      ["decimal", "not_a_decimal", ["/lines/0/net"]],
      ["ibt-152", "arithmetic", ["/lines/1/tax/amount"]],
      ["ibt-131", "missing_term", ["/lines/2/net", "/lines/2/total"]],
    ]);
  });
});

describe("derivations", () => {
  test("a buyer with no ABN, NZBN or electronic address is refused (ibr-080)", () => {
    const r = refused(doc("refusal-buyer-address"));
    expect(refusalsOf(r)).toEqual([
      ["ibr-080", "buyer_address_missing", ["/buyer/endpoint", "/buyer/tax_id"]],
    ]);
    // With an electronic address and no ABN, an AU buyer still has no legal
    // registration: aligned-ibr-004-aunz.
    const noLegal = refused(
      doc("refusal-buyer-address", (d) => {
        d.buyer = { ...d.buyer, endpoint: { scheme: "0151", value: "99000000032" } };
      }),
    );
    expect(refusalsOf(noLegal)).toEqual([
      ["aligned-ibr-004-aunz", "missing_term", ["/buyer/identifiers"]],
    ]);
    // With its ABN too, it converts.
    const out = ok(
      doc("refusal-buyer-address", (d) => {
        d.buyer = {
          ...d.buyer,
          endpoint: { scheme: "0151", value: "99000000032" },
          tax_id: { scheme: "AU:ABN", value: "99000000032" },
        };
      }),
    );
    expect(out.xml).toContain('<cbc:EndpointID schemeID="0151">99000000032</cbc:EndpointID>');
  });

  test("a buyer with an NZBN and no ABN gets it as legal registration; its country is as given", () => {
    const d = doc("payment", (x) => {
      x.buyer = {
        name: "Kauri Cafe Limited",
        identifiers: [{ scheme: "NZ:NZBN", value: "9429000000017" }],
        endpoint: { scheme: "0088", value: "9429000000017" },
        address: { country: "NZ" },
      };
    });
    const out = ok(d);
    expect(out.xml).toContain('<cbc:CompanyID schemeID="0088">9429000000017</cbc:CompanyID>');
    expect(out.report.derived.find((x) => x.ibt === "ibt-055")).toBeUndefined();
  });

  test("a country is never taken from the ABN or NZBN: absent, it is refused; a conflicting one is refused", () => {
    // A printed country is a given figure: one that differs from the ABN's is
    // refused, never overwritten.
    const conflict = refused(
      doc("payment", (d) => {
        d.supplier = { ...d.supplier, address: { ...d.supplier?.address, country: "NZ" } };
      }),
    );
    expect(refusalsOf(conflict)).toEqual([
      ["ibt-040", "invalid_value", ["/supplier/address/country", "/supplier/tax_id/value"]],
    ]);
    expect(conflict.refusals[0]?.message).toBe(
      "The printed country NZ differs from the identifier that keys the supplier, which is AU",
    );
    const buyer = refused(
      doc("payment", (d) => {
        d.buyer = { ...d.buyer, address: { ...d.buyer?.address, country: "NZ" } };
      }),
    );
    expect(refusalsOf(buyer)).toEqual([
      ["ibt-055", "invalid_value", ["/buyer/address/country", "/buyer/tax_id/value"]],
    ]);
    // Country codes are upper-case ISO 3166-1: "au" is not AU.
    const lower = refused(
      doc("payment", (d) => {
        d.supplier = { ...d.supplier, address: { ...d.supplier?.address, country: "au" } };
      }),
    );
    expect(rules(lower)).toEqual(["ibr-cl-14:invalid_value", "ibt-040:invalid_value"]);
    // The JSON form is two upper-case letters with nothing around them. A
    // padded country passes the list check, as PINT trims it, so it is refused
    // at its term, once: its padding is its only fault.
    const padded = (f: (d: BookkeeDocument) => void) => refusalsOf(refused(doc("payment", f)));
    for (const country of [" AU", "AU ", "\tAU"]) {
      expect(
        padded(
          (d) => (d.supplier = { ...d.supplier, address: { ...d.supplier?.address, country } }),
        ),
      ).toEqual([["ibt-040", "invalid_value", ["/supplier/address/country"]]]);
      expect(
        padded((d) => (d.buyer = { ...d.buyer, address: { ...d.buyer?.address, country } })),
      ).toEqual([["ibt-055", "invalid_value", ["/buyer/address/country"]]]);
      expect(padded((d) => (d.delivery = { location: { address: { country } } }))).toEqual([
        ["ibt-080", "invalid_value", ["/delivery/location/address/country"]],
      ]);
    }
    // With no ABN or NZBN to differ from, a padded country was written before.
    expect(
      padded((d) => {
        d.buyer = {
          name: "Somebody",
          endpoint: { scheme: "9925", value: "BE0123456789" },
          address: { country: " BE" },
        };
      }),
    ).toEqual([["ibt-055", "invalid_value", ["/buyer/address/country"]]]);
    // An absent country or address is refused under the rule that fires,
    // whatever ABN or NZBN the party has.
    const absent = (f: (d: BookkeeDocument) => void) => refusalsOf(refused(doc("payment", f)));
    expect(absent((d) => delete d.supplier?.address?.country)).toEqual([
      ["ibr-009", "missing_term", ["/supplier/address/country"]],
    ]);
    expect(absent((d) => delete d.supplier?.address)).toEqual([
      ["ibr-008", "missing_term", ["/supplier/address"]],
    ]);
    expect(absent((d) => delete d.buyer?.address?.country)).toEqual([
      ["ibr-011", "missing_term", ["/buyer/address/country"]],
    ]);
    expect(absent((d) => delete d.buyer?.address)).toEqual([
      ["ibr-010", "missing_term", ["/buyer/address"]],
    ]);
    expect(
      absent((d) => {
        delete d.supplier?.address;
        delete d.buyer?.address;
      }),
    ).toEqual([
      ["ibr-008", "missing_term", ["/supplier/address"]],
      ["ibr-010", "missing_term", ["/buyer/address"]],
    ]);
    // With no ABN or NZBN, the printed country stands; with none at all, it is refused.
    const foreign = ok(
      doc("payment", (d) => {
        d.supplier = {
          ...d.supplier,
          tax_id: undefined,
          endpoint: { scheme: "9925", value: "BE0123456789" },
          address: { country: "BE" },
        };
      }),
    );
    expect(foreign.xml).toContain("<cbc:IdentificationCode>BE</cbc:IdentificationCode>");
    const none = refused(
      doc("payment", (d) => {
        d.buyer = { name: "Somebody", endpoint: { scheme: "9925", value: "BE0123456789" } };
      }),
    );
    expect(refusalsOf(none)).toEqual([["ibr-010", "missing_term", ["/buyer/address"]]]);
    expect(none.refusals[0]?.message).toBe(
      "The buyer postal address (ibg-08) is missing and can't be derived",
    );
  });

  test("lines: amount-only, no price, negative price, zero quantity", () => {
    const out = ok(
      figuresDoc([], T("120.00", "12.00", "132.00"), (d) => {
        d.lines = [
          { name: "Call-out fee", net: "40.00", tax: { code: "S10", amount: "4.00" } },
          { name: "Refund", net: "-15.00", tax: { code: "S10", amount: "-1.50" } },
          { name: "Labour", quantity: "4", net: "100.00", tax: { code: "S10", amount: "10.00" } },
          {
            name: "Returned part",
            unit_price: "5.00",
            net: "-5.00",
            tax: { code: "S10", amount: "-0.50" },
          },
          { name: "Free sample", quantity: "0", net: "0.00", tax: { code: "S10", amount: "0.00" } },
        ];
      }),
    );
    // A price with no quantity: quantity −1 for a negative net, the price as given.
    expect(derivedOf(out, "ibt-129")).toEqual([
      "/lines/0/quantity=1",
      "/lines/1/quantity=-1",
      "/lines/3/quantity=-1",
    ]);
    expect(derivedOf(out, "ibt-146")).toEqual([
      "/lines/0/unit_price=40.00",
      "/lines/1/unit_price=15.00",
      "/lines/2/unit_price=25.00",
      "/lines/4/unit_price=0.00",
    ]);
    expect(out.xml).toMatch(
      /<cbc:InvoicedQuantity unitCode="EA">0<\/cbc:InvoicedQuantity>[\s\S]*?<cbc:PriceAmount currencyID="AUD">0.00</,
    );
    const bad = refused(
      doc("payment", (d) => {
        (d.lines?.[0] as Line).quantity = "0";
        delete d.lines?.[0]?.unit_price;
      }),
    );
    expect(refusalsOf(bad)).toEqual([["ibt-129", "invalid_value", ["/lines/0/quantity"]]]);
    // A price and no quantity: quantity 1, and aligned-ibrp-053 judges the price.
    const noQty = refused(doc("payment", (d) => delete d.lines?.[0]?.quantity));
    expect(refusalsOf(noQty)).toEqual([
      [
        "aligned-ibrp-053",
        "arithmetic",
        ["/lines/0/net", "/lines/0/quantity", "/lines/0/unit_price"],
      ],
    ]);
    const one = ok(
      doc("payment", (d) => {
        delete ((d.lines as Line[])[0] as Line).quantity;
        ((d.lines as Line[])[0] as Line).unit_price = "179.90";
      }),
    );
    expect(derivedOf(one, "ibt-129")).toEqual(["/lines/0/quantity=1"]);
    // A negative price is refused (ibr-027): given, at the price; worked
    // out from a given quantity, at the net and the quantity.
    expect(
      refusalsOf(
        refused(
          doc("payment", (d) => {
            ((d.lines as Line[])[0] as Line).quantity = "-2";
            ((d.lines as Line[])[0] as Line).unit_price = "-89.95";
          }),
        ),
      ),
    ).toEqual([["ibr-027", "invalid_value", ["/lines/0/unit_price"]]]);
    const worked = refused(
      figuresDoc([], T("-40.00", "-4.00", "-44.00"), (d) => {
        d.lines = [
          { name: "Refund", quantity: "2", net: "-40.00", tax: { code: "S10", amount: "-4.00" } },
        ];
      }),
    );
    expect(refusalsOf(worked)).toEqual([
      ["ibr-027", "invalid_value", ["/lines/0/net", "/lines/0/quantity"]],
    ]);
  });

  test("a price is the net ÷ the quantity only when exact in 6 decimals, with the fewest from 2", () => {
    const priced = (quantity: string) =>
      toUbl(
        doc("payment", (d) => {
          const line = d.lines?.[0] as Line;
          line.quantity = quantity;
          delete line.unit_price;
        }),
        TARGET,
      );
    // 179.90 ÷ 2, ÷ 8, ÷ 4000, ÷ 0.5.
    for (const [quantity, price] of [
      ["2", "89.95"],
      ["8", "22.4875"],
      ["4000", "0.044975"],
      ["0.5", "359.80"],
      ["20", "8.995"],
    ] as const) {
      const r = priced(quantity);
      if (!r.ok) throw new Error(JSON.stringify(r.refusals));
      expect(derivedOf(r, "ibt-146")).toEqual([`/lines/0/unit_price=${price}`]);
      expect(r.report.derived.find((x) => x.ibt === "ibt-146")?.reason).toBe(
        "No price: the net ÷ the quantity",
      );
    }
    // 179.90 ÷ 3 and ÷ 3000 aren't exact: the price is asked for.
    for (const quantity of ["3", "3000", "6"]) {
      const r = priced(quantity) as Refusal;
      expect(refusalsOf(r)).toEqual([["ibt-146", "missing_term", ["/lines/0/unit_price"]]]);
    }
    expect((priced("3") as Refusal).refusals[0]?.message).toBe(
      "Line 1 has no price, and its net, 179.90, ÷ its quantity 3 isn't exact in 6 decimals: give the price",
    );
    // The vector.
    expect(refusalsOf(refused(doc("refusal-price-inexact")))).toEqual([
      ["ibt-146", "missing_term", ["/lines/0/unit_price"]],
    ]);
    // A line allowance is in the price: (100.00 + 5.00) ÷ 3 = 35.00.
    const withAllowance = ok(
      doc("allowances-charges", (d) => {
        const line = d.lines?.[1] as Line;
        line.quantity = "3";
        delete line.unit_price;
        line.net = "100.00";
        line.tax.amount = "10.00";
        d.totals = T("205.00", "20.50", "225.50");
        delete d.taxes;
      }),
    );
    expect(derivedOf(withAllowance, "ibt-146")).toEqual(["/lines/1/unit_price=35.00"]);
    // A price worked out from a net derived from the total and GST.
    const inclusive = ok(doc("gst-inclusive"));
    // 110.00 − 10.00 for 1; 10.00 − 0.91 for 2; 5.00 for 1.
    expect(valuesOf(inclusive, "ibt-146")).toEqual(["100.00", "4.545", "5.00"]);
    expect(amountOf(inclusive, "TaxExclusiveAmount")).toBe("114.09");
  });

  test("payment means, joined notes and a derived amount due", () => {
    const out = ok(
      doc("payment", (d) => {
        d.payment = { terms: "7 days", means: [{ code: "30", account: { id: "12345678" } }] };
        d.notes = ["First", "Second"];
        delete d.totals?.due;
      }),
    );
    expect(out.xml).toContain("<cbc:Note>First\n\nSecond</cbc:Note>");
    expect(out.report.derived.map((x) => x.ibt)).toContain("ibt-115");
    expect(out.paths["/Invoice/cbc:Note[1]"]).toBe("/notes");
    expect(() =>
      ok(
        doc("payment", (d) => {
          d.payment = { terms: "7 days", means: [{ code: "BPAY" }] };
        }),
      ),
    ).toThrow(/ibt-084/);
    expect(() =>
      ok(
        doc("payment", (d) => {
          d.payment = { terms: "7 days", means: [{ code: "XX" }] };
        }),
      ),
    ).toThrow(/ibr-cl-16/);
    // A means with nothing to write has no code (ibt-081): refused at it.
    const bare = refused(doc("payment", (d) => (d.payment = { terms: "7 days", means: [{}] })));
    expect(refusalsOf(bare)).toEqual([["ibt-081", "missing_term", ["/payment/means/0"]]]);
    // A payment reference with no means has nowhere to be written.
    const reference = refused(doc("payment", (d) => (d.payment = { reference: "INV-1" })));
    expect(refusalsOf(reference)).toEqual([["ibt-081", "missing_term", ["/payment/means"]]]);
    expect(reference.refusals[0]?.message).toBe(
      "The payment means for the payment reference (ibt-081) is missing and can't be derived",
    );
    // A credit transfer, code given (30, 58) or derived from an account, with no
    // account identifier (ibt-084) is refused: with a code given, with the rule
    // the validator fires on it, aligned-ibrp-018; with no code, as the term.
    const noIds = [{ branch: "000000" }, { id: "", branch: "000000" }, { id: "  " }];
    const means = [
      ...noIds.map((account) => ({ account: account as { id: string } })),
      ...noIds.map((account) => ({ code: "30", account: account as { id: string } })),
      ...noIds.map((account) => ({ code: "58", account: account as { id: string } })),
      { code: "30" },
      { code: "58" },
    ];
    for (const m of means) {
      const noId = refused(doc("payment", (d) => (d.payment = { terms: "7 days", means: [m] })));
      expect(noId.refusals).toEqual([
        expect.objectContaining({
          // A missing or empty id fails aligned-ibrp-018; a blank one, 016.
          rule: !("code" in m)
            ? "ibt-084"
            : ((m as PaymentMeans).account?.id ?? "") === ""
              ? "aligned-ibrp-018"
              : "aligned-ibrp-016",
          reason: "missing_term",
          pointers: ["/payment/means/0/account/id"],
          message: expect.stringContaining("(ibt-084)"),
        }),
      ]);
    }
    // A BPAY entry needs a biller code that is not empty or blank.
    for (const bpay of [
      { biller_code: "", crn: "99" },
      { biller_code: "  ", crn: "99" },
    ]) {
      const r = refused(
        doc("payment", (d) => (d.payment = { terms: "7 days", means: [{ code: "BPAY", bpay }] })),
      );
      expect(refusalsOf(r)).toEqual([
        ["aligned-ibrp-016", "missing_term", ["/payment/means/0/bpay/biller_code"]],
      ]);
    }
    // PINT does not require the CRN: a missing, empty or blank one is left out.
    for (const bpay of [
      { biller_code: "12345" },
      { biller_code: "12345", crn: "" },
      { biller_code: "12345", crn: "  " },
    ]) {
      const noCrn = ok(
        doc("payment", (d) => (d.payment = { terms: "7 days", means: [{ code: "BPAY", bpay }] })),
      );
      const entry = /<cac:PaymentMeans>[\s\S]*?<\/cac:PaymentMeans>/.exec(noCrn.xml)?.[0];
      expect(entry).toContain("<cbc:ID>12345</cbc:ID>");
      expect(entry).toContain("<cbc:ID>BPAY</cbc:ID>");
      expect(entry).not.toContain("PaymentID");
    }
    // The pointer names the entry; 58 with an account id is written.
    const second = refused(
      doc("payment", (d) => {
        d.payment = {
          terms: "7 days",
          means: [{ code: "58", account: { id: "XX00TEST0000000001" } }, { code: "30" }],
        };
      }),
    );
    expect(second.refusals.map((x) => x.pointers)).toEqual([["/payment/means/1/account/id"]]);
    const sepa = ok(
      doc("payment", (d) => {
        d.payment = {
          terms: "7 days",
          means: [{ code: "58", account: { id: "XX00TEST0000000001" } }],
        };
      }),
    );
    expect(sepa.xml).toContain("<cbc:PaymentMeansCode>58</cbc:PaymentMeansCode>");
    expect(sepa.xml).toContain("<cbc:ID>XX00TEST0000000001</cbc:ID>");
    // A code that is not a credit transfer needs no account.
    const cash = ok(
      doc("payment", (d) => (d.payment = { terms: "7 days", means: [{ code: "10" }] })),
    );
    expect(cash.xml).toContain("<cbc:PaymentMeansCode>10</cbc:PaymentMeansCode>");
    // With an identifier, code 30 is derived; the means text is its name.
    const withId = ok(
      doc("payment", (d) => {
        d.payment = {
          terms: "7 days",
          means: [{ text: "Bank transfer", account: { id: "12345678", branch: "000000" } }],
        };
      }),
    );
    expect(withId.xml).toContain(
      '<cbc:PaymentMeansCode name="Bank transfer">30</cbc:PaymentMeansCode>',
    );
    expect(derivedOf(withId, "ibt-081")).toEqual(["/payment/means/0/code=30"]);
  });

  test("a name on Object.prototype, as a unit, unit code or kept element, is an ordinary string", () => {
    for (const name of ["constructor", "__proto__", "toString", "hasOwnProperty", "valueOf"]) {
      // A printed unit with no code: no alias, so EA, derived.
      const unit = ok(
        doc("payment", (d) => {
          const line = d.lines?.[0] as Line;
          delete line.unit_code;
          line.unit = name;
        }),
      );
      expect(unit.xml).toContain('unitCode="EA"');
      // As a code: off PINT A-NZ's list, refused as ibr-cl-23 would.
      expect(
        refusalsOf(refused(doc("payment", (d) => ((d.lines?.[0] as Line).unit_code = name)))),
      ).toEqual([["ibr-cl-23", "invalid_value", ["/lines/0/unit_code"]]]);
      // Read back from UBL, the unit is the string as given.
      const back = toJson(unit.xml.replace('unitCode="EA"', `unitCode="${name}"`));
      expect(back.document.lines?.[0]?.unit).toBe(name);
    }
  });

  test("checkArithmetic checks no formula with no terms", () => {
    expect(checkArithmetic({}, [], undefined)).toEqual([]);
  });

  test("the unit code from a printed unit, else EA, and a code this package doesn't know is kept", () => {
    // On PINT A-NZ's list, with no label here: written as given.
    const out = ok(doc("payment", (d) => ((d.lines?.[0] as Line).unit_code = "10")));
    expect(out.xml).toContain('unitCode="10"');
    expect(out.report.warnings).toEqual([]);
    // Off the list: refused, as ibr-cl-23 would.
    expect(
      refusalsOf(refused(doc("payment", (d) => ((d.lines?.[0] as Line).unit_code = "Q99")))),
    ).toEqual([["ibr-cl-23", "invalid_value", ["/lines/0/unit_code"]]]);
  });
});

describe("values outside the types, and bad values", () => {
  /** payment with one line at 10%, no rows and no allowances or charges. */
  const one = (change: (d: Record<string, unknown>) => void) =>
    figuresDoc([{ net: "100.00", gst: "10.00" }], T("100.00", "10.00", "110.00"), (d) => {
      (d.lines?.[0] as Line).quantity = "1";
      change(d as unknown as Record<string, unknown>);
    });
  const line = (d: Record<string, unknown>) =>
    (d.lines as Record<string, unknown>[])[0] as Record<string, unknown>;
  const codes = (d: Record<string, unknown>) => d.tax_codes as Record<string, unknown>[];

  test("a tax given as null is refused, never thrown on", () => {
    expect(refusalsOf(refused(one((d) => (line(d).tax = null))))).toEqual([
      ["ibt-151", "invalid_value", ["/lines/0/tax"]],
    ]);
    for (const [kind, term] of [
      ["charge", "ibt-102"],
      ["allowance", "ibt-095"],
    ] as const) {
      const r = refused(
        one((d) => {
          d.allowances_charges = [{ kind, reason: "R", amount: "10.00", tax: null }];
        }),
      );
      expect(refusalsOf(r)).toEqual([[term, "invalid_value", ["/allowances_charges/0/tax"]]]);
    }
    expect(refusalsOf(refused(one((d) => (d.taxes = [null]))))).toEqual([
      ["ibg-23", "invalid_value", ["/taxes/0"]],
    ]);
  });

  test("a value the types require, left out, is refused as missing, never thrown on", () => {
    const at = (change: (d: Record<string, unknown>) => void) => refusalsOf(refused(one(change)));
    const party = (d: Record<string, unknown>, key: string) => d[key] as Record<string, unknown>;
    expect(at((d) => (party(d, "supplier").tax_id = { scheme: "AU:ABN" }))).toEqual([
      ["ibt-031", "missing_term", ["/supplier/tax_id/value"]],
    ]);
    expect(at((d) => (party(d, "buyer").tax_id = { scheme: "AU:ABN" }))).toEqual([
      ["ibt-048", "missing_term", ["/buyer/tax_id/value"]],
    ]);
    expect(at((d) => (party(d, "supplier").identifiers = [{ scheme: "AU:ABN" }]))).toEqual([
      ["ibt-029", "missing_term", ["/supplier/identifiers/0/value"]],
    ]);
    expect(at((d) => (d.ext = { "org.peppol": { unmapped: [{}] } }))).toEqual([
      ["type", "missing_term", ["/ext/org.peppol/unmapped/0/path"]],
      ["type", "missing_term", ["/ext/org.peppol/unmapped/0/xml"]],
    ]);
    expect(
      at((d) => (d.ext = { "org.peppol": { unmapped: [{ path: "/Invoice/cbc:Note" }] } })),
    ).toEqual([["type", "missing_term", ["/ext/org.peppol/unmapped/0/xml"]]]);
    // An item's code, and a row's.
    expect(at((d) => (line(d).tax = { amount: "10.00" }))).toEqual([
      ["aligned-ibrp-050-aunz", "missing_term", ["/lines/0/tax/code"]],
    ]);
    expect(at((d) => (d.taxes = [{ base: "100.00", amount: "10.00" }]))).toEqual([
      ["ibt-118", "missing_term", ["/taxes/0/code"]],
    ]);
  });

  test("a document that isn't an object is refused, never thrown on", () => {
    for (const value of [null, 5, "x", [], true]) {
      const r = refused(value as never);
      expect(refusalsOf(r)).toEqual([["type", "invalid_value", [""]]]);
    }
    // Options of null are read as none: the default target.
    expect(ok(doc("payment"), null as never).report.target).toBe("pint-aunz@1.1.4");
    expect(refused(null as never, { target: "pint-aunz@1.1.3" }).target).toBe("pint-aunz@1.1.3");
  });

  test("a value outside the types is refused at its pointer, alone, never thrown on", () => {
    const S10 = { code: "S10", amount: "0.10" };
    const charge = (d: Record<string, unknown>, ac: object) => {
      d.allowances_charges = [{ kind: "charge", amount: "1.00", ...ac }];
      d.totals = { charges: "1.00", net: "101.00", tax: "10.10", total: "111.10" };
    };
    const means = (d: Record<string, unknown>, m: object) =>
      (d.payment = { terms: "7 days", means: [m] });
    const wallet = { network: "ethereum", token: "USDC", address: "0x01" };
    for (const [change, expected] of [
      [(d) => (d.lines = [null]), ["ibg-25", "/lines/0"]],
      [(d) => (d.lines = 5), ["ibg-25", "/lines"]],
      [(d) => (d.lines = "x"), ["ibg-25", "/lines"]],
      [(d) => (d.allowances_charges = [null]), ["ibg-20", "/allowances_charges/0"]],
      [(d) => charge(d, { reason: "F", tax: 5 }), ["ibt-102", "/allowances_charges/0/tax"]],
      [(d) => charge(d, { reason: 5, tax: S10 }), ["ibt-104", "/allowances_charges/0/reason"]],
      [
        (d) => charge(d, { reason: "F", tax: { code: 5, amount: "0.10" } }),
        ["ibt-102", "/allowances_charges/0/tax/code"],
      ],
      [
        (d) => charge(d, { reason: "F", tax: S10, bookkeeping: 5 }),
        ["type", "/allowances_charges/0/bookkeeping"],
      ],
      [(d) => (d.allowances_charges = "x"), ["ibg-20", "/allowances_charges"]],
      [(d) => (line(d).allowances_charges = [null]), ["ibg-27", "/lines/0/allowances_charges/0"]],
      [(d) => (line(d).allowances_charges = 5), ["ibg-27", "/lines/0/allowances_charges"]],
      [(d) => (d.taxes = 5), ["ibg-23", "/taxes"]],
      [
        (d) => (d.taxes = [{ code: 5, base: "100.00", amount: "10.00" }]),
        ["ibt-118", "/taxes/0/code"],
      ],
      [(d) => (line(d).tax = 5), ["ibt-151", "/lines/0/tax"]],
      [(d) => (line(d).tax = { code: 5, amount: "10.00" }), ["ibt-151", "/lines/0/tax/code"]],
      [(d) => (line(d).tax = { code: [], amount: "10.00" }), ["ibt-151", "/lines/0/tax/code"]],
      [(d) => (line(d).name = 5), ["ibt-153", "/lines/0/name"]],
      [(d) => (line(d).description = 5), ["ibt-154", "/lines/0/description"]],
      [(d) => (line(d).sku = 5), ["ibt-155", "/lines/0/sku"]],
      [(d) => (line(d).buyer_item_id = 5), ["ibt-156", "/lines/0/buyer_item_id"]],
      [(d) => (line(d).barcode = 5), ["ibt-157", "/lines/0/barcode"]],
      [
        (d) => (line(d).barcode = { scheme: "0160", value: 5 }),
        ["ibt-157", "/lines/0/barcode/value"],
      ],
      [(d) => (line(d).origin_country = 5), ["ibt-159", "/lines/0/origin_country"]],
      [(d) => (line(d).bookkeeping = 5), ["type", "/lines/0/bookkeeping"]],
      [(d) => (line(d).bookkeeping = { account: 200 }), ["type", "/lines/0/bookkeeping/account"]],
      [
        (d) => (line(d).bookkeeping = { tracking: [{ category: "Region", option: 5 }] }),
        ["type", "/lines/0/bookkeeping/tracking/0/option"],
      ],
      [
        (d) => (line(d).bookkeeping = { tracking: [null] }),
        ["type", "/lines/0/bookkeeping/tracking/0"],
      ],
      [(d) => (d.narration = 5), ["type", "/narration"]],
      [(d) => (d.totals = 5), ["ibg-22", "/totals"]],
      [
        (d) => charge(d, { kind: "x", reason: "F", tax: S10 }),
        ["ibg-20", "/allowances_charges/0/kind"],
      ],
      [
        (d) => (line(d).allowances_charges = [{ kind: "x", amount: "1.00" }]),
        ["ibg-27", "/lines/0/allowances_charges/0/kind"],
      ],
      // The tax codes.
      [(d) => (d.tax_codes = 5), ["tax_codes", "/tax_codes"]],
      [
        (d) => (codes(d)[0] = { ...codes(d)[0], category: "VAT" }),
        ["tax_codes", "/tax_codes/0/category"],
      ],
      [
        (d) => (codes(d)[0] = { ...codes(d)[0], rate: "reduced" }),
        ["tax_codes", "/tax_codes/0/rate"],
      ],
      [(d) => (codes(d)[0] = { ...codes(d)[0], name: 5 }), ["tax_codes", "/tax_codes/0/name"]],
      [
        (d) =>
          (codes(d)[0] = {
            id: "S10",
            category: "other",
            pint_category: 7 as never,
            percent: "10",
          }),
        ["tax_codes", "/tax_codes/0/pint_category"],
      ],
      [(d) => codes(d).push(5 as never), ["tax_codes", "/tax_codes/6"]],
      // Every other field: the header, parties, references, payment, notes.
      [(d) => (d.number = 5), ["ibt-001", "/number"]],
      [(d) => (d.issue_date = 5), ["ibt-002", "/issue_date"]],
      [(d) => (d.due_date = []), ["ibt-009", "/due_date"]],
      [(d) => (d.currency = 1), ["ibt-005", "/currency"]],
      [(d) => (d.notes = "x"), ["ibt-022", "/notes"]],
      [(d) => (d.notes = [5]), ["ibt-022", "/notes/0"]],
      [(d) => ((d.supplier as Record<string, unknown>).name = 5), ["ibt-027", "/supplier/name"]],
      [
        (d) => ((d.supplier as Record<string, unknown>).address = 5),
        ["ibg-05", "/supplier/address"],
      ],
      [
        (d) => ((d.supplier as Record<string, unknown>).tax_id = { scheme: "AU:ABN", value: 5 }),
        ["ibt-031", "/supplier/tax_id/value"],
      ],
      [(d) => ((d.buyer as Record<string, unknown>).name = 5), ["ibt-044", "/buyer/name"]],
      [(d) => ((d.buyer as Record<string, unknown>).address = 5), ["ibg-08", "/buyer/address"]],
      [(d) => (d.references = 5), ["type", "/references"]],
      [(d) => (d.references = { purchase_order: 5 }), ["ibt-013", "/references/purchase_order"]],
      [(d) => (d.references = { buyer_reference: 5 }), ["ibt-010", "/references/buyer_reference"]],
      [(d) => (d.payment = 5), ["ibg-16", "/payment"]],
      [(d) => (d.payment = { terms: 5 }), ["ibt-020", "/payment/terms"]],
      [(d) => (d.payment = { means: 5 }), ["ibg-16", "/payment/means"]],
      [(d) => (d.payment = { means: [5] }), ["ibg-16", "/payment/means/0"]],
      [
        (d) => means(d, { code: "30", account: { id: 5 } }),
        ["ibt-084", "/payment/means/0/account/id"],
      ],
      [
        (d) => means(d, { code: "30", text: 5, account: { id: "1" } }),
        ["ibt-082", "/payment/means/0/text"],
      ],
      [(d) => means(d, { wallet: 5 }), ["ibg-16", "/payment/means/0/wallet"]],
      [
        (d) => means(d, { wallet: { ...wallet, network: 5 } }),
        ["ibt-082", "/payment/means/0/wallet/network"],
      ],
      [
        (d) => means(d, { wallet: { ...wallet, token: [] } }),
        ["ibt-082", "/payment/means/0/wallet/token"],
      ],
      [
        (d) => means(d, { wallet: { ...wallet, chain_id: 1 } }),
        ["ibt-082", "/payment/means/0/wallet/chain_id"],
      ],
      [
        (d) => means(d, { wallet: { ...wallet, address: {} } }),
        ["ibt-084", "/payment/means/0/wallet/address"],
      ],
      [
        (d) => means(d, { wallet: { ...wallet, memo: 7 } }),
        ["ibt-083", "/payment/means/0/wallet/memo"],
      ],
      [(d) => (line(d).id = 5), ["ibt-126", "/lines/0/id"]],
      [(d) => (line(d).unit_code = 5), ["ibt-130", "/lines/0/unit_code"]],
      [(d) => (line(d).unit = 5), ["ibt-130", "/lines/0/unit"]],
      // An entry left out, as an object given directly can have.
      [(d) => (d.lines as unknown[]).push(undefined), ["ibg-25", "/lines/1"]],
      [
        (d) => {
          // A hole at 0.
          const lines: unknown[] = [];
          lines[1] = (d.lines as unknown[])[0];
          d.lines = lines;
        },
        ["ibg-25", "/lines/0"],
      ],
      [(d) => (d.allowances_charges = [undefined]), ["ibg-20", "/allowances_charges/0"]],
      [
        (d) => (line(d).allowances_charges = [undefined]),
        ["ibg-27", "/lines/0/allowances_charges/0"],
      ],
      [(d) => (d.taxes = [undefined]), ["ibg-23", "/taxes/0"]],
      [(d) => (d.payment = { means: [undefined] }), ["ibg-16", "/payment/means/0"]],
      [
        (d) => ((d.supplier as Record<string, unknown>).identifiers = [undefined]),
        ["ibt-029", "/supplier/identifiers/0"],
      ],
      [(d) => (d.preceding = [undefined]), ["ibg-03", "/preceding/0"]],
      [
        (d) => (d.ext = { "org.peppol": { unmapped: [undefined] } }),
        ["type", "/ext/org.peppol/unmapped/0"],
      ],
    ] as [(d: Record<string, unknown>) => void, [string, string]][]) {
      const r = toUbl(one(change), TARGET);
      expect([expected, r.ok ? [] : refusalsOf(r)]).toEqual([
        expected,
        [[expected[0], "invalid_value", [expected[1]]]],
      ]);
    }
    // Nothing that reads the bad value is refused: a line's net check reads
    // its allowances, and a party's endpoint and country can come from its
    // tax id or identifiers.
    const priced = refused(
      one((d) => {
        Object.assign(line(d), { unit_price: "110.00", allowances_charges: [5] });
      }),
    );
    expect(refusalsOf(priced)).toEqual([
      ["ibg-27", "invalid_value", ["/lines/0/allowances_charges/0"]],
    ]);
    for (const [name, change, at] of [
      [
        "amount-only-lines",
        (d: Record<string, unknown>) => ((d.supplier as Record<string, unknown>).tax_id = 5),
        "/supplier/tax_id",
      ],
      [
        "nz-seller",
        (d: Record<string, unknown>) =>
          ((d.supplier as Record<string, unknown>).identifiers = [null]),
        "/supplier/identifiers/0",
      ],
    ] as [string, (d: Record<string, unknown>) => void, string][]) {
      const r = refused(
        doc(name, (d) => change(d as unknown as Record<string, unknown>)),
        vector(name).options,
      );
      expect(r.refusals.map((x) => [x.reason, x.pointers])).toEqual([["invalid_value", [at]]]);
    }
    // A figure of the wrong type in the totals, or a percent, is not a decimal.
    for (const key of [
      "net",
      "tax",
      "total",
      "due",
      "rounding",
      "allowances",
      "charges",
      "paid",
      "lines",
    ])
      for (const value of [100, null, true, [], {}]) {
        const r = refused(one((d) => ((d.totals as Record<string, unknown>)[key] = value)));
        expect(r.refusals.map((x) => [x.reason, x.pointers])).toEqual([
          ["not_a_decimal", [`/totals/${key}`]],
        ]);
      }
    for (const value of [10, null, "10%"]) {
      const r = refused(one((d) => (codes(d)[0] = { ...codes(d)[0], percent: value })));
      expect(r.refusals.map((x) => [x.reason, x.pointers])).toEqual([
        ["not_a_decimal", ["/tax_codes/0/percent"]],
      ]);
    }
  });

  test("a figure that isn't a decimal hides only the checks that use it", () => {
    const withCharge = (totals: object) =>
      figuresDoc([{ net: "100.00", gst: "10.00" }], {}, (d) => {
        d.allowances_charges = [acOf("charge", { net: "1.00", gst: "0.10" })];
        d.totals = {
          lines: "100.00",
          charges: "1.00",
          net: "100.00",
          tax: "10.10",
          total: "110.10",
          due: "110.10",
          ...totals,
        } as Totals;
      });
    // The paid amount is in ibr-co-16 only: ibr-co-13 is still tested.
    expect(rules(refused(withCharge({ paid: "abc" })))).toEqual([
      "decimal:not_a_decimal",
      "ibr-co-13:arithmetic",
    ]);
    // The net is in ibr-co-13 and -15: neither is tested.
    expect(rules(refused(withCharge({ net: "1x" })))).toEqual(["decimal:not_a_decimal"]);
    // A printed row off its item, beside a bad paid amount.
    const rowOff = (totals: Partial<Totals>) =>
      figuresDoc(
        [{ net: "100.00", gst: "10.00" }],
        { ...T("100.00", "12.00", "112.00"), ...totals },
        (d) => {
          d.taxes = [{ code: "S10", base: "100.00", amount: "12.00" }];
        },
      );
    // 051 and s-09 fire for the row's GST, so ibt-117 isn't named.
    const rowRules = ["aligned-ibrp-051-aunz:arithmetic", "aligned-ibrp-s-09-aunz:arithmetic"];
    expect(rules(refused(rowOff({ paid: "q" })))).toEqual(["decimal:not_a_decimal", ...rowRules]);
    // A bad GST total beside printed rows: the rows' own checks run.
    expect(rules(refused(rowOff({ tax: "x" })))).toEqual(["decimal:not_a_decimal", ...rowRules]);
    // All the totals unreadable: no sum of them is tested.
    const unreadable = rowOff({});
    (unreadable as { totals: unknown }).totals = 5;
    expect(rules(refused(unreadable))).toEqual(["ibg-22:invalid_value", ...rowRules]);
    // A line's price is its own: the sums still run.
    expect(
      rules(
        refused(
          figuresDoc([{ net: "100.00", gst: "10.00" }], T("99.00", "10.00", "109.00"), (d) => {
            Object.assign(d.lines?.[0] as Line, { quantity: "1", unit_price: "1e2" });
          }),
        ),
      ),
    ).toEqual(["decimal:not_a_decimal", "ibr-co-13:arithmetic"]);
    // An allowance's base is its own: ibr-co-11 and ibr-co-13 run.
    expect(
      rules(
        refused(
          figuresDoc(
            [{ net: "100.00", gst: "10.00" }],
            { allowances: "11.00", ...T("90.00", "9.00", "99.00") },
            (d) => {
              d.allowances_charges = [
                { ...acOf("allowance", { net: "10.00", gst: "1.00" }), base: "abc", percent: "10" },
              ];
            },
          ),
        ),
      ),
    ).toEqual(["decimal:not_a_decimal", "ibr-co-11:arithmetic", "ibr-co-13:arithmetic"]);
    // A bad Z line hides the line sums and the Z row's checks, not the S row's.
    expect(
      rules(
        refused(
          figuresDoc(
            [
              { net: "1x", gst: "0.00", code: "Z" },
              { net: "100.00", gst: "10.00" },
            ],
            { lines: "106.00", ...T("106.00", "12.00", "118.00") },
            (d) => {
              d.taxes = [
                { code: "Z", base: "5.00", amount: "0.00" },
                { code: "S10", base: "100.00", amount: "12.00" },
              ];
            },
          ),
        ),
      ),
    ).toEqual(["decimal:not_a_decimal", ...rowRules]);
    // Too many decimals hides the checks that read the figure, as a bad one does.
    expect(
      refusalsOf(
        refused(
          figuresDoc([{ net: "100.00", gst: "10.00" }], T("90.00", "9.00", "99.00"), (d) => {
            d.allowances_charges = [
              {
                ...acOf("allowance", { net: "12.345", gst: "1.00" }),
                base: "100.00",
                percent: "10",
              },
            ];
          }),
        ),
      ),
    ).toEqual([["aligned-ibrp-005", "too_many_decimals", ["/allowances_charges/0/amount"]]]);
    // A value outside the types hides the checks that read it: no charges
    // to sum, and no breakdown base.
    expect(
      rules(
        refused(
          figuresDoc(
            [{ net: "100.00", gst: "10.00" }],
            { charges: "10.00", ...T("110.00", "11.00", "121.00") },
            (d) => {
              (d as { allowances_charges: unknown }).allowances_charges = null;
              d.taxes = [{ code: "S10", base: "110.00", amount: "11.00" }];
            },
          ),
        ),
      ),
    ).toEqual(["ibg-20:invalid_value"]);
    // A row outside the types, first or last: its GST isn't known, so the
    // rows' sum (ibr-co-14) isn't tested. A row in its place with GST 1.00
    // would pass it.
    for (const order of [0, 1])
      expect(
        rules(
          refused(
            figuresDoc(
              [
                { net: "100.00", gst: "10.00" },
                { net: "50.00", gst: "5.00" },
              ],
              T("150.00", "16.00", "166.00"),
              (d) => {
                const row = { code: "S10", base: "150.00", amount: "15.00" };
                d.taxes = (order === 0 ? [null, row] : [row, null]) as never;
              },
            ),
          ),
        ),
      ).toEqual(["ibg-23:invalid_value"]);
    // A bad percent on a code hides the checks of its items' GST and rows.
    expect(
      refusalsOf(
        refused(
          doc("multi-rate", (d) => {
            (d.tax_codes[0] as TaxCode).percent = "1O";
            ((d.lines as Line[])[0] as Line).tax.amount = "12.00";
          }),
        ),
      ),
    ).toEqual([["decimal", "not_a_decimal", ["/tax_codes/0/percent"]]]);
  });
});

describe("what toUbl writes", () => {
  const sellerTaxScheme = (xml: string) =>
    /<cac:AccountingSupplierParty>[\s\S]*?<\/cac:AccountingSupplierParty>/
      .exec(xml)?.[0]
      .match(/<cac:PartyTaxScheme>[\s\S]*?<\/cac:PartyTaxScheme>/)?.[0];
  const outOfScope = (change: (d: BookkeeDocument) => void = () => {}) =>
    doc("payment", (d) => {
      d.tax_codes = [{ id: "O", category: "GST", rate: "out_of_scope" }];
      for (const l of d.lines ?? []) l.tax = { code: "O", amount: "0.00" };
      d.taxes = [{ code: "O", base: "179.90", amount: "0.00" }];
      d.totals = { lines: "179.90", net: "179.90", tax: "0.00", total: "179.90", due: "179.90" };
      change(d);
    });

  test("each line's item fields: name, description, ids, barcode and origin", () => {
    const out = ok(doc("lines-and-items"));
    const item = /<cac:Item>[\s\S]*?<\/cac:Item>/.exec(out.xml)?.[0];
    expect(item).toContain("<cbc:Description>Wall bracket, steel</cbc:Description>");
    expect(item).toContain("<cbc:Name>Wall bracket</cbc:Name>");
    expect(item).toMatch(/<cac:BuyersItemIdentification>\s*<cbc:ID>STAT-009</);
    expect(item).toMatch(/<cac:SellersItemIdentification>\s*<cbc:ID>WB-100</);
    expect(item).toMatch(
      /<cac:StandardItemIdentification>\s*<cbc:ID schemeID="0160">09312345678907</,
    );
    expect(item).toMatch(/<cac:OriginCountry>\s*<cbc:IdentificationCode>AU</);
    const at = (step: string) => out.paths[`/Invoice/cac:InvoiceLine[1]/cac:Item[1]/${step}`];
    expect([
      at("cbc:Name[1]"),
      at("cbc:Description[1]"),
      at("cac:SellersItemIdentification[1]/cbc:ID[1]"),
      at("cac:BuyersItemIdentification[1]/cbc:ID[1]"),
      at("cac:StandardItemIdentification[1]/cbc:ID[1]"),
      at("cac:OriginCountry[1]/cbc:IdentificationCode[1]"),
      at("cac:ClassifiedTaxCategory[1]/cbc:Percent[1]"),
    ]).toEqual([
      "/lines/0/name",
      "/lines/0/description",
      "/lines/0/sku",
      "/lines/0/buyer_item_id",
      "/lines/0/barcode/value",
      "/lines/0/origin_country",
      "/tax_codes/0/percent",
    ]);
    // A barcode scheme by name is written as its ICD code; the second line has
    // only its name.
    const gtin = ok(
      doc(
        "lines-and-items",
        (d) => ((d.lines?.[0] as Line).barcode = { scheme: "0160", value: "1" }),
      ),
    );
    expect(gtin.xml).toContain('<cbc:ID schemeID="0160">1</cbc:ID>');
    const second = [...out.xml.matchAll(/<cac:Item>[\s\S]*?<\/cac:Item>/g)][1]?.[0];
    expect(second).toContain("<cbc:Name>Installation labour</cbc:Name>");
    expect(second).not.toContain("Description");
    expect(second).not.toContain("Identification>");
  });

  test("the bookkeeping and the narration are ignored, and never XML-checked", () => {
    const plain = ok(doc("allowances-charges"));
    const coded = ok(
      doc("allowances-charges", (d) => {
        const bookkeeping = {
          account: "200 \u0007",
          project: "Fit-out",
          cost_centre: "CC-1",
          tracking: [{ category: "Region", option: "North\u0001" }],
        };
        for (const line of d.lines ?? []) line.bookkeeping = bookkeeping;
        for (const ac of d.allowances_charges ?? []) ac.bookkeeping = bookkeeping;
        d.narration = "Office fit-out \u0007";
      }),
    );
    expect(coded.xml).toBe(plain.xml);
    expect(coded.report).toEqual(plain.report);
    // A tax code's name is the ledger's: not written either.
    const named = ok(doc("payment", (d) => ((d.tax_codes[0] as TaxCode).name = "GST \u0007")));
    expect(named.xml).toBe(ok(doc("payment")).xml);
  });

  test("a digital wallet is written as code ZZZ, its text, address and memo", () => {
    const means = (xml: string) => /<cac:PaymentMeans>[\s\S]*?<\/cac:PaymentMeans>/.exec(xml)?.[0];
    const out = ok(doc("wallet"));
    expect(means(out.xml)).toMatch(
      /<cbc:PaymentMeansCode name="USDC on ethereum">ZZZ<\/cbc:PaymentMeansCode>\s*<cbc:PaymentID>INV-1008<\/cbc:PaymentID>\s*<cac:PayeeFinancialAccount>\s*<cbc:ID>0x0000000000000000000000000000000000000001<\/cbc:ID>\s*<\/cac:PayeeFinancialAccount>/,
    );
    expect(derivedOf(out, "ibt-082")).toEqual(["/payment/means/0/text=USDC on ethereum"]);
    expect(derivedOf(out, "ibt-083")).toEqual(["/payment/means/0/wallet/memo=INV-1008"]);
    expect(derivedOf(out, "ibt-081")).toEqual([]);
    expect(out.paths["/Invoice/cac:PaymentMeans[1]/cac:PayeeFinancialAccount[1]/cbc:ID[1]"]).toBe(
      "/payment/means/0/wallet/address",
    );
    expect(out.paths["/Invoice/cac:PaymentMeans[1]/cbc:PaymentID[1]"]).toBe(
      "/payment/means/0/wallet/memo",
    );
    const wallet = (
      change: (m: PaymentMeans) => void,
      d: (x: BookkeeDocument) => void = () => {},
    ) =>
      doc("wallet", (x) => {
        change(x.payment?.means?.[0] as PaymentMeans);
        d(x);
      });
    // No code: ZZZ, derived. A text given is the name, and nothing is derived for it.
    const noCode = ok(wallet((m) => delete m.code));
    expect(means(noCode.xml)).toContain(">ZZZ</cbc:PaymentMeansCode>");
    expect(derivedOf(noCode, "ibt-081")).toEqual(["/payment/means/0/code=ZZZ"]);
    const text = ok(wallet((m) => (m.text = "Stablecoin")));
    expect(means(text.xml)).toContain('<cbc:PaymentMeansCode name="Stablecoin">ZZZ<');
    expect(derivedOf(text, "ibt-082")).toEqual([]);
    // The payment reference, when given, is the payment id: the memo isn't.
    const reference = ok(
      wallet(
        () => {},
        (x) => ((x.payment as { reference?: string }).reference = "REF-9"),
      ),
    );
    expect(means(reference.xml)).toContain("<cbc:PaymentID>REF-9</cbc:PaymentID>");
    expect(derivedOf(reference, "ibt-083")).toEqual([]);
    // No memo and no reference: no payment id.
    const noMemo = ok(wallet((m) => delete m.wallet?.memo));
    expect(means(noMemo.xml)).not.toContain("PaymentID");
    // A credit note's due date is in its first means, the wallet too.
    const cn = ok(
      wallet(
        () => {},
        (x) => {
          x.type = "credit_note";
          x.preceding = [{ number: "INV-1001" }];
        },
      ),
    );
    expect(cn.xml).toContain("<cbc:PaymentDueDate>2026-12-28</cbc:PaymentDueDate>");
  });

  test("a wallet with no network, token or address, another code, or an account beside it, is refused", () => {
    const at = (change: (m: PaymentMeans) => void) =>
      refusalsOf(refused(doc("wallet", (x) => change(x.payment?.means?.[0] as PaymentMeans))));
    const w = (m: PaymentMeans) => m.wallet as unknown as Record<string, unknown>;
    expect(at((m) => delete w(m).network)).toEqual([
      ["ibt-082", "missing_term", ["/payment/means/0/wallet/network"]],
    ]);
    expect(at((m) => (w(m).token = " "))).toEqual([
      ["ibt-082", "missing_term", ["/payment/means/0/wallet/token"]],
    ]);
    expect(at((m) => delete w(m).address)).toEqual([
      ["ibt-084", "missing_term", ["/payment/means/0/wallet/address"]],
    ]);
    expect(refusalsOf(refused(doc("refusal-wallet")))).toEqual([
      ["ibt-084", "missing_term", ["/payment/means/0/wallet/address"]],
    ]);
    expect(at((m) => (m.code = "30"))).toEqual([
      ["ibt-081", "invalid_value", ["/payment/means/0/code", "/payment/means/0/wallet"]],
    ]);
    expect(at((m) => (m.account = { id: "12345678" }))).toEqual([
      ["ibt-084", "invalid_value", ["/payment/means/0/account", "/payment/means/0/wallet"]],
    ]);
    expect(at((m) => (m.bpay = { biller_code: "123456" }))).toEqual([
      ["ibt-084", "invalid_value", ["/payment/means/0/bpay", "/payment/means/0/wallet"]],
    ]);
    // Each fault at once.
    expect(
      at((m) => {
        delete w(m).network;
        delete w(m).token;
        delete w(m).address;
        m.code = "58";
        m.account = { id: "1" };
      }).map(([rule, reason]) => `${rule}:${reason}`),
    ).toEqual([
      "ibt-082:missing_term",
      "ibt-082:missing_term",
      "ibt-084:missing_term",
      "ibt-081:invalid_value",
      "ibt-084:invalid_value",
    ]);
  });

  test("each party's GST identifier is its tax_id as given; a GST branch identifier is refused", () => {
    const seller = (value: string) =>
      ok(
        doc("payment", (d) => {
          d.supplier = { ...d.supplier, tax_id: { scheme: "AU:ABN", value } };
        }),
      );
    // Spaced, it is written as given: PINT tests no format here.
    expect(sellerTaxScheme(seller("51 100 000 170").xml)).toContain(
      "<cbc:CompanyID>51 100 000 170</cbc:CompanyID>",
    );
    // The ABN and its GST branch, as 14 digits.
    const branch = doc("payment", (d) => {
      d.supplier = {
        ...d.supplier,
        tax_id: { scheme: "AU:ABN", value: "51100000170001" },
        endpoint: { scheme: "0151", value: "51100000170" },
        identifiers: [{ scheme: "AU:ABN", value: "51100000170", legal: true }],
      };
    });
    expect(sellerTaxScheme(ok(branch).xml)).toContain(
      "<cbc:CompanyID>51100000170001</cbc:CompanyID>",
    );
    const buyer = ok(
      doc("payment", (d) => {
        d.buyer = { ...d.buyer, tax_id: { scheme: "AU:ABN", value: "89 111 111 111" } };
      }),
    );
    expect(buyer.xml).toContain("<cbc:CompanyID>89 111 111 111</cbc:CompanyID>");
    // A GST branch goes in tax_id.value: as an identifier, it is refused.
    const asIdentifier = refused(
      doc("payment", (d) => {
        d.supplier = {
          ...d.supplier,
          identifiers: [{ scheme: "AU:GST_BRANCH", value: "001" }],
        };
        d.buyer = { ...d.buyer, identifiers: [{ scheme: "AU:GST_BRANCH", value: "002" }] };
      }),
    );
    expect(refusalsOf(asIdentifier)).toEqual([
      ["ibt-031", "invalid_value", ["/supplier/identifiers/0/scheme"]],
      ["ibt-048", "invalid_value", ["/buyer/identifiers/0/scheme"]],
    ]);
    expect(asIdentifier.refusals[0]?.message).toBe(
      "The seller's GST branch belongs in tax_id.value, as the ABN and the branch together (14 digits)",
    );
  });

  test("a seller whose every line and breakdown row is O gets no GST tax scheme", () => {
    const out = ok(
      outOfScope((d) => {
        d.supplier = { ...d.supplier, tax_id: { scheme: "AU:ABN", value: "51100000170" } };
      }),
    );
    expect(sellerTaxScheme(out.xml)).toBeUndefined();
    // The ABN still gives the endpoint and the legal entity identifier.
    expect(out.xml).toContain('<cbc:EndpointID schemeID="0151">51100000170</cbc:EndpointID>');
    expect(out.xml).toContain('<cbc:CompanyID schemeID="0151">51100000170</cbc:CompanyID>');
    expect(out.report.warnings).toContainEqual(
      expect.objectContaining({ code: "W_NOT_WRITTEN", pointer: "/supplier/tax_id" }),
    );
    // The buyer keeps its own.
    expect(out.xml).toContain("<cbc:CompanyID>99000000032</cbc:CompanyID>");
    // With no tax id there is nothing to leave out, and no warning.
    const none = ok(
      outOfScope((d) => {
        d.supplier = {
          ...d.supplier,
          tax_id: undefined,
          identifiers: [{ scheme: "AU:ABN", value: "51100000170" }],
        };
      }),
    );
    expect(sellerTaxScheme(none.xml)).toBeUndefined();
    expect(none.report.warnings.map((w) => w.pointer)).not.toContain("/supplier/tax_id");
    // A seller whose tax id would be its only identifier keeps it, so ibr-co-26
    // holds (ibt-029, ibt-030 or ibt-031): an overseas seller with a foreign tax id.
    const overseas = (identifiers: NonNullable<BookkeeDocument["supplier"]>["identifiers"]) =>
      ok(
        outOfScope((d) => {
          d.supplier = {
            name: "Example Overseas Supplier Ltd",
            address: { country: "GB" },
            endpoint: { scheme: "0088", value: "5060012349998" },
            tax_id: { scheme: "TAX", value: "GB123456789" },
            identifiers,
          };
        }),
      );
    const only = overseas([]);
    expect(sellerTaxScheme(only.xml)).toContain("<cbc:CompanyID>GB123456789</cbc:CompanyID>");
    expect(only.report.warnings.map((w) => w.pointer)).not.toContain("/supplier/tax_id");
    // With a seller identifier (ibt-029) as well, it is left out.
    const identified = overseas([{ scheme: "GLN", value: "5060012349998" }]);
    expect(sellerTaxScheme(identified.xml)).toBeUndefined();
    expect(identified.xml).toContain('<cbc:ID schemeID="0088">5060012349998</cbc:ID>');
    expect(identified.report.warnings).toContainEqual(
      expect.objectContaining({ code: "W_NOT_WRITTEN", pointer: "/supplier/tax_id" }),
    );
    // One line in GST scope beside an O line fails PINT's O rules (o-11, o-12): refused.
    const mixed = refused(
      doc("payment", (d) => {
        const line = d.lines?.[0] as Line;
        d.tax_codes.push({ id: "O", category: "GST", rate: "out_of_scope" });
        d.lines = [line, { ...line, tax: { code: "O", amount: "0.00" } }];
        d.taxes = [...(d.taxes ?? []), { code: "O", base: "179.90", amount: "0.00" }];
        d.totals = { lines: "359.80", net: "359.80", tax: "17.99", total: "377.79", due: "377.79" };
      }),
    );
    expect(refusalsOf(mixed)).toEqual([
      ["aligned-ibrp-o-11-aunz", "invalid_value", ["/lines/1/tax", "/taxes/0", "/lines/0/tax"]],
      ["aligned-ibrp-o-12-aunz", "invalid_value", ["/lines/1/tax", "/lines/0/tax"]],
    ]);
    // O lines beside a charge at 10% fail PINT's O rules (o-11, o-14): refused.
    const charged = refused(
      outOfScope((d) => {
        d.tax_codes.push({ id: "S10", category: "GST", rate: "standard", percent: "10" });
        d.allowances_charges = [acOf("charge", { net: "10.00", gst: "1.00" })];
        delete d.taxes;
        d.totals = {
          lines: "179.90",
          charges: "10.00",
          net: "189.90",
          tax: "1.00",
          total: "190.90",
          due: "190.90",
        };
      }),
    );
    expect(refusalsOf(charged)).toEqual([
      ["aligned-ibrp-o-11-aunz", "invalid_value", ["/lines/0/tax", "/allowances_charges/0/tax"]],
      ["aligned-ibrp-o-14-aunz", "invalid_value", ["/lines/0/tax", "/allowances_charges/0/tax"]],
    ]);
  });

  test("a credit note writes its project as a type-50 document reference and its due date in payment means", () => {
    const d = doc("credit-note-two-references", (x) => {
      x.references = { ...x.references, project: "PRJ-9" };
      x.due_date = "2027-01-12";
      x.payment = { means: [{ code: "30", account: { id: "12345678" } }] };
    });
    const out = ok(d);
    expect(out.xml).toContain("<cbc:DocumentTypeCode>50</cbc:DocumentTypeCode>");
    expect(out.xml).toContain("<cbc:PaymentDueDate>2027-01-12</cbc:PaymentDueDate>");
    expect(out.xml).not.toContain("<cbc:DueDate>");
    expect(out.xml).not.toContain("ProjectReference");
    expect(toJson(out.xml).document.references?.project).toBe("PRJ-9");
  });

  test("a credit note paid by BPAY carries its due date; a preceding reference needs a number", () => {
    const out = ok(
      doc("credit-note-two-references", (d) => {
        d.due_date = "2027-01-12";
        d.payment = {
          means: [
            { bpay: { biller_code: "123456", crn: "2001000019" } },
            { account: { id: "12345678" } },
          ],
        };
        d.preceding = [{ issue_date: "2026-11-28" }, { number: "INV-1001" }];
      }),
    );
    // BPAY, as A-NZ Guidance Note 02: code 30, the CRN, the biller code at branch BPAY.
    expect(out.xml).toMatch(
      /<cbc:PaymentMeansCode>30<\/cbc:PaymentMeansCode>\s*<cbc:PaymentDueDate>2027-01-12<\/cbc:PaymentDueDate>\s*<cbc:PaymentID>2001000019<\/cbc:PaymentID>\s*<cac:PayeeFinancialAccount>\s*<cbc:ID>123456<\/cbc:ID>\s*<cac:FinancialInstitutionBranch>\s*<cbc:ID>BPAY</,
    );
    expect(out.xml.match(/<cac:BillingReference>/g)?.length).toBe(1);
  });

  test("a credit note without preceding invoices is written, with a warning", () => {
    const out = ok(doc("credit-note-two-references", (d) => delete d.preceding));
    expect(out.report.warnings.map((w) => w.code)).toEqual(["W_NO_PRECEDING"]);
  });

  test("terms with no UBL place are reported, not invented", () => {
    const out = ok(
      doc("credit-note-two-references", (d) => {
        d.references = {
          purchase_order: "PO-7781",
          sales_order: "SO-1",
          others: [{ label: "job", value: "J-1" }],
        };
        delete d.references.purchase_order;
        d.references.buyer_reference = "n/a";
        d.attachments = [{ role: "source", media_type: "application/pdf", sha256: "0".repeat(64) }];
        d.due_date = "2027-01-12";
        d.supplier = {
          ...d.supplier,
          address: { lines: ["1", "2", "3", "4"], country: "AU" },
        };
      }),
    );
    expect(out.report.warnings.map((w) => w.detail)).toEqual([
      "A sales order reference needs a purchase order reference in UBL",
      "Other references have no PINT term",
      "Attachments are references by hash; their bytes are not in the document",
      "A credit note's due date is written in its payment means; there are none",
      "More than three address lines: the rest are joined into the address line",
    ]);
    expect(out.xml).toContain("<cbc:Line>3, 4</cbc:Line>");
  });

  test("a scheme with no ISO 6523 code is refused under the rule where it is, never dropped", () => {
    for (const target of ["pint-aunz@1.1.3", "pint-aunz@1.1.4"] as const) {
      const refused = (edit: (d: BookkeeDocument) => void) => {
        const out = toUbl(doc("payment", edit), { target });
        if (out.ok) throw new Error("expected a refusal");
        return out.refusals.map((r) => [r.rule, r.pointers]);
      };
      const ids =
        (party: "supplier" | "buyer", ...more: object[]) =>
        (d: BookkeeDocument) => {
          d[party] = {
            ...d[party],
            identifiers: [...(d[party]?.identifiers ?? []), ...more],
          } as never;
        };
      const n = (party: "supplier" | "buyer") =>
        (doc("payment")[party] as { identifiers?: unknown[] }).identifiers?.length ?? 0;
      expect(refused(ids("supplier", { scheme: "AU:ACN", value: "004085616" }))).toEqual([
        ["ibr-cl-10", [`/supplier/identifiers/${n("supplier")}/scheme`]],
      ]);
      expect(refused(ids("buyer", { scheme: "SEPA", value: "DE98ZZZ09999999999" }))).toEqual([
        ["ibr-cl-10", [`/buyer/identifiers/${n("buyer")}/scheme`]],
      ]);
      expect(
        refused(ids("supplier", { scheme: "SEPA", value: "DE98ZZZ09999999999", legal: true })),
      ).toEqual([["ibr-cl-11", [`/supplier/identifiers/${n("supplier")}/scheme`]]]);
      expect(
        refused((d) => {
          d.delivery = { ...d.delivery, location: { id: { scheme: "AU:ACN", value: "x" } } };
        }),
      ).toEqual([["ibr-cl-26", ["/delivery/location/id/scheme"]]]);
    }
  });

  test("a SEPA creditor identifier is the seller's identifier as given", () => {
    const d = doc("payment", (d) => {
      d.supplier = {
        ...d.supplier,
        identifiers: [
          ...(d.supplier?.identifiers ?? []),
          { scheme: "SEPA", value: "DE98ZZZ09999999999" },
        ],
      } as never;
    });
    for (const target of ["pint-aunz@1.1.3", "pint-aunz@1.1.4"] as const) {
      const out = toUbl(d, { target });
      if (!out.ok) throw new Error(JSON.stringify(out.refusals));
      expect(out.xml).toContain('<cbc:ID schemeID="SEPA">DE98ZZZ09999999999</cbc:ID>');
    }
  });

  test("a seller in AU with an ABN endpoint and no legal registration is refused under aligned-ibr-001-aunz", () => {
    // Observed at both targets: the UBL with no CompanyID fails aligned-ibr-001-aunz alone.
    const d = doc("payment", (d) => {
      const { tax_id: _, ...rest } = d.supplier ?? {};
      d.supplier = { ...rest, endpoint: { scheme: "0151", value: "51824753556" } } as never;
    });
    for (const target of ["pint-aunz@1.1.3", "pint-aunz@1.1.4"] as const) {
      const out = toUbl(d, { target });
      expect(out.ok ? [] : out.refusals.map((r) => [r.rule, r.reason, r.pointers])).toEqual([
        ["aligned-ibr-001-aunz", "missing_term", ["/supplier/identifiers"]],
      ]);
    }
  });

  test("two legal registration identifiers for a party are refused", () => {
    for (const [party, rule, ibt] of [
      ["supplier", "ibr-100", "ibt-030"],
      ["buyer", "ibr-103", "ibt-047"],
    ] as const) {
      const d = doc("payment", (d) => {
        d[party] = {
          ...d[party],
          identifiers: [
            ...(d[party]?.identifiers ?? []),
            { scheme: "AU:ABN", value: "51100000170", legal: true },
            { scheme: "NZ:NZBN", value: "9429041234567", legal: true },
          ],
        } as never;
      });
      const n = (doc("payment")[party] as { identifiers?: unknown[] }).identifiers?.length ?? 0;
      for (const [target, name] of [
        ["pint-aunz@1.1.3", ibt],
        ["pint-aunz@1.1.4", rule],
      ] as const) {
        const out = toUbl(d, { target });
        if (out.ok) throw new Error("expected a refusal");
        expect(out.refusals.find((r) => r.rule === name)?.pointers).toEqual([
          `/${party}/identifiers/${n}`,
          `/${party}/identifiers/${n + 1}`,
        ]);
      }
    }
  });

  test("a customer account is written as a buyer identifier once", () => {
    const out = ok(doc("parties"));
    expect(out.xml.match(/CUST-0042/g)?.length).toBe(1);
    const extra = ok(
      doc(
        "header-and-references",
        (d) => (d.references = { ...d.references, customer_account: "C-9" }),
      ),
    );
    expect(extra.xml).toContain("<cbc:ID>C-9</cbc:ID>");
  });

  test("validation-only mode only applies to a supplier with no ABN or NZBN", () => {
    const out = ok(doc("payment"), { ...TARGET, validationOnly: true });
    expect(out.validationOnly).toBe(true);
    expect(out.ignorable).toEqual([]);
    expect(out.xml).toContain('<cbc:EndpointID schemeID="0151">51824753556</cbc:EndpointID>');
  });

  test("validation-only mode leaves out ibt-034 and ibt-030, and writes no placeholder country", () => {
    const honey = doc("validation-only-no-country");
    const out = ok(honey, { ...TARGET, validationOnly: true });
    const supplier = out.xml.slice(
      out.xml.indexOf("<cac:AccountingSupplierParty>"),
      out.xml.indexOf("</cac:AccountingSupplierParty>"),
    );
    expect(supplier).toContain("<cbc:StreetName>4 Hive Lane</cbc:StreetName>");
    expect(supplier).not.toContain("EndpointID");
    expect(supplier).not.toContain("cac:Country");
    expect(supplier).not.toContain("<cbc:CompanyID");
    expect(out.ignorable.map((i) => i.rule)).toEqual([
      "ibr-081",
      "ibr-co-26",
      "aligned-ibr-001-aunz",
      "aligned-ibr-002-aunz",
      "ibr-008",
      "ibr-009",
      "ibr-cl-14",
    ]);

    // Nothing printed for the seller's address: no PostalAddress at all.
    const bare = ok(
      doc("validation-only-no-country", (d) => {
        d.supplier = {
          name: "Quokka Hollow Honey",
        };
      }),
      { ...TARGET, validationOnly: true },
    );
    const bareSupplier = bare.xml.slice(
      bare.xml.indexOf("<cac:AccountingSupplierParty>"),
      bare.xml.indexOf("</cac:AccountingSupplierParty>"),
    );
    expect(bareSupplier).not.toContain("PostalAddress");
    expect(bareSupplier).not.toContain("<cbc:CompanyID");

    // A credit note's ibr-cl-14 location starts at its own root.
    const cn = ok(
      doc("validation-only-no-country", (d) => {
        d.type = "credit_note";
        delete d.due_date;
      }),
      { ...TARGET, validationOnly: true },
    );
    expect(
      cn.ignorable.at(-1)?.location?.startsWith("/CreditNote/cac:AccountingSupplierParty[1]/"),
    ).toBe(true);
  });

  test("without validation-only mode a missing seller country is refused", () => {
    const r = refused(doc("validation-only-no-country"));
    expect(refusalsOf(r)).toEqual([
      ["ibr-081", "seller_address_missing", ["/supplier/endpoint", "/supplier/tax_id"]],
      ["ibr-009", "missing_term", ["/supplier/address/country"]],
    ]);
    expect(r.refusals.map((x) => x.message)).toEqual([
      "No ABN or NZBN for the seller's electronic address (ibt-034)",
      "The seller country (ibt-040) is missing and can't be derived",
    ]);
  });

  test("isIgnorableFailure matches the rule, and the location prefix when there is one", () => {
    const ignorable = [
      { rule: "ibr-081" },
      {
        rule: "ibr-cl-14",
        location:
          "/Invoice/cac:AccountingSupplierParty[1]/cac:Party[1]/cac:PostalAddress[1]/cac:Country[1]/cbc:IdentificationCode[1]",
      },
    ];
    expect(
      isIgnorableFailure(
        { rule: "ibr-081", location: "/Invoice/cac:AccountingSupplierParty[1]/cac:Party[1]" },
        ignorable,
      ),
    ).toBe(true);
    expect(
      isIgnorableFailure(
        {
          rule: "ibr-cl-14",
          location:
            "/Invoice/cac:AccountingSupplierParty[1]/cac:Party[1]/cac:PostalAddress[1]/cac:Country[1]/cbc:IdentificationCode[1]",
        },
        ignorable,
      ),
    ).toBe(true);
    expect(
      isIgnorableFailure(
        {
          rule: "ibr-cl-14",
          location:
            "/Invoice/cac:AccountingCustomerParty[1]/cac:Party[1]/cac:PostalAddress[1]/cac:Country[1]/cbc:IdentificationCode[1]",
        },
        ignorable,
      ),
    ).toBe(false);
    expect(isIgnorableFailure({ rule: "ibr-062", location: "/Invoice" }, ignorable)).toBe(false);
    expect(isIgnorableFailure({ rule: "ibr-081", location: "/Invoice" }, [])).toBe(false);
  });

  test("unmapped fragments that no longer fit are reported, not forced in", () => {
    const d = doc("payment", (x) => {
      x.ext = {
        "org.peppol": {
          unmapped: [
            {
              path: "/Invoice/cac:Delivery[1]/cbc:ID[1]",
              xml: '<cbc:ID xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">GATE-1</cbc:ID>',
            },
            { path: "/Invoice/cbc:Nope[1]/@a", xml: 'a="1"' },
            { path: "/Invoice/cbc:Note[1]", xml: "<unclosed>" },
            { path: "/Invoice/cbc:ID[1]/@schemeName", xml: 'schemeName="&lt;3"' },
          ],
        },
      };
    });
    const out = ok(d);
    expect(out.report.warnings.map((w) => [w.code, w.pointer])).toEqual([
      ["W_UNMAPPED_NOT_PLACED", "/ext/org.peppol/unmapped/0"],
      ["W_UNMAPPED_NOT_PLACED", "/ext/org.peppol/unmapped/1"],
      ["W_UNMAPPED_NOT_PLACED", "/ext/org.peppol/unmapped/2"],
    ]);
    expect(out.xml).toContain('<cbc:ID schemeName="&lt;3">INV-1004</cbc:ID>');
    expect(out.report.preserved_unmapped).toBe(4);
  });

  test("a kept attribute is written only as exactly the one well-formed attribute its path names", () => {
    const payable = "/Invoice/cac:LegalMonetaryTotal[1]/cbc:PayableAmount[1]";
    const keep = (path: string, xml: string) =>
      toUbl(
        doc("multi-rate", (x) => {
          x.ext = { "org.peppol": { unmapped: [{ path, xml }] } };
        }),
        TARGET,
      );
    const refusedAs = (path: string, xml: string) => {
      const result = keep(path, xml);
      return result.ok ? [] : refusalsOf(result);
    };
    const unmapped = [["unmapped", "invalid_value", ["/ext/org.peppol/unmapped/0"]]];
    const xmlChar = [["xml-char", "invalid_value", ["/ext/org.peppol/unmapped/0"]]];
    // A second attribute after the one named, which would change the currency unchecked.
    expect(refusedAs(`${payable}/@zz`, 'currencyID="USD" x="y"')).toEqual(unmapped);
    // A name that isn't an attribute: the output wouldn't be well-formed.
    expect(refusedAs(`${payable}/@zz`, 'x y="1"')).toEqual(unmapped);
    // Markup closing the element, which would write a second, unchecked PayableAmount.
    expect(
      refusedAs(
        `${payable}/@zz`,
        `a='1'>999999.00</cbc:PayableAmount><cbc:PayableAmount currencyID="AUD"`,
      ),
    ).toEqual(unmapped);
    // A path whose name isn't an NCName, matched by the xml.
    expect(refusedAs(`${payable}/@zz"><x`, 'zz"><x="1"')).toEqual(unmapped);
    // One attribute, but not the one the path names.
    expect(refusedAs(`${payable}/@zz`, 'currencyID="USD"')).toEqual(unmapped);
    // A reference to a character XML can't hold.
    for (const ref of ["&#x110000;", "&#0;", "&#xD800;"]) {
      expect(refusedAs("/Invoice/cbc:ID[1]/@schemeName", `schemeName="a${ref}"`)).toEqual(xmlChar);
    }
    // A well-formed one is written as its path names it, its value escaped, and read back the same.
    const written = keep("/Invoice/cbc:ID[1]/@schemeName", "schemeName='a&quot;b&lt;c'");
    if (!written.ok) throw new Error(JSON.stringify(written.refusals));
    expect(written.xml).toContain('<cbc:ID schemeName="a&quot;b&lt;c">');
    expect(toJson(written.xml).document.ext?.["org.peppol"]?.unmapped).toEqual([
      { path: "/Invoice/cbc:ID[1]/@schemeName", xml: 'schemeName="a&quot;b&lt;c"' },
    ]);
  });

  test("a kept attribute the UBL 2.1 schema doesn't declare there is refused, as the validator's schema step fails it", () => {
    for (const [name, xml] of [
      ["Q{urn:x}b", 'Q{urn:x}b="2"'],
      ["xml:lang", 'xml:lang="en"'],
      ["c", 'c="3"'],
    ] as const) {
      const d = doc("payment", (x) => {
        x.ext = { "org.peppol": { unmapped: [{ path: `/Invoice/cbc:ID[1]/@${name}`, xml }] } };
      });
      const result = toUbl(d, TARGET);
      expect(result.ok ? [] : refusalsOf(result)).toEqual([
        ["unmapped", "invalid_value", ["/ext/org.peppol/unmapped/0"]],
      ]);
    }
  });

  test("an element its parent can't hold, as the UBL 2.1 schema has it, is refused, not written last", () => {
    for (const [path, xml] of [
      ["/Invoice/Q{urn:x}Z[1]", '<Z xmlns="urn:x">z</Z>'],
      [
        "/Invoice/cac:AccountingSupplierParty[1]/cac:Party[1]/Q{urn:x}A[1]",
        '<A xmlns="urn:x">1</A>',
      ],
      [
        "/Invoice/cac:Delivery[1]/cbc:Note[1]",
        '<cbc:Note xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">Leave at the gate</cbc:Note>',
      ],
    ] as const) {
      const d = doc("payment", (x) => {
        x.ext = { "org.peppol": { unmapped: [{ path, xml }] } };
      });
      const result = toUbl(d, TARGET);
      expect([path, result.ok ? [] : refusalsOf(result)]).toEqual([
        path,
        [["unmapped", "invalid_value", ["/ext/org.peppol/unmapped/0"]]],
      ]);
    }
  });
});

describe("light invoices (prose, one line, an ABN)", () => {
  // One line at 10%.
  const minimal = (totals: Partial<Totals>) =>
    doc("payment", (d) => {
      d.lines = [
        { name: "Labour and materials", net: "450.00", tax: { code: "S10", amount: "45.00" } },
      ];
      delete d.taxes;
      delete d.notes;
      d.totals = totals as Totals;
    });

  test("nothing the invoice doesn't state is filled in: no line is made from the totals", () => {
    const bare = doc("payment", (d) => {
      delete d.lines;
      delete d.taxes;
      d.totals = T("450.00", "45.00", "495.00");
    });
    expect(refusalsOf(refused(bare))).toEqual([["ibg-25", "missing_term", ["/lines"]]]);
    // A line with no tax gets none: not S from the GST.
    const unmarked = minimal(T("450.00", "45.00", "495.00"));
    drop(unmarked.lines?.[0], "tax");
    expect(refusalsOf(refused(unmarked))).toEqual([
      ["aligned-ibrp-050-aunz", "missing_tax_category", ["/lines/0/tax"]],
    ]);
  });

  test("a printed amount due is checked as given: no paid amount or carried balance is inferred", () => {
    const three = (due: string, paid?: string) =>
      minimal({ ...T("450.00", "45.00", "495.00"), due, ...(paid === undefined ? {} : { paid }) });
    for (const document of [three("295.00"), three("615.00"), three("600.00"), three("0.00")]) {
      const r = refused(document);
      expect(refusalsOf(r)).toEqual([
        ["ibr-co-16", "arithmetic", ["/totals/due", "/totals/total"]],
      ]);
      expect(r.warnings).toEqual([]);
    }
    // A printed paid amount is written as given.
    const paid = ok(three("295.00", "200.00"));
    expect(valuesOf(paid, "ibt-113")).toEqual([]);
    expect(paid.xml).toContain('<cbc:PrepaidAmount currencyID="AUD">200.00</cbc:PrepaidAmount>');
    // An amount due equal to the total: no paid amount is written.
    const unpaid = ok(three("495.00"));
    expect(unpaid.xml).not.toContain("PrepaidAmount");
    // The rows and the line sum are added; nothing else.
    const added = ok(minimal(T("450.00", "45.00", "495.00")));
    expect(added.report.derived.map((x) => x.ibt).filter((x) => /^ibt-1[01]\d$/.test(x))).toEqual([
      "ibt-118",
      "ibt-116",
      "ibt-117",
      "ibt-106",
      "ibt-115",
    ]);
  });
});

describe("base quantity (ibt-149, ibt-150)", () => {
  const line0 = (d: BookkeeDocument) => d.lines?.[0] as Line;
  const price = (xml: string) => xml.match(/<cac:Price>[\s\S]*?<\/cac:Price>/)?.[0] ?? "";

  test("a price per 100 is written with its base quantity, in the line's unit", () => {
    const out = ok(
      doc("payment", (d) => {
        line0(d).unit_price = "8995";
        line0(d).base_quantity = { value: "100" };
      }),
    );
    expect(price(out.xml)).toContain('<cbc:BaseQuantity unitCode="EA">100</cbc:BaseQuantity>');
    expect(out.report.derived.filter((x) => x.ibt === "ibt-150")).toEqual([
      expect.objectContaining({ value: "EA", pointer: "/lines/0/base_quantity/unit_code" }),
    ]);
    const given = ok(
      doc("payment", (d) => {
        line0(d).unit_price = "8995";
        line0(d).base_quantity = { value: "100", unit_code: "EA" };
      }),
    );
    expect(given.report.derived.some((x) => x.ibt === "ibt-150")).toBe(false);
    const back = toJson(given.xml).document.lines?.[0];
    expect([back?.unit_price, back?.base_quantity]).toEqual([
      "8995",
      { value: "100", unit: "each", unit_code: "EA" },
    ]);
  });

  test("no base quantity writes none", () => {
    expect(price(ok(doc("payment")).xml)).not.toContain("BaseQuantity");
  });

  test("a base quantity of zero or below is refused (ibr-087)", () => {
    for (const base of ["0", "-1", "0.000"]) {
      const bad = refused(doc("payment", (d) => (line0(d).base_quantity = { value: base })));
      expect(refusalsOf(bad)).toEqual([
        ["ibr-087", "invalid_value", ["/lines/0/base_quantity/value"]],
      ]);
      // With no price, none is worked out from it: no other refusal, such
      // as a negative price (ibr-027), comes of it.
      for (const quantity of ["2", undefined]) {
        const noPrice = refused(
          doc("payment", (d) => {
            const line = line0(d);
            delete line.unit_price;
            if (quantity === undefined) delete line.quantity;
            else line.quantity = quantity;
            line.base_quantity = { value: base };
          }),
        );
        expect(refusalsOf(noPrice)).toEqual([
          ["ibr-087", "invalid_value", ["/lines/0/base_quantity/value"]],
        ]);
      }
    }
  });

  test("a base quantity unit other than the quantity unit is refused (ibr-088)", () => {
    const bad = refused(
      doc("payment", (d) => {
        line0(d).base_quantity = { value: "1", unit_code: "HUR" };
      }),
    );
    expect(rules(bad)).toEqual(["ibr-088:invalid_value"]);
    // The unit code compared is the one written: mapped from the unit, else EA.
    const mapped = refused(
      doc("payment", (d) => {
        delete line0(d).unit_code;
        line0(d).unit = "hrs";
        line0(d).base_quantity = { value: "1", unit_code: "EA" };
      }),
    );
    expect(rules(mapped)).toEqual(["ibr-088:invalid_value"]);
    expect(mapped.refusals[0]?.message).toContain("its quantity unit is HUR");
  });

  test("an amount-only line with a base quantity: quantity 1, the price per the base quantity", () => {
    const out = ok(
      doc("payment", (d) => {
        delete line0(d).quantity;
        delete line0(d).unit_price;
        line0(d).base_quantity = { value: "100" };
      }),
    );
    expect(derivedOf(out, "ibt-129")).toEqual(["/lines/0/quantity=1"]);
    expect(derivedOf(out, "ibt-146")).toEqual(["/lines/0/unit_price=17990.00"]);
  });

  test("a base quantity that isn't a decimal is refused", () => {
    const bad = refused(doc("payment", (d) => (line0(d).base_quantity = { value: "ten" })));
    expect(refusalsOf(bad)).toEqual([
      ["decimal", "not_a_decimal", ["/lines/0/base_quantity/value"]],
    ]);
  });

  test("the line net is quantity × price ÷ base quantity (aligned-ibrp-053)", () => {
    // 2 × 89.95 is 179.90; a price per 100 left out of the base quantity is 100 times too much.
    const per100 = refused(doc("payment", (d) => (line0(d).unit_price = "8995")));
    expect(refusalsOf(per100)).toEqual([
      [
        "aligned-ibrp-053",
        "arithmetic",
        ["/lines/0/net", "/lines/0/quantity", "/lines/0/unit_price"],
      ],
    ]);
    expect(per100.refusals[0]?.message).toBe(
      "Line 1's net is 179.90; quantity × price + charges − allowances gives 17990.00",
    );
    const off = refused(
      doc("payment", (d) => {
        line0(d).unit_price = "9000";
        line0(d).base_quantity = { value: "100" };
      }),
    );
    expect(off.refusals[0]?.message).toBe(
      "Line 1's net is 179.90; quantity × price ÷ base quantity + charges − allowances gives 180.00",
    );
    expect(rules(off)).toEqual(["aligned-ibrp-053:arithmetic"]);
  });

  test("a price worked out from a derived net, per base quantity", () => {
    // gst-inclusive line 2: 10.00 less 0.91 is 9.09, for 2 at a base of 2.
    const out = ok(
      doc("gst-inclusive", (d) => ((d.lines?.[1] as Line).base_quantity = { value: "2" })),
    );
    expect(
      out.report.derived.find((x) => x.ibt === "ibt-146" && x.pointer === "/lines/1/unit_price"),
    ).toEqual(
      expect.objectContaining({
        value: "9.09",
        reason: "No price: the net ÷ the quantity × the base quantity",
      }),
    );
    // 9.09 × 2 ÷ 7 isn't exact: refused.
    expect(
      refusalsOf(
        refused(
          doc("gst-inclusive", (d) => {
            (d.lines?.[1] as Line).base_quantity = { value: "2" };
            (d.lines?.[1] as Line).quantity = "7";
          }),
        ),
      ),
    ).toEqual([["ibt-146", "missing_term", ["/lines/1/unit_price"]]]);
  });

  test("a credit note line carries the base quantity too", () => {
    const out = ok(
      doc("credit-note-two-references", (d) => {
        line0(d).unit_price = "600.00"; // 50.00 a box is 600.00 a dozen
        line0(d).base_quantity = { value: "12" };
      }),
    );
    expect(out.xml).toMatch(
      /<cac:CreditNoteLine>[\s\S]*<cbc:BaseQuantity unitCode="XBX">12<\/cbc:BaseQuantity>/,
    );
  });
});

describe("the rule that fires: renamed rules, row sums, blank strings and removed keys", () => {
  /** A value outside the 0.3 types, set at a key. */
  const put = (value: unknown, key: string, to: unknown) => {
    (value as Record<string, unknown>)[key] = to;
  };

  test("a line allowance or charge with no amount: the XSD fails first, ibt-136 and ibt-141", () => {
    const r = refused(
      doc("allowances-charges", (d) => {
        (d.lines?.[1] as Line).allowances_charges = [
          { kind: "allowance", reason: "Discount" },
          { kind: "charge", reason: "Freight" },
        ] as never;
        // The net is quantity × price with no allowance: 053 stays quiet.
        (d.lines?.[1] as Line).net = "60.00";
        (d.lines?.[1] as Line).tax = { code: "S10", amount: "6.00" };
        d.taxes = [{ code: "S10", base: "165.00", amount: "16.50" }];
        d.totals = {
          lines: "160.00",
          allowances: "10.00",
          charges: "15.00",
          net: "165.00",
          tax: "16.50",
          total: "181.50",
          due: "181.50",
        };
      }),
    );
    expect(refusalsOf(r)).toEqual([
      ["ibt-136", "missing_term", ["/lines/1/allowances_charges/0/amount"]],
      ["ibt-141", "missing_term", ["/lines/1/allowances_charges/1/amount"]],
    ]);
    expect(r.refusals.map((x) => /\((ibt-\d+)\)/.exec(x.message)?.[1])).toEqual([
      "ibt-136",
      "ibt-141",
    ]);
  });

  test("a printed zero-rated row whose base isn't its items' sum: the exact -08 rule alone", () => {
    // One item and one printed row in the category, its base a cent over.
    for (const [rate, code, c] of [
      ["free", "Z", "z"],
      ["input_taxed", "E", "e"],
      ["export", "G", "g"],
      ["out_of_scope", "O", "o"],
    ] as const) {
      const r = refused(
        figuresDoc([{ net: "50.00", gst: "0.00", code }], T("50.00", "0.00", "50.00"), (d) => {
          d.tax_codes = [{ id: code, category: "GST", rate }];
          d.taxes = [{ code, base: "50.01", amount: "0.00" }];
        }),
      );
      expect(refusalsOf(r)).toEqual([
        [`aligned-ibrp-${c}-08-aunz`, "arithmetic", ["/taxes/0/base", "/lines"]],
      ]);
    }
  });

  test("an S row's base: s-08 is named past 1.00 off, ibt-116 within it", () => {
    const at = (base: string) =>
      refusalsOf(
        refused(doc("multi-rate", (d) => ((d.taxes?.[0] as { base: string }).base = base))),
      );
    expect(at("102.00")).toEqual([
      ["aligned-ibrp-s-08-aunz", "arithmetic", ["/taxes/0/base", "/lines"]],
    ]);
    expect(at("100.50")).toEqual([["ibt-116", "arithmetic", ["/taxes/0/base", "/lines/0"]]]);
  });

  test("two printed rows for one rate", () => {
    // One code printed twice: ibt-118 at both codes, and the rows together
    // are twice the items' sums. Never written.
    const twice = refused(
      figuresDoc([{ net: "100.00", gst: "10.00" }], T("100.00", "20.00", "120.00"), (d) => {
        d.taxes = [
          { code: "S10", base: "100.00", amount: "10.00" },
          { code: "S10", base: "100.00", amount: "10.00" },
        ];
      }),
    );
    expect(refusalsOf(twice)).toEqual([
      ["ibt-118", "invalid_value", ["/taxes/1/code", "/taxes/0/code"]],
      ["ibt-116", "arithmetic", ["/taxes/0/base", "/taxes/1/base", "/lines/0"]],
      ["ibt-117", "arithmetic", ["/taxes/0/amount", "/taxes/1/amount", "/lines/0"]],
    ]);
    expect(twice.refusals[0]?.message).toBe(
      "Tax breakdown 2 is for tax code S10, as tax breakdown 1 is: give each code one row",
    );
    // Split between them, each row fails s-08 against the rate's items.
    expect(
      refusalsOf(
        refused(
          figuresDoc([{ net: "100.00", gst: "10.00" }], T("100.00", "10.00", "110.00"), (d) => {
            d.taxes = [
              { code: "S10", base: "60.00", amount: "6.00" },
              { code: "S10", base: "40.00", amount: "4.00" },
            ];
          }),
        ),
      ),
    ).toEqual([
      ["ibt-118", "invalid_value", ["/taxes/1/code", "/taxes/0/code"]],
      ["aligned-ibrp-s-08-aunz", "arithmetic", ["/taxes/0/base", "/lines"]],
      ["aligned-ibrp-s-08-aunz", "arithmetic", ["/taxes/1/base", "/lines"]],
    ]);
    // Two codes of one rate, a row each: merged into one row (see below).
    const twoCodes = (taxes: { code: string; base: string; amount: string }[]) =>
      figuresDoc(
        [
          { net: "100.00", gst: "10.00" },
          { net: "50.00", gst: "5.00", code: "S10B" },
        ],
        T("150.00", "15.00", "165.00"),
        (d) => {
          d.tax_codes.push({ id: "S10B", category: "GST", rate: "standard", percent: "10" });
          d.taxes = taxes;
        },
      );
    expect(
      rowsOf(
        ok(
          twoCodes([
            { code: "S10", base: "100.00", amount: "10.00" },
            { code: "S10B", base: "50.00", amount: "5.00" },
          ]),
        ),
      ),
    ).toEqual(["S 150.00/15.00"]);
    // A row is its code's: S10B's is added (50.00 × 10%, the GST total less
    // S10's), and written with S10's as one.
    const s10b = ok(twoCodes([{ code: "S10", base: "100.00", amount: "10.00" }]));
    expect(rowsOf(s10b)).toEqual(["S 150.00/15.00"]);
    expect(derivedOf(s10b, "ibt-118")).toEqual(["/taxes/1/code=S10B"]);
    // A row for the rate's items under one code isn't that code's: refused
    // there, and only there. S10B's row (the GST total less S10's) and the
    // row written (with S10B's added) follow from it, and aren't checked.
    expect(
      refusalsOf(refused(twoCodes([{ code: "S10", base: "150.00", amount: "15.00" }]))),
    ).toEqual([
      ["ibt-116", "arithmetic", ["/taxes/0/base", "/lines/0"]],
      ["ibt-117", "arithmetic", ["/taxes/0/amount", "/lines/0"]],
    ]);
    // Fixed to S10's own, it is written.
    expect(rowsOf(ok(twoCodes([{ code: "S10", base: "100.00", amount: "10.00" }])))).toEqual([
      "S 150.00/15.00",
    ]);
  });

  const blankCodes = (blank: string) => {
    expect(
      refusalsOf(
        refused(doc("payment", (d) => (((d.lines as Line[])[0] as Line).tax.code = blank))),
      ),
    ).toEqual([["aligned-ibrp-050-aunz", "missing_term", ["/lines/0/tax/code"]]]);
    const acs = refused(
      doc("allowances-charges", (d) => {
        for (const ac of d.allowances_charges ?? []) if (ac.tax) ac.tax.code = blank;
      }),
    );
    // A document allowance or charge with no category: aligned-ibrp-032-aunz
    // or -037-aunz fires, and the message names the code's term.
    // ("" is no value given: the code is missing, not blank.)
    const how =
      blank === ""
        ? ", which the document types require, (ibt-0) is missing and can't be derived"
        : " (ibt-0) is blank";
    expect(acs.refusals.map((x) => x.message)).toEqual([
      `The value at /allowances_charges/0/tax/code${how.replace("ibt-0", "ibt-095")}`,
      `The value at /allowances_charges/1/tax/code${how.replace("ibt-0", "ibt-102")}`,
    ]);
    expect(refusalsOf(acs)).toEqual([
      ["aligned-ibrp-032-aunz", "missing_term", ["/allowances_charges/0/tax/code"]],
      ["aligned-ibrp-037-aunz", "missing_term", ["/allowances_charges/1/tax/code"]],
    ]);
    expect(
      refusalsOf(refused(doc("payment", (d) => ((d.taxes?.[0] as { code: string }).code = blank)))),
    ).toEqual([["ibt-118", "missing_term", ["/taxes/0/code"]]]);
  };
  test("an empty tax code is missing: on a line, an allowance, a charge and a row", () => {
    blankCodes("");
  });
  test("a whitespace-only tax code is missing, and only missing", () => {
    blankCodes("  ");
    expect(
      refused(doc("payment", (d) => (((d.lines as Line[])[0] as Line).tax.code = " "))).refusals[0]
        ?.message,
    ).toBe("The value at /lines/0/tax/code (ibt-151) is blank");
  });

  const blankId = (blank: string) =>
    expect(
      refusalsOf(refused(doc("payment", (d) => ((d.tax_codes[0] as TaxCode).id = blank)))),
    ).toEqual([["tax_codes", "missing_term", ["/tax_codes/0/id"]]]);
  test("an empty tax code id is missing, and nothing is refused for the items that name it", () => {
    blankId("");
  });
  test("a whitespace-only tax code id is missing, and nothing is refused for its items", () => {
    blankId("  ");
  });

  test("a blank optional string is read as absent: the refusal for it missing fires", () => {
    const at = (change: (d: BookkeeDocument) => void, name = "payment") =>
      refusalsOf(refused(doc(name, change)));
    for (const blank of ["", "  "]) {
      expect(at((d) => (d.number = blank))).toEqual([["ibt-001", "missing_term", ["/number"]]]);
      expect(at((d) => (d.issue_date = blank))).toEqual([
        ["ibt-002", "missing_term", ["/issue_date"]],
      ]);
      expect(at((d) => ((d.supplier as { name: string }).name = blank))).toEqual([
        ["ibr-006", "missing_term", ["/supplier/name"]],
      ]);
      expect(at((d) => ((d.buyer as { name: string }).name = blank))).toEqual([
        ["ibr-007", "buyer_name_missing", ["/buyer/name"]],
      ]);
      expect(at((d) => ((d.lines?.[0] as Line).name = blank))).toEqual([
        ["ibr-025", "missing_term", ["/lines/0/name"]],
      ]);
      const references = ["/references/buyer_reference", "/references/purchase_order"];
      expect(at((d) => (d.references = { buyer_reference: blank }))).toEqual([
        ["aligned-ibrp-003", "missing_term", references],
      ]);
      expect(at((d) => (d.references = { purchase_order: blank }))).toEqual([
        ["aligned-ibrp-003", "missing_term", references],
      ]);
      // An amount due with a blank due date, or blank terms and no due date.
      expect(at((d) => (d.due_date = blank), "refusal-no-terms")).toEqual([
        ["aligned-ibrp-061", "missing_term", ["/due_date", "/payment/terms"]],
      ]);
      expect(
        at((d) => {
          delete d.due_date;
          (d.payment as { terms: string }).terms = blank;
        }),
      ).toEqual([["aligned-ibrp-061", "missing_term", ["/due_date", "/payment/terms"]]]);
    }
    // "n/a" is a buyer reference like any other.
    expect(ok(doc("multi-rate", (d) => (d.references = { buyer_reference: "n/a" }))).xml).toContain(
      "<cbc:BuyerReference>n/a</cbc:BuyerReference>",
    );
  });

  test("a key Bookkee 0.3 removed is refused at its pointer", () => {
    const at = (change: (d: BookkeeDocument) => void, name = "payment") =>
      refusalsOf(refused(doc(name, change)));
    expect(at((d) => put(d, "bookkeeping", { account: "200" }))).toEqual([
      ["type", "invalid_value", ["/bookkeeping"]],
    ]);
    expect(at((d) => put(d.lines?.[0], "item", { name: "Toner" }))).toEqual([
      ["ibg-31", "invalid_value", ["/lines/0/item"]],
    ]);
    expect(at((d) => put(d.totals, "prices_include_tax", false))).toEqual([
      ["ibg-22", "invalid_value", ["/totals/prices_include_tax"]],
    ]);
    expect(refused(doc("payment", (d) => put(d, "bookkeeping", {}))).refusals[0]?.message).toBe(
      "/bookkeeping was removed in Bookkee 0.3: see the CHANGELOG for what replaces it",
    );
  });

  test("0.2's inline tax on an item or row is refused at its own pointer", () => {
    const at = (change: (d: BookkeeDocument) => void, name = "payment") =>
      refusalsOf(refused(doc(name, change)));
    // Under the item's category term, or the row's code.
    const inline = { category: "GST", rate: "standard", percent: "10" };
    expect(at((d) => Object.assign(((d.lines as Line[])[0] as Line).tax, inline))).toEqual(
      ["category", "rate", "percent"].map((k) => [
        "ibt-151",
        "invalid_value",
        [`/lines/0/tax/${k}`],
      ]),
    );
    expect(
      at((d) => {
        put(d.allowances_charges?.[0]?.tax, "percent", "10");
        put(d.allowances_charges?.[1]?.tax, "category", "GST");
      }, "allowances-charges"),
    ).toEqual([
      ["ibt-095", "invalid_value", ["/allowances_charges/0/tax/percent"]],
      ["ibt-102", "invalid_value", ["/allowances_charges/1/tax/category"]],
    ]);
    expect(at((d) => Object.assign(d.taxes?.[0] as object, inline))).toEqual(
      ["category", "rate", "percent"].map((k) => ["ibt-118", "invalid_value", [`/taxes/0/${k}`]]),
    );
  });

  test("an option Bookkee 0.3 removed is refused, with no pointer", () => {
    for (const option of ["ownAbn", "ownName", "id"]) {
      const r = refused(doc("payment"), { ...TARGET, [option]: "x" } as ToUblOptions);
      expect(refusalsOf(r)).toEqual([["options", "invalid_value", []]]);
      expect(r.refusals[0]?.message).toBe(
        `The ${option} option was removed in Bookkee 0.3: the document gives every term itself`,
      );
    }
  });

  test("a document of another version with a removed option is refused for its version alone", () => {
    const r = refused(
      doc("payment", (d) => (d.bookkee = "0.2" as never)),
      { ...TARGET, ownAbn: "x" } as ToUblOptions,
    );
    expect(refusalsOf(r)).toEqual([["bookkee", "unsupported", ["/bookkee"]]]);
  });

  test("a 0.2 document is refused for its version alone, whatever else it holds", () => {
    const r = refused(
      doc("payment", (d) => {
        d.bookkee = "0.2" as never;
        drop(d, "tax_codes");
        put(d, "bookkeeping", { account: "200" });
        (d.lines as unknown[])[0] = {
          name: "Toner cartridge",
          item: { name: "Toner" },
          net: "179.90",
          tax: { category: "GST", rate: "standard", percent: "10", amount: "17.99" },
        };
        (d.taxes as unknown[])[0] = {
          category: "GST",
          rate: "standard",
          percent: "10",
          base: "179.90",
          amount: "17.99",
        };
        put(d.totals, "prices_include_tax", false);
      }),
    );
    expect(refusalsOf(r)).toEqual([["bookkee", "unsupported", ["/bookkee"]]]);
    expect(r.refusals[0]?.message).toBe(
      "The document is version 0.2: this converter reads 0.3 only",
    );
  });

  test("an unused tax code is checked: an S code needs a rate above 0; Z, E, G and O 0 or none", () => {
    const at = (code: TaxCode) =>
      refusalsOf(refused(doc("payment", (d) => d.tax_codes.push(code))));
    const P = "/tax_codes/1/percent";
    expect(at({ id: "S", category: "GST", rate: "standard" })).toEqual([
      ["tax_codes", "missing_term", [P]],
    ]);
    expect(at({ id: "S", category: "other", pint_category: "S" })).toEqual([
      ["tax_codes", "missing_term", [P]],
    ]);
    for (const percent of ["0", "-1"])
      expect(at({ id: "S", category: "GST", rate: "standard", percent })).toEqual([
        ["tax_codes", "invalid_value", [P]],
      ]);
    for (const rate of ["free", "input_taxed", "export", "out_of_scope"] as const)
      expect(at({ id: "X", category: "GST", rate, percent: "5" })).toEqual([
        ["tax_codes", "invalid_value", [P]],
      ]);
    const messages = [
      { id: "S", category: "GST", rate: "standard" },
      { id: "S", category: "GST", rate: "standard", percent: "0" },
      { id: "Z", category: "GST", rate: "free", percent: "5" },
    ].map(
      (code) =>
        refused(doc("payment", (d) => d.tax_codes.push(code as TaxCode))).refusals[0]?.message,
    );
    expect(messages).toEqual([
      "Tax code 2 (S) is standard-rated with no percent",
      "Tax code 2 (S) is standard-rated, whose rate is above 0; its rate is 0%",
      "Tax code 2 (Z) is in category Z, whose rate is 0; its rate is 5%",
    ]);
    // A rate of 0, or none, for the zero categories, and S above 0, pass;
    // a percent that isn't a decimal is refused as that alone.
    ok(
      doc("payment", (d) =>
        d.tax_codes.push(
          { id: "Z", category: "GST", rate: "free" },
          { id: "E", category: "GST", rate: "input_taxed", percent: "0" },
          { id: "O", category: "GST", rate: "out_of_scope", percent: "0.00" },
          { id: "S15", category: "other", pint_category: "S", percent: "15" },
        ),
      ),
    );
    expect(at({ id: "Z", category: "GST", rate: "free", percent: "x" })).toEqual([
      ["decimal", "not_a_decimal", [P]],
    ]);
  });

  test("an item's GST of the opposite sign to its net is refused; a zero GST passes", () => {
    const one = (f: Figures, totals: Totals) => figuresDoc([f], totals);
    const opposite = refused(one({ net: "0.04", gst: "-0.01" }, T("0.04", "0.00", "0.04")));
    expect(refusalsOf(opposite)).toEqual([["ibt-152", "arithmetic", ["/lines/0/tax/amount"]]]);
    expect(opposite.refusals[0]?.message).toBe(
      "Line 1's GST is -0.01: its net is 0.04, and its GST has the net's sign or is 0.00",
    );
    expect(
      refusalsOf(refused(one({ net: "-0.04", gst: "0.01" }, T("-0.04", "0.00", "-0.04")))),
    ).toEqual([["ibt-152", "arithmetic", ["/lines/0/tax/amount"]]]);
    // Given by its net and total: at both.
    const byTotal = refused(one({ net: "0.04", total: "0.03" }, T("0.04", "0.00", "0.04")));
    expect(refusalsOf(byTotal)).toEqual([
      ["ibt-152", "arithmetic", ["/lines/0/net", "/lines/0/total"]],
    ]);
    expect(byTotal.refusals[0]?.message).toBe(
      "Line 1's GST is -0.01, its total less its net: its net is 0.04, and its GST has the net's sign or is 0.00",
    );
    // A document allowance and charge: their own rate terms.
    expect(
      refusalsOf(
        refused(
          figuresDoc([{ net: "100.00", gst: "10.00" }], T("100.00", "10.00", "110.00"), (d) => {
            d.allowances_charges = [
              acOf("allowance", { net: "0.04", gst: "-0.01" }),
              acOf("charge", { net: "0.04", gst: "-0.01" }),
            ];
            d.totals = { ...T("100.00", "10.00", "110.00"), allowances: "0.04", charges: "0.04" };
          }),
        ),
      ),
    ).toEqual([
      ["ibt-096", "arithmetic", ["/allowances_charges/0/tax/amount"]],
      ["ibt-103", "arithmetic", ["/allowances_charges/1/tax/amount"]],
    ]);
    // A zero GST on a small net passes.
    ok(one({ net: "0.04", gst: "0.00" }, T("0.04", "0.00", "0.04")));
  });

  test("a barcode names an ISO 6523 scheme (ibr-064, ibr-cl-21); an origin is ISO 3166-1 (ibr-cl-15)", () => {
    const at = (change: (line: Line) => void) =>
      refusalsOf(refused(doc("lines-and-items", (d) => change(d.lines?.[0] as Line))));
    const S = "/lines/0/barcode/scheme";
    expect(at((l) => (l.barcode = { value: "09312345678907" }))).toEqual([
      ["ibr-064", "missing_term", [S]],
    ]);
    // A scheme name is no ICD code, seller_assigned included.
    expect(at((l) => (l.barcode = { scheme: "seller_assigned", value: "1" }))).toEqual([
      ["ibr-cl-21", "invalid_value", [S]],
    ]);
    // A Bookkee name UBL has no code for, an unallocated ICD and a made-up scheme.
    for (const scheme of ["AU:ACN", "0092", "XYZ"])
      expect(at((l) => (l.barcode = { scheme, value: "1" }))).toEqual([
        ["ibr-cl-21", "invalid_value", [S]],
      ]);
    expect(
      refused(
        doc(
          "lines-and-items",
          (d) => ((d.lines?.[0] as Line).barcode = { scheme: "XYZ", value: "1" }),
        ),
      ).refusals[0]?.message,
    ).toBe("Line 1's standard id scheme XYZ (ibt-157) isn't an ISO 6523 ICD code");
    // An ICD code is taken as given; a scheme name is none.
    for (const scheme of ["0160", "0088"])
      ok(doc("lines-and-items", (d) => ((d.lines?.[0] as Line).barcode = { scheme, value: "1" })));
    expect(at((l) => (l.barcode = { scheme: "GTIN", value: "1" }))).toEqual([
      ["ibr-cl-21", "invalid_value", ["/lines/0/barcode/scheme"]],
    ]);
    expect(at((l) => (l.origin_country = "UK"))).toEqual([
      ["ibr-cl-15", "invalid_value", ["/lines/0/origin_country"]],
    ]);
    for (const country of ["NZ", "1A", "XI"])
      ok(doc("lines-and-items", (d) => ((d.lines?.[0] as Line).origin_country = country)));
    // Two upper-case letters (or 1A), with nothing around them: a padded one
    // passes ibr-cl-15, which trims it, so it is refused at its term.
    for (const country of [" NZ", "NZ ", " 1A"])
      expect(at((l) => (l.origin_country = country))).toEqual([
        ["ibt-159", "invalid_value", ["/lines/0/origin_country"]],
      ]);
  });

  test("a payment reference beside BPAY alone is reported as not written", () => {
    const notWritten = (r: ToUblResult) =>
      r.report.warnings.filter((w) => w.code === "W_NOT_WRITTEN").map((w) => w.pointer);
    const bpay = (bpay: { biller_code: string; crn?: string }) => ({ code: "BPAY", bpay });
    const paid = (reference: string | undefined, means: PaymentMeans[]) =>
      ok(
        doc("payment", (d) => {
          d.payment = { terms: "7 days", means };
          if (reference !== undefined) d.payment.reference = reference;
        }),
      );
    const bank = { code: "30", account: { id: "12345678", branch: "062-000" } };
    // BPAY writes the CRN as the payment id, or none: the reference is in neither.
    for (const means of [
      [bpay({ biller_code: "123456", crn: "1004000017" })],
      [bpay({ biller_code: "123456" })],
      [bpay({ biller_code: "123456" }), bpay({ biller_code: "654321", crn: "99" })],
    ]) {
      const r = paid("REF-77", means);
      expect(notWritten(r)).toEqual(["/payment/reference"]);
      expect(r.report.warnings.find((w) => w.pointer === "/payment/reference")?.detail).toContain(
        "A-NZ Guidance Note 02",
      );
      expect(r.xml).not.toContain("REF-77");
    }
    // A bank means carries it.
    const beside = paid("REF-77", [bpay({ biller_code: "123456", crn: "99" }), bank]);
    expect(notWritten(beside)).toEqual([]);
    expect(beside.xml).toContain("<cbc:PaymentID>REF-77</cbc:PaymentID>");
    // A blank reference, or none, counts as none.
    for (const reference of [undefined, "", "  "])
      expect(notWritten(paid(reference, [bpay({ biller_code: "123456", crn: "99" })]))).toEqual([]);
  });

  describe("a payment reference displaced by a kept payment id (#53)", () => {
    const CBC = 'xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2"';
    const kept = (k: number, id: string) => ({
      path: `/Invoice/cac:PaymentMeans[${k}]/cbc:PaymentID`,
      xml: `<cbc:PaymentID ${CBC}>${id}</cbc:PaymentID>`,
    });
    const bank = (id: string) => ({ code: "30", account: { id, branch: "062-000" } });
    const paid = (
      reference: string | undefined,
      means: PaymentMeans[],
      unmapped: { path: string; xml: string }[],
    ) =>
      ok(
        doc("payment", (d) => {
          d.payment = { terms: "7 days", means };
          if (reference !== undefined) d.payment.reference = reference;
          if (unmapped.length > 0) d.ext = { "org.peppol": { unmapped } };
        }),
      );
    const notWritten = (r: ToUblResult) =>
      r.report.warnings.filter((w) => w.code === "W_NOT_WRITTEN").map((w) => [w.pointer, w.detail]);
    const paymentIds = (r: ToUblResult) =>
      (r.xml.match(/<cac:PaymentMeans>[\s\S]*?<\/cac:PaymentMeans>/g) ?? []).map(
        (m) => m.match(/<cbc:PaymentID>[^<]*<\/cbc:PaymentID>/g) ?? [],
      );

    test("one means with its own kept payment id: the reference is reported once", () => {
      const r = paid("REF-53", [bank("12345678")], [kept(1, "OWN-1")]);
      expect(notWritten(r)).toEqual([
        [
          "/payment/reference",
          "Not written: no payment means takes the payment reference as its payment id: payment means 1 writes the payment id kept at /ext/org.peppol/unmapped/0",
        ],
      ]);
      expect(paymentIds(r)).toEqual([["<cbc:PaymentID>OWN-1</cbc:PaymentID>"]]);
      expect(r.xml).not.toContain("REF-53");
    });

    test("every means with its own kept payment id, or BPAY: each is named", () => {
      const r = paid(
        "REF-53",
        [{ code: "BPAY", bpay: { biller_code: "123456", crn: "1004000017" } }, bank("12345678")],
        [kept(2, "OWN-2")],
      );
      expect(notWritten(r)).toEqual([
        [
          "/payment/reference",
          "Not written: no payment means takes the payment reference as its payment id: payment means 1 is BPAY; payment means 2 writes the payment id kept at /ext/org.peppol/unmapped/0 (BPAY carries the CRN as the payment id, A-NZ Guidance Note 02)",
        ],
      ]);
      expect(paymentIds(r)).toEqual([
        ["<cbc:PaymentID>1004000017</cbc:PaymentID>"],
        ["<cbc:PaymentID>OWN-2</cbc:PaymentID>"],
      ]);
      expect(r.xml).not.toContain("REF-53");
    });

    test("a second means without its own payment id writes the reference: no warning", () => {
      const r = paid("REF-53", [bank("12345678"), bank("87654321")], [kept(1, "OWN-1")]);
      expect(notWritten(r)).toEqual([]);
      expect(paymentIds(r)).toEqual([
        ["<cbc:PaymentID>OWN-1</cbc:PaymentID>"],
        ["<cbc:PaymentID>REF-53</cbc:PaymentID>"],
      ]);
    });

    test("a credit note with its own kept payment id: the reference is reported once", () => {
      const r = ok(
        doc("credit-note-two-references", (d) => {
          d.payment = { terms: "7 days", reference: "REF-53", means: [bank("12345678")] };
          d.ext = {
            "org.peppol": {
              unmapped: [
                { ...kept(1, "OWN-1"), path: "/CreditNote/cac:PaymentMeans[1]/cbc:PaymentID" },
              ],
            },
          };
        }),
      );
      expect(notWritten(r)).toEqual([
        [
          "/payment/reference",
          "Not written: no payment means takes the payment reference as its payment id: payment means 1 writes the payment id kept at /ext/org.peppol/unmapped/0",
        ],
      ]);
      expect(paymentIds(r)).toEqual([["<cbc:PaymentID>OWN-1</cbc:PaymentID>"]]);
      expect(r.xml).not.toContain("REF-53");
    });

    test("a wallet beside a means with its own kept payment id writes the reference: no warning", () => {
      const wallet = {
        wallet: {
          network: "ethereum",
          token: "USDC",
          address: "0x0000000000000000000000000000000000000001",
        },
      };
      const r = paid("REF-53", [bank("12345678"), wallet], [kept(1, "OWN-1")]);
      expect(notWritten(r)).toEqual([]);
      expect(paymentIds(r)).toEqual([
        ["<cbc:PaymentID>OWN-1</cbc:PaymentID>"],
        ["<cbc:PaymentID>REF-53</cbc:PaymentID>"],
      ]);
    });

    test("a wallet with its own kept payment id still writes the reference: refused, not reported", () => {
      const r = refused(
        doc("payment", (d) => {
          d.payment = {
            terms: "7 days",
            reference: "REF-53",
            means: [
              {
                wallet: {
                  network: "ethereum",
                  token: "USDC",
                  address: "0x0000000000000000000000000000000000000001",
                },
              },
            ],
          };
          d.ext = { "org.peppol": { unmapped: [kept(1, "OWN-1")] } };
        }),
      );
      expect(r.refusals).toEqual([
        {
          rule: "aligned-ibrp-065",
          reason: "invalid_value",
          kind: "structural",
          pointers: ["/ext/org.peppol/unmapped/0"],
          message:
            "The payment reference (ibt-083) occurs 2 times, a kept fragment among them; PINT A-NZ allows 1",
        },
      ]);
      expect(r.warnings.filter((w) => w.code === "W_NOT_WRITTEN")).toEqual([]);
    });

    test("a payment id kept second, beside the reference, is refused, not reported as displacing it", () => {
      const r = refused(
        doc("payment", (d) => {
          d.payment = { terms: "7 days", reference: "REF-53", means: [bank("12345678")] };
          d.ext = {
            "org.peppol": {
              unmapped: [
                { ...kept(1, "OWN-2"), path: "/Invoice/cac:PaymentMeans[1]/cbc:PaymentID[2]" },
              ],
            },
          };
        }),
      );
      expect(r.refusals).toEqual([
        {
          rule: "aligned-ibrp-065",
          reason: "invalid_value",
          kind: "structural",
          pointers: ["/ext/org.peppol/unmapped/0"],
          message:
            "The payment reference (ibt-083) occurs 2 times, a kept fragment among them; PINT A-NZ allows 1",
        },
      ]);
      expect(r.warnings.filter((w) => w.code === "W_NOT_WRITTEN")).toEqual([]);
    });

    test("BPAY alone keeps its own message", () => {
      const r = paid("REF-53", [{ code: "BPAY", bpay: { biller_code: "123456", crn: "99" } }], []);
      expect(notWritten(r)).toEqual([
        [
          "/payment/reference",
          "Not written: BPAY carries the CRN as the payment id (A-NZ Guidance Note 02), so the payment reference has no place",
        ],
      ]);
    });

    test("no reference, or a blank one, is never reported", () => {
      for (const reference of [undefined, "", "  "]) {
        const r = paid(reference, [bank("12345678")], [kept(1, "OWN-1")]);
        expect([reference, notWritten(r)]).toEqual([reference, []]);
        expect(paymentIds(r)).toEqual([["<cbc:PaymentID>OWN-1</cbc:PaymentID>"]]);
      }
    });
  });

  test("a wallet's fields with no UBL place are reported as not written", () => {
    const notWritten = (r: ToUblResult) =>
      r.report.warnings.filter((w) => w.code === "W_NOT_WRITTEN").map((w) => w.pointer);
    expect(notWritten(ok(doc("wallet")))).toEqual(["/payment/means/0/wallet/chain_id"]);
    const all = ok(
      doc("wallet", (d) => {
        const m = d.payment?.means?.[0] as PaymentMeans;
        (m.wallet as { token_contract?: string }).token_contract =
          "0x00000000000000000000000000000000000000aa";
        m.text = "Stablecoin";
        (d.payment as { reference?: string }).reference = "REF-9";
      }),
    );
    expect(notWritten(all)).toEqual(
      ["chain_id", "token_contract", "network", "token", "memo"].map(
        (k) => `/payment/means/0/wallet/${k}`,
      ),
    );
    // None given: none reported.
    const bare = ok(
      doc("wallet", (d) => {
        const w = d.payment?.means?.[0]?.wallet as { chain_id?: string; memo?: string };
        delete w.chain_id;
        delete w.memo;
      }),
    );
    expect(notWritten(bare)).toEqual([]);
  });

  test("an NZ buyer with an NZBN and no electronic address gets 0088:<NZBN>", () => {
    const out = ok(
      doc("payment", (d) => {
        d.buyer = {
          name: "Kauri Cafe Limited",
          identifiers: [{ scheme: "NZ:NZBN", value: "9429000000017" }],
          address: { country: "NZ" },
        };
      }),
    );
    expect(derivedOf(out, "ibt-049")).toEqual(["/buyer/endpoint=0088:9429000000017"]);
    expect(out.report.derived.find((x) => x.ibt === "ibt-049")?.reason).toBe(
      "Buyer electronic address from the buyer's NZBN",
    );
    expect(out.xml).toContain('<cbc:EndpointID schemeID="0088">9429000000017</cbc:EndpointID>');
  });

  test("a line with quantity 0, net 0 and no price gets price 0.00, recorded", () => {
    const out = ok(
      figuresDoc([], T("0.00", "0.00", "0.00"), (d) => {
        d.lines = [
          { name: "Free sample", quantity: "0", net: "0.00", tax: { code: "S10", amount: "0.00" } },
        ];
      }),
    );
    expect(derivedOf(out, "ibt-146")).toEqual(["/lines/0/unit_price=0.00"]);
    expect(out.xml).toContain('<cbc:PriceAmount currencyID="AUD">0.00</cbc:PriceAmount>');
  });

  test("aligned-ibrp-053 points at the figures the net came from", () => {
    expect(
      refusalsOf(refused(doc("payment", (d) => ((d.lines?.[0] as Line).unit_price = "80.00")))),
    ).toEqual([
      [
        "aligned-ibrp-053",
        "arithmetic",
        ["/lines/0/net", "/lines/0/quantity", "/lines/0/unit_price"],
      ],
    ]);
    // A net from the total and GST: at those.
    const r = refused(
      doc("payment", (d) => {
        d.lines = [
          {
            name: "Toner cartridge",
            quantity: "2",
            unit_price: "80.00",
            total: "197.89",
            tax: { code: "S10", amount: "17.99" },
          },
        ];
      }),
    );
    expect(refusalsOf(r)).toEqual([
      [
        "aligned-ibrp-053",
        "arithmetic",
        ["/lines/0/total", "/lines/0/tax/amount", "/lines/0/quantity", "/lines/0/unit_price"],
      ],
    ]);
  });
});

describe("one rate's codes merged; the rules that fire", () => {
  /** S10 and S10c, both standard at 10%: a ledger's two codes for one rate. */
  const S10C: TaxCode = { id: "S10c", category: "GST", rate: "standard", percent: "10" };
  type Row = { code: string; base: string; amount: string };
  const ROWS: Row[] = [
    { code: "S10", base: "100.00", amount: "10.00" },
    { code: "S10c", base: "50.00", amount: "5.00" },
  ];
  /** A line at S10 (100.00) and one at S10c (50.00), with these rows. */
  const twoCodes = (rows: Row[] = ROWS, change: (d: BookkeeDocument) => void = () => {}) =>
    figuresDoc(
      [
        { net: "100.00", gst: "10.00" },
        { net: "50.00", gst: "5.00", code: "S10c" },
      ],
      T("150.00", "15.00", "165.00"),
      (d) => {
        d.tax_codes.push(structuredClone(S10C));
        d.taxes = structuredClone(rows);
        change(d);
      },
    );

  test("two codes of one rate, a row each, are written as one row, their sums, recorded", () => {
    const out = ok(twoCodes());
    expect(rowsOf(out)).toEqual(["S 150.00/15.00"]);
    expect(out.xml.match(/<cac:TaxSubtotal>/g)?.length).toBe(1);
    const merged = out.report.derived.filter((x) => x.ibt === "ibt-116" || x.ibt === "ibt-117");
    expect(merged).toEqual([
      {
        ibt: "ibt-116",
        value: "150.00",
        reason: "Tax codes S10, S10c are one rate: one row, the sum of their rows' taxable amounts",
        pointer: "/taxes/0/base",
        from: ["/taxes/0/base", "/taxes/1/base"],
      },
      {
        ibt: "ibt-117",
        value: "15.00",
        reason: "Tax codes S10, S10c are one rate: one row, the sum of their rows' GST",
        pointer: "/taxes/0/amount",
        from: ["/taxes/0/amount", "/taxes/1/amount"],
      },
    ]);
    // At the first row's position: before a later row of another rate.
    const mixed = ok(
      figuresDoc(
        [
          { net: "100.00", gst: "10.00" },
          { net: "20.00", gst: "0.00", code: "Z" },
          { net: "50.00", gst: "5.00", code: "S10c" },
        ],
        T("170.00", "15.00", "185.00"),
        (d) => {
          d.tax_codes.push(structuredClone(S10C));
          d.taxes = [
            { code: "S10", base: "100.00", amount: "10.00" },
            { code: "Z", base: "20.00", amount: "0.00" },
            { code: "S10c", base: "50.00", amount: "5.00" },
          ];
        },
      ),
    );
    expect(rowsOf(mixed)).toEqual(["S 150.00/15.00", "Z 20.00/0.00"]);
  });

  test("the merged document reads back as one code a rate, and is written again", () => {
    const out = ok(twoCodes());
    const back = toJson(out.xml).document;
    expect(back.tax_codes.map((c) => c.id)).toEqual(["S10"]);
    expect(back.lines?.map((l) => l.tax.code)).toEqual(["S10", "S10"]);
    expect(back.taxes).toEqual([{ code: "S10", base: "150.00", amount: "15.00" }]);
    const again = ok(back);
    expect(rowsOf(again)).toEqual(["S 150.00/15.00"]);
    expect(again.report.derived.filter((x) => x.ibt === "ibt-116")).toEqual([]);
  });

  test("each code's row is first its own items' sums: off, it is refused at that code's items", () => {
    const base = refused(
      twoCodes([
        { code: "S10", base: "100.50", amount: "10.00" },
        { code: "S10c", base: "49.50", amount: "5.00" },
      ]),
    );
    // The rows sum to the rate's 150.00, so no rate-wide check fires.
    expect(refusalsOf(base)).toEqual([
      ["ibt-116", "arithmetic", ["/taxes/0/base", "/lines/0"]],
      ["ibt-116", "arithmetic", ["/taxes/1/base", "/lines/1"]],
    ]);
    expect(base.refusals.map((x) => x.message)).toEqual([
      "Tax breakdown 1's taxable amount is 100.50; the nets of the items at tax code S10, less allowances and plus charges, sum to 100.00",
      "Tax breakdown 2's taxable amount is 49.50; the nets of the items at tax code S10c, less allowances and plus charges, sum to 50.00",
    ]);
    // Each code's GST is within 0.01 an item of its items': a cent off its
    // one item passes, two cents doesn't.
    ok(
      twoCodes([
        { code: "S10", base: "100.00", amount: "10.01" },
        { code: "S10c", base: "50.00", amount: "4.99" },
      ]),
    );
    const gst = refused(
      twoCodes([
        { code: "S10", base: "100.00", amount: "10.02" },
        { code: "S10c", base: "50.00", amount: "4.98" },
      ]),
    );
    expect(refusalsOf(gst)).toEqual([
      ["ibt-117", "arithmetic", ["/taxes/0/amount", "/lines/0"]],
      ["ibt-117", "arithmetic", ["/taxes/1/amount", "/lines/1"]],
    ]);
    expect(gst.refusals[0]?.message).toBe(
      "Tax breakdown 1's GST is 10.02; the GST of the items at tax code S10, less allowances and plus charges, sums to 10.00, more than 0.01 an item away (1 item)",
    );
  });

  test("the PINT row rules run on the merged row, naming each row merged into it", () => {
    // S10's row 10.00 short: refused at it, against its own items, and the
    // merged row's s-08, which follows from it, isn't checked.
    expect(
      refusalsOf(
        refused(
          twoCodes([
            { code: "S10", base: "90.00", amount: "10.00" },
            { code: "S10c", base: "50.00", amount: "5.00" },
          ]),
        ),
      ),
    ).toEqual([["ibt-116", "arithmetic", ["/taxes/0/base", "/lines/0"]]]);
    // Its GST 2.00 over: refused at it alone; 051 and s-09 follow from it.
    expect(
      refusalsOf(
        refused(
          twoCodes(
            [
              { code: "S10", base: "100.00", amount: "12.00" },
              { code: "S10c", base: "50.00", amount: "5.00" },
            ],
            (d) => (d.totals = T("150.00", "17.00", "167.00")),
          ),
        ),
      ),
    ).toEqual([["ibt-117", "arithmetic", ["/taxes/0/amount", "/lines/0"]]]);
    // Each row its own code's, 120 items of 1.00 at 0.11 each within 0.01:
    // the merged row's GST is 1.20 over base × rate, and 051 and s-09 fire on
    // it, at both rows.
    const many = refused(
      figuresDoc(
        [
          ...Array.from({ length: 120 }, () => ({ net: "1.00", gst: "0.11" })),
          { net: "50.00", gst: "5.00", code: "S10c" },
        ],
        T("170.00", "18.20", "188.20"),
        (d) => {
          d.tax_codes.push(structuredClone(S10C));
          d.taxes = [
            { code: "S10", base: "120.00", amount: "13.20" },
            { code: "S10c", base: "50.00", amount: "5.00" },
          ];
        },
      ),
    );
    expect(refusalsOf(many)).toEqual([
      [
        "aligned-ibrp-051-aunz",
        "arithmetic",
        ["/taxes/0/amount", "/taxes/1/amount", "/taxes/0/base", "/taxes/1/base"],
      ],
      [
        "aligned-ibrp-s-09-aunz",
        "arithmetic",
        ["/taxes/0/amount", "/taxes/1/amount", "/taxes/0/base", "/taxes/1/base"],
      ],
    ]);
  });

  test("the -01 rules count merged rows once; two rows for one code are not merged", () => {
    // Two Z codes, a row each: one Z row, no z-01.
    const zeros = (codes: string[], rows: Row[]) =>
      figuresDoc(
        codes.map((code) => ({ net: "25.00", gst: "0.00", code })),
        T("50.00", "0.00", "50.00"),
        (d) => {
          d.tax_codes.push({ id: "Z2", category: "GST", rate: "free", percent: "0" });
          d.taxes = rows;
        },
      );
    const z = ok(
      zeros(
        ["Z", "Z2"],
        [
          { code: "Z", base: "25.00", amount: "0.00" },
          { code: "Z2", base: "25.00", amount: "0.00" },
        ],
      ),
    );
    expect(rowsOf(z)).toEqual(["Z 50.00/0.00"]);
    // One Z code printed twice: z-01, as before.
    expect(
      refusalsOf(
        refused(
          zeros(
            ["Z", "Z"],
            [
              { code: "Z", base: "25.00", amount: "0.00" },
              { code: "Z", base: "25.00", amount: "0.00" },
            ],
          ),
        ),
      ),
    ).toEqual([
      ["aligned-ibrp-z-01-aunz", "invalid_value", ["/taxes/0", "/taxes/1"]],
      // Each row, unmerged, is half the category's items: z-08 is exact.
      ["aligned-ibrp-z-08-aunz", "arithmetic", ["/taxes/0/base", "/lines"]],
      ["aligned-ibrp-z-08-aunz", "arithmetic", ["/taxes/1/base", "/lines"]],
    ]);
    // One S code printed twice: ibt-118, as before.
    expect(
      rules(
        refused(
          twoCodes([
            { code: "S10", base: "50.00", amount: "5.00" },
            { code: "S10", base: "50.00", amount: "5.00" },
            { code: "S10c", base: "50.00", amount: "5.00" },
          ]),
        ),
      )[0],
    ).toBe("ibt-118:invalid_value");
  });

  test("beside a row whose code or percent can't be read, no row-sum check or row rule is reported", () => {
    // Row 1 is 10.00 short; row 2's code is unknown or blank.
    for (const code of ["NOPE", "", " "]) {
      const r = refused(
        twoCodes(
          [
            { code: "S10", base: "90.00", amount: "10.00" },
            { code: "S10c", base: "50.00", amount: "5.00" },
          ],
          (d) => ((d.taxes?.[1] as { code: string }).code = code),
        ),
      );
      expect(r.refusals.map((x) => x.rule)).toEqual(["ibt-118"]);
    }
    // S10c's percent isn't a decimal: which codes are one rate isn't known.
    const percent = refused(
      twoCodes(
        [
          { code: "S10", base: "90.00", amount: "10.00" },
          { code: "S10c", base: "50.00", amount: "5.00" },
        ],
        (d) => ((d.tax_codes[6] as TaxCode).percent = "x"),
      ),
    );
    expect(refusalsOf(percent)).toEqual([["decimal", "not_a_decimal", ["/tax_codes/6/percent"]]]);
  });

  test("s-08 passes an S row within 1.00 of its rate's document charges less allowances", () => {
    const withCharge = (base: string) =>
      figuresDoc([{ net: "100.00", gst: "10.00" }], {}, (d) => {
        d.allowances_charges = [acOf("charge", { net: "20.00", gst: "2.00" })];
        d.taxes = [{ code: "S10", base, amount: "12.00" }];
        d.totals = { ...T("120.00", "12.00", "132.00"), charges: "20.00" };
      });
    // 20.00 is the charges: s-08's other branch holds. 051, s-09 and the
    // row sum (ibt-116) still fire.
    expect(refusalsOf(refused(withCharge("20.00")))).toEqual([
      ["aligned-ibrp-051-aunz", "arithmetic", ["/taxes/0/amount", "/taxes/0/base"]],
      ["aligned-ibrp-s-09-aunz", "arithmetic", ["/taxes/0/amount", "/taxes/0/base"]],
      ["ibt-116", "arithmetic", ["/taxes/0/base", "/lines/0", "/allowances_charges/0"]],
    ]);
    // 18.00 is more than 1.00 from both: s-08 fires.
    expect(rules(refused(withCharge("18.00")))).toContain("aligned-ibrp-s-08-aunz:arithmetic");
    // With no document allowance or charge, a base of 0.00 isn't within it.
    expect(
      rules(
        refused(
          figuresDoc([{ net: "100.00", gst: "10.00" }], T("100.00", "10.00", "110.00"), (d) => {
            d.taxes = [{ code: "S10", base: "0.50", amount: "10.00" }];
          }),
        ),
      ),
    ).toContain("aligned-ibrp-s-08-aunz:arithmetic");
  });

  test("a standard-rated code with no percent, used, with no row for it: 048 at its percent, once a code", () => {
    const r = refused(
      figuresDoc(
        [
          { net: "10.00", gst: "1.00", code: "SX" },
          { net: "10.00", gst: "1.00", code: "SX" },
          { net: "10.00", gst: "1.00", code: "SY" },
        ],
        T("30.00", "3.00", "33.00"),
        (d) =>
          d.tax_codes.push(
            { id: "SX", category: "GST", rate: "standard" },
            { id: "SY", category: "GST", rate: "standard" },
          ),
      ),
    );
    expect(refusalsOf(r)).toEqual([
      ["aligned-ibrp-s-05-aunz", "missing_term", ["/tax_codes/6/percent"]],
      ["aligned-ibrp-s-05-aunz", "missing_term", ["/tax_codes/7/percent"]],
      ["aligned-ibrp-048-aunz", "missing_term", ["/tax_codes/6/percent"]],
      ["aligned-ibrp-048-aunz", "missing_term", ["/tax_codes/7/percent"]],
    ]);
    expect(r.refusals[2]?.message).toBe(
      "The rate of the tax breakdown row for tax code SX (ibt-119) is missing and can't be derived",
    );
    // A printed row for the code: 048 at its percent, from the row, as before.
    const printed = refused(
      figuresDoc([{ net: "10.00", gst: "1.00", code: "SX" }], T("10.00", "1.00", "11.00"), (d) => {
        d.tax_codes.push({ id: "SX", category: "GST", rate: "standard" });
        d.taxes = [{ code: "SX", base: "10.00", amount: "1.00" }];
      }),
    );
    const at048 = printed.refusals.filter((x) => x.rule === "aligned-ibrp-048-aunz");
    expect(at048.map((x) => [x.pointers, x.message])).toEqual([
      [
        ["/tax_codes/6/percent"],
        "Tax breakdown 1's rate (ibt-119) is missing and can't be derived",
      ],
    ]);
  });

  test("an item with a net of 0.00 and a GST that isn't 0.00 is refused under its rate term", () => {
    const one = (f: Figures, totals: Totals) => refused(figuresDoc([f], totals));
    for (const gst of ["0.01", "-0.01"]) {
      const r = one({ net: "0.00", gst }, T("0.00", "0.00", "0.00"));
      expect(refusalsOf(r)).toEqual([["ibt-152", "arithmetic", ["/lines/0/tax/amount"]]]);
      expect(r.refusals[0]?.message).toBe(
        `Line 1's GST is ${gst}: its net is 0.00, and its GST has the net's sign or is 0.00 (with a net of 0.00, it is 0.00)`,
      );
    }
    // From its net and total: at both.
    const byTotal = one({ net: "0.00", total: "0.01" }, T("0.00", "0.00", "0.00"));
    expect(refusalsOf(byTotal)).toEqual([
      ["ibt-152", "arithmetic", ["/lines/0/net", "/lines/0/total"]],
    ]);
    expect(byTotal.refusals[0]?.message).toBe(
      "Line 1's GST is 0.01, its total less its net: its net is 0.00, and its GST has the net's sign or is 0.00 (with a net of 0.00, it is 0.00)",
    );
    // A document allowance and charge: their rate terms.
    const acs = refused(
      figuresDoc([{ net: "100.00", gst: "10.00" }], {}, (d) => {
        d.allowances_charges = [
          acOf("allowance", { net: "0.00", gst: "-0.01" }),
          acOf("charge", { net: "0.00", gst: "0.01" }),
        ];
        d.totals = { ...T("100.00", "10.00", "110.00"), allowances: "0.00", charges: "0.00" };
      }),
    );
    expect(refusalsOf(acs)).toEqual([
      ["ibt-096", "arithmetic", ["/allowances_charges/0/tax/amount"]],
      ["ibt-103", "arithmetic", ["/allowances_charges/1/tax/amount"]],
    ]);
    // A GST of 0.00 on a net of 0.00 passes.
    ok(figuresDoc([{ net: "0.00", gst: "0.00" }], T("0.00", "0.00", "0.00")));
  });

  test("removed options given together are refused once each, in order", () => {
    const r = refused(doc("payment"), {
      ...TARGET,
      ownAbn: "x",
      ownName: "y",
      id: "z",
    } as ToUblOptions);
    expect(refusalsOf(r)).toEqual([
      ["options", "invalid_value", []],
      ["options", "invalid_value", []],
      ["options", "invalid_value", []],
    ]);
    expect(r.refusals.map((x) => x.message)).toEqual(
      ["ownAbn", "ownName", "id"].map(
        (o) => `The ${o} option was removed in Bookkee 0.3: the document gives every term itself`,
      ),
    );
  });

  test("an NZ buyer's NZBN: refused as its tax id; in identifiers, its address is built from it", () => {
    // The tax id is the GST registration: an NZBN there is refused, and gives
    // no address or legal id.
    const fromTaxId = refused(
      doc("payment", (d) => {
        d.buyer = {
          name: "Totara Supplies Limited",
          tax_id: { scheme: "NZ:NZBN", value: "9429041234563" },
        };
      }),
    );
    expect(refusalsOf(fromTaxId)).toEqual([
      ["ibt-048", "invalid_value", ["/buyer/tax_id/scheme"]],
      ["ibr-080", "buyer_address_missing", ["/buyer/endpoint", "/buyer/tax_id"]],
      ["ibr-010", "missing_term", ["/buyer/address"]],
    ]);
    expect(fromTaxId.refusals[0]?.message).toBe(
      "The buyer's tax id (ibt-048) is its GST registration: an NZBN belongs in identifiers",
    );
    const given = ok(
      doc("payment", (d) => {
        d.buyer = {
          name: "Totara Supplies Limited",
          identifiers: [{ scheme: "NZ:NZBN", value: "9429041234563" }],
          address: { country: "NZ" },
        };
      }),
    );
    expect(derivedOf(given, "ibt-049")).toEqual(["/buyer/endpoint=0088:9429041234563"]);
    expect(given.xml).toContain('<cbc:EndpointID schemeID="0088">9429041234563</cbc:EndpointID>');
    expect(given.xml).toMatch(
      /<cac:PartyIdentification>\s*<cbc:ID schemeID="0088">9429041234563<\/cbc:ID>/,
    );
    // Given with spaces, it is refused, not normalised.
    expect(
      refusalsOf(
        refused(
          doc("payment", (d) => {
            d.buyer = {
              name: "Totara Supplies Limited",
              identifiers: [{ scheme: "NZ:NZBN", value: " 9429 0412 34563 " }],
              address: { country: "NZ" },
            };
          }),
        ),
      ),
    ).toEqual([["ibr-068", "invalid_value", ["/buyer/identifiers/0/value"]]]);
  });

  test("a wallet's blank text or payment reference is read as absent", () => {
    const means = (xml: string) => /<cac:PaymentMeans>[\s\S]*?<\/cac:PaymentMeans>/.exec(xml)?.[0];
    const notWritten = (r: ToUblResult) =>
      r.report.warnings.filter((w) => w.code === "W_NOT_WRITTEN").map((w) => w.pointer);
    for (const blank of ["", "  "]) {
      const text = ok(doc("wallet", (d) => ((d.payment?.means?.[0] as PaymentMeans).text = blank)));
      expect(means(text.xml)).toContain('<cbc:PaymentMeansCode name="USDC on ethereum">ZZZ<');
      expect(derivedOf(text, "ibt-082")).toEqual(["/payment/means/0/text=USDC on ethereum"]);
      expect(notWritten(text)).toEqual(["/payment/means/0/wallet/chain_id"]);
      const reference = ok(
        doc("wallet", (d) => ((d.payment as { reference?: string }).reference = blank)),
      );
      expect(means(reference.xml)).toContain("<cbc:PaymentID>INV-1008</cbc:PaymentID>");
      expect(derivedOf(reference, "ibt-083")).toEqual(["/payment/means/0/wallet/memo=INV-1008"]);
      expect(notWritten(reference)).toEqual(["/payment/means/0/wallet/chain_id"]);
    }
  });

  test("each renamed rule: its rule, reason and pointers, and its term in the message", () => {
    const one = (r: Refusal) => {
      expect(r.refusals.length).toBe(1);
      const [x] = r.refusals;
      return [x?.rule, x?.reason, x?.pointers, x?.message];
    };
    const term = (ibt: string) => expect.stringContaining(`(${ibt})`);
    expect(one(refused(doc("payment", (d) => delete d.supplier?.name)))).toEqual([
      "ibr-006",
      "missing_term",
      ["/supplier/name"],
      term("ibt-027"),
    ]);
    expect(one(refused(doc("payment", (d) => (d.type = "other"))))).toEqual([
      "ibr-004",
      "missing_term",
      ["/type_code"],
      term("ibt-003"),
    ]);
    expect(
      one(
        refused(
          doc("payment", (d) => {
            delete d.supplier?.endpoint;
            delete d.supplier?.tax_id;
            delete d.supplier?.identifiers;
          }),
        ),
      ),
    ).toEqual([
      "ibr-081",
      "seller_address_missing",
      ["/supplier/endpoint", "/supplier/tax_id"],
      term("ibt-034"),
    ]);
    expect(
      one(
        refused(
          doc("payment", (d) => {
            d.supplier = {
              name: "Somebody",
              endpoint: { scheme: "9925", value: "BE0123456789" },
            };
          }),
        ),
      ),
    ).toEqual(["ibr-008", "missing_term", ["/supplier/address"], term("ibg-05")]);
    expect(
      one(
        refused(
          doc("payment", (d) => {
            d.buyer = { name: "Somebody", endpoint: { scheme: "9925", value: "BE0123456789" } };
          }),
        ),
      ),
    ).toEqual(["ibr-010", "missing_term", ["/buyer/address"], term("ibg-08")]);
    expect(one(refused(doc("payment", (d) => drop(d.totals, "net"))))).toEqual([
      "ibr-013",
      "missing_term",
      ["/totals/net"],
      term("ibt-109"),
    ]);
    expect(one(refused(doc("payment", (d) => drop(d.totals, "total"))))).toEqual([
      "ibr-014",
      "missing_term",
      ["/totals/total"],
      term("ibt-112"),
    ]);
    expect(one(refused(doc("payment", (d) => drop(d.totals, "tax"))))).toEqual([
      "ibt-110",
      "missing_term",
      ["/totals/tax"],
      term("ibt-110"),
    ]);
    // A blank code: on a document allowance or charge, 032 or 037; on a line
    // or row, the code's term.
    const blank = refused(
      doc("allowances-charges", (d) => {
        for (const ac of d.allowances_charges ?? []) if (ac.tax) ac.tax.code = "";
        ((d.lines as Line[])[0] as Line).tax.code = "";
        (d.taxes?.[0] as { code: string }).code = "";
      }),
    );
    expect(blank.refusals.map((x) => [x.rule, x.reason, x.pointers])).toEqual([
      ["aligned-ibrp-050-aunz", "missing_term", ["/lines/0/tax/code"]],
      ["aligned-ibrp-032-aunz", "missing_term", ["/allowances_charges/0/tax/code"]],
      ["aligned-ibrp-037-aunz", "missing_term", ["/allowances_charges/1/tax/code"]],
      ["ibt-118", "missing_term", ["/taxes/0/code"]],
    ]);
    // An item with no net, giving one other figure: the net's term.
    const nets = refused(
      figuresDoc([{ gst: "10.00" }], {}, (d) => {
        d.allowances_charges = [acOf("allowance", { gst: "1.00" }), acOf("charge", {})];
        d.totals = T("100.00", "10.00", "110.00");
      }),
    );
    expect(nets.refusals.map((x) => [x.rule, x.reason, x.pointers])).toEqual([
      ["ibt-131", "missing_term", ["/lines/0/net", "/lines/0/total"]],
      ["ibt-092", "missing_term", ["/allowances_charges/0/amount", "/allowances_charges/0/total"]],
      ["ibt-099", "missing_term", ["/allowances_charges/1/amount", "/allowances_charges/1/total"]],
    ]);
    expect(nets.refusals.map((x) => /\((ibt-\d+)\)/.exec(x.message)?.[1])).toEqual([
      "ibt-131",
      "ibt-092",
      "ibt-099",
    ]);
  });
});

describe("the term named where the XSD fails first; ABNs and NZBNs as their digits", () => {
  test("a missing or blank number is ibt-001, as the schema requires cbc:ID", () => {
    for (const change of [
      (d: BookkeeDocument) => drop(d, "number"),
      (d: BookkeeDocument) => (d.number = ""),
      (d: BookkeeDocument) => (d.number = " "),
    ]) {
      const r = refused(doc("payment", change));
      expect(refusalsOf(r)).toEqual([["ibt-001", "missing_term", ["/number"]]]);
      expect(r.refusals[0]?.message).toContain("(ibt-001)");
    }
  });

  test("a line allowance or charge with no amount is ibt-136 or ibt-141", () => {
    const r = refused(
      doc("payment", (d) => {
        (d.lines?.[0] as Line).allowances_charges = [
          { kind: "allowance", reason: "Discount" },
          { kind: "charge", reason: "Freight" },
        ] as never;
      }),
    );
    expect(refusalsOf(r).filter(([, reason]) => reason === "missing_term")).toEqual([
      ["ibt-136", "missing_term", ["/lines/0/allowances_charges/0/amount"]],
      ["ibt-141", "missing_term", ["/lines/0/allowances_charges/1/amount"]],
    ]);
  });

  test("no total: ibt-112 with no amount due either, else ibr-014", () => {
    const neither = refused(
      doc("payment", (d) => {
        drop(d.totals, "total");
        drop(d.totals, "due");
      }),
    );
    expect(refusalsOf(neither)).toEqual([["ibt-112", "missing_term", ["/totals/total"]]]);
    expect(neither.refusals[0]?.message).toBe(
      "The GST-inclusive total (ibt-112) is missing and can't be derived",
    );
    expect(refusalsOf(refused(doc("payment", (d) => drop(d.totals, "total"))))).toEqual([
      ["ibr-014", "missing_term", ["/totals/total"]],
    ]);
  });

  test("a document allowance or charge whose tax has no code: 032 or 037 at its code", () => {
    const r = refused(
      doc("allowances-charges", (d) => {
        for (const ac of d.allowances_charges ?? []) ac.tax = {} as never;
      }),
    );
    expect(refusalsOf(r)).toEqual([
      ["aligned-ibrp-032-aunz", "missing_term", ["/allowances_charges/0/tax/code"]],
      ["aligned-ibrp-037-aunz", "missing_term", ["/allowances_charges/1/tax/code"]],
    ]);
    expect(r.refusals.map((x) => x.message)).toEqual([
      "The value at /allowances_charges/0/tax/code, which the document types require, (ibt-095) is missing and can't be derived",
      "The value at /allowances_charges/1/tax/code, which the document types require, (ibt-102) is missing and can't be derived",
    ]);
    // No tax at all: 032 or 037 too, as no tax category.
    const none = refused(
      doc("allowances-charges", (d) => {
        for (const ac of d.allowances_charges ?? []) delete ac.tax;
      }),
    );
    expect(refusalsOf(none)).toEqual([
      ["aligned-ibrp-032-aunz", "missing_tax_category", ["/allowances_charges/0/tax"]],
      ["aligned-ibrp-037-aunz", "missing_tax_category", ["/allowances_charges/1/tax"]],
    ]);
    // ibt-095 and ibt-102 remain only for a code outside the types or not
    // in tax_codes: invalid_value, never missing_term.
    for (const code of [null, "NOPE"]) {
      const bad = refused(
        doc("allowances-charges", (d) => {
          for (const ac of d.allowances_charges ?? []) (ac.tax as { code: unknown }).code = code;
        }),
      );
      expect(refusalsOf(bad)).toEqual([
        ["ibt-095", "invalid_value", ["/allowances_charges/0/tax/code"]],
        ["ibt-102", "invalid_value", ["/allowances_charges/1/tax/code"]],
      ]);
    }
  });

  test("an electronic address with no value: ibr-080 or ibr-081 at its value", () => {
    const r = refused(
      doc("payment", (d) => {
        (d.supplier as { endpoint: unknown }).endpoint = { scheme: "0151" };
        (d.buyer as { endpoint: unknown }).endpoint = { scheme: "0151" };
      }),
    );
    expect(refusalsOf(r)).toEqual([
      ["ibr-081", "missing_term", ["/supplier/endpoint/value"]],
      ["ibr-080", "missing_term", ["/buyer/endpoint/value"]],
    ]);
    expect(r.refusals.map((x) => /\((ibt-\d+)\)/.exec(x.message)?.[1])).toEqual([
      "ibt-034",
      "ibt-049",
    ]);
  });

  test("an NZBN as a tax id is refused: it is the GST registration", () => {
    const supplier = refused(
      doc("payment", (d) => {
        (d.supplier as { tax_id: unknown }).tax_id = { scheme: "NZ:NZBN", value: "9429041234563" };
      }),
    );
    expect(refusalsOf(supplier)).toEqual([
      ["ibt-031", "invalid_value", ["/supplier/tax_id/scheme"]],
      ["ibr-081", "seller_address_missing", ["/supplier/endpoint", "/supplier/tax_id"]],
    ]);
    expect(supplier.refusals[0]?.message).toBe(
      "The seller's tax id (ibt-031) is its GST registration: an NZBN belongs in identifiers",
    );
    // With an address given, no other refusal: and no legal id from it.
    const buyer = refused(
      doc("payment", (d) => {
        d.buyer = {
          name: "Totara Supplies Limited",
          tax_id: { scheme: "NZ:NZBN", value: "9429041234563" },
          endpoint: { scheme: "0088", value: "9429041234563" },
          address: { country: "NZ" },
        };
      }),
    );
    expect(refusalsOf(buyer)).toEqual([["ibt-048", "invalid_value", ["/buyer/tax_id/scheme"]]]);
    expect(buyer.refusals[0]?.message).toBe(
      "The buyer's tax id (ibt-048) is its GST registration: an NZBN belongs in identifiers",
    );
  });

  test("a given ABN or NZBN that isn't its digits is refused, never normalised (ibr-120, ibr-068)", () => {
    const r = refused(
      doc("payment", (d) => {
        (d.supplier as Party).identifiers = [
          { scheme: "AU:ABN", value: "51 824 753 556" },
          { scheme: "AU:ABN", value: "51-824-753-556", legal: true },
          { scheme: "AU:ABN", value: "51824753556\u00A0" },
        ];
        (d.supplier as { endpoint: unknown }).endpoint = {
          scheme: "0151",
          value: " 51 824 753 556 ",
        };
        d.buyer = {
          name: "Totara Supplies Limited",
          identifiers: [
            { scheme: "NZ:NZBN", value: "9429 0412 34563" },
            { scheme: "NZ:NZBN", value: "9429 041234563", legal: true },
          ],
          endpoint: { scheme: "0088", value: "9429-0412-34563" },
          address: { country: "NZ" },
        };
      }),
    );
    const ABN = "51824753556";
    const NZBN = "9429041234563";
    const at = (rule: string, pointer: string, value: string, ibt: string) => [
      rule,
      "invalid_value",
      [pointer],
      `${value} (${ibt}) is written as given: give the ${rule === "ibr-120" ? `ABN as its 11 digits, ${ABN}` : `NZBN as its 13 digits, ${NZBN}`}`,
    ];
    expect(r.refusals.map((x) => [x.rule, x.reason, x.pointers, x.message])).toEqual([
      at("ibr-120", "/supplier/endpoint/value", " 51 824 753 556 ", "ibt-034"),
      at("ibr-120", "/supplier/identifiers/0/value", "51 824 753 556", "ibt-029"),
      at("ibr-120", "/supplier/identifiers/1/value", "51-824-753-556", "ibt-030"),
      at("ibr-120", "/supplier/identifiers/2/value", "51824753556\u00A0", "ibt-029"),
      // An address under 0088 is a GLN, whatever its shape.
      [
        "ibr-068",
        "invalid_value",
        ["/buyer/endpoint/value"],
        "9429-0412-34563 (ibt-049) is written as given: give the GLN as its 13 digits, 9429041234563",
      ],
      at("ibr-068", "/buyer/identifiers/0/value", "9429 0412 34563", "ibt-046"),
      at("ibr-068", "/buyer/identifiers/1/value", "9429 041234563", "ibt-047"),
    ]);
    // Given as its digits: written as given, and nothing recorded.
    const digits = ok(
      doc("payment", (d) => {
        (d.supplier as Party).identifiers = [{ scheme: "AU:ABN", value: ABN, legal: true }];
        (d.supplier as { endpoint: unknown }).endpoint = { scheme: "0151", value: ABN };
      }),
    );
    expect(digits.xml).toContain(`<cbc:EndpointID schemeID="0151">${ABN}</cbc:EndpointID>`);
    expect(digits.report.derived.filter((x) => /^The (ABN|NZBN) as/.test(x.reason))).toEqual([]);
  });

  test("an address the library builds from a spaced ABN in the tax id is its digits, recorded with its source", () => {
    const out = ok(
      doc("payment", (d) => {
        (d.buyer as Party).tax_id = { scheme: "AU:ABN", value: "99 000 000 032" };
      }),
    );
    expect(out.xml).toContain('<cbc:EndpointID schemeID="0151">99000000032</cbc:EndpointID>');
    expect(out.report.derived.find((x) => x.ibt === "ibt-049")).toEqual({
      ibt: "ibt-049",
      value: "0151:99000000032",
      reason: "Buyer electronic address from the buyer's ABN",
      pointer: "/buyer/endpoint",
      from: ["/buyer/tax_id/value"],
    });
  });

  test("an ABN or NZBN that isn't valid: ibr-120 or ibr-068 at it", () => {
    const r = refused(
      doc("payment", (d) => {
        (d.supplier as { endpoint: unknown }).endpoint = { scheme: "0088", value: "1" };
        (d.supplier as Party).identifiers = [
          { scheme: "AU:ABN", value: "51824753557" },
          { scheme: "AU:ABN", value: "abc", legal: true },
        ];
        (d.buyer as { endpoint: unknown }).endpoint = { scheme: "0151", value: "12" };
        (d.buyer as Party).identifiers = [{ scheme: "NZ:NZBN", value: "9429041234564" }];
      }),
    );
    expect(r.refusals.map((x) => [x.rule, x.reason, x.pointers, x.message])).toEqual([
      ["ibr-068", "invalid_value", ["/supplier/endpoint/value"], "1 (ibt-034) isn't a valid GLN"],
      [
        "ibr-120",
        "invalid_value",
        ["/supplier/identifiers/0/value"],
        "51824753557 (ibt-029) isn't a valid ABN",
      ],
      [
        "ibr-120",
        "invalid_value",
        ["/supplier/identifiers/1/value"],
        "abc (ibt-030) isn't a valid ABN",
      ],
      ["ibr-120", "invalid_value", ["/buyer/endpoint/value"], "12 (ibt-049) isn't a valid ABN"],
      [
        "ibr-068",
        "invalid_value",
        ["/buyer/identifiers/0/value"],
        "9429041234564 (ibt-046) isn't a valid NZBN",
      ],
    ]);
    // A legal NZBN that isn't one: ibr-068 under ibt-047.
    expect(
      refused(
        doc("payment", (d) => {
          (d.buyer as Party).identifiers = [
            { scheme: "NZ:NZBN", value: "9429041234564", legal: true },
          ];
        }),
      ).refusals.map((x) => [x.rule, x.message]),
    ).toEqual([
      ["ibr-068", "9429041234564 (ibt-047) isn't a valid NZBN"],
      // And the buyer is in AU, where the legal registration is the ABN.
      [
        "aligned-ibr-004-aunz",
        'The buyer is in AU: its legal registration (ibt-047) is its ABN, scheme 0151, not scheme "0088"',
      ],
    ]);
  });

  test("each derivation records the given values it came from", () => {
    // An address and a legal id from a tax id's ABN.
    const abn = ok(doc("payment"));
    const fromOf = (r: ToUblResult, ibt: string) =>
      r.report.derived.filter((x) => x.ibt === ibt).map((x) => [x.pointer, x.from]);
    expect(fromOf(abn, "ibt-034")).toEqual([["/supplier/endpoint", ["/supplier/tax_id/value"]]]);
    expect(fromOf(abn, "ibt-049")).toEqual([["/buyer/endpoint", ["/buyer/tax_id/value"]]]);
    expect(fromOf(abn, "ibt-030")).toEqual([["/supplier/identifiers", ["/supplier/tax_id/value"]]]);
    expect(fromOf(abn, "ibt-047")).toEqual([["/buyer/identifiers", ["/buyer/tax_id/value"]]]);
    // From an identifier's ABN or NZBN.
    const ids = ok(
      doc("payment", (d) => {
        delete d.supplier?.tax_id;
        (d.supplier as Party).identifiers = [
          { scheme: "0088", value: "9300000000002" },
          { scheme: "AU:ABN", value: "51824753556" },
        ];
        d.buyer = {
          name: "Totara Supplies Limited",
          identifiers: [{ scheme: "NZ:NZBN", value: "9429041234563" }],
          address: { country: "NZ" },
        };
      }),
    );
    expect(fromOf(ids, "ibt-034")).toEqual([
      ["/supplier/endpoint", ["/supplier/identifiers/1/value"]],
    ]);
    expect(fromOf(ids, "ibt-030")).toEqual([
      ["/supplier/identifiers", ["/supplier/identifiers/1/value"]],
    ]);
    expect(fromOf(ids, "ibt-049")).toEqual([["/buyer/endpoint", ["/buyer/identifiers/0/value"]]]);
    expect(fromOf(ids, "ibt-047")).toEqual([
      ["/buyer/identifiers", ["/buyer/identifiers/0/value"]],
    ]);
    expect(ids.report.derived.find((x) => x.ibt === "ibt-049")?.reason).toBe(
      "Buyer electronic address from the buyer's NZBN",
    );
    expect(ids.report.derived.find((x) => x.ibt === "ibt-047")?.reason).toBe(
      "Legal registration from the party's NZBN",
    );
  });
});

describe("rows for distinct codes of a zero category no item uses: not merged, -01", () => {
  for (const [rate, rule] of [
    ["free", "aligned-ibrp-z-01-aunz"],
    ["input_taxed", "aligned-ibrp-e-01-aunz"],
    ["export", "aligned-ibrp-g-01-aunz"],
  ] as const)
    test(`${rate}: ${rule}`, () => {
      for (const ids of [
        ["A", "B"],
        ["A", "B", "C"],
      ]) {
        const r = refused(
          doc("payment", (d) => {
            d.tax_codes = [
              { id: "S10", category: "GST", rate: "standard", percent: "10" },
              ...ids.map((id) => ({ id, category: "GST" as const, rate })),
            ] as never;
            d.lines = [
              { name: "Desk", net: "100.00", tax: { code: "S10", amount: "10.00" } },
            ] as never;
            d.taxes = [
              { code: "S10", base: "100.00", amount: "10.00" },
              ...ids.map((code) => ({ code, base: "0.00", amount: "0.00" })),
            ] as never;
            d.totals = { net: "100.00", tax: "10.00", total: "110.00", due: "110.00" } as never;
          }),
        );
        expect(refusalsOf(r)).toEqual([
          [rule, "invalid_value", ids.map((_, k) => `/taxes/${k + 1}`)],
        ]);
      }
    });
});

describe("two free codes, a row each: one Z row, whatever can't be read", () => {
  const twoFree = (change: (d: BookkeeDocument) => void = () => {}) =>
    figuresDoc(
      [
        { net: "100.00", gst: "0.00", code: "Z" },
        { net: "50.00", gst: "0.00", code: "Z2" },
      ],
      { net: "150.00", tax: "0.00", total: "150.00", due: "150.00" },
      (d) => {
        d.tax_codes = [
          { id: "Z", category: "GST", rate: "free", percent: "0" },
          { id: "Z2", category: "GST", rate: "free", percent: "0" },
        ];
        d.taxes = [
          { code: "Z", base: "100.00", amount: "0.00" },
          { code: "Z2", base: "50.00", amount: "0.00" },
        ];
        change(d);
      },
    );

  test("written as one row, merged, from both rows", () => {
    const out = ok(twoFree());
    expect(rowsOf(out)).toEqual(["Z 150.00/0.00"]);
    expect(
      out.report.derived
        .filter((x) => x.ibt === "ibt-116" || x.ibt === "ibt-117")
        .map((x) => [x.ibt, x.value, x.pointer, x.from]),
    ).toEqual([
      ["ibt-116", "150.00", "/taxes/0/base", ["/taxes/0/base", "/taxes/1/base"]],
      ["ibt-117", "0.00", "/taxes/0/amount", ["/taxes/0/amount", "/taxes/1/amount"]],
    ]);
  });

  test("with figures that can't be read: only the decimal refusal, no -01", () => {
    for (const [pointer, change] of [
      ["/totals/paid", (d: BookkeeDocument) => ((d.totals as Totals).paid = "abc")],
      ["/taxes/1/base", (d: BookkeeDocument) => ((d.taxes?.[1] as { base: string }).base = "abc")],
      ["/lines/1/net", (d: BookkeeDocument) => ((d.lines?.[1] as Line).net = "abc")],
    ] as const) {
      expect(refusalsOf(refused(twoFree(change)))).toEqual([
        ["decimal", "not_a_decimal", [pointer]],
      ]);
    }
  });

  test("beside an item that can't be read, with 2+ rows, no row rule: which rows merge isn't known", () => {
    // The Z2 row has GST on a free rate: refused at it, with every item read.
    const gstOnZ2 = (third: Figures, tax: string, total: string) =>
      twoFree((d) => {
        d.tax_codes.push(structuredClone(CODES[0]) as TaxCode);
        d.lines?.push(lineOf(third, 2));
        (d.taxes?.[1] as { amount: string }).amount = "0.50";
        d.totals = { net: "180.00", tax, total, due: total };
      });
    // (z-09 and 051 on the merged row follow from the Z2 row's own refusal.)
    expect(refusalsOf(refused(gstOnZ2({ net: "30.00", gst: "3.00" }, "3.50", "183.50")))).toEqual([
      ["ibt-117", "arithmetic", ["/taxes/1/amount", "/lines/1"]],
    ]);
    // A line with its GST alone can't be read: only its refusal.
    expect(refusalsOf(refused(gstOnZ2({ gst: "3.00" }, "3.50", "183.50")))).toEqual([
      ["ibt-131", "missing_term", ["/lines/2/net", "/lines/2/total"]],
    ]);
  });
});

describe("a line's ext", () => {
  test("the caller's own keys are ignored; org.peppol is refused at it, not dropped", () => {
    const plain = toUbl(doc("payment"), { target: "pint-aunz@1.1.4" });
    if (!plain.ok) throw new Error(JSON.stringify(plain.refusals));
    const own = toUbl(
      doc("payment", (d) => {
        const line = d.lines?.[0];
        if (line !== undefined) line.ext = { "com.example.ledger": { account: "6-1000" } };
      }),
      { target: "pint-aunz@1.1.4" },
    );
    expect(own.ok && own.xml).toBe(plain.xml);
    const peppol = refused(
      doc("payment", (d) => {
        const line = d.lines?.[0];
        if (line !== undefined) line.ext = { "org.peppol": { unmapped: [] } };
      }),
    );
    expect(peppol.refusals).toEqual([
      {
        rule: "unmapped",
        reason: "invalid_value",
        kind: "structural",
        pointers: ["/lines/0/ext/org.peppol"],
        message: "Line 1's org.peppol holds nothing: kept fragments are the document's",
      },
    ]);
  });

  test("an object only: anything else is refused under type at it, never thrown", () => {
    const withExt = (ext: unknown) =>
      toUbl(
        doc("payment", (d) => {
          const line = d.lines?.[0] as unknown as Record<string, unknown> | undefined;
          if (line !== undefined) line.ext = ext;
        }),
        { target: "pint-aunz@1.1.4" },
      );
    const plain = toUbl(doc("payment"), { target: "pint-aunz@1.1.4" });
    for (const ext of [{}, { "com.example.ledger": { account: "6-1000" } }]) {
      const out = withExt(ext);
      expect(out.ok && plain.ok && out.xml === plain.xml).toBe(true);
    }
    expect(withExt({ "org.peppol": {} })).toMatchObject({
      ok: false,
      refusals: [{ rule: "unmapped", pointers: ["/lines/0/ext/org.peppol"] }],
    });
    for (const ext of [null, [], "x", 1]) {
      const out = withExt(ext);
      expect([ext, out.ok ? [] : out.refusals.map((r) => [r.rule, r.pointers])]).toEqual([
        ext,
        [["type", ["/lines/0/ext"]]],
      ]);
    }
  });

  test("toJson never writes one", () => {
    const back = toUbl(doc("payment"), { target: "pint-aunz@1.1.4" });
    if (!back.ok) throw new Error(JSON.stringify(back.refusals));
    expect(toJson(back.xml).document.lines?.some((l) => l.ext !== undefined)).toBe(false);
  });
});

describe("mandatory fields refused at themselves, with no knock-ons", () => {
  const rulesOf = (d: BookkeeDocument) => {
    const out = toUbl(d, TARGET);
    return out.ok ? [] : out.refusals.map((r) => [r.rule, r.reason, r.pointers, r.message]);
  };

  test("an allowance or charge with no kind: under ibt-092 or ibt-136 at its kind, alone", () => {
    const docLevel = doc("allowances-charges", (d) => {
      const ac = d.allowances_charges?.[0] as { kind?: string } | undefined;
      if (ac !== undefined) delete ac.kind;
    });
    expect(rulesOf(docLevel)).toEqual([
      [
        "ibt-092",
        "missing_term",
        ["/allowances_charges/0/kind"],
        "An allowance or charge with no kind",
      ],
    ]);
    const lineLevel = doc("payment", (d) => {
      const line = d.lines?.[0];
      if (line !== undefined)
        line.allowances_charges = [{ amount: "1.00", reason: "Discount" } as never];
    });
    expect(rulesOf(lineLevel)).toEqual([
      [
        "ibt-136",
        "missing_term",
        ["/lines/0/allowances_charges/0/kind"],
        "An allowance or charge with no kind",
      ],
    ]);
  });

  test("a null allowance or charge is refused at it alone, under its group, with no missing kind", () => {
    const docLevel = doc("allowances-charges", (d) => {
      (d as { allowances_charges: unknown[] }).allowances_charges = [null];
    });
    expect(rulesOf(docLevel).map((r) => [r[0], r[2]])).toEqual([
      ["ibg-20", ["/allowances_charges/0"]],
    ]);
    const lineLevel = doc("payment", (d) => {
      const line = d.lines?.[0] as { allowances_charges?: unknown[] } | undefined;
      if (line !== undefined) line.allowances_charges = [null];
    });
    expect(rulesOf(lineLevel).map((r) => [r[0], r[2]])).toEqual([
      ["ibg-27", ["/lines/0/allowances_charges/0"]],
    ]);
  });

  test("a tax id with no scheme: missing at its scheme, with no electronic-address knock-on", () => {
    for (const who of ["supplier", "buyer"] as const) {
      const d = doc("payment", (x) => {
        const party = x[who];
        if (party !== undefined) {
          party.tax_id = { value: "51824753556" } as never;
          delete party.endpoint;
          delete party.identifiers;
        }
      });
      expect(rulesOf(d).map((r) => [r[0], r[1], r[2]])).toEqual([
        [who === "supplier" ? "ibt-031" : "ibt-048", "missing_term", [`/${who}/tax_id/scheme`]],
      ]);
    }
  });
});

describe("fields the contract leaves optional", () => {
  test("a tracking entry, an attachment and an other reference may leave their fields out", () => {
    const out = toUbl(
      doc("payment", (d) => {
        const line = d.lines?.[0];
        if (line !== undefined) line.bookkeeping = { tracking: [{}, { category: "Region" }] };
        d.attachments = [{}, { sha256: "0".repeat(64) }];
        d.references = { ...d.references, others: [{}, { job: "J-1", nested: { a: 1 } }] };
      }),
      TARGET,
    );
    expect(out.ok ? [] : refusalsOf(out)).toEqual([]);
    if (!out.ok) return;
    expect(out.report.warnings.filter((w) => w.pointer === "/references/others")).toHaveLength(1);
    const wrong = toUbl(
      doc("payment", (d) => {
        d.references = { ...d.references, others: ["x" as never] };
      }),
      TARGET,
    );
    expect(wrong.ok ? [] : refusalsOf(wrong)).toEqual([
      ["type", "invalid_value", ["/references/others/0"]],
    ]);
  });
});

describe("caller values toUbl never calls into, and values it doesn't write", () => {
  test('a figure {"toString": 1} is refused as not a decimal, never thrown on', () => {
    const d = doc("payment", (x) => {
      (x.totals as unknown as Record<string, unknown>).net = { toString: 1 };
      (x.lines?.[0] as Line as unknown as Record<string, unknown>).quantity = { toString: 1 };
    });
    const out = toUbl(d, TARGET);
    expect(
      out.ok ? [] : out.refusals.map((r) => [r.rule, r.reason, r.pointers, r.message]),
    ).toEqual([
      [
        "decimal",
        "not_a_decimal",
        ["/totals/net"],
        "an object is not a decimal in the JSON form: an optional minus, digits with no leading zero, and an optional fraction",
      ],
      [
        "decimal",
        "not_a_decimal",
        ["/lines/0/quantity"],
        "an object is not a decimal in the JSON form: an optional minus, digits with no leading zero, and an optional fraction",
      ],
    ]);
    expect(() => toUbl(doc("payment"), { target: { toString: 1 } as never })).toThrow(RangeError);
  });

  test("a line's ext and other references aren't scanned for XML characters, as they aren't written", () => {
    let deep: object = {};
    for (let i = 0; i < 20000; i++) deep = { a: deep };
    const out = toUbl(
      doc("payment", (x) => {
        x.references = { ...x.references, others: [{ note: "\u0001" }, deep] };
        (x.lines?.[0] as Line).ext = { "com.example": { note: "\u0001" } };
      }),
      TARGET,
    );
    expect(out.ok ? [] : refusalsOf(out)).toEqual([]);
  });
});

describe("no depth a caller gives overflows the stack", () => {
  const nested = (depth: number, list: boolean) => {
    let v: unknown = list ? [] : {};
    for (let i = 0; i < depth; i++) v = list ? [v] : { a: v };
    return v;
  };
  const sig = (d: BookkeeDocument) => {
    const out = toUbl(d, TARGET);
    return out.ok ? ["ok"] : out.refusals.map((r) => [r.rule, r.reason, r.pointers, r.message]);
  };
  const positions: [string, (d: BookkeeDocument, v: unknown) => void][] = [
    ["supplier", (d, v) => ((d as unknown as Record<string, unknown>).supplier = v)],
    ["buyer", (d, v) => ((d as unknown as Record<string, unknown>).buyer = v)],
    ["totals", (d, v) => ((d as unknown as Record<string, unknown>).totals = v)],
    ["a line", (d, v) => ((d.lines as unknown[])[0] = v)],
    ["an allowance", (d, v) => ((d.allowances_charges as unknown[])[0] = v)],
    ["delivery", (d, v) => ((d as unknown as Record<string, unknown>).delivery = v)],
    ["payment", (d, v) => ((d as unknown as Record<string, unknown>).payment = v)],
    ["references", (d, v) => ((d as unknown as Record<string, unknown>).references = v)],
    ["a figure", (d, v) => ((d.totals as unknown as Record<string, unknown>).net = v)],
    ["the version", (d, v) => ((d as unknown as Record<string, unknown>).bookkee = v)],
  ];

  test("a value 200,000 deep, an object or a list, is refused as a shallow one is, never thrown on", () => {
    for (const [where, put] of positions)
      for (const list of [false, true]) {
        const at = (depth: number) => {
          const d = doc("allowances-charges");
          put(d, nested(depth, list));
          return sig(d);
        };
        expect([where, list, at(200_000)]).toEqual([where, list, at(1)]);
      }
  }, 60_000);

  test("characters XML can't hold are refused in document order, however deep", () => {
    const out = toUbl(
      doc("payment", (d) => {
        d.notes = ["a\u0001", "b"];
        (d.lines?.[0] as Line).name = "c\u0002";
        d.supplier = { ...(d.supplier as Party), name: "d\u0003" };
      }),
      TARGET,
    );
    expect(
      out.ok ? [] : out.refusals.filter((r) => r.rule === "xml-char").map((r) => r.pointers[0]),
    ).toEqual(["/supplier/name", "/notes/0", "/lines/0/name"]);
  });
});

describe("a value that contains itself is refused; one object at two places is read at each", () => {
  const timed = (d: BookkeeDocument) => {
    const out = toUbl(d, TARGET);
    return out.ok ? [] : out.refusals.map((r) => [r.rule, r.reason, r.pointers, r.message]);
  };
  const cycle = (pointer: string) => [
    ["type", "invalid_value", [pointer], `The value at ${pointer} contains itself`],
  ];

  test("a cycle at /supplier, in a line and in references.others: refused under type where it closes", () => {
    const supplier = doc("payment");
    (supplier.supplier as unknown as Record<string, unknown>).self = supplier.supplier;
    expect(timed(supplier)).toEqual(cycle("/supplier/self"));
    const line = doc("payment");
    const a: Record<string, unknown> = {};
    a.b = { c: [a] };
    (line.lines?.[0] as unknown as Record<string, unknown>).loop = a;
    expect(timed(line)).toEqual(cycle("/lines/0/loop/b/c/0"));
    const others = doc("payment");
    const list: unknown[] = [];
    list.push(list);
    others.references = { ...others.references, others: [list] };
    expect(timed(others)).toEqual(cycle("/references/others/0/0"));
  });

  test("one address object holding a\u0001, as supplier.address and delivery.address: refused at both", () => {
    const d = doc("payment");
    const address = { ...(d.supplier as Party).address, lines: ["a\u0001"] } as Party["address"];
    (d.supplier as Party).address = address;
    d.delivery = { ...d.delivery, location: { ...d.delivery?.location, address } };
    expect(timed(d).filter((r) => r[0] === "xml-char")).toEqual([
      [
        "xml-char",
        "invalid_value",
        ["/supplier/address/lines/0"],
        "The value has a character XML can't hold",
      ],
      [
        "xml-char",
        "invalid_value",
        ["/delivery/location/address/lines/0"],
        "The value has a character XML can't hold",
      ],
    ]);
  });

  test("a list 200,000 deep with no cycle is read as a shallow one, in time linear in its depth", () => {
    const deep = (depth: number) => {
      let v: unknown = [];
      for (let i = 0; i < depth; i++) v = [v];
      const d = doc("allowances-charges");
      (d as unknown as Record<string, unknown>).supplier = v;
      return d;
    };
    expect(timed(deep(200_000))).toEqual(timed(deep(1)));
    // 8 times as deep: about 7 times the time (23 with every core busy); a scan
    // of the path so far at each level would take 64.
    const lists = new Map([50_000, 400_000].map((n) => [n, deep(n)]));
    const run = (n: number) => toUbl(lists.get(n) as BookkeeDocument, TARGET);
    expect(growth(run, 50_000)).toBeLessThan(32);
    // And 400,000 deep in about 50 ms, about 0.2 s on a busy 4-core machine: held under 3 s.
    expect(bestMs(() => run(400_000))).toBeLessThan(3000);
  }, 60_000);
});
