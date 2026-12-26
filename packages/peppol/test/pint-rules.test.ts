/**
 * Cases where `toUbl` once wrote UBL that PINT A-NZ fails (issue #42). Each
 * is now refused, naming the rule. With the validator built, each case's
 * would-be output (a written document edited to the refused figure) is run
 * through it on 1.1.3 and 1.1.4, to confirm the named rule fires there.
 */
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AllowanceCharge, BookkeeDocument, Line } from "../src/document";
import { toUbl } from "../src/to-ubl";
import { HAVE_ARTEFACTS, VECTORS } from "./helpers";

// Each test runs the validator on several documents, at both targets.
setDefaultTimeout(120_000);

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

  test("the other two positions of aligned-ibrp-054 and -055: a line allowance and a document charge", () => {
    const lineAllowance = (amount: string, net: string, tax: string, total: string) =>
      invoice(
        [
          line(net, S10, {
            unit_price: "100.00",
            allowances_charges: [
              { kind: "allowance", reason: "Discount", amount, base: "100.00", percent: "5" },
            ],
          }),
        ],
        [],
        { lines: net, net, tax, total, due: total },
      );
    expect(refusedRules(lineAllowance("6.00", "94.00", "9.40", "103.40"))).toEqual([
      "aligned-ibrp-054",
    ]);
    const allowed = written(lineAllowance("5.00", "95.00", "9.50", "104.50"));
    expectPasses(allowed);
    expectFires(
      edit(
        allowed,
        /(<cac:AllowanceCharge>[\s\S]*?<cbc:Amount currencyID="AUD">)5\.00</,
        "$16.00<",
      ),
      ["aligned-ibrp-054"],
    );
    const charge = (amount: string, net: string, tax: string, total: string) =>
      invoice(
        [line("100.00")],
        [{ kind: "charge", reason: "Freight", amount, base: "100.00", percent: "10", tax: S10 }],
        { lines: "100.00", charges: amount, net, tax, total, due: total },
      );
    expect(refusedRules(charge("12.00", "112.00", "11.20", "123.20"))).toEqual([
      "aligned-ibrp-055",
    ]);
    const charged = written(charge("10.00", "110.00", "11.00", "121.00"));
    expectPasses(charged);
    expectFires(
      edit(
        charged,
        /(<cac:AllowanceCharge>[\s\S]*?<cbc:Amount currencyID="AUD">)10\.00</,
        "$112.00<",
      ),
      ["aligned-ibrp-055"],
    );
  });

  test("an allowance or charge with a base and no percent, or a percent and no base (aligned-ibrp-057, -058)", () => {
    const withBase = (kind: AllowanceCharge["kind"], extra: Partial<AllowanceCharge>) =>
      invoice(
        [line("100.00")],
        [{ kind, reason: "Adjustment", amount: "10.00", tax: S10, ...extra }],
        kind === "charge"
          ? {
              lines: "100.00",
              charges: "10.00",
              net: "110.00",
              tax: "11.00",
              total: "121.00",
              due: "121.00",
            }
          : {
              lines: "100.00",
              allowances: "10.00",
              net: "90.00",
              tax: "9.00",
              total: "99.00",
              due: "99.00",
            },
      );
    expect(refusedRules(withBase("allowance", { base: "100.00" }))).toEqual(["aligned-ibrp-057"]);
    expect(refusedRules(withBase("charge", { percent: "10" }))).toEqual(["aligned-ibrp-058"]);
    const xml = written(withBase("allowance", {}));
    expectPasses(xml);
    expectFires(
      edit(
        xml,
        /(<cac:AllowanceCharge>[\s\S]*?<\/cbc:Amount>)/,
        '$1<cbc:BaseAmount currencyID="AUD">100.00</cbc:BaseAmount>',
      ),
      ["aligned-ibrp-057"],
    );
  });

  test("a standard-rated item at a rate of 0 (aligned-ibrp-s-05-aunz, -06, -07)", () => {
    const S0 = { ...S10, percent: "0" };
    expect(
      refusedRules(
        invoice([line("100.00", S0)], [], {
          net: "100.00",
          tax: "0.00",
          total: "100.00",
          due: "100.00",
        }),
      ),
    ).toEqual(["aligned-ibrp-s-05-aunz"]);
    expect(
      refusedRules(
        invoice(
          [line("100.00")],
          [{ kind: "charge", reason: "Freight", amount: "10.00", tax: S0 }],
          {
            lines: "100.00",
            charges: "10.00",
            net: "110.00",
            tax: "10.00",
            total: "120.00",
            due: "120.00",
          },
        ),
      ),
    ).toEqual(["aligned-ibrp-s-07-aunz"]);
    const xml = written(
      invoice([line("100.00")], [], {
        net: "100.00",
        tax: "10.00",
        total: "110.00",
        due: "110.00",
      }),
    );
    expectFires(edit(xml, /(<cac:ClassifiedTaxCategory>[\s\S]*?<cbc:Percent>)10</, "$10<"), [
      "aligned-ibrp-s-05-aunz",
    ]);
  });

  test("a printed row with no rate (aligned-ibrp-048-aunz), except O, whose rate is never written", () => {
    const FREE = { category: "GST", rate: "free", percent: "0" } as const;
    const totals = { net: "1000.00", tax: "0.00", total: "1000.00", due: "1000.00" };
    const unrated = invoice([line("1000.00", FREE)], [], totals, [
      { category: "GST", rate: "free", base: "1000.00", amount: "0.00" },
    ]);
    const r = toUbl(unrated, TARGET);
    expect(r.ok ? [] : r.refusals.map((x) => [x.rule, x.pointers])).toEqual([
      ["aligned-ibrp-048-aunz", ["/taxes/0/percent"]],
    ]);
    const xml = written(
      invoice([line("1000.00", FREE)], [], totals, [{ ...FREE, base: "1000.00", amount: "0.00" }]),
    );
    expectPasses(xml);
    expectFires(edit(xml, /(<cac:TaxSubtotal>[\s\S]*?)<cbc:Percent>0<\/cbc:Percent>/, "$1"), [
      "aligned-ibrp-048-aunz",
    ]);
    // An O row given a percent of 0 is written without it, recorded, and
    // passes. Any other percent contradicts the category: refused at the
    // row's rate (ibt-119), whether or not 051 would fail it written.
    const O = { category: "GST", rate: "out_of_scope" } as const;
    const oRow = (percent: string) =>
      invoice([line("1000.00", O)], [], totals, [
        { ...O, percent, base: "1000.00", amount: "0.00" },
      ]);
    const r0 = toUbl(oRow("0"), TARGET);
    if (!r0.ok) throw new Error(JSON.stringify(r0.refusals));
    expect(r0.xml).not.toContain("<cbc:Percent>");
    expect(
      r0.report.derived
        .filter((x) => x.pointer === "/taxes/0/percent")
        .map((x) => [x.ibt, x.value]),
    ).toEqual([["ibt-119", ""]]);
    expectPasses(r0.xml);
    const r10 = toUbl(oRow("10"), TARGET);
    expect(r10.ok ? [] : r10.refusals.map((x) => [x.rule, x.reason, x.pointers])).toEqual([
      ["ibt-119", "invalid_value", ["/taxes/0/percent"]],
    ]);
    expectFires(
      edit(
        r0.xml,
        /(<cac:TaxSubtotal>[\s\S]*?<cbc:ID>O<\/cbc:ID>)/,
        "$1<cbc:Percent>10</cbc:Percent>",
      ),
      ["aligned-ibrp-051-aunz"],
    );
    // At 0.4% on 100.00 PINT passes it written; it is refused all the same.
    const small = { net: "100.00", tax: "0.00", total: "100.00", due: "100.00" };
    const oSmall = toUbl(
      invoice([line("100.00", O)], [], small, [
        { ...O, percent: "0.4", base: "100.00", amount: "0.00" },
      ]),
      TARGET,
    );
    expect(oSmall.ok ? [] : oSmall.refusals.map((x) => [x.rule, x.pointers])).toEqual([
      ["ibt-119", ["/taxes/0/percent"]],
    ]);
    const oSmallXml = written(
      invoice([line("100.00", O)], [], small, [{ ...O, base: "100.00", amount: "0.00" }]),
    );
    expectPasses(
      edit(
        oSmallXml,
        /(<cac:TaxSubtotal>[\s\S]*?<cbc:ID>O<\/cbc:ID>)/,
        "$1<cbc:Percent>0.4</cbc:Percent>",
      ),
    );
  });

  test("a Z, E or G row with a rate that isn't 0 is refused at it (ibt-119), though PINT passes a small one", () => {
    const S10 = { category: "GST", rate: "standard", percent: "10" } as const;
    const totals = { net: "105.00", tax: "10.00", total: "115.00", due: "115.00" };
    for (const rate of ["free", "input_taxed", "export"] as const) {
      const ZERO = { category: "GST", rate } as const;
      const rows = (percent: string) => [
        { ...S10, base: "100.00", amount: "10.00" },
        { ...ZERO, percent, base: "5.00", amount: "0.00" },
      ];
      const lines = [line("100.00", S10), line("5.00", { ...ZERO, percent: "0" })];
      const r = toUbl(invoice(lines, [], totals, rows("10")), TARGET);
      expect(r.ok ? [] : r.refusals.map((x) => [x.rule, x.reason, x.pointers])).toEqual([
        ["ibt-119", "invalid_value", ["/taxes/1/percent"]],
      ]);
      const xml = written(invoice(lines, [], totals, rows("0")));
      expectPasses(xml);
      expectPasses(
        edit(
          xml,
          /(<cac:TaxSubtotal>(?:(?!<\/cac:TaxSubtotal>)[\s\S])*?<cbc:TaxableAmount currencyID="AUD">5\.00<\/cbc:TaxableAmount>[\s\S]*?<cbc:Percent>)0(<\/cbc:Percent>)/,
          "$110$2",
        ),
      );
    }
  });

  test("O lines beside a printed Z, E or G row that no item uses (aligned-ibrp-o-11-aunz)", () => {
    const O = { category: "GST", rate: "out_of_scope" } as const;
    const totals = { net: "1000.00", tax: "0.00", total: "1000.00", due: "1000.00" };
    const oRow = { ...O, base: "1000.00", amount: "0.00" };
    for (const rate of ["free", "input_taxed", "export"] as const) {
      const r = toUbl(
        invoice([line("1000.00", O)], [], totals, [
          oRow,
          { category: "GST", rate, percent: "0", base: "0.00", amount: "0.00" },
        ]),
        TARGET,
      );
      expect(r.ok ? [] : r.refusals.map((x) => [x.rule, x.pointers])).toEqual([
        ["aligned-ibrp-o-11-aunz", ["/lines/0/tax", "/taxes/1"]],
      ]);
    }
    const xml = written(invoice([line("1000.00", O)], [], totals, [oRow]));
    expectPasses(xml);
    expectFires(
      edit(
        xml,
        /(<\/cac:TaxSubtotal>)/,
        '$1<cac:TaxSubtotal><cbc:TaxableAmount currencyID="AUD">0.00</cbc:TaxableAmount><cbc:TaxAmount currencyID="AUD">0.00</cbc:TaxAmount><cac:TaxCategory><cbc:ID>Z</cbc:ID><cbc:Percent>0</cbc:Percent><cac:TaxScheme><cbc:ID>GST</cbc:ID></cac:TaxScheme></cac:TaxCategory></cac:TaxSubtotal>',
      ),
      ["aligned-ibrp-o-11-aunz"],
    );
  });

  test("each category's rows in the breakdown (aligned-ibrp-s-01-aunz, -z-01-aunz)", () => {
    const Z0 = { category: "GST", rate: "free", percent: "0" } as const;
    const zRow = (base: string) => ({ ...Z0, base, amount: "0.00" });
    const totals = { net: "100.00", tax: "0.00", total: "100.00", due: "100.00" };
    // Two Z rows: one is allowed.
    const r = toUbl(
      invoice([line("100.00", Z0)], [], totals, [zRow("100.00"), zRow("0.00")]),
      TARGET,
    );
    expect(r.ok ? [] : r.refusals.map((x) => x.rule)).toContain("aligned-ibrp-z-01-aunz");
    const one = written(invoice([line("100.00", Z0)], [], totals, [zRow("100.00")]));
    expectPasses(one);
    const subtotal = /<cac:TaxSubtotal>[\s\S]*?<\/cac:TaxSubtotal>/.exec(one)?.[0] as string;
    expectFires(edit(one, /(<\/cac:TaxSubtotal>)/, `$1${subtotal.replace(">100.00<", ">0.00<")}`), [
      "aligned-ibrp-z-01-aunz",
    ]);
    // An S line with only a Z row printed and no GST total: the S row is
    // asked for (ibg-23), and s-01 is named.
    const sz = [line("100.00"), line("100.00", Z0)];
    expect(refusedRules(invoice(sz, [], {}, [zRow("100.00")]))).toEqual([
      "ibg-23",
      "aligned-ibrp-s-01-aunz",
    ]);
    const both = written(
      invoice(sz, [], { net: "200.00", tax: "10.00", total: "210.00", due: "210.00" }, [
        zRow("100.00"),
      ]),
    );
    expectPasses(both);
    expectFires(
      edit(
        both,
        /<cac:TaxSubtotal>(?:(?!<\/cac:TaxSubtotal>)[\s\S])*?<cbc:ID>S<\/cbc:ID>[\s\S]*?<\/cac:TaxSubtotal>/,
        "",
      ),
      ["aligned-ibrp-s-01-aunz"],
    );
    // An S row beside Z items only: s-01 fails it, as it does S items with no row.
    const S10 = { category: "GST", rate: "standard", percent: "10" } as const;
    const unused = [zRow("100.00"), { ...S10, base: "0.00", amount: "0.00" }];
    expect(refusedRules(invoice([line("100.00", Z0)], [], totals, unused))).toContain(
      "aligned-ibrp-s-01-aunz",
    );
    expectFires(
      edit(
        one,
        /(<\/cac:TaxSubtotal>)/,
        `$1${subtotal
          .replace(">100.00<", ">0.00<")
          .replace("<cbc:ID>Z</cbc:ID>", "<cbc:ID>S</cbc:ID>")
          .replace(/<cbc:Percent>0<\/cbc:Percent>/, "<cbc:Percent>10</cbc:Percent>")}`,
      ),
      ["aligned-ibrp-s-01-aunz"],
    );
  });

  test("an O line given a rate: 0 is left out and recorded; any other fails aligned-ibrp-o-05-aunz", () => {
    const totals = { net: "1000.00", tax: "0.00", total: "1000.00", due: "1000.00" };
    const O = (percent: string) => ({ category: "GST", rate: "out_of_scope", percent }) as const;
    const r0 = toUbl(invoice([line("1000.00", O("0"))], [], totals), TARGET);
    if (!r0.ok) throw new Error(JSON.stringify(r0.refusals));
    expect(r0.report.derived.find((x) => x.pointer === "/lines/0/tax/percent")?.ibt).toBe(
      "ibt-152",
    );
    expectPasses(r0.xml);
    expect(refusedRules(invoice([line("1000.00", O("10"))], [], totals))).toEqual([
      "aligned-ibrp-o-05-aunz",
    ]);
    expectFires(
      edit(
        r0.xml,
        /(<cac:ClassifiedTaxCategory>\s*<cbc:ID>O<\/cbc:ID>)/,
        "$1<cbc:Percent>10</cbc:Percent>",
      ),
      ["aligned-ibrp-o-05-aunz"],
    );
  });

  test("a printed O row that no item uses, beside standard-rated lines (aligned-ibrp-o-11 and -12)", () => {
    const rows = [
      { ...S10, base: "100.00", amount: "10.00" },
      { category: "GST", rate: "out_of_scope", base: "0.00", amount: "0.00" } as const,
    ];
    const totals = { net: "100.00", tax: "10.00", total: "110.00", due: "110.00" };
    expect(refusedRules(invoice([line("100.00")], [], totals, rows))).toEqual([
      "aligned-ibrp-o-11-aunz",
      "aligned-ibrp-o-12-aunz",
    ]);
    const xml = written(invoice([line("100.00")], [], totals, rows.slice(0, 1)));
    const oRow =
      '<cac:TaxSubtotal><cbc:TaxableAmount currencyID="AUD">0.00</cbc:TaxableAmount><cbc:TaxAmount currencyID="AUD">0.00</cbc:TaxAmount><cac:TaxCategory><cbc:ID>O</cbc:ID><cac:TaxScheme><cbc:ID>GST</cbc:ID></cac:TaxScheme></cac:TaxCategory></cac:TaxSubtotal>';
    expectFires(edit(xml, /(<\/cac:TaxSubtotal>)/, `$1${oRow}`), [
      "aligned-ibrp-o-11-aunz",
      "aligned-ibrp-o-12-aunz",
    ]);
  });

  test("O lines beside a standard-rated document charge (aligned-ibrp-o-11 and -14)", () => {
    const O = { category: "GST", rate: "out_of_scope" } as const;
    const freight: AllowanceCharge = {
      kind: "charge",
      reason: "Freight",
      amount: "10.00",
      tax: S10,
    };
    const totals = {
      lines: "100.00",
      charges: "10.00",
      net: "110.00",
      tax: "1.00",
      total: "111.00",
      due: "111.00",
    };
    expect(refusedRules(invoice([line("100.00", O)], [freight], totals))).toEqual([
      "aligned-ibrp-o-11-aunz",
      "aligned-ibrp-o-14-aunz",
    ]);
    // The would-be output: a standard-rated line's UBL turned to O, with the
    // O row beside the S row (PINT's O rules start from an O row).
    const xml = written(
      invoice([line("100.00")], [freight], {
        ...totals,
        tax: "11.00",
        total: "121.00",
        due: "121.00",
      }),
    );
    expectPasses(xml);
    const o = edit(
      xml,
      /<cac:ClassifiedTaxCategory>[\s\S]*?<\/cac:ClassifiedTaxCategory>/,
      "<cac:ClassifiedTaxCategory><cbc:ID>O</cbc:ID><cac:TaxScheme><cbc:ID>GST</cbc:ID></cac:TaxScheme></cac:ClassifiedTaxCategory>",
    );
    const withRow = edit(
      o,
      /(<\/cac:TaxSubtotal>)/,
      '$1<cac:TaxSubtotal><cbc:TaxableAmount currencyID="AUD">100.00</cbc:TaxableAmount><cbc:TaxAmount currencyID="AUD">0.00</cbc:TaxAmount><cac:TaxCategory><cbc:ID>O</cbc:ID><cac:TaxScheme><cbc:ID>GST</cbc:ID></cac:TaxScheme></cac:TaxCategory></cac:TaxSubtotal>',
    );
    expectFires(withRow, ["aligned-ibrp-o-11-aunz", "aligned-ibrp-o-14-aunz"]);
  });

  test("aligned-ibrp-051-aunz as the validator runs it, and aligned-ibrp-s-09-aunz beside it", () => {
    // A rate under 0.5% rounds to 0 in 051: the row's GST must round to 0.
    // s-09 has no such exception: within 1.00 of base × rate. At 1000.00 no
    // GST meets both; at 100.00, 0.40 does.
    const low = { ...S10, percent: "0.4" };
    const lowDoc = (net: string, gst: string, total: string) =>
      invoice([line(net, low)], [], { net, tax: gst, total, due: total });
    expect(refusedRules(lowDoc("1000.00", "4.00", "1004.00"))).toEqual(["aligned-ibrp-051-aunz"]);
    expect(refusedRules(lowDoc("1000.00", "0.49", "1000.49"))).toEqual(["aligned-ibrp-s-09-aunz"]);
    expectPasses(written(lowDoc("100.00", "0.40", "100.40")));
    // At 10%, within 1.00 of round(base × rate) / 100.
    const ten = (gst: string, total: string) =>
      invoice([line("1000.00")], [], { net: "1000.00", tax: gst, total, due: total }, [
        { ...S10, base: "1000.00", amount: gst },
      ]);
    written(ten("101.00", "1101.00"));
    // At a rate that rounds above 0, s-09 is 051's test: both fire.
    expect(refusedRules(ten("101.01", "1101.01"))).toEqual([
      "aligned-ibrp-051-aunz",
      "aligned-ibrp-s-09-aunz",
    ]);
    const xml = written(ten("100.00", "1100.00"));
    expectPasses(xml);
    const at = (rate: string, gst: string) =>
      xml
        .replaceAll("<cbc:Percent>10</cbc:Percent>", `<cbc:Percent>${rate}</cbc:Percent>`)
        .replace(
          /(<cac:TaxSubtotal>[\s\S]*?<cbc:TaxAmount currencyID="AUD">)100\.00</,
          `$1${gst}<`,
        );
    expectFires(at("0.4", "4.00"), ["aligned-ibrp-051-aunz"]);
    expectFires(at("10", "101.01"), ["aligned-ibrp-051-aunz", "aligned-ibrp-s-09-aunz"]);
    expectFires(at("0.4", "0.49"), ["aligned-ibrp-s-09-aunz"]);
    if (READY) {
      for (const [target, failed] of Object.entries(failedRules(at("0.4", "0.49"))))
        expect({ target, fired: failed.includes("aligned-ibrp-051-aunz") }).toEqual({
          target,
          fired: false,
        });
      for (const [target, failed] of Object.entries(failedRules(at("10", "101.00"))))
        expect({ target, fired: failed.includes("aligned-ibrp-051-aunz") }).toEqual({
          target,
          fired: false,
        });
    }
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
        ["aligned-ibrp-s-05-aunz", "invalid_value", ["/lines/0/tax/percent"]],
        ["ibt-152", "invalid_value", ["/lines/0/tax/percent"]],
      ]);
    }
  });
});
