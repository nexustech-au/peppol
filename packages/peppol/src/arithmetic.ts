/**
 * The PINT totals formulas, checked with exact decimal arithmetic. toJson
 * reports a failure as a warning (receive-tolerant); toUbl refuses
 * (send-strict, `invoice_invalid`). Rule ids are those of the PINT and
 * PINT A-NZ rule packs.
 */
import { TAX_CATEGORY_BY_RATE, type TaxRate } from "./codelists";
import {
  abs,
  add,
  compare,
  type Decimal,
  divide,
  format,
  multiply,
  parseDecimal,
  subtract,
  sum,
  within,
  ZERO,
} from "./decimal";
import type { LineAllowanceCharge, TaxCode, Totals } from "./document";
import { xmlTrim } from "./xml/tree";

/**
 * The parts of a document the totals formulas read; any total may be absent.
 * Each item's and row's `tax` (a row is its own) is read by `taxOf`: by
 * default, its `code` looked up in `tax_codes`.
 */
export interface CheckedDocument {
  tax_codes?: readonly TaxCode[];
  lines?: readonly ({ tax?: unknown } | undefined)[];
  allowances_charges?: readonly (LineAllowanceCharge & { tax?: unknown })[];
  taxes?: readonly { base?: string; amount?: string }[];
  totals?: Partial<Totals>;
}

/**
 * A tax as `toUbl` reads it from its code: the scheme (always GST in PINT
 * A-NZ), the rate name, the PINT category for a code given by it, and the
 * percent.
 */
export interface ResolvedTax {
  category: string;
  rate?: TaxRate | "other";
  code?: string;
  percent?: string;
}

/**
 * A reference's tax: its code's, the first `tax_codes` entry with that id, or
 * `undefined` when there is none. The codes are indexed by id once, so each
 * reference is looked up rather than searched for.
 */
export function taxCodeLookup(
  codes: readonly TaxCode[] | undefined,
): (ref: unknown) => ResolvedTax | undefined {
  // Keyed by the id whatever it is, as `===` compares it: an id of NaN, which
  // `===` never matches, and none (undefined), which isn't looked up, aren't.
  const byId = new Map<unknown, TaxCode>();
  if (Array.isArray(codes))
    for (const c of codes)
      if (typeof c === "object" && c !== null && !Number.isNaN(c.id) && !byId.has(c.id))
        byId.set(c.id, c);
  return (ref) => {
    const id = (ref as { code?: string } | undefined)?.code;
    const found = id === undefined ? undefined : byId.get(id);
    return found === undefined ? undefined : resolvedTax(found);
  };
}

/** The tax a `tax_codes` entry gives. */
export function resolvedTax(found: TaxCode): ResolvedTax {
  const tax: ResolvedTax = {
    category: "GST",
    rate: found.category === "other" ? "other" : found.rate,
  };
  if (found.category === "other" && found.pint_category !== undefined)
    tax.code = found.pint_category;
  if (found.percent !== undefined) tax.percent = found.percent;
  return tax;
}

/** A formula that does not hold. */
export interface ArithmeticFailure {
  rule: string;
  pointers: string[];
  message: string;
}

const CENTS_2: Decimal = { units: 2n, scale: 2 };
const ONE: Decimal = { units: 1n, scale: 0 };
const HUNDRED: Decimal = { units: 100n, scale: 0 };

const EXACT_CATEGORIES: ReadonlySet<string> = new Set(["Z", "E", "G", "O"]);

/** The PINT category code of a tax, or `undefined`. */
export function categoryCode(tax: Partial<ResolvedTax> | undefined): string | undefined {
  if (tax === undefined) return undefined;
  // A PINT category is read as the validator reads it: outer XML whitespace aside.
  if (tax.rate === "other" || tax.rate === undefined)
    return (tax.code === undefined ? undefined : xmlTrim(tax.code)) || undefined;
  return Object.hasOwn(TAX_CATEGORY_BY_RATE, tax.rate)
    ? TAX_CATEGORY_BY_RATE[tax.rate as TaxRate]
    : undefined;
}

function dec(value: string | undefined): Decimal | undefined {
  return typeof value !== "string" ? undefined : (parseDecimal(value) ?? undefined);
}

/** XPath's round(): to the nearest whole number, halves toward +∞. */
function xpathRound(d: Decimal): Decimal {
  const unit = 10n ** BigInt(d.scale);
  const twice = d.units * 2n + unit;
  const denominator = unit * 2n;
  const floor = twice >= 0n ? twice / denominator : -((-twice + denominator - 1n) / denominator);
  return { units: floor, scale: 0 };
}

