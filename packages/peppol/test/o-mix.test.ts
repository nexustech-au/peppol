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
import { type ToUblOptions, toUbl } from "../src/to-ubl";
import {
  HAVE_ARTEFACTS,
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
  d.buyer = {
    name: "Example Buyer Pty Ltd",
    tax_id: { scheme: "AU:ABN", value: "89111111111" },
    address: { country: "AU" },
  };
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

/** A kept fragment refused as a kind the library doesn't check. */
const UNMAPPED: Finding[] = [["unmapped", "invalid_value", ["/ext/org.peppol/unmapped/0"]]];

/**
 * A kept tax total with a breakdown leaves the category rows unchecked: it
 * is refused under `unmapped`, at both targets, and the O rules aren't
 * read on it.
 */
function expectUnchecked(build: (twin: boolean) => BookkeeDocument) {
  for (const target of TARGETS) {
    const found = refusalsAt(build(false), target);
    expect({ target, found }).toEqual({ target, found: expect.arrayContaining(UNMAPPED) });
    expect(found.filter(([rule]) => O_RULES.test(rule))).toEqual([]);
  }
}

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

/**
 * The twin's UBL. A second root TaxTotal with a breakdown is refused under
 * aligned-ibrp-021, as the validator fires it, so for the validator's O rules
 * the twin is written without it and the TaxTotal placed after the output's.
 */
function twinXml(d: BookkeeDocument, target: string): string {
  const unmapped = d.ext?.["org.peppol"]?.unmapped ?? [];
  const totals = unmapped.filter((f) => /^\/Invoice\/cac:TaxTotal(\[\d+\])?$/.test(f.path));
  if (totals.length === 0) return writtenAt(d, target).xml;
  const rest = keep(structuredClone(d), ...unmapped.filter((f) => !totals.includes(f)));
  const xml = writtenAt(rest, target).xml;
  const at = xml.lastIndexOf("</cac:TaxTotal>") + "</cac:TaxTotal>".length;
  return xml.slice(0, at) + totals.map((f) => f.xml).join("") + xml.slice(at);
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
    const [report] = JSON.parse(run.stdout.toString()) as { result: ValidatorResult }[];
    // The rules that didn't run are kept: an O rule can't be absent because it was skipped.
    const failed = validatorFailures(report?.result).filter(
      (rule) => O_RULES.test(rule) || rule.includes(": "),
    );
    return [...new Set(failed)].sort();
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
    const xml = twinXml(build(true), target).replace(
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

  test("a kept TaxTotal holding an O subtotal, on a document at 10%: refused, its rows unchecked", () => {
    expectUnchecked((twin) =>
      keep(invoice([S10], [line("100.00")], totalsOf("100.00", "10.00", { lines: "100.00" })), {
        path: "/Invoice/cac:TaxTotal[2]",
        xml: taxTotal(twin, "0.00"),
      }),
    );
  });

  test("a printed O row and a kept TaxTotal with another O subtotal: refused, its rows unchecked", () => {
    expectUnchecked((twin) =>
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
      // A tax total kept at the other root has no place here, and is refused
      // as one with a breakdown anywhere: placed or not.
      expect(
        refusalsAt(
          keep(valid(), { path: "/CreditNote/cac:TaxTotal[2]", xml: taxTotal(false, "0.00") }),
          target,
        ),
      ).toEqual(UNMAPPED);
      // A subtotal or line tax total kept anywhere isn't a kind the library
      // checks: refused, placed or not.
      for (const [path, xml] of [
        ["/Invoice/cac:TaxTotal[3]/cac:TaxSubtotal[1]", subtotal(false, "0.00")],
        ["/Invoice/cac:InvoiceLine[5]/cac:TaxTotal", taxTotal(false, "0.00")],
      ] as const)
        expect(refusalsAt(keep(valid(), { path, xml }), target)).toEqual(UNMAPPED);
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
    // Its breakdown leaves the category rows unchecked.
    expect(refusalsAt(read, "pint-aunz@1.1.4").map(([rule]) => rule)).toContain("unmapped");
  });
});

describe("kept fragments are read where they are placed", () => {
  const atTen = () =>
    invoice([S10], [line("100.00")], totalsOf("100.00", "10.00", { lines: "100.00" }));
  const both = [
    ["aligned-ibrp-o-11-aunz", "invalid_value", ["/ext/org.peppol/unmapped/0", "/lines/0/tax"]],
    ["aligned-ibrp-o-12-aunz", "invalid_value", ["/ext/org.peppol/unmapped/0", "/lines/0/tax"]],
  ] as Finding[];

  test("an O tax total on a path with no index on its last step: o-11 and o-12", () => {
    // A subtotal kept in the output's tax total isn't a kind checked; with
    // no index it is read as at [1]: its row counts in ibr-co-14's sum, and
    // the line's S category still has no row (s-01).
    for (const target of TARGETS)
      expect(
        refusalsAt(
          keep(atTen(), {
            path: "/Invoice/cac:TaxTotal[1]/cac:TaxSubtotal",
            xml: subtotal(false, "0.00"),
          }),
          target,
        ),
      ).toEqual([
        ...UNMAPPED,
        ["aligned-ibrp-s-01-aunz", "missing_term", ["/lines/0/tax"]],
        ["ibr-co-14", "arithmetic", ["/totals/tax", "/taxes", "/ext/org.peppol/unmapped/0"]],
      ]);
    expectUnchecked((twin) =>
      keep(atTen(), { path: "/Invoice/cac:TaxTotal", xml: taxTotal(twin, "0.00") }),
    );
  });

  test("a second tax total with a breakdown and no O: refused, its rows unchecked", () => {
    const sTotal = taxTotal(true, "0.00").replace(
      /<cbc:ID>E<\/cbc:ID><cbc:Percent>0<\/cbc:Percent>/,
      "<cbc:ID>Z</cbc:ID><cbc:Percent>0</cbc:Percent>",
    );
    for (const target of TARGETS)
      expect(
        refusalsAt(
          keep(atTen(), { path: "/Invoice/cac:TaxTotal[2]", xml: sTotal }),
          target,
        ) as unknown[],
      ).toEqual(
        [
          // aligned-ibrp-021 is read on it too, and named in the kept pass's place.
          ["unmapped", "invalid_value", ["/ext/org.peppol/unmapped/0"]],
          // At 1.1.4 it is a second total in the document's currency, too.
          ["ibr-sr-65", "invalid_value", ["/ext/org.peppol/unmapped/0"]],
        ].slice(0, target === "pint-aunz@1.1.4" ? 2 : 1),
      );
    // One with no breakdown is no second breakdown, but with no tax currency
    // it fails aligned-ibrp-022 (and, at 1.1.4, is a second total in the
    // document's currency).
    const bare = `<cac:TaxTotal ${NS_DECL}><cbc:TaxAmount currencyID="AUD">0.00</cbc:TaxAmount></cac:TaxTotal>`;
    expect(
      refusalsAt(keep(atTen(), { path: "/Invoice/cac:TaxTotal[2]", xml: bare }), "pint-aunz@1.1.4"),
    ).toEqual([
      ["aligned-ibrp-022", "invalid_value", ["/ext/org.peppol/unmapped/0"]],
      ["ibr-sr-65", "invalid_value", ["/ext/org.peppol/unmapped/0"]],
    ]);
  });

  test("a second O category kept on a line's item: refused, as the validator fires o-01", () => {
    const kept = keep(atTen(), {
      path: "/Invoice/cac:InvoiceLine[1]/cac:Item[1]/cac:ClassifiedTaxCategory[2]",
      xml: category(false, "ClassifiedTaxCategory").replace(
        "<cac:ClassifiedTaxCategory>",
        `<cac:ClassifiedTaxCategory ${NS_DECL}>`,
      ),
    });
    for (const target of TARGETS) {
      // A GST category kept outside a root tax total isn't a kind checked.
      expect(refusalsAt(kept, target)).toEqual(UNMAPPED);
      if (!READY) continue;
      // Written with it, the validator fires o-01: it can't be written unchecked.
      const xml = writtenAt(atTen(), target).xml.replace(
        "</cac:ClassifiedTaxCategory>",
        `</cac:ClassifiedTaxCategory>${category(false, "ClassifiedTaxCategory")}`,
      );
      expect(firedORules(xml, target)).toEqual(["aligned-ibrp-o-01-aunz"]);
    }
  });

  test("the same from received UBL: toJson keeps the category, toUbl refuses it", () => {
    const xml = writtenAt(atTen(), "pint-aunz@1.1.4").xml.replace(
      "</cac:ClassifiedTaxCategory>",
      `</cac:ClassifiedTaxCategory>${category(false, "ClassifiedTaxCategory")}`,
    );
    const read = toJson(xml).document;
    expect((read.ext?.["org.peppol"]?.unmapped ?? []).map((f) => f.path)).toContain(
      "/Invoice/cac:InvoiceLine[1]/cac:Item[1]/cac:ClassifiedTaxCategory[2]",
    );
    expect(refusalsAt(read, "pint-aunz@1.1.4")).toEqual(UNMAPPED);
  });

  test("an O category kept on a line allowance: refused, as the validator fires o-01", () => {
    // A line allowance: written only for a line that has one.
    const withAllowance = () => {
      const d = atTen();
      (d.lines as Line[])[0] = {
        ...((d.lines as Line[])[0] as Line),
        quantity: "1",
        unit_price: "110.00",
        allowances_charges: [{ kind: "allowance", reason: "Discount", amount: "10.00" }],
      };
      return d;
    };
    const path = "/Invoice/cac:InvoiceLine[1]/cac:AllowanceCharge[1]/cac:TaxCategory";
    const xml = category(false).replace("<cac:TaxCategory>", `<cac:TaxCategory ${NS_DECL}>`);
    for (const target of TARGETS) {
      // The category rules are read on it there: o-01, as the validator fires below.
      expect(refusalsAt(keep(withAllowance(), { path, xml }), target)).toEqual([
        ["aligned-ibrp-o-01-aunz", "invalid_value", ["/ext/org.peppol/unmapped/0"]],
      ]);
      if (!READY) continue;
      const written = writtenAt(withAllowance(), target).xml;
      const end = written.indexOf("</cac:AllowanceCharge>", written.indexOf("<cac:InvoiceLine>"));
      const out = written.slice(0, end) + category(false) + written.slice(end);
      expect(firedORules(out, target)).toEqual(["aligned-ibrp-o-01-aunz"]);
    }
    // Refused whether it would be placed or not.
    expect(
      refusalsAt(
        keep(atTen(), { path: "/Invoice/cac:InvoiceLine[1]/cac:Nowhere[1]/cac:TaxCategory", xml }),
        "pint-aunz@1.1.4",
      ),
    ).toEqual(UNMAPPED);
  });

  test("a document allowance in O kept at the root: refused, as the validator fires o-01", () => {
    const ac =
      "<cac:AllowanceCharge><cbc:ChargeIndicator>false</cbc:ChargeIndicator>" +
      '<cbc:AllowanceChargeReason>Discount</cbc:AllowanceChargeReason><cbc:Amount currencyID="AUD">0.00</cbc:Amount>' +
      `${category(false)}</cac:AllowanceCharge>`;
    for (const target of TARGETS) {
      expect(
        refusalsAt(
          keep(atTen(), {
            path: "/Invoice/cac:AllowanceCharge[1]",
            xml: ac.replace("<cac:AllowanceCharge>", `<cac:AllowanceCharge ${NS_DECL}>`),
          }),
          target,
        ),
      ).toEqual([
        ...UNMAPPED,
        ["aligned-ibrp-o-01-aunz", "invalid_value", ["/ext/org.peppol/unmapped/0"]],
      ]);
      if (!READY) continue;
      const written = writtenAt(atTen(), target).xml;
      const at = written.indexOf("<cac:TaxTotal>");
      expect(firedORules(written.slice(0, at) + ac + written.slice(at), target)).toEqual([
        "aligned-ibrp-o-01-aunz",
      ]);
    }
  });
});

describe("rows for two O codes", () => {
  test("are one rate: merged into one O row, which the validator passes", () => {
    const O2: TaxCode = { id: "O2", category: "GST", rate: "out_of_scope" };
    for (const target of TARGETS) {
      const r = writtenAt(
        invoice(
          [outOf(false), O2],
          [line("50.00", nil("O")), line("20.00", nil("O2"))],
          totalsOf("70.00", "0.00", { lines: "70.00" }),
          [],
          [
            { code: "O", base: "50.00", amount: "0.00" },
            { code: "O2", base: "20.00", amount: "0.00" },
          ],
        ),
        target,
      );
      expect(r.xml.match(/<cac:TaxSubtotal>/g)?.length).toBe(1);
      expect(r.xml).toContain('<cbc:TaxableAmount currencyID="AUD">70.00</cbc:TaxableAmount>');
      if (READY) expect(firedORules(r.xml, target)).toEqual([]);
    }
  });
});
