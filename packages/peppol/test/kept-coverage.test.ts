// Which PINT A-NZ rules can fail on a kept fragment where its path places it
// (src/kept-fragments.ts), and the count rules toUbl evaluates on the written
// document (src/kept-counts.ts).
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { type CoveredRule, keptRules, reachingRules, uncheckedRules } from "../src/kept-fragments";
import { keptEvaluated } from "../src/kept-rules";
import { toJson } from "../src/to-json";
import { toUbl } from "../src/to-ubl";
import { VECTORS } from "./helpers";

const NS = [
  'xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2"',
  'xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2"',
].join(" ");
const T114 = "pint-aunz@1.1.4" as const;

describe("keptRules: the rules that reach a kept fragment at its place", () => {
  test("a price discount is reached by the allowance rules, and by aligned-ibrp-054", () => {
    const rules = keptRules(
      {
        path: "/Invoice/cac:InvoiceLine[1]/cac:Price[1]/cac:AllowanceCharge[1]",
        xml: `<cac:AllowanceCharge ${NS}><cbc:ChargeIndicator>false</cbc:ChargeIndicator><cbc:Amount currencyID="AUD">1.00</cbc:Amount><cbc:BaseAmount currencyID="AUD">10.00</cbc:BaseAmount></cac:AllowanceCharge>`,
      },
      T114,
    );
    expect(rules).toContain("aligned-ibrp-054");
    // Not the document-level amount rule kept off a price's allowance (aligned-ibrp-005 reads no price discount).
    expect(rules).not.toContain("aligned-ibrp-005");
  });

  test("a line note is reached by ibr-sr-34; a supplier trading name by ibr-099", () => {
    expect(
      keptRules({
        path: "/Invoice/cac:InvoiceLine[2]/cbc:Note[1]",
        xml: `<cbc:Note ${NS}>n</cbc:Note>`,
      }),
    ).toContain("ibr-sr-34");
    expect(
      keptRules({
        path: "/CreditNote/cac:CreditNoteLine[1]/cbc:Note[1]",
        xml: `<cbc:Note ${NS}>n</cbc:Note>`,
      }),
    ).toContain("ibr-sr-34");
    expect(
      keptRules({
        path: "/Invoice/cac:AccountingSupplierParty[1]/cac:Party[1]/cac:PartyName[1]",
        xml: `<cac:PartyName ${NS}><cbc:Name>Trading</cbc:Name></cac:PartyName>`,
      }),
    ).toContain("ibr-099");
  });

  test("a kept attribute is reached by the rules that read it", () => {
    const rules = keptRules({
      path: "/Invoice/cac:LegalMonetaryTotal[1]/cbc:PayableAmount[1]/@currencyID",
      xml: 'currencyID="AUD"',
    });
    expect(rules).toContain("ibr-126");
  });

  test("none for a fragment that isn't what its path names, or isn't well-formed", () => {
    expect(keptRules({ path: "/Invoice/cbc:Note[1]", xml: `<cbc:ID ${NS}>x</cbc:ID>` })).toEqual(
      [],
    );
    expect(keptRules({ path: "/Invoice/cbc:Note[1]", xml: "<unclosed>" })).toEqual([]);
  });

  test("every kept fragment of every vector is read without throwing, at both targets", () => {
    for (const name of [
      "allowances-charges",
      "delivery",
      "header-and-references",
      "lines-and-items",
      "lines-base-quantity",
      "parties",
      "payment",
      "credit-note-two-references",
      "special-characters",
      "wallet",
    ]) {
      const xml = readFileSync(new URL(`converter/out/${name}.xml`, VECTORS), "utf8");
      for (const fragment of toJson(xml).document.ext?.["org.peppol"]?.unmapped ?? [])
        for (const target of ["pint-aunz@1.1.3", "pint-aunz@1.1.4"] as const)
          expect(
            Array.isArray(uncheckedRules(fragment, target, keptEvaluated(fragment.path))),
          ).toBe(true);
    }
  });

  test("a type code kept is reached by a rule reading it as self::", () => {
    expect(
      keptRules({
        path: "/Invoice/cbc:InvoiceTypeCode[1]",
        xml: `<cbc:InvoiceTypeCode ${NS}>380</cbc:InvoiceTypeCode>`,
      }),
    ).toContain("ibr-cl-01");
  });

  test("forms no published rule uses yet: a name's start, and a path on past an attribute", () => {
    const rule = (context: string[][], reads: string[][]): CoveredRule => ({
      id: "x",
      targets: [T114],
      context,
      reads,
    });
    const note = {
      path: "/Invoice/cbc:TaxPointDate[1]",
      xml: `<cbc:TaxPointDate ${NS}>2026-01-01</cbc:TaxPointDate>`,
    };
    expect(reachingRules([rule([["//", "*{starts=Tax}"]], [])], note, T114)).toEqual(["x"]);
    expect(reachingRules([rule([["//", "*{starts=Due}"]], [])], note, T114)).toEqual([]);
    // A step after an attribute selects nothing.
    expect(
      reachingRules([rule([["/"]], [["/", "//", "cbc:TaxPointDate", "@a", "b"]])], note, T114),
    ).toEqual([]);
    // A self:: step keeps the node when it names it.
    expect(
      reachingRules(
        [rule([["/"]], [["/", "//", "cbc:TaxPointDate", "self::cbc:TaxPointDate"]])],
        note,
        T114,
      ),
    ).toEqual(["x"]);
  });

  test("uncheckedRules leaves out the rules evaluated there, and the count rules", () => {
    const note = {
      path: "/Invoice/cac:InvoiceLine[1]/cbc:Note[1]",
      xml: `<cbc:Note ${NS}>n</cbc:Note>`,
    };
    expect(uncheckedRules(note, T114, new Set())).not.toContain("ibr-sr-34");
    const all = keptRules(note, T114);
    expect(uncheckedRules(note, T114, new Set(all))).toEqual([]);
  });
});

describe("the count rules, on the written document", () => {
  test("a second line note kept beside the line's own is refused under ibr-sr-34", () => {
    const xml = readFileSync(
      new URL("converter/out/allowances-charges.xml", VECTORS),
      "utf8",
    ).replace(
      '<cbc:InvoicedQuantity unitCode="EA">2</cbc:InvoicedQuantity>',
      '<cbc:Note>a</cbc:Note><cbc:Note>b</cbc:Note><cbc:InvoicedQuantity unitCode="EA">2</cbc:InvoicedQuantity>',
    );
    const { document } = toJson(xml);
    const out = toUbl(document, { target: T114 });
    expect(out.ok ? [] : out.refusals.map((r) => r.rule)).toContain("ibr-sr-34");
  });
});
