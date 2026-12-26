/**
 * The figures of each line and document allowance or charge (issue #41).
 *
 * An item gives one of three forms, and its tax category and rate:
 * - A: `net` (an allowance or charge's `amount`), and the percent;
 * - B: `net` and `tax.amount`;
 * - C: `total`, with `tax.amount` or the percent.
 *
 * The figures a form leaves out follow by one fixed calculation: two of net,
 * GST and total give the third exactly, and a total with only the percent
 * gives GST = total × r / (1 + r), rounded half away from zero, and
 * net = total − GST. A form A item derives no GST: its rate's GST is
 * accounted for at the rate's row.
 */
import { categoryCode } from "./arithmetic";
import {
  abs,
  add,
  compare,
  type Decimal,
  divide,
  format,
  multiply,
  parseDecimal,
  round,
  subtract,
  within,
} from "./decimal";
import type { AllowanceCharge, Line, LineTax } from "./document";
import type { DerivedTerm } from "./report";

const ZERO: Decimal = { units: 0n, scale: 0 };
const CENT: Decimal = { units: 1n, scale: 2 };
const HUNDRED: Decimal = { units: 100n, scale: 0 };
/** Categories whose GST is 0.00, with an implied rate of 0. */
const ZERO_RATED = new Set(["Z", "E", "G", "O"]);

export type Form = "A" | "B" | "C";

/** A refusal found at an item. */
export interface ItemRefusal {
  rule: string;
  reason: "arithmetic" | "invalid_value";
  pointers: string[];
  message: string;
}

/** A line or document allowance or charge, with its figures resolved. */
export interface Item {
  kind: "line" | "allowance" | "charge";
  /** The item's JSON Pointer: `/lines/0`, `/allowances_charges/1`. */
  at: string;
  /** "Line 1", "Document charge 2". */
  label: string;
  /** −1 for an allowance, which comes off the totals. */
  sign: 1n | -1n;
  code: string;
  /** The item's tax category, with the rate of 0 Z, E and G imply. */
  tax: LineTax;
  /** The rate in percent: the given one, or 0 for Z, E, G and O. */
  rate?: Decimal;
  form: Form;
  net?: Decimal;
  gst?: Decimal;
  total?: Decimal;
  /** Form C given with only the percent: its net may move by a cent. */
  movable: boolean;
  /** For a movable item, its net before rounding: total × 100 / (100 + r). */
  exactNet?: Decimal;
  /** Where each figure is in the input. */
  pointers: { net: string; gst: string; total: string; percent: string };
  /** The given figures the item's GST comes from, when it has one. */
  gstFrom: string[];
  /** The business terms of the item's net, category and rate. */
  terms: { net: string; category: string; rate: string };
}

function dec(value: string | undefined): Decimal | undefined {
  return typeof value !== "string" ? undefined : (parseDecimal(value) ?? undefined);
}

interface ItemInput {
  kind: Item["kind"];
  at: string;
  label: string;
  net?: string;
  tax?: LineTax;
  total?: string;
  netField: "net" | "amount";
  /** Where the total is: `net` in the deprecated 0.2.x GST-inclusive reading. */
  totalField?: "net";
  terms: Item["terms"];
}

/**
 * Resolve one item. `undefined` when it has no category (refused by the
 * caller) or gives no complete form (refused here).
 */
