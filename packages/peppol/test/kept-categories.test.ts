/**
 * Each kept fragment's GST category rules, read without the rest of the
 * document read again, are the rules the document fails with every other kept
 * fragment left out: on random documents heavy in allowances, charges, price
 * discounts and GST rows, with random kept sets drawn from their categories,
 * allowances and charges and the parts of each category.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  CATEGORY_RULES,
  categoryFailures,
  categoryFailuresLeavingIn,
} from "../src/kept-categories";
import { parseXml } from "../src/xml/parse";
import { NS, type XmlElement } from "../src/xml/tree";
import { VECTORS } from "./helpers";

// mulberry32, as in refusal-index.test.ts.
let seed = 7;
const random = (n: number) => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * n);
};
const pick = <T>(list: readonly T[]): T => list[random(list.length)] as T;
const many = (counts: readonly number[], make: () => string) =>
  Array.from({ length: pick(counts) }, make).join("");

const BASE = readFileSync(new URL("converter/out/allowances-charges.xml", VECTORS), "utf8");
const category = (tag = "TaxCategory") => {
  const percent = pick(["10", "10.00", "0", "", "5", "-1"]);
  return `<cac:${tag}><cbc:ID>${pick(["S", "S", "E", "Z", "O", "G", "X", " S "])}</cbc:ID>${percent === "" ? "" : `<cbc:Percent>${percent}</cbc:Percent>`}${many([0, 0, 1, 2], () => "<cbc:TaxExemptionReason>r</cbc:TaxExemptionReason>")}<cac:TaxScheme><cbc:ID>${pick(["GST", "GST", "VAT", "gst"])}</cbc:ID></cac:TaxScheme></cac:${tag}>`;
};
const allowanceCharge = (): string =>
  `<cac:AllowanceCharge><cbc:ChargeIndicator>${pick(["true", "false", "1", "0"])}</cbc:ChargeIndicator><cbc:Amount currencyID="AUD">${pick(["1.00", "10.00", "0.50", "100.00", "x"])}</cbc:Amount>${many([0, 1, 1, 2, 3], () => category())}</cac:AllowanceCharge>`;
const row = () =>
  `<cac:TaxSubtotal><cbc:TaxableAmount currencyID="AUD">${pick(["0.00", "10.00", "100.00", "90.00", "110.00", "1.00", "x"])}</cbc:TaxableAmount><cbc:TaxAmount currencyID="AUD">0.00</cbc:TaxAmount>${category()}</cac:TaxSubtotal>`;
// A quarter of them without the example's own GST rows.
const document = () =>
  (random(4) === 0 ? BASE.replace(/<cac:TaxSubtotal>[\s\S]*?<\/cac:TaxSubtotal>/g, "") : BASE)
    .replace("<cac:TaxTotal>", `${many([0, 1, 2, 3], allowanceCharge)}<cac:TaxTotal>`)
    .replace("</cac:TaxTotal>", `${many([0, 1, 2, 3], row)}</cac:TaxTotal>`)
    .replace(/<\/cbc:PriceAmount>/g, (m) => `${m}${many([0, 1, 2], allowanceCharge)}`)
    .replace(/<cac:ClassifiedTaxCategory>[\s\S]*?<\/cac:ClassifiedTaxCategory>/g, (m) =>
      random(3) === 0 ? category("ClassifiedTaxCategory") : m,
    );

const elements = (el: XmlElement): XmlElement[] =>
  el.children.flatMap((c) => (c.kind === "element" ? [c, ...elements(c)] : []));
const is = (el: XmlElement, ns: string, local: string) => el.ns === ns && el.local === local;
const sorted = (rules: Set<string>) => [...rules].sort();

describe("the GST category rules with each kept fragment alone", () => {
  test("are the rules the document fails with the other kept fragments left out", () => {
    let compared = 0;
    let differing = 0;
    for (let i = 0; i < 300; i++) {
      const root = parseXml(document());
      const all = elements(root);
      // Allowances and charges, their categories and the parts of those, and
      // the lines' categories (in no allowance or charge).
      const candidates = all.filter(
        (el) =>
          is(el, NS.cac, "AllowanceCharge") ||
          is(el, NS.cac, "ClassifiedTaxCategory") ||
          all.some(
            (ac) =>
              is(ac, NS.cac, "AllowanceCharge") &&
              ac.children.some(
                (c) =>
                  c.kind === "element" &&
                  is(c, NS.cac, "TaxCategory") &&
                  (c === el || c.children.includes(el)),
              ),
          ),
      );
      const kept = candidates.filter(() => random(3) === 0);
      if (kept.length === 0) continue;
      const leavingIn = categoryFailuresLeavingIn(root, kept);
      // Asked twice, each the same: a reading leaves the next as it found it.
      for (const el of [...kept, ...kept]) {
        const others = new Set(kept.filter((k) => k !== el));
        const want = sorted(categoryFailures(root, others));
        compared++;
        if (sorted(leavingIn(el)).join() !== want.join()) differing++;
      }
      // One not kept: as with them all left out.
      const outside = all.find((el) => !kept.includes(el)) as XmlElement;
      expect(sorted(leavingIn(outside))).toEqual(sorted(categoryFailures(root, new Set(kept))));
    }
    expect(differing).toBe(0);
    expect(compared).toBeGreaterThan(1000);
  });

  test("hold every kind of fragment, and every rule", () => {
    // Documents drawn as above: the kinds of fragment in them, and the rules they fail.
    seed = 7;
    const kinds = new Set<string>();
    const rules = new Set<string>();
    for (let i = 0; i < 300; i++) {
      const root = parseXml(document());
      const all = elements(root);
      for (const r of categoryFailures(root)) rules.add(r);
      for (const el of all)
        if (is(el, NS.cac, "AllowanceCharge") || is(el, NS.cac, "TaxCategory")) kinds.add(el.local);
    }
    expect([...kinds].sort()).toEqual(["AllowanceCharge", "TaxCategory"]);
    expect([...rules].sort()).toEqual([...CATEGORY_RULES].sort());
  });
});
