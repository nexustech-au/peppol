/**
 * A document whose lines each have their own tax code is written, or refused,
 * in time linear in its lines: the items were grouped by a search of the
 * groups at each item, a rate's printed rows found by reading every row, and
 * each row's items and first row by reading them all. Each shape is held two
 * ways: the growth from 1,000 to 16,000 lines, well under the square, and a
 * wall limit at 16,000, well above what it takes.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { BookkeeDocument } from "../src/document";
import { toUbl } from "../src/to-ubl";
import { bestMs, growth, VECTORS } from "./helpers";

const BASE = JSON.parse(
  readFileSync(new URL("converter/minimal-r-line-nets-sum.json", VECTORS), "utf8"),
).document as BookkeeDocument;

/** `n` lines of 10.00 net and 1.00 GST, each at its own code at `percent(i)`; with rows, each code's printed. */
function linesAtOwnCodes(
  n: number,
  percent: (i: number) => string,
  rows: boolean,
): BookkeeDocument {
  const d = structuredClone(BASE);
  d.tax_codes = Array.from({ length: n }, (_, i) => ({
    id: `C${i}`,
    category: "GST",
    rate: "standard",
    percent: percent(i),
  }));
  d.lines = Array.from({ length: n }, (_, i) => ({
    name: `Item ${i + 1}`,
    net: "10.00",
    tax: { code: `C${i}`, amount: "1.00" },
  }));
  if (rows)
    d.taxes = Array.from({ length: n }, (_, i) => ({
      code: `C${i}`,
      base: "10.00",
      amount: "1.00",
    }));
  d.totals = { net: (n * 10).toFixed(2), tax: n.toFixed(2), total: (n * 11).toFixed(2) };
  return d;
}

describe("lines each at their own tax code are converted in time linear in the lines", () => {
  test("each at its own rate, each line refused: the items are grouped by their rate's key", () => {
    // 20.001%, 20.002% and so on: 1.00 isn't any line's GST (ibt-152).
    const at = (i: number) => String(20 + (i + 1) / 1000);
    const docs = new Map([1000, 16_000].map((n) => [n, linesAtOwnCodes(n, at, false)]));
    const run = (n: number) => toUbl(docs.get(n) as BookkeeDocument);
    const out = run(16_000);
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.refusals.filter((r) => r.rule === "ibt-152")).toHaveLength(16_000);
    // 16 times the lines: about 8 times the time; the search it replaced, about 190.
    expect(growth(run, 1000, 16)).toBeLessThan(48);
    // 16,000 in about 0.3 s: held under 10 s, where the search took 23 s.
    expect(bestMs(() => run(16_000))).toBeLessThan(10_000);
  }, 120_000);

  test("all at 10%, each code's row printed, written: a rate's rows and a row's items are looked up", () => {
    const docs = new Map([1000, 16_000].map((n) => [n, linesAtOwnCodes(n, () => "10", true)]));
    const run = (n: number) => toUbl(docs.get(n) as BookkeeDocument);
    const out = run(16_000);
    expect(out.ok).toBe(true);
    if (out.ok) expect(out.xml.match(/<cac:TaxSubtotal>/g)).toHaveLength(1);
    // 16 times the lines: about 12 times the time; the searches, about 55.
    expect(growth(run, 1000, 16)).toBeLessThan(48);
    // 16,000 in about 0.8 s: held under 10 s; the growth is what tells the
    // searches, which took 3.9 s.
    expect(bestMs(() => run(16_000))).toBeLessThan(10_000);
  }, 120_000);
});
