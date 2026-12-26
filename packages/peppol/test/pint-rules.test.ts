/**
 * Cases where `toUbl` once wrote UBL that PINT A-NZ fails (issue #42). Each
 * is now refused, naming the rule. With the validator built, each case's
 * would-be output (a written document edited to the refused figure) is run
 * through it on 1.1.3 and 1.1.4, to confirm the named rule fires there.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AllowanceCharge, BookkeeDocument, Line } from "../src/document";
import { toUbl } from "../src/to-ubl";
import { HAVE_ARTEFACTS, VECTORS } from "./helpers";

const REPO = new URL("../../../", import.meta.url).pathname;
const VALIDATOR = join(REPO, "target/release/peppol-validate");
const READY = existsSync(VALIDATOR) && HAVE_ARTEFACTS;
const TARGET = { target: "pint-aunz@1.1.4" } as const;
const S10 = { category: "GST", rate: "standard", percent: "10" } as const;

function base(): BookkeeDocument {
  const v = JSON.parse(readFileSync(new URL("converter/payment.json", VECTORS), "utf8")) as {
    document: BookkeeDocument;
  };
  const d = structuredClone(v.document);
  delete d.taxes;
  delete d.allowances_charges;
  return d;
}

/** One line, document allowances or charges, and the totals. */
function invoice(
  lines: Line[],
  acs: AllowanceCharge[],
  totals: NonNullable<BookkeeDocument["totals"]>,
  taxes?: BookkeeDocument["taxes"],
): BookkeeDocument {
  const d = base();
  d.lines = lines;
  if (acs.length > 0) d.allowances_charges = acs;
  if (taxes !== undefined) d.taxes = taxes;
  d.totals = totals;
  return d;
}

const line = (net: string, tax: object = S10, extra: Partial<Line> = {}): Line =>
  ({ description: "Item", quantity: "1", net, tax, ...extra }) as Line;

function refusedRules(document: BookkeeDocument): string[] {
  const r = toUbl(document, TARGET);
  if (r.ok) throw new Error("expected a refusal");
  return r.refusals.map((x) => x.rule);
}

function written(document: BookkeeDocument): string {
  const r = toUbl(document, TARGET);
  if (!r.ok) throw new Error(JSON.stringify(r.refusals, null, 2));
  return r.xml;
}

/** Replace exactly one match, so an edit that misses fails the test. */
function edit(xml: string, from: RegExp, to: string): string {
  const matches = xml.match(new RegExp(from.source, `${from.flags.replace("g", "")}g`)) ?? [];
  if (matches.length !== 1) throw new Error(`${from} matched ${matches.length} times`);
  return xml.replace(from, to);
}

