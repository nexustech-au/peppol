/**
 * Category O (outside the scope of GST) mixed with another category: toUbl
 * refuses, because PINT A-NZ fails such a document (aligned-ibrp-o-01-aunz,
 * o-11-aunz to o-14-aunz). The breakdown counted is the one written: printed
 * rows, rows added for items, and kept tax subtotals that are placed in it.
 * A document wholly in O, or with no O, is written as before.
 *
 * Each refused case is checked against the validator: its twin, with an
 * input-taxed (E) code in place of O, is written, its E categories are turned
 * to O in the XML, and the O rules the validator fires on that UBL must be
 * the ones toUbl refuses with.
 */
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  AllowanceCharge,
  BookkeeDocument,
  ItemTax,
  Line,
  TaxBreakdown,
  TaxCode,
  Totals,
} from "../src/document";
import { toJson } from "../src/to-json";
import { type ToUblOptions, toUbl } from "../src/to-ubl";
import { HAVE_ARTEFACTS, VECTORS } from "./helpers";

setDefaultTimeout(120_000);

const REPO = new URL("../../../", import.meta.url).pathname;
const VALIDATOR = join(REPO, "target/release/peppol-validate");
const READY = existsSync(VALIDATOR) && HAVE_ARTEFACTS;
const TARGETS = ["pint-aunz@1.1.3", "pint-aunz@1.1.4"] as const;
const O_RULES = /^aligned-ibrp-o-(01|1[1-4])-aunz$/;

const S10: TaxCode = { id: "S10", category: "GST", rate: "standard", percent: "10" };
const Z: TaxCode = { id: "Z", category: "GST", rate: "free" };
/** O, or in a validator twin, E, which is written like O but with a rate of 0. */
const outOf = (twin: boolean): TaxCode =>
  twin
    ? { id: "O", category: "GST", rate: "input_taxed" }
    : { id: "O", category: "GST", rate: "out_of_scope" };

const tenth = (amount: string) => (Math.round(Number(amount) * 10) / 100).toFixed(2);
const s10 = (amount: string): ItemTax => ({ code: "S10", amount: tenth(amount) });
const nil = (id: string): ItemTax => ({ code: id, amount: "0.00" });
const line = (net: string, tax: ItemTax = s10(net)): Line => ({
  name: "Item",
  quantity: "1",
  net,
  tax,
});
const ac = (kind: AllowanceCharge["kind"], amount: string, tax: ItemTax): AllowanceCharge => ({
  kind,
  reason: kind === "charge" ? "Freight" : "Discount",
  amount,
  tax,
});
const totalsOf = (net: string, tax: string, extra: Partial<Totals> = {}): Totals => {
  const total = (Number(net) + Number(tax)).toFixed(2);
  return { ...extra, net, tax, total, due: total };
};

function base(): BookkeeDocument {
  const v = JSON.parse(readFileSync(new URL("converter/payment.json", VECTORS), "utf8")) as {
    document: BookkeeDocument;
  };
  const d = structuredClone(v.document);
  d.supplier = {
    ...d.supplier,
    tax_id: { scheme: "AU:ABN", value: "51100000170" },
  } as typeof d.supplier;
  d.buyer = { name: "Example Buyer Pty Ltd", tax_id: { scheme: "AU:ABN", value: "89111111111" } };
  delete d.taxes;
  delete d.allowances_charges;
  return d;
}

function invoice(
  codes: TaxCode[],
  lines: Line[],
  totals: Totals,
  acs: AllowanceCharge[] = [],
  taxes?: TaxBreakdown[],
): BookkeeDocument {
  const d = base();
  d.tax_codes = codes;
  d.lines = lines;
  if (acs.length > 0) d.allowances_charges = acs;
  if (taxes !== undefined) d.taxes = taxes;
  d.totals = totals;
  return d;
}

const NS_DECL =
  'xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2" ' +
  'xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2"';
