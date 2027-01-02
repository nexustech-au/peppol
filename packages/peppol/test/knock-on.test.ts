/**
 * A bad value adds no refusal.
 *
 * For each bad value at each position, beside each independent fault and in
 * each shape of line figures, every refusal reported besides the bad value's
 * own is reported, with the same rule, reason and pointers, for every
 * well-formed value in its place. A bad value may hide refusals: those that
 * read what it leaves unknown.
 */
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import type { BookkeeDocument } from "../src/document";
import { type RefusalEntry as Refusal, toUbl } from "../src/to-ubl";
import { bestMs, growth } from "./helpers";

// Tens of thousands of conversions: seconds, more on a loaded machine.
setDefaultTimeout(300_000);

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
const line = (net = "100.00", code = "S10", gst = "10.00") => ({
  name: "Item",
  quantity: "1",
  net,
  tax: { code, amount: gst },
});

// Three S 10% lines of 100.00 and a 10% allowance of 10.00, each with its GST.
// biome-ignore lint/suspicious/noExplicitAny: documents are edited freely here.
type Doc = any;
const base = (): Doc => ({
  bookkee: "0.3",
  id: "019400a0-0000-7000-8000-000000000000",
  type: "invoice",
  currency: "AUD",
  number: "INV-1",
  issue_date: "2026-11-28",
  due_date: "2026-12-28",
  supplier: party("Supplier Pty Ltd", "51824753556"),
  buyer: party("Buyer Pty Ltd", "99000000032"),
  references: { buyer_reference: "n/a" },
  tax_codes: [
    { id: "S10", category: "GST", rate: "standard", percent: "10" },
    { id: "Z", category: "GST", rate: "free" },
    { id: "O", category: "GST", rate: "out_of_scope" },
  ],
  lines: [line(), line(), line()],
  allowances_charges: [
    {
      kind: "allowance",
      amount: "10.00",
      base: "100.00",
      percent: "10",
      reason: "Discount",
      tax: { code: "S10", amount: "1.00" },
    },
  ],
  taxes: [{ code: "S10", base: "290.00", amount: "29.00" }],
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

/** Each shape of an item's figures: two of net, GST and total, or all three. */
const SHAPES: [string, (d: Doc) => void][] = [
  ["net and GST", () => {}],
  [
    "net and total",
    (d) => {
      for (const l of d.lines) {
        l.total = "110.00";
        delete l.tax.amount;
      }
      d.allowances_charges[0].total = "11.00";
      delete d.allowances_charges[0].tax.amount;
    },
  ],
  [
    "total and GST",
    (d) => {
      for (const l of d.lines) {
        l.total = "110.00";
        delete l.net;
      }
      d.allowances_charges[0].total = "11.00";
      delete d.allowances_charges[0].amount;
    },
  ],
  [
    "all three",
    (d) => {
      for (const l of d.lines) l.total = "110.00";
      d.allowances_charges[0].total = "11.00";
    },
  ],
];

const rowGst = (d: Doc, amount: string, total: string) => {
  d.taxes[0].amount = amount;
  Object.assign(d.totals, { tax: amount, total, due: total });
};
/** A Z line of 50.00 beside the S ones, with only its row printed: the S row is added. */
const zOnlyRow = (d: Doc) => {
  d.lines.push(line("50.00", "Z", "0.00"));
  d.taxes = [{ code: "Z", base: "50.00", amount: "0.00" }];
  Object.assign(d.totals, { lines: "350.00", net: "340.00", total: "369.00", due: "369.00" });
};
/** Faults that don't depend on the value in question. */
const FAULTS: [string, (d: Doc) => void][] = [
  ["none", () => {}],
  ["a row's GST off (ibt-117, s-09)", (d) => rowGst(d, "31.00", "321.00")],
  [
    "an O charge beside S items (o-11 to -14)",
    (d) => {
      d.allowances_charges.push({
        kind: "charge",
        amount: "0.00",
        reason: "Fee",
        tax: { code: "O", amount: "0.00" },
      });
      d.totals.charges = "0.00";
    },
  ],
  [
    "the net off (ibr-co-13, -15)",
    (d) => Object.assign(d.totals, { net: "291.00", total: "320.00", due: "320.00" }),
  ],
  [
    "an unused S 5% row (s-01, s-08)",
    (d) => {
      d.tax_codes.push({ id: "S5", category: "GST", rate: "standard", percent: "5" });
      d.taxes.push({ code: "S5", base: "0.00", amount: "0.00" });
    },
  ],
  ["a row base off (ibt-116)", (d) => (d.taxes[0].base = "291.00")],
  ["a row with no GST", (d) => delete d.taxes[0].amount],
  ["no rows: each is added", (d) => delete d.taxes],
  ["a rate with no printed row, beside one with", zOnlyRow],
  [
    "a rate with no printed row, and the printed one's base off",
    (d) => {
      zOnlyRow(d);
      d.taxes[0].base = "60.00";
    },
  ],
  ["no GST total (ibt-110)", (d) => delete d.totals.tax],
  ["no number (ibr-002)", (d) => delete d.number],
  ["no buyer reference (aligned-ibrp-003)", (d) => delete d.references],
  ["no due date or terms (aligned-ibrp-061)", (d) => delete d.due_date],
  ["an unknown code on another line", (d) => (d.lines[2].tax.code = "X")],
  ["a duplicate code id", (d) => d.tax_codes.push({ id: "Z", category: "GST", rate: "export" })],
  ["taxes [null]", (d) => (d.taxes = [null])],
  ["taxes [row, null]", (d) => d.taxes.push(null)],
  ["taxes [null, row]", (d) => d.taxes.unshift(null)],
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
    "an E code at 0.1%, line 1's (e-05)",
    (d) => {
      d.tax_codes.push({ id: "E1", category: "GST", rate: "input_taxed", percent: "0.1" });
      d.lines[0].tax.code = "E1";
    },
  ],
  [
    "two unused zero-rated codes, a row each (z-01)",
    (d) => {
      d.tax_codes.push({ id: "ZA", category: "GST", rate: "free" });
      d.tax_codes.push({ id: "ZB", category: "GST", rate: "free" });
      d.taxes.push({ code: "ZA", base: "0.00", amount: "0.00" });
      d.taxes.push({ code: "ZB", base: "0.00", amount: "0.00" });
    },
  ],
  [
    "two Z codes, a row each (one Z row, no z-01)",
    (d) => {
      d.tax_codes.push({ id: "Z2", category: "GST", rate: "free" });
      d.lines[1] = line("100.00", "Z", "0.00");
      d.lines[2] = line("50.00", "Z2", "0.00");
      d.taxes = [
        { code: "S10", base: "90.00", amount: "9.00" },
        { code: "Z", base: "100.00", amount: "0.00" },
        { code: "Z2", base: "50.00", amount: "0.00" },
      ];
      Object.assign(d.totals, {
        lines: "250.00",
        net: "240.00",
        tax: "9.00",
        total: "249.00",
        due: "249.00",
      });
    },
  ],
  [
    "two S codes of one rate, rows off each code's items but right together",
    (d) => {
      d.tax_codes.push({ id: "S10x", category: "GST", rate: "standard", percent: "10" });
      d.lines[2].tax.code = "S10x";
      d.taxes = [
        { code: "S10", base: "180.00", amount: "10.00" },
        { code: "S10x", base: "110.00", amount: "19.00" },
      ];
    },
  ],
  [
    "one rate's rows split unevenly across its two codes",
    (d) => {
      d.tax_codes.push({ id: "S10x", category: "GST", rate: "standard", percent: "10" });
      for (const l of d.lines) l.tax.code = "S10x";
      d.allowances_charges[0].tax.code = "S10x";
      d.taxes.push({ code: "S10x", base: "0.00", amount: "0.00" });
    },
  ],
  [
    "a line charge and allowance, and unit prices",
    (d) => {
      d.lines[0].allowances_charges = [
        { kind: "charge", amount: "5.00", reason: "Freight" },
        { kind: "allowance", amount: "5.00", reason: "Discount" },
      ];
      for (const l of d.lines) l.unit_price = "100.00";
    },
  ],
  [
    "a price derived from quantity 4",
    (d) => {
      d.lines[1].quantity = "4";
    },
  ],
  [
    "two rows of one rate, splitting it",
    (d) => {
      d.tax_codes.push({ id: "S10b", category: "GST", rate: "standard", percent: "10.00" });
      d.lines[2].tax.code = "S10b";
      d.taxes = [
        { code: "S10", base: "190.00", amount: "19.00" },
        { code: "S10b", base: "100.00", amount: "10.00" },
      ];
    },
  ],
  [
    "two rows for one code (ibt-118)",
    (d) => {
      d.taxes = [
        { code: "S10", base: "145.00", amount: "14.50" },
        { code: "S10", base: "145.00", amount: "14.50" },
      ];
    },
  ],
  [
    "two Z rows (z-01)",
    (d) => {
      zOnlyRow(d);
      d.taxes.push({ code: "Z", base: "0.00", amount: "0.00" });
    },
  ],
  ["another line's net not a decimal", (d) => (d.lines[2].net = "abc")],
  ["totals.paid not a decimal", (d) => (d.totals.paid = "abc")],
  ["a row base with too many decimals", (d) => (d.taxes[0].base = "1.234")],
];

const FIGURES = [
  "/lines/0/net",
  "/lines/0/tax/amount",
  "/lines/0/total",
  "/lines/1/net",
  "/lines/0/quantity",
  "/lines/0/unit_price",
  "/lines/0/allowances_charges/0/amount",
  "/lines/0/allowances_charges/1/amount",
  "/taxes/1/base",
  "/taxes/1/amount",
  "/allowances_charges/0/amount",
  "/allowances_charges/0/tax/amount",
  "/allowances_charges/0/total",
  "/allowances_charges/0/base",
  "/allowances_charges/0/percent",
  "/taxes/0/base",
  "/taxes/0/amount",
  "/tax_codes/0/percent",
  "/tax_codes/3/percent",
  ...["lines", "allowances", "net", "tax", "total", "paid", "rounding", "due"].map(
    (k) => `/totals/${k}`,
  ),
];
interface Position {
  at: string;
  bad: unknown[];
  /** Bad values made from the one given, such as it with a removed key. */
  badFrom?: (original: unknown) => unknown[];
  good: (original: unknown) => unknown[];
}
const withKey = (key: string, value: unknown) => (o: unknown) => [
  { ...(o as object), [key]: value },
];
const POSITIONS: Position[] = [
  // Keys 0.3 removed, beside what is given.
  {
    at: "/lines/0/tax",
    bad: [],
    badFrom: (o) => [
      ...withKey("category", "GST")(o),
      ...withKey("rate", "standard")(o),
      ...withKey("percent", "10")(o),
    ],
    good: (o) => [o],
  },
  { at: "/taxes/0", bad: [], badFrom: withKey("percent", "10"), good: (o) => [o] },
  { at: "/lines/0", bad: [], badFrom: withKey("item", { name: "x" }), good: (o) => [o] },
  { at: "/totals", bad: [], badFrom: withKey("prices_include_tax", true), good: (o) => [o] },
  // A base quantity: one that can't be read, or isn't above zero, leaves the line's
  // price and net unchecked. The price, 200.00 for 2, holds only with the base quantity.
  {
    at: "/lines/0",
    bad: [],
    badFrom: (o) =>
      ["abc", "a\u0001b", 5, "0", "-1", ""].map((value) => ({
        ...(o as object),
        unit_price: "200.00",
        base_quantity: { value },
      })),
    good: (o) => [
      { ...(o as object), unit_price: "200.00", base_quantity: { value: "2" } },
      { ...(o as object), unit_price: "200.00", base_quantity: { value: "2", unit_code: "EA" } },
    ],
  },
  // The O code as a PINT category: used by the O charge fault, else unused.
  {
    at: "/tax_codes/2",
    bad: [],
    badFrom: () =>
      ["K", "o", "O\u00a0", "", 5].map((pint_category) => ({
        id: "O",
        category: "other",
        pint_category,
      })),
    good: (o) => [
      o,
      { id: "O", category: "other", pint_category: "O" },
      { id: "O", category: "other", pint_category: " O\t" },
    ],
  },
  ...FIGURES.map((at) => ({
    at,
    // A quantity, price or percent has no decimals limit: 1.234 is a good one.
    bad: /(percent|quantity|unit_price)$/.test(at) ? ["abc", 5, null] : ["abc", "1.234", 5, null],
    good: (o: unknown) => [o, "0.00", "7.00", "1000.00"],
  })),
  {
    at: "/lines/0",
    bad: [null, 5, "x"],
    good: (o) => [o, line("50.00", "S10", "5.00"), line("100.00", "Z", "0.00")],
  },
  {
    at: "/lines/0/tax",
    bad: [5, null],
    good: (o) => [o, { code: "Z", amount: "0.00" }],
  },
  { at: "/lines/0/tax/code", bad: [5, null, "X", ""], good: (o) => [o, "Z"] },
  { at: "/lines/0/name", bad: [5, null, "", " "], good: (o) => [o, "Other"] },
  // The line's other text, ids and origin, which the line doesn't give.
  {
    at: "/lines/0",
    bad: [],
    badFrom: (o) =>
      [
        ...["id", "description", "sku", "buyer_item_id", "order_line_ref"].flatMap((key) =>
          [5, null, "a\u0001b", " "].map((value) => ({ [key]: value })),
        ),
        ...(
          [
            5,
            null,
            "x",
            { value: "123" },
            { scheme: "GTIN", value: "123" },
            { scheme: 5, value: "123" },
            { scheme: "0160", value: 5 },
            { scheme: "0160", value: "a\u0001b" },
          ] as unknown[]
        ).map((barcode) => ({ barcode })),
        ...["XX", "au", 5, null].map((origin_country) => ({ origin_country })),
      ].map((fields) => ({ ...(o as object), ...fields })),
    good: (o) => [
      o,
      {
        ...(o as object),
        id: "L1",
        description: "A description",
        sku: "SKU-1",
        buyer_item_id: "B-1",
        barcode: { scheme: "0160", value: "123" },
        origin_country: "AU",
        order_line_ref: "1",
      },
    ],
  },
  // The line's unit code, extensions and a charge's reason.
  {
    at: "/lines/0",
    bad: [],
    badFrom: (o) =>
      [
        ...[5, null, "XXX", "a\u0001b", " "].map((unit_code) => ({ unit_code })),
        ...[5, null, { "org.peppol": {} }].map((ext) => ({ ext })),
        ...[5, null, "a\u0001b", " "].map((reason) => ({
          allowances_charges: [{ kind: "charge", amount: "0.00", reason }],
        })),
        { allowances_charges: [{ kind: "charge", amount: "0.00" }] },
      ].map((fields) => ({ ...(o as object), ...fields })),
    good: (o) => [
      o,
      {
        ...(o as object),
        unit_code: "EA",
        ext: { "com.example": { note: "x" } },
        allowances_charges: [{ kind: "charge", amount: "0.00", reason: "Fee" }],
      },
    ],
  },
  {
    at: "/allowances_charges/0/reason",
    bad: [5, null, "a\u0001b", " "],
    good: (o) => [o, "Other"],
  },
  { at: "/taxes/0/code", bad: [5, null, "X", ""], good: (o) => [o, "Z"] },
  { at: "/taxes/1/code", bad: [5, null, "X", ""], good: (o) => [o, "Z"] },
  {
    at: "/taxes/1",
    bad: [null, 5],
    good: (o) => [o, { code: "Z", base: "0.00", amount: "0.00" }],
  },
  {
    at: "/lines/0/allowances_charges/0",
    bad: [null, 5],
    good: (o) => [o, { kind: "allowance", amount: "5.00", reason: "x" }],
  },
  {
    at: "/tax_codes/0",
    bad: [null, 5],
    good: (o) => [o, { id: "S10", category: "GST", rate: "standard", percent: "15" }],
  },
  { at: "/type", bad: [5, null], good: (o) => [o, "credit_note"] },
  { at: "/tax_codes/0/id", bad: [5, null], good: (o) => [o] },
  { at: "/tax_codes/0/rate", bad: [5, "zero"], good: (o) => [o, "free"] },
  { at: "/tax_codes/0/category", bad: [5, "VAT"], good: (o) => [o] },
  { at: "/tax_codes", bad: [null, 5], good: (o) => [o] },
  {
    at: "/allowances_charges",
    bad: [null, 5],
    good: (o) => [
      o,
      [],
      [
        {
          kind: "allowance",
          amount: "5.00",
          reason: "x",
          tax: { code: "S10", amount: "0.50" },
        },
      ],
    ],
  },
  { at: "/allowances_charges/0/kind", bad: [5, null], good: (o) => [o, "charge"] },
  {
    at: "/allowances_charges/0",
    bad: [null, 5],
    good: (o) => [
      o,
      { kind: "charge", amount: "5.00", reason: "x", tax: { code: "S10", amount: "0.50" } },
    ],
  },
  {
    at: "/taxes/0",
    bad: [null, 5],
    good: (o) => [
      o,
      { code: "S10", base: "100.00", amount: "10.00" },
      { code: "Z", base: "290.00", amount: "0.00" },
    ],
  },
];

const pointerAt = (d: Doc, at: string): [Doc, string] => {
  const keys = at.split("/").slice(1);
  return [keys.slice(0, -1).reduce((o, k) => o?.[k], d), keys.at(-1) as string];
};
const refusalsOf = (d: Doc): readonly Refusal[] => {
  const result = toUbl(d as BookkeeDocument, { target: "pint-aunz@1.1.4" });
  return result.ok ? [] : result.refusals;
};
const key = (r: Refusal) => `${r.rule} ${r.reason} ${r.pointers.join(",")}`;
/** The bad value's own refusals: of its value, at or under its pointer. */
const ownReasons = ["not_a_decimal", "too_many_decimals", "invalid_value", "missing_term"];

test("a bad value adds no refusal, beside any independent fault, in every shape of line figures", () => {
  const wrong: string[] = [];
  let cases = 0;
  for (const [shape, reshape] of SHAPES)
    for (const [fault, apply] of FAULTS)
      for (const position of POSITIONS) {
        const made = () => {
          const d = base();
          reshape(d);
          apply(d);
          return d;
        };
        const [parent, last] = pointerAt(made(), position.at);
        const original = parent?.[last];
        if (original === undefined) continue;
        // The refusals every good value gives, with their pointers.
        const goods = position.good(structuredClone(original)).map((value) => {
          const d = made();
          const [p, k] = pointerAt(d, position.at);
          p[k] = structuredClone(value);
          return new Set(refusalsOf(d).map(key));
        });
        const bads = [...position.bad, ...(position.badFrom?.(structuredClone(original)) ?? [])];
        for (const value of bads) {
          cases++;
          const d = made();
          const [p, k] = pointerAt(d, position.at);
          p[k] = value;
          const own = (r: Refusal) =>
            ownReasons.includes(r.reason) &&
            r.pointers.some((x) => x === position.at || x.startsWith(`${position.at}/`));
          const extra = refusalsOf(d)
            .filter((r) => !own(r))
            .map(key)
            .filter((k) => !goods.every((g) => g.has(k)));
          if (extra.length > 0)
            wrong.push(
              `${shape}; ${fault}; ${position.at} = ${JSON.stringify(value)}: extra [${extra.join("; ")}]`,
            );
        }
      }
  expect(cases).toBeGreaterThan(5000);
  // Two Z codes with a row each are written, as one row: the shape is no fault.
  const twoZ = FAULTS.find(([f]) => f.startsWith("two Z codes"))?.[1] as (d: Doc) => void;
  const zDoc = base();
  twoZ(zDoc);
  expect(refusalsOf(zDoc)).toEqual([]);
  expect(wrong).toEqual([]);
});

describe("a line's text is its own: no bad tax or figure hides its checks, and a bad one hides none", () => {
  type Row = [string, string, readonly string[]];
  const listOf = (change: (d: Doc) => void): Row[] => {
    const d = base();
    change(d);
    return refusalsOf(d).map((r) => [r.rule, r.reason, r.pointers]);
  };
  const noName = (d: Doc) => delete d.lines[0].name;
  const ctrlName = (d: Doc) => (d.lines[0].name = "a\u0001b");
  const ibr025: Row = ["ibr-025", "missing_term", ["/lines/0/name"]];
  const xmlChar: Row = ["xml-char", "invalid_value", ["/lines/0/name"]];
  // Each bad tax on line 0, and its own refusal.
  const taxes = {
    code: [(d) => (d.lines[0].tax.code = "X"), ["ibt-151", "invalid_value", ["/lines/0/tax/code"]]],
    tax5: [(d) => (d.lines[0].tax = 5), ["ibt-151", "invalid_value", ["/lines/0/tax"]]],
    noCode: [
      (d) => delete d.lines[0].tax.code,
      ["aligned-ibrp-050-aunz", "missing_term", ["/lines/0/tax/code"]],
    ],
    gstAbc: [
      (d) => (d.lines[0].tax.amount = "abc"),
      ["decimal", "not_a_decimal", ["/lines/0/tax/amount"]],
    ],
    vat: [
      (d) => (d.tax_codes[0].category = "VAT"),
      ["tax_codes", "invalid_value", ["/tax_codes/0/category"]],
    ],
  } satisfies Record<string, [(d: Doc) => void, Row]>;
  type Tax = keyof typeof taxes;
  const both = (name: (d: Doc) => void, tax: Tax) =>
    listOf((d) => {
      name(d);
      taxes[tax][0](d);
    });
  const own = (tax: Tax) => taxes[tax][1];

  test("each alone: the name's refusal, or the tax's, with nothing else", () => {
    expect(listOf(noName)).toEqual([ibr025]);
    expect(listOf(ctrlName)).toEqual([xmlChar]);
    for (const [tax, refusal] of Object.values(taxes)) expect(listOf(tax)).toEqual([refusal]);
  });

  test("a missing or unwritable name is reported beside a bad tax, as it is alone", () => {
    expect(both(noName, "code")).toEqual([own("code"), ibr025]);
    expect(both(noName, "tax5")).toEqual([own("tax5"), ibr025]);
    expect(both(noName, "noCode")).toEqual([own("noCode"), ibr025]);
    expect(both(noName, "gstAbc")).toEqual([own("gstAbc"), ibr025]);
    expect(both(noName, "vat")).toEqual([own("vat"), ibr025]);
    expect(both(ctrlName, "code")).toEqual([own("code"), xmlChar]);
    expect(both(ctrlName, "tax5")).toEqual([own("tax5"), xmlChar]);
    expect(both(ctrlName, "noCode")).toEqual([own("noCode"), xmlChar]);
    // The XML characters are scanned before the decimals are read.
    expect(both(ctrlName, "gstAbc")).toEqual([xmlChar, own("gstAbc")]);
    expect(both(ctrlName, "vat")).toEqual([own("vat"), xmlChar]);
  });

  test("each other text, id or origin of a line is reported beside a bad tax, as it is alone", () => {
    const C = "a\u0001b";
    const at = (key: string) => `/lines/0/${key}`;
    const fields: [(l: Doc) => void, Row][] = [
      [(l) => (l.description = C), ["xml-char", "invalid_value", [at("description")]]],
      [(l) => (l.sku = C), ["xml-char", "invalid_value", [at("sku")]]],
      [(l) => (l.buyer_item_id = C), ["xml-char", "invalid_value", [at("buyer_item_id")]]],
      [
        (l) => (l.barcode = { scheme: "0160", value: C }),
        ["xml-char", "invalid_value", [at("barcode/value")]],
      ],
      [(l) => (l.barcode = { value: "123" }), ["ibr-064", "missing_term", [at("barcode/scheme")]]],
      [
        (l) => (l.barcode = { scheme: "GTIN", value: "123" }),
        ["ibr-cl-21", "invalid_value", [at("barcode/scheme")]],
      ],
      [(l) => (l.origin_country = "XX"), ["ibr-cl-15", "invalid_value", [at("origin_country")]]],
      [(l) => (l.order_line_ref = C), ["xml-char", "invalid_value", [at("order_line_ref")]]],
      [(l) => (l.id = C), ["xml-char", "invalid_value", [at("id")]]],
    ];
    for (const [change, refusal] of fields) {
      const field = (d: Doc) => change(d.lines[0]);
      expect(listOf(field)).toEqual([refusal]);
      for (const tax of Object.keys(taxes) as Tax[])
        expect([tax, both(field, tax)]).toEqual([
          tax,
          // The XML characters are scanned before the decimals are read.
          refusal[0] === "xml-char" && tax === "gstAbc" ? [refusal, own(tax)] : [own(tax), refusal],
        ]);
    }
  });

  test("a bad tax still hides its line's price check, beside the name's", () => {
    const priceOff = (d: Doc) => (d.lines[0].unit_price = "90.00");
    const ibrp053: Row = [
      "aligned-ibrp-053",
      "arithmetic",
      ["/lines/0/net", "/lines/0/quantity", "/lines/0/unit_price"],
    ];
    expect(listOf(priceOff)).toEqual([ibrp053]);
    expect(
      listOf((d) => {
        noName(d);
        priceOff(d);
      }),
    ).toEqual([ibr025, ibrp053]);
    expect(
      listOf((d) => {
        noName(d);
        priceOff(d);
        d.lines[0].tax.code = "X";
      }),
    ).toEqual([["ibt-151", "invalid_value", ["/lines/0/tax/code"]], ibr025]);
  });

  test("a line's allowances and charges aren't its text: a bad list is still the line's, and hides its net", () => {
    const listOf5 = (d: Doc) => (d.lines[0].allowances_charges = 5);
    const noNet = (d: Doc) => delete d.lines[0].net;
    const ibg27: Row = ["ibg-27", "invalid_value", ["/lines/0/allowances_charges"]];
    expect(listOf(listOf5)).toEqual([ibg27]);
    expect(listOf(noNet)).toEqual([
      ["ibt-131", "missing_term", ["/lines/0/net", "/lines/0/total"]],
    ]);
    expect(
      listOf((d) => {
        listOf5(d);
        noNet(d);
      }),
    ).toEqual([ibg27]);
  });

  test("a line's text, id, barcode or origin of the wrong type hides none of its line's figure checks", () => {
    const gstOff = (d: Doc) => (d.lines[0].tax.amount = "11.00");
    const figures: Row[] = [
      ["ibt-152", "arithmetic", ["/lines/0/tax/amount"]],
      [
        "ibt-117",
        "arithmetic",
        ["/taxes/0/amount", "/lines/0", "/lines/1", "/lines/2", "/allowances_charges/0"],
      ],
    ];
    expect(listOf(gstOff)).toEqual(figures);
    for (const [key, rule] of [
      ["name", "ibt-153"],
      ["description", "ibt-154"],
      ["sku", "ibt-155"],
      ["buyer_item_id", "ibt-156"],
      ["barcode", "ibt-157"],
      ["id", "ibt-126"],
      ["origin_country", "ibt-159"],
      ["order_line_ref", "ibt-132"],
    ] as const) {
      const own: Row = [rule, "invalid_value", [`/lines/0/${key}`]];
      expect(listOf((d) => (d.lines[0][key] = 5))).toEqual([own]);
      expect(
        listOf((d) => {
          gstOff(d);
          d.lines[0][key] = 5;
        }),
      ).toEqual([own, ...figures]);
    }
  });
});

describe("a value that is only spaces is refused beside the other refusals, as it is alone", () => {
  const refusalsAfter = (...changes: ((d: Doc) => void)[]): readonly Refusal[] => {
    const d = base();
    for (const change of changes) change(d);
    return refusalsOf(d);
  };
  const ibr079 = (at: string): Refusal => ({
    rule: "ibr-079",
    reason: "invalid_value",
    kind: "structural",
    pointers: [at],
    message: `The value at ${at} is only spaces: it would be an empty element`,
  });
  const entry = (rule: string, reason: Refusal["reason"], at: string, message: string) =>
    ({ rule, reason, kind: "structural", pointers: [at], message }) as Refusal;
  const noNumber = (d: Doc) => delete d.number;
  const ibt001 = entry(
    "ibt-001",
    "missing_term",
    "/number",
    "The invoice number (ibt-001) is missing and can't be derived",
  );
  const lineTax = (d: Doc) => (d.lines[0].tax.code = "X");
  const ibt151 = entry(
    "ibt-151",
    "invalid_value",
    "/lines/0/tax/code",
    "Line 1's tax code X is not in tax_codes",
  );
  const gstAbc = (d: Doc) => (d.lines[0].tax.amount = "abc");
  const notDecimal = entry(
    "decimal",
    "not_a_decimal",
    "/lines/0/tax/amount",
    "abc is not a decimal in the JSON form: an optional minus, digits with no leading zero, and an optional fraction",
  );
  const charge = (reason: string) => (d: Doc) =>
    (d.lines[0].allowances_charges = [{ kind: "charge", amount: "0.00", reason }]);
  // Each place a blank is written: a line's text, a charge's reason, the
  // header, a party, the payment, and notes joined into one.
  const blanks: [string, (d: Doc) => void, (d: Doc) => void][] = [
    ["/lines/0/description", (d) => (d.lines[0].description = " "), () => {}],
    ["/lines/0/sku", (d) => (d.lines[0].sku = "\t"), () => {}],
    ["/lines/0/allowances_charges/0/reason", charge(" "), () => {}],
    ["/allowances_charges/0/reason", (d) => (d.allowances_charges[0].reason = " "), () => {}],
    ["/references/contract", (d) => (d.references.contract = " "), () => {}],
    ["/supplier/address/locality", (d) => (d.supplier.address.locality = " "), () => {}],
    ["/buyer/contact/name", (d) => (d.buyer.contact = { name: " " }), () => {}],
    [
      "/payment/means/0/account/name",
      (d) => (d.payment = { means: [{ code: "30", account: { id: "123456", name: " " } }] }),
      () => {},
    ],
    ["/notes", (d) => (d.notes = [" ", "\n"]), () => {}],
  ];
  const filled: Record<string, (d: Doc) => void> = {
    "/lines/0/description": (d) => (d.lines[0].description = "A description"),
    "/lines/0/sku": (d) => (d.lines[0].sku = "SKU-1"),
    "/lines/0/allowances_charges/0/reason": charge("Fee"),
    "/allowances_charges/0/reason": (d) => (d.allowances_charges[0].reason = "Other"),
    "/references/contract": (d) => (d.references.contract = "C-1"),
    "/supplier/address/locality": (d) => (d.supplier.address.locality = "Ultimo"),
    "/buyer/contact/name": (d) => (d.buyer.contact = { name: "Accounts" }),
    "/payment/means/0/account/name": (d) =>
      (d.payment = { means: [{ code: "30", account: { id: "123456", name: "Supplier" } }] }),
    "/notes": (d) => (d.notes = [" ", "A note"]),
  };

  test("alone, each is ibr-079 at its value, once, and a value given is no refusal", () => {
    for (const [at, blank] of blanks) {
      expect([at, refusalsAfter(blank)]).toEqual([at, [ibr079(at)]]);
      expect([at, refusalsAfter(filled[at] as (d: Doc) => void)]).toEqual([at, []]);
    }
  });

  test("beside a missing invoice number, each is reported as it is alone", () => {
    expect(refusalsAfter(noNumber)).toEqual([ibt001]);
    for (const [at, blank] of blanks)
      expect([at, refusalsAfter(blank, noNumber)]).toEqual([at, [ibt001, ibr079(at)]]);
    // A value given adds nothing beside it.
    for (const [at, fill] of Object.entries(filled))
      expect([at, refusalsAfter(fill, noNumber)]).toEqual([at, [ibt001]]);
  });

  test("beside a bad tax or a GST that isn't a decimal, each is reported as it is alone", () => {
    for (const [at, blank] of blanks) {
      expect([at, refusalsAfter(blank, lineTax)]).toEqual([at, [ibt151, ibr079(at)]]);
      expect([at, refusalsAfter(blank, gstAbc)]).toEqual([at, [notDecimal, ibr079(at)]]);
    }
  });

  test("two blanks and a missing number: each blank once, after the refusals found before writing", () => {
    expect(
      refusalsAfter(
        (d) => (d.lines[0].description = " "),
        (d) => (d.lines[2].description = " "),
        (d) => (d.supplier.address.locality = " "),
        noNumber,
      ),
    ).toEqual([
      ibt001,
      ibr079("/supplier/address/locality"),
      ibr079("/lines/0/description"),
      ibr079("/lines/2/description"),
    ]);
  });

  test("a blank refused under its own rule is refused under that rule alone, beside others too", () => {
    const blankUnit = (d: Doc) => (d.lines[0].unit_code = " ");
    const ibrCl23 = entry(
      "ibr-cl-23",
      "invalid_value",
      "/lines/0/unit_code",
      `The unit code " " isn't on PINT A-NZ's list`,
    );
    expect(refusalsAfter(blankUnit)).toEqual([ibrCl23]);
    expect(refusalsAfter(blankUnit, noNumber)).toEqual([ibt001, ibrCl23]);
    // A blank item name is a missing one (ibr-025), not an empty element.
    const ibr025 = entry(
      "ibr-025",
      "missing_term",
      "/lines/0/name",
      "Line 1's item name (ibt-153) is missing and can't be derived",
    );
    expect(refusalsAfter((d) => (d.lines[0].name = " "))).toEqual([ibr025]);
    expect(refusalsAfter((d) => (d.lines[0].name = " "), noNumber)).toEqual([ibt001, ibr025]);
  });

  test("a blank is reported beside what a kept fragment fails", () => {
    const NS =
      'xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2" ' +
      'xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2"';
    const kept = (d: Doc) =>
      (d.ext = {
        "org.peppol": {
          unmapped: [
            {
              path: "/Invoice/cac:AdditionalDocumentReference",
              xml: `<cac:AdditionalDocumentReference ${NS}><cbc:ID> </cbc:ID></cac:AdditionalDocumentReference>`,
            },
          ],
        },
      });
    const keptRefusals = [
      entry(
        "ibr-079",
        "invalid_value",
        "/ext/org.peppol/unmapped/0",
        "A kept fragment holds an empty ID: PINT A-NZ refuses an empty element",
      ),
      entry(
        "ibr-052",
        "missing_term",
        "/ext/org.peppol/unmapped/0",
        "A kept additional document reference has no ID",
      ),
    ];
    const blank = (d: Doc) => (d.lines[0].description = " ");
    expect(refusalsAfter(kept)).toEqual(keptRefusals);
    expect(refusalsAfter(kept, blank)).toEqual([...keptRefusals, ibr079("/lines/0/description")]);
    // The kept fragments' findings, then the blanks, with other refusals or not.
    expect(refusalsAfter(kept, blank, noNumber)).toEqual([
      ibt001,
      ...keptRefusals,
      ibr079("/lines/0/description"),
    ]);
  });

  test("a blank a bad value hides as it hides other checks is not reported", () => {
    const blankStart = (d: Doc) => (d.lines[0].period = { start: "  " });
    expect(refusalsAfter(blankStart)).toEqual([
      entry(
        "ibt-134",
        "invalid_value",
        "/lines/0/period/start",
        `"  " (ibt-134) isn't a date the UBL schema reads: give YYYY-MM-DD`,
      ),
    ]);
    // With the line's tax code missing, its other checks are the code's.
    expect(refusalsAfter(blankStart, (d) => delete d.lines[0].tax.code)).toEqual([
      entry(
        "aligned-ibrp-050-aunz",
        "missing_term",
        "/lines/0/tax/code",
        "The value at /lines/0/tax/code, which the document types require, (ibt-151) is missing and can't be derived",
      ),
    ]);
  });

  test("a blank refused under its own rules is not refused as an empty element too", () => {
    const blankCurrency = (d: Doc) => (d.currency = "  ");
    const currency = ["ibr-cl-04", "ibr-cl-03"].map((rule) =>
      entry(rule, "invalid_value", "/currency", `The currency "  " isn't on PINT A-NZ's list`),
    );
    expect(refusalsAfter(blankCurrency)).toEqual(currency);
    expect(refusalsAfter(blankCurrency, noNumber)).toEqual([ibt001, ...currency]);
    expect(refusalsAfter(blankCurrency, lineTax)).toEqual([ibt151, ...currency]);
  });

  test("a refusal of a sum or a list hides none of the blanks in it", () => {
    const netOff = (d: Doc) => (d.lines[0].net = "999.99");
    const sums: Refusal[] = [
      {
        rule: "ibt-152",
        reason: "arithmetic",
        kind: "invoice_invalid",
        pointers: ["/lines/0/tax/amount"],
        message: "Line 1's GST is 10.00; its net 999.99 × 10% is 100.00, more than 0.01 away",
      },
      {
        rule: "ibr-co-10",
        reason: "arithmetic",
        kind: "invoice_invalid",
        pointers: ["/totals/lines", "/lines"],
        message: "/totals/lines is 300.00; the formula gives 1199.99",
      },
      {
        rule: "aligned-ibrp-s-08-aunz",
        reason: "arithmetic",
        kind: "invoice_invalid",
        pointers: ["/taxes/0/base", "/lines"],
        message: "/taxes/0/base is 290.00; the formula gives 1189.99",
      },
    ];
    const blanks = [
      (d: Doc) => (d.lines[2].description = "  "),
      (d: Doc) => (d.lines[0].sku = "  "),
    ];
    expect(refusalsAfter(netOff)).toEqual(sums);
    expect(refusalsAfter(netOff, ...blanks)).toEqual([
      ...sums,
      ibr079("/lines/0/sku"),
      ibr079("/lines/2/description"),
    ]);
  });

  test("a blank is reported beside another blank value refused, and a sales order beside a bad tax", () => {
    const account = (id: string) => (d: Doc) =>
      (d.payment = { means: [{ code: "30", account: { id, branch: "  " } }] });
    const branch = ibr079("/payment/means/0/account/branch");
    expect(refusalsAfter(account("123456"))).toEqual([branch]);
    expect(refusalsAfter(account(" "))).toEqual([
      entry(
        "aligned-ibrp-016",
        "missing_term",
        "/payment/means/0/account/id",
        "The payment account identifier (ibt-084) is missing and can't be derived",
      ),
      branch,
    ]);
    const salesOrder = (d: Doc) => {
      d.references.purchase_order = "PO-1";
      d.references.sales_order = "  ";
    };
    expect(refusalsAfter(salesOrder)).toEqual([ibr079("/references/sales_order")]);
    expect(refusalsAfter(salesOrder, lineTax)).toEqual([ibt151, ibr079("/references/sales_order")]);
  });

  test("a blank that a refused value chooses the writing of is hidden: it would add a refusal", () => {
    // A payment means' code chooses what it writes: BPAY writes its biller
    // code and no account, a credit transfer (30) its account, and refuses a
    // blank account id under aligned-ibrp-016.
    const means = (code: string, rest: object) => (d: Doc) =>
      (d.payment = { means: [{ code, ...rest }] });
    const bpay = { bpay: { biller_code: " " } };
    const account = { account: { id: "123456", name: " " } };
    const offList = (code: string) =>
      entry(
        "ibr-cl-16",
        "invalid_value",
        "/payment/means/0/code",
        `Payment means code ${code} isn't on PINT A-NZ's list`,
      );
    expect(refusalsAfter(means("XX", bpay))).toEqual([offList("XX")]);
    expect(refusalsAfter(means("BPAY ", bpay))).toEqual([offList("BPAY ")]);
    expect(refusalsAfter(means("XX", account))).toEqual([offList("XX")]);
    expect(refusalsAfter(means("BPAY ", account))).toEqual([offList("BPAY ")]);
    // No code on the list gives an empty element for the biller code, and BPAY no account name.
    expect(refusalsAfter(means("30", bpay))).toEqual([
      entry(
        "aligned-ibrp-018",
        "missing_term",
        "/payment/means/0/account/id",
        "The payment account identifier (ibt-084) is missing and can't be derived",
      ),
    ]);
    expect(refusalsAfter(means("Z01", bpay))).toEqual([]);
    expect(refusalsAfter(means("BPAY", bpay))).toEqual([
      entry(
        "aligned-ibrp-016",
        "missing_term",
        "/payment/means/0/bpay/biller_code",
        "The BPAY biller code (ibt-084) is missing and can't be derived",
      ),
    ]);
    expect(refusalsAfter(means("BPAY", { ...account, bpay: { biller_code: "12345" } }))).toEqual(
      [],
    );
    // The buyer's identifiers choose whether the customer account is its one
    // identifier or a second one (ibr-sr-16).
    const ids = (d: Doc) => {
      d.buyer.identifiers = [{ scheme: "seller_assigned", value: "CUST-1" }];
      d.references.customer_account = "  ";
    };
    expect(refusalsAfter(ids)).toEqual([
      {
        rule: "ibr-sr-16",
        reason: "invalid_value",
        kind: "structural",
        pointers: ["/buyer/identifiers/0", "/references/customer_account"],
        message: "The buyer would have 2 identifiers (ibt-046): PINT A-NZ allows one",
      },
    ]);
    // A wallet or BPAY details outside the types are read as absent: the
    // means would take the account's branch, which a good one doesn't.
    const typed = (at: string) =>
      entry("ibg-16", "invalid_value", at, `The value at ${at} isn't one the document types allow`);
    for (const wallet of [5, null, []])
      expect(
        refusalsAfter(means("ZZZ", { account: { id: "123456", name: "  " }, wallet })),
      ).toEqual([typed("/payment/means/0/wallet")]);
    expect(
      refusalsAfter(
        (d) => (d.payment = { means: [{ account: { id: "123456", name: "  " }, wallet: 5 }] }),
      ),
    ).toEqual([typed("/payment/means/0/wallet")]);
    expect(
      refusalsAfter(
        (d) => (d.payment = { means: [{ account: { id: "123", name: "  " }, bpay: 5 }] }),
      ),
    ).toEqual([typed("/payment/means/0/bpay")]);
    // A buyer outside the types has no identifiers to count the account with.
    expect(
      refusalsAfter((d) => {
        d.references.customer_account = "  ";
        d.buyer = 5;
      }),
    ).toEqual([
      entry(
        "ibg-07",
        "invalid_value",
        "/buyer",
        "The value at /buyer isn't one the document types allow",
      ),
    ]);
    expect(refusalsAfter(ids, (d) => (d.buyer.identifiers[0].scheme = "999.99"))).toEqual([
      entry(
        "ibr-cl-10",
        "invalid_value",
        "/buyer/identifiers/0/scheme",
        `The identifier scheme "999.99" has no ISO 6523 code PINT A-NZ takes there`,
      ),
    ]);
  });
});

describe("a line's unit code and extensions, and an allowance's or charge's reason, are their own", () => {
  const refusalsAfter = (...changes: ((d: Doc) => void)[]): readonly Refusal[] => {
    const d = base();
    for (const change of changes) change(d);
    return refusalsOf(d);
  };
  const entry = (rule: string, reason: Refusal["reason"], at: string, message: string) =>
    ({ rule, reason, kind: "structural", pointers: [at], message }) as Refusal;
  const C = "a\u0001b";
  const xmlChar = (at: string) =>
    entry("xml-char", "invalid_value", at, "The value has a character XML can't hold");
  const typed = (rule: string, at: string) =>
    entry(rule, "invalid_value", at, `The value at ${at} isn't one the document types allow`);
  const charge = (ac: object) => (d: Doc) =>
    (d.lines[0].allowances_charges = [{ kind: "charge", amount: "0.00", ...ac }]);
  // Each bad tax of line 0, of the document allowance, and its own refusal.
  const lineTaxes: [(d: Doc) => void, Refusal][] = [
    [
      (d) => (d.lines[0].tax.code = "X"),
      entry(
        "ibt-151",
        "invalid_value",
        "/lines/0/tax/code",
        "Line 1's tax code X is not in tax_codes",
      ),
    ],
    [(d) => (d.lines[0].tax = 5), typed("ibt-151", "/lines/0/tax")],
  ];
  const acTaxes: [(d: Doc) => void, Refusal][] = [
    [
      (d) => (d.allowances_charges[0].tax.code = "X"),
      entry(
        "ibt-095",
        "invalid_value",
        "/allowances_charges/0/tax/code",
        "Document allowance 1's tax code X is not in tax_codes",
      ),
    ],
    [(d) => (d.allowances_charges[0].tax = 5), typed("ibt-095", "/allowances_charges/0/tax")],
  ];
  const line = "/lines/0";
  const lineReason = "/lines/0/allowances_charges/0/reason";
  const acReason = "/allowances_charges/0/reason";
  // Each field's faults, refused alone, and the taxes that once hid them.
  const fields: [(d: Doc) => void, Refusal, [(d: Doc) => void, Refusal][]][] = [
    [(d) => (d.lines[0].unit_code = C), xmlChar(`${line}/unit_code`), lineTaxes],
    [
      (d) => (d.lines[0].unit_code = "XXX"),
      entry(
        "ibr-cl-23",
        "invalid_value",
        `${line}/unit_code`,
        `The unit code "XXX" isn't on PINT A-NZ's list`,
      ),
      lineTaxes,
    ],
    [
      (d) => (d.lines[0].ext = { "org.peppol": {} }),
      entry(
        "unmapped",
        "invalid_value",
        `${line}/ext/org.peppol`,
        "Line 1's org.peppol holds nothing: kept fragments are the document's",
      ),
      lineTaxes,
    ],
    [charge({ reason: C }), xmlChar(lineReason), lineTaxes],
    [
      charge({}),
      entry(
        "ibr-044",
        "missing_term",
        lineReason,
        "The charge's reason (ibt-144) or reason code is missing",
      ),
      lineTaxes,
    ],
    [(d) => (d.allowances_charges[0].reason = C), xmlChar(acReason), acTaxes],
    [
      (d) => delete d.allowances_charges[0].reason,
      entry(
        "ibr-033",
        "missing_term",
        acReason,
        "The allowance's reason (ibt-097) or reason code is missing",
      ),
      acTaxes,
    ],
  ];

  test("each alone: its own refusal, or the tax's, with nothing else", () => {
    for (const [field, refusal] of fields) expect(refusalsAfter(field)).toEqual([refusal]);
    for (const [tax, refusal] of [...lineTaxes, ...acTaxes])
      expect(refusalsAfter(tax)).toEqual([refusal]);
  });

  test("each is reported beside a bad tax of its line or allowance, as it is alone", () => {
    for (const [field, refusal, taxes] of fields)
      for (const [tax, own] of taxes)
        expect([refusal.pointers, refusalsAfter(field, tax)]).toEqual([
          refusal.pointers,
          [own, refusal],
        ]);
  });

  test("a charge's reason given, a unit code on the list and the caller's own extensions are no refusal", () => {
    expect(
      refusalsAfter(
        charge({ reason: "Fee" }),
        (d) => (d.lines[0].unit_code = "EA"),
        (d) => (d.lines[0].ext = { "com.example": { note: "x" } }),
      ),
    ).toEqual([]);
  });

  test("a line's extensions of the wrong type hide none of its line's figure checks", () => {
    const gstOff = (d: Doc) => (d.lines[0].tax.amount = "11.00");
    const figures: Refusal[] = [
      {
        rule: "ibt-152",
        reason: "arithmetic",
        kind: "invoice_invalid",
        pointers: ["/lines/0/tax/amount"],
        message: "Line 1's GST is 11.00; its net 100.00 × 10% is 10.00, more than 0.01 away",
      },
      {
        rule: "ibt-117",
        reason: "arithmetic",
        kind: "invoice_invalid",
        pointers: ["/taxes/0/amount", "/lines/0", "/lines/1", "/lines/2", "/allowances_charges/0"],
        message:
          "Tax breakdown 1's GST is 29.00; the GST of the items at 10%, less allowances and plus charges, sums to 30.00, more than 0.01 an item away (4 items)",
      },
    ];
    const ext5 = (d: Doc) => (d.lines[0].ext = 5);
    expect(refusalsAfter(gstOff)).toEqual(figures);
    expect(refusalsAfter(ext5)).toEqual([typed("type", "/lines/0/ext")]);
    expect(refusalsAfter(ext5, gstOff)).toEqual([typed("type", "/lines/0/ext"), ...figures]);
  });
});

test("blanks beside refused payment means codes are sorted out in linear time", () => {
  // n means with a code off the list and a blank account name, each hidden,
  // and n lines with a blank description, each reported.
  const made = new Map<number, Doc>();
  const docOf = (n: number): Doc => {
    let d = made.get(n);
    if (d === undefined) {
      d = base();
      d.payment = {
        terms: "30 days",
        means: Array.from({ length: n }, () => ({ code: "XX", account: { id: "1", name: " " } })),
      };
      d.lines.push(
        ...Array.from({ length: n }, () => ({
          name: "Item",
          description: " ",
          quantity: "1",
          net: "0.00",
          tax: { code: "S10", amount: "0.00" },
        })),
      );
      made.set(n, d);
    }
    return d;
  };
  const blanksAt = (n: number) => {
    const result = toUbl(docOf(n) as BookkeeDocument, { target: "pint-aunz@1.1.4" });
    return result.ok ? -1 : result.refusals.filter((r) => r.rule === "ibr-079").length;
  };
  expect(blanksAt(3)).toBe(3);
  // Eight times the size: about 9 times as long here, where one pattern a
  // refused code, tried on every blank, took about 50 times (6.6 s at 12,000).
  expect(growth(blanksAt, 1500)).toBeLessThan(24);
  // About 0.5 s on an idle 12-core machine and 2.2 s on an idle 4-core one;
  // the growth limit above is what the quadratic code fails. This limit only
  // catches a hang, with room for a 4-core machine under heavy load.
  expect(bestMs(() => blanksAt(12_000))).toBeLessThan(40_000);
});