function resolve(
  input: ItemInput,
  refusals: ItemRefusal[],
  derived: DerivedTerm[],
): Item | undefined {
  const code = categoryCode(input.tax);
  const pointers = {
    net: `${input.at}/${input.netField}`,
    gst: `${input.at}/tax/amount`,
    total: `${input.at}/${input.totalField ?? "total"}`,
    percent: `${input.at}/tax/percent`,
  };
  const given = dec(input.tax?.percent);
  // Every item needs a category, and a percent unless it is Z, E, G or O,
  // which imply 0: each is refused by the caller when missing.
  if (code === undefined || (!ZERO_RATED.has(code) && given === undefined)) return undefined;
  const rate = given ?? ZERO;
  const net = dec(input.net);
  const gst = dec(input.tax?.amount);
  const total = dec(input.total);
  const item: Item = {
    kind: input.kind,
    at: input.at,
    label: input.label,
    sign: input.kind === "allowance" ? -1n : 1n,
    code,
    tax: input.tax as LineTax,
    rate,
    form: "A",
    movable: false,
    pointers,
    gstFrom: [],
    terms: input.terms,
  };
  const derive = (term: string, value: Decimal, reason: string, pointer: string) =>
    derived.push({ ibt: term, value: format(value), reason, pointer });
  if (net !== undefined && gst !== undefined) {
    item.form = "B";
    item.net = net;
    item.gst = gst;
    item.total = add(net, gst);
    item.gstFrom = [pointers.gst];
    if (total === undefined) derive("total", item.total, "The net plus the GST", pointers.total);
    else if (compare(item.total, total) !== 0)
      refusals.push({
        rule: input.terms.net,
        reason: "arithmetic",
        pointers: [pointers.net, pointers.gst, pointers.total],
        message: `${input.label}'s net ${format(net)} + GST ${format(gst)} is ${format(item.total)}, not its total ${format(total)}`,
      });
  } else if (total !== undefined && gst !== undefined) {
    item.form = "C";
    item.total = total;
    item.gst = gst;
    item.net = subtract(total, gst);
    item.gstFrom = [pointers.gst];
    derive(input.terms.net, item.net, "The total less the GST", pointers.net);
  } else if (net !== undefined && total !== undefined) {
    item.form = "B";
    item.net = net;
    item.total = total;
    item.gst = subtract(total, net);
    item.gstFrom = [pointers.net, pointers.total];
    derive("tax.amount", item.gst, "The total less the net", pointers.gst);
  } else if (total !== undefined && add(HUNDRED, rate).units === 0n) {
    // At −100% a GST-inclusive amount has no net: total × r / (1 + r) is undefined.
    refusals.push({
      rule: input.terms.rate,
      reason: "invalid_value",
      pointers: [pointers.percent],
      message: `${input.label}'s rate of ${format(rate)}% leaves its GST-inclusive amount ${format(total)} with no net: give its net or GST`,
    });
    return undefined;
  } else if (total !== undefined && rate !== undefined) {
    item.form = "C";
    item.total = total;
    const share = divide(multiply(total, rate), add(HUNDRED, rate), 10);
    item.gst = round(share, 2);
    item.net = subtract(total, item.gst);
    item.movable = code === "S" && rate.units !== 0n;
    item.exactNet = subtract(total, share);
    // Z, E, G and O imply their rate: the GST comes from the category.
    item.gstFrom = [pointers.total, ZERO_RATED.has(code) ? `${input.at}/tax` : pointers.percent];
    // A movable item's figures are recorded once its net has moved.
    if (!item.movable) {
      derive(
        "tax.amount",
        item.gst,
        "The total × r / (1 + r), rounded half away from zero",
        pointers.gst,
      );
      derive(input.terms.net, item.net, "The total less the GST", pointers.net);
    }
  } else if (net !== undefined) {
    item.net = net;
    if (ZERO_RATED.has(code)) {
      item.total = net;
      item.gst = { units: 0n, scale: 2 };
    }
  } else {
    // No net and no total: refused by the caller.
    return undefined;
  }
  // A given GST is within 0.01 of net × rate, and 0.00 in Z, E, G and O,
  // as is one that is the difference of a given net and total. Only a GST
  // worked out from the percent alone, or moved by a cent, is exempt.
  const zero = ZERO_RATED.has(code);
  const fromNetAndTotal = gst === undefined && net !== undefined && total !== undefined;
  if (item.gst !== undefined && (gst !== undefined || fromNetAndTotal)) {
    const expected = round(divide(multiply(item.net as Decimal, rate), HUNDRED, 10), 2);
    const shown = fromNetAndTotal
      ? `its net ${format(item.net as Decimal)} and total ${format(item.total as Decimal)} differ by ${format(item.gst)}`
      : `its GST is ${format(item.gst)}`;
    if (!within(item.gst, zero ? ZERO : expected, zero ? ZERO : CENT))
      refusals.push({
        rule: zero ? input.terms.category : input.terms.rate,
        reason: "arithmetic",
        pointers: fromNetAndTotal ? [pointers.net, pointers.total] : [pointers.gst],
        message: zero
          ? `${input.label} is in category ${code}, with no GST; ${shown}`
          : `${input.label}'s GST is ${format(item.gst)}${fromNetAndTotal ? ", its total less its net" : ""}; its net ${format(item.net as Decimal)} × ${format(rate)}% is ${format(expected)}, more than 0.01 away`,
      });
  }
  return item;
}

