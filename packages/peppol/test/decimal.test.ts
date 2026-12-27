/**
 */
import { describe, expect, test } from "bun:test";
import {
  abs,
  add,
  compare,
  type Decimal,
  divide,
  format,
  isDecimalString,
  multiply,
  negate,
  parseDecimal,
  plainDecimal,
  round,
  scaleOf,
  subtract,
  sum,
  within,
  ZERO,
} from "../src/decimal";

const d = (s: string): Decimal => parseDecimal(s) as Decimal;

describe("decimal strings", () => {
  test("isDecimalString accepts the JSON form only: a minus, digits, a fraction", () => {
    for (const ok of ["0", "10", "-3", "0.00", "123.4567", "-0.5", "-0.00"])
      expect(isDecimalString(ok)).toBe(true);
    // Other xs:decimal forms are refused in JSON: toJson writes them in this form.
    for (const bad of ["01", "0100", "1.", ".5", "+1", "+.5", "-0.", "-.5", "00.5"])
      expect(isDecimalString(bad)).toBe(false);
    for (const bad of ["", "1e3", "1,000", " 1", "1 ", "NaN", "-", "+", ".", "1.2.3", "1\u00a0"])
      expect(isDecimalString(bad)).toBe(false);
  });

  test("plainDecimal writes an xs:decimal in the JSON form, every decimal place kept", () => {
    for (const [given, plain] of [
      ["+1", "1"],
      [".5", "0.5"],
      ["10.", "10"],
      ["0100", "100"],
      ["+0110.50", "110.50"],
      ["-.25", "-0.25"],
      ["\n 7.00\t", "7.00"],
      ["12.30", "12.30"],
    ])
      expect(plainDecimal(given as string)).toBe(plain as string);
    // What isn't an xs:decimal is returned as given.
    for (const bad of ["about 90", "1\u00a0", "1e3"]) expect(plainDecimal(bad)).toBe(bad);
  });

  test("parseDecimal reads the xs:decimal lexical form, and refuses others", () => {
    expect(format(d("+1.50"))).toBe("1.50");
    expect(format(d("007"))).toBe("7");
    expect(format(d(".5"))).toBe("0.5");
    expect(format(d("5."))).toBe("5");
    expect(format(d(" 12.30 "))).toBe("12.30");
    expect(parseDecimal("1e3")).toBeNull();
    expect(parseDecimal("")).toBeNull();
    expect(parseDecimal(".")).toBeNull();
  });

  test("scaleOf counts printed decimals", () => {
    expect(scaleOf("12")).toBe(0);
    expect(scaleOf("12.30")).toBe(2);
    expect(scaleOf("-0.005")).toBe(3);
  });
});

describe("arithmetic is exact", () => {
  test("add and subtract keep the larger scale", () => {
    expect(format(add(d("0.1"), d("0.2")))).toBe("0.3");
    expect(format(add(d("1.5"), d("2.25")))).toBe("3.75");
    expect(format(subtract(d("1"), d("0.01")))).toBe("0.99");
    expect(format(sum([d("1.10"), d("2.20"), d("3.30")]))).toBe("6.60");
    expect(format(sum([]))).toBe("0");
  });

  test("negate, abs, multiply", () => {
    expect(format(negate(d("1.20")))).toBe("-1.20");
    expect(format(abs(d("-0.05")))).toBe("0.05");
    expect(format(abs(d("0.05")))).toBe("0.05");
    expect(format(multiply(d("38.18"), d("4")))).toBe("152.72");
    expect(format(multiply(d("-0.5"), d("0.5")))).toBe("-0.25");
  });

  test("compare ignores scale", () => {
    expect(compare(d("1.0"), d("1"))).toBe(0);
    expect(compare(d("1.01"), d("1.1"))).toBe(-1);
    expect(compare(d("-1"), d("-2"))).toBe(1);
    expect(compare(ZERO, d("0.00"))).toBe(0);
  });

  test("round is half away from zero", () => {
    expect(format(round(d("0.125"), 2))).toBe("0.13");
    expect(format(round(d("-0.125"), 2))).toBe("-0.13");
    expect(format(round(d("0.124"), 2))).toBe("0.12");
    expect(format(round(d("1.5"), 3))).toBe("1.500");
    expect(format(round(d("12.3456"), 0))).toBe("12");
  });

  test("divide rounds to the scale asked, and refuses zero", () => {
    expect(format(divide(d("110"), d("1.1"), 2))).toBe("100.00");
    expect(format(divide(d("1"), d("3"), 4))).toBe("0.3333");
    expect(format(divide(d("2"), d("3"), 2))).toBe("0.67");
    expect(format(divide(d("-2"), d("3"), 2))).toBe("-0.67");
    expect(format(divide(d("1"), d("-8"), 2))).toBe("-0.13");
    expect(() => divide(d("1"), ZERO, 2)).toThrow(RangeError);
  });

  test("format writes the scale, with a leading zero and sign", () => {
    expect(format({ units: -5n, scale: 3 })).toBe("-0.005");
    expect(format({ units: 1234n, scale: 2 })).toBe("12.34");
    expect(format({ units: 0n, scale: 2 })).toBe("0.00");
  });

  test("within is inclusive", () => {
    expect(within(d("10.00"), d("11.00"), d("1"))).toBe(true);
    expect(within(d("10.00"), d("11.01"), d("1"))).toBe(false);
  });
});
