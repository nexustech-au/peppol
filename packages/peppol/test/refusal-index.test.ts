/**
 * A refused document is refused in time linear in its refusals. The lookups
 * that stand for scans over every refusal and every bad value give exactly
 * the scans' answers: each is checked here against the scan it replaced,
 * kept as it was.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import type { BookkeeDocument } from "../src/document";
import { figureMatcher, pointerSet, refusalLookup } from "../src/refusal-index";
import { toUbl } from "../src/to-ubl";
import { bestMs, growth, VECTORS } from "./helpers";

// --- The scans as they were --------------------------------------------------------
const atOrUnder = (pointer: string, at: readonly string[]) =>
  at.some((b) => pointer === b || pointer.startsWith(`${b}/`));
const over = (pointer: string, at: readonly string[]) =>
  at.some((b) => b.startsWith(`${pointer}/`));
const sameGroup = (a: string, b: string): boolean => {
  if (a === "*" || b === "*" || a === b) return true;
  const [ac, ap] = a.split("/");
  const [bc, bp] = b.split("/");
  return ac === bc && (ap === "*" || bp === "*");
};
function sameFigure(want: string, token: string): boolean {
  const w = want.split(":");
  const t = token.split(":");
  if (w[0] !== t[0]) return false;
  if (w[0] === "total") return w[1] === t[1];
  if (w[0] === "row") return (w[1] === "*" || t[1] === "*" || w[1] === t[1]) && w[2] === t[2];
  const kind = w[1] === t[1] || w[1] === "item";
  if (w[0] === "cat") return kind;
  return kind && sameGroup(w[2] as string, t[2] as string) && (w[3] === undefined || w[3] === t[3]);
}
type Entry = { pointers: string[] };
const refusedAt = (refusals: readonly Entry[], pointer: string) =>
  refusals.some((r) => r.pointers[0] === pointer);
const refusedUnder = (refusals: readonly Entry[], pointer: string) =>
  refusals.some((r) => r.pointers.some((p) => pointer === p || pointer.startsWith(`${p}/`)));

// --- Inputs ------------------------------------------------------------------------
// mulberry32: a 32-bit generator in Math.imul, so every bit of each draw is
// kept (a product past 2^53 loses its low bits, and with them the small residues).
let seed = 1;
const random = (n: number) => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * n);
};
const pick = <T>(list: readonly T[]): T => list[random(list.length)] as T;

const pointersOf = (value: unknown, at: string, out: string[]) => {
  out.push(at);
  if (Array.isArray(value)) for (const [i, v] of value.entries()) pointersOf(v, `${at}/${i}`, out);
  else if (typeof value === "object" && value !== null)
    for (const [k, v] of Object.entries(value)) pointersOf(v, `${at}/${k}`, out);
  return out;
};
const vectors = readdirSync(new URL("converter/", VECTORS))
  .filter((f) => f.endsWith(".json"))
  .map((f) => JSON.parse(readFileSync(new URL(`converter/${f}`, VECTORS), "utf8")));
const vectorPointers = [...new Set(vectors.flatMap((v) => pointersOf(v.document, "", [])))];
// Prefixes that are, and aren't, at a slash.
const edges = ["", "/", "//", "//a", "a", "a/b", "/lines", "/lines/1", "/lines/10", "/lines/1/"];
const keys = ["lines", "taxes", "allowances_charges", "1", "10", "net", "tax", "a/b", ""];
const randomPointer = () =>
  Array.from({ length: random(5) }, () => `/${pick(keys)}`).join("") || pick(edges);

describe("the draws cover what they're drawn from", () => {
  test("every value below n, for each n drawn from", () => {
    for (const n of [2, 4, 5, 6, 8, 10, 12, 30]) {
      const seen = new Set(Array.from({ length: 2000 }, () => random(n)));
      expect({ n, seen: seen.size }).toEqual({ n, seen: n });
    }
  });
});

describe("pointerSet is the scans over the bad values", () => {
  test("on every pointer of every vector, at every set of them", () => {
    const all = [...vectorPointers, ...edges];
    for (let n = 0; n < 300; n++) {
      const at = Array.from({ length: random(12) }, () => pick(all));
      const set = pointerSet(at);
      for (const p of all) {
        expect(set.atOrUnder(p)).toBe(atOrUnder(p, at));
        expect(set.over(p)).toBe(over(p, at));
      }
    }
  });
  test("on random pointers", () => {
    for (let n = 0; n < 2000; n++) {
      const at = Array.from({ length: random(8) }, randomPointer);
      const set = pointerSet(at);
      for (let m = 0; m < 20; m++) {
        const p = randomPointer();
        expect(set.atOrUnder(p)).toBe(atOrUnder(p, at));
        expect(set.over(p)).toBe(over(p, at));
      }
    }
  });
});

describe("figureMatcher is the scan over the unknown figures", () => {
  const groups = [
    "*",
    "S/*",
    "S/10",
    "S/12.5",
    "S",
    "Z/",
    "E/",
    "O/",
    "Z/*",
    "S/10/x",
    "",
    "S/*/x",
  ];
  const kinds = ["line", "allowance", "charge", "item", "*", "x"];
  const parts = ["net", "gst", "amount", "base", "cat", "code", "entry", ""];
  const rows = ["0", "1", "12", "*"];
  const heads = ["total", "row", "cat", "fig", "other", ""];
  const figure = (): string => {
    const head = pick(heads);
    const tail = (n: number) => (random(4) === 0 ? n - 1 : n);
    if (head === "total") return `total:${pick(parts)}`;
    if (head === "row") return `row:${pick(rows)}:${pick(parts)}`;
    if (head === "cat") return `cat:${pick(kinds)}`;
    const all = [head, pick(kinds), pick(groups), pick(parts)];
    return all.slice(0, tail(4)).join(":");
  };
  test("the figures drawn hold every head, kind, group, part and row, wildcards included", () => {
    const drawn = Array.from({ length: 5000 }, figure).map((t) => t.split(":"));
    // A figure cut short has no part: what is at i, among those that reach it.
    const at = (head: string, i: number) =>
      new Set(drawn.filter((t) => t[0] === head && t.length > i).map((t) => t[i]));
    expect(new Set(drawn.map((t) => t[0]))).toEqual(new Set(heads));
    expect(at("total", 1)).toEqual(new Set(parts));
    expect(at("row", 1)).toEqual(new Set(rows));
    expect(at("row", 2)).toEqual(new Set(parts));
    expect(at("cat", 1)).toEqual(new Set(kinds));
    for (const head of ["fig", "other", ""]) {
      expect({ head, kinds: at(head, 1) }).toEqual({ head, kinds: new Set(kinds) });
      expect({ head, groups: at(head, 2) }).toEqual({ head, groups: new Set(groups) });
      expect({ head, parts: at(head, 3) }).toEqual({ head, parts: new Set(parts) });
      // And cut short, before its part.
      expect({ head, short: drawn.some((t) => t[0] === head && t.length === 3) }).toEqual({
        head,
        short: true,
      });
    }
  });

  test("on every kind of figure, at random sets of them", () => {
    for (let n = 0; n < 3000; n++) {
      const tokens = Array.from({ length: random(10) }, figure).filter(
        (t) => t.split(":").length > 2 || !/^(fig|other|):/.test(t),
      );
      const unknown = figureMatcher(tokens);
      for (let m = 0; m < 30; m++) {
        const want = figure();
        if (want.split(":").length < 3 && /^(fig|other|):/.test(want)) continue;
        expect(unknown(want)).toBe(tokens.some((token) => sameFigure(want, token)));
      }
    }
  });
});