/**
 * Each line's and document allowance or charge's figures. In a 0.2.x
 * document with `prices_include_tax`, a line with no `total` and no
 * `tax.amount` holds its GST-inclusive amount in `net` (deprecated): it is
 * read as form C, with that amount as its total. A document allowance or
 * charge's amount stays GST-exclusive.
 */
export function itemsOf(
  lines: readonly Line[],
  acs: readonly AllowanceCharge[],
  pricesIncludeTax: boolean,
): { items: (Item | undefined)[]; refusals: ItemRefusal[]; derived: DerivedTerm[] } {
  const refusals: ItemRefusal[] = [];
  const derived: DerivedTerm[] = [];
  const items = [
    ...lines.map((line, i) => {
      const inclusive =
        pricesIncludeTax && line.total === undefined && line.tax?.amount === undefined;
      return resolve(
        {
          kind: "line",
          at: `/lines/${i}`,
          label: `Line ${i + 1}`,
          net: inclusive ? undefined : line.net,
          total: inclusive ? line.net : line.total,
          ...(inclusive ? { totalField: "net" as const } : {}),
          tax: line.tax,
          netField: "net",
          terms: { net: "ibt-131", category: "ibt-151", rate: "ibt-152" },
        },
        refusals,
        derived,
      );
    }),
    ...acs.map((ac, i) =>
      resolve(
        {
          kind: ac.kind,
          at: `/allowances_charges/${i}`,
          label: `Document ${ac.kind} ${i + 1}`,
          net: ac.amount,
          total: ac.total,
          tax: ac.tax,
          netField: "amount",
          terms:
            ac.kind === "charge"
              ? { net: "ibt-099", category: "ibt-102", rate: "ibt-103" }
              : { net: "ibt-092", category: "ibt-095", rate: "ibt-096" },
        },
        refusals,
        derived,
      ),
    ),
  ];
  return { items, refusals, derived };
}

/**
 * Move the nets of form C items given with only the percent by a cent each
 * at most, to make the items' signed nets sum to `target` (issue #41, check
 * 4). The cents go by largest rounding remainder, then item order. A net
 * never moves to 0.00, to the other sign, or past its total; its GST moves
 * the other way, so its total is unchanged. `false` when that can't meet
 * the target, and nothing moves.
 */
export function moveNets(items: readonly Item[], target: Decimal): boolean {
  const signed = (item: Item, d: Decimal) =>
    item.sign < 0n ? { units: -d.units, scale: d.scale } : d;
  const now = items.reduce((s, item) => add(s, signed(item, item.net as Decimal)), ZERO);
  const missing = round(subtract(target, now), 2).units;
  if (missing === 0n) return true;
  const step = missing < 0n ? -1n : 1n;
  const size = (units: bigint) => (units < 0n ? -units : units);
  const order = items
    .map((item, i) => ({ item, i }))
    .filter(({ item }) => {
      if (!item.movable) return false;
      const value = round(signed(item, item.net as Decimal), 2).units;
      const next = value + step;
      const limit = round(item.total as Decimal, 2).units;
      return next !== 0n && next < 0n === value < 0n && size(next) <= size(limit);
    })
    .map(({ item, i }) => ({
      item,
      i,
      remainder: signed(item, subtract(item.exactNet as Decimal, item.net as Decimal)),
    }))
    .sort(
      (a, b) =>
        (step > 0n ? compare(b.remainder, a.remainder) : compare(a.remainder, b.remainder)) ||
        a.i - b.i,
    );
  if (size(missing) > BigInt(order.length)) return false;
  for (const { item } of order.slice(0, Number(size(missing)))) {
    const cent = { units: step * item.sign, scale: 2 };
    item.net = add(item.net as Decimal, cent);
    item.gst = subtract(item.total as Decimal, item.net);
  }
  return true;
}

