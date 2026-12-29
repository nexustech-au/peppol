/**
 * Received UBL with a tax scheme or category PINT A-NZ can't hold, read with
 * toJson and written back with toUbl, against the validator. For each case,
 * the rules toUbl refuses with must be the ones the validator fires on the
 * received UBL; where it fires none, toUbl writes it back and the output
 * passes. Rules: aligned-ibrp-050-aunz, -059, -032-aunz, -037-aunz, -047-aunz,
 * aligned-ibrp-cl-01-aunz and ibr-087, with ibt-149 for a base quantity the
 * schema refuses first.
 */
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ToUblResult, toUbl } from "../src/to-ubl";
import {
  HAVE_ARTEFACTS,
  officialExamples,
  toJson,
  type ValidatorResult,
  VECTORS,
  validatorFailures,
} from "./helpers";

setDefaultTimeout(120_000);

const REPO = new URL("../../../", import.meta.url).pathname;
const VALIDATOR = join(REPO, "target/release/peppol-validate");
const READY = existsSync(VALIDATOR) && HAVE_ARTEFACTS;
const TARGETS = ["pint-aunz@1.1.3", "pint-aunz@1.1.4"] as const;
/** The allowance and charge rules a price discount's own rule shadows (kept-rules.ts). */
const SHADOWED = [
  "ibr-031",
  "ibr-033",
  "ibr-036",
  "ibr-038",
  "ibr-041",
  "ibr-042",
  "ibr-043",
  "ibr-044",
  "ibr-sr-30",
  "ibr-sr-31",
  "aligned-ibrp-054",
  "aligned-ibrp-055",
  "aligned-ibrp-057",
  "aligned-ibrp-058",
];

const RULES = new Set([
  "aligned-ibrp-050-aunz",
  "aligned-ibrp-059",
  "aligned-ibrp-032-aunz",
  "aligned-ibrp-037-aunz",
  "aligned-ibrp-047-aunz",
  "aligned-ibrp-cl-01-aunz",
  "ibr-087",
  "aligned-ibrp-s-08-aunz",
  "aligned-ibrp-z-08-aunz",
  "aligned-ibrp-021",
  "ibr-126",
  "ibr-068",
  "ibr-120",
  "aligned-ibrp-005",
  "ibr-co-15",
  "ibr-091",
  "ibr-121",
  "ibr-122",
  "ibr-123",
  "ibr-124",
  "ibr-125",
  ...SHADOWED,
]);

function written(name: string): string {
  const v = JSON.parse(readFileSync(new URL(`converter/${name}.json`, VECTORS), "utf8"));
  return (toUbl(v.document, v.options) as ToUblResult).xml;
}

/**
 * A validator result read: the rules of interest it fires, whether the schema
 * failed, and whether it passes, which needs every step run (validatorFailures).
 */
function judge(result: ValidatorResult | undefined): {
  fired: string[];
  all: string[];
  schema: boolean;
  ok: boolean;
} {
  const steps = result?.steps ?? [];
  const failed = steps.flatMap((s) => (s.failed ?? []).filter((f) => f.flag === "fatal"));
  return {
    fired: [...new Set(failed.map((f) => f.rule).filter((r) => RULES.has(r)))].sort(),
    all: [...new Set(failed.map((f) => f.rule))].sort(),
    schema: steps.some((s) => (s.errors ?? []).length > 0),
    ok: validatorFailures(result, { fatal: true }).length === 0,
  };
}