/** A kept category O as the twin writes it (E at 0) or as received (O). */
const category = (twin: boolean, local = "TaxCategory") =>
  `<cac:${local}><cbc:ID>${twin ? "E" : "O"}</cbc:ID>${twin ? "<cbc:Percent>0</cbc:Percent>" : ""}` +
  `<cac:TaxScheme><cbc:ID>GST</cbc:ID></cac:TaxScheme></cac:${local}>`;
const subtotal = (twin: boolean, amount: string, decl = true) =>
  `<cac:TaxSubtotal${decl ? ` ${NS_DECL}` : ""}><cbc:TaxableAmount currencyID="AUD">${amount}</cbc:TaxableAmount>` +
  `<cbc:TaxAmount currencyID="AUD">0.00</cbc:TaxAmount>${category(twin)}</cac:TaxSubtotal>`;
const taxTotal = (twin: boolean, amount: string) =>
  `<cac:TaxTotal ${NS_DECL}><cbc:TaxAmount currencyID="AUD">0.00</cbc:TaxAmount>` +
  `${subtotal(twin, amount, false)}</cac:TaxTotal>`;

function keep(d: BookkeeDocument, ...unmapped: { path: string; xml: string }[]): BookkeeDocument {
  d.ext = { ...d.ext, "org.peppol": { ...d.ext?.["org.peppol"], unmapped } };
  return d;
}

type Finding = [rule: string, reason: string, pointers: string[]];
const optionsOf = (target: string) => ({ target }) as ToUblOptions;

function refusalsAt(d: BookkeeDocument, target: string): Finding[] {
  const r = toUbl(d, optionsOf(target));
  if (r.ok) throw new Error("expected a refusal");
  return r.refusals.map((x) => [x.rule, x.reason, x.pointers]);
}

function writtenAt(d: BookkeeDocument, target: string) {
  const r = toUbl(d, optionsOf(target));
  if (!r.ok) throw new Error(JSON.stringify(r.refusals, null, 2));
  return r;
}

