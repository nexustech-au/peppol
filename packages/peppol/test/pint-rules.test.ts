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
import type { TaxRate } from "../src/codelists";
import type {
  AllowanceCharge,
  BookkeeDocument,
  ItemTax,
  Line,
  Party,
  TaxBreakdown,
  TaxCode,
  Totals,
} from "../src/document";
import { toUbl } from "../src/to-ubl";
import { HAVE_ARTEFACTS, type ValidatorResult, VECTORS, validatorFailures } from "./helpers";

// Each test runs the validator on several documents, at both targets.
setDefaultTimeout(120_000);

const REPO = new URL("../../../", import.meta.url).pathname;
const VALIDATOR = join(REPO, "target/release/peppol-validate");
const READY = existsSync(VALIDATOR) && HAVE_ARTEFACTS;
const TARGET = { target: "pint-aunz@1.1.4" } as const;

/** A GST code. */
const code = (id: string, rate: TaxRate, percent?: string): TaxCode =>
  percent === undefined ? { id, category: "GST", rate } : { id, category: "GST", rate, percent };
const S10 = code("S10", "standard", "10");
/** The rates of 0 and their PINT letters. */
const ZERO_RATES = [
  ["free", "z"],
  ["input_taxed", "e"],
  ["export", "g"],
] as const;

function base(): BookkeeDocument {
  const v = JSON.parse(readFileSync(new URL("converter/payment.json", VECTORS), "utf8")) as {
    document: BookkeeDocument;
  };
  const d = structuredClone(v.document);
  delete d.taxes;
  delete d.allowances_charges;
  return d;
}

/** Lines, document allowances or charges, the totals, the printed rows and the tax codes. */
function invoice(
  lines: Line[],
  acs: AllowanceCharge[],
  totals: Totals,
  taxes?: TaxBreakdown[],
  codes: TaxCode[] = [S10],
): BookkeeDocument {
  const d = base();
  d.tax_codes = codes;
  d.lines = lines;
  if (acs.length > 0) d.allowances_charges = acs;
  if (taxes !== undefined) d.taxes = taxes;
  d.totals = totals;
  return d;
}

/** 10% of an amount, to the cent. */
const tenth = (amount: string) => (Math.round(Number(amount) * 10) / 100).toFixed(2);
/** An item at S10, with its GST. */
const s10 = (amount: string): ItemTax => ({ code: "S10", amount: tenth(amount) });
/** An item with no GST. */
const nil = (id: string): ItemTax => ({ code: id, amount: "0.00" });

const line = (net: string, tax: ItemTax = s10(net), extra: Partial<Line> = {}): Line => ({
  name: "Item",
  quantity: "1",
  net,
  tax,
  ...extra,
});

const ac = (kind: AllowanceCharge["kind"], amount: string, tax: ItemTax): AllowanceCharge => ({
  kind,
  reason: "Adjustment",
  amount,
  tax,
});

const totalsOf = (
  net: string,
  tax: string,
  total: string,
  extra: Partial<Totals> = {},
): Totals => ({
  ...extra,
  net,
  tax,
  total,
  due: total,
});

type Refusal = [rule: string, reason: string, pointers: string[]];

function refusals(document: BookkeeDocument): Refusal[] {
  const r = toUbl(document, TARGET);
  if (r.ok) throw new Error("expected a refusal");
  return r.refusals.map((x) => [x.rule, x.reason, x.pointers]);
}

