/**
 * The kept fragments the library writes: those where every PINT A-NZ rule
 * that can fail on them is evaluated, and the rules left unchecked on any
 * other, which toUbl refuses it for. The official examples' kept fragments
 * all leave none.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { BookkeeDocument } from "../src/document";
import { elementMismatch, keptUnchecked } from "../src/kept-fragments";
import { toUbl } from "../src/to-ubl";
import { growth, HAVE_ARTEFACTS, toJson, VECTORS } from "./helpers";

const REPO = new URL("../../../", import.meta.url).pathname;
const NS =
  'xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2" ' +
  'xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2"';
const el = (name: string, inner: string, attrs = "") => `<${name} ${NS}${attrs}>${inner}</${name}>`;
const TARGETS = ["pint-aunz@1.1.3", "pint-aunz@1.1.4"] as const;

describe("kept fragments", () => {
  test.if(HAVE_ARTEFACTS)(
    "every official example's kept fragment leaves no rule unchecked, at its target",
    () => {
      const flagged: [string, string[]][] = [];
      let kept = 0;
      for (const target of TARGETS)
        for (const kind of ["trn-invoice", "trn-creditnote"]) {
          const dir = join(REPO, "artefacts/cache", target, kind, "example");
          for (const name of readdirSync(dir))
            for (const f of toJson(readFileSync(join(dir, name)), { target }).document.ext?.[
              "org.peppol"
            ]?.unmapped ?? []) {
              kept++;
              const unchecked = keptUnchecked(f, target);
              if (unchecked.length > 0 || elementMismatch(f)) flagged.push([f.path, unchecked]);
            }
        }
      // A floor, so the test reads fragments at all (a trading name is read, not kept).
      expect(kept).toBeGreaterThan(350);
      expect(flagged).toEqual([]);
    },
  );

  test("the places checked leave nothing unchecked, at either target", () => {
    const cases: [string, string][] = [
      ["/Invoice/cbc:TaxCurrencyCode[1]", el("cbc:TaxCurrencyCode", "NZD")],
      ["/Invoice/cbc:TaxCurrencyCode[2]", el("cbc:TaxCurrencyCode", "NZD")],
      ["/Invoice/cac:InvoicePeriod[1]/cbc:DescriptionCode[1]", el("cbc:DescriptionCode", "432")],
      [
        "/CreditNote/cac:CreditNoteLine[2]/cac:Item[1]/cac:CommodityClassification[1]",
        el(
          "cac:CommodityClassification",
          '<cbc:ItemClassificationCode listID="SRV">1</cbc:ItemClassificationCode>',
        ),
      ],
      [
        "/Invoice/cac:InvoiceLine[1]/cac:DocumentReference",
        el(
          "cac:DocumentReference",
          "<cbc:ID>1</cbc:ID><cbc:DocumentTypeCode>130</cbc:DocumentTypeCode>",
        ),
      ],
      [
        "/Invoice/cac:PayeeParty[1]",
        el(
          "cac:PayeeParty",
          '<cac:PartyIdentification><cbc:ID schemeID="SEPA">1</cbc:ID></cac:PartyIdentification>',
        ),
      ],
      [
        "/Invoice/cac:TaxRepresentativeParty[1]",
        el(
          "cac:TaxRepresentativeParty",
          "<cac:PostalAddress><cac:Country><cbc:IdentificationCode>NZ</cbc:IdentificationCode></cac:Country></cac:PostalAddress>",
        ),
      ],
      [
        "/Invoice/cac:AdditionalDocumentReference[3]",
        el(
          "cac:AdditionalDocumentReference",
          '<cbc:ID>1</cbc:ID><cac:Attachment><cbc:EmbeddedDocumentBinaryObject mimeCode="text/csv" filename="a.csv">YQ==</cbc:EmbeddedDocumentBinaryObject></cac:Attachment>',
        ),
      ],
      [
        "/Invoice/cac:InvoiceLine[1]/cac:Price[1]/cac:AllowanceCharge[1]",
        el(
          "cac:AllowanceCharge",
          '<cbc:ChargeIndicator>false</cbc:ChargeIndicator><cbc:Amount currencyID="AUD">1</cbc:Amount>',
        ),
      ],
      // Read by the amount and date checks wherever they are.
      ["/Invoice/cbc:TaxPointDate[1]", el("cbc:TaxPointDate", "2026-01-01")],
      [
        "/Invoice/cac:PrepaidPayment[1]",
        el("cac:PrepaidPayment", '<cbc:PaidAmount currencyID="AUD">1.00</cbc:PaidAmount>'),
      ],
      [
        "/Invoice/cac:InvoiceLine[1]/cac:TaxTotal[1]",
        el("cac:TaxTotal", '<cbc:TaxAmount currencyID="AUD">1.00</cbc:TaxAmount>'),
      ],
      // A code no rule reads there.
      ["/Invoice/cac:Delivery[1]/cbc:DescriptionCode", el("cbc:DescriptionCode", "432")],
    ];
    for (const [path, xml] of cases)
      for (const target of TARGETS)
        expect([path, target, keptUnchecked({ path, xml }, target)]).toEqual([path, target, []]);
  });

  test("any other fragment: the rules left unchecked on it", () => {
    const unchecked = (path: string, xml: string) => keptUnchecked({ path, xml });
    // A whole allowance on the document: its own rules and the categories' rows.
    const allowance = unchecked(
      "/Invoice/cac:AllowanceCharge[2]",
      el("cac:AllowanceCharge", '<cbc:Amount currencyID="AUD">1</cbc:Amount>'),
    );
    expect(allowance).toEqual(expect.arrayContaining(["ibr-031", "aligned-ibrp-s-08-aunz"]));
    // A second GST category on an item, a second start date, a second buyer reference.
    expect(
      unchecked(
        "/Invoice/cac:InvoiceLine[1]/cac:Item[1]/cac:ClassifiedTaxCategory[2]",
        el(
          "cac:ClassifiedTaxCategory",
          "<cbc:ID>S</cbc:ID><cac:TaxScheme><cbc:ID>GST</cbc:ID></cac:TaxScheme>",
        ),
      ),
    ).toContain("aligned-ibrp-s-05-aunz");
    expect(
      unchecked(
        "/Invoice/cac:InvoicePeriod[1]/cbc:StartDate[2]",
        el("cbc:StartDate", "2026-01-01"),
      ),
    ).toEqual(["ibr-029"]);
    expect(unchecked("/Invoice/cbc:BuyerReference[2]", el("cbc:BuyerReference", "x"))).toEqual([
      "aligned-ibrp-003",
    ]);
    // A second tax total: with no breakdown, none; with one, the category rows' rules.
    expect(
      unchecked(
        "/Invoice/cac:TaxTotal[2]",
        el("cac:TaxTotal", '<cbc:TaxAmount currencyID="NZD">1</cbc:TaxAmount>'),
      ),
    ).toEqual([]);
    expect(
      unchecked(
        "/Invoice/cac:TaxTotal[2]",
        el(
          "cac:TaxTotal",
          '<cbc:TaxAmount currencyID="NZD">1</cbc:TaxAmount><cac:TaxSubtotal><cbc:TaxableAmount currencyID="NZD">10</cbc:TaxableAmount><cbc:TaxAmount currencyID="NZD">1</cbc:TaxAmount><cac:TaxCategory><cbc:ID>S</cbc:ID><cbc:Percent>10</cbc:Percent><cac:TaxScheme><cbc:ID>GST</cbc:ID></cac:TaxScheme></cac:TaxCategory></cac:TaxSubtotal>',
        ),
      ),
    ).toContain("aligned-ibrp-s-08-aunz");
    // A rule that exists at one target only is unchecked there only.
    const scheme =
      "/Invoice/cac:AccountingSupplierParty[1]/cac:Party[1]/cac:PartyIdentification[1]/cbc:ID[1]/@schemeID";
    expect(keptUnchecked({ path: scheme, xml: 'schemeID="0151"' }, "pint-aunz@1.1.4")).toContain(
      "ibr-sr-69",
    );
    expect(
      keptUnchecked({ path: scheme, xml: 'schemeID="0151"' }, "pint-aunz@1.1.3"),
    ).not.toContain("ibr-sr-69");
  });

  test("none for a tax scheme other than GST, which toUbl refuses as such", () => {
    const wet = el(
      "cac:ClassifiedTaxCategory",
      "<cbc:ID>S</cbc:ID><cac:TaxScheme><cbc:ID>WET</cbc:ID></cac:TaxScheme>",
    );
    expect(
      keptUnchecked({
        path: "/Invoice/cac:InvoiceLine[1]/cac:Item[1]/cac:ClassifiedTaxCategory[2]",
        xml: wet,
      }),
    ).toEqual([]);
    expect(
      keptUnchecked({ path: "/Invoice/cac:Foo", xml: el("cac:Foo", "<cac:TaxScheme/>") }),
    ).toEqual([]);
  });

  test("an element other than its path names is a mismatch, and leaves nothing to name", () => {
    const subtotal = el("cac:TaxSubtotal", '<cbc:TaxAmount currencyID="AUD">1</cbc:TaxAmount>');
    for (const path of ["/Invoice/cac:TaxTotal[2]", "/CreditNote/cac:TaxTotal"]) {
      expect(elementMismatch({ path, xml: subtotal })).toBe(true);
      expect(keptUnchecked({ path, xml: subtotal })).toEqual([]);
    }
    expect(
      elementMismatch({ path: "/Invoice/cac:TaxTotal[1]/cac:TaxSubtotal[3]", xml: subtotal }),
    ).toBe(false);
    const at =
      "/Invoice/cac:AccountingSupplierParty[1]/cac:Party[1]/cac:PartyIdentification[1]/cbc:ID[1]";
    expect(elementMismatch({ path: `${at}/@schemeID`, xml: 'schemeID=""' })).toBe(false);
    // Not well-formed, or not a fragment at all: placing it warns, nothing here.
    for (const f of [
      { path: "/Invoice/cbc:Note", xml: "<cbc:Note>" },
      { path: 1, xml: "x" },
      undefined,
    ] as unknown as { path: string; xml: string }[]) {
      expect(elementMismatch(f)).toBe(false);
      expect(keptUnchecked(f)).toEqual([]);
    }
  });

  test("thousands of kept fragments of one kind are read and written in time linear in their number", () => {
    // Each rule's reach is read once per shape of fragment, and each parent's count once.
    const vector = JSON.parse(readFileSync(new URL("converter/multi-rate.json", VECTORS), "utf8"));
    const written = toUbl(vector.document, { target: "pint-aunz@1.1.4" });
    if (!written.ok) throw new Error(JSON.stringify(written.refusals));
    const withProperties = (n: number) => {
      const properties = Array.from(
        { length: n },
        (_, k) =>
          `<cac:AdditionalItemProperty><cbc:Name>P${k}</cbc:Name><cbc:Value>V${k}</cbc:Value></cac:AdditionalItemProperty>`,
      ).join("");
      const at = written.xml.indexOf("</cac:Item>");
      return written.xml.slice(0, at) + properties + written.xml.slice(at);
    };
    const xml = new Map([1000, 8000].map((n) => [n, withProperties(n)]));
    const read = new Map([1000, 8000].map((n) => [n, toJson(xml.get(n) as string).document]));
    expect(read.get(8000)?.ext?.["org.peppol"]?.unmapped).toHaveLength(8000);
    expect(toUbl(read.get(8000) as BookkeeDocument).ok).toBe(true);
    // 8 times the fragments: about 12 times the time to read and 7 to write,
    // where anything quadratic would take 64.
    expect(growth((n) => toJson(xml.get(n) as string), 1000)).toBeLessThan(32);
    expect(growth((n) => toUbl(read.get(n) as BookkeeDocument), 1000)).toBeLessThan(32);
    // And 8,000 read in about 0.3 s and written in about 0.5 s, about 2.5 s
    // on a busy 4-core machine: each held under 40 s. (The growth is what tells a cost per
    // fragment like reading each rule's reach afresh, which took 26 s to read
    // 8,000 and 61 s to write them.)
    for (const run of [
      () => toJson(xml.get(8000) as string),
      () => toUbl(read.get(8000) as BookkeeDocument),
    ]) {
      const start = performance.now();
      run();
      expect(performance.now() - start).toBeLessThan(40_000);
    }
  }, 180_000);
});
