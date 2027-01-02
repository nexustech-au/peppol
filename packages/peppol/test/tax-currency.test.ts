/**
 * The tax accounting currency (ibt-006, cbc:TaxCurrencyCode) and the tax
 * total in it (ibt-111), as `tax_currency: { code, amount }`: written and
 * read as given, refused only under the rules PINT A-NZ fires on them, and
 * never converted. A tax currency other than the seller country's GST
 * currency (AUD for an AU seller, NZD for an NZ one), or none on an invoice
 * in another currency, is warned (W_TAX_CURRENCY), never refused. The
 * validator runs where it is built.
 */
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BookkeeDocument, TaxCurrency } from "../src/document";
import type { Target } from "../src/targets";
import { carriesNoGst, GST_CURRENCY, taxCurrencyWarning } from "../src/tax-currency";
import { type Refusal, type ToUblResult, toUbl } from "../src/to-ubl";
import { businessTerms, HAVE_ARTEFACTS, toJson, type ValidatorResult, VECTORS } from "./helpers";

// The validator runs on each case at each target.
setDefaultTimeout(300_000);

const REPO = new URL("../../../", import.meta.url).pathname;
const VALIDATOR = join(REPO, "target/release/peppol-validate");
const READY = existsSync(VALIDATOR) && HAVE_ARTEFACTS;
const TARGETS: readonly Target[] = ["pint-aunz@1.1.3", "pint-aunz@1.1.4"];

type Country = "AU" | "NZ";
type Kind = "invoice" | "credit note";
/** A vector of each country and kind: the seller's GST in its own currency. */
const VECTOR: Record<Country, Record<Kind, string>> = {
  AU: { invoice: "header-and-references", "credit note": "credit-note-two-references" },
  NZ: { invoice: "nz-to-nz-15-lines", "credit note": "nz-credit-note" },
};

function doc(
  country: Country,
  currency?: string,
  taxCurrency?: Partial<TaxCurrency> | Record<string, unknown>,
  kind: Kind = "invoice",
): BookkeeDocument {
  const d = JSON.parse(
    readFileSync(new URL(`converter/${VECTOR[country][kind]}.json`, VECTORS), "utf8"),
  ).document as BookkeeDocument;
  if (currency !== undefined) d.currency = currency;
  if (taxCurrency !== undefined) d.tax_currency = taxCurrency as TaxCurrency;
  return d;
}
/** A converter vector's document, as given. */
function vector(name: string): BookkeeDocument {
  return JSON.parse(readFileSync(new URL(`converter/${name}.json`, VECTORS), "utf8"))
    .document as BookkeeDocument;
}
/** An AU invoice with GST on one line and another line out of scope, which PINT refuses. */
function mixed(): BookkeeDocument {
  const d = vector("header-and-references");
  d.tax_codes.push({ id: "O", category: "GST", rate: "out_of_scope" });
  d.lines?.push({
    id: "2",
    name: "Delivery",
    quantity: "1",
    unit_price: "10.00",
    tax: { code: "O", amount: "0.00" },
    net: "10.00",
  } as NonNullable<BookkeeDocument["lines"]>[number]);
  d.taxes?.push({ code: "O", base: "10.00", amount: "0.00" });
  d.totals = { lines: "162.72", net: "162.72", tax: "15.27", total: "177.99", due: "177.99" };
  return d;
}
function ok(document: BookkeeDocument, target: Target): ToUblResult {
  const result = toUbl(document, { target });
  if (!result.ok) throw new Error(JSON.stringify(result.refusals, null, 2));
  return result;
}
/** toUbl's refusals, each as rule, reason, pointers and message. */
function refusalsOf(document: BookkeeDocument, target: Target) {
  const result = toUbl(document, { target });
  if (result.ok) throw new Error("expected a refusal");
  return (result as Refusal).refusals.map((r) => [r.rule, r.reason, r.pointers, r.message]);
}
/** toUbl's refusals, by rule: none when it writes the document. */
function refusedRules(document: BookkeeDocument, target: Target): string[] {
  const result = toUbl(document, { target });
  return result.ok ? [] : [...new Set(result.refusals.map((r) => r.rule))].sort();
}
const taxCurrencyWarnings = <W extends { code: string }>(warnings: readonly W[]) =>
  warnings.filter((w) => w.code === "W_TAX_CURRENCY");
function edit(xml: string, from: string | RegExp, to: string): string {
  const out = xml.replace(from, to);
  if (out === xml) throw new Error(`edit: ${String(from)} not found`);
  return out;
}
/** The root's tax currency code, printed as `printed`, after the document currency. */
const withCode = (xml: string, printed: string) =>
  edit(
    xml,
    /(<cbc:DocumentCurrencyCode>[^<]*<\/cbc:DocumentCurrencyCode>)/,
    `$1<cbc:TaxCurrencyCode>${printed}</cbc:TaxCurrencyCode>`,
  );
/** A tax total before the monetary totals, holding `inner`. */
const withTotal = (xml: string, inner: string) =>
  edit(
    xml,
    "<cac:LegalMonetaryTotal>",
    `<cac:TaxTotal>${inner}</cac:TaxTotal><cac:LegalMonetaryTotal>`,
  );
const amount = (currency: string, value: string) =>
  `<cbc:TaxAmount currencyID="${currency}">${value}</cbc:TaxAmount>`;

