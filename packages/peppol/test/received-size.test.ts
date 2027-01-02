/**
 * A received document is read, and written back, in time linear in its size:
 * the shapes below each held a search of the document, or of a list, at each
 * of their items, which made the time quadratic in the items. Each is held
 * two ways: the growth from n to 8 or 16 times n, well under the square, and
 * a wall limit at the large size, well above what it takes, which a cost per
 * item many times the present one still fails.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { BookkeeDocument } from "../src/document";
import { categoryFailuresLeavingIn } from "../src/kept-categories";
import { toUbl } from "../src/to-ubl";
import { parseXml } from "../src/xml/parse";
import { NS, type XmlElement } from "../src/xml/tree";
import { bestMs, growth, toJson, VECTORS } from "./helpers";

const out = (name: string) => readFileSync(new URL(`converter/out/${name}.xml`, VECTORS), "utf8");
const MULTI = out("multi-rate");
const AC = out("allowances-charges");
const PAYMENT = out("payment");
const times = (n: number, xml: string) => xml.repeat(n);
const row = (percent: string) =>
  `<cac:TaxSubtotal><cbc:TaxableAmount currencyID="AUD">0.00</cbc:TaxableAmount><cbc:TaxAmount currencyID="AUD">0.00</cbc:TaxAmount><cac:TaxCategory><cbc:ID>S</cbc:ID><cbc:Percent>${percent}</cbc:Percent><cac:TaxScheme><cbc:ID>GST</cbc:ID></cac:TaxScheme></cac:TaxCategory></cac:TaxSubtotal>`;
const beforeTotals = (xml: string, more: string) =>
  xml.replace("<cac:LegalMonetaryTotal>", `${more}<cac:LegalMonetaryTotal>`);

const elementsOf = (el: XmlElement): XmlElement[] =>
  el.children.flatMap((c) => (c.kind === "element" ? [c, ...elementsOf(c)] : []));
/** The allowances and charges in prices. */
const priceDiscounts = (root: XmlElement) =>
  elementsOf(root)
    .filter((p) => p.ns === NS.cac && p.local === "Price")
    .flatMap((p) =>
      p.children.filter(
        (c): c is XmlElement =>
          c.kind === "element" && c.ns === NS.cac && c.local === "AllowanceCharge",
      ),
    );

/** The document toJson reads from each size, read once, for toUbl to be timed alone. */
const readAt = (sizes: readonly number[], make: (n: number) => string) =>
  new Map(sizes.map((n) => [n, toJson(make(n)).document as BookkeeDocument]));