/**
 * A decimal as a key, equal for two decimals just when they are equal
 * numerically ("10", "10.00" and "+10" are one), or both absent.
 */
export function decimalKey(d: Decimal | undefined): string {
  if (d === undefined) return "none";
  let { units, scale } = d;
  while (scale > 0 && units % 10n === 0n) {
    units /= 10n;
    scale--;
  }
  return `${units}e-${scale}`;
}

function sumOf(items: readonly LineAllowanceCharge[], kind: LineAllowanceCharge["kind"]): Decimal {
  return sum(
    items
      .filter((ac) => ac.kind === kind)
      .map((ac) => dec(ac.amount))
      .filter((d): d is Decimal => d !== undefined),
  );
}

/**
 * Check the totals formulas of a document. `lineNets` are the line nets to
 * use (toUbl passes GST-exclusive nets it derived); `lines` is the ibt-106 to
 * use. Only formulas whose terms are all present are checked. `slack` is the
 * gap allowed in ibr-co-13, ibr-co-15 and ibr-co-16, 0.02 when not given. The
 * validator tests them exactly, so toUbl passes zero.
 */
/**
 * Said of ibr-co-14 on a credit note at 1.1.3, whose check doesn't run there:
 * the library applies PINT A-NZ's rule anyway, as its own limit.
 */
export const CO14_CREDIT_NOTE_113 =
  " (PINT A-NZ's ibr-co-14: 1.1.3's check doesn't run on a credit note, and the library applies it anyway)";