/** Record the figures of form C items given with only the percent. */
export function derivedOfMovable(items: readonly Item[]): DerivedTerm[] {
  return items.flatMap((item) =>
    item.movable
      ? [
          {
            ibt: "tax.amount",
            value: format(item.gst as Decimal),
            reason: "The total × r / (1 + r), rounded half away from zero",
            pointer: item.pointers.gst,
          },
          {
            ibt: item.terms.net,
            value: format(item.net as Decimal),
            reason: "The total less the GST",
            pointer: item.pointers.net,
          },
        ]
      : [],
  );
}

/** A tax category and rate's items. */
export interface RateGroup {
  code: string;
  rate?: Decimal;
  items: Item[];
  /** The signed sum of the items' nets. */
  base: Decimal;
  /**
   * The rate's GST when the items fix it: every item gives or derives its
   * GST (forms B and C), or the category has none (Z, E, G, O). Otherwise
   * the rate is open.
   */
  fixed?: Decimal;
}

/** The items grouped by category and rate, in the order first seen. */
export function groupsOf(items: readonly Item[]): RateGroup[] {
  const groups: RateGroup[] = [];
  for (const item of items) {
    const rate = item.code === "O" ? undefined : item.rate;
    // Z, E, G and O: one row a category, as PINT sums them (z-08 and the rest).
    let group = groups.find(
      (g) =>
        g.code === item.code &&
        (ZERO_RATED.has(item.code) || compare(g.rate as Decimal, rate as Decimal) === 0),
    );
    if (group === undefined) {
      group = { code: item.code, rate, items: [], base: ZERO };
      groups.push(group);
    }
    group.items.push(item);
    const net = item.net as Decimal;
    group.base = item.sign < 0n ? subtract(group.base, net) : add(group.base, net);
  }
  for (const group of groups) {
    if (ZERO_RATED.has(group.code)) group.fixed = { units: 0n, scale: 2 };
    else if (group.items.every((item) => item.gst !== undefined))
      group.fixed = group.items.reduce(
        (s, item) =>
          item.sign < 0n ? subtract(s, item.gst as Decimal) : add(s, item.gst as Decimal),
        { units: 0n, scale: 2 } as Decimal,
      );
  }
  return groups;
}

/** base × rate ÷ 100 exactly, and rounded half away from zero to the cent. */
export function shareOf(group: RateGroup): { share: Decimal; worked: Decimal } {
  const rate = group.rate ?? ZERO;
  const share = divide(multiply(group.base, rate), HUNDRED, 10);
  return { share, worked: round(share, 2) };
}

/**
 * The cents that make open rates' taxable amount × rate, each rounded, sum to
 * `gst` (issue #41, check 3): at most a cent a rate, by largest rounding
 * remainder in the cent's direction, then larger taxable amount, then order.
 * A cent never takes a rate's GST to the other sign from its taxable amount.
 * `undefined` when that can't meet `gst`.
 */
export function centsOf(gst: Decimal, open: readonly RateGroup[]): Decimal[] | undefined {
  const shares = open.map(shareOf);
  const worked = shares.reduce((s, x) => add(s, x.worked), ZERO);
  const missing = round(subtract(gst, worked), 2).units;
  const cents = open.map(() => ({ units: 0n, scale: 2 }) as Decimal);
  if (missing === 0n) return cents;
  const step = missing < 0n ? -1n : 1n;
  const count = missing < 0n ? -missing : missing;
  const order = open
    .map((g, k) => {
      const { share, worked } = shares[k] as { share: Decimal; worked: Decimal };
      const remainder = subtract(share, worked);
      return {
        k,
        g,
        worked,
        remainder: step < 0n ? { ...remainder, units: -remainder.units } : remainder,
      };
    })
    .filter(({ g, worked }) => {
      const next = round(worked, 2).units + step;
      return next === 0n || g.base.units === 0n || next < 0n === g.base.units < 0n;
    })
    .sort(
      (a, b) =>
        compare(b.remainder, a.remainder) || compare(abs(b.g.base), abs(a.g.base)) || a.k - b.k,
    );
  if (count > BigInt(order.length)) return undefined;
  for (const { k } of order.slice(0, Number(count))) cents[k] = { units: step, scale: 2 };
  return cents;
}