describe("a received document is read and written in time linear in its size", () => {
  test("kept tax totals: each kept tax amount is checked against the root's, read once", () => {
    // 1,000 to 16,000: about 16 times the time; the search it replaced, over 100.
    const docs = readAt([1000, 16_000], (n) =>
      beforeTotals(
        MULTI,
        times(
          n,
          '<cac:TaxTotal><cbc:TaxAmount currencyID="NZD">0.00</cbc:TaxAmount></cac:TaxTotal>',
        ),
      ),
    );
    expect(docs.get(16_000)?.ext?.["org.peppol"]?.unmapped).toHaveLength(16_000);
    const run = (n: number) => toUbl(docs.get(n) as BookkeeDocument);
    expect(growth(run, 1000, 16)).toBeLessThan(48);
    // 16,000 in about 0.8 s, about 4 s on a busy 4-core machine: held under 60 s.
    expect(bestMs(() => run(16_000))).toBeLessThan(60_000);
  }, 120_000);

  test("lines each at their own tax code: each code, row and item looked up, not searched for", () => {
    const line = /<cac:InvoiceLine>[\s\S]*?<\/cac:InvoiceLine>/.exec(AC)?.[0] as string;
    const at = (i: number) => String(20 + (i + 1) / 1000);
    const make = (n: number) =>
      AC.slice(0, AC.indexOf("<cac:TaxTotal>")) +
      `<cac:TaxTotal><cbc:TaxAmount currencyID="AUD">0.00</cbc:TaxAmount>${Array.from({ length: n }, (_, i) => row(at(i))).join("")}</cac:TaxTotal>` +
      AC.slice(AC.indexOf("<cac:LegalMonetaryTotal>"), AC.indexOf("<cac:InvoiceLine>")) +
      Array.from({ length: n }, (_, i) =>
        line.replace(/<cbc:Percent>[^<]*<\/cbc:Percent>/, `<cbc:Percent>${at(i)}</cbc:Percent>`),
      ).join("") +
      AC.slice(AC.lastIndexOf("</cac:InvoiceLine>") + "</cac:InvoiceLine>".length);
    const xml = new Map([1000, 8000].map((n) => [n, make(n)]));
    // A code for each line, and one for the document allowance.
    expect(toJson(xml.get(1000) as string).document.tax_codes).toHaveLength(1001);
    // 1,000 in about 50 ms, about 0.25 s on a busy 4-core machine: held under 4 s.
    expect(bestMs(() => toJson(xml.get(1000) as string))).toBeLessThan(4000);
    // 8 times the lines and codes: about 7 times the time.
    expect(growth((n) => toJson(xml.get(n) as string), 1000)).toBeLessThan(24);
    // 8,000 in about 0.5 s, about 2.5 s on a busy 4-core machine: held under 35 s.
    expect(bestMs(() => toJson(xml.get(8000) as string))).toBeLessThan(35_000);
  }, 120_000);

  test("kept siblings: each one's path counts its siblings once, not again for each", () => {
    const property = (k: number) =>
      `<cac:AdditionalItemProperty><cbc:Name>P${k}</cbc:Name><cbc:Value>V${k}</cbc:Value></cac:AdditionalItemProperty>`;
    const make = (n: number) =>
      MULTI.replace(
        "</cac:Item>",
        `${Array.from({ length: n }, (_, k) => property(k)).join("")}</cac:Item>`,
      );
    const xml = new Map([8000, 64_000].map((n) => [n, make(n)]));
    expect(toJson(xml.get(8000) as string).document.ext?.["org.peppol"]?.unmapped).toHaveLength(
      8000,
    );
    // 8 times the siblings: about 6 times the time; counting each one's
    // siblings again took about 40.
    expect(growth((n) => toJson(xml.get(n) as string), 8000)).toBeLessThan(24);
    // 64,000 in about 2 s, about 10 s on a busy 4-core machine: held under 160 s.
    expect(bestMs(() => toJson(xml.get(64_000) as string))).toBeLessThan(160_000);
  }, 600_000);

  test("tax currency codes past the first, kept beside tax totals: read and refused in linear time", () => {
    const docs = readAt([250, 2000], (n) =>
      beforeTotals(
        MULTI.replace(
          "<cbc:DocumentCurrencyCode>",
          `${times(n, "<cbc:TaxCurrencyCode>NZD</cbc:TaxCurrencyCode>")}<cbc:DocumentCurrencyCode>`,
        ),
        times(
          n,
          '<cac:TaxTotal><cbc:TaxAmount currencyID="EUR">1.00</cbc:TaxAmount></cac:TaxTotal>',
        ),
      ),
    );
    // The first code is read into tax_currency: the others and the totals are kept.
    expect(docs.get(2000)?.ext?.["org.peppol"]?.unmapped).toHaveLength(3999);
    const run = (n: number) => toUbl(docs.get(n) as BookkeeDocument);
    // 250 in about 20 ms, about 0.1 s on a busy 4-core machine: held under 1.5 s.
    expect(bestMs(() => run(250))).toBeLessThan(1500);
    // 8 times the codes and totals: about 6 times the time.
    expect(growth(run, 250)).toBeLessThan(24);
    // 2,000 in about 0.16 s, about 0.8 s on a busy 4-core machine: held under 12 s.
    expect(bestMs(() => run(2000))).toBeLessThan(12_000);
  }, 120_000);

  test("tax currency codes past the first, kept beside one kept total of many amounts: refused in linear time", () => {
    // One kept total, so the amounts cost little each but the search's:
    // n codes and 4n amounts.
    const docs = readAt([1000, 8000], (n) =>
      beforeTotals(
        MULTI.replace(
          "<cbc:DocumentCurrencyCode>",
          `${times(n, "<cbc:TaxCurrencyCode>NZD</cbc:TaxCurrencyCode>")}<cbc:DocumentCurrencyCode>`,
        ),
        `<cac:TaxTotal>${times(4 * n, '<cbc:TaxAmount currencyID="EUR">1.00</cbc:TaxAmount>')}</cac:TaxTotal>`,
      ),
    );
    const run = (n: number) => toUbl(docs.get(n) as BookkeeDocument);
    const refused = run(1000);
    // The first code is tax_currency's. Refused for the schema: the kept
    // codes after it, together (it allows one), and the kept total's second
    // amounts.
    expect(
      refused.ok ? [] : refused.refusals.map((r) => [r.rule, r.pointers.length, r.message]),
    ).toEqual([
      [
        "unmapped",
        1,
        "The kept fragment at /Invoice/cac:TaxTotal[2] isn't what the UBL 2.1 schema allows: cac:TaxTotal/cbc:TaxAmount: at most 1",
      ],
      ["unmapped", 999, "A kept tax currency code is a second one: the UBL schema allows one"],
    ]);
    // 8 times the codes and amounts: about 8 times the time; searching the
    // amounts at each code, about 45.
    expect(growth(run, 1000)).toBeLessThan(18);
    // 8,000 in about 0.7 s, about 3.5 s on a busy 4-core machine: held under 50 s; the growth
    // is what tells the search.
    expect(bestMs(() => run(8000))).toBeLessThan(50_000);
  }, 180_000);

  test("breakdown rows each at their own percent: each new tax code's id looked up, not searched for", () => {
    const row = (i: number) =>
      `<cac:TaxSubtotal><cbc:TaxableAmount currencyID="AUD">0.00</cbc:TaxableAmount><cbc:TaxAmount currencyID="AUD">0.00</cbc:TaxAmount><cac:TaxCategory><cbc:ID>S</cbc:ID><cbc:Percent>${20 + (i + 1) / 100_000}</cbc:Percent><cac:TaxScheme><cbc:ID>GST</cbc:ID></cac:TaxScheme></cac:TaxCategory></cac:TaxSubtotal>`;
    // 28,000 rows of 8 elements each: within the parser's 250,000.
    const make = (n: number) =>
      MULTI.replace(
        "</cac:TaxTotal>",
        `${Array.from({ length: n }, (_, i) => row(i)).join("")}</cac:TaxTotal>`,
      );
    const xml = new Map([1750, 28_000].map((n) => [n, make(n)]));
    // A code for each row, and the example's own three.
    expect(toJson(xml.get(1750) as string).document.tax_codes).toHaveLength(1753);
    // 16 times the rows and codes: about 19 times the time; searching the
    // codes for each new id, about 60.
    expect(growth((n) => toJson(xml.get(n) as string), 1750, 16)).toBeLessThan(32);
    // 28,000 in about 0.65 s, about 3.3 s on a busy 4-core machine: held under 50 s; the
    // growth is what tells the search.
    expect(bestMs(() => toJson(xml.get(28_000) as string))).toBeLessThan(50_000);
  }, 180_000);

  const discount =
    '<cac:AllowanceCharge><cbc:ChargeIndicator>false</cbc:ChargeIndicator><cbc:Amount currencyID="AUD">0.00</cbc:Amount><cac:TaxCategory><cbc:ID>S</cbc:ID><cbc:Percent>0</cbc:Percent><cac:TaxScheme><cbc:ID>GST</cbc:ID></cac:TaxScheme></cac:TaxCategory></cac:AllowanceCharge>';
  const discounts = (n: number) =>
    MULTI.replace(/<\/cbc:PriceAmount>/, (m) => `${m}${times(n, discount)}`);

  test("kept price discounts that fail a category rule: read and written back in linear time", () => {
    const xml = new Map([3500, 28_000].map((n) => [n, discounts(n)]));
    expect((xml.get(28_000) as string).length).toBeLessThan(10 * 1024 * 1024);
    const run = (n: number) => toUbl(toJson(xml.get(n) as string).document as BookkeeDocument);
    const refused = run(3500);
    expect(refused.ok ? [] : refused.refusals.map((r) => r.rule)).toContain(
      "aligned-ibrp-s-06-aunz",
    );
    // 8 times the discounts: about 8 times the time; with a copy of the
    // others made for each, about 11.
    expect(growth(run, 3500)).toBeLessThan(24);
    // 28,000 in about 5 s, about 24 s on a busy 4-core machine: held under 360 s.
    expect(bestMs(() => run(28_000))).toBeLessThan(360_000);
  }, 900_000);

  test("kept price discounts: each read alone with the others left out, not a copy of them made for each", () => {
    // The reading itself, apart from the rest of the conversion it is within.
    const read = (n: number) => {
      const root = parseXml(discounts(n));
      return { root, kept: priceDiscounts(root) };
    };
    const at = new Map([3500, 28_000].map((n) => [n, read(n)]));
    expect(at.get(28_000)?.kept).toHaveLength(28_000);
    const run = (n: number) => {
      const { root, kept } = at.get(n) as ReturnType<typeof read>;
      const leavingIn = categoryFailuresLeavingIn(root, kept);
      for (const el of kept) leavingIn(el);
    };
    // 8 times the discounts: about 8 times the time (15 with every core
    // busy); a copy for each, about 50.
    expect(growth(run, 3500)).toBeLessThan(24);
    // 28,000 in about 0.15 s, about 0.75 s on a busy 4-core machine: held under 11 s; the
    // growth is what tells a copy for each.
    expect(bestMs(() => run(28_000))).toBeLessThan(11_000);
  }, 120_000);

  test("a kept payee's legal registrations: the fragment's read once, not once for each", () => {
    const docs = readAt([1000, 16_000], (n) =>
      PAYMENT.replace(
        "<cac:AccountingCustomerParty>",
        `<cac:PayeeParty><cac:PartyName><cbc:Name>Payee</cbc:Name></cac:PartyName><cac:PartyLegalEntity>${times(n, '<cbc:CompanyID schemeID="ZZZ">X</cbc:CompanyID>')}</cac:PartyLegalEntity></cac:PayeeParty><cac:AccountingCustomerParty>`,
      ),
    );
    const run = (n: number) => toUbl(docs.get(n) as BookkeeDocument);
    // 16 times the registrations: about 7 times the time; the search, 90.
    expect(growth(run, 1000, 16)).toBeLessThan(48);
    // 16,000 in about 0.14 s, about 0.7 s on a busy 4-core machine: held under 10 s.
    expect(bestMs(() => run(16_000))).toBeLessThan(10_000);
  }, 120_000);
});