export function checkArithmetic(
  doc: CheckedDocument,
  lineNets: readonly (Decimal | undefined)[],
  linesTotal: Decimal | undefined,
  slack: Decimal = CENTS_2,
  taxOf: (ref: unknown) => ResolvedTax | undefined = taxCodeLookup(doc.tax_codes),
): ArithmeticFailure[] {
  const failures: ArithmeticFailure[] = [];
  const t: Partial<Totals> = doc.totals ?? {};
  const acs = doc.allowances_charges ?? [];
  const nets = lineNets.filter((d): d is Decimal => d !== undefined);
  const allNets = nets.length === lineNets.length && nets.length > 0;
  const sumNets = sum(nets);
  const allowances = dec(t.allowances) ?? sumOf(acs, "allowance");
  const charges = dec(t.charges) ?? sumOf(acs, "charge");
  const fail = (rule: string, pointers: string[], expected: Decimal, actual: string) =>
    failures.push({
      rule,
      pointers,
      message: `${pointers[0]} is ${actual}; the formula gives ${format(expected)}`,
    });

  if (linesTotal !== undefined && allNets && compare(linesTotal, sumNets) !== 0) {
    fail("ibr-co-10", ["/totals/lines", "/lines"], sumNets, format(linesTotal));
  }
  const allowanceTotal = dec(t.allowances);
  if (allowanceTotal !== undefined && compare(allowanceTotal, sumOf(acs, "allowance")) !== 0) {
    fail(
      "ibr-co-11",
      ["/totals/allowances", "/allowances_charges"],
      sumOf(acs, "allowance"),
      t.allowances as string,
    );
  }
  const chargeTotal = dec(t.charges);
  if (chargeTotal !== undefined && compare(chargeTotal, sumOf(acs, "charge")) !== 0) {
    fail(
      "ibr-co-12",
      ["/totals/charges", "/allowances_charges"],
      sumOf(acs, "charge"),
      t.charges as string,
    );
  }
  const net = dec(t.net);
  const base = linesTotal ?? (allNets ? sumNets : undefined);
  if (net !== undefined && base !== undefined) {
    const expected = add(subtract(base, allowances), charges);
    if (!within(net, expected, slack))
      fail("ibr-co-13", ["/totals/net", "/totals/lines"], expected, t.net as string);
  }
  const tax = dec(t.tax);
  const taxes = doc.taxes ?? [];
  const taxAmounts = taxes.map((row) => dec(row.amount));
  if (tax !== undefined && taxes.length > 0 && taxAmounts.every((d) => d !== undefined)) {
    const expected = sum(taxAmounts as Decimal[]);
    if (compare(tax, expected) !== 0)
      fail("ibr-co-14", ["/totals/tax", "/taxes"], expected, t.tax as string);
  }
  const total = dec(t.total);
  if (total !== undefined && net !== undefined && tax !== undefined) {
    const expected = add(net, tax);
    if (!within(total, expected, slack))
      fail(
        "ibr-co-15",
        ["/totals/total", "/totals/net", "/totals/tax"],
        expected,
        t.total as string,
      );
  }
  const due = dec(t.due);
  if (due !== undefined && total !== undefined) {
    const expected = add(subtract(total, dec(t.paid) ?? ZERO), dec(t.rounding) ?? ZERO);
    if (!within(due, expected, slack))
      fail("ibr-co-16", ["/totals/due", "/totals/total"], expected, t.due as string);
  }

  // The items each row is tested against, gathered once rather than searched
  // for at each row: by category (z-, e-, g- and o-08 sum it whatever the
  // rate), and by category and percent, numerically (s-08).
  type Items = { lines: Decimal[]; acs: (LineAllowanceCharge & { tax?: unknown })[] };
  let byCategory: Map<string, Items> | undefined;
  let byRate: Map<string, Items> | undefined;
  const gather = () => {
    const category = new Map<string, Items>();
    const rate = new Map<string, Items>();
    const groupsOf = (ref: unknown): Items[] => {
      const tax = taxOf(ref);
      const c = categoryCode(tax);
      if (c === undefined) return [];
      const key = `${c} ${decimalKey(dec(tax?.percent))}`;
      const groups: Items[] = [];
      for (const [map, k] of [
        [category, c],
        [rate, key],
      ] as const) {
        const g = map.get(k) ?? { lines: [], acs: [] };
        map.set(k, g);
        groups.push(g);
      }
      return groups;
    };
    (doc.lines ?? []).forEach((line, i) => {
      const net = lineNets[i];
      for (const g of groupsOf(line?.tax)) if (net !== undefined) g.lines.push(net);
    });
    for (const ac of acs) for (const g of groupsOf(ac?.tax)) g.acs.push(ac);
    byCategory = category;
    byRate = rate;
  };
  taxes.forEach((row, index) => {
    const rowTax = taxOf(row);
    const code = categoryCode(rowTax);
    // PINT A-NZ's exact categories: z-, e-, g- and o-08 and -09; S has 1.00.
    // A code outside the five (such as K) fails only the code list
    // (aligned-ibrp-cl-01-aunz), so no row rule is tested for it.
    const exact = code !== undefined && EXACT_CATEGORIES.has(code);
    if (code !== undefined && code !== "S" && !exact) return;
    const rowBase = dec(row.base);
    const pointer = `/taxes/${index}`;
    // A row with no rate fails aligned-ibrp-048-aunz, unless it is O; PINT's
    // s-08 then tests no rate, so the S row isn't tested against its lines.
    const unrated = code !== "O" && dec(rowTax?.percent) === undefined;
    if (code !== undefined && rowBase !== undefined && allNets && !(code === "S" && unrated)) {
      if (byCategory === undefined) gather();
      // z-, e-, g- and o-08 sum the category's items whatever their rate.
      const items = exact
        ? byCategory?.get(code)
        : byRate?.get(`${code} ${decimalKey(dec(rowTax?.percent))}`);
      const lines = items?.lines ?? [];
      const docAcs = items?.acs ?? [];
      const expected = add(
        subtract(sum(lines), sumOf(docAcs, "allowance")),
        sumOf(docAcs, "charge"),
      );
      // Only aligned-ibrp-s-08 allows 1.00; z-, e-, g- and o-08 are exact.
      // An S row must also have a line, allowance or charge at its rate.
      const unused = code === "S" && lines.length === 0 && docAcs.length === 0;
      // s-08 has a branch for the other document type, whose lines sum to 0
      // here: an S row within 1.00 of its rate's charges less allowances
      // passes too, when there are any.
      const acsOnly = subtract(sumOf(docAcs, "charge"), sumOf(docAcs, "allowance"));
      const otherBranch = !exact && docAcs.length > 0 && within(rowBase, acsOnly, ONE);
      if (unused || !(within(rowBase, expected, exact ? ZERO : ONE) || otherBranch)) {
        fail(
          exact ? `aligned-ibrp-${code.toLowerCase()}-08-aunz` : "aligned-ibrp-s-08-aunz",
          [`${pointer}/base`, "/lines"],
          expected,
          row.base as string,
        );
      }
    }
    const amount = dec(row.amount);
    if (amount !== undefined)
      for (const { rule, expected, readsBase } of rowGstFailures(
        code,
        rowBase,
        amount,
        dec(rowTax?.percent),
      ))
        fail(
          rule,
          readsBase ? [`${pointer}/amount`, `${pointer}/base`] : [`${pointer}/amount`],
          expected,
          row.amount as string,
        );
  });
  return failures;
}