describe("refusalLookup is the scans over the refusals", () => {
  test("as the list grows, at every pointer", () => {
    for (let n = 0; n < 200; n++) {
      const refusals: Entry[] = [];
      const lookup = refusalLookup(refusals);
      for (let m = 0; m < 25; m++) {
        if (random(2) === 0)
          refusals.push({ pointers: Array.from({ length: random(3) }, randomPointer) });
        const p = random(2) === 0 ? randomPointer() : pick(vectorPointers);
        expect(lookup.at(p)).toBe(refusedAt(refusals, p));
        expect(lookup.under(p)).toBe(refusedUnder(refusals, p));
      }
    }
  });
});

describe("a refused document is refused in time linear in its refusals", () => {
  test("8,000 lines, each with a net in three decimals, in time linear in the lines", () => {
    const payment = vectors.find((v) => v.name === "payment");
    const document = structuredClone(payment.document) as BookkeeDocument;
    const line = document.lines?.[0] as NonNullable<BookkeeDocument["lines"]>[number];
    const lines = (n: number) =>
      Array.from({ length: n }, () => ({ ...structuredClone(line), net: "10.000" }));
    const sized = new Map([1000, 8000].map((n) => [n, { ...document, lines: lines(n) }]));
    const result = toUbl(sized.get(8000) as BookkeeDocument);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.refusals.length).toBe(8000);
    expect(result.refusals.map((r) => [r.rule, r.reason, r.pointers])).toEqual(
      Array.from({ length: 8000 }, (_, i) => [
        "aligned-ibrp-005",
        "too_many_decimals",
        [`/lines/${i}/net`],
      ]),
    );
    // 8 times the lines: about 8 times the time, where a scan of every refusal at each would take 64.
    const run = (n: number) => toUbl(sized.get(n) as BookkeeDocument);
    expect(growth(run, 1000)).toBeLessThan(24);
    // And 8,000 in about 0.17 s, about 0.85 s on a busy 4-core machine: held under 12 s.
    expect(bestMs(() => run(8000))).toBeLessThan(12_000);
  }, 60_000);

  test("8,000 bad tax codes, each used by a line, in time linear in the codes", () => {
    const payment = vectors.find((v) => v.name === "payment");
    const base = payment.document as BookkeeDocument;
    const line = base.lines?.[0] as NonNullable<BookkeeDocument["lines"]>[number];
    const code = (base.tax_codes ?? [])[0] as NonNullable<BookkeeDocument["tax_codes"]>[number];
    // Each line uses its own code, C<i>, among `codes`.
    const withCodes = (n: number, codes: object[]) => ({
      ...structuredClone(base),
      lines: Array.from({ length: n }, (_, i) => ({
        ...structuredClone(line),
        tax: { ...line.tax, code: `C${i}` },
      })),
      tax_codes: codes,
    });
    const each = (n: number, entry: (i: number) => object) =>
      Array.from({ length: n }, (_, i) => entry(i));
    const shapes: [string, (n: number) => object, (i: number) => [string, string, string[]]][] = [
      [
        "a PINT category beside GST",
        (n) =>
          withCodes(
            n,
            each(n, (i) => ({ ...code, id: `C${i}`, pint_category: "ZZ" })),
          ),
        (i) => ["tax_codes", "invalid_value", [`/tax_codes/${i}/pint_category`]],
      ],
      [
        "each id twice",
        (n) =>
          withCodes(
            n,
            [0, 1].flatMap(() => each(n, (i) => ({ ...code, id: `C${i}` }))),
          ),
        (i) => ["tax_codes", "invalid_value", [`/tax_codes/${8000 + i}/id`, `/tax_codes/${i}/id`]],
      ],
      [
        "no id, beside every line",
        (n) => ({
          ...withCodes(n, [code, ...each(n, () => ({ ...code, id: undefined }))]),
          lines: base.lines,
        }),
        (i) => ["tax_codes", "missing_term", [`/tax_codes/${i + 1}/id`]],
      ],
    ];
    for (const [what, make, refusal] of shapes) {
      const sized = new Map([1000, 8000].map((n) => [n, make(n) as BookkeeDocument]));
      const result = toUbl(sized.get(8000) as BookkeeDocument);
      expect(result.ok).toBe(false);
      if (result.ok) continue;
      const refusals = result.refusals.map((r) => [r.rule, r.reason, r.pointers]);
      expect(refusals.slice(0, 8000), what).toEqual(
        Array.from({ length: 8000 }, (_, i) => refusal(i)),
      );
      // 8 times the codes: about 8 times the time (21 with every core busy); a
      // search of every item and row for each code's users took 42.
      const run = (n: number) => toUbl(sized.get(n) as BookkeeDocument);
      expect(growth(run, 1000), what).toBeLessThan(32);
      // And 8,000 in under 0.1 s, about 0.4 s on a busy 4-core machine: held under 6 s.
      expect(
        bestMs(() => run(8000)),
        what,
      ).toBeLessThan(6000);
    }
  }, 60_000);
});