/** The validator's result on the XML at a target. */
function validate(xml: string, target: string): ReturnType<typeof judge> {
  const tmp = mkdtempSync(join(tmpdir(), "peppol-kept-taxes-"));
  try {
    const file = join(tmp, "case.xml");
    writeFileSync(file, xml);
    const run = Bun.spawnSync([
      VALIDATOR,
      "--artefacts",
      join(REPO, "artefacts/cache"),
      "--target",
      target,
      file,
    ]);
    const [report] = JSON.parse(run.stdout.toString()) as { result: ValidatorResult }[];
    return judge(report?.result);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

function edit(xml: string, from: string | RegExp, to: string): string {
  const out = xml.replace(from, to);
  if (out === xml) throw new Error(`edit: ${String(from)} not found`);
  return out;
}

const PAYMENT = written("payment");
const ACS = written("allowances-charges");
const vat = (scheme: string) => `<cac:TaxScheme><cbc:ID>${scheme}</cbc:ID></cac:TaxScheme>`;
const category = (local: string, scheme: string) =>
  `<cac:${local}><cbc:ID>S</cbc:ID><cbc:Percent>10</cbc:Percent>${scheme}</cac:${local}>`;
/** The `n`th (from 0) document allowance or charge, edited. */
const docAc = (n: number, change: (ac: string) => string) => {
  let i = -1;
  const body = ACS.slice(0, ACS.indexOf("<cac:InvoiceLine>"));
  const rest = ACS.slice(body.length);
  return (
    body.replace(/<cac:AllowanceCharge>[\s\S]*?<\/cac:AllowanceCharge>/g, (ac) =>
      ++i === n ? change(ac) : ac,
    ) + rest
  );
};
const indicatorOf = (n: number) =>
  /<cbc:ChargeIndicator>(\w+)</.exec(
    ACS.slice(0, ACS.indexOf("<cac:InvoiceLine>")).match(
      /<cac:AllowanceCharge>[\s\S]*?<\/cac:AllowanceCharge>/g,
    )?.[n] ?? "",
  )?.[1];
const charge = [0, 1, 2].find((n) => indicatorOf(n) === "true") as number;
const allowance = [0, 1, 2].find((n) => indicatorOf(n) === "false") as number;
const lineScheme = (xml: string, scheme: string) =>
  edit(
    xml,
    /(<cac:ClassifiedTaxCategory>[\s\S]*?)<cac:TaxScheme>[\s\S]*?<\/cac:TaxScheme>/,
    `$1${scheme}`,
  );
const rowScheme = (scheme: string) =>
  edit(
    PAYMENT,
    /(<cac:TaxSubtotal>[\s\S]*?)<cac:TaxScheme>[\s\S]*?<\/cac:TaxScheme>/,
    `$1${scheme}`,
  );
const acScheme = (n: number, scheme: string) =>
  docAc(n, (ac) => ac.replace(/<cac:TaxScheme>[\s\S]*?<\/cac:TaxScheme>/, scheme));
const withBase = (base: string) =>
  edit(
    edit(PAYMENT, ">89.95</cbc:PriceAmount>", ">8995</cbc:PriceAmount>"),
    "</cbc:PriceAmount>",
    `</cbc:PriceAmount><cbc:BaseQuantity unitCode="EA">${base}</cbc:BaseQuantity>`,
  );

const NO_ID = ["<cac:TaxScheme/>", "<cac:TaxScheme><cbc:Name>GST</cbc:Name></cac:TaxScheme>"];
const cases: [string, string][] = [
  // Another category beside the GST one: 032 and 037 pass, so it's written back.
  ...(["charge", "allowance"] as const).flatMap((kind): [string, string][] => {
    const n = kind === "charge" ? charge : allowance;
    return [
      [
        `a document ${kind} with a VAT category after its GST one`,
        docAc(n, (ac) =>
          ac.replace(
            "</cac:TaxCategory>",
            `</cac:TaxCategory>${category("TaxCategory", vat("VAT"))}`,
          ),
        ),
      ],
      [
        `a document ${kind} with a VAT category before its GST one`,
        docAc(n, (ac) =>
          ac.replace(
            "<cac:TaxCategory>",
            `${category("TaxCategory", vat("VAT"))}<cac:TaxCategory>`,
          ),
        ),
      ],
      [`a document ${kind} in VAT`, acScheme(n, vat("VAT"))],
      [`a document ${kind} in a blank scheme`, acScheme(n, vat(" "))],
      ...NO_ID.map((s, k): [string, string] => [
        `a document ${kind} in a scheme with no ID (${k})`,
        acScheme(n, s),
      ]),
    ];
  }),
  // A line's own allowance or charge in VAT: no rule looks there.
  [
    "a line's own allowance in VAT",
    edit(
      ACS,
      /(<cac:InvoiceLine>[\s\S]*?<cbc:Amount currencyID="AUD">[^<]*<\/cbc:Amount>)/,
      `$1${category("TaxCategory", vat("VAT"))}`,
    ),
  ],
  // Lines.
  ["a line in VAT", lineScheme(PAYMENT, vat("VAT"))],
  ["a line in a blank scheme", lineScheme(PAYMENT, vat(""))],
  ...NO_ID.map((s, k): [string, string] => [
    `a line in a scheme with no ID (${k})`,
    lineScheme(PAYMENT, s),
  ]),
  [
    "a line with a second category, in VAT",
    edit(
      PAYMENT,
      "</cac:ClassifiedTaxCategory>",
      `</cac:ClassifiedTaxCategory>${category("ClassifiedTaxCategory", vat("VAT"))}`,
    ),
  ],
  [
    "a line with a second category, in GST",
    edit(
      PAYMENT,
      "</cac:ClassifiedTaxCategory>",
      `</cac:ClassifiedTaxCategory>${category("ClassifiedTaxCategory", vat("GST"))}`,
    ),
  ],
  [
    "a line with a VAT category before its GST one",
    edit(
      PAYMENT,
      "<cac:ClassifiedTaxCategory>",
      `${category("ClassifiedTaxCategory", vat("VAT"))}<cac:ClassifiedTaxCategory>`,
    ),
  ],
  // Breakdown rows.
  ["a row in VAT", rowScheme(vat("VAT"))],
  ["a row in a blank scheme", rowScheme(vat(""))],
  ...NO_ID.map((s, k): [string, string] => [`a row in a scheme with no ID (${k})`, rowScheme(s)]),
  // Categories PINT A-NZ doesn't use.
  ["a line and row in category K", PAYMENT.replace(/<cbc:ID>S<\/cbc:ID>/g, "<cbc:ID>K</cbc:ID>")],
  [
    "a line and row in S followed by a no-break space",
    PAYMENT.replace(/<cbc:ID>S<\/cbc:ID>/g, "<cbc:ID>S\u00a0</cbc:ID>"),
  ],
  // Base quantities.
  ["a base quantity of 0", withBase("0")],
  ["a base quantity of -1", withBase("-1")],
];

/** A result whose schema steps pass and whose rule steps didn't finish. */
const INCOMPLETE: ValidatorResult = {
  status: "incomplete",
  steps: [
    { step: "parse", status: "pass" },
    { step: "xsd", status: "pass" },
    { step: "pint", status: "incomplete" },
    { step: "pint-aunz", status: "incomplete" },
  ],
};

describe("the validator result read", () => {
  test("rule steps that didn't finish aren't a pass", () => {
    expect(judge(INCOMPLETE)).toEqual({ fired: [], all: [], schema: false, ok: false });
    expect(judge(undefined).ok).toBe(false);
  });
});

describe.skipIf(!READY)(
  "kept taxes: toUbl refuses what the validator fires on the received UBL",
  () => {
    test("the cases are what they say: the base documents pass", () => {
      for (const target of TARGETS) {
        expect(validate(PAYMENT, target).ok).toBe(true);
        expect(validate(ACS, target).ok).toBe(true);
      }
      expect([charge, allowance].every((n) => n !== undefined)).toBe(true);
    });

    test.each(cases)("%s", (_name, xml) => {
      const { document } = toJson(xml);
      const out = toUbl(document, { target: "pint-aunz@1.1.4" });
      for (const target of TARGETS) {
        const source = validate(xml, target);
        if (source.fired.length === 0) {
          // Nothing fires: it's written back, and the output passes.
          if (!out.ok) throw new Error(`${target}: ${JSON.stringify(out.refusals)}`);
          expect({ target, ok: validate(out.xml, target).ok }).toEqual({ target, ok: true });
        } else {
          if (out.ok) throw new Error(`${target}: expected ${source.fired.join(", ")}`);
          const named = [...new Set(out.refusals.map((r) => r.rule).filter((r) => RULES.has(r)))];
          // A kept fragment of a kind the library doesn't check (a GST
          // category, say) is refused as such, under `unmapped`, not under
          // the rules it fails.
          if (named.length === 0 && out.refusals.some((r) => r.rule === "unmapped")) continue;
          expect({ target, named: named.sort() }).toEqual({ target, named: source.fired });
        }
      }
    });

    describe("another category kept on a document allowance or charge, counted as the validator counts it", () => {
      // allowances-charges, with a zero-rated line of 20.00 and its row.
      const v = JSON.parse(
        readFileSync(new URL("converter/allowances-charges.json", VECTORS), "utf8"),
      ).document;
      v.tax_codes.push({ id: "Z", category: "GST", rate: "free" });
      v.lines.push({
        name: "Zero-rated",
        quantity: "1",
        unit_price: "20.00",
        net: "20.00",
        tax: { code: "Z", amount: "0.00" },
      });
      v.taxes.push({ code: "Z", base: "20.00", amount: "0.00" });
      Object.assign(v.totals, { lines: "175.00", net: "180.00", total: "196.00", due: "196.00" });
      const zDoc = (toUbl(v, { target: "pint-aunz@1.1.4" }) as ToUblResult).xml;
      const second = (id: string, percent: string) =>
        `<cac:TaxCategory><cbc:ID>${id}</cbc:ID><cbc:Percent>${percent}</cbc:Percent>${vat("VAT")}</cac:TaxCategory>`;
      const onAc = (xml: string, n: number, extra: string) => {
        let i = -1;
        const at = xml.indexOf("<cac:InvoiceLine>");
        return (
          xml
            .slice(0, at)
            .replace(/<cac:AllowanceCharge>[\s\S]*?<\/cac:AllowanceCharge>/g, (ac) =>
              ++i === n ? ac.replace("</cac:TaxCategory>", `</cac:TaxCategory>${extra}`) : ac,
            ) + xml.slice(at)
        );
      };
      const zRow = (xml: string, base: string) =>
        xml.replace(
          /(<cbc:TaxableAmount currencyID="AUD">)20\.00(<\/cbc:TaxableAmount>\s*<cbc:TaxAmount currencyID="AUD">0\.00<\/cbc:TaxAmount>\s*<cac:TaxCategory>\s*<cbc:ID>Z)/,
          `$1${base}$2`,
        );
      const outcome = (xml: string) => {
        const { report, document } = toJson(xml);
        const out = toUbl(document, { target: "pint-aunz@1.1.4" });
        return {
          warned: report.warnings
            .filter((w) => w.code === "W_TAX_CATEGORY" || w.code === "W_ARITH_TOTAL")
            .map((w) => w.rule ?? w.code),
          refused: out.ok ? [] : [...new Set(out.refusals.map((r) => r.rule))],
        };
      };

      test("the base passes", () => {
        for (const target of TARGETS) expect(validate(zDoc, target).ok).toBe(true);
      });

      test.each([
        ["allowance", allowance],
        ["charge", charge],
      ] as const)(
        "a Z category in VAT on the %s: refused under z-08 where the Z row leaves it out, written where it holds",
        (_kind, n) => {
          const kept = onAc(zDoc, n, second("Z", "0"));
          const sign = _kind === "allowance" ? -10 : 15;
          const holds = zRow(kept, (20 + sign).toFixed(2));
          expect(holds).not.toBe(kept);
          for (const target of TARGETS) {
            // As printed, the Z row leaves the allowance or charge out: z-08 fires.
            expect(validate(kept, target).fired).toContain("aligned-ibrp-z-08-aunz");
            // Counting it, the row holds: nothing fires.
            expect({ target, ok: validate(holds, target).ok }).toEqual({ target, ok: true });
          }
          // Warned either way; refused under z-08 only where it fires.
          expect(outcome(kept)).toEqual({
            warned: ["W_TAX_CATEGORY"],
            refused: ["aligned-ibrp-z-08-aunz"],
          });
          expect(outcome(holds)).toEqual({ warned: ["W_TAX_CATEGORY"], refused: [] });
          const out = toUbl(toJson(holds).document, { target: "pint-aunz@1.1.4" });
          if (!out.ok) throw new Error(JSON.stringify(out.refusals));
          for (const target of TARGETS) expect(validate(out.xml, target).ok).toBe(true);
        },
      );

      test("a Z category in VAT with no Z row or item: written, and it passes", () => {
        const xml = onAc(ACS, allowance, second("Z", "0"));
        for (const target of TARGETS) expect(validate(xml, target).ok).toBe(true);
        const out = toUbl(toJson(xml).document, { target: "pint-aunz@1.1.4" });
        if (!out.ok) throw new Error(JSON.stringify(out.refusals));
        for (const target of TARGETS) expect(validate(out.xml, target).ok).toBe(true);
      });

      test.each([["AE"], [""], ["S\u00a0"]])(
        "an off-list category %p in VAT: refused under cl-01, as it fires",
        (id) => {
          const line = ACS.indexOf("<cac:InvoiceLine>");
          for (const xml of [
            onAc(ACS, allowance, second(id, "0")),
            onAc(ACS, charge, second(id, "0")),
            ACS.slice(0, line) +
              ACS.slice(line).replace(
                /(<cac:InvoiceLine>[\s\S]*?<cac:AllowanceCharge>[\s\S]*?<cbc:Amount currencyID="AUD">[^<]*<\/cbc:Amount>)/,
                `$1${second(id, "0")}`,
              ),
          ]) {
            for (const target of TARGETS)
              expect(validate(xml, target).fired).toContain("aligned-ibrp-cl-01-aunz");
            const out = toUbl(toJson(xml).document, { target: "pint-aunz@1.1.4" });
            if (out.ok) throw new Error("expected a refusal");
            expect(out.refusals.map((r) => r.rule)).toContain("aligned-ibrp-cl-01-aunz");
          }
        },
      );
    });

    test("a tax breakdown in another currency's tax total: toJson warns of the rule it fires", () => {
      const total = /<cac:TaxTotal>[\s\S]*?<\/cac:TaxTotal>/.exec(PAYMENT)?.[0] as string;
      const usd = total.replaceAll('currencyID="AUD"', 'currencyID="USD"');
      const taxCurrency = (xml: string) =>
        edit(
          xml,
          "</cbc:DocumentCurrencyCode>",
          "</cbc:DocumentCurrencyCode><cbc:TaxCurrencyCode>USD</cbc:TaxCurrencyCode>",
        );
      for (const xml of [
        taxCurrency(edit(PAYMENT, total, total + usd)),
        taxCurrency(edit(PAYMENT, total, usd + total)),
        edit(PAYMENT, total, usd + total),
      ]) {
        const warned = toJson(xml).report.warnings.filter((w) => w.code === "W_CURRENCY");
        // Each of the two that fires is warned: aligned-ibrp-022 too, with a tax currency.
        for (const target of TARGETS)
          expect({ target, warned: warned.map((w) => w.rule).sort() }).toEqual({
            target,
            warned: validate(xml, target).all.filter((r) => /^aligned-ibrp-02[12]$/.test(r)),
          });
        for (const target of TARGETS)
          expect({ target, fired: validate(xml, target).fired }).toMatchObject({
            target,
            fired: expect.arrayContaining(["aligned-ibrp-021"]),
          });
      }
      // The tax total alone in the other currency, as PINT A-NZ has it: passes, and no warning.
      const alone = taxCurrency(
        edit(
          PAYMENT,
          total,
          total + usd.replace(/<cac:TaxSubtotal>[\s\S]*<\/cac:TaxSubtotal>\s*/, ""),
        ),
      );
      expect(toJson(alone).report.warnings.map((w) => w.code)).not.toContain("W_CURRENCY");
      for (const target of TARGETS) expect(validate(alone, target).ok).toBe(true);
    });

    test("an amount in another currency: toJson warns of the rule it fires, ibr-126", () => {
      const amounts = [
        [
          "PayableAmount",
          /<cbc:PayableAmount currencyID="AUD">/,
          '<cbc:PayableAmount currencyID="NZD">',
        ],
        ["PriceAmount", /<cbc:PriceAmount currencyID="AUD">/, '<cbc:PriceAmount currencyID="NZD">'],
        [
          "TaxableAmount",
          /<cbc:TaxableAmount currencyID="AUD">/,
          '<cbc:TaxableAmount currencyID="NZD">',
        ],
      ] as const;
      for (const [name, from, to] of amounts) {
        const xml = edit(PAYMENT, from, to);
        const warned = toJson(xml).report.warnings.filter((w) => w.code === "W_CURRENCY");
        expect({ name, rules: warned.map((w) => w.rule) }).toEqual({ name, rules: ["ibr-126"] });
        for (const target of TARGETS)
          expect({ name, target, fired: validate(xml, target).fired }).toMatchObject({
            name,
            target,
            fired: expect.arrayContaining(["ibr-126"]),
          });
      }
    });

    test("a code or decimal padded with other than XML whitespace fails at the source, and is refused back", () => {
      const NBSP = "\u00a0";
      const cases = [
        [/(<cbc:DocumentCurrencyCode>)([^<]+)</, "ibr-cl-04"],
        [/(<cbc:IdentificationCode>)([^<]+)</, "ibr-cl-14"],
        [/(<cbc:PaymentMeansCode[^>]*>)([^<]+)</, "ibr-cl-16"],
        [/(<cbc:Percent>)([^<]+)</, "decimal"],
        [/(<cbc:InvoicedQuantity[^>]*>)([^<]+)</, "decimal"],
        [/(<cbc:PayableAmount[^>]*>)([^<]+)</, "decimal"],
      ] as const;
      for (const [at, rule] of cases) {
        const xml = edit(PAYMENT, at, `$1$2${NBSP}<`);
        for (const target of TARGETS)
          expect({ at: String(at), target, ok: validate(xml, target).ok }).toEqual({
            at: String(at),
            target,
            ok: false,
          });
        const back = toUbl(toJson(xml).document, { target: "pint-aunz@1.1.4" });
        expect({
          at: String(at),
          refused: !back.ok && back.refusals.some((f) => f.rule === rule),
        }).toEqual({
          at: String(at),
          refused: true,
        });
        // XML whitespace is the schema's to trim: it passes back.
        const spaced = edit(PAYMENT, at, "$1\n\t$2 <");
        expect({
          at: String(at),
          ok: toUbl(toJson(spaced).document, { target: "pint-aunz@1.1.4" }).ok,
        }).toEqual({
          at: String(at),
          ok: true,
        });
      }
      // A type code is kept as given, for toUbl to test.
      const typed = edit(PAYMENT, /(<cbc:InvoiceTypeCode>)([^<]+)</, `$1$2${NBSP}<`);
      for (const target of TARGETS)
        expect({ target, ok: validate(typed, target).ok }).toEqual({ target, ok: false });
      expect(toJson(typed).document.type_code).toBe(`380${NBSP}`);
    });

    test("a kept category PINT A-NZ doesn't use is warned, refused back, and fires cl-01 in the source", () => {
      for (const id of ["AE", " ", "S\u00a0"]) {
        const xml = edit(
          PAYMENT,
          /(<\/cac:ClassifiedTaxCategory>)/,
          `$1<cac:ClassifiedTaxCategory><cbc:ID>${id}</cbc:ID><cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:ClassifiedTaxCategory>`,
        );
        for (const target of TARGETS)
          expect({
            id,
            target,
            cl01: validate(xml, target).fired.includes("aligned-ibrp-cl-01-aunz"),
          }).toEqual({
            id,
            target,
            cl01: true,
          });
        const { document, report } = toJson(xml);
        const warned = report.warnings.filter((w) => w.rule === "aligned-ibrp-cl-01-aunz");
        expect(warned.map((w) => w.pointer)).toEqual(["/ext/org.peppol/unmapped/0"]);
        const back = toUbl(document, { target: "pint-aunz@1.1.4" });
        const cl01 = back.ok
          ? []
          : back.refusals.filter((f) => f.rule === "aligned-ibrp-cl-01-aunz");
        expect(cl01.map((f) => f.pointers)).toEqual([["/ext/org.peppol/unmapped/0"]]);
      }
    });

    test("a second GST category the rows don't count fails in the source, and toUbl refuses it under the rule the validator fires", () => {
      const second = (id: string, percent: string) =>
        `<cac:TaxCategory><cbc:ID>${id}</cbc:ID>${percent}<cac:TaxScheme><cbc:ID>GST</cbc:ID></cac:TaxScheme></cac:TaxCategory>`;
      // The document allowance gets a second category in GST: Z at 0% (no Z row), and S at 0%.
      for (const [extra, rule] of [
        [second("Z", "<cbc:Percent>0</cbc:Percent>"), "aligned-ibrp-z-01-aunz"],
        [second("S", "<cbc:Percent>0</cbc:Percent>"), "aligned-ibrp-s-06-aunz"],
      ] as const) {
        const xml = edit(
          ACS,
          /(<cbc:Amount currencyID="AUD">10\.00<\/cbc:Amount>[\s\S]*?<\/cac:TaxCategory>)/,
          `$1${extra}`,
        );
        for (const target of TARGETS)
          expect({ extra, target, ok: validate(xml, target).ok }).toEqual({
            extra,
            target,
            ok: false,
          });
        // Every rule on it is evaluated there: refused under the validator's own.
        const { report, document } = toJson(xml);
        expect(report.warnings.filter((w) => w.code === "W_UNMAPPED_REFUSED")).toEqual([]);
        for (const target of TARGETS) {
          const back = toUbl(document, { target });
          expect({ target, rules: back.ok ? [] : back.refusals.map((r) => r.rule) }).toEqual({
            target,
            rules: [rule],
          });
        }
      }
    });

    test("a second standard rate on a document allowance or charge: written where its first holds, refused alone where it doesn't", () => {
      const category = (percent: string) =>
        `<cac:TaxCategory><cbc:ID>S</cbc:ID><cbc:Percent>${percent}</cbc:Percent><cac:TaxScheme><cbc:ID>GST</cbc:ID></cac:TaxScheme></cac:TaxCategory>`;
      // ACS's allowance (10.00) or charge (15.00), its categories replaced:
      // the 10% row counts it either way, as the validator matches any.
      const on = (amount: string, categories: string[]) =>
        edit(
          ACS,
          new RegExp(
            `(<cbc:Amount currencyID="AUD">${amount.replace(".", "\\.")}</cbc:Amount>[\\s\\S]*?)<cac:TaxCategory>[\\s\\S]*?</cac:TaxCategory>`,
          ),
          `$1${categories.join("")}`,
        );
      for (const [amount, term, pointer] of [
        ["10.00", "ibt-095", "/allowances_charges/0/tax"],
        ["15.00", "ibt-102", "/allowances_charges/1/tax"],
      ] as const) {
        // S10 first, S20 kept: read by its first, written with both, and it passes.
        const holds = on(amount, [category("10"), category("20")]);
        for (const target of TARGETS) expect(validate(holds, target).ok).toBe(true);
        const json = toJson(holds);
        expect(json.document.ext?.["org.peppol"]?.unmapped?.map((f) => f.path)).toEqual([
          `/Invoice/cac:AllowanceCharge[${amount === "10.00" ? 1 : 2}]/cac:TaxCategory[2]`,
        ]);
        for (const target of TARGETS) {
          const out = toUbl(json.document, { target });
          if (!out.ok) throw new Error(JSON.stringify(out.refusals));
          expect(validate(out.xml, target).ok).toBe(true);
          expect(out.xml).toContain("<cbc:Percent>20</cbc:Percent>");
        }
        // S20 first, S10 kept: read by its first, the rows don't hold. Refused
        // at the kept category alone, not under the sums that read it.
        const fails = on(amount, [category("20"), category("10")]);
        for (const target of TARGETS) expect(validate(fails, target).ok).toBe(true);
        for (const target of TARGETS) {
          const back = toUbl(toJson(fails).document, { target });
          expect(back.ok ? [] : back.refusals.map((r) => [r.rule, r.reason, r.pointers])).toEqual([
            [term, "invalid_value", ["/ext/org.peppol/unmapped/0", pointer]],
          ]);
          if (!back.ok)
            expect(back.refusals[0]?.message).toBe(
              `Document ${term === "ibt-095" ? "allowance 1" : "charge 2"} has two tax categories, and reading the first, S 20%, fails the tax checks: the JSON holds one category ${term === "ibt-095" ? "an allowance" : "a charge"}, so it is refused`,
            );
        }
      }
      // Refused for another reason only: that refusal, and the second
      // category isn't named. Beside a failing first category, both.
      const unrelated = (xml: string) => {
        const { document } = toJson(xml);
        document.number = "";
        const back = toUbl(document, { target: "pint-aunz@1.1.4" });
        return back.ok ? [] : back.refusals.map((r) => r.rule);
      };
      expect(unrelated(on("10.00", [category("10"), category("20")]))).toEqual(["ibt-001"]);
      expect(unrelated(on("10.00", [category("20"), category("10")]))).toEqual([
        "ibt-095",
        "ibt-001",
      ]);
    });

    test("no official example's kept fragment is warned as one toUbl refuses", () => {
      for (const example of officialExamples())
        expect({
          name: example.name,
          warned: toJson(example.xml).report.warnings.filter(
            (w) => w.code === "W_UNMAPPED_REFUSED",
          ),
        }).toEqual({ name: example.name, warned: [] });
    });

    test("toJson warns of ibr-126 exactly where the validator fires it, kept amounts too, at each target", () => {
      const cases = [
        edit(
          PAYMENT,
          /(<cbc:PriceAmount[^>]*>[^<]*<\/cbc:PriceAmount>)/,
          '$1<cac:AllowanceCharge><cbc:ChargeIndicator>false</cbc:ChargeIndicator><cbc:Amount currencyID="NZD">1.00</cbc:Amount><cbc:BaseAmount currencyID="NZD">10.00</cbc:BaseAmount></cac:AllowanceCharge>',
        ),
        edit(
          PAYMENT,
          /(<cac:TaxSubtotal>[\s\S]*?)(<cac:TaxCategory>)/,
          '$1<cbc:PerUnitAmount currencyID="NZD">1.00</cbc:PerUnitAmount>$2',
        ),
        edit(
          PAYMENT,
          /(<cac:TaxTotal>)/,
          '<cac:PrepaidPayment><cbc:ID>P1</cbc:ID><cbc:PaidAmount currencyID="NZD">1.00</cbc:PaidAmount></cac:PrepaidPayment>$1',
        ),
        edit(PAYMENT, /(<cbc:PayableAmount currencyID=")AUD/, "$1NZD"),
      ];
      for (const xml of cases)
        for (const target of TARGETS) {
          const fired = validate(xml, target).fired.includes("ibr-126");
          const warned = toJson(xml, { target }).report.warnings.some((w) => w.rule === "ibr-126");
          expect({ target, warned }).toEqual({ target, warned: fired });
        }
    });

    test("a padded amount is warned under exactly the raw-text rules the validator fires, at each target", () => {
      const RAW = [
        "aligned-ibrp-005",
        "ibr-091",
        "ibr-121",
        "ibr-122",
        "ibr-123",
        "ibr-124",
        "ibr-125",
      ];
      const pads = [(t: string) => ` ${t}`, (t: string) => `${t} `, (t: string) => `\n ${t}\t`];
      for (const m of PAYMENT.matchAll(/<cbc:([A-Za-z]*Amount)( [^>]*)?>([^<]*)</g))
        for (const pad of pads) {
          const at = m.index as number;
          const xml =
            PAYMENT.slice(0, at) +
            m[0].replace(`>${m[3]}<`, `>${pad(m[3] as string)}<`) +
            PAYMENT.slice(at + m[0].length);
          for (const target of TARGETS) {
            const fired = validate(xml, target).fired.filter((r) => RAW.includes(r));
            const warned = toJson(xml, { target })
              .report.warnings.filter((w) => w.code === "W_AMOUNT_TRIMMED")
              .flatMap((w) => (w.detail.match(/^\[([^\]]*)\]/)?.[1] ?? "").split(", "))
              .sort();
            const name = `${m[1]} ${JSON.stringify(pad("x"))}`;
            expect({ name, target, warned }).toEqual({ name, target, warned: fired });
          }
        }
    });

    // Each rule the source fails is warned: a padded or lowercase document currency.
    const warnedRules = (xml: string, target: (typeof TARGETS)[number]) =>
      [
        ...new Set(
          toJson(xml, { target })
            .report.warnings.filter((w) => w.code === "W_CURRENCY")
            .map((w) => w.rule),
        ),
      ].sort();
    test("a padded document currency is read trimmed, and warned under each rule the source fails", () => {
      const xml = edit(PAYMENT, /(<cbc:DocumentCurrencyCode>)([^<]+)</, "$1 $2 <");
      for (const target of TARGETS) {
        const { all } = validate(xml, target);
        expect(all).toEqual(["ibr-126", "ibr-co-15"]);
        expect({ target, warned: warnedRules(xml, target) }).toEqual({ target, warned: all });
        expect(toJson(xml, { target }).document.currency).toBe("AUD");
      }
    });

    test("a lowercase document currency is kept as given, and warned under each rule the source fails", () => {
      const xml = edit(PAYMENT, /(<cbc:DocumentCurrencyCode>)([^<]+)</, "$1aud<");
      for (const target of TARGETS) {
        const { all } = validate(xml, target);
        // At 1.1.4 there is no tax total in it, too (ibr-sr-65).
        expect(all).toEqual(
          [
            "ibr-126",
            "ibr-cl-04",
            "ibr-co-15",
            ...(target === "pint-aunz@1.1.4" ? ["ibr-sr-65"] : []),
          ].sort(),
        );
        expect({ target, warned: warnedRules(xml, target) }).toEqual({ target, warned: all });
        expect(toJson(xml, { target }).document.currency).toBe("aud");
      }
    });

    // The document currency and, with a tax currency, a second tax total in it: each
    // rule the source fails is warned at its target; with none, at 1.1.4.
    test.each([
      ["aud", "NZD", true, "AUD"],
      [" AUD", "NZD", true, "AUD"],
      ["QQQ", "NZD", true, "AUD"],
      ["aud", "NZD", true, "aud"],
      [" AUD", "NZD", true, " AUD"],
      ["QQQ", "NZD", true, "QQQ"],
      ["aud", undefined, false, "aud"],
      [" AUD", undefined, false, " AUD"],
      ["AUD", "aud", true, "AUD"],
      ["AUD", "NZD", true, "AUD"],
      ["AUD", " NZD ", true, "AUD"],
      ["AUD", "nzd", true, "AUD"],
    ] as const)(
      "currency %p, tax currency %p, a second tax total %p, amounts in %p: warned as the validator fires",
      (doc, tax, second, amounts) => {
        const total = /<cac:TaxTotal>[\s\S]*?<\/cac:TaxTotal>/.exec(PAYMENT)?.[0] as string;
        const amount = /<cbc:TaxAmount currencyID="AUD">([^<]*)</.exec(total)?.[1];
        let xml = PAYMENT.replace(
          "<cbc:DocumentCurrencyCode>AUD</cbc:DocumentCurrencyCode>",
          `<cbc:DocumentCurrencyCode>${doc}</cbc:DocumentCurrencyCode>${tax === undefined ? "" : `<cbc:TaxCurrencyCode>${tax}</cbc:TaxCurrencyCode>`}`,
        ).replaceAll('currencyID="AUD"', `currencyID="${amounts}"`);
        if (second)
          xml = xml.replace(
            /<\/cac:TaxTotal>/,
            `</cac:TaxTotal><cac:TaxTotal><cbc:TaxAmount currencyID="NZD">${amount}</cbc:TaxAmount></cac:TaxTotal>`,
          );
        const fired = Object.fromEntries(TARGETS.map((t) => [t, validate(xml, t).all]));
        for (const target of [...TARGETS, undefined]) {
          const warned = [
            ...new Set(
              toJson(xml, target === undefined ? {} : { target })
                .report.warnings.filter((w) => w.code === "W_CURRENCY")
                .map((w) => w.rule),
            ),
          ].sort();
          const want = fired[target ?? "pint-aunz@1.1.4"] as string[];
          expect({ target, warned }).toEqual({ target, warned: want });
        }
      },
    );

    // Tax totals with and without a breakdown, in the document and the tax currency:
    // each tax-total currency rule the source fails is warned, at its target.
    const CURRENCY_RULES =
      /^(aligned-ibrp-02[12]|ibr-053|ibr-084|ibr-sr-6[56]|ibr-cl-0[345]|ibr-126)$/;
    test.each([
      [undefined, ["bare AUD"]],
      ["USD", ["bare AUD", "bare USD"]],
      [undefined, ["breakdown USD"]],
      ["USD", ["bare AUD"]],
      ["USD", ["breakdown USD"]],
      ["USD", ["breakdown AUD", "bare USD"]],
      ["USD", ["breakdown AUD", "bare AUD"]],
      [undefined, ["breakdown AUD", "breakdown USD"]],
      ["USD", ["bare USD", "breakdown AUD"]],
      [undefined, ["breakdown AUD", "breakdown AUD"]],
      [undefined, ["breakdown AUD", "bare AUD"]],
      ["USD", ["breakdown AUD", "bare USD", "bare USD"]],
    ] as const)("tax currency %p, tax totals %p: warned as the validator fires", (tax, totals) => {
      const total = /<cac:TaxTotal>[\s\S]*?<\/cac:TaxTotal>/.exec(PAYMENT)?.[0] as string;
      const amount = /<cbc:TaxAmount currencyID="AUD">([^<]*)</.exec(total)?.[1];
      const one = (t: string) => {
        const [kind, currency] = t.split(" ");
        return kind === "bare"
          ? `<cac:TaxTotal><cbc:TaxAmount currencyID="${currency}">${amount}</cbc:TaxAmount></cac:TaxTotal>`
          : total.replaceAll('currencyID="AUD"', `currencyID="${currency}"`);
      };
      let xml = PAYMENT.replace(total, totals.map(one).join(""));
      if (tax !== undefined)
        xml = edit(
          xml,
          "</cbc:DocumentCurrencyCode>",
          `</cbc:DocumentCurrencyCode><cbc:TaxCurrencyCode>${tax}</cbc:TaxCurrencyCode>`,
        );
      for (const target of TARGETS) {
        const warned = [
          ...new Set(
            toJson(xml, { target })
              .report.warnings.filter(
                (w) => w.code === "W_CURRENCY" && CURRENCY_RULES.test(w.rule ?? ""),
              )
              .map((w) => w.rule),
          ),
        ].sort();
        expect({ target, warned }).toEqual({
          target,
          warned: validate(xml, target).all.filter((r) => CURRENCY_RULES.test(r)),
        });
      }
    });

    test("one tax breakdown, in another currency beside a total with none: no aligned-ibrp-021", () => {
      const total = /<cac:TaxTotal>[\s\S]*?<\/cac:TaxTotal>/.exec(PAYMENT)?.[0] as string;
      const amount = /<cbc:TaxAmount currencyID="AUD">[^<]*<\/cbc:TaxAmount>/.exec(total)?.[0];
      const xml = PAYMENT.replace(
        total,
        `<cac:TaxTotal>${amount}</cac:TaxTotal>${total.replaceAll('currencyID="AUD"', 'currencyID="USD"')}`,
      ).replace(
        "</cbc:DocumentCurrencyCode>",
        "</cbc:DocumentCurrencyCode><cbc:TaxCurrencyCode>USD</cbc:TaxCurrencyCode>",
      );
      for (const target of TARGETS) {
        expect(validate(xml, target).all).toEqual([]);
        expect(warnedRules(xml, target)).toEqual([]);
      }
    });

    test("an ABN with a no-break space fails ibr-120 in the source, is warned, and isn't written back passing", () => {
      const xml = edit(PAYMENT, /(<cbc:EndpointID schemeID="0151">)([^<]+)</, "$1$2\u00a0<");
      for (const target of TARGETS) expect(validate(xml, target).fired).toContain("ibr-120");
      const { document, report } = toJson(xml);
      expect(report.warnings.map((w) => w.rule)).toContain("ibr-120");
      const back = toUbl(document, { target: "pint-aunz@1.1.4" });
      if (back.ok) for (const target of TARGETS) expect(validate(back.xml, target).ok).toBe(false);
    });

    test("an amount in another xs:decimal form is read in the JSON form, and passes on both targets", () => {
      const xml = edit(
        edit(PAYMENT, /(<cbc:PriceAmount currencyID="AUD">)([0-9.]+)</, "$1+$2<"),
        /(<cbc:PayableAmount currencyID="AUD">)([0-9.]+)</,
        "$10$2<",
      );
      const { document, report } = toJson(xml);
      expect(report.warnings).toEqual([]);
      const back = toUbl(document, { target: "pint-aunz@1.1.4" });
      if (!back.ok) throw new Error(JSON.stringify(back.refusals));
      expect(back.xml).toMatch(/<cbc:PriceAmount currencyID="AUD">[1-9]/);
      expect(back.xml).toMatch(/<cbc:PayableAmount currencyID="AUD">[1-9]/);
      const plain = toUbl(toJson(PAYMENT).document, { target: "pint-aunz@1.1.4" });
      expect(back.xml).toBe(plain.ok ? plain.xml : "");
      for (const target of TARGETS)
        expect({ target, ok: validate(back.xml, target).ok }).toEqual({ target, ok: true });
    });

    test("an ABN or GLN that fails its check reads alike in both countries, warned under the rule that fires", () => {
      const sellerId = (icd: string, value: string) =>
        edit(
          PAYMENT,
          /(<cac:AccountingSupplierParty>\s*<cac:Party>\s*<cbc:EndpointID[^>]*>[^<]*<\/cbc:EndpointID>)/,
          `$1<cac:PartyIdentification><cbc:ID schemeID="${icd}">${value}</cbc:ID></cac:PartyIdentification>`,
        );
      const cases = [
        // [UBL, the scheme read, the rule warned and fired (or none)]
        [
          edit(
            PAYMENT,
            '<cbc:EndpointID schemeID="0151">51824753556',
            '<cbc:EndpointID schemeID="0151">51824753557',
          ),
          undefined,
          "ibr-120",
        ],
        [
          edit(
            PAYMENT,
            '<cbc:CompanyID schemeID="0151">99000000032',
            '<cbc:CompanyID schemeID="0151">99 000 000 032',
          ),
          undefined,
          "ibr-120",
        ],
        [sellerId("0151", "51824753557"), "AU:ABN", "ibr-120"],
        [sellerId("0088", "9429000000001"), "NZ:NZBN", "ibr-068"],
        [sellerId("0088", "9429000000000"), "NZ:NZBN", undefined],
        [sellerId("0088", "4012345000009"), "GLN", undefined],
        [sellerId("0088", "4012345000000"), "GLN", "ibr-068"],
      ] as const;
      for (const [xml, scheme, rule] of cases) {
        const { document, report } = toJson(xml);
        if (scheme !== undefined) expect(document.supplier?.identifiers?.[0]?.scheme).toBe(scheme);
        const warned = report.warnings.filter((w) => w.code === "W_IDENTIFIER").map((w) => w.rule);
        expect(warned).toEqual(rule === undefined ? [] : [rule]);
        for (const target of TARGETS) {
          const fired = validate(xml, target).fired.filter(
            (r) => r === "ibr-068" || r === "ibr-120",
          );
          expect({ target, fired }).toEqual({ target, fired: rule === undefined ? [] : [rule] });
        }
      }
    });

    test("a base quantity that isn't a decimal fails the schema first: refused under unmapped, alone", () => {
      for (const base of ["lots", "1e2"]) {
        const xml = withBase(base);
        for (const target of TARGETS)
          expect({ base, target, ...validate(xml, target) }).toMatchObject({
            schema: true,
            ok: false,
          });
        const out = toUbl(toJson(xml).document, { target: "pint-aunz@1.1.4" });
        if (out.ok) throw new Error("expected a refusal");
        expect(out.refusals.map((r) => r.rule)).toEqual(["unmapped"]);
      }
    });
  },
);

describe.skipIf(!READY)(
  "a price discount's own rule shadows the allowance and charge rules",
  () => {
    // Each document would fail the rules beside it if they were tested on a price
    // discount; the validator passes it (a charge fails ibr-083 alone, its own rule's).
    // The amount rules (031, 036, 041, 043) can't be failed so: the schema needs the
    // amount.
    const invoice = written("payment").replace(/>\s+</g, "><");
    const price = /<cbc:PriceAmount currencyID="AUD">([^<]*)</.exec(invoice)?.[1] as string;
    const discount = (charge: boolean, inner: string) =>
      invoice.replace(
        /(<cbc:PriceAmount[^>]*>[^<]*<\/cbc:PriceAmount>)/,
        `$1<cac:AllowanceCharge><cbc:ChargeIndicator>${charge}</cbc:ChargeIndicator>${inner}</cac:AllowanceCharge>`,
      );
    const reason = (r: string) => `<cbc:AllowanceChargeReason>${r}</cbc:AllowanceChargeReason>`;
    test("the control: on the line itself, an allowance with no reason fails ibr-042", () => {
      const xml = invoice.replace(
        "<cac:Item>",
        '<cac:AllowanceCharge><cbc:ChargeIndicator>false</cbc:ChargeIndicator><cbc:Amount currencyID="AUD">0.00</cbc:Amount></cac:AllowanceCharge><cac:Item>',
      );
      for (const target of TARGETS) expect(validate(xml, target).fired).toEqual(["ibr-042"]);
    });
    const percent = "<cbc:MultiplierFactorNumeric>10</cbc:MultiplierFactorNumeric>";
    const amount = '<cbc:Amount currencyID="AUD">1.00</cbc:Amount>';
    const base = `<cbc:BaseAmount currencyID="AUD">${(Number(price) + 1).toFixed(2)}</cbc:BaseAmount>`;
    test.each([
      // ibr-sr-30, sr-31 (two reasons) and aligned-ibrp-057, 058 (a percentage, no base).
      [
        "two reasons and a percentage with no base",
        reason("One") + reason("Two") + percent + amount,
      ],
      // ibr-033, 038, 042, 044 (no reason) and aligned-ibrp-054, 055 (not base × percentage).
      ["no reason, and an amount that isn't its base × percentage", percent + amount + base],
    ])("%s", (_name, inner) => {
      for (const target of TARGETS) {
        expect({ target, ...validate(discount(false, inner), target) }).toEqual({
          target,
          fired: [],
          all: [],
          schema: false,
          ok: true,
        });
        const charge = validate(discount(true, inner), target);
        expect({ target, fired: charge.fired, schema: charge.schema }).toEqual({
          target,
          fired: [],
          schema: false,
        });
      }
    });
  },
);

describe.skipIf(!READY)("a credit note's tax total that isn't its breakdown's sum", () => {
  // toUbl names what the validator fires on the same figures, at each target,
  // and ibr-co-14 at 1.1.3 too: 1.1.3's check doesn't run on a credit note
  // (observed), and the library applies it anyway, as its documented limit.
  const vector = JSON.parse(
    readFileSync(new URL("converter/credit-note-two-references.json", VECTORS), "utf8"),
  );
  test.each([
    ["the payable amount left as it was", { tax: "6.00" }],
    ["the payable amount moved with it", { tax: "6.00", total: "56.00", due: "56.00" }],
  ])("%s", (_name, totals) => {
    const document = { ...vector.document, totals: { ...vector.document.totals, ...totals } };
    for (const target of TARGETS) {
      const out = toUbl(document, { target });
      const named = out.ok ? [] : [...new Set(out.refusals.map((r) => r.rule))].sort();
      // The UBL with the given figures: the written credit note, edited.
      let xml = written("credit-note-two-references");
      xml = edit(
        xml,
        /(<cac:TaxTotal>\s*<cbc:TaxAmount currencyID="AUD">)5\.00/,
        `$1${totals.tax}`,
      );
      if ("total" in totals)
        xml = edit(
          edit(xml, /(<cbc:TaxInclusiveAmount currencyID="AUD">)55\.00/, "$156.00"),
          /(<cbc:PayableAmount currencyID="AUD">)55\.00/,
          "$156.00",
        );
      const fired = validate(xml, target).all;
      const limit =
        target === "pint-aunz@1.1.3" && !fired.includes("ibr-co-14") ? ["ibr-co-14"] : [];
      expect({ target, named }).toEqual({ target, named: [...fired, ...limit].sort() });
      if (target === "pint-aunz@1.1.3")
        expect(
          out.ok ? undefined : out.refusals.find((r) => r.rule === "ibr-co-14")?.message,
        ).toEndWith(
          "(PINT A-NZ's ibr-co-14: 1.1.3's check doesn't run on a credit note, and the library applies it anyway)",
        );
      if (out.ok) expect(validate(out.xml, target).ok).toBe(true);
    }
  });
});

describe.skipIf(!READY)(
  "tax totals in either order, and a category with no row: warned as the validator fires",
  () => {
    // Every rule toJson warns, against every rule the validator fires on the
    // same UBL (unmapped, toUbl's own, aside), at each target.
    const total = /<cac:TaxTotal>[\s\S]*?<\/cac:TaxTotal>/.exec(PAYMENT)?.[0] as string;
    const bare = (currency: string, amount: string) =>
      `<cac:TaxTotal><cbc:TaxAmount currencyID="${currency}">${amount}</cbc:TaxAmount></cac:TaxTotal>`;
    const WET_TOTAL =
      '<cac:TaxTotal><cbc:TaxAmount currencyID="AUD">29.00</cbc:TaxAmount><cac:TaxSubtotal><cbc:TaxableAmount currencyID="AUD">179.90</cbc:TaxableAmount><cbc:TaxAmount currencyID="AUD">29.00</cbc:TaxAmount><cac:TaxCategory><cbc:ID>S</cbc:ID><cbc:Percent>29</cbc:Percent><cac:TaxScheme><cbc:ID>WET</cbc:ID></cac:TaxScheme></cac:TaxCategory></cac:TaxSubtotal></cac:TaxTotal>';
    const breakdown = (currency: string) =>
      total.replaceAll('currencyID="AUD"', `currencyID="${currency}"`);
    const inclusive = (xml: string, amount: string) =>
      amount === "197.89"
        ? xml
        : edit(
            edit(xml, /(<cbc:TaxInclusiveAmount currencyID="AUD">)197\.89/, `$1${amount}`),
            /(<cbc:PayableAmount currencyID="AUD">)197\.89/,
            `$1${amount}`,
          );
    const warned = (xml: string, target: (typeof TARGETS)[number]) =>
      [
        ...new Set(
          toJson(xml, { target })
            .report.warnings.flatMap((w) => (w.rule === undefined ? [] : [w.rule]))
            .filter((rule) => rule !== "unmapped"),
        ),
      ].sort();
    test.each([
      // aligned-ibrp-s-01-aunz: S lines, and no tax total has a breakdown.
      ["no breakdown", undefined, [bare("AUD", "17.99")], "197.89"],
      [
        "no breakdown, a tax currency",
        "USD",
        [bare("AUD", "17.99"), bare("USD", "17.99")],
        "197.89",
      ],
      // ibr-co-15 at 1.1.3 reads the first tax total, in the document currency only.
      ["another currency's total first", "USD", [bare("USD", "17.99"), breakdown("AUD")], "197.89"],
      [
        "another currency's total second",
        "USD",
        [breakdown("AUD"), bare("USD", "17.99")],
        "197.89",
      ],
      [
        "another currency's breakdown first",
        "USD",
        [breakdown("USD"), bare("AUD", "17.99")],
        "197.89",
      ],
      [
        "two bare totals, another currency's first",
        "USD",
        [bare("USD", "17.99"), bare("AUD", "17.99")],
        "197.89",
      ],
      // Both targets read the first total in the document currency.
      [
        "the document currency's first total counts",
        undefined,
        [bare("AUD", "5.00"), breakdown("AUD")],
        "184.90",
      ],
      ["not its second", undefined, [bare("AUD", "5.00"), breakdown("AUD")], "197.89"],
      ["no total in the document currency", undefined, [breakdown("USD")], "179.90"],
    ] as const)("%s", (_name, tax, totals, amount) => {
      let xml = inclusive(PAYMENT.replace(total, totals.join("")), amount);
      if (tax !== undefined)
        xml = edit(
          xml,
          "</cbc:DocumentCurrencyCode>",
          `</cbc:DocumentCurrencyCode><cbc:TaxCurrencyCode>${tax}</cbc:TaxCurrencyCode>`,
        );
      for (const target of TARGETS)
        expect({ target, warned: warned(xml, target) }).toEqual({
          target,
          warned: validate(xml, target).all,
        });
    });

    // A WET tax total of its own, in either order, is never in the document total:
    // ibr-co-15 holds where the total is the net plus the first tax total.
    test.each(
      (["197.89", "208.90", "226.89"] as const).flatMap((amount) => [
        [`a WET total first, total ${amount}`, [WET_TOTAL, breakdown("AUD")], amount] as const,
        [`a WET total second, total ${amount}`, [breakdown("AUD"), WET_TOTAL], amount] as const,
      ]),
    )("%s: ibr-co-15 as the validator fires it", (_name, totals, amount) => {
      const xml = inclusive(PAYMENT.replace(total, totals.join("")), amount);
      for (const target of TARGETS)
        expect({ target, co15: warned(xml, target).includes("ibr-co-15") }).toEqual({
          target,
          co15: validate(xml, target).all.includes("ibr-co-15"),
        });
    });

    test("no official example is warned under a -01 rule or ibr-co-15", () => {
      for (const example of officialExamples())
        for (const target of TARGETS)
          expect({
            name: example.name,
            target,
            warned: warned(example.xml, target).filter((r) => /-01-aunz$|^ibr-co-15$/.test(r)),
          }).toEqual({ name: example.name, target, warned: [] });
    });
  },
);

describe.skipIf(!READY)(
  "a breakdown row in another scheme: warned under each row rule the validator fires",
  () => {
    // 047, 048 always, and 051 unless its tax amount is zero (observed), whether
    // beside the GST breakdown, in a tax total of its own, or the only breakdown.
    const row = (scheme: string, category: string, percent: string, amount: string) =>
      `<cac:TaxSubtotal><cbc:TaxableAmount currencyID="AUD">179.90</cbc:TaxableAmount><cbc:TaxAmount currencyID="AUD">${amount}</cbc:TaxAmount><cac:TaxCategory><cbc:ID>${category}</cbc:ID><cbc:Percent>${percent}</cbc:Percent><cac:TaxScheme><cbc:ID>${scheme}</cbc:ID></cac:TaxScheme></cac:TaxCategory></cac:TaxSubtotal>`;
    const ROWS = /<\/cac:TaxSubtotal>(\s*<\/cac:TaxTotal>)/;
    const rules = (xml: string, target: (typeof TARGETS)[number]) =>
      [
        ...new Set(
          toJson(xml, { target })
            .report.warnings.flatMap((w) => (w.rule === undefined ? [] : [w.rule]))
            .filter((rule) => rule !== "unmapped"),
        ),
      ].sort();
    // A row that fails another kept check too: an amount in another currency
    // than the document's (ibr-126), even the tax currency, or an exemption
    // reason on S. toUbl names what the validator fires, as toJson warns it.
    const TAX_CURRENCY = edit(
      PAYMENT,
      /(<cbc:DocumentCurrencyCode>[^<]*<\/cbc:DocumentCurrencyCode>)/,
      "$1<cbc:TaxCurrencyCode>NZD</cbc:TaxCurrencyCode>",
    ).replace(
      /(<\/cac:TaxTotal>)/,
      '$1<cac:TaxTotal><cbc:TaxAmount currencyID="NZD">19.50</cbc:TaxAmount></cac:TaxTotal>',
    );
    test.each([
      [
        "its tax amount in XXX",
        PAYMENT,
        'TaxAmount currencyID="AUD">29',
        'TaxAmount currencyID="XXX">29',
      ],
      [
        "its taxable amount in XXX",
        PAYMENT,
        'TaxableAmount currencyID="AUD"',
        'TaxableAmount currencyID="XXX"',
      ],
      [
        "both in the tax currency",
        TAX_CURRENCY,
        /currencyID="AUD">(179\.90|29\.00)/g,
        'currencyID="NZD">$1',
      ],
      [
        "an exemption reason on S",
        PAYMENT,
        "<cbc:Percent>29</cbc:Percent>",
        "<cbc:Percent>29</cbc:Percent><cbc:TaxExemptionReason>Reason</cbc:TaxExemptionReason>",
      ],
    ] as const)("a WET row beside the GST one, with %s", (_name, base, from, to) => {
      const one = row("WET", "S", "29", "29.00").replace(from, to);
      expect(one).not.toBe(row("WET", "S", "29", "29.00"));
      const xml = edit(base, ROWS, `</cac:TaxSubtotal>${one}$1`);
      for (const target of TARGETS) {
        const fired = validate(xml, target).all;
        expect({ target, warned: rules(xml, target) }).toEqual({ target, warned: fired });
        const out = toUbl(toJson(xml, { target }).document, { target });
        const named = out.ok ? [] : [...new Set(out.refusals.map((r) => r.rule))].sort();
        expect({ target, named }).toEqual({ target, named: fired });
      }
    });
    test.each([
      ["WET, S 29%", "WET", "S", "29", "29.00"],
      ["WET, S 29%, tax 0", "WET", "S", "29", "0"],
      ["WET, a negative tax", "WET", "S", "29", "-1.00"],
      ["WET, E", "WET", "E", "0", "0.00"],
      ["LCT, S 33%", "LCT", "S", "33", "59.37"],
      ["VAT, S 10% at its rate", "VAT", "S", "10", "17.99"],
    ] as const)("%s", (_name, scheme, category, percent, amount) => {
      const one = row(scheme, category, percent, amount);
      const layouts = {
        beside: edit(PAYMENT, ROWS, `</cac:TaxSubtotal>${one}$1`),
        // A row of no tax leaves the total as it was.
        "beside, in the tax total": edit(PAYMENT, ROWS, `</cac:TaxSubtotal>${one}$1`).replace(
          /(<cac:TaxTotal>\s*<cbc:TaxAmount currencyID="AUD">)17\.99/,
          `$1${(17.99 + Number(amount)).toFixed(2)}`,
        ),
        "its own total": edit(
          PAYMENT,
          /<\/cac:TaxTotal>/,
          `</cac:TaxTotal><cac:TaxTotal><cbc:TaxAmount currencyID="AUD">${amount}</cbc:TaxAmount>${one}</cac:TaxTotal>`,
        ),
        only: edit(PAYMENT, /<cac:TaxSubtotal>[\s\S]*?<\/cac:TaxSubtotal>/, one),
      };
      for (const [layout, xml] of Object.entries(layouts))
        for (const target of TARGETS) {
          const fired = validate(xml, target).all;
          expect({ layout, target, warned: rules(xml, target) }).toEqual({
            layout,
            target,
            warned: fired,
          });
          // toUbl names exactly what the written document would fail.
          const document = toJson(xml, { target }).document;
          const out = toUbl(document, { target });
          const named = out.ok ? [] : [...new Set(out.refusals.map((r) => r.rule))].sort();
          expect({ layout, target, named }).toEqual({ layout, target, named: fired });
          // Placement reads no index in a kept path's last step: with its [1]
          // left out, each is refused just the same.
          const bare = structuredClone(document);
          for (const f of bare.ext?.["org.peppol"]?.unmapped ?? [])
            f.path = f.path.replace(/\[1\]$/, "");
          const again = toUbl(bare, { target });
          expect({ layout, target, refusals: again.ok ? [] : again.refusals }).toEqual({
            layout,
            target,
            refusals: out.ok ? [] : out.refusals,
          });
        }
    });
  },
);
