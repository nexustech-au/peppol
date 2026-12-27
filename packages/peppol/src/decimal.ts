/**
 * Exact decimal arithmetic on strings, for money, quantities and percents.
 *
 * Values are held as a bigint of units and a scale (the number of digits
 * after the point), so nothing passes through a JS number. Results keep the
 * larger scale of their inputs; rounding is half-up (away from zero on a tie).
 */

import { xmlTrim } from "./xml/tree";

/** A decimal as an integer number of units and a scale. */
export interface Decimal {
  units: bigint;
  scale: number;
}

/**
 * The decimal pattern of Bookkee JSON: an optional minus, digits with no
 * leading zero, and an optional fraction. "1", "-0.50" and "10.00" match;
 * "+1", ".5", "10.", "0100", " 1" and "" don't.
 */
export const DECIMAL_PATTERN = /^-?(0|[1-9][0-9]*)(\.[0-9]+)?$/;

/**
 * The lexical space of xs:decimal, as UBL and PINT A-NZ accept it: "+1", ".5",
 * "10." and "0100" match too; "1e2", "1,5", " 1" and "" don't.
 */
export const XS_DECIMAL_PATTERN = /^[+-]?([0-9]+(\.[0-9]*)?|\.[0-9]+)$/;

/** True when the string is a Bookkee JSON decimal, in the document's one form. */
export function isDecimalString(value: string): boolean {
  return DECIMAL_PATTERN.test(value);
}

/**
 * An xs:decimal from UBL, in the Bookkee JSON form with every decimal place
 * kept: "+1" is "1", ".5" "0.5", "10." "10" and "0100" "100". Outer XML
 * whitespace aside; a value that isn't an xs:decimal is returned as given.
 */
export function plainDecimal(value: string): string {
  const d = parseDecimal(value);
  return d === null ? value : format(d);
}

/**
 * Parse an xs:decimal string, outer XML whitespace (space, tab, CR, LF) aside, as
 * the schema reads one. Returns `null` when it isn't one.
 */
export function parseDecimal(value: string): Decimal | null {
  const text = xmlTrim(value);
  if (!XS_DECIMAL_PATTERN.test(text)) return null;
  const negative = text.startsWith("-");
  const unsigned = text.replace(/^[+-]/, "");
  const [whole = "", fraction = ""] = unsigned.split(".");
  const units = BigInt(`${whole}${fraction}` || "0");
  return { units: negative ? -units : units, scale: fraction.length };
}

/** The number of digits after the point, as printed. */
export function scaleOf(value: string): number {
  const point = value.indexOf(".");
  return point === -1 ? 0 : value.trim().length - point - 1;
}

function pow10(n: number): bigint {
  return 10n ** BigInt(n);
}

function rescale(value: Decimal, scale: number): bigint {
  return value.units * pow10(scale - value.scale);
}

/** a + b, exactly. */
export function add(a: Decimal, b: Decimal): Decimal {
  const scale = Math.max(a.scale, b.scale);
  return { units: rescale(a, scale) + rescale(b, scale), scale };
}

/** a - b, exactly. */
export function subtract(a: Decimal, b: Decimal): Decimal {
  return add(a, negate(b));
}

/** -a. */
export function negate(a: Decimal): Decimal {
  return { units: -a.units, scale: a.scale };
}

/** a × b, exactly. */
export function multiply(a: Decimal, b: Decimal): Decimal {
  return { units: a.units * b.units, scale: a.scale + b.scale };
}

/** |a|. */
export function abs(a: Decimal): Decimal {
  return a.units < 0n ? negate(a) : a;
}

/** -1, 0 or 1 as a is less than, equal to or greater than b. */
export function compare(a: Decimal, b: Decimal): -1 | 0 | 1 {
  const scale = Math.max(a.scale, b.scale);
  const x = rescale(a, scale);
  const y = rescale(b, scale);
  return x < y ? -1 : x > y ? 1 : 0;
}

/** Divide two bigints, rounding half away from zero. */
function divideHalfUp(numerator: bigint, denominator: bigint): bigint {
  const negative = numerator < 0n !== denominator < 0n;
  const n = numerator < 0n ? -numerator : numerator;
  const d = denominator < 0n ? -denominator : denominator;
  let quotient = n / d;
  if ((n % d) * 2n >= d) quotient += 1n;
  return negative ? -quotient : quotient;
}

/** Round to a scale, half away from zero. A larger scale pads with zeros. */
export function round(a: Decimal, scale: number): Decimal {
  if (scale >= a.scale) return { units: rescale(a, scale), scale };
  return { units: divideHalfUp(a.units, pow10(a.scale - scale)), scale };
}

/** a ÷ b rounded half away from zero to a scale. Throws on division by zero. */
export function divide(a: Decimal, b: Decimal, scale: number): Decimal {
  if (b.units === 0n) throw new RangeError("Division by zero");
  // a/b = (a.units / 10^a.scale) / (b.units / 10^b.scale)
  const numerator = a.units * pow10(scale + b.scale);
  const denominator = b.units * pow10(a.scale);
  return { units: divideHalfUp(numerator, denominator), scale };
}

/** Format with exactly the decimal's scale: units 1050 at scale 2 is "10.50". */
export function format(a: Decimal): string {
  const negative = a.units < 0n;
  const digits = (negative ? -a.units : a.units).toString().padStart(a.scale + 1, "0");
  const text =
    a.scale === 0
      ? digits
      : `${digits.slice(0, -a.scale)}.${digits.slice(digits.length - a.scale)}`;
  return negative ? `-${text}` : text;
}

/** Zero at scale 0. */
export const ZERO: Decimal = { units: 0n, scale: 0 };

/** Sum a list of decimals. */
export function sum(values: readonly Decimal[]): Decimal {
  return values.reduce(add, ZERO);
}

/** True when |a - b| ≤ tolerance. */
export function within(a: Decimal, b: Decimal, tolerance: Decimal): boolean {
  return compare(abs(subtract(a, b)), tolerance) <= 0;
}
