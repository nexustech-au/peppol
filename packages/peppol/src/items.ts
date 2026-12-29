/**
 * The figures of each line and document allowance or charge (issue #43).
 *
 * An item gives a tax code, and its net (an allowance's or charge's
 * `amount`) or its total, and optionally its GST (`tax.amount`):
 * - net and GST, or total and GST: the third is net + GST = total;
 * - net alone: its GST is net × the code's percent;
 * - total alone: its GST is total × percent ÷ (100 + percent), its net
 *   total − GST;
 * - net and total: its GST is total − net.
 * A filled-in GST is rounded half away from zero to the currency's decimals,
 * and recorded. A GST alone, or no figure, is refused. When all three are
 * given they agree exactly. The GST is within one minor unit of the
 * currency (0.01 in AUD, 0.001 in BHD at 1.1.4) of net × the code's
 * percent, and 0.00 in categories Z, E, G and O.
 */
import { categoryCode, decimalKey, type ResolvedTax } from "./arithmetic";
import {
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
import type { DerivedTerm } from "./report";

const ZERO: Decimal = { units: 0n, scale: 0 };
const ZERO_CENTS: Decimal = { units: 0n, scale: 2 };
const HUNDRED: Decimal = { units: 100n, scale: 0 };
/** Categories whose GST is 0.00, with a rate of 0. */
const ZERO_RATED = new Set(["Z", "E", "G", "O"]);

/** A refusal found at an item. */
export interface ItemRefusal {
  rule: string;
  reason: "arithmetic" | "missing_term";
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
  /** The PINT category. */
  code: string;
  /** The `tax_codes` id. */
  ref: string;
  /** The item's tax, from its code. */
  tax: ResolvedTax;
  /** The rate in percent: the code's, or 0 for Z, E, G and O. */
  rate: Decimal;
  net: Decimal;
  gst: Decimal;
  total: Decimal;
  /** Where each figure is in the input, and the code's percent. */
  pointers: { net: string; gst: string; total: string; percent: string };
  /** The given figures the item's GST comes from. */
  gstFrom: string[];
  /**
   * The business terms of the item's net, category and rate. A missing net
   * is refused under its term: the UBL would fail XSD before any PINT rule.
   */
  terms: { net: string; category: string; rate: string };
}

function dec(value: string | undefined): Decimal | undefined {
  return typeof value !== "string" ? undefined : (parseDecimal(value) ?? undefined);
}

/** One item as given. */
export interface ItemInput {
  kind: Item["kind"];
  at: string;
  label: string;
  net?: string;
  gst?: string;
  total?: string;
  /** The tax its code names; `undefined` when it has none (refused by the caller). */
  tax?: ResolvedTax;
  ref?: string;
  /** The pointer of its code's percent: `/tax_codes/0/percent`. */
  percentAt: string;
  netField: "net" | "amount";
  terms: Item["terms"];
  /** The currency's decimals: a filled-in GST is rounded to them. */
  minor: number;
}

/**
 * Resolve one item. `undefined` when its code names no category or no
 * percent where one is needed (refused by the caller), or when it gives
 * neither its net nor its total (refused here).
 */
export function resolveItem(
  input: ItemInput,
  refusals: ItemRefusal[],
  derived: DerivedTerm[],
): Item | undefined {
  const code = categoryCode(input.tax);
  const pointers = {
    net: `${input.at}/${input.netField}`,
    gst: `${input.at}/tax/amount`,
    total: `${input.at}/total`,
    percent: input.percentAt,
  };
  const given = dec(input.tax?.percent);
  const net = dec(input.net);
  const gst = dec(input.gst);
  const total = dec(input.total);
  if (net === undefined && total === undefined) {
    // Its net, under the rule a missing net fails: its GST alone isn't enough.
    refusals.push({
      rule: input.terms.net,
      reason: "missing_term",
      pointers: [pointers.net, pointers.total],
      message: `${input.label} gives ${gst === undefined ? "no amount" : "only its GST"}: give its net (${input.terms.net}) or its total`,
    });
    return undefined;
  }
  // Every item needs a category, and a percent unless it is Z, E, G or O:
  // each is refused by the caller when missing.
  if (code === undefined || (!ZERO_RATED.has(code) && given === undefined)) return undefined;
  const rate = given ?? ZERO;
  const zero = ZERO_RATED.has(code);
  const derive = (term: string, value: Decimal, reason: string, pointer: string, from: string[]) =>
    derived.push({ ibt: term, value: format(value), reason, pointer, from });
  // A GST worked out from the rate, rounded half away from zero. A rate of
  // -100% has no GST-inclusive share: PINT refuses a rate below zero, and
  // what reads it follows from that.
  const filled = (of: Decimal, inclusive: boolean): Decimal => {
    if (zero || (inclusive && add(HUNDRED, rate).units === 0n))
      return { units: 0n, scale: input.minor };
    const share = inclusive
      ? divide(multiply(of, rate), add(HUNDRED, rate), input.minor + 10)
      : divide(multiply(of, rate), HUNDRED, input.minor + 10);
    return round(share, input.minor);
  };
  let figures: { net: Decimal; gst: Decimal; total: Decimal; gstFrom: string[] };
  if (net !== undefined && gst !== undefined) {
    // The total isn't written: only a given one is checked.
    figures = { net, gst, total: add(net, gst), gstFrom: [pointers.gst] };
    if (total !== undefined && compare(figures.total, total) !== 0)
      refusals.push({
        rule: input.terms.net,
        reason: "arithmetic",
        pointers: [pointers.net, pointers.gst, pointers.total],
        message: `${input.label}'s net ${format(net)} + GST ${format(gst)} is ${format(figures.total)}, not its total ${format(total)}`,
      });
  } else if (total !== undefined && gst !== undefined) {
    figures = { net: subtract(total, gst), gst, total, gstFrom: [pointers.gst] };
    derive(input.terms.net, figures.net, "The total less the GST", pointers.net, [
      pointers.total,
      pointers.gst,
    ]);
  } else if (net !== undefined && total !== undefined) {
    figures = {
      net,
      gst: subtract(total, net),
      total,
      gstFrom: [pointers.net, pointers.total],
    };
    derive("tax.amount", figures.gst, "The total less the net", pointers.gst, [
      pointers.net,
      pointers.total,
    ]);
  } else if (net !== undefined) {
    const g = filled(net, false);
    figures = { net, gst: g, total: add(net, g), gstFrom: [pointers.net, pointers.percent] };
    derive(
      "tax.amount",
      g,
      zero
        ? `Category ${code}: no GST`
        : `The net × ${format(rate)}%, rounded half away from zero to ${input.minor} decimals`,
      pointers.gst,
      zero ? [pointers.net] : [pointers.net, pointers.percent],
    );
  } else {
    const t = total as Decimal;
    const g = filled(t, true);
    figures = {
      net: subtract(t, g),
      gst: g,
      total: t,
      gstFrom: [pointers.total, pointers.percent],
    };
    derive(
      "tax.amount",
      g,
      zero
        ? `Category ${code}: no GST`
        : `The total × ${format(rate)} ÷ ${format(add(HUNDRED, rate))}, rounded half away from zero to ${input.minor} decimals`,
      pointers.gst,
      zero ? [pointers.total] : [pointers.total, pointers.percent],
    );
    derive(input.terms.net, figures.net, "The total less the GST", pointers.net, [
      pointers.total,
      pointers.gst,
    ]);
  }
  // The GST is within one minor unit of net × rate, rounded to the
  // currency's decimals, and 0.00 in Z, E, G and O.
  const cent: Decimal = { units: 1n, scale: input.minor };
  const expected = round(
    divide(multiply(figures.net, rate), HUNDRED, input.minor + 10),
    input.minor,
  );
  const fromNetAndTotal = gst === undefined && net !== undefined && total !== undefined;
  // Its GST has its net's sign, or is zero; with a net of 0.00, it is 0.00.
  const opposite =
    (figures.gst.units < 0n && figures.net.units >= 0n) ||
    (figures.gst.units > 0n && figures.net.units <= 0n);
  if (!within(figures.gst, zero ? ZERO : expected, zero ? ZERO : cent) || opposite) {
    const shown = fromNetAndTotal
      ? `its net ${format(figures.net)} and total ${format(figures.total)} differ by ${format(figures.gst)}`
      : `its GST is ${format(figures.gst)}`;
    refusals.push({
      rule: zero ? input.terms.category : input.terms.rate,
      reason: "arithmetic",
      pointers: fromNetAndTotal ? [pointers.net, pointers.total] : [pointers.gst],
      message: zero
        ? `${input.label} is in category ${code}, with no GST; ${shown}`
        : opposite && within(figures.gst, expected, cent)
          ? `${input.label}'s GST is ${format(figures.gst)}${fromNetAndTotal ? ", its total less its net" : ""}: its net is ${format(figures.net)}, and its GST has the net's sign or is 0.00${figures.net.units === 0n ? " (with a net of 0.00, it is 0.00)" : ""}`
          : `${input.label}'s GST is ${format(figures.gst)}${fromNetAndTotal ? ", its total less its net" : ""}; its net ${format(figures.net)} × ${format(rate)}% is ${format(expected)}, more than ${format(cent)} away`,
    });
  }
  return {
    kind: input.kind,
    at: input.at,
    label: input.label,
    sign: input.kind === "allowance" ? -1n : 1n,
    code,
    ref: input.ref as string,
    tax: input.tax as ResolvedTax,
    rate,
    ...figures,
    pointers,
    terms: input.terms,
  };
}

/** A tax category and rate's items. */
export interface RateGroup {
  code: string;
  rate?: Decimal;
  /** The `tax_codes` id of its first item. */
  ref: string;
  items: Item[];
  /** The signed sum of the items' nets. */
  base: Decimal;
  /** The signed sum of the items' GST. */
  gst: Decimal;
}

/**
 * A category and percent as a key: equal for two just when they are one
 * group's, the same category at the same rate. Z, E, G and O by category
 * alone; no percent is 0.
 */
export function groupKey(code: string, rate: Decimal | undefined): string {
  return ZERO_RATED.has(code) ? code : `${code} ${decimalKey(rate ?? ZERO)}`;
}

/** The items grouped by category and rate, in the order first seen. */
export function groupsOf(items: readonly Item[]): RateGroup[] {
  // Z, E, G and O: one row a category, as PINT sums them (z-08 and the rest).
  return grouped(items, (item, rate) => groupKey(item.code, rate));
}

/** The items grouped by tax code, in the order first seen: each is one rate's. */
export function codeGroupsOf(items: readonly Item[]): RateGroup[] {
  return grouped(items, (item) => item.ref);
}

function grouped(
  items: readonly Item[],
  keyOf: (item: Item, rate: Decimal | undefined) => string,
): RateGroup[] {
  const groups: RateGroup[] = [];
  const byKey = new Map<string, RateGroup>();
  for (const item of items) {
    const rate = item.code === "O" ? undefined : item.rate;
    const key = keyOf(item, rate);
    let group = byKey.get(key);
    if (group === undefined) {
      group = { code: item.code, rate, ref: item.ref, items: [], base: ZERO, gst: ZERO_CENTS };
      groups.push(group);
      byKey.set(key, group);
    }
    group.items.push(item);
    const signed = (d: Decimal) => (item.sign < 0n ? { units: -d.units, scale: d.scale } : d);
    group.base = add(group.base, signed(item.net));
    group.gst = add(group.gst, signed(item.gst));
  }
  return groups;
}
