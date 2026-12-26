/**
 * A bad value hides only the refusals that read it.
 *
 * For each bad value at each position, beside each independent fault, the
 * refusals reported besides the bad value's own are exactly those reported
 * for every well-formed value in its place.
 */
import { expect, setDefaultTimeout, test } from "bun:test";
import type { BookkeeDocument } from "../src/document";
import { type RefusalEntry as Refusal, toUbl } from "../src/to-ubl";

// About 7,000 conversions: seconds, more on a loaded machine.
setDefaultTimeout(120_000);

const S10 = { category: "GST", rate: "standard", percent: "10" };
const Z = { category: "GST", rate: "free", percent: "0" };
const O = { category: "GST", rate: "out_of_scope" };
const party = (name: string, abn: string) => ({
  name,
  tax_id: { scheme: "AU:ABN", value: abn },
  address: {
    lines: ["1 Test St"],
    locality: "Pyrmont",
    region: "NSW",
    postcode: "2009",
    country: "AU",
  },
});
const line = (net = "100.00", tax: object = S10) => ({
  description: "Item",
  quantity: "1",
  net,
  tax: { ...tax },
});

// Three S 10% lines of 100.00 and a 10% allowance of 10.00.
// biome-ignore lint/suspicious/noExplicitAny: documents are edited freely here.
type Doc = any;
const base = (): Doc => ({
  $schema: "https://bookkee.dev/schema/invoice/v1",
  bookkee: "0.2",
  type: "invoice",
  currency: "AUD",
  number: "INV-1",
  issue_date: "2026-11-28",
  due_date: "2026-12-28",
  supplier: party("Supplier Pty Ltd", "51824753556"),
  buyer: party("Buyer Pty Ltd", "99000000032"),
  lines: [line(), line(), line()],
  allowances_charges: [
    {
      kind: "allowance",
      amount: "10.00",
      base: "100.00",
      percent: "10",
      reason: "Discount",
      tax: { ...S10 },
    },
  ],
  taxes: [{ ...S10, base: "290.00", amount: "29.00" }],
  totals: {
    lines: "300.00",
    allowances: "10.00",
    net: "290.00",
    tax: "29.00",
    total: "319.00",
    paid: "0.00",
    rounding: "0.00",
    due: "319.00",
  },
});

const rowGst = (d: Doc, amount: string, total: string) => {
  d.taxes[0].amount = amount;
  Object.assign(d.totals, { tax: amount, total, due: total });
};
/** Faults that don't depend on the value in question. */
const FAULTS: [string, (d: Doc) => void][] = [
  ["none", () => {}],
  ["a row's GST off (051, s-09)", (d) => rowGst(d, "31.00", "321.00")],
  [
    "an O charge beside S items (o-11 to -13)",
    (d) => {
      d.allowances_charges.push({ kind: "charge", amount: "0.00", reason: "Fee", tax: { ...O } });
      d.totals.charges = "0.00";
    },
  ],
  [
    "the net off (ibr-co-13)",
    (d) => Object.assign(d.totals, { net: "291.00", total: "320.00", due: "320.00" }),
  ],
  [
    "an unused S 5% row (s-01, s-08)",
    (d) => d.taxes.push({ ...S10, percent: "5", base: "0.00", amount: "0.00" }),
  ],
  ["a row with no GST", (d) => delete d.taxes[0].amount],
  ["no rows", (d) => delete d.taxes],
  ["no GST total", (d) => delete d.totals.tax],
  ["taxes [null]", (d) => (d.taxes = [null])],
  ["taxes [row, null]", (d) => d.taxes.push(null)],
  ["taxes [null, row]", (d) => d.taxes.unshift(null)],
  [
    "a row's GST off, taxes [row, null]",
    (d) => {
      rowGst(d, "31.00", "321.00");
      d.taxes.push(null);
    },
  ],
  [
    "a row's GST off, lines [..., null]",
    (d) => {
      rowGst(d, "31.00", "321.00");
      d.lines.push(null);
    },
  ],
  [
    "allowances_charges: null",
    (d) => {
      d.allowances_charges = null;
      delete d.totals.allowances;
      Object.assign(d.totals, { net: "300.00", tax: "30.00", total: "330.00", due: "330.00" });
      Object.assign(d.taxes[0], { base: "300.00", amount: "30.00" });
    },
  ],
  ["an allowance's kind 5", (d) => (d.allowances_charges[0].kind = 5)],
  [
    "the lines give their GST, and the row's is off (ibt-117)",
    (d) => {
      for (const l of d.lines) l.tax.amount = "10.00";
      d.allowances_charges[0].tax.amount = "1.00";
      rowGst(d, "31.00", "321.00");
    },
  ],
  ["another line's net not a decimal", (d) => (d.lines[2].net = "abc")],
  ["totals.paid not a decimal", (d) => (d.totals.paid = "abc")],
  ["a row base with too many decimals", (d) => (d.taxes[0].base = "1.234")],
];