/** A GST rule a tax breakdown row fails, with the GST it expects. */
export interface RowGstFailure {
  rule: string;
  expected: Decimal;
  /** Whether the rule reads the row's base too. */
  readsBase: boolean;
}

/**
 * The GST rules a tax breakdown row fails, as the validator runs them, in the
 * order they are reported. Z, E, G and O: the GST is zero exactly
 * (aligned-ibrp-{z,e,g,o}-09-aunz). On every row, aligned-ibrp-051-aunz: with
 * no rate written (O's is never written) or one that rounds to 0, the GST
 * rounds to 0; otherwise it is within 1.00 of round(|base| × rate) / 100.
 * S with a rate, aligned-ibrp-s-09-aunz: the same, with no exception for a
 * rate under 0.5%. Both compare the GST's absolute value, and XPath's round
 * takes halves up, toward +∞. A code outside the five fails only the code
 * list (aligned-ibrp-cl-01-aunz), and a base that can't be read leaves 051
 * and s-09 untested.
 */
export function rowGstFailures(
  code: string | undefined,
  base: Decimal | undefined,
  amount: Decimal,
  rate: Decimal | undefined,
): RowGstFailure[] {
  const exact = code !== undefined && EXACT_CATEGORIES.has(code);
  if (code !== undefined && code !== "S" && !exact) return [];
  const failures: RowGstFailure[] = [];
  if (exact && compare(amount, ZERO) !== 0)
    failures.push({
      rule: `aligned-ibrp-${code.toLowerCase()}-09-aunz`,
      expected: { units: 0n, scale: 2 },
      readsBase: false,
    });
  if (base === undefined) return failures;
  const percent = code === "O" ? undefined : rate;
  const roundedRate = percent === undefined ? undefined : xpathRound(percent);
  const expected =
    roundedRate === undefined || roundedRate.units === 0n
      ? undefined
      : divide(xpathRound(multiply(abs(base), percent as Decimal)), HUNDRED, 2);
  const holds =
    expected === undefined ? xpathRound(amount).units === 0n : within(abs(amount), expected, ONE);
  if (!holds)
    failures.push({
      rule: "aligned-ibrp-051-aunz",
      expected: expected ?? { units: 0n, scale: 2 },
      readsBase: true,
    });
  if (code === "S" && percent !== undefined) {
    const s09 = divide(xpathRound(multiply(abs(base), percent)), HUNDRED, 2);
    if (!within(abs(amount), s09, ONE))
      failures.push({ rule: "aligned-ibrp-s-09-aunz", expected: s09, readsBase: true });
  }
  return failures;
}

/** The terms of one line's net (aligned-ibrp-053). */
export interface LineNetTerms {
  net: Decimal;
  quantity: Decimal;
  price: Decimal;
  /** Above zero; `undefined` means 1. */
  baseQuantity?: Decimal | undefined;
  allowances?: readonly LineAllowanceCharge[] | undefined;
}

/**
 * Whether a line net is quantity × price ÷ base quantity + charges −
 * allowances, within 0.02 (aligned-ibrp-053). Exact: both sides are
 * multiplied by the base quantity, so nothing is divided or rounded.
 */
export function lineNetHolds(terms: LineNetTerms): boolean {
  const base = terms.baseQuantity ?? ONE;
  const acs = terms.allowances ?? [];
  const adjust = subtract(sumOf([...acs], "charge"), sumOf([...acs], "allowance"));
  const scaledNet = multiply(subtract(terms.net, adjust), base);
  return within(scaledNet, multiply(terms.quantity, terms.price), multiply(CENTS_2, base));
}

/** quantity × price ÷ base quantity + charges − allowances, to 4 decimals. */
export function lineNetOf(terms: Omit<LineNetTerms, "net">): Decimal {
  const acs = terms.allowances ?? [];
  const adjust = subtract(sumOf([...acs], "charge"), sumOf([...acs], "allowance"));
  return add(divide(multiply(terms.quantity, terms.price), terms.baseQuantity ?? ONE, 4), adjust);
}
