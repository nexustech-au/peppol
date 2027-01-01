/**
 * The invoicing period's tax point date code (ibt-008, InvoicePeriod/
 * DescriptionCode) as `period.tax_point_code`: written, read, checked
 * against PINT A-NZ's list (aligned-ibrp-cl-02: 3, 35 or 432), alone or
 * beside the period's dates (ibr-co-19), and not beside a tax point date
 * (aligned-ibrp-006). A line's period has no code in the JSON: one received
 * beside its dates is kept, and aligned-ibrp-cl-02 reads it there too. The
 * validator runs where it is built.
 */
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BookkeeDocument, InvoicePeriod } from "../src/document";
import type { Target } from "../src/targets";
import { type Refusal, type ToUblResult, toUbl } from "../src/to-ubl";
import { businessTerms, HAVE_ARTEFACTS, toJson, type ValidatorResult, VECTORS } from "./helpers";

// The validator runs on each case at each target.
setDefaultTimeout(120_000);

const REPO = new URL("../../../", import.meta.url).pathname;
const VALIDATOR = join(REPO, "target/release/peppol-validate");
const READY = existsSync(VALIDATOR) && HAVE_ARTEFACTS;
const TARGETS: readonly Target[] = ["pint-aunz@1.1.3", "pint-aunz@1.1.4"];

type Kind = "invoice" | "credit note";
const VECTOR: Record<Kind, string> = {
  invoice: "header-and-references",
  "credit note": "credit-note-two-references",
};

function doc(period: InvoicePeriod | undefined, kind: Kind = "invoice"): BookkeeDocument {
  const d = JSON.parse(readFileSync(new URL(`converter/${VECTOR[kind]}.json`, VECTORS), "utf8"))
    .document as BookkeeDocument;
  if (period === undefined) delete d.period;
  else d.period = period;
  return d;
}
/** lines-and-items, or the credit note, with the first line's period 2026-11-01 to 2026-11-15. */
function lineDoc(kind: Kind): BookkeeDocument {
  const name = kind === "invoice" ? "lines-and-items" : VECTOR[kind];
  const d = JSON.parse(readFileSync(new URL(`converter/${name}.json`, VECTORS), "utf8"))
    .document as BookkeeDocument;
  (d.lines?.[0] as { period?: unknown }).period = { start: "2026-11-01", end: "2026-11-15" };
  return d;
}
function ok(document: BookkeeDocument, target: Target): ToUblResult {
  const result = toUbl(document, { target });
  if (!result.ok) throw new Error(JSON.stringify(result.refusals, null, 2));
  return result;
}
function refusalsOf(document: BookkeeDocument, target: Target) {
  const result = toUbl(document, { target });
  if (result.ok) throw new Error("expected a refusal");
  return (result as Refusal).refusals.map((r) => [r.rule, r.reason, r.pointers]);
}
/** toUbl's refusals, by rule: none when it writes the document. */
function refusedRules(document: BookkeeDocument, target: Target): string[] {
  const result = toUbl(document, { target });
  return result.ok ? [] : [...new Set(result.refusals.map((r) => r.rule))].sort();
}
const periodXml = (xml: string) =>
  /<cac:InvoicePeriod>[\s\S]*?<\/cac:InvoicePeriod>/.exec(xml)?.[0].replace(/\s+/g, "");
function edit(xml: string, from: string | RegExp, to: string): string {
  const out = xml.replace(from, to);
  if (out === xml) throw new Error(`edit: ${String(from)} not found`);
  return out;
}
/** The document period's code 3, printed as `printed`. */
const recode = (xml: string, printed: string) =>
  edit(xml, ">3</cbc:DescriptionCode>", `>${printed}</cbc:DescriptionCode>`);
const TAX_POINT_DATE = "<cbc:TaxPointDate>2026-11-28</cbc:TaxPointDate>";
const withTaxPointDate = (xml: string) =>
  edit(xml, "<cbc:DocumentCurrencyCode>", `${TAX_POINT_DATE}<cbc:DocumentCurrencyCode>`);
/** The first line's period, its dates followed by `codes`. */
const lineCodes = (xml: string, ...codes: string[]) =>
  edit(
    xml,
    /(<cac:(?:Invoice|CreditNote)Line>[\s\S]*?<cbc:EndDate>2026-11-15<\/cbc:EndDate>)/,
    `$1${codes.map((c) => `<cbc:DescriptionCode>${c}</cbc:DescriptionCode>`).join("")}`,
  );
const LINE_CODE = (root: string) =>
  `/${root}/cac:${root}Line[1]/cac:InvoicePeriod[1]/cbc:DescriptionCode[1]`;
const rootOf = (kind: Kind) => (kind === "invoice" ? "Invoice" : "CreditNote");