/** The rules the validator fails the document on, at each target. */
function failedRules(xml: string): Record<string, string[]> {
  const tmp = mkdtempSync(join(tmpdir(), "peppol-42-"));
  try {
    const file = join(tmp, "case.xml");
    writeFileSync(file, xml);
    const out: Record<string, string[]> = {};
    for (const target of ["pint-aunz@1.1.3", "pint-aunz@1.1.4"]) {
      const run = Bun.spawnSync([
        VALIDATOR,
        "--artefacts",
        join(REPO, "artefacts/cache"),
        "--target",
        target,
        file,
      ]);
      const [report] = JSON.parse(run.stdout.toString()) as {
        result: { steps?: { failed?: { rule: string }[] }[] };
      }[];
      out[target] = (report?.result.steps ?? []).flatMap((s) =>
        (s.failed ?? []).map((f) => f.rule),
      );
    }
    return out;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

function expectFires(xml: string, rules: string[]) {
  if (!READY) return;
  for (const [target, failed] of Object.entries(failedRules(xml))) {
    for (const rule of rules)
      expect({ target, fired: failed.includes(rule) }).toEqual({ target, fired: true });
  }
}

/** The would-be output passes before the edit: only the edit makes the rule fire. */
function expectPasses(xml: string) {
  if (!READY) return;
  for (const [target, failed] of Object.entries(failedRules(xml)))
    expect({ target, failed }).toEqual({ target, failed: [] });
}

describe("issue #42: refused where PINT A-NZ fails", () => {
  const allowance = (amount: string): AllowanceCharge => ({
    kind: "allowance",
    reason: "Discount",
    amount,
    base: "100.00",
    percent: "10",
    tax: S10,
  });
  const allowanceTotals = (amount: string, net: string, tax: string, total: string) => ({
    lines: "100.00",
    allowances: amount,
    net,
    tax,
    total,
    due: total,
  });

  test("a document allowance whose amount isn't its base × percent (aligned-ibrp-054)", () => {
    // 10.02 is within PINT's 0.02; 10.03 isn't.
    written(
      invoice(
        [line("100.00")],
        [allowance("10.02")],
        allowanceTotals("10.02", "89.98", "9.00", "98.98"),
      ),
    );
    expect(
      refusedRules(
        invoice(
          [line("100.00")],
          [allowance("12.00")],
          allowanceTotals("12.00", "88.00", "8.80", "96.80"),
        ),
      ),
    ).toEqual(["aligned-ibrp-054"]);
    const xml = written(
      invoice(
        [line("100.00")],
        [allowance("10.00")],
        allowanceTotals("10.00", "90.00", "9.00", "99.00"),
      ),
    );
    expectPasses(xml);
    expectFires(
      edit(xml, /(<cac:AllowanceCharge>[\s\S]*?<cbc:Amount currencyID="AUD">)10\.00</, "$112.00<"),
      ["aligned-ibrp-054"],
    );
  });

  test("a line charge whose amount isn't its base × percent (aligned-ibrp-055)", () => {
    const charged = (amount: string, net: string, tax: string, total: string) =>
      invoice(
        [
          line(net, S10, {
            quantity: "1",
            unit_price: "100.00",
            allowances_charges: [
              { kind: "charge", reason: "Freight", amount, base: "100.00", percent: "5" },
            ],
          }),
        ],
        [],
        { lines: net, net, tax, total, due: total },
      );
    expect(refusedRules(charged("6.00", "106.00", "10.60", "116.60"))).toEqual([
      "aligned-ibrp-055",
    ]);
    const xml = written(charged("5.00", "105.00", "10.50", "115.50"));
    expectPasses(xml);
    expectFires(
      edit(xml, /(<cac:AllowanceCharge>[\s\S]*?<cbc:Amount currencyID="AUD">)5\.00</, "$16.00<"),
      ["aligned-ibrp-055"],
    );
  });

  test("a Z, E or G item with a rate that isn't 0 (aligned-ibrp-z-05, -06, -07 and the E and G rules)", () => {
    const totals = { net: "100.00", tax: "0.00", total: "100.00", due: "100.00" };
    for (const [rate, code] of [
      ["free", "z"],
      ["input_taxed", "e"],
      ["export", "g"],
    ] as const) {
      const tax = { category: "GST", rate, percent: "5" };
      // Its row would be at 5% too: 0.00 GST on 100.00 fails 051 as well.
      expect(refusedRules(invoice([line("100.00", tax)], [], totals))).toEqual([
        `aligned-ibrp-${code}-05-aunz`,
        "aligned-ibrp-051-aunz",
      ]);
      const ac = (kind: AllowanceCharge["kind"]): AllowanceCharge => ({
        kind,
        reason: "Adjustment",
        amount: "10.00",
        tax,
      });
      const acTotals = (kind: string, net: string) => ({
        [kind]: "10.00",
        lines: "100.00",
        net,
        tax: "0.00",
        total: net,
        due: net,
      });
      expect(
        refusedRules(
          invoice(
            [line("100.00", { ...tax, percent: "0" })],
            [ac("allowance")],
            acTotals("allowances", "90.00"),
          ),
        ),
      ).toEqual([`aligned-ibrp-${code}-06-aunz`]);
      expect(
        refusedRules(
          invoice(
            [line("100.00", { ...tax, percent: "0" })],
            [ac("charge")],
            acTotals("charges", "110.00"),
          ),
        ),
      ).toEqual([`aligned-ibrp-${code}-07-aunz`]);
      const xml = written(invoice([line("100.00", { ...tax, percent: "0" })], [], totals));
      expectPasses(xml);
      // The line's rate and its row's, as toUbl would write them.
      const atFive = edit(
        edit(xml, /(<cac:ClassifiedTaxCategory>[\s\S]*?<cbc:Percent>)0</, "$15<"),
        /(<cac:TaxSubtotal>[\s\S]*?<cbc:Percent>)0</,
        "$15<",
      );
      expectFires(atFive, [`aligned-ibrp-${code}-05-aunz`, "aligned-ibrp-051-aunz"]);
    }
  });

  test("a printed standard-rated row for a rate no item uses (aligned-ibrp-s-08-aunz)", () => {
    const rows = [
      { ...S10, base: "100.00", amount: "10.00" },
      { ...S10, percent: "15", base: "0.00", amount: "0.00" },
    ];
    const totals = { net: "100.00", tax: "10.00", total: "110.00", due: "110.00" };
    expect(refusedRules(invoice([line("100.00")], [], totals, rows))).toEqual([
      "aligned-ibrp-s-08-aunz",
    ]);
    const xml = written(invoice([line("100.00")], [], totals, rows.slice(0, 1)));
    expectPasses(xml);
    const subtotal = /<cac:TaxSubtotal>[\s\S]*?<\/cac:TaxSubtotal>/.exec(xml)?.[0] as string;
    const unused = subtotal
      .replace(/>100\.00</, ">0.00<")
      .replace(/>10\.00</, ">0.00<")
      .replace(/<cbc:Percent>10</, "<cbc:Percent>15<");
    expectFires(edit(xml, /(<\/cac:TaxSubtotal>)/, `$1${unused}`), ["aligned-ibrp-s-08-aunz"]);
  });

  test("a category O document allowance beside standard-rated lines (aligned-ibrp-o-11 and -12)", () => {
    const outOfScope: AllowanceCharge = {
      kind: "allowance",
      reason: "Discount",
      amount: "10.00",
      tax: { category: "GST", rate: "out_of_scope" },
    };
    const totals = {
      lines: "100.00",
      allowances: "10.00",
      net: "90.00",
      tax: "10.00",
      total: "100.00",
      due: "100.00",
    };
    expect(refusedRules(invoice([line("100.00")], [outOfScope], totals))).toEqual([
      "aligned-ibrp-o-11-aunz",
      "aligned-ibrp-o-12-aunz",
    ]);
    // Beside a standard-rated allowance and charge too: o-13 and o-14.
    const s10 = (kind: AllowanceCharge["kind"]): AllowanceCharge => ({
      kind,
      reason: "Adjustment",
      amount: "5.00",
      tax: S10,
    });
    const r = toUbl(
      invoice([line("100.00")], [outOfScope, s10("allowance"), s10("charge")], {
        ...totals,
        charges: "5.00",
        allowances: "15.00",
      }),
      TARGET,
    );
    expect(
      r.ok ? [] : r.refusals.filter((x) => x.rule.includes("-o-")).map((x) => [x.rule, x.pointers]),
    ).toEqual([
      [
        "aligned-ibrp-o-11-aunz",
        [
          "/allowances_charges/0/tax",
          "/lines/0/tax",
          "/allowances_charges/1/tax",
          "/allowances_charges/2/tax",
        ],
      ],
      ["aligned-ibrp-o-12-aunz", ["/allowances_charges/0/tax", "/lines/0/tax"]],
      ["aligned-ibrp-o-13-aunz", ["/allowances_charges/0/tax", "/allowances_charges/1/tax"]],
      ["aligned-ibrp-o-14-aunz", ["/allowances_charges/0/tax", "/allowances_charges/2/tax"]],
    ]);
    // The would-be output: a standard-rated allowance's UBL turned to O, with
    // the O row toUbl would write beside the S row.
    const xml = written(
      invoice([line("100.00")], [{ ...outOfScope, tax: S10 }], {
        ...totals,
        tax: "9.00",
        total: "99.00",
        due: "99.00",
      }),
    );
    expectPasses(xml);
    const oCategory =
      "<cac:TaxCategory><cbc:ID>O</cbc:ID><cac:TaxScheme><cbc:ID>GST</cbc:ID></cac:TaxScheme></cac:TaxCategory>";
    let o = edit(
      xml,
      /(<cac:AllowanceCharge>[\s\S]*?)<cac:TaxCategory>[\s\S]*?<\/cac:TaxCategory>/,
      `$1${oCategory}`,
    );
    o = edit(
      o,
      /(<\/cac:TaxSubtotal>)/,
      `$1<cac:TaxSubtotal><cbc:TaxableAmount currencyID="AUD">-10.00</cbc:TaxableAmount><cbc:TaxAmount currencyID="AUD">0.00</cbc:TaxAmount>${oCategory}</cac:TaxSubtotal>`,
    );
    expectFires(o, ["aligned-ibrp-o-11-aunz", "aligned-ibrp-o-12-aunz"]);
  });

  test("a GST-inclusive item at −100% is refused at its rate, never thrown on", () => {
    const d = invoice(
      [{ description: "Item", total: "10.00", tax: { ...S10, percent: "-100" } } as Line],
      [],
      {},
    );
    const r = toUbl(d, TARGET);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.refusals.map((x) => [x.rule, x.reason, x.pointers])).toEqual([
        ["ibt-152", "invalid_value", ["/lines/0/tax/percent"]],
      ]);
    }
  });
});
