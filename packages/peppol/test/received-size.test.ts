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
import { toUbl } from "../src/to-ubl";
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
    // 16,000 in about 0.8 s: held under 10 s.
    expect(bestMs(() => run(16_000))).toBeLessThan(10_000);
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
    // 1,000 in about 75 ms, held under 1 s, first: the searches took 3 s.
    expect(bestMs(() => toJson(xml.get(1000) as string))).toBeLessThan(1000);
    // 8 times the lines and codes: about 7 times the time.
    expect(growth((n) => toJson(xml.get(n) as string), 1000)).toBeLessThan(24);
    // 8,000 in about 0.5 s: held under 8 s.
    expect(bestMs(() => toJson(xml.get(8000) as string))).toBeLessThan(8000);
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
    // 64,000 in about 2 s: held under 20 s.
    expect(bestMs(() => toJson(xml.get(64_000) as string))).toBeLessThan(20_000);
  }, 180_000);

  test("kept tax currency codes beside tax totals: each code's currency looked up, its finding named once", () => {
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
    expect(docs.get(2000)?.ext?.["org.peppol"]?.unmapped).toHaveLength(4000);
    const run = (n: number) => toUbl(docs.get(n) as BookkeeDocument);
    // 250 in about 35 ms, held under 0.5 s, first: the searches took 86 ms, and
    // 2.8 s at 1,000.
    expect(bestMs(() => run(250))).toBeLessThan(500);
    // 8 times the codes and totals: about 6 times the time.
    expect(growth(run, 250)).toBeLessThan(24);
    // 2,000 in about 0.2 s: held under 3 s.
    expect(bestMs(() => run(2000))).toBeLessThan(3000);
  }, 120_000);

  test("kept price discounts that fail a category rule: each read alone without the document read again", () => {
    const discount =
      '<cac:AllowanceCharge><cbc:ChargeIndicator>false</cbc:ChargeIndicator><cbc:Amount currencyID="AUD">0.00</cbc:Amount><cac:TaxCategory><cbc:ID>S</cbc:ID><cbc:Percent>0</cbc:Percent><cac:TaxScheme><cbc:ID>GST</cbc:ID></cac:TaxScheme></cac:TaxCategory></cac:AllowanceCharge>';
    const docs = readAt([1000, 16_000], (n) =>
      MULTI.replace(/<\/cbc:PriceAmount>/, (m) => `${m}${times(n, discount)}`),
    );
    const run = (n: number) => toUbl(docs.get(n) as BookkeeDocument);
    const refused = run(1000);
    expect(refused.ok ? [] : refused.refusals.map((r) => r.rule)).toContain(
      "aligned-ibrp-s-06-aunz",
    );
    // 16 times the discounts: about 18 times the time; reading the document
    // again for each, about 60.
    expect(growth(run, 1000, 16)).toBeLessThan(36);
    // 16,000 in about 2 s: held under 20 s.
    expect(bestMs(() => run(16_000))).toBeLessThan(20_000);
  }, 180_000);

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
    // 16,000 in about 0.15 s: held under 2 s.
    expect(bestMs(() => run(16_000))).toBeLessThan(2000);
  }, 120_000);
});
