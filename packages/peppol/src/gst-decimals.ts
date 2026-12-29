/**
 * The decimals GST is rounded to and checked at: its allowance is one unit of
 * the last of them an item.
 */
import { currencyMinorUnits } from "./codelists";
import { currencyDecimals } from "./pint-code-lists";
import type { Target } from "./targets";

/**
 * The most decimals any GST figure is given with (an item's, a row's or the
 * GST total), or, with none given, the decimals PINT A-NZ allows the currency
 * at the target. That is raised to the currency's ISO 4217 minor unit, or 2
 * where it has more, and lowered to what the target allows, which wins: never
 * more than a cent an item, but where the currency has fewer decimals or more
 * are given. 2 for AUD and NZD whatever is printed; 0 for JPY given in whole
 * yen; for BHD at 1.1.4, 2 given with two and 3 given with three; 2 at 1.1.3.
 * A figure that isn't a decimal counts for nothing.
 */
export function gstDecimals(
  given: readonly (string | undefined)[],
  currency: string | undefined,
  target: Target,
): number {
  const allowed = currencyDecimals(currency, target);
  const counts = given.flatMap((v) => {
    const m = typeof v === "string" ? /^[ \t\r\n]*-?\d+(?:\.(\d+))?[ \t\r\n]*$/.exec(v) : null;
    return m === null ? [] : [m[1]?.length ?? 0];
  });
  const printed = counts.length === 0 ? allowed : Math.max(...counts);
  const code = (currency ?? "").trim().toUpperCase();
  const floor = Math.min(currencyMinorUnits(code) ?? 0, 2);
  return Math.min(Math.max(printed, floor), allowed);
}