const FIGURES = [
  "/lines/0/net",
  "/lines/1/net",
  "/lines/0/quantity",
  "/allowances_charges/0/amount",
  "/allowances_charges/0/base",
  "/allowances_charges/0/percent",
  "/taxes/0/base",
  "/taxes/0/amount",
  "/taxes/0/percent",
  ...["lines", "allowances", "net", "tax", "total", "paid", "rounding", "due"].map(
    (k) => `/totals/${k}`,
  ),
];
interface Position {
  at: string;
  bad: unknown[];
  good: (original: unknown) => unknown[];
}
const POSITIONS: Position[] = [
  ...FIGURES.map((at) => ({
    at,
    bad: at.endsWith("percent") ? ["abc", 5, null] : ["abc", "1.234", 5, null],
    good: (o: unknown) => [o, "0.00", "7.00", "1000.00"],
  })),
  { at: "/lines/0", bad: [null, 5, "x"], good: (o) => [o, line("50.00"), line("100.00", Z)] },
  { at: "/lines/0/tax", bad: [5, null], good: (o) => [o, { ...S10, percent: "5" }, { ...Z }] },
  { at: "/lines/0/tax/category", bad: [5], good: (o) => [o] },
  { at: "/lines/0/tax/percent", bad: ["abc", 5, null], good: (o) => [o, "10.00"] },
  {
    at: "/allowances_charges",
    bad: [null, 5],
    good: (o) => [o, [], [{ kind: "allowance", amount: "5.00", reason: "x", tax: { ...S10 } }]],
  },
  { at: "/allowances_charges/0/kind", bad: [5, null], good: (o) => [o, "charge"] },
  {
    at: "/allowances_charges/0",
    bad: [null, 5],
    good: (o) => [o, { kind: "charge", amount: "5.00", reason: "x", tax: { ...S10 } }],
  },
  {
    at: "/taxes/0",
    bad: [null, 5],
    good: (o) => [
      o,
      { ...S10, base: "100.00", amount: "10.00" },
      { ...Z, base: "290.00", amount: "0.00" },
    ],
  },
];

/**
 * A check that reads the value itself may pass for a value not substituted
 * (the one that makes its sum right), so it may be hidden: a check that
 * points at it, ibr-co-13 at a total it sums, and a row's GST at its rate.
 * A rate's sums of nets (-08) and of GST (ibt-117) are also hidden beside an
 * item whose category or rate isn't known: which rate it is in isn't known,
 * so the item is unknown as a whole.
 */
function readsItself(at: string, rule: string, pointers: ReadonlySet<string>): boolean {
  if (pointers.has(at)) return true;
  if (rule === "ibr-co-13" && /^\/totals\/(lines|allowances|charges|net)$/.test(at)) return true;
  const row = /^(\/taxes\/\d+)\/percent$/.exec(at)?.[1];
  if (row !== undefined && /-(051|s-09)-aunz$/.test(rule))
    return [...pointers].some((p) => p.startsWith(`${row}/`));
  const whole =
    /^\/(lines|allowances_charges)(\/\d+(\/(tax|tax\/category|tax\/percent|kind))?)?$/.test(at);
  return whole && (/-[szego]-08-aunz$/.test(rule) || rule === "ibt-117");
}

const pointerAt = (d: Doc, at: string): [Doc, string] => {
  const keys = at.split("/").slice(1);
  return [keys.slice(0, -1).reduce((o, k) => o?.[k], d), keys.at(-1) as string];
};
const refusalsOf = (d: Doc): readonly Refusal[] => {
  const result = toUbl(d as BookkeeDocument, { target: "pint-aunz@1.1.4" });
  return result.ok ? [] : result.refusals;
};
const key = (r: Refusal) => `${r.rule} ${r.reason}`;

test("a bad value hides only the refusals that read it, beside any independent fault", () => {
  const wrong: string[] = [];
  let cases = 0;
  for (const [fault, apply] of FAULTS)
    for (const position of POSITIONS) {
      const made = () => {
        const d = base();
        apply(d);
        return d;
      };
      const [parent, last] = pointerAt(made(), position.at);
      const original = parent?.[last];
      if (original === undefined) continue;
      // The refusals for every good value, and where each points.
      const pointers = new Map<string, Set<string>>();
      const goods = position.good(structuredClone(original)).map((value) => {
        const d = made();
        const [p, k] = pointerAt(d, position.at);
        p[k] = structuredClone(value);
        const found = refusalsOf(d);
        for (const r of found) {
          const at = pointers.get(key(r)) ?? new Set<string>();
          for (const p of r.pointers) at.add(p);
          pointers.set(key(r), at);
        }
        return new Set(found.map(key));
      });
      const always = [...(goods[0] as Set<string>)].filter((k) => goods.every((g) => g.has(k)));
      for (const value of position.bad) {
        cases++;
        const d = made();
        const [p, k] = pointerAt(d, position.at);
        p[k] = value;
        const own = (r: Refusal) =>
          ["not_a_decimal", "too_many_decimals", "invalid_value"].includes(r.reason) &&
          r.pointers.some((x) => x === position.at || x.startsWith(`${position.at}/`));
        const reported = new Set(
          refusalsOf(d)
            .filter((r) => !own(r))
            .map(key),
        );
        const hidden = always.filter(
          (k) =>
            !reported.has(k) &&
            !readsItself(position.at, k.split(" ")[0] as string, pointers.get(k) ?? new Set()),
        );
        const extra = [...reported].filter((k) => !always.includes(k));
        if (hidden.length > 0 || extra.length > 0)
          wrong.push(
            `${fault}; ${position.at} = ${JSON.stringify(value)}: hidden [${hidden.join(", ")}], extra [${extra.join(", ")}]`,
          );
      }
    }
  expect(cases).toBeGreaterThan(1000);
  expect(wrong).toEqual([]);
});
