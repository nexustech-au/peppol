/**
 * Kept fragments: a tax scheme other than GST spares a fragment the
 * unchecked-rule refusal only where toUbl refuses it for that scheme, and
 * the rules' reach is read in time that grows with the fragment and its
 * path, not faster.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { BookkeeDocument } from "../src/document";
import {
  type CoveredRule,
  elementMismatch,
  keptRules,
  keptUnchecked,
  reachingRules,
} from "../src/kept-fragments";
import { toUbl } from "../src/to-ubl";
import { parseXml } from "../src/xml/parse";
import { bestMs, growth, toJson, VECTORS } from "./helpers";

const NS =
  'xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2" ' +
  'xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2"';
const el = (name: string, inner: string) => `<${name} ${NS}>${inner}</${name}>`;
const TARGET = "pint-aunz@1.1.4" as const;
const vector = JSON.parse(
  readFileSync(new URL("converter/lines-and-items.json", VECTORS), "utf8"),
) as { document: BookkeeDocument };
const withKept = (unmapped: { path: string; xml: string }[]): BookkeeDocument => ({
  ...vector.document,
  ext: { "org.peppol": { unmapped } },
});

const scheme = (id: string) => `<cac:TaxScheme><cbc:ID>${id}</cbc:ID></cac:TaxScheme>`;
const party = (id: string) =>
  `<cac:PartyName><cbc:Name>Party</cbc:Name></cac:PartyName><cac:PartyTaxScheme><cbc:CompanyID>X1</cbc:CompanyID>${scheme(id)}</cac:PartyTaxScheme>`;
const category = (id: string) => `<cbc:ID>S</cbc:ID><cbc:Percent>10</cbc:Percent>${scheme(id)}`;
/** A whole third line of 5000.00, in the item category's scheme, with anything more after its net. */
const line = (id: string, more = "") =>
  el(
    "cac:InvoiceLine",
    `<cbc:ID>3</cbc:ID><cbc:InvoicedQuantity unitCode="EA">1</cbc:InvoicedQuantity><cbc:LineExtensionAmount currencyID="AUD">5000.00</cbc:LineExtensionAmount>${more}<cac:Item><cbc:Name>Kept</cbc:Name><cac:ClassifiedTaxCategory>${category(id)}</cac:ClassifiedTaxCategory></cac:Item><cac:Price><cbc:PriceAmount currencyID="AUD">5000.00</cbc:PriceAmount></cac:Price>`,
  );