/** The O rules the validator fails a document on, at a target. */
function firedORules(xml: string, target: string): string[] {
  const tmp = mkdtempSync(join(tmpdir(), "peppol-o-mix-"));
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
    const [report] = JSON.parse(run.stdout.toString()) as {
      result: { steps?: { failed?: { rule: string }[] }[] };
    }[];
    const failed = (report?.result.steps ?? []).flatMap((s) => (s.failed ?? []).map((f) => f.rule));
    return [...new Set(failed.filter((rule) => O_RULES.test(rule)))].sort();
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/**
 * A case refused for its O mix: the findings toUbl gives at each target,
 * and, with the validator built, the same O rules from the validator on the
 * twin's UBL with its E turned to O.
 */
function expectRefused(build: (twin: boolean) => BookkeeDocument, expected: Finding[]) {
  for (const target of TARGETS) {
    const findings = refusalsAt(build(false), target).filter(([rule]) => O_RULES.test(rule));
    expect({ target, findings }).toEqual({ target, findings: expected });
    if (!READY) continue;
    const xml = writtenAt(build(true), target).xml.replace(
      /<cbc:ID>E<\/cbc:ID>(\s*)<cbc:Percent>0<\/cbc:Percent>/g,
      "<cbc:ID>O</cbc:ID>",
    );
    const fired = firedORules(xml, target);
    expect({ target, fired }).toEqual({
      target,
      fired: [...new Set(expected.map(([rule]) => rule))].sort(),
    });
  }
}

/** The issue's example: three lines of 100.00 at 10% and one of 50.00 at O. */
const threeS10AndOneO = (printed: boolean) => (twin: boolean) =>
  invoice(
    [S10, outOf(twin)],
    [line("100.00"), line("100.00"), line("100.00"), line("50.00", nil("O"))],
    totalsOf("350.00", "30.00", { lines: "350.00" }),
    [],
    printed
      ? [
          { code: "S10", base: "300.00", amount: "30.00" },
          { code: "O", base: "50.00", amount: "0.00" },
        ]
      : undefined,
  );

describe("O mixed with another category is refused under the rules the validator fires", () => {
  test("lines at 10% beside an O line, with the breakdown printed: o-11 and o-12", () => {
    const others = ["/lines/0/tax", "/lines/1/tax", "/lines/2/tax"];
    expectRefused(threeS10AndOneO(true), [
      ["aligned-ibrp-o-11-aunz", "invalid_value", ["/lines/3/tax", "/taxes/0", ...others]],
      ["aligned-ibrp-o-12-aunz", "invalid_value", ["/lines/3/tax", ...others]],
    ]);
  });

  test("the same with the breakdown added: o-11 and o-12", () => {
    const others = ["/lines/0/tax", "/lines/1/tax", "/lines/2/tax"];
    expectRefused(threeS10AndOneO(false), [
      ["aligned-ibrp-o-11-aunz", "invalid_value", ["/lines/3/tax", ...others]],
      ["aligned-ibrp-o-12-aunz", "invalid_value", ["/lines/3/tax", ...others]],
    ]);
  });

  test("a zero-rated line counts as another category too", () => {
    expectRefused(
      (twin) =>
        invoice(
          [Z, outOf(twin)],
          [line("100.00", nil("Z")), line("50.00", nil("O"))],
          totalsOf("150.00", "0.00", { lines: "150.00" }),
        ),
      [
        ["aligned-ibrp-o-11-aunz", "invalid_value", ["/lines/1/tax", "/lines/0/tax"]],
        ["aligned-ibrp-o-12-aunz", "invalid_value", ["/lines/1/tax", "/lines/0/tax"]],
      ],
    );
  });

  test("O lines beside lines at 10% on a credit note", () => {
    expectRefused(
      (twin) => {
        const d = threeS10AndOneO(false)(twin);
        d.type = "credit_note";
        return d;
      },
      [
        [
          "aligned-ibrp-o-11-aunz",
          "invalid_value",
          ["/lines/3/tax", "/lines/0/tax", "/lines/1/tax", "/lines/2/tax"],
        ],
        [
          "aligned-ibrp-o-12-aunz",
          "invalid_value",
          ["/lines/3/tax", "/lines/0/tax", "/lines/1/tax", "/lines/2/tax"],
        ],
      ],
    );
  });

  test("a kept TaxTotal holding an O subtotal, on a document at 10%: o-11 and o-12", () => {
    expectRefused(
      (twin) =>
        keep(invoice([S10], [line("100.00")], totalsOf("100.00", "10.00", { lines: "100.00" })), {
          path: "/Invoice/cac:TaxTotal[2]",
          xml: taxTotal(twin, "0.00"),
        }),
      [
        ["aligned-ibrp-o-11-aunz", "invalid_value", ["/ext/org.peppol/unmapped/0", "/lines/0/tax"]],
        ["aligned-ibrp-o-12-aunz", "invalid_value", ["/ext/org.peppol/unmapped/0", "/lines/0/tax"]],
      ],
    );
  });

  test("a kept O subtotal in the breakdown beside an O row: two O rows, o-01", () => {
    expectRefused(
      (twin) =>
        keep(
          invoice(
            [outOf(twin)],
            [line("50.00", nil("O"))],
            totalsOf("50.00", "0.00", { lines: "50.00" }),
          ),
          { path: "/Invoice/cac:TaxTotal[1]/cac:TaxSubtotal[2]", xml: subtotal(twin, "0.00") },
        ),
      [["aligned-ibrp-o-01-aunz", "invalid_value", ["/taxes", "/ext/org.peppol/unmapped/0"]]],
    );
  });

  test("a printed O row and a kept TaxTotal with another O subtotal: o-01", () => {
    expectRefused(
      (twin) =>
        keep(
          invoice(
            [outOf(twin)],
            [line("50.00", nil("O"))],
            totalsOf("50.00", "0.00", { lines: "50.00" }),
            [],
            [{ code: "O", base: "50.00", amount: "0.00" }],
          ),
          { path: "/Invoice/cac:TaxTotal[2]", xml: taxTotal(twin, "50.00") },
        ),
      [["aligned-ibrp-o-01-aunz", "invalid_value", ["/taxes/0", "/ext/org.peppol/unmapped/0"]]],
    );
  });

  test("an O category kept on a line, with no O row: o-01 alone", () => {
    expectRefused(
      (twin) =>
        keep(invoice([S10], [line("100.00")], totalsOf("100.00", "10.00", { lines: "100.00" })), {
          path: "/Invoice/cac:InvoiceLine[1]/cac:TaxTotal",
          xml: taxTotal(twin, "0.00"),
        }),
      [["aligned-ibrp-o-01-aunz", "missing_term", ["/taxes", "/ext/org.peppol/unmapped/0"]]],
    );
  });
});

describe("O on its own, and kept fragments that are never written, are written as before", () => {
  const O = outOf(false);
  for (const target of TARGETS) {
    test(`a document wholly in O, ${target}`, () => {
      const r = writtenAt(
        invoice(
          [O],
          [line("50.00", nil("O")), line("20.00", nil("O"))],
          totalsOf("70.00", "0.00", { lines: "70.00" }),
        ),
        target,
      );
      expect(r.xml).toContain("<cbc:ID>O</cbc:ID>");
    });

    test(`a document with no O, ${target}`, () => {
      writtenAt(
        invoice(
          [S10, Z],
          [line("100.00"), line("5.00", nil("Z"))],
          totalsOf("105.00", "10.00", { lines: "105.00" }),
        ),
        target,
      );
    });

    test(`O fragments that are never placed don't count, ${target}`, () => {
      const valid = () =>
        invoice([S10], [line("100.00")], totalsOf("100.00", "10.00", { lines: "100.00" }));
      for (const path of [
        "/Invoice/cac:TaxTotal[3]/cac:TaxSubtotal[1]",
        "/CreditNote/cac:TaxTotal[2]",
        "/Invoice/cac:InvoiceLine[5]/cac:TaxTotal",
      ]) {
        const xml = path.endsWith("TaxSubtotal[1]")
          ? subtotal(false, "0.00")
          : taxTotal(false, "0.00");
        const r = writtenAt(keep(valid(), { path, xml }), target);
        expect(r.report.warnings.map((w) => w.code)).toContain("W_UNMAPPED_NOT_PLACED");
      }
    });

    test(`a kept fragment that can't be read is skipped, ${target}`, () => {
      const d = keep(
        invoice([S10], [line("100.00")], totalsOf("100.00", "10.00", { lines: "100.00" })),
        { path: "/Invoice/cac:TaxTotal[2]", xml: "<cac:TaxTotal>" },
      );
      expect(writtenAt(d, target).report.warnings.map((w) => w.code)).toContain(
        "W_UNMAPPED_NOT_PLACED",
      );
    });
  }

  test("toJson keeps a second O TaxTotal; toUbl refuses the S document it is on", () => {
    const xml = writtenAt(
      invoice([S10], [line("100.00")], totalsOf("100.00", "10.00", { lines: "100.00" })),
      "pint-aunz@1.1.4",
    ).xml.replace(
      "</cac:TaxTotal>",
      `</cac:TaxTotal>${taxTotal(false, "0.00").replace(` ${NS_DECL}`, "")}`,
    );
    const read = toJson(xml).document;
    const unmapped = read.ext?.["org.peppol"]?.unmapped ?? [];
    expect(unmapped.map((f) => f.path)).toContain("/Invoice/cac:TaxTotal[2]");
    expect(refusalsAt(read, "pint-aunz@1.1.4").map(([rule]) => rule)).toEqual(
      expect.arrayContaining(["aligned-ibrp-o-11-aunz", "aligned-ibrp-o-12-aunz"]),
    );
  });
});