/** The fatal rules the validator fires on the XML at a target; none when it passes. */
function fired(xml: string, target: Target): string[] {
  const tmp = mkdtempSync(join(tmpdir(), "peppol-tax-currency-"));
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
    const steps = report?.result.steps ?? [];
    // Each step ran: parse and the schema passed, and both rule sets were read.
    expect(steps.map((s) => [s.step, s.status === "pass" || s.status === "fail"])).toEqual([
      ["parse", true],
      ["xsd", true],
      ["pint", true],
      ["pint-aunz", true],
    ]);
    expect(steps.flatMap((s) => s.errors ?? [])).toEqual([]);
    return [
      ...new Set(
        steps.flatMap((s) => (s.failed ?? []).filter((f) => f.flag === "fatal").map((f) => f.rule)),
      ),
    ].sort();
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

const AU_IN_USD =
  "The invoice is in USD with no tax currency: an Australian seller's GST is accounted in AUD, so give its tax total in AUD in tax_currency";
const NZ_IN_USD =
  "The invoice is in USD with no tax currency: a New Zealand seller's GST is accounted in NZD, so give its tax total in NZD in tax_currency";
const AU_IN_NZD = "The tax currency is NZD: an Australian seller's GST is accounted in AUD";
const NZ_IN_AUD = "The tax currency is AUD: a New Zealand seller's GST is accounted in NZD";

/**
 * The issue's cases, for each country: each written, warned exactly as
 * shown (or not), read back as given, and written again the same.
 */
const SCENARIOS: {
  name: string;
  country: Country;
  currency?: string;
  taxCurrency?: TaxCurrency;
  warned?: { detail: string; pointer: string };
}[] = [
  { name: "an AUD invoice with AU GST", country: "AU" },
  {
    name: "a USD invoice with AU GST and its AUD tax total",
    country: "AU",
    currency: "USD",
    taxCurrency: { code: "AUD", amount: "23.41" },
  },
  {
    name: "a USD invoice with AU GST and no tax currency",
    country: "AU",
    currency: "USD",
    warned: { detail: AU_IN_USD, pointer: "/currency" },
  },
  {
    name: "an AUD invoice with AU GST and an NZD tax currency",
    country: "AU",
    taxCurrency: { code: "NZD", amount: "16.62" },
    warned: { detail: AU_IN_NZD, pointer: "/tax_currency/code" },
  },
  { name: "an NZD invoice with NZ GST", country: "NZ" },
  {
    name: "a USD invoice with NZ GST and its NZD tax total",
    country: "NZ",
    currency: "USD",
    taxCurrency: { code: "NZD", amount: "127.25" },
  },
  {
    name: "a USD invoice with NZ GST and no tax currency",
    country: "NZ",
    currency: "USD",
    warned: { detail: NZ_IN_USD, pointer: "/currency" },
  },
  {
    name: "an NZD invoice with NZ GST and an AUD tax currency",
    country: "NZ",
    taxCurrency: { code: "AUD", amount: "67.37" },
    warned: { detail: NZ_IN_AUD, pointer: "/tax_currency/code" },
  },
];

describe("tax_currency: the tax accounting currency and the tax total in it", () => {
  for (const s of SCENARIOS)
    test(`${s.name}: written, ${s.warned === undefined ? "not warned" : "warned, not refused"}, and read back as given`, () => {
      for (const target of TARGETS)
        for (const kind of ["invoice", "credit note"] as const) {
          const given = doc(s.country, s.currency, s.taxCurrency, kind);
          const result = ok(given, target);
          const warned = s.warned === undefined ? [] : [{ code: "W_TAX_CURRENCY", ...s.warned }];
          expect(taxCurrencyWarnings(result.report.warnings)).toEqual(warned);
          const root = kind === "invoice" ? "Invoice" : "CreditNote";
          if (s.taxCurrency === undefined) expect(result.xml).not.toContain("TaxCurrencyCode");
          else {
            const { code, amount: value } = s.taxCurrency;
            // After the document currency, and a tax total after the GST one.
            expect(result.xml).toContain(
              `<cbc:DocumentCurrencyCode>${given.currency}</cbc:DocumentCurrencyCode>\n  <cbc:TaxCurrencyCode>${code}</cbc:TaxCurrencyCode>`,
            );
            expect(result.xml.replace(/>\s+</g, "><")).toContain(
              `</cac:TaxTotal><cac:TaxTotal>${amount(code, value)}</cac:TaxTotal><cac:LegalMonetaryTotal>`,
            );
            expect(result.paths[`/${root}/cbc:TaxCurrencyCode[1]`]).toBe("/tax_currency/code");
            expect(result.paths[`/${root}/cac:TaxTotal[2]/cbc:TaxAmount[1]`]).toBe(
              "/tax_currency/amount",
            );
          }
          const read = toJson(result.xml, { target });
          expect(read.document.tax_currency).toEqual(s.taxCurrency);
          expect(read.document.currency).toBe(given.currency);
          expect(read.document.ext?.["org.peppol"]?.unmapped).toBeUndefined();
          expect(taxCurrencyWarnings(read.report.warnings)).toEqual(warned);
          expect(businessTerms(ok(read.document, target).xml)).toBe(businessTerms(result.xml));
        }
    });

  test("nothing is converted: the amount is the caller's, whatever the invoice's figures", () => {
    for (const target of TARGETS) {
      // Far from any exchange rate, and zero with GST above it: written as given.
      for (const value of ["0.01", "999999.99", "0.00", "5", "-0.00"]) {
        const result = ok(doc("AU", "USD", { code: "AUD", amount: value }), target);
        expect(result.xml).toContain(amount("AUD", value));
      }
    }
  });

  test("a code is read trimmed of outer XML whitespace, and the amount as printed", () => {
    for (const target of TARGETS) {
      const xml = withTotal(
        withCode(ok(doc("AU", "USD"), target).xml, "\n AUD\t"),
        amount("AUD", " +23.410 "),
      );
      const read = toJson(xml, { target });
      expect(read.document.tax_currency).toEqual({ code: "AUD", amount: "23.410" });
      expect(read.document.ext?.["org.peppol"]?.unmapped).toBeUndefined();
    }
  });

  test("the kept-fragment path for them is gone: neither is kept once read", () => {
    const xml = withTotal(
      withCode(ok(doc("AU"), "pint-aunz@1.1.4").xml, "NZD"),
      amount("NZD", "16.62"),
    );
    const read = toJson(xml);
    expect(read.document.tax_currency).toEqual({ code: "NZD", amount: "16.62" });
    expect(read.document.ext?.["org.peppol"]?.unmapped).toBeUndefined();
    expect(read.report.warnings.filter((w) => w.code === "W_UNMAPPED_REFUSED")).toEqual([]);
    // A tax currency code on the list given as a kept fragment belongs in
    // tax_currency: refused, saying so.
    const kept = doc("AU");
    kept.ext = {
      "org.peppol": {
        unmapped: [
          {
            path: "/Invoice/cbc:TaxCurrencyCode[1]",
            xml: '<cbc:TaxCurrencyCode xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">NZD</cbc:TaxCurrencyCode>',
          },
        ],
      },
    };
    expect(refusalsOf(kept, "pint-aunz@1.1.4")).toEqual([
      [
        "unmapped",
        "invalid_value",
        ["/ext/org.peppol/unmapped/0"],
        "A kept tax currency code is the document's tax currency: give it in tax_currency",
      ],
    ]);
  });

  test("a tax total in the tax currency with more than its amount, or in it only once trimmed, stays kept", () => {
    const base = withCode(ok(doc("AU", "USD"), "pint-aunz@1.1.4").xml, "AUD");
    for (const inner of [
      `${amount("AUD", "23.41")}<cbc:RoundingAmount currencyID="AUD">0.01</cbc:RoundingAmount>`,
      amount(" AUD", "23.41"),
      '<cbc:TaxAmount currencyID="AUD" languageID="en">23.41</cbc:TaxAmount>',
    ]) {
      const read = toJson(withTotal(base, inner));
      expect(read.document.tax_currency).toEqual({ code: "AUD" } as TaxCurrency);
      expect(read.document.ext?.["org.peppol"]?.unmapped?.map((f) => f.path)).toEqual([
        "/Invoice/cac:TaxTotal[2]",
      ]);
    }
  });

  test("a second tax currency code stays kept, and toUbl refuses it: the schema allows one", () => {
    const xml = withTotal(
      edit(
        withCode(ok(doc("AU", "USD"), "pint-aunz@1.1.4").xml, "AUD"),
        "</cbc:TaxCurrencyCode>",
        "</cbc:TaxCurrencyCode><cbc:TaxCurrencyCode>AUD</cbc:TaxCurrencyCode>",
      ),
      amount("AUD", "23.41"),
    );
    const read = toJson(xml);
    expect(read.document.tax_currency).toEqual({ code: "AUD", amount: "23.41" });
    expect(read.document.ext?.["org.peppol"]?.unmapped?.map((f) => f.path)).toEqual([
      "/Invoice/cbc:TaxCurrencyCode[2]",
    ]);
    for (const target of TARGETS)
      expect(refusalsOf(read.document, target)).toEqual([
        [
          "unmapped",
          "invalid_value",
          ["/ext/org.peppol/unmapped/0"],
          "A kept tax currency code is a second one: the UBL schema allows one",
        ],
      ]);
  });

  test("an empty tax currency code stays kept, with its total, and is refused as the source fails", () => {
    for (const target of TARGETS) {
      const xml = withTotal(withCode(ok(doc("AU", "USD"), target).xml, ""), amount("AUD", "23.41"));
      const read = toJson(xml, { target });
      expect(read.document.tax_currency).toBeUndefined();
      expect(read.document.ext?.["org.peppol"]?.unmapped?.map((f) => f.path)).toEqual([
        "/Invoice/cbc:TaxCurrencyCode[1]",
        "/Invoice/cac:TaxTotal[2]",
      ]);
      const both = ["/ext/org.peppol/unmapped/0", "/ext/org.peppol/unmapped/1"];
      expect(refusalsOf(read.document, target)).toEqual([
        // PINT A-NZ 1.1.4 refuses an empty element; 1.1.3 doesn't read this one.
        ...(target === "pint-aunz@1.1.4"
          ? [
              [
                "ibr-079",
                "invalid_value",
                ["/ext/org.peppol/unmapped/0"],
                "A kept fragment holds an empty TaxCurrencyCode: PINT A-NZ refuses an empty element",
              ],
            ]
          : []),
        [
          "ibr-cl-05",
          "invalid_value",
          ["/ext/org.peppol/unmapped/0"],
          `The kept tax currency, "", isn't an ISO 4217 code`,
        ],
        ["ibr-053", "invalid_value", both, 'No tax total is in the tax currency, ""'],
        [
          "ibr-084",
          "invalid_value",
          both,
          "The tax total in the tax currency and the one in the document's currency don't have the same sign",
        ],
      ]);
    }
  });

  test("a padded code beside a padded currencyID: its total read, as ibr-053 matches them", () => {
    for (const target of TARGETS) {
      const xml = withTotal(
        withCode(ok(doc("AU", "USD"), target).xml, " AUD "),
        amount(" AUD ", "23.41"),
      );
      const read = toJson(xml, { target });
      expect(read.document.tax_currency).toEqual({ code: "AUD", amount: "23.41" });
      expect(read.document.ext?.["org.peppol"]?.unmapped).toBeUndefined();
      expect(
        read.report.warnings.filter((w) => w.code === "W_CURRENCY").map((w) => w.rule),
      ).toEqual(["ibr-084"]);
      // Nothing refused: the padding is the source's, which is warned.
      expect(refusedRules(read.document, target)).toEqual([]);
    }
  });

  test("W_CURRENCY: a tax total in the tax currency with a breakdown is kept, warned under aligned-ibrp-021", () => {
    const row =
      '<cac:TaxSubtotal><cbc:TaxableAmount currencyID="AUD">234.10</cbc:TaxableAmount><cbc:TaxAmount currencyID="AUD">23.41</cbc:TaxAmount><cac:TaxCategory><cbc:ID>S</cbc:ID><cbc:Percent>10</cbc:Percent><cac:TaxScheme><cbc:ID>GST</cbc:ID></cac:TaxScheme></cac:TaxCategory></cac:TaxSubtotal>';
    for (const target of TARGETS) {
      const xml = withTotal(
        withCode(ok(doc("AU", "USD"), target).xml, "AUD"),
        amount("AUD", "23.41") + row,
      );
      const read = toJson(xml, { target });
      expect(read.document.tax_currency).toEqual({ code: "AUD" } as TaxCurrency);
      expect(read.report.warnings.filter((w) => w.code === "W_CURRENCY")).toEqual([
        {
          code: "W_CURRENCY",
          rule: "aligned-ibrp-021",
          detail:
            "[aligned-ibrp-021] A tax total in AUD has a tax breakdown: it is kept as received, and only the USD one is read",
        },
        {
          code: "W_CURRENCY",
          rule: "aligned-ibrp-022",
          detail:
            "[aligned-ibrp-022] 0 tax totals have no tax breakdown: PINT A-NZ takes 1, with a tax currency",
        },
      ]);
      // Written back, the two fail as the source does, at the kept total and the code.
      const refused = toUbl(read.document, { target }) as Refusal;
      expect(refused.refusals.map((r) => [r.rule, r.pointers])).toContainEqual([
        "aligned-ibrp-022",
        ["/tax_currency/code"],
      ]);
    }
  });
});

describe("tax_currency: each rule PINT A-NZ tests it under, refused alone", () => {
  const AUD = (t: Partial<TaxCurrency> | Record<string, unknown>, kind: Kind = "invoice") =>
    doc("AU", "USD", t, kind);
  const CODE = ["/tax_currency/code"];
  const AMOUNT = ["/tax_currency/amount"];
  const BOTH = [...CODE, ...AMOUNT];
  const SIGN =
    "The tax total in the tax currency and the one in the document's currency don't have the same sign";
  const cases: {
    name: string;
    given: BookkeeDocument;
    refused: Record<Target, (string | string[])[][]>;
  }[] = [
    {
      name: "the document's own currency (ibr-077; at 1.1.4 both tax totals are in it)",
      given: doc("AU", undefined, { code: "AUD", amount: "15.27" }),
      refused: {
        "pint-aunz@1.1.3": [
          [
            "ibr-077",
            "invalid_value",
            CODE,
            'The tax currency "AUD" is the document\'s currency: give one only when the tax is accounted in another',
          ],
        ],
        "pint-aunz@1.1.4": [
          [
            "ibr-077",
            "invalid_value",
            CODE,
            'The tax currency "AUD" is the document\'s currency: give one only when the tax is accounted in another',
          ],
          ["ibr-sr-66", "invalid_value", AMOUNT, "More than one tax total is in the tax currency"],
          [
            "ibr-sr-65",
            "invalid_value",
            AMOUNT,
            "More than one tax total is in the document's currency",
          ],
        ],
      },
    },
    {
      name: "a code with no amount (ibr-053, aligned-ibrp-022, ibr-084)",
      given: AUD({ code: "AUD" }),
      refused: {
        "pint-aunz@1.1.3": [
          ["ibr-053", "invalid_value", CODE, 'No tax total is in the tax currency, "AUD"'],
          [
            "aligned-ibrp-022",
            "invalid_value",
            CODE,
            "A tax currency needs exactly one tax total in it, with no breakdown",
          ],
          ["ibr-084", "invalid_value", CODE, SIGN],
        ],
        "pint-aunz@1.1.4": [
          ["ibr-053", "invalid_value", CODE, 'No tax total is in the tax currency, "AUD"'],
          [
            "aligned-ibrp-022",
            "invalid_value",
            CODE,
            "A tax currency needs exactly one tax total in it, with no breakdown",
          ],
          ["ibr-084", "invalid_value", CODE, SIGN],
        ],
      },
    },
    {
      name: "an amount with no code (aligned-ibrp-022)",
      given: AUD({ amount: "23.41" }),
      refused: {
        "pint-aunz@1.1.3": [
          [
            "aligned-ibrp-022",
            "missing_term",
            CODE,
            "The tax currency (ibt-006) is missing: the tax total in it (ibt-111) has no currency",
          ],
        ],
        "pint-aunz@1.1.4": [
          [
            "aligned-ibrp-022",
            "missing_term",
            CODE,
            "The tax currency (ibt-006) is missing: the tax total in it (ibt-111) has no currency",
          ],
        ],
      },
    },
    {
      name: "an amount of the other sign from the document's tax (ibr-084)",
      given: AUD({ code: "AUD", amount: "-23.41" }),
      refused: {
        "pint-aunz@1.1.3": [["ibr-084", "invalid_value", BOTH, SIGN]],
        "pint-aunz@1.1.4": [["ibr-084", "invalid_value", BOTH, SIGN]],
      },
    },
    {
      name: "a code with spaces around it (ibr-084: the code trimmed, the currencyID as printed)",
      given: AUD({ code: " AUD ", amount: "23.41" }),
      refused: {
        "pint-aunz@1.1.3": [["ibr-084", "invalid_value", BOTH, SIGN]],
        "pint-aunz@1.1.4": [["ibr-084", "invalid_value", BOTH, SIGN]],
      },
    },
    {
      name: "a code off the list (ibr-cl-05, and ibr-cl-03 on the amount's currencyID)",
      given: AUD({ code: "XAQ", amount: "23.41" }),
      refused: {
        "pint-aunz@1.1.3": [
          ["ibr-cl-05", "invalid_value", CODE, `The tax currency "XAQ" isn't on PINT A-NZ's list`],
          ["ibr-cl-03", "invalid_value", CODE, `The tax currency "XAQ" isn't on PINT A-NZ's list`],
        ],
        "pint-aunz@1.1.4": [
          ["ibr-cl-05", "invalid_value", CODE, `The tax currency "XAQ" isn't on PINT A-NZ's list`],
          ["ibr-cl-03", "invalid_value", CODE, `The tax currency "XAQ" isn't on PINT A-NZ's list`],
        ],
      },
    },
    {
      name: "a code in lower case (ibr-cl-05, ibr-cl-03)",
      given: AUD({ code: "aud", amount: "23.41" }),
      refused: {
        "pint-aunz@1.1.3": [
          ["ibr-cl-05", "invalid_value", CODE, `The tax currency "aud" isn't on PINT A-NZ's list`],
          ["ibr-cl-03", "invalid_value", CODE, `The tax currency "aud" isn't on PINT A-NZ's list`],
        ],
        "pint-aunz@1.1.4": [
          ["ibr-cl-05", "invalid_value", CODE, `The tax currency "aud" isn't on PINT A-NZ's list`],
          ["ibr-cl-03", "invalid_value", CODE, `The tax currency "aud" isn't on PINT A-NZ's list`],
        ],
      },
    },
    {
      name: "more decimals than AUD has (aligned-ibrp-005, ibr-124)",
      given: AUD({ code: "AUD", amount: "23.411" }),
      refused: {
        "pint-aunz@1.1.3": [
          [
            "aligned-ibrp-005",
            "too_many_decimals",
            AMOUNT,
            "23.411 has more than 2 decimals; amounts are never rounded",
          ],
          [
            "ibr-124",
            "too_many_decimals",
            AMOUNT,
            "The tax total in the tax currency, 23.411, has more than 2 decimals",
          ],
        ],
        "pint-aunz@1.1.4": [
          [
            "aligned-ibrp-005",
            "too_many_decimals",
            AMOUNT,
            "23.411 has more than 2 decimals; amounts are never rounded",
          ],
          [
            "ibr-124",
            "too_many_decimals",
            AMOUNT,
            "The tax total in the tax currency, 23.411, has more than 2 decimals",
          ],
        ],
      },
    },
    {
      name: "a credit note's, with more decimals than AUD has (ibr-124 not at 1.1.3)",
      given: AUD({ code: "AUD", amount: "5.001" }, "credit note"),
      refused: {
        "pint-aunz@1.1.3": [
          [
            "aligned-ibrp-005",
            "too_many_decimals",
            AMOUNT,
            "5.001 has more than 2 decimals; amounts are never rounded",
          ],
        ],
        "pint-aunz@1.1.4": [
          [
            "aligned-ibrp-005",
            "too_many_decimals",
            AMOUNT,
            "5.001 has more than 2 decimals; amounts are never rounded",
          ],
          [
            "ibr-124",
            "too_many_decimals",
            AMOUNT,
            "The tax total in the tax currency, 5.001, has more than 2 decimals",
          ],
        ],
      },
    },
    {
      name: "three decimals in KWD: its own at 1.1.4, two at 1.1.3",
      given: AUD({ code: "KWD", amount: "23.411" }),
      refused: {
        "pint-aunz@1.1.3": [
          [
            "aligned-ibrp-005",
            "too_many_decimals",
            AMOUNT,
            "23.411 has more than 2 decimals; amounts are never rounded",
          ],
          [
            "ibr-124",
            "too_many_decimals",
            AMOUNT,
            "The tax total in the tax currency, 23.411, has more than 2 decimals",
          ],
        ],
        "pint-aunz@1.1.4": [],
      },
    },
    {
      name: "an amount that isn't a decimal in the JSON form",
      given: AUD({ code: "AUD", amount: "1e2" }),
      refused: {
        "pint-aunz@1.1.3": [
          [
            "decimal",
            "not_a_decimal",
            AMOUNT,
            "1e2 is not a decimal in the JSON form: an optional minus, digits with no leading zero, and an optional fraction",
          ],
        ],
        "pint-aunz@1.1.4": [
          [
            "decimal",
            "not_a_decimal",
            AMOUNT,
            "1e2 is not a decimal in the JSON form: an optional minus, digits with no leading zero, and an optional fraction",
          ],
        ],
      },
    },
  ];
  for (const c of cases)
    test(c.name, () => {
      for (const target of TARGETS) {
        const result = toUbl(c.given, { target });
        const got = result.ok ? [] : refusalsOf(c.given, target);
        expect([target, got]).toEqual([target, c.refused[target]]);
      }
    });

  test("a zero amount has either sign, and a code other than the seller's is warned, not refused", () => {
    for (const target of TARGETS) {
      expect(refusedRules(AUD({ code: "AUD", amount: "0.00" }), target)).toEqual([]);
      expect(refusedRules(AUD({ code: "EUR", amount: "14.02" }), target)).toEqual([]);
      expect(refusedRules(doc("AU", undefined, { code: "JPY", amount: "2500" }), target)).toEqual(
        [],
      );
    }
  });

  test("another fault beside it doesn't hide its refusals, and a bad currency hides what reads it", () => {
    const d = AUD({ code: "AUD", amount: "-23.41" });
    (d.lines?.[0] as { name?: string }).name = undefined;
    expect(refusedRules(d, "pint-aunz@1.1.4")).toEqual(["ibr-025", "ibr-084"]);
    // A currency refused itself: the rules that compare the tax currency with it aren't read.
    const off = doc("AU", "XAQ", { code: "XAQ", amount: "23.41" });
    expect(refusedRules(off, "pint-aunz@1.1.4")).not.toContain("ibr-077");
  });
});

describe("W_TAX_CURRENCY: the seller country's GST currency", () => {
  test("an invoice that carries no GST, every category out of scope, isn't warned, whatever its currency", () => {
    for (const target of TARGETS)
      for (const name of ["out-of-scope-only", "nz-out-of-scope-only"]) {
        for (const taxCurrency of [undefined, { code: "EUR", amount: "0.00" }]) {
          const d = vector(name);
          d.currency = "USD";
          if (taxCurrency !== undefined) d.tax_currency = taxCurrency;
          const result = ok(d, target);
          expect([name, taxCurrencyWarnings(result.report.warnings)]).toEqual([name, []]);
          const read = toJson(result.xml, { target });
          expect([name, taxCurrencyWarnings(read.report.warnings)]).toEqual([name, []]);
        }
      }
  });

  test("an invoice with GST on one line and another out of scope is warned", () => {
    for (const target of TARGETS) {
      const d = mixed();
      d.currency = "USD";
      // PINT A-NZ refuses O beside another category (aligned-ibrp-o-11-aunz,
      // -o-12): it carries GST all the same, and is warned beside the refusal.
      const result = toUbl(d, { target }) as Refusal;
      expect([...new Set(result.refusals.map((r) => r.rule))]).toEqual([
        "aligned-ibrp-o-11-aunz",
        "aligned-ibrp-o-12-aunz",
      ]);
      expect(taxCurrencyWarnings(result.warnings)).toEqual([
        { code: "W_TAX_CURRENCY", detail: AU_IN_USD, pointer: "/currency" },
      ]);
      // In AUD, its own currency, it isn't.
      expect(taxCurrencyWarnings((toUbl(mixed(), { target }) as Refusal).warnings)).toEqual([]);
    }
  });

  test("carries no GST only when each item and row uses an out-of-scope code", () => {
    const O = { id: "O", category: "GST", rate: "out_of_scope" };
    const other = (pint: string) => ({ id: "O", category: "other", pint_category: pint });
    const using = (codes: unknown[], lines: unknown[], rest: Record<string, unknown> = {}) => ({
      tax_codes: codes,
      lines: lines.map((code) => ({ tax: { code } })),
      ...rest,
    });
    expect(carriesNoGst(using([O], ["O"]))).toBe(true);
    expect(carriesNoGst(using([other(" O ")], ["O"]))).toBe(true);
    expect(carriesNoGst(using([other("S")], ["O"]))).toBe(false);
    expect(carriesNoGst(using([{ ...O, category: "other" }], ["O"]))).toBe(false);
    expect(carriesNoGst(using([O], ["O", "S10"]))).toBe(false);
    expect(carriesNoGst(using([O], [5]))).toBe(false);
    expect(carriesNoGst(using([O], []))).toBe(false);
    expect(
      carriesNoGst(using([O], ["O"], { allowances_charges: [{ tax: { code: "S10" } }] })),
    ).toBe(false);
    expect(carriesNoGst(using([O], ["O"], { taxes: [{ code: "S10" }] }))).toBe(false);
    expect(
      carriesNoGst(using([O], ["O"], { allowances_charges: [{}], taxes: [{ code: "O" }] })),
    ).toBe(false);
    for (const bad of [undefined, null, "x", { tax_codes: "x", lines: [null] }])
      expect(carriesNoGst(bad)).toBe(false);
    // Carrying none, it isn't warned at all.
    expect(taxCurrencyWarning("AU", "USD", undefined, true)).toBeUndefined();
    expect(taxCurrencyWarning("AU", "AUD", "NZD", true)).toBeUndefined();
  });

  test("AU is accounted in AUD and NZ in NZD, in one map", () => {
    expect([...GST_CURRENCY].map(([country, { currency }]) => [country, currency])).toEqual([
      ["AU", "AUD"],
      ["NZ", "NZD"],
    ]);
  });

  test("a seller in another country, or with none, isn't warned", () => {
    for (const country of ["GB", "", undefined, 5])
      for (const [currency, tax] of [
        ["USD", undefined],
        ["AUD", "NZD"],
        ["NZD", "AUD"],
      ])
        expect(taxCurrencyWarning(country, currency, tax)).toBeUndefined();
    const d = doc("AU", "USD");
    (d.supplier as { address?: { country?: string } }).address = { country: "GB" };
    d.supplier?.identifiers?.splice(0);
    const gb = toUbl(d, { target: "pint-aunz@1.1.4" });
    expect(taxCurrencyWarnings(gb.ok ? gb.report.warnings : gb.warnings)).toEqual([]);
  });

  test("the seller's own currency, given or as the invoice's with none given, isn't warned", () => {
    expect(taxCurrencyWarning("AU", "USD", "AUD")).toBeUndefined();
    expect(taxCurrencyWarning("NZ", "NZD", undefined)).toBeUndefined();
    expect(taxCurrencyWarning(" NZ ", " NZD\n", "")).toBeUndefined();
    // No invoice currency: nothing to compare.
    expect(taxCurrencyWarning("AU", undefined, undefined)).toBeUndefined();
    expect(taxCurrencyWarning("AU", "", undefined)).toBeUndefined();
  });

  test("warned beside a refusal too", () => {
    const refused = toUbl(doc("NZ", "USD", { code: "AUD" }), { target: "pint-aunz@1.1.4" });
    expect(refused.ok).toBe(false);
    expect(taxCurrencyWarnings((refused as Refusal).warnings)).toEqual([
      { code: "W_TAX_CURRENCY", detail: NZ_IN_AUD, pointer: "/tax_currency/code" },
    ]);
  });
});

describe("tax_currency beside a kept tax total that isn't placed", () => {
  const ns =
    'xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2" xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2"';
  const SIGN =
    "The tax total in the tax currency and the one in the document's currency don't have the same sign";
  const unplaced: [string, { path: string; xml: string }][] = [
    [
      "on a line that isn't there",
      {
        path: "/Invoice/cac:InvoiceLine[99]/cac:TaxTotal[1]",
        xml: `<cac:TaxTotal ${ns}><cbc:TaxAmount currencyID="AUD">23.41</cbc:TaxAmount></cac:TaxTotal>`,
      },
    ],
    ["not well-formed, at the root", { path: "/Invoice/cac:TaxTotal[3]", xml: "<cac:TaxTotal" }],
  ];
  const given = (taxCurrency: Partial<TaxCurrency>, fragment: { path: string; xml: string }) => {
    const d = vector("tax-currency-au-usd");
    d.tax_currency = taxCurrency as TaxCurrency;
    d.ext = { "org.peppol": { unmapped: [fragment] } };
    return d;
  };
  for (const [name, fragment] of unplaced)
    test(`${name}: the field is still checked`, () => {
      for (const target of TARGETS) {
        expect([target, refusalsOf(given({ code: "AUD" }, fragment), target)]).toEqual([
          target,
          [
            [
              "ibr-053",
              "invalid_value",
              ["/tax_currency/code"],
              'No tax total is in the tax currency, "AUD"',
            ],
            [
              "aligned-ibrp-022",
              "invalid_value",
              ["/tax_currency/code"],
              "A tax currency needs exactly one tax total in it, with no breakdown",
            ],
            ["ibr-084", "invalid_value", ["/tax_currency/code"], SIGN],
          ],
        ]);
        expect([
          target,
          refusalsOf(given({ code: "AUD", amount: "-5.00" }, fragment), target),
        ]).toEqual([
          target,
          [["ibr-084", "invalid_value", ["/tax_currency/code", "/tax_currency/amount"], SIGN]],
        ]);
      }
    });
  test.skipIf(!READY)(
    "the validator fires the same on the document written without the fragment",
    () => {
      for (const target of TARGETS) {
        // The fragment isn't placed, so what is written is the rest.
        const usd = ok(doc("AU", "USD"), target).xml;
        expect([target, fired(withCode(usd, "AUD"), target)]).toEqual([
          target,
          ["aligned-ibrp-022", "ibr-053", "ibr-084"],
        ]);
        expect([
          target,
          fired(withTotal(withCode(usd, "AUD"), amount("AUD", "-5.00")), target),
        ]).toEqual([target, ["ibr-084"]]);
      }
    },
  );
});

describe.skipIf(!READY)("the validator on the tax currency", () => {
  test("every scenario toUbl writes passes at 1.1.3 and 1.1.4", () => {
    for (const s of SCENARIOS)
      for (const target of TARGETS)
        for (const kind of ["invoice", "credit note"] as const)
          expect([
            s.name,
            kind,
            target,
            fired(ok(doc(s.country, s.currency, s.taxCurrency, kind), target).xml, target),
          ]).toEqual([s.name, kind, target, []]);
  });

  test("each refusal above fires in the validator, in the UBL as toUbl would write it", () => {
    // The tax currency as given, spliced into the document written without it.
    const written = (t: Record<string, string | undefined>, kind: Kind, target: Target) => {
      let xml = ok(doc("AU", t.currency ?? "USD", undefined, kind), target).xml;
      if (t.code !== undefined) xml = withCode(xml, t.code);
      if (t.amount !== undefined) xml = withTotal(xml, amount(t.code ?? "AUD", t.amount));
      return xml;
    };
    const cases: [Record<string, string | undefined>, Kind, Record<Target, string[]>][] = [
      [
        { currency: "AUD", code: "AUD", amount: "15.27" },
        "invoice",
        {
          "pint-aunz@1.1.3": ["ibr-077"],
          "pint-aunz@1.1.4": ["ibr-077", "ibr-sr-65", "ibr-sr-66"],
        },
      ],
      [
        { code: "AUD" },
        "invoice",
        {
          "pint-aunz@1.1.3": ["aligned-ibrp-022", "ibr-053", "ibr-084"],
          "pint-aunz@1.1.4": ["aligned-ibrp-022", "ibr-053", "ibr-084"],
        },
      ],
      // With no code, toUbl writes no tax total: one in AUD fails as it would.
      [
        { amount: "23.41" },
        "invoice",
        { "pint-aunz@1.1.3": ["aligned-ibrp-022"], "pint-aunz@1.1.4": ["aligned-ibrp-022"] },
      ],
      [
        { code: "AUD", amount: "-23.41" },
        "invoice",
        { "pint-aunz@1.1.3": ["ibr-084"], "pint-aunz@1.1.4": ["ibr-084"] },
      ],
      [
        { code: " AUD ", amount: "23.41" },
        "invoice",
        { "pint-aunz@1.1.3": ["ibr-084"], "pint-aunz@1.1.4": ["ibr-084"] },
      ],
      [
        { code: "XAQ", amount: "23.41" },
        "invoice",
        {
          "pint-aunz@1.1.3": ["ibr-cl-03", "ibr-cl-05"],
          "pint-aunz@1.1.4": ["ibr-cl-03", "ibr-cl-05"],
        },
      ],
      [
        { code: "aud", amount: "23.41" },
        "invoice",
        {
          "pint-aunz@1.1.3": ["ibr-cl-03", "ibr-cl-05"],
          "pint-aunz@1.1.4": ["ibr-cl-03", "ibr-cl-05"],
        },
      ],
      [
        { code: "AUD", amount: "23.411" },
        "invoice",
        {
          "pint-aunz@1.1.3": ["aligned-ibrp-005", "ibr-124"],
          "pint-aunz@1.1.4": ["aligned-ibrp-005", "ibr-124"],
        },
      ],
      [
        { code: "AUD", amount: "5.001" },
        "credit note",
        {
          "pint-aunz@1.1.3": ["aligned-ibrp-005"],
          "pint-aunz@1.1.4": ["aligned-ibrp-005", "ibr-124"],
        },
      ],
      [
        { code: "KWD", amount: "23.411" },
        "invoice",
        { "pint-aunz@1.1.3": ["aligned-ibrp-005", "ibr-124"], "pint-aunz@1.1.4": [] },
      ],
      [
        { code: "AUD", amount: "0.00" },
        "invoice",
        { "pint-aunz@1.1.3": [], "pint-aunz@1.1.4": [] },
      ],
    ];
    for (const [t, kind, rules] of cases)
      for (const target of TARGETS) {
        const given = doc("AU", t.currency ?? "USD", { code: t.code, amount: t.amount }, kind);
        expect([
          t,
          kind,
          target,
          {
            validator: fired(written(t, kind, target), target),
            toUbl: refusedRules(given, target),
          },
        ]).toEqual([t, kind, target, { validator: rules[target], toUbl: rules[target] }]);
      }
  });

  test("on received UBL, toUbl refuses under exactly the rules the validator fires", () => {
    const usd = (target: Target) => withCode(ok(doc("AU", "USD"), target).xml, "AUD");
    const row =
      '<cac:TaxSubtotal><cbc:TaxableAmount currencyID="AUD">234.10</cbc:TaxableAmount><cbc:TaxAmount currencyID="AUD">23.41</cbc:TaxAmount><cac:TaxCategory><cbc:ID>S</cbc:ID><cbc:Percent>10</cbc:Percent><cac:TaxScheme><cbc:ID>GST</cbc:ID></cac:TaxScheme></cac:TaxCategory></cac:TaxSubtotal>';
    const cases: [string, (t: Target) => string, Record<Target, string[]>][] = [
      [
        "its total",
        (t) => withTotal(usd(t), amount("AUD", "23.41")),
        { "pint-aunz@1.1.3": [], "pint-aunz@1.1.4": [] },
      ],
      [
        "two totals in it",
        (t) => withTotal(withTotal(usd(t), amount("AUD", "23.41")), amount("AUD", "23.41")),
        {
          "pint-aunz@1.1.3": ["aligned-ibrp-022"],
          "pint-aunz@1.1.4": ["aligned-ibrp-022", "ibr-sr-66"],
        },
      ],
      [
        "its total and another's with no breakdown",
        (t) => withTotal(withTotal(usd(t), amount("AUD", "23.41")), amount("EUR", "14.02")),
        { "pint-aunz@1.1.3": ["aligned-ibrp-022"], "pint-aunz@1.1.4": ["aligned-ibrp-022"] },
      ],
      [
        "its total of the other sign beside another tax's total",
        (t) => withTotal(withTotal(usd(t), amount("AUD", "-23.41")), amount("EUR", "14.02")),
        {
          "pint-aunz@1.1.3": ["aligned-ibrp-022", "ibr-084"],
          "pint-aunz@1.1.4": ["aligned-ibrp-022", "ibr-084"],
        },
      ],
      [
        "its only total padded",
        (t) => withTotal(usd(t), amount(" AUD", "23.41")),
        { "pint-aunz@1.1.3": ["ibr-053", "ibr-084"], "pint-aunz@1.1.4": ["ibr-053", "ibr-084"] },
      ],
    ];
    for (const target of TARGETS)
      for (const [name, make, rules] of cases) {
        const received = make(target);
        const outcome = {
          validator: fired(received, target),
          toUbl: refusedRules(toJson(received, { target }).document, target),
        };
        expect([name, target, outcome]).toEqual([
          name,
          target,
          { validator: rules[target], toUbl: rules[target] },
        ]);
      }
    // A padded code fails ibr-053 as printed: read trimmed, it is written
    // passing, and toJson says so under the rule.
    for (const target of TARGETS) {
      const received = withTotal(
        withCode(ok(doc("AU", "USD"), target).xml, " AUD"),
        amount("AUD", "23.41"),
      );
      expect(fired(received, target)).toEqual(["ibr-053"]);
      const read = toJson(received, { target });
      expect(read.report.warnings.filter((w) => w.rule === "ibr-053").map((w) => w.detail)).toEqual(
        ['[ibr-053] No tax total is in the tax currency " AUD" as printed'],
      );
      expect(fired(ok(read.document, target).xml, target)).toEqual([]);
    }
    // An empty code: toUbl refuses what the source fails.
    for (const target of TARGETS) {
      const received = withTotal(
        withCode(ok(doc("AU", "USD"), target).xml, ""),
        amount("AUD", "23.41"),
      );
      const rules =
        target === "pint-aunz@1.1.4"
          ? ["ibr-053", "ibr-079", "ibr-084", "ibr-cl-05"]
          : ["ibr-053", "ibr-084", "ibr-cl-05"];
      expect([target, fired(received, target)]).toEqual([target, rules]);
      expect([target, refusedRules(toJson(received, { target }).document, target)]).toEqual([
        target,
        rules,
      ]);
    }
    // A padded code beside a padded currencyID fails ibr-084 only: read and
    // written unpadded, it passes, and nothing is refused that it doesn't fail.
    for (const target of TARGETS) {
      const received = withTotal(
        withCode(ok(doc("AU", "USD"), target).xml, " AUD "),
        amount(" AUD ", "23.41"),
      );
      expect(fired(received, target)).toEqual(["ibr-084"]);
      expect(fired(ok(toJson(received, { target }).document, target).xml, target)).toEqual([]);
    }
    // A total in it with a breakdown: the validator fires 021 and 022 (and the row's
    // sum, s-08); toUbl refuses 022 at the code, and the kept breakdown under unmapped.
    for (const target of TARGETS) {
      const received = withTotal(usd(target), amount("AUD", "23.41") + row);
      expect(fired(received, target)).toEqual([
        "aligned-ibrp-021",
        "aligned-ibrp-022",
        "aligned-ibrp-s-08-aunz",
      ]);
      expect(refusedRules(toJson(received, { target }).document, target)).toEqual([
        "aligned-ibrp-022",
        "unmapped",
      ]);
    }
  });
});