function refusedRules(document: BookkeeDocument): string[] {
  return refusals(document).map(([rule]) => rule);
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
      const [report] = JSON.parse(run.stdout.toString()) as { result: ValidatorResult }[];
      out[target] = validatorFailures(report?.result);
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

describe("the validator helper", () => {
  test("a result whose rules didn't run isn't a pass", () => {
    // No steps: the validator wasn't ready.
    expect(validatorFailures({ status: "not-ready" })).toEqual([
      "parse: missing",
      "xsd: missing",
      "pint: missing",
      "pint-aunz: missing",
    ]);
    if (!READY) return;
    // A schema-invalid document: the validator skips both rule steps.
    const failed = failedRules(
      '<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2"/>',
    );
    for (const [target, rules] of Object.entries(failed)) {
      const [xsd, ...rest] = rules;
      expect({ target, xsd: xsd?.startsWith("xsd: fail") }).toEqual({ target, xsd: true });
      expect({ target, rest }).toEqual({ target, rest: ["pint: skipped", "pint-aunz: skipped"] });
    }
  });
});

describe("the validator helper, fatal failures only", () => {
  test("a warning fails without the option and passes with it; a fatal failure fails either way", () => {
    const ran = (flag: string): ValidatorResult => ({
      status: "fail",
      steps: [
        { step: "parse", status: "pass" },
        { step: "xsd", status: "pass" },
        { step: "pint", status: "fail", failed: [{ rule: "ibr-001", flag }] },
        { step: "pint-aunz", status: "pass" },
      ],
    });
    expect(validatorFailures(ran("warning"))).toEqual(["ibr-001"]);
    expect(validatorFailures(ran("warning"), { fatal: true })).toEqual([]);
    expect(validatorFailures(ran("fatal"))).toEqual(["ibr-001"]);
    expect(validatorFailures(ran("fatal"), { fatal: true })).toEqual(["ibr-001"]);
  });
});

describe("issue #42: refused where PINT A-NZ fails", () => {
  const allowance = (amount: string): AllowanceCharge => ({
    kind: "allowance",
    reason: "Discount",
    amount,
    base: "100.00",
    percent: "10",
    tax: s10(amount),
  });

  test("a document allowance whose amount isn't its base × percent (aligned-ibrp-054)", () => {
    // 10.02 is within PINT's 0.02; 10.03 isn't.
    written(
      invoice(
        [line("100.00")],
        [allowance("10.02")],
        totalsOf("89.98", "9.00", "98.98", { lines: "100.00", allowances: "10.02" }),
      ),
    );
    expect(
      refusedRules(
        invoice(
          [line("100.00")],
          [allowance("12.00")],
          totalsOf("88.00", "8.80", "96.80", { lines: "100.00", allowances: "12.00" }),
        ),
      ),
    ).toEqual(["aligned-ibrp-054"]);
    const xml = written(
      invoice(
        [line("100.00")],
        [allowance("10.00")],
        totalsOf("90.00", "9.00", "99.00", { lines: "100.00", allowances: "10.00" }),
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
          line(net, s10(net), {
            unit_price: "100.00",
            allowances_charges: [
              { kind: "charge", reason: "Freight", amount, base: "100.00", percent: "5" },
            ],
          }),
        ],
        [],
        totalsOf(net, tax, total, { lines: net }),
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

  test("the other two positions of aligned-ibrp-054 and -055: a line allowance and a document charge", () => {
    const lineAllowance = (amount: string, net: string, tax: string, total: string) =>
      invoice(
        [
          line(net, s10(net), {
            unit_price: "100.00",
            allowances_charges: [
              { kind: "allowance", reason: "Discount", amount, base: "100.00", percent: "5" },
            ],
          }),
        ],
        [],
        totalsOf(net, tax, total, { lines: net }),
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
        [
          {
            kind: "charge",
            reason: "Freight",
            amount,
            base: "100.00",
            percent: "10",
            tax: s10(amount),
          },
        ],
        totalsOf(net, tax, total, { lines: "100.00", charges: amount }),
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
        [{ ...ac(kind, "10.00", s10("10.00")), ...extra }],
        kind === "charge"
          ? totalsOf("110.00", "11.00", "121.00", { lines: "100.00", charges: "10.00" })
          : totalsOf("90.00", "9.00", "99.00", { lines: "100.00", allowances: "10.00" }),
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

  test("a standard-rated code with no percent is refused at it, once, for lines, allowances and charges (aligned-ibrp-s-05-aunz, -06, -07)", () => {
    const SX = code("SX", "standard");
    const PERCENT = "/tax_codes/1/percent";
    const doc = (lines: Line[], acs: AllowanceCharge[], totals: Totals) =>
      invoice(lines, acs, totals, undefined, [S10, SX]);
    const sx = { code: "SX", amount: "1.00" };
    // Two lines on the code: one refusal. PINT fails a standard-rated line
    // with no rate on s-05, as it does an allowance on s-06. With no printed
    // row for the code, the row added for its items has no rate: 048, once.
    const at048: Refusal = ["aligned-ibrp-048-aunz", "missing_term", [PERCENT]];
    expect(
      refusals(doc([line("10.00", sx), line("10.00", sx)], [], totalsOf("20.00", "2.00", "22.00"))),
    ).toEqual([["aligned-ibrp-s-05-aunz", "missing_term", [PERCENT]], at048]);
    expect(
      refusals(
        doc(
          [line("100.00")],
          [ac("allowance", "10.00", sx)],
          totalsOf("90.00", "9.00", "99.00", { lines: "100.00", allowances: "10.00" }),
        ),
      ),
    ).toEqual([["aligned-ibrp-s-06-aunz", "missing_term", [PERCENT]], at048]);
    expect(
      refusals(
        doc(
          [line("100.00")],
          [ac("charge", "10.00", sx)],
          totalsOf("110.00", "11.00", "121.00", { lines: "100.00", charges: "10.00" }),
        ),
      ),
    ).toEqual([["aligned-ibrp-s-07-aunz", "missing_term", [PERCENT]], at048]);
    const xml = written(
      invoice(
        [line("100.00")],
        [ac("allowance", "10.00", s10("10.00")), ac("charge", "10.00", s10("10.00"))],
        totalsOf("100.00", "10.00", "110.00", {
          lines: "100.00",
          allowances: "10.00",
          charges: "10.00",
        }),
      ),
    );
    expectPasses(xml);
    expectFires(
      edit(xml, /(<cac:ClassifiedTaxCategory>[\s\S]*?)<cbc:Percent>10<\/cbc:Percent>/, "$1"),
      ["aligned-ibrp-s-05-aunz"],
    );
    expectFires(
      edit(
        xml,
        /(<cac:AllowanceCharge>\s*<cbc:ChargeIndicator>false[\s\S]*?<cac:TaxCategory>[\s\S]*?)<cbc:Percent>10<\/cbc:Percent>/,
        "$1",
      ),
      ["aligned-ibrp-s-06-aunz"],
    );
    expectFires(
      edit(
        xml,
        /(<cac:AllowanceCharge>\s*<cbc:ChargeIndicator>true[\s\S]*?<cac:TaxCategory>[\s\S]*?)<cbc:Percent>10<\/cbc:Percent>/,
        "$1",
      ),
      ["aligned-ibrp-s-07-aunz"],
    );
  });

  test("a standard-rated code at a rate of 0 (aligned-ibrp-s-05-aunz, -06, -07), once per rule", () => {
    const S0 = code("S0", "standard", "0");
    const PERCENT = "/tax_codes/1/percent";
    const codes = [S10, S0];
    expect(
      refusals(
        invoice(
          [line("100.00", nil("S0")), line("50.00", nil("S0"))],
          [],
          totalsOf("150.00", "0.00", "150.00"),
          undefined,
          codes,
        ),
      ),
    ).toEqual([["aligned-ibrp-s-05-aunz", "invalid_value", [PERCENT]]]);
    expect(
      refusals(
        invoice(
          [line("100.00")],
          [ac("allowance", "10.00", nil("S0")), ac("charge", "10.00", nil("S0"))],
          totalsOf("100.00", "10.00", "110.00", {
            lines: "100.00",
            allowances: "10.00",
            charges: "10.00",
          }),
          undefined,
          codes,
        ),
      ),
    ).toEqual([
      ["aligned-ibrp-s-06-aunz", "invalid_value", [PERCENT]],
      ["aligned-ibrp-s-07-aunz", "invalid_value", [PERCENT]],
    ]);
    const xml = written(invoice([line("100.00")], [], totalsOf("100.00", "10.00", "110.00")));
    expectFires(edit(xml, /(<cac:ClassifiedTaxCategory>[\s\S]*?<cbc:Percent>)10</, "$10<"), [
      "aligned-ibrp-s-05-aunz",
    ]);
  });

  test("a Z, E or G code with a rate that isn't 0 (aligned-ibrp-z-05, -06, -07 and the E and G rules), once per rule", () => {
    const totals = totalsOf("100.00", "0.00", "100.00");
    for (const [rate, letter] of ZERO_RATES) {
      const X0 = code("X0", rate, "0");
      const X5 = code("X5", rate, "5");
      const PERCENT = "/tax_codes/1/percent";
      // Its row is at 5% too: 0.00 GST on 100.00 fails 051 as well.
      expect(
        refusals(
          invoice([line("60.00", nil("X5")), line("40.00", nil("X5"))], [], totals, undefined, [
            X0,
            X5,
          ]),
        ),
      ).toEqual([
        [`aligned-ibrp-${letter}-05-aunz`, "invalid_value", [PERCENT]],
        // The row is added: 051 names the items it comes from.
        ["aligned-ibrp-051-aunz", "arithmetic", ["/lines/0", "/lines/1"]],
      ]);
      const ofRate = (doc: BookkeeDocument) =>
        refusals(doc).filter(([rule]) => rule.startsWith(`aligned-ibrp-${letter}-0`));
      expect(
        ofRate(
          invoice(
            [line("100.00", nil("X0"))],
            [ac("allowance", "10.00", nil("X5")), ac("charge", "10.00", nil("X5"))],
            totalsOf("100.00", "0.00", "100.00", {
              lines: "100.00",
              allowances: "10.00",
              charges: "10.00",
            }),
            undefined,
            [X0, X5],
          ),
        ),
      ).toEqual([
        [`aligned-ibrp-${letter}-06-aunz`, "invalid_value", [PERCENT]],
        [`aligned-ibrp-${letter}-07-aunz`, "invalid_value", [PERCENT]],
      ]);
      const xml = written(invoice([line("100.00", nil("X0"))], [], totals, undefined, [X0]));
      expectPasses(xml);
      // The line's rate and its row's, as toUbl would write them.
      const atFive = edit(
        edit(xml, /(<cac:ClassifiedTaxCategory>[\s\S]*?<cbc:Percent>)0</, "$15<"),
        /(<cac:TaxSubtotal>[\s\S]*?<cbc:Percent>)0</,
        "$15<",
      );
      expectFires(atFive, [`aligned-ibrp-${letter}-05-aunz`, "aligned-ibrp-051-aunz"]);
    }
  });

  test("a Z, E or G code with no percent has a rate of 0, recorded at the code once", () => {
    for (const [rate] of ZERO_RATES) {
      const X = code("X", rate);
      const r = toUbl(
        invoice(
          [line("60.00", nil("X")), line("40.00", nil("X"))],
          [ac("allowance", "10.00", nil("X")), ac("charge", "10.00", nil("X"))],
          totalsOf("100.00", "0.00", "100.00", {
            lines: "100.00",
            allowances: "10.00",
            charges: "10.00",
          }),
          undefined,
          [X],
        ),
        TARGET,
      );
      if (!r.ok) throw new Error(JSON.stringify(r.refusals));
      expect(
        r.report.derived
          .filter((x) => x.pointer?.endsWith("/percent"))
          .map((x) => [x.ibt, x.value, x.pointer]),
      ).toEqual([
        ["ibt-152", "0", "/tax_codes/0/percent"],
        ["ibt-096", "0", "/tax_codes/0/percent"],
        ["ibt-103", "0", "/tax_codes/0/percent"],
      ]);
      expect(r.xml).not.toMatch(/<cbc:Percent>(?!0<)/);
      expectPasses(r.xml);
    }
  });

  test("an O code: 0 or no percent is never written, 0 recorded at the code; any other is refused at the item's rate term (PINT: aligned-ibrp-o-05, -06 and -07)", () => {
    const totals = totalsOf("1000.00", "0.00", "1000.00");
    for (const percent of [undefined, "0"]) {
      const O = code("O", "out_of_scope", percent);
      const r = toUbl(
        invoice(
          [line("600.00", nil("O")), line("400.00", nil("O"))],
          [],
          totals,
          [{ code: "O", base: "1000.00", amount: "0.00" }],
          [O],
        ),
        TARGET,
      );
      if (!r.ok) throw new Error(JSON.stringify(r.refusals));
      expect(r.xml).not.toContain("<cbc:Percent>");
      expect(
        r.report.derived
          .filter((x) => x.pointer === "/tax_codes/0/percent")
          .map((x) => [x.ibt, x.value]),
      ).toEqual(
        percent === undefined
          ? []
          : [
              ["ibt-152", ""],
              ["ibt-119", ""],
            ],
      );
      expectPasses(r.xml);
    }
    const r0 = written(
      invoice([line("1000.00", nil("O"))], [], totals, undefined, [code("O", "out_of_scope", "0")]),
    );
    // Any other percent contradicts the category: refused at the code, under
    // the rate term of each kind of item that reads it (ibt-152, ibt-096,
    // ibt-103), whether or not PINT tests it written; written on a line,
    // aligned-ibrp-o-05-aunz fires. At 0.4% on 1000.00 PINT's row rule
    // passes it.
    for (const percent of ["10", "0.4"]) {
      const O = code("O", "out_of_scope", percent);
      const PERCENT = "/tax_codes/0/percent";
      expect(
        refusals(
          invoice(
            [line("600.00", nil("O")), line("400.00", nil("O"))],
            [],
            totals,
            [{ code: "O", base: "1000.00", amount: "0.00" }],
            [O],
          ),
        ),
      ).toEqual([
        ["ibt-152", "invalid_value", [PERCENT]],
        ["ibt-119", "invalid_value", [PERCENT]],
      ]);
      expect(
        refusals(
          invoice(
            [line("1000.00", nil("O"))],
            [ac("allowance", "10.00", nil("O")), ac("charge", "10.00", nil("O"))],
            totalsOf("1000.00", "0.00", "1000.00", {
              lines: "1000.00",
              allowances: "10.00",
              charges: "10.00",
            }),
            undefined,
            [O],
          ),
        ),
      ).toEqual([
        ["ibt-152", "invalid_value", [PERCENT]],
        ["ibt-096", "invalid_value", [PERCENT]],
        ["ibt-103", "invalid_value", [PERCENT]],
      ]);
      expectFires(
        edit(
          r0,
          /(<cac:ClassifiedTaxCategory>\s*<cbc:ID>O<\/cbc:ID>)/,
          `$1<cbc:Percent>${percent}</cbc:Percent>`,
        ),
        ["aligned-ibrp-o-05-aunz"],
      );
    }
    const withRate = (percent: string) =>
      edit(
        r0,
        /(<cac:TaxSubtotal>[\s\S]*?<cbc:ID>O<\/cbc:ID>)/,
        `$1<cbc:Percent>${percent}</cbc:Percent>`,
      );
    expectFires(withRate("10"), ["aligned-ibrp-051-aunz"]);
    expectPasses(withRate("0.4"));
  });

  test("a printed standard-rated row for a rate no item uses (aligned-ibrp-s-08-aunz)", () => {
    const S15 = code("S15", "standard", "15");
    const rows = [
      { code: "S10", base: "100.00", amount: "10.00" },
      { code: "S15", base: "0.00", amount: "0.00" },
    ];
    const totals = totalsOf("100.00", "10.00", "110.00");
    expect(refusedRules(invoice([line("100.00")], [], totals, rows, [S10, S15]))).toEqual([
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

  test("a printed row whose code has no rate (aligned-ibrp-048-aunz)", () => {
    const SX = code("SX", "standard");
    const totals = totalsOf("100.00", "10.00", "110.00");
    expect(
      refusals(
        invoice(
          [line("100.00")],
          [],
          totals,
          [
            { code: "S10", base: "100.00", amount: "10.00" },
            { code: "SX", base: "0.00", amount: "0.00" },
          ],
          [S10, SX],
        ),
      ),
    ).toEqual([["aligned-ibrp-048-aunz", "missing_term", ["/tax_codes/1/percent"]]]);
    // The validator can't finish an S row with no rate (051 reads it): a Z
    // row shows the rule.
    const Z0 = code("Z0", "free", "0");
    const xml = written(
      invoice(
        [line("100.00", nil("Z0"))],
        [],
        totalsOf("100.00", "0.00", "100.00"),
        [{ code: "Z0", base: "100.00", amount: "0.00" }],
        [Z0],
      ),
    );
    expectPasses(xml);
    expectFires(edit(xml, /(<cac:TaxSubtotal>[\s\S]*?)<cbc:Percent>0<\/cbc:Percent>/, "$1"), [
      "aligned-ibrp-048-aunz",
    ]);
  });

  test("a Z, E or G row whose code's rate isn't 0 is refused at it (ibt-119), though PINT passes a small one", () => {
    const totals = totalsOf("105.00", "10.00", "115.00");
    for (const [rate] of ZERO_RATES) {
      const X0 = code("X0", rate, "0");
      const X10 = code("X10", rate, "10");
      const lines = [line("100.00"), line("5.00", nil("X0"))];
      const rows = (id: string) => [
        { code: "S10", base: "100.00", amount: "10.00" },
        { code: id, base: "5.00", amount: "0.00" },
      ];
      // The row is X10's, which no item uses: its base is refused as well
      // (rows are keyed by code); z-08 on the row merged with X0's follows.
      expect(refusals(invoice(lines, [], totals, rows("X10"), [S10, X0, X10]))).toEqual([
        ["ibt-116", "arithmetic", ["/taxes/1/base"]],
        ["ibt-119", "invalid_value", ["/tax_codes/2/percent"]],
      ]);
      const xml = written(invoice(lines, [], totals, rows("X0"), [S10, X0]));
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

  test("a category O document allowance beside standard-rated lines (aligned-ibrp-o-11 and -12)", () => {
    const O = code("O", "out_of_scope");
    const outOfScope: AllowanceCharge = {
      ...ac("allowance", "10.00", nil("O")),
      reason: "Discount",
    };
    const totals = totalsOf("90.00", "10.00", "100.00", { lines: "100.00", allowances: "10.00" });
    expect(
      refusedRules(invoice([line("100.00")], [outOfScope], totals, undefined, [S10, O])),
    ).toEqual(["aligned-ibrp-o-11-aunz", "aligned-ibrp-o-12-aunz"]);
    // Beside a standard-rated allowance and charge too: o-13 and o-14.
    const r = toUbl(
      invoice(
        [line("100.00")],
        [outOfScope, ac("allowance", "5.00", s10("5.00")), ac("charge", "5.00", s10("5.00"))],
        { ...totals, charges: "5.00", allowances: "15.00" },
        undefined,
        [S10, O],
      ),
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
      invoice(
        [line("100.00")],
        [{ ...outOfScope, tax: s10("10.00") }],
        totalsOf("90.00", "9.00", "99.00", { lines: "100.00", allowances: "10.00" }),
      ),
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

  test("O lines beside a printed Z, E or G row that no item uses (aligned-ibrp-o-11-aunz)", () => {
    const O = code("O", "out_of_scope");
    const totals = totalsOf("1000.00", "0.00", "1000.00");
    const oRow = { code: "O", base: "1000.00", amount: "0.00" };
    for (const [rate] of ZERO_RATES) {
      const r = toUbl(
        invoice(
          [line("1000.00", nil("O"))],
          [],
          totals,
          [oRow, { code: "X0", base: "0.00", amount: "0.00" }],
          [O, code("X0", rate, "0")],
        ),
        TARGET,
      );
      expect(r.ok ? [] : r.refusals.map((x) => [x.rule, x.pointers])).toEqual([
        ["aligned-ibrp-o-11-aunz", ["/lines/0/tax", "/taxes/1"]],
      ]);
    }
    const xml = written(invoice([line("1000.00", nil("O"))], [], totals, [oRow], [O]));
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
    const Z0 = code("Z0", "free", "0");
    const zRow = (base: string) => ({ code: "Z0", base, amount: "0.00" });
    const totals = totalsOf("100.00", "0.00", "100.00");
    // Two Z rows: one is allowed.
    const r = toUbl(
      invoice([line("100.00", nil("Z0"))], [], totals, [zRow("100.00"), zRow("0.00")], [Z0]),
      TARGET,
    );
    expect(r.ok ? [] : r.refusals.map((x) => x.rule)).toContain("aligned-ibrp-z-01-aunz");
    const one = written(invoice([line("100.00", nil("Z0"))], [], totals, [zRow("100.00")], [Z0]));
    expectPasses(one);
    const subtotal = /<cac:TaxSubtotal>[\s\S]*?<\/cac:TaxSubtotal>/.exec(one)?.[0] as string;
    expectFires(edit(one, /(<\/cac:TaxSubtotal>)/, `$1${subtotal.replace(">100.00<", ">0.00<")}`), [
      "aligned-ibrp-z-01-aunz",
    ]);
    // An S line with only a Z row printed: the S row is added after it, so
    // s-01 never fails for want of one.
    const sz = invoice(
      [line("100.00"), line("100.00", nil("Z0"))],
      [],
      totalsOf("200.00", "10.00", "210.00"),
      [zRow("100.00")],
      [S10, Z0],
    );
    const added = toUbl(sz, TARGET);
    if (!added.ok) throw new Error(JSON.stringify(added.refusals));
    expect(
      added.report.derived
        .filter((x) => x.pointer?.startsWith("/taxes/1/"))
        .map((x) => [x.ibt, x.value, x.pointer]),
    ).toEqual([
      ["ibt-118", "S10", "/taxes/1/code"],
      ["ibt-116", "100.00", "/taxes/1/base"],
      ["ibt-117", "10.00", "/taxes/1/amount"],
    ]);
    expectPasses(added.xml);
    expectFires(
      edit(
        added.xml,
        /<cac:TaxSubtotal>(?:(?!<\/cac:TaxSubtotal>)[\s\S])*?<cbc:ID>S<\/cbc:ID>[\s\S]*?<\/cac:TaxSubtotal>/,
        "",
      ),
      ["aligned-ibrp-s-01-aunz"],
    );
    // An S row beside Z items only: s-01 fails it, as it does S items with no row.
    const unused = [zRow("100.00"), { code: "S10", base: "0.00", amount: "0.00" }];
    expect(
      refusedRules(invoice([line("100.00", nil("Z0"))], [], totals, unused, [Z0, S10])),
    ).toContain("aligned-ibrp-s-01-aunz");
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

  test("a printed O row that no item uses, beside standard-rated lines (aligned-ibrp-o-11 and -12)", () => {
    const rows = [
      { code: "S10", base: "100.00", amount: "10.00" },
      { code: "O", base: "0.00", amount: "0.00" },
    ];
    const totals = totalsOf("100.00", "10.00", "110.00");
    expect(
      refusedRules(invoice([line("100.00")], [], totals, rows, [S10, code("O", "out_of_scope")])),
    ).toEqual(["aligned-ibrp-o-11-aunz", "aligned-ibrp-o-12-aunz"]);
    const xml = written(invoice([line("100.00")], [], totals, rows.slice(0, 1)));
    const oRow =
      '<cac:TaxSubtotal><cbc:TaxableAmount currencyID="AUD">0.00</cbc:TaxableAmount><cbc:TaxAmount currencyID="AUD">0.00</cbc:TaxAmount><cac:TaxCategory><cbc:ID>O</cbc:ID><cac:TaxScheme><cbc:ID>GST</cbc:ID></cac:TaxScheme></cac:TaxCategory></cac:TaxSubtotal>';
    expectFires(edit(xml, /(<\/cac:TaxSubtotal>)/, `$1${oRow}`), [
      "aligned-ibrp-o-11-aunz",
      "aligned-ibrp-o-12-aunz",
    ]);
  });

  test("O lines beside a standard-rated document charge (aligned-ibrp-o-11 and -14)", () => {
    const freight: AllowanceCharge = { ...ac("charge", "10.00", s10("10.00")), reason: "Freight" };
    const totals = totalsOf("110.00", "1.00", "111.00", { lines: "100.00", charges: "10.00" });
    expect(
      refusedRules(
        invoice([line("100.00", nil("O"))], [freight], totals, undefined, [
          S10,
          code("O", "out_of_scope"),
        ]),
      ),
    ).toEqual(["aligned-ibrp-o-11-aunz", "aligned-ibrp-o-14-aunz"]);
    // The would-be output: a standard-rated line's UBL turned to O, with the
    // O row beside the S row (PINT's O rules start from an O row).
    const xml = written(
      invoice(
        [line("100.00")],
        [freight],
        totalsOf("110.00", "11.00", "121.00", { lines: "100.00", charges: "10.00" }),
      ),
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
    // s-09 has no such exception: within 1.00 of base × rate. Each line's
    // GST is within 0.01 of its net × rate, so at 1000.00 in one line no
    // GST meets 051; in 200 lines of 2.49 each, a printed row of 0.00 GST
    // meets 051 and not s-09; at 100.00, 0.40 meets both.
    const S04 = code("S04", "standard", "0.4");
    const low = (lines: Line[], net: string, gst: string) =>
      invoice(lines, [], totalsOf(net, gst, (Number(net) + Number(gst)).toFixed(2)), undefined, [
        S04,
      ]);
    expect(
      refusedRules(low([line("1000.00", { code: "S04", amount: "4.00" })], "1000.00", "4.00")),
    ).toEqual(["aligned-ibrp-051-aunz"]);
    const small = Array.from({ length: 200 }, () => line("2.49", nil("S04")));
    const printed = invoice(
      small,
      [],
      totalsOf("498.00", "0.00", "498.00"),
      [{ code: "S04", base: "498.00", amount: "0.00" }],
      [S04],
    );
    expect(refusedRules(printed)).toEqual(["aligned-ibrp-s-09-aunz"]);
    // With no row printed, toUbl's is 498.00 × 0.4%, 1.99, which 051 fails.
    expect(refusedRules(low(small, "498.00", "1.99"))).toEqual(["aligned-ibrp-051-aunz"]);
    expectPasses(written(low([line("100.00", { code: "S04", amount: "0.40" })], "100.00", "0.40")));
    // At 10%, within 1.00 of round(base × rate) / 100: each line of 1.00 at
    // 0.11 GST is within its cent; 100 of them are within 1.00, 101 aren't.
    const ten = (n: number) => {
      const net = n.toFixed(2);
      const gst = (n * 0.11).toFixed(2);
      return invoice(
        Array.from({ length: n }, () => line("1.00", { code: "S10", amount: "0.11" })),
        [],
        totalsOf(net, gst, (n * 1.11).toFixed(2)),
        [{ code: "S10", base: net, amount: gst }],
      );
    };
    written(ten(100));
    // At a rate that rounds above 0, s-09 is 051's test: both fire.
    expect(refusedRules(ten(101))).toEqual(["aligned-ibrp-051-aunz", "aligned-ibrp-s-09-aunz"]);
    const xml = written(
      invoice([line("1000.00")], [], totalsOf("1000.00", "100.00", "1100.00"), [
        { code: "S10", base: "1000.00", amount: "100.00" },
      ]),
    );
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

  test("an item's standard id scheme and country of origin (ibr-064, ibr-cl-21, ibr-cl-15)", () => {
    const items = (change: (line: Line) => void = () => {}) => {
      const v = JSON.parse(
        readFileSync(new URL("converter/lines-and-items.json", VECTORS), "utf8"),
      ) as { document: BookkeeDocument };
      const d = structuredClone(v.document);
      change(d.lines?.[0] as Line);
      return d;
    };
    const xml = written(items());
    expectPasses(xml);
    const SCHEME = "/lines/0/barcode/scheme";
    // No scheme: ibr-064.
    expect(refusals(items((l) => (l.barcode = { value: "09312345678907" })))).toEqual([
      ["ibr-064", "missing_term", [SCHEME]],
    ]);
    expectFires(edit(xml, / schemeID="0160"/, ""), ["ibr-064"]);
    // A scheme that isn't an ICD code: ibr-cl-21.
    expect(
      refusals(items((l) => (l.barcode = { scheme: "0092", value: "09312345678907" }))),
    ).toEqual([["ibr-cl-21", "invalid_value", [SCHEME]]]);
    expectFires(edit(xml, / schemeID="0160"/, ' schemeID="0092"'), ["ibr-cl-21"]);
    // A country that isn't ISO 3166-1: ibr-cl-15.
    expect(refusals(items((l) => (l.origin_country = "UK")))).toEqual([
      ["ibr-cl-15", "invalid_value", ["/lines/0/origin_country"]],
    ]);
    expectFires(edit(xml, /(<cac:OriginCountry>\s*<cbc:IdentificationCode>)AU</, "$1UK<"), [
      "ibr-cl-15",
    ]);
    // 1A and XI pass both.
    for (const country of ["1A", "XI"])
      expectPasses(written(items((l) => (l.origin_country = country))));
  });
});

describe("written documents the validator passes, at both targets", () => {
  test("two codes of one rate, a row each, merged into one row", () => {
    const S10C = code("S10c", "standard", "10");
    const xml = written(
      invoice(
        [line("100.00"), line("50.00", { code: "S10c", amount: "5.00" })],
        [],
        totalsOf("150.00", "15.00", "165.00"),
        [
          { code: "S10", base: "100.00", amount: "10.00" },
          { code: "S10c", base: "50.00", amount: "5.00" },
        ],
        [S10, S10C],
      ),
    );
    expect(xml.match(/<cac:TaxSubtotal>/g)?.length).toBe(1);
    expectPasses(xml);
  });

  test("an ABN or NZBN with only outer spaces is written as given, in every place: PINT trims them", () => {
    const d = invoice([line("100.00")], [], totalsOf("100.00", "10.00", "110.00"));
    (d.supplier as Party).identifiers = [
      { scheme: "AU:ABN", value: " 51824753556" },
      { scheme: "AU:ABN", value: "51824753556 ", legal: true },
    ];
    (d.supplier as { endpoint: unknown }).endpoint = { scheme: "0151", value: " 51824753556 " };
    d.buyer = {
      name: "Totara Supplies Limited",
      endpoint: { scheme: "0088", value: " 9429000000024 " },
      identifiers: [
        { scheme: "NZ:NZBN", value: "9429000000024 " },
        { scheme: "NZ:NZBN", value: " 9429000000024", legal: true },
      ],
      address: { country: "NZ" },
    };
    const xml = written(d);
    for (const given of [" 51824753556 ", " 51824753556<", "51824753556 <", " 9429000000024 "])
      expect(xml).toContain(given.endsWith("<") ? `>${given}` : `>${given}<`);
    expect(xml).toContain(">9429000000024 <");
    expect(xml).toContain("> 9429000000024<");
    expectPasses(xml);
    // Any other space is not trimmed by normalize-space(): the value fails as
    // given, so it is refused.
    for (const pad of ["\u00A0", "\u2009", "\uFEFF"]) {
      const bad = structuredClone(d);
      ((bad.supplier as Party).endpoint as { value: string }).value = `51824753556${pad}`;
      ((bad.buyer as Party).endpoint as { value: string }).value = `${pad}9429000000024`;
      expect(refusals(bad)).toEqual([
        ["ibr-120", "invalid_value", ["/supplier/endpoint/value"]],
        ["ibr-068", "invalid_value", ["/buyer/endpoint/value"]],
      ]);
      expectFires(
        edit(xml, /(<cbc:EndpointID schemeID="0151">) 51824753556 </, `$151824753556${pad}<`),
        ["ibr-120"],
      );
      expectFires(
        edit(xml, /(<cbc:EndpointID schemeID="0088">) 9429000000024 </, `$1${pad}9429000000024<`),
        ["ibr-068"],
      );
    }
  });

  test("an NZ buyer's NZBN given with spaces is refused (ibr-068): written as given, it fails", () => {
    const d = invoice([line("100.00")], [], totalsOf("100.00", "10.00", "110.00"));
    d.buyer = {
      name: "Totara Supplies Limited",
      identifiers: [{ scheme: "NZ:NZBN", value: "9429000000024" }],
      address: { country: "NZ" },
    };
    const xml = written(d);
    // The address the library builds from it is its digits.
    expect(xml).toContain('<cbc:EndpointID schemeID="0088">9429000000024</cbc:EndpointID>');
    expectPasses(xml);
    const spaced = structuredClone(d);
    ((spaced.buyer as Party).identifiers as { value: string }[])[0] = {
      scheme: "NZ:NZBN",
      value: " 9429 0000 00024 ",
    } as never;
    expect(refusals(spaced)).toEqual([
      ["ibr-068", "invalid_value", ["/buyer/identifiers/0/value"]],
    ]);
    expectFires(
      edit(
        xml,
        /(<cac:PartyIdentification>\s*<cbc:ID schemeID="0088">)9429000000024</,
        "$1 9429 0000 00024 <",
      ),
      ["ibr-068"],
    );
  });

  test("an S row within 1.00 of its rate's charges passes s-08 there too", () => {
    // The validator's s-08 on the would-be output: the row's base 20.00 is
    // the document charge's. 051 and s-09 fire on its GST.
    const xml = written(
      invoice(
        [line("100.00")],
        [ac("charge", "20.00", s10("20.00"))],
        totalsOf("120.00", "12.00", "132.00", { lines: "100.00", charges: "20.00" }),
      ),
    );
    expectPasses(xml);
    const edited = edit(
      xml,
      /(<cac:TaxSubtotal>\s*<cbc:TaxableAmount currencyID="AUD">)120\.00</,
      "$120.00<",
    );
    if (!READY) return;
    for (const [target, failed] of Object.entries(failedRules(edited)))
      expect({ target, s08: failed.includes("aligned-ibrp-s-08-aunz") }).toEqual({
        target,
        s08: false,
      });
  });
});

describe("an ABN or NZBN that isn't valid, or isn't its digits: refused under the rule the validator fires", () => {
  test("an ABN: ibr-120, at the address, identifier or legal id", () => {
    const d = invoice([line("100.00")], [], totalsOf("100.00", "10.00", "110.00"));
    (d.supplier as Party).identifiers = [
      { scheme: "AU:ABN", value: "51824753556" },
      { scheme: "AU:ABN", value: "51824753556", legal: true },
    ];
    (d.supplier as { endpoint: unknown }).endpoint = { scheme: "0151", value: "51824753556" };
    const xml = written(d);
    expectPasses(xml);
    const BAD = "51824753557";
    const SPACED = "51 824 753 556";
    for (const [at, change] of [
      [
        "/supplier/endpoint/value",
        (x: BookkeeDocument, v: string) =>
          (((x.supplier as Party).endpoint as { value: string }).value = v),
      ],
      [
        "/supplier/identifiers/0/value",
        (x: BookkeeDocument, v: string) =>
          ((((x.supplier as Party).identifiers ?? [])[0] as { value: string }).value = v),
      ],
      [
        "/supplier/identifiers/1/value",
        (x: BookkeeDocument, v: string) =>
          ((((x.supplier as Party).identifiers ?? [])[1] as { value: string }).value = v),
      ],
    ] as const) {
      for (const value of [BAD, SPACED]) {
        const bad = structuredClone(d);
        change(bad, value);
        expect(refusals(bad)).toEqual([["ibr-120", "invalid_value", [at]]]);
      }
    }
    expectFires(edit(xml, /(<cbc:EndpointID schemeID="0151">)51824753556</, `$1${BAD}<`), [
      "ibr-120",
    ]);
    expectFires(
      edit(xml, /(<cac:PartyIdentification>\s*<cbc:ID schemeID="0151">)51824753556</, `$1${BAD}<`),
      ["ibr-120"],
    );
    expectFires(edit(xml, /(<cbc:CompanyID schemeID="0151">)51824753556</, `$1${BAD}<`), [
      "ibr-120",
    ]);
  });

  test("an NZBN: ibr-068, at the address, identifier or legal id", () => {
    const d = invoice([line("100.00")], [], totalsOf("100.00", "10.00", "110.00"));
    d.buyer = {
      name: "Totara Supplies Limited",
      endpoint: { scheme: "0088", value: "9429000000024" },
      identifiers: [
        { scheme: "NZ:NZBN", value: "9429000000024" },
        { scheme: "NZ:NZBN", value: "9429000000024", legal: true },
      ],
      address: { country: "NZ" },
    };
    const xml = written(d);
    expectPasses(xml);
    const BAD = "9429000000025";
    const SPACED = "9429 0000 00024";
    for (const [at, change] of [
      [
        "/buyer/endpoint/value",
        (x: BookkeeDocument, v: string) =>
          (((x.buyer as Party).endpoint as { value: string }).value = v),
      ],
      [
        "/buyer/identifiers/0/value",
        (x: BookkeeDocument, v: string) =>
          ((((x.buyer as Party).identifiers ?? [])[0] as { value: string }).value = v),
      ],
      [
        "/buyer/identifiers/1/value",
        (x: BookkeeDocument, v: string) =>
          ((((x.buyer as Party).identifiers ?? [])[1] as { value: string }).value = v),
      ],
    ] as const) {
      for (const value of [BAD, SPACED]) {
        const bad = structuredClone(d);
        change(bad, value);
        expect(refusals(bad)).toEqual([["ibr-068", "invalid_value", [at]]]);
      }
    }
    expectFires(edit(xml, /(<cbc:EndpointID schemeID="0088">)9429000000024</, `$1${BAD}<`), [
      "ibr-068",
    ]);
    expectFires(
      edit(
        xml,
        /(<cac:PartyIdentification>\s*<cbc:ID schemeID="0088">)9429000000024</,
        `$1${BAD}<`,
      ),
      ["ibr-068"],
    );
    expectFires(edit(xml, /(<cbc:CompanyID schemeID="0088">)9429000000024</, `$1${BAD}<`), [
      "ibr-068",
    ]);
  });
});