describe("kept fragments: a tax scheme other than GST", () => {
  test("a party's VAT scheme inside a whole line kept leaves its rules checked: refused, not written unchecked", () => {
    const hidden = line("GST", `<cac:OriginatorParty>${party("VAT")}</cac:OriginatorParty>`);
    const result = toUbl(withKept([{ path: "/Invoice/cac:InvoiceLine[3]", xml: hidden }]), {
      target: TARGET,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.refusals.map((r) => [r.rule, r.pointers])).toEqual([
      ["unmapped", ["/ext/org.peppol/unmapped/0"]],
    ]);
    expect(result.refusals[0]?.message).toContain("ibr-co-10");
  });

  test("a party's VAT scheme anywhere toUbl doesn't refuse it leaves the same rules unchecked as GST would", () => {
    for (const [path, xml] of [
      [
        "/Invoice/cac:InvoiceLine[3]",
        line("GST", `<cac:OriginatorParty>${party("VAT")}</cac:OriginatorParty>`),
      ],
      [
        "/Invoice/cac:Delivery[1]",
        el(
          "cac:Delivery",
          `<cbc:ActualDeliveryDate>2026-01-01</cbc:ActualDeliveryDate><cac:DeliveryParty>${party("VAT")}</cac:DeliveryParty>`,
        ),
      ],
      [
        "/Invoice/cac:BillingReference[1]",
        el(
          "cac:BillingReference",
          `<cac:InvoiceDocumentReference><cbc:ID>INV-1</cbc:ID><cac:IssuerParty>${party("VAT")}</cac:IssuerParty></cac:InvoiceDocumentReference>`,
        ),
      ],
      [
        "/Invoice/cac:PaymentMeans[1]",
        el(
          "cac:PaymentMeans",
          `<cbc:PaymentMeansCode>1</cbc:PaymentMeansCode><cac:PaymentMandate><cac:PayerParty>${party("VAT")}</cac:PayerParty></cac:PaymentMandate>`,
        ),
      ],
    ] as const) {
      const asGst = { path, xml: xml.replaceAll(scheme("VAT"), scheme("GST")) };
      const unchecked = keptUnchecked({ path, xml }, TARGET);
      expect(unchecked.length).toBeGreaterThan(0);
      expect(unchecked).toEqual(keptUnchecked(asGst, TARGET));
      const result = toUbl(withKept([{ path, xml }]), { target: TARGET });
      expect(result.ok ? [] : result.refusals.map((r) => r.rule)).toEqual(["unmapped"]);
    }
  });

  test("where toUbl refuses the scheme, the fragment is refused for it alone", () => {
    for (const [path, xml, rule] of [
      ["/Invoice/cac:InvoiceLine[3]", line("VAT"), "aligned-ibrp-050-aunz"],
      [
        "/Invoice/cac:InvoiceLine[1]/cac:Item[1]/cac:ClassifiedTaxCategory[1]/cac:TaxScheme[2]",
        el("cac:TaxScheme", "<cbc:ID>VAT</cbc:ID>"),
        "aligned-ibrp-050-aunz",
      ],
      [
        "/Invoice/cac:InvoiceLine[1]/cac:Item[1]/cac:ClassifiedTaxCategory[2]",
        el("cac:ClassifiedTaxCategory", category("VAT")),
        "aligned-ibrp-059",
      ],
      [
        "/Invoice/cac:TaxTotal[1]/cac:TaxSubtotal[3]",
        el(
          "cac:TaxSubtotal",
          `<cbc:TaxableAmount currencyID="AUD">0.00</cbc:TaxableAmount><cbc:TaxAmount currencyID="AUD">0.00</cbc:TaxAmount><cac:TaxCategory>${category("VAT")}</cac:TaxCategory>`,
        ),
        "aligned-ibrp-047-aunz",
      ],
      [
        "/Invoice/cac:AllowanceCharge[1]",
        el(
          "cac:AllowanceCharge",
          `<cbc:ChargeIndicator>false</cbc:ChargeIndicator><cbc:AllowanceChargeReason>Reason</cbc:AllowanceChargeReason><cbc:Amount currencyID="AUD">1.00</cbc:Amount><cac:TaxCategory>${category("VAT")}</cac:TaxCategory>`,
        ),
        "aligned-ibrp-032-aunz",
      ],
    ] as const) {
      expect(keptUnchecked({ path, xml }, TARGET)).toEqual([]);
      const result = toUbl(withKept([{ path, xml }]), { target: TARGET });
      const rules = result.ok ? [] : result.refusals.map((r) => r.rule);
      expect(rules).toContain(rule);
      expect(rules).not.toContain("unmapped");
    }
  });

  test("toJson warns of a received line whose party has a VAT scheme: toUbl refuses it", () => {
    const written = toUbl(vector.document, { target: TARGET });
    if (!written.ok) throw new Error(JSON.stringify(written.refusals));
    const at = written.xml.indexOf("<cac:Item>");
    const xml = `${written.xml.slice(0, at)}<cac:OriginatorParty>${party("VAT")}</cac:OriginatorParty>${written.xml.slice(at)}`;
    const read = toJson(xml, { target: TARGET });
    expect(read.document.ext?.["org.peppol"]?.unmapped?.map((f) => f.path)).toEqual([
      "/Invoice/cac:InvoiceLine[1]/cac:OriginatorParty[1]",
    ]);
    expect(
      read.report.warnings.filter((w) => w.code === "W_UNMAPPED_REFUSED").map((w) => w.pointer),
    ).toEqual(["/ext/org.peppol/unmapped/0"]);
    expect(toUbl(read.document, { target: TARGET }).ok).toBe(false);
  });
});

describe("kept fragments: reads through any descendants", () => {
  const rule = (id: string, read: readonly string[]): CoveredRule => ({
    id,
    targets: [TARGET],
    context: [["ubl:Invoice"]],
    reads: [read],
  });
  const kept = { path: "/Invoice/cac:InvoiceLine[3]", xml: line("GST") };

  test("a read through // reaches a name below any of several elements, or any element below one", () => {
    expect(
      reachingRules(
        [
          rule("below several", ["cac:InvoiceLine", "*", "//", "cbc:PriceAmount"]),
          rule("any below", ["cac:InvoiceLine", "cac:Price", "//", "*{ends=Amount}"]),
          rule("nothing", ["cac:Delivery", "//", "cbc:PriceAmount"]),
          rule("nothing any", ["cac:Delivery", "//", "*"]),
        ],
        kept,
        TARGET,
      ),
    ).toEqual(["below several", "any below"]);
  });

  test("a context pattern of more than 30 steps is a RangeError", () => {
    const long: CoveredRule = { ...rule("long", ["cbc:ID"]), context: [Array(31).fill("*")] };
    expect(() => reachingRules([long], kept, TARGET)).toThrow(RangeError);
  });

  test("every rule's context pattern fits within 30 steps: a fragment only ibr-079 reaches is matched by them all", () => {
    // A rule's patterns are matched until one reaches the fragment. Here only
    // ibr-079 does, and its one pattern (any element) is matched, so every
    // context pattern of every rule at the target is: none can be a RangeError.
    const nowhere = {
      path: "/Invoice/Q{urn:example:x}y[1]",
      xml: '<y xmlns="urn:example:x">Kept</y>',
    };
    // The element its path names, so its rules are read, not passed over.
    expect(elementMismatch(nowhere)).toBe(false);
    for (const target of ["pint-aunz@1.1.3", "pint-aunz@1.1.4"] as const)
      expect(keptRules(nowhere, target)).toEqual(["ibr-079"]);
  });
});

describe("kept fragments: the rules' reach in time that grows with the input", () => {
  test("a path eight times as deep takes well under 32 times as long, not 64", () => {
    const note = el("cbc:Note", "Kept");
    const deep = new Map(
      [100, 800].map((n) => [
        n,
        withKept([{ path: `/Invoice${"/x".repeat(n)}/cbc:Note[1]`, xml: note }]),
      ]),
    );
    const result = toUbl(deep.get(800) as BookkeeDocument, { target: TARGET });
    expect(result.ok && result.report.warnings.map((w) => w.code)).toEqual([
      "W_UNMAPPED_NOT_PLACED",
    ]);
    const write = (n: number) => toUbl(deep.get(n) as BookkeeDocument, { target: TARGET });
    // A loose limit at the large size: it takes 1.3 ms quiet and 2 ms at a
    // load of 5 here, and went past 20 ms on a busy 4-core machine. First, so
    // the matching before (17 s here) fails it without the slower ratio's
    // runs; the ratio below is what holds the growth.
    expect(bestMs(() => write(800))).toBeLessThan(250);
    // Four writes a run, so the small size takes a few ms, well above the
    // timer's noise. Matching each pattern up every node's ancestors took
    // 64 times: 0.27 s, then 17 s.
    const fourTimes = (n: number) => {
      for (let k = 0; k < 4; k++) write(n);
    };
    expect(growth(fourTimes, 100)).toBeLessThan(32);
  }, 120_000);

  test("a received element of 16,000 children is read in time near its parse, and eight times 2,000 in under 32 times", () => {
    const written = toUbl(vector.document, { target: TARGET });
    if (!written.ok) throw new Error(JSON.stringify(written.refusals));
    const at = written.xml.indexOf("</cac:Item>");
    const wide = new Map(
      [2000, 16000].map((n) => {
        const groups = "<cac:ItemPropertyGroup><cbc:ID>G</cbc:ID></cac:ItemPropertyGroup>".repeat(
          n,
        );
        return [
          n,
          `${written.xml.slice(0, at)}<cac:AdditionalItemProperty><cbc:Name>N</cbc:Name><cbc:Value>V</cbc:Value>${groups}</cac:AdditionalItemProperty>${written.xml.slice(at)}`,
        ];
      }),
    );
    const big = wide.get(16000) as string;
    expect(big.length).toBeGreaterThan(1_000_000);
    expect(toJson(big).document.ext?.["org.peppol"]?.unmapped).toHaveLength(1);
    expect(growth((n) => toJson(wide.get(n) as string), 2000)).toBeLessThan(32);
    // Reading the rules' reach once a node, not once a node, rule and step: about
    // 20 times the parse, where it took 560 (12 s), which grows linearly too.
    expect(bestMs(() => toJson(big)) / bestMs(() => parseXml(big))).toBeLessThan(150);
  }, 120_000);
});
