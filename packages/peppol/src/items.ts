/**
 * The figures of each line and document allowance or charge (issue #43).
 *
 * An item gives a tax code and at least two of its net (an allowance's or
 * charge's `amount`), its GST (`tax.amount`) and its total. The third is
 * net + GST = total exactly, and when all three are given they must agree.
 * One amount alone is refused. The GST is within 0.01 of net × the code's
 * percent, and 0.00 in categories Z, E, G and O.
 */
import { categoryCode, type ResolvedTax } from "./arithmetic";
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
const CENT: Decimal = { units: 1n, scale: 2 };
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
}

/**
 * Resolve one item. `undefined` when its code names no category or no
 * percent where one is needed (refused by the caller), or when it gives
 * fewer than two of its figures (refused here).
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
  const count = [net, gst, total].filter((d) => d !== undefined).length;
  if (count < 2) {
    // Its net, under the rule a missing net fails, unless that is the one
    // given: then its GST or total, which have no rule or term (tax.amount).
    const gstMissing = net !== undefined;
    refusals.push({
      rule: gstMissing ? "tax.amount" : input.terms.net,
      reason: "missing_term",
      pointers: [
        ...(net === undefined ? [pointers.net] : []),
        ...(gst === undefined ? [pointers.gst] : []),
        ...(total === undefined ? [pointers.total] : []),
      ],
      message: gstMissing
        ? `${input.label} gives only its net: give its GST (tax.amount) or its total too`
        : `${input.label} gives ${total === undefined && gst === undefined ? "no amount" : `only its ${total !== undefined ? "total" : "GST"}`}: give its net (${input.terms.net}) too, or its ${total !== undefined ? "GST (tax.amount)" : "total"}`,
    });
    return undefined;
  }
  // Every item needs a category, and a percent unless it is Z, E, G or O:
  // each is refused by the caller when missing.
  if (code === undefined || (!ZERO_RATED.has(code) && given === undefined)) return undefined;
  const rate = given ?? ZERO;
  const derive = (term: string, value: Decimal, reason: string, pointer: string) =>
    derived.push({ ibt: term, value: format(value), reason, pointer });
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
    derive(input.terms.net, figures.net, "The total less the GST", pointers.net);
  } else {
    const [n, t] = [net as Decimal, total as Decimal];
    figures = { net: n, gst: subtract(t, n), total: t, gstFrom: [pointers.net, pointers.total] };
    derive("tax.amount", figures.gst, "The total less the net", pointers.gst);
  }
  // The GST is within 0.01 of net × rate, and 0.00 in Z, E, G and O.
  const zero = ZERO_RATED.has(code);
  const expected = round(divide(multiply(figures.net, rate), HUNDRED, 10), 2);
  const fromNetAndTotal = gst === undefined;
  // Its GST has its net's sign, or is zero; with a net of 0.00, it is 0.00.
  const opposite =
    (figures.gst.units < 0n && figures.net.units >= 0n) ||
    (figures.gst.units > 0n && figures.net.units <= 0n);
  if (!within(figures.gst, zero ? ZERO : expected, zero ? ZERO : CENT) || opposite) {
    const shown = fromNetAndTotal
      ? `its net ${format(figures.net)} and total ${format(figures.total)} differ by ${format(figures.gst)}`
      : `its GST is ${format(figures.gst)}`;
    refusals.push({
      rule: zero ? input.terms.category : input.terms.rate,
      reason: "arithmetic",
      pointers: fromNetAndTotal ? [pointers.net, pointers.total] : [pointers.gst],
      message: zero
        ? `${input.label} is in category ${code}, with no GST; ${shown}`
        : opposite && within(figures.gst, expected, CENT)
          ? `${input.label}'s GST is ${format(figures.gst)}${fromNetAndTotal ? ", its total less its net" : ""}: its net is ${format(figures.net)}, and its GST has the net's sign or is 0.00${figures.net.units === 0n ? " (with a net of 0.00, it is 0.00)" : ""}`
          : `${input.label}'s GST is ${format(figures.gst)}${fromNetAndTotal ? ", its total less its net" : ""}; its net ${format(figures.net)} × ${format(rate)}% is ${format(expected)}, more than 0.01 away`,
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

/** Whether a category and percent is a group's: Z, E, G and O by category alone. */
export function inGroup(group: RateGroup, code: string, rate: Decimal | undefined): boolean {
  return (
    group.code === code && (ZERO_RATED.has(code) || compare(group.rate ?? ZERO, rate ?? ZERO) === 0)
  );
}

/** The items grouped by category and rate, in the order first seen. */
export function groupsOf(items: readonly Item[]): RateGroup[] {
  const groups: RateGroup[] = [];
  for (const item of items) {
    const rate = item.code === "O" ? undefined : item.rate;
    // Z, E, G and O: one row a category, as PINT sums them (z-08 and the rest).
    let group = groups.find((g) => inGroup(g, item.code, rate));
    if (group === undefined) {
      group = { code: item.code, rate, ref: item.ref, items: [], base: ZERO, gst: ZERO_CENTS };
      groups.push(group);
    }
    group.items.push(item);
    const signed = (d: Decimal) => (item.sign < 0n ? { units: -d.units, scale: d.scale } : d);
    group.base = add(group.base, signed(item.net));
    group.gst = add(group.gst, signed(item.gst));
  }
  return groups;
}