/** The fatal rules the validator fires on the XML at a target; none when it passes. */
function fired(xml: string, target: Target): string[] {
  const tmp = mkdtempSync(join(tmpdir(), "peppol-tax-point-"));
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

describe("the invoicing period's tax point date code", () => {
  test("alone, each code on the list is written as the period's DescriptionCode", () => {
    for (const target of TARGETS)
      for (const kind of ["invoice", "credit note"] as const)
        for (const code of ["3", "35", "432"]) {
          const result = ok(doc({ tax_point_code: code }, kind), target);
          expect(periodXml(result.xml)).toBe(
            `<cac:InvoicePeriod><cbc:DescriptionCode>${code}</cbc:DescriptionCode></cac:InvoicePeriod>`,
          );
          expect(result.paths[`/${rootOf(kind)}/cac:InvoicePeriod[1]/cbc:DescriptionCode[1]`]).toBe(
            "/period/tax_point_code",
          );
        }
  });

  test("with the period's dates, after them", () => {
    for (const target of TARGETS)
      expect(
        periodXml(
          ok(doc({ start: "2026-11-01", end: "2026-11-30", tax_point_code: "35" }), target).xml,
        ),
      ).toBe(
        "<cac:InvoicePeriod><cbc:StartDate>2026-11-01</cbc:StartDate><cbc:EndDate>2026-11-30</cbc:EndDate><cbc:DescriptionCode>35</cbc:DescriptionCode></cac:InvoicePeriod>",
      );
  });

  test("padded, it is written as given, spaces and line breaks included", () => {
    for (const target of TARGETS) {
      expect(ok(doc({ tax_point_code: " 35 " }), target).xml).toMatch(
        /<cac:InvoicePeriod>\s*<cbc:DescriptionCode> 35 <\/cbc:DescriptionCode>\s*<\/cac:InvoicePeriod>/,
      );
      expect(ok(doc({ tax_point_code: "\n432\n" }), target).xml).toMatch(
        /<cac:InvoicePeriod>\s*<cbc:DescriptionCode>\n432\n<\/cbc:DescriptionCode>\s*<\/cac:InvoicePeriod>/,
      );
    }
  });

  test("off the list, refused at it under aligned-ibrp-cl-02", () => {
    for (const target of TARGETS)
      for (const kind of ["invoice", "credit note"] as const)
        for (const code of ["99", "1", "03", "3\u00a0", "3 5", "ZZZ"]) {
          expect(refusalsOf(doc({ tax_point_code: code }, kind), target)).toEqual([
            ["aligned-ibrp-cl-02", "invalid_value", ["/period/tax_point_code"]],
          ]);
          expect(
            refusalsOf(
              doc({ start: "2026-11-01", end: "2026-11-30", tax_point_code: code }, kind),
              target,
            ),
          ).toEqual([["aligned-ibrp-cl-02", "invalid_value", ["/period/tax_point_code"]]]);
        }
  });

  test("UBL with the code alone reads into the period and writes back the same", () => {
    for (const target of TARGETS)
      for (const kind of ["invoice", "credit note"] as const) {
        const xml = ok(doc({ tax_point_code: "432" }, kind), target).xml;
        const { document, report } = toJson(xml, { target });
        expect(document.period).toEqual({ tax_point_code: "432" });
        expect(document.ext?.["org.peppol"]?.unmapped).toBeUndefined();
        expect(report.preserved_unmapped).toBe(0);
        expect(report.warnings).toEqual([]);
        expect(ok(document, target).xml).toBe(xml);
        // With the dates, too.
        const dated = ok(
          doc({ start: "2026-11-01", end: "2026-11-30", tax_point_code: "3" }, kind),
          target,
        ).xml;
        const back = toJson(dated, { target }).document;
        expect(back.period).toEqual({
          start: "2026-11-01",
          end: "2026-11-30",
          tax_point_code: "3",
        });
        expect(ok(back, target).xml).toBe(dated);
      }
  });

  test("a received code is read with its outer XML whitespace trimmed, and nothing else", () => {
    for (const target of TARGETS) {
      const xml = ok(doc({ tax_point_code: "3" }), target).xml;
      for (const [printed, read] of [
        [" 35 ", "35"],
        ["\n432\t", "432"],
        ["3\u00a0", "3\u00a0"],
      ] as const) {
        const received = edit(xml, ">3</cbc:DescriptionCode>", `>${printed}</cbc:DescriptionCode>`);
        const { document } = toJson(received, { target });
        expect(document.period).toEqual({ tax_point_code: read });
      }
    }
  });

  test("a received code off the list is read as given, as a payment means code is", () => {
    for (const target of TARGETS) {
      const xml = ok(doc({ tax_point_code: "3" }), target).xml;
      const received = edit(xml, ">3</cbc:DescriptionCode>", ">99</cbc:DescriptionCode>");
      const { document, report } = toJson(received, { target });
      expect(document.period).toEqual({ tax_point_code: "99" });
      expect(document.ext?.["org.peppol"]?.unmapped).toBeUndefined();
      expect(report.warnings).toEqual([]);
      // toUbl refuses it at its field.
      expect(refusalsOf(document, target)).toEqual([
        ["aligned-ibrp-cl-02", "invalid_value", ["/period/tax_point_code"]],
      ]);
      // The precedent: a payment means code off PINT A-NZ's list.
      const payment = readFileSync(new URL("converter/out/payment.xml", VECTORS), "utf8");
      const means = toJson(
        edit(payment, /<cbc:PaymentMeansCode>[^<]*</, "<cbc:PaymentMeansCode>69<"),
        { target },
      );
      expect(means.document.payment?.means?.[0]?.code).toBe("69");
      expect(means.report.warnings).toEqual([]);
    }
  });

  test("a second code is kept, and refused under ibr-sr-49", () => {
    for (const target of TARGETS) {
      const xml = edit(
        ok(doc({ tax_point_code: "3" }), target).xml,
        "<cbc:DescriptionCode>3</cbc:DescriptionCode>",
        "<cbc:DescriptionCode>3</cbc:DescriptionCode><cbc:DescriptionCode>35</cbc:DescriptionCode>",
      );
      const { document } = toJson(xml, { target });
      expect(document.period).toEqual({ tax_point_code: "3" });
      expect(document.ext?.["org.peppol"]?.unmapped?.map((f) => f.path)).toEqual([
        "/Invoice/cac:InvoicePeriod[1]/cbc:DescriptionCode[2]",
      ]);
      expect(refusalsOf(document, target)).toEqual([
        ["ibr-sr-49", "invalid_value", ["/ext/org.peppol/unmapped/0"]],
      ]);
    }
  });

  test("beside a kept tax point date, the date is refused under aligned-ibrp-006", () => {
    for (const target of TARGETS) {
      const xml = withTaxPointDate(ok(doc({ tax_point_code: "3" }), target).xml);
      const { document } = toJson(xml, { target });
      expect(document.period).toEqual({ tax_point_code: "3" });
      expect(document.ext?.["org.peppol"]?.unmapped?.map((f) => f.path)).toEqual([
        "/Invoice/cbc:TaxPointDate[1]",
      ]);
      expect(refusalsOf(document, target)).toEqual([
        ["aligned-ibrp-006", "invalid_value", ["/ext/org.peppol/unmapped/0"]],
      ]);
    }
  });
});

describe("a line period's description code, received", () => {
  test("beside the line's dates, it is kept and written back in place", () => {
    for (const target of TARGETS)
      for (const kind of ["invoice", "credit note"] as const) {
        const xml = lineCodes(ok(lineDoc(kind), target).xml, "3");
        const { document, report } = toJson(xml, { target });
        expect(document.lines?.[0]?.period).toEqual({ start: "2026-11-01", end: "2026-11-15" });
        expect(document.ext?.["org.peppol"]?.unmapped?.map((f) => f.path)).toEqual([
          LINE_CODE(rootOf(kind)),
        ]);
        expect(report.warnings).toEqual([]);
        // The kept element is written where it was, in the document's own layout.
        expect(businessTerms(ok(document, target).xml)).toBe(businessTerms(xml));
      }
  });

  test("off the list, the kept code is refused under aligned-ibrp-cl-02", () => {
    for (const target of TARGETS)
      for (const kind of ["invoice", "credit note"] as const)
        for (const code of ["99", "03", "3\u00a0"]) {
          const xml = lineCodes(ok(lineDoc(kind), target).xml, code);
          expect(refusalsOf(toJson(xml, { target }).document, target)).toEqual([
            ["aligned-ibrp-cl-02", "invalid_value", ["/ext/org.peppol/unmapped/0"]],
          ]);
        }
  });

  test("a second line code, and a tax point date beside one, are written", () => {
    // ibr-sr-49 and aligned-ibrp-006 read the document's period only.
    for (const target of TARGETS) {
      const xml = ok(lineDoc("invoice"), target).xml;
      for (const received of [lineCodes(xml, "3", "35"), withTaxPointDate(lineCodes(xml, "3"))]) {
        const { document } = toJson(received, { target });
        expect(businessTerms(ok(document, target).xml)).toBe(businessTerms(received));
      }
    }
  });

  test("a line period with only a code is refused: PINT needs a line period's date (ibr-co-20)", () => {
    for (const target of TARGETS) {
      const xml = edit(
        ok(lineDoc("invoice"), target).xml,
        /<cbc:StartDate>2026-11-01<\/cbc:StartDate>\s*<cbc:EndDate>2026-11-15<\/cbc:EndDate>/,
        "<cbc:DescriptionCode>3</cbc:DescriptionCode>",
      );
      const { document } = toJson(xml, { target });
      expect(document.lines?.[0]?.period).toBeUndefined();
      expect(document.ext?.["org.peppol"]?.unmapped?.map((f) => f.path)).toEqual([
        "/Invoice/cac:InvoiceLine[1]/cac:InvoicePeriod[1]",
      ]);
      // Kept whole, it is a kind the library doesn't check.
      expect(refusalsOf(document, target)).toEqual([
        ["unmapped", "invalid_value", ["/ext/org.peppol/unmapped/0"]],
      ]);
    }
  });
});

describe.skipIf(!READY)("the validator on the tax point date code", () => {
  test("alone, with the dates, or padded, each code toUbl writes passes at 1.1.3 and 1.1.4", () => {
    for (const target of TARGETS)
      for (const kind of ["invoice", "credit note"] as const)
        for (const [code, printed] of [
          ["3", "3"],
          ["35", "35"],
          ["432", "432"],
          [" 35 ", " 35 "],
          ["\n432\n", "\n432\n"],
        ])
          for (const period of [
            { tax_point_code: code },
            { start: "2026-11-01", end: "2026-11-30", tax_point_code: code },
          ]) {
            const xml = ok(doc(period, kind), target).xml;
            expect(xml).toContain(`<cbc:DescriptionCode>${printed}</cbc:DescriptionCode>`);
            expect(fired(xml, target)).toEqual([]);
          }
  });

  test("on received UBL, toUbl refuses under exactly the rules the validator fires", () => {
    const cases: [string, Kind, (xml: string, line: string) => string, string[]][] = [
      ["a code on the list", "invoice", (x) => x, []],
      ["a padded code", "invoice", (x) => recode(x, " 35 "), []],
      ["off the list", "invoice", (x) => recode(x, "99"), ["aligned-ibrp-cl-02"]],
      ["a leading zero", "invoice", (x) => recode(x, "03"), ["aligned-ibrp-cl-02"]],
      ["a no-break space", "invoice", (x) => recode(x, "3\u00a0"), ["aligned-ibrp-cl-02"]],
      ["a credit note's, on the list", "credit note", (x) => recode(x, "35"), []],
      [
        "a credit note's, off the list",
        "credit note",
        (x) => recode(x, "99"),
        ["aligned-ibrp-cl-02"],
      ],
      ["beside a tax point date", "invoice", (x) => withTaxPointDate(x), ["aligned-ibrp-006"]],
      [
        "a second code",
        "invoice",
        (x) =>
          edit(
            x,
            "</cbc:DescriptionCode>",
            "</cbc:DescriptionCode><cbc:DescriptionCode>35</cbc:DescriptionCode>",
          ),
        ["ibr-sr-49"],
      ],
      ["a line's, on the list", "invoice", (_, l) => lineCodes(l, "3"), []],
      ["a credit note line's, on the list", "credit note", (_, l) => lineCodes(l, "432"), []],
      ["a line's, off the list", "invoice", (_, l) => lineCodes(l, "99"), ["aligned-ibrp-cl-02"]],
      [
        "a credit note line's, off the list",
        "credit note",
        (_, l) => lineCodes(l, "03"),
        ["aligned-ibrp-cl-02"],
      ],
      ["two on a line", "invoice", (_, l) => lineCodes(l, "3", "35"), []],
      [
        "a line's beside a tax point date",
        "invoice",
        (_, l) => withTaxPointDate(lineCodes(l, "3")),
        [],
      ],
    ];
    for (const target of TARGETS)
      for (const [name, kind, make, rules] of cases) {
        const xml = ok(doc({ tax_point_code: "3" }, kind), target).xml;
        const line = ok(lineDoc(kind), target).xml;
        const received = make(xml, line);
        const outcome = {
          validator: fired(received, target),
          toUbl: refusedRules(toJson(received, { target }).document, target),
        };
        expect([name, target, outcome]).toEqual([name, target, { validator: rules, toUbl: rules }]);
      }
  });

  test("a line period with only a code fails ibr-co-20, at 1.1.3 and 1.1.4", () => {
    for (const target of TARGETS) {
      const xml = edit(
        ok(lineDoc("invoice"), target).xml,
        /<cbc:StartDate>2026-11-01<\/cbc:StartDate>\s*<cbc:EndDate>2026-11-15<\/cbc:EndDate>/,
        "<cbc:DescriptionCode>3</cbc:DescriptionCode>",
      );
      expect(fired(xml, target)).toEqual(["ibr-co-20"]);
    }
  });
});
