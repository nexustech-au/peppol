/**
 * Bookkee JSON → UBL, send-strict.
 *
 */
import { isValidAbn, isValidNzbn, normaliseAbn, normaliseNzbn } from "@nexustech/au-business";
import {
  type ArithmeticFailure,
  categoryCode,
  checkArithmetic,
  exactExclusiveOf,
  lineNetHolds,
  lineNetOf,
} from "./arithmetic";
import {
  CREDIT_NOTE_TYPE_CODES,
  currencyMinorUnits,
  REC20,
  UNCL4461,
  unitCodeFor,
} from "./codelists";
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
  round,
  scaleOf,
  subtract,
  sum,
  within,
  ZERO,
} from "./decimal";
import type {
  Address,
  AllowanceCharge,
  BookkeeDocument,
  Line,
  Party,
  PaymentMeans,
  SchemedId,
  Tax,
  TaxBreakdown,
  Totals,
  UnmappedFragment,
} from "./document";
import { PeppolXmlError } from "./errors";
import { isNzbnEndpoint, SCHEME_ABN, SCHEME_GLN } from "./participant";
import {
  type ConversionReport,
  type ConversionWarning,
  type DerivedTerm,
  newReport,
} from "./report";
import { icdFor } from "./schemes";
import { CUSTOMIZATION_ID, isTarget, PROFILE_ID, type Target, targetOn } from "./targets";
import { UBL_ELEMENT_TYPE, UBL_ORDER } from "./ubl-order";
import { parseXml } from "./xml/parse";
import {
  NS,
  parseStepName,
  stepName,
  textOf,
  type XmlAttribute,
  type XmlElement,
} from "./xml/tree";
import { isXmlSafe, writeXml } from "./xml/write";

/** Options for {@link toUbl}. */
export interface ToUblOptions {
  /** The PINT A-NZ version to write. Default: the version mandatory on `conversionDate`. */
  target?: Target;
  /** The day of the conversion (YYYY-MM-DD), to pick the default target. The function reads no clock. */
  conversionDate?: string;
  /** The business's own ABN: the buyer's electronic address when the document has no buyer ABN. */
  ownAbn?: string;
  /**
   * The business's own registered name: the buyer name (ibt-044) when the
   * document prints none, such as the ABR name of `ownAbn`.
   */
  ownName?: string;
  /**
   * Bookkee's id for the document: the invoice number (ibt-001) when the
   * document prints none. Default: the document's `id`, else `n/a`. Such
   * output is for local validation only, never for sending.
   */
  id?: string;
  /**
   * Validation-only mode: for a supplier with neither an
   * ABN nor an NZBN, write the UBL without the seller's electronic address
   * (ibt-034) so the full validator can run on it. The result is never for output.
   */
  validationOnly?: boolean;
}

/** Whose fault a refusal is. */
export type RefusalKind = "invoice_invalid" | "structural";

/** Why a refusal was made. */
export type RefusalReason =
  /** A totals formula fails beyond the PINT tolerance: the invoice's own arithmetic. */
  | "arithmetic"
  /** An amount has more decimals than its currency allows. The converter never rounds. */
  | "too_many_decimals"
  /** A value that must be a decimal string isn't one. */
  | "not_a_decimal"
  /** A line, allowance or charge has no tax category. */
  | "missing_tax_category"
  /** A required term is missing and can't be derived. */
  | "missing_term"
  /**
   * Only the total is known: no "includes GST" statement and no evidence that
   * the page shows no GST. A layout fault.
   */
  | "totals_incomplete"
  /** A GST label is on the page but no amount was read beside it. A layout fault. */
  | "gst_amount_unread"
  /**
   * The GST decision table gives no category: held for
   * review.
   */
  | "gst_split_unknown"
  /** No buyer name printed and none held for the ABN used. */
  | "buyer_name_missing"
  /** No ABN or NZBN for the seller's electronic address (ibt-034). */
  | "seller_address_missing"
  /** No ABN for the buyer's electronic address (ibt-049). */
  | "buyer_address_missing"
  /** A value can't be written as it is. */
  | "invalid_value"
  /** The document can't be written as PINT A-NZ billing at all. */
  | "unsupported"
  /** A tax other than GST, such as WET or LCT: PINT A-NZ invoices carry GST only. */
  | "tax_not_gst";

/** One reason toUbl refused. */
export interface RefusalEntry {
  /** The PINT rule id, or the business term, that fails. */
  rule: string;
  reason: RefusalReason;
  kind: RefusalKind;
  /** JSON Pointers into the document. */
  pointers: string[];
  message: string;
}

/** toUbl's refusal: no UBL at all. */
export interface Refusal {
  ok: false;
  code: "PEPPOL_RULES_FAILED";
  target: Target;
  /** Every failed check, not only the first. */
  refusals: RefusalEntry[];
  warnings: ConversionWarning[];
}

/** toUbl's success. */
export interface ToUblResult {
  ok: true;
  xml: string;
  report: ConversionReport;
  /** Each UBL element path written → the JSON Pointer its value came from. */
  paths: Record<string, string>;
  /** True in validation-only mode: the UBL is for validation, never for output. */
  validationOnly: boolean;
  /**
   * The failed assertions a validator may ignore, because validation-only mode
   * left the seller's identifiers (and, when unknown, its country) out. Empty
   * otherwise. Test a failure with {@link isIgnorableFailure}.
   */
  ignorable: IgnorableRule[];
}

/** A failed assertion that may be ignored: its rule, and where it may fail. */
export interface IgnorableRule {
  /** The rule id, such as "ibr-081". */
  rule: string;
  /**
   * A location prefix, as an XPath with an index on every step after the root
   * (`/Invoice/cac:AccountingSupplierParty[1]/...`). When given, only a
   * failure whose location starts with it may be ignored.
   */
  location?: string;
}

/**
 * The PINT A-NZ rules validation-only mode may make fail: the seller electronic address (ibr-081), a seller
 * identifier (ibr-co-26), and the seller's ABN or NZBN for its country
 * (aligned-ibr-001-aunz, aligned-ibr-002-aunz).
 */
export const VALIDATION_ONLY_RULES: readonly string[] = [
  "ibr-081",
  "ibr-co-26",
  "aligned-ibr-001-aunz",
  "aligned-ibr-002-aunz",
];

/** Added when the seller's country is neither printed nor stated: postal address (ibr-008) and country (ibr-009). */
export const VALIDATION_ONLY_COUNTRY_RULES: readonly string[] = ["ibr-008", "ibr-009"];

/** The seller's country code (ibt-040), where ibr-cl-14 may be ignored. */
function sellerCountryPath(root: string): string {
  return `/${root}/cac:AccountingSupplierParty[1]/cac:Party[1]/cac:PostalAddress[1]/cac:Country[1]/cbc:IdentificationCode[1]`;
}

/**
 * True when a validator's failed assertion is one of `ignorable`: the same
 * rule, and a location that starts with the entry's location, if it has one.
 */
export function isIgnorableFailure(
  failure: { rule: string; location: string },
  ignorable: readonly IgnorableRule[],
): boolean {
  return ignorable.some(
    (entry) =>
      entry.rule === failure.rule &&
      (entry.location === undefined || failure.location.startsWith(entry.location)),
  );
}

const MONEY_TOTALS = [
  "lines",
  "allowances",
  "charges",
  "net",
  "tax",
  "rounding",
  "total",
  "paid",
  "due",
] as const;

type Built = XmlElement | undefined;

/** Builds the output tree and remembers where each value came from. */
class Builder {
  readonly pointers = new Map<XmlElement, string>();
  private readonly rootNs: string;

  constructor(rootNs: string) {
    this.rootNs = rootNs;
  }

  private resolve(step: string): { ns: string; local: string } {
    return parseStepName(step, this.rootNs);
  }

  /** A leaf with text; `undefined` when the value is absent or empty. */
  leaf(
    step: string,
    value: string | undefined,
    pointer?: string,
    attrs: Record<string, string | undefined> = {},
  ): Built {
    if (value === undefined || value === "") return undefined;
    const { ns, local } = this.resolve(step);
    const list: XmlAttribute[] = Object.entries(attrs)
      .filter((e): e is [string, string] => e[1] !== undefined && e[1] !== "")
      .map(([name, v]) => ({ ns: "", local: name, value: v }));
    const el: XmlElement = {
      kind: "element",
      ns,
      local,
      attrs: list,
      children: [{ kind: "text", value }],
    };
    if (pointer !== undefined) this.pointers.set(el, pointer);
    return el;
  }

  /** A container; `undefined` when it has no children (UBL forbids empty elements). */
  group(step: string, children: Built[], pointer?: string): Built {
    const kids = children.filter((c): c is XmlElement => c !== undefined);
    if (kids.length === 0) return undefined;
    const { ns, local } = this.resolve(step);
    const el: XmlElement = { kind: "element", ns, local, attrs: [], children: kids };
    if (pointer !== undefined) this.pointers.set(el, pointer);
    return el;
  }
}

function dec(value: string | undefined): Decimal | undefined {
  return value === undefined ? undefined : (parseDecimal(value) ?? undefined);
}

/** An identifier written with a scheme, and the pointer it came from. */
type Ref = { scheme: string; value: string; pointer: string };

const HUNDRED: Decimal = { units: 100n, scale: 0 };
const CENT: Decimal = { units: 1n, scale: 2 };
const TWO_CENTS: Decimal = { units: 2n, scale: 2 };
const ONE: Decimal = { units: 1n, scale: 0 };

function sumOfKind(items: readonly AllowanceCharge[], kind: AllowanceCharge["kind"]): Decimal {
  return sum(
    items
      .filter((ac) => ac.kind === kind)
      .map((ac) => dec(ac.amount))
      .filter((d): d is Decimal => d !== undefined),
  );
}

/**
 * Round each exact net half-up to cents, then move the cents still missing
 * (or extra) one each to the lines with the largest rounding remainders, so
 * the nets sum to `target`. `undefined` when that needs more than one cent a
 * line, unless `uncapped`: then the cents go round the lines again in the same
 * order (only ever needed with one line, for the 0.02 a GST-inclusive net may
 * be off its exact value).
 */
function allocateCents(
  exact: readonly Decimal[],
  target: Decimal,
  uncapped = false,
): Decimal[] | undefined {
  const nets = exact.map((e) => round(e, 2));
  const missingCents = round(subtract(target, sum(nets)), 2).units;
  const count = missingCents < 0n ? -missingCents : missingCents;
  if (count > BigInt(nets.length) && (!uncapped || nets.length === 0)) return undefined;
  const order = exact
    .map((e, i) => ({ i, remainder: subtract(e, nets[i] as Decimal) }))
    .sort(
      (a, b) =>
        (missingCents > 0n
          ? compare(b.remainder, a.remainder)
          : compare(a.remainder, b.remainder)) || a.i - b.i,
    );
  for (let k = 0; k < Number(count); k++) {
    const { i } = order[k % order.length] as { i: number };
    nets[i] =
      missingCents > 0n ? add(nets[i] as Decimal, CENT) : subtract(nets[i] as Decimal, CENT);
  }
  return nets;
}

/**
 * The net price (ibt-146): `gross` × `base` ÷ `quantity`, rounded half-up to
 * the fewest decimals, from 2 to 6, for which quantity × price ÷ base is
 * within 0.02 of `gross` (aligned-ibrp-053). 6 decimals when none is.
 */
function priceFor(gross: Decimal, quantity: Decimal, base: Decimal = ONE): Decimal {
  const scaledGross = multiply(gross, base);
  let price = divide(scaledGross, quantity, 6);
  for (let scale = 2; scale <= 6; scale++) {
    const candidate = divide(scaledGross, quantity, scale);
    if (within(multiply(quantity, candidate), scaledGross, multiply(TWO_CENTS, base))) {
      price = candidate;
      break;
    }
  }
  return price;
}

/** The base quantity as an object with a string value, or `undefined` (absent, or in another shape). */
function baseQuantityOf(line: Line): { value: string; unit: string | undefined } | undefined {
  const bq: unknown = line.base_quantity;
  if (bq === null || typeof bq !== "object") return undefined;
  const { value, unit } = bq as { value?: unknown; unit?: unknown };
  if (typeof value !== "string") return undefined;
  return { value, unit: typeof unit === "string" ? unit : undefined };
}

/** The line's unit code (ibt-130): as given, else mapped from the unit, else EA. */
function unitCodeOf(line: Line): string {
  return line.unit_code ?? (line.unit === undefined ? undefined : unitCodeFor(line.unit)) ?? "EA";
}

/** The country an ABN (AU) or NZBN (NZ) identifier gives. */
function countryOfIdentifier(ref: Ref): string | undefined {
  if (ref.scheme === SCHEME_ABN) return "AU";
  if (ref.scheme === SCHEME_GLN && isNzbnEndpoint(ref.value)) return "NZ";
  return undefined;
}

interface Breakdown {
  rows: TaxBreakdown[];
  reasons: string[];
  /** How many tax amounts were worked out rather than taken as printed. */
  computed: number;
  failure?: string;
}

/**
 * The tax breakdown from the lines: one row per (category,
 * rate), the taxable amount the sum of its line nets less allowances plus
 * charges; the tax 0.00 for Z, E, G and O; for S the printed GST total when
 * there is one S rate, else taxable × rate ÷ 100 half-up, with any difference
 * from the printed GST total (up to 1.00) on the S row with the largest
 * taxable amount. With more than one GST-inclusive rate, each S row is its
 * rate's share, G × r / (1 + r), rounded half away from zero, and the
 * difference goes on the row with the largest G.
 */
function breakdownOf(
  lines: readonly Line[],
  nets: readonly Decimal[],
  acs: readonly AllowanceCharge[],
  printedTax: Decimal | undefined,
  inclusive?: readonly InclusiveRate[],
): Breakdown {
  const groups = new Map<string, { tax: Tax; base: Decimal }>();
  const add_ = (tax: Tax | undefined, amount: Decimal) => {
    const code = categoryCode(tax) as string;
    const percent = code === "O" ? undefined : dec(tax?.percent);
    const key = `${code}|${percent === undefined ? "" : format(round(percent, 6))}`;
    const group = groups.get(key) ?? { tax: tax as Tax, base: ZERO };
    group.base = add(group.base, amount);
    groups.set(key, group);
  };
  lines.forEach((line, i) => {
    add_(line.tax, nets[i] as Decimal);
  });
  for (const ac of acs) {
    const amount = dec(ac.amount);
    if (amount !== undefined) add_(ac.tax, ac.kind === "charge" ? amount : negate(amount));
  }
  const rows: TaxBreakdown[] = [];
  const reasons: string[] = [];
  const standard: number[] = [];
  for (const { tax, base } of groups.values()) {
    const code = categoryCode(tax);
    const row: TaxBreakdown = {
      category: tax.category,
      rate: tax.rate,
      base: format(round(base, 2)),
    };
    if (tax.code !== undefined) row.code = tax.code;
    if (code !== "O" && tax.percent !== undefined) row.percent = tax.percent;
    const share =
      code === "S" && inclusive !== undefined && inclusive.length > 1
        ? inclusive.find((r) => compare(r.percent, dec(tax.percent) ?? ZERO) === 0)
        : undefined;
    if (share !== undefined) {
      standard.push(rows.length);
      row.amount = format(share.worked);
      reasons.push("The GST share of the GST-inclusive value at the rate: G × r / (1 + r)");
    } else if (code === "S") {
      standard.push(rows.length);
      row.amount = format(
        round(divide(multiply(base, dec(tax.percent) as Decimal), HUNDRED, 4), 2),
      );
      reasons.push("Taxable amount × rate ÷ 100, rounded half-up");
    } else {
      row.amount = "0.00";
      reasons.push(`No GST in category ${code}`);
    }
    rows.push(row);
  }
  let computed = standard.length;
  let failure: string | undefined;
  if (printedTax !== undefined && standard.length === 1) {
    const row = rows[standard[0] as number] as TaxBreakdown;
    row.amount = format(printedTax);
    reasons[standard[0] as number] = "The printed GST total: the only standard-rated row";
    computed = 0;
  } else if (printedTax !== undefined && standard.length > 1) {
    const difference = subtract(printedTax, sum(rows.map((r) => dec(r.amount) as Decimal)));
    if (compare(difference, ZERO) !== 0) {
      if (!within(difference, ZERO, ONE)) {
        failure = `The GST rows sum to ${format(subtract(printedTax, difference))}, more than 1.00 from the printed GST ${format(printedTax)}`;
      } else if (inclusive !== undefined && inclusive.length > 1) {
        // The leftover cents go on the row with the largest G.
        const gOf = (i: number) =>
          abs(
            (
              inclusive.find(
                (r) => compare(r.percent, dec(rows[i]?.percent) ?? ZERO) === 0,
              ) as InclusiveRate
            ).g,
          );
        const largest = standard.reduce((a, b) => (compare(gOf(b), gOf(a)) > 0 ? b : a));
        const row = rows[largest] as TaxBreakdown;
        row.amount = format(add(dec(row.amount) as Decimal, difference));
        reasons[largest] =
          "The GST share at the rate, plus the cents that make the rows sum to the GST total, on the row with the largest GST-inclusive value";
      } else {
        const largest = standard.reduce((a, b) =>
          compare(abs(dec(rows[b]?.base) as Decimal), abs(dec(rows[a]?.base) as Decimal)) > 0
            ? b
            : a,
        );
        const row = rows[largest] as TaxBreakdown;
        row.amount = format(add(dec(row.amount) as Decimal, difference));
        reasons[largest] =
          "Taxable amount × rate ÷ 100, plus the cents that make the rows sum to the printed GST";
      }
    }
  }
  return { rows, reasons, computed, failure };
}

const ZERO_CENTS: Decimal = { units: 0n, scale: 2 };
const ELEVEN: Decimal = { units: 11n, scale: 0 };
const S10: Tax = { category: "GST", rate: "standard", percent: "10" };
const O_TAX: Tax = { category: "GST", rate: "out_of_scope" };
/** The item name of a line made from the totals when the notes give none. */
export const MINIMAL_ITEM_NAME = "Goods and services as invoiced";

function isS10(tax: Tax | undefined): boolean {
  const percent = dec(tax?.percent);
  return (
    categoryCode(tax) === "S" &&
    percent !== undefined &&
    compare(percent, { units: 10n, scale: 0 }) === 0
  );
}

/** The first sentence of the prose, cut at a word to under 100 characters. */
export function summaryOf(prose: string): string | undefined {
  const text = prose.replace(/\s+/g, " ").trim();
  if (text === "") return undefined;
  const first = (/^.*?[.!?](?=\s|$)/.exec(text)?.[0] ?? text).trim();
  if (first.length < 100) return first;
  const cut = first.slice(0, 99);
  const space = cut.lastIndexOf(" ");
  return `${(space > 0 ? cut.slice(0, space) : cut).replace(/[\s,;:–-]+$/, "")}…`;
}

/** The evidence key and label for an "includes GST" statement. */
const INCLUDES_GST_POINTER = "/totals/tax";
const INCLUDES_GST_LABEL = "includes_gst";

/**
 * Whether the document states that its total includes GST: evidence on
 * `/totals/tax` with `status: "label_only"` and
 * `ext["dev.bookkee"].label: "includes_gst"` (the statement in `source_text`).
 */
export function hasIncludesGstStatement(document: BookkeeDocument): boolean {
  const entry = taxEvidence(document);
  return entry?.status === "label_only" && entry.ext?.["dev.bookkee"]?.label === INCLUDES_GST_LABEL;
}

/**
 * Whether the page shows no GST: evidence on
 * `/totals/tax` with `status: "not_found"` (looked, not on the document) and
 * no GST total. With no evidence at all, an absent GST total is unknown.
 */
export function pageShowsNoGst(document: BookkeeDocument): boolean {
  return taxEvidence(document)?.status === "not_found" && document.totals?.tax === undefined;
}

/**
 * Whether a GST label is on the page with no amount read beside it:
 * `label_only` on `/totals/tax` without the `includes_gst` label.
 */
export function gstAmountUnread(document: BookkeeDocument): boolean {
  const entry = taxEvidence(document);
  return (
    entry?.status === "label_only" &&
    entry.ext?.["dev.bookkee"]?.label !== INCLUDES_GST_LABEL &&
    document.totals?.tax === undefined
  );
}

interface EvidenceEntry {
  status?: unknown;
  ext?: { "dev.bookkee"?: { label?: unknown } };
}

/** The Bookkee evidence entry for a JSON Pointer. */
function evidenceAt(document: BookkeeDocument, pointer: string): EvidenceEntry | undefined {
  const evidence = document.evidence as { fields?: Record<string, EvidenceEntry> } | undefined;
  return evidence?.fields?.[pointer];
}

function taxEvidence(document: BookkeeDocument): EvidenceEntry | undefined {
  return evidenceAt(document, INCLUDES_GST_POINTER);
}

/** Categories with no GST: free, input-taxed, export, out of scope. */
const NO_GST = new Set(["Z", "E", "G", "O"]);

/** One GST rate of a GST-inclusive document: G, and G × r / (1 + r). */
interface InclusiveRate {
  percent: Decimal;
  /** The GST-inclusive value of the items at this rate. */
  g: Decimal;
  /** G × r / (1 + r), unrounded (10 places). */
  share: Decimal;
  /** The share carried to 5 places and rounded half away from zero to the cent. */
  worked: Decimal;
}

/**
 * The GST rates of a GST-inclusive document, every
 * line and document allowance or charge in a category, at a rate when S.
 * With one rate, G is the total less the items with no GST; with more, G is
 * the sum of the items at the rate (allowances and charges, GST-exclusive,
 * grossed up). `undefined` when the document is not of that kind.
 */
function inclusiveRates(
  totals: Totals,
  lines: readonly Line[],
  acs: readonly AllowanceCharge[],
): { rates: InclusiveRate[]; total: Decimal; totalDerived: boolean } | undefined {
  if (totals.prices_include_tax !== true || lines.length === 0) return undefined;
  const items = [
    ...lines.map((l) => ({ tax: l.tax, amount: dec(l.net), sign: 1n, inclusive: true })),
    ...acs.map((ac) => ({
      tax: ac.tax,
      amount: dec(ac.amount),
      sign: ac.kind === "charge" ? 1n : -1n,
      inclusive: false,
    })),
  ];
  const byRate = new Map<string, { percent: Decimal; g: Decimal }>();
  let noGst = ZERO;
  for (const item of items) {
    const code = categoryCode(item.tax);
    if (item.amount === undefined) return undefined;
    const signed = item.sign < 0n ? negate(item.amount) : item.amount;
    if (code !== undefined && NO_GST.has(code)) {
      noGst = add(noGst, signed);
      continue;
    }
    const percent = dec(item.tax?.percent);
    if (code !== "S" || percent === undefined) return undefined;
    const key = format(round(percent, 6));
    const entry = byRate.get(key) ?? { percent, g: ZERO };
    const gross = item.inclusive
      ? signed
      : divide(multiply(signed, add(HUNDRED, percent)), HUNDRED, 10);
    entry.g = add(entry.g, gross);
    byRate.set(key, entry);
  }
  const rates = [...byRate.values()];
  const given = dec(totals.total);
  const total = given ?? round(add(noGst, sum(rates.map((r) => r.g))), 2);
  const only = rates[0];
  if (rates.length === 1 && only !== undefined) only.g = subtract(total, noGst);
  return {
    rates: rates.map(({ percent, g }) => {
      const share = divide(multiply(g, percent), add(HUNDRED, percent), 10);
      return { percent, g, share, worked: round(round(share, 5), 2) };
    }),
    total,
    totalDerived: given === undefined,
  };
}

/**
 * Whether the supplier is Australian for the GST decision table: it has a
 * valid ABN. With no ABN there is no tax invoice and no GST credit.
 */
function isAuSupplier(party: Party | undefined): boolean {
  return abnOf(party) !== undefined;
}

/**
 * A minimal invoice (prose, one price, an ABN), completed so it can be
 * written: the third of net, GST and total from the other two (GST as 1/11
 * of a total stated to include GST), each line's category from the GST
 * shown, and one line holding the GST-exclusive total when there are none.
 * Every value made here is recorded as derived.
 */
function minimalOf(
  doc: BookkeeDocument,
  derive: (term: DerivedTerm) => void,
  warn: (code: string, detail: string, pointer?: string) => void,
  refuse: (rule: string, reason: RefusalReason, pointers: string[], message: string) => void,
): { doc: BookkeeDocument; splitUnknown: boolean } {
  const statement = hasIncludesGstStatement(doc);
  const totals: Totals = { ...doc.totals };
  let lines = doc.lines ?? [];
  const acs = doc.allowances_charges ?? [];
  const printedTaxes = doc.taxes ?? [];
  const set = (key: "net" | "tax" | "total", value: Decimal, ibt: string, reason: string) => {
    totals[key] = format(value);
    derive({ ibt, value: totals[key] as string, reason, pointer: `/totals/${key}` });
  };
  const printedCategories = [...lines, ...acs]
    .map((x) => x.tax)
    .filter((tax) => categoryCode(tax) !== undefined);

  // The total stated to include GST, and no GST printed:
  // an AU supplier's lines are all S, GST-inclusive, with GST 1/11 of the total
  // (au-tax fromInclusive's rounding: half a cent away from zero); another
  // supplier's lines are O.
  let total = dec(totals.total);
  let forced: Tax | undefined;
  let forcedWhy = "";
  let mixed = false;
  if (statement && totals.tax === undefined && total !== undefined && printedTaxes.length === 0) {
    const au = isAuSupplier(doc.supplier);
    const fits = au ? isS10 : (tax: Tax | undefined) => categoryCode(tax) === "O";
    if (!printedCategories.every(fits)) {
      mixed = true;
      refuse(
        "ibt-110",
        "gst_split_unknown",
        ["/totals/tax"],
        "The total is stated to include GST, but some lines are GST-free, exempt or out of scope: the GST can't be worked out",
      );
    } else if (au) {
      forced = S10;
      forcedWhy = "The total is stated to include GST: every line is taxable at 10%";
      totals.prices_include_tax = true;
      set(
        "tax",
        divide(total, ELEVEN, 2),
        "ibt-110",
        "The total is stated to include GST and no GST is printed: GST is 1/11 of the total",
      );
      warn(
        "gst_derived_inclusive",
        "The total is stated to include GST and no GST amount is printed: GST was worked out as 1/11 of the total",
        "/totals/tax",
      );
    } else {
      forced = O_TAX;
      forcedWhy =
        "The total is stated to include GST, but the supplier is not Australian: out of scope";
      set("tax", ZERO_CENTS, "ibt-110", "A supplier outside Australia charges no GST");
    }
  }
  // A GST label with no amount, or a page that shows no GST.
  let unread = false;
  if (totals.tax === undefined && printedTaxes.length === 0 && !statement) {
    if (gstAmountUnread(doc)) {
      unread = true;
      refuse(
        "ibt-110",
        "gst_amount_unread",
        ["/totals/tax"],
        "A GST label is on the page but no amount was read beside it: the GST field was not read",
      );
    } else if (
      [...lines, ...acs].some((x) => ["Z", "E", "G"].includes(categoryCode(x.tax) ?? "")) &&
      [...lines, ...acs].some((x) => categoryCode(x.tax) === undefined)
    ) {
      // Some lines GST-free, input-taxed or exported (0%) and others unmarked, with no GST
      // shown: the marks show the supplier deals in GST, so the unmarked lines may be
      // taxable with the GST not shown. Never O beside Z.
      mixed = true;
      refuse(
        "ibt-110",
        "gst_split_unknown",
        ["/totals/tax"],
        "Some lines are GST-free, input-taxed or exported and the rest are unmarked, and no GST is shown: held for review",
      );
    } else if (pageShowsNoGst(doc)) {
      forced = O_TAX;
      forcedWhy = "The page shows no GST: out of scope";
      set("tax", ZERO_CENTS, "ibt-110", "The page shows no GST: 0.00");
    }
  }
  // The third of net, GST and total from the other two.
  let net = dec(totals.net);
  let tax = dec(totals.tax);
  // With GST-exclusive lines, the GST-exclusive total is the sum of the line nets
  // less document allowances plus charges. Only when it is needed: the
  // total and GST, if both printed, give it already.
  const lineNets = lines.map((line) => dec(line.net));
  let netFromLines = false;
  if (
    net === undefined &&
    !(total !== undefined && tax !== undefined) &&
    lines.length > 0 &&
    !totals.prices_include_tax &&
    lineNets.every((d) => d !== undefined) &&
    acs.every((ac) => dec(ac.amount) !== undefined)
  ) {
    net = add(
      subtract(sum(lineNets as Decimal[]), sumOfKind(acs, "allowance")),
      sumOfKind(acs, "charge"),
    );
    set(
      "net",
      net,
      "ibt-109",
      "The sum of the GST-exclusive line nets, less allowances plus charges",
    );
    netFromLines = true;
  }
  if (net === undefined && total !== undefined && tax !== undefined) {
    net = subtract(total, tax);
    set("net", net, "ibt-109", "The total less the GST");
  } else if (
    tax === undefined &&
    net !== undefined &&
    total !== undefined &&
    printedTaxes.length === 0
  ) {
    const difference = subtract(total, net);
    if (mixed || unread) {
      // Already refused (held for review, or a GST label with no amount read
      // beside it): the GST stays unknown.
    } else if (netFromLines && !statement && compare(difference, ZERO_CENTS) === 0) {
      // Line nets that add up to the total, with no GST printed: an unread GST is
      // unknown, not none. Only the layout's not_found says the page shows no GST.
      refuse(
        "ibt-110",
        "totals_incomplete",
        ["/totals/tax"],
        "The lines add up to the total and no GST is printed: no evidence that the page shows no GST",
      );
    } else {
      tax = difference;
      set("tax", tax, "ibt-110", "The total less the GST-exclusive total");
    }
  } else if (
    total === undefined &&
    net !== undefined &&
    tax !== undefined &&
    // GST-inclusive lines give the total themselves: never net + GST, which
    // could contradict the line amounts.
    !(totals.prices_include_tax === true && lines.length > 0)
  ) {
    total = add(net, tax);
    set("total", total, "ibt-112", "The GST-exclusive total plus the GST");
  }
  if (
    lines.length === 0 &&
    total !== undefined &&
    net === undefined &&
    tax === undefined &&
    !gstAmountUnread(doc)
  ) {
    refuse(
      "ibt-110",
      "totals_incomplete",
      ["/totals/net", "/totals/tax"],
      'Only the total is known: no "includes GST" statement and no evidence that the page shows no GST',
    );
  }

  // The GST category, from the GST shown (the layout's line_category_from_gst).
  let category: Tax | undefined = forced;
  let why = forcedWhy;
  if (category === undefined && net !== undefined && tax !== undefined) {
    const anyRate =
      [...lines, ...acs].some((x) => x.tax?.percent !== undefined) ||
      printedTaxes.some((row) => row.percent !== undefined);
    if (tax.units === 0n && !statement && !anyRate && printedCategories.length === 0) {
      category = O_TAX;
      why = "No GST shown (GST printed as zero, no rate, no statement): out of scope";
    } else if (tax.units !== 0n) {
      // S when the GST is the standard rate p of the net: the one printed rate, else the country's.
      const p = standardRateOf(doc);
      const isSp = (x: Tax | undefined) =>
        categoryCode(x) === "S" && p !== undefined && compare(dec(x?.percent) ?? ZERO, p) === 0;
      if (
        p !== undefined &&
        printedCategories.every(isSp) &&
        within(tax, divide(multiply(net, p), HUNDRED, 4), CENT)
      ) {
        category = { category: "GST", rate: "standard", percent: format(p) };
        why = `The GST is ${format(p)}% of the GST-exclusive total: standard rate`;
      }
    }
  }
  if (category !== undefined) {
    const chosen = category;
    lines = lines.map((line, i) => {
      if (categoryCode(line.tax) !== undefined) return line;
      derive({
        ibt: "ibt-151",
        value: categoryCode(chosen) as string,
        reason: why,
        pointer: `/lines/${i}/tax`,
      });
      return { ...line, tax: chosen };
    });
  }

  // No lines: one line holding the GST-exclusive total.
  let pricesIncludeTax = totals.prices_include_tax;
  if (lines.length === 0 && net !== undefined && category !== undefined) {
    const amount = format(
      add(subtract(net, sumOfKind(acs, "charge")), sumOfKind(acs, "allowance")),
    );
    const name = summaryOf((doc.notes ?? []).join(" ")) ?? MINIMAL_ITEM_NAME;
    lines = [
      {
        item: { name },
        quantity: "1",
        unit_code: "EA",
        unit_price: amount,
        net: amount,
        tax: category,
      },
    ];
    pricesIncludeTax = undefined; // the line holds the GST-exclusive total
    const p = "/lines/0";
    derive({
      ibt: "ibg-25",
      value: "1 line",
      reason: "No lines: one line holds the GST-exclusive total",
      pointer: "/lines",
    });
    derive({
      ibt: "ibt-153",
      value: name,
      reason: "The first sentence of the notes, else a plain name",
      pointer: `${p}/item/name`,
    });
    derive({
      ibt: "ibt-129",
      value: "1",
      reason: "One line for the whole invoice",
      pointer: `${p}/quantity`,
    });
    derive({
      ibt: "ibt-130",
      value: "EA",
      reason: "One line for the whole invoice",
      pointer: `${p}/unit_code`,
    });
    derive({
      ibt: "ibt-146",
      value: amount,
      reason: "The GST-exclusive total, less charges, plus allowances",
      pointer: `${p}/unit_price`,
    });
    derive({
      ibt: "ibt-131",
      value: amount,
      reason: "The GST-exclusive total, less charges, plus allowances",
      pointer: `${p}/net`,
    });
    derive({
      ibt: "ibt-151",
      value: categoryCode(category) as string,
      reason: why,
      pointer: `${p}/tax`,
    });
  }
  const { prices_include_tax: _p, ...rest } = totals;
  // No category from the table with a GST amount known.
  const splitUnknown =
    mixed ||
    (category === undefined &&
      tax !== undefined &&
      tax.units !== 0n &&
      (lines.length === 0 || lines.some((line) => categoryCode(line.tax) === undefined)));
  if (splitUnknown && lines.length === 0 && !mixed) {
    refuse(
      "ibg-25",
      "gst_split_unknown",
      ["/lines", "/totals/tax"],
      "No lines, and the GST printed fits no single rate: held for review",
    );
  }
  return {
    doc: {
      ...doc,
      lines,
      totals:
        pricesIncludeTax === undefined ? rest : { ...rest, prices_include_tax: pricesIncludeTax },
    },
    splitUnknown,
  };
}

/**
 * The standard rate an unmarked line's GST is tested against: the one non-zero rate printed (the tax
 * breakdown, a line or an allowance or charge), else the standard rate of
 * the supplier's country: 10 for an AU supplier (a valid ABN), 15 for an NZ
 * supplier (a valid NZBN, or NZ printed as its country). Any other supplier
 * with no rate printed has none: its GST can't be tested.
 */
function standardRateOf(doc: BookkeeDocument): Decimal | undefined {
  const printed = [
    ...(doc.taxes ?? []).map((row) => row.percent),
    ...[...(doc.lines ?? []), ...(doc.allowances_charges ?? [])].map((x) => x.tax?.percent),
  ]
    .map((value) => dec(value))
    .filter((d): d is Decimal => d !== undefined && d.units !== 0n);
  const distinct = printed.filter((d, i) => printed.findIndex((e) => compare(e, d) === 0) === i);
  if (distinct.length === 1) return distinct[0];
  if (distinct.length > 0) return undefined;
  if (isAuSupplier(doc.supplier)) return { units: 10n, scale: 0 };
  if (isNzSupplier(doc.supplier)) return { units: 15n, scale: 0 };
  return undefined;
}

/** An NZ supplier for the GST decision table: a valid NZBN, or NZ printed as its country. */
function isNzSupplier(party: Party | undefined): boolean {
  return nzbnOf(party) !== undefined || party?.address?.country === "NZ";
}

/** The type codes ibr-cl-01 allows on an `Invoice` (PINT A-NZ 1.1.3 and 1.1.4). */
const INVOICE_CODES: ReadonlySet<string> = new Set(
  "71 80 82 84 102 218 219 331 380 382 383 386 388 393 395 480 553 575 623 780 817 870 875 876 877".split(
    " ",
  ),
);
/** The type codes ibr-cl-01 allows on a `CreditNote`. */
const CREDIT_NOTE_CODES: ReadonlySet<string> = new Set(["81", "83", "381", "396", "532"]);
/** Self-billed invoice (389), credit note (261) and debit note (527). */
const SELF_BILLED_CODES: ReadonlySet<string> = new Set(["261", "389", "527"]);

/** UNCL4461 credit transfer codes, which need a payment account id (ibt-084). */
const CREDIT_TRANSFER: ReadonlySet<string> = new Set(["30", "58"]);

/** A BPAY entry: code `BPAY`, or BPAY details with no code. */
function isBpay(m: PaymentMeans): boolean {
  return m.code === "BPAY" || (m.code === undefined && m.bpay !== undefined);
}

function abnOf(party: Party | undefined): { value: string; pointer: string } | undefined {
  const candidates: { value: string; pointer: string }[] = [];
  if (party?.tax_id?.scheme === "AU:ABN")
    candidates.push({ value: party.tax_id.value, pointer: "tax_id/value" });
  party?.identifiers?.forEach((id, i) => {
    if (id.scheme === "AU:ABN")
      candidates.push({ value: id.value, pointer: `identifiers/${i}/value` });
  });
  for (const c of candidates) {
    const abn = normaliseAbn(c.value);
    if (abn !== null && isValidAbn(abn)) return { value: abn, pointer: c.pointer };
  }
  return undefined;
}

function nzbnOf(party: Party | undefined): { value: string; pointer: string } | undefined {
  for (const [i, id] of (party?.identifiers ?? []).entries()) {
    if (id.scheme !== "NZ:NZBN" || !isValidNzbn(id.value)) continue;
    const nzbn = normaliseNzbn(id.value);
    if (nzbn !== null) return { value: nzbn, pointer: `identifiers/${i}/value` };
  }
  return undefined;
}

/** Walk every string in the parts of the document that are written. */
function unsafeStrings(value: unknown, pointer: string, out: string[]): void {
  if (typeof value === "string") {
    if (!isXmlSafe(value)) out.push(pointer);
  } else if (Array.isArray(value)) {
    value.forEach((v, i) => {
      unsafeStrings(v, `${pointer}/${i}`, out);
    });
  } else if (value !== null && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      unsafeStrings(v, `${pointer}/${k.replaceAll("~", "~0").replaceAll("/", "~1")}`, out);
    }
  }
}

/**
 * Convert a Bookkee JSON document to PINT A-NZ UBL 2.1, or refuse.
 *
 * Send-strict: nothing is fixed to make the document pass. It derives only
 * the terms listed in the README, and records each in `report.derived`. It
 * refuses, with every reason at once and no partial output, when an
 * amount has too many decimals, a line has no tax category, a required term
 * is missing, the totals don't add up within the PINT tolerances, or
 * category O (outside the scope of GST) is mixed with another category.
 *
 * It does not validate: run the Rust validator on the UBL. Pure: no I/O, no
 * clock, no network. Pass `target`, or `conversionDate` to pick the version
 * mandatory that day.
 */
export function toUbl(
  document: BookkeeDocument,
  options: ToUblOptions = {},
): ToUblResult | Refusal {
  if (options.target !== undefined && !isTarget(options.target)) {
    throw new RangeError(`Unknown target ${String(options.target)}`);
  }
  if (options.target === undefined && options.conversionDate === undefined) {
    throw new TypeError("Give a target or a conversionDate: toUbl reads no clock");
  }
  const target = options.target ?? targetOn(options.conversionDate as string);
  let ownAbn: string | undefined;
  if (options.ownAbn !== undefined) {
    const abn = normaliseAbn(options.ownAbn);
    if (abn === null || !isValidAbn(abn))
      throw new RangeError(`ownAbn ${options.ownAbn} is not a valid ABN`);
    ownAbn = abn;
  }
  const ownName = options.ownName?.trim();
  if (ownName !== undefined && (ownName === "" || !isXmlSafe(ownName))) {
    throw new RangeError("ownName must be a name XML can hold");
  }
  if (options.id !== undefined && (options.id.trim() === "" || !isXmlSafe(options.id))) {
    throw new RangeError("id must be text XML can hold");
  }

  let doc = document;
  const report = newReport("bookkee_to_ubl", target);
  const refusals: RefusalEntry[] = [];
  const refuse = (rule: string, reason: RefusalReason, pointers: string[], message: string) =>
    refusals.push({
      rule,
      reason,
      kind: reason === "arithmetic" ? "invoice_invalid" : "structural",
      pointers,
      message,
    });
  const missing = (ibt: string, pointer: string, what: string) =>
    refuse(ibt, "missing_term", [pointer], `${what} (${ibt}) is missing and can't be derived`);
  const warn = (code: string, detail: string, pointer?: string, rule?: string) =>
    report.warnings.push({
      code,
      ...(rule === undefined ? {} : { rule }),
      detail,
      ...(pointer === undefined ? {} : { pointer }),
    });
  const derive = (term: DerivedTerm) => report.derived.push(term);

  // --- What can be written at all -----------------------------------------
  const peppol = doc.ext?.["org.peppol"];
  if (doc.type === "purchase_order" || doc.type === "delivery_docket") {
    refuse(
      "ibt-003",
      "unsupported",
      ["/type"],
      `A ${doc.type} is not a PINT A-NZ invoice; Order and Despatch Advice are not supported in this version`,
    );
  }
  if (peppol?.selfBilling === true) {
    refuse(
      "ibt-024",
      "unsupported",
      ["/ext/org.peppol/selfBilling"],
      "Self-billed documents are received only; they are never written",
    );
  }
  let typeCode: string | undefined;
  if (doc.type === "invoice") typeCode = "380";
  else if (doc.type === "credit_note") typeCode = "381";
  else if (doc.type === "debit_note") typeCode = "383";
  else if (doc.type === "other") typeCode = peppol?.typeCode?.trim();
  if (typeCode === undefined && doc.type !== "purchase_order" && doc.type !== "delivery_docket") {
    missing("ibt-003", "/type", "The document type code");
  }
  const isCreditNote =
    doc.type === "credit_note" || (typeCode !== undefined && CREDIT_NOTE_TYPE_CODES.has(typeCode));
  // ibr-cl-01: only these type codes pass, per root.
  if (typeCode !== undefined) {
    const code = typeCode;
    if (SELF_BILLED_CODES.has(code)) {
      // Already refused as self-billed (ibt-024) when the flag is set.
      if (peppol?.selfBilling !== true)
        refuse(
          "ibt-003",
          "unsupported",
          ["/ext/org.peppol/typeCode"],
          `Type code ${code} is self-billed; self-billed documents are received only, never written`,
        );
    } else if (!(isCreditNote ? CREDIT_NOTE_CODES : INVOICE_CODES).has(code)) {
      refuse(
        "ibr-cl-01",
        "invalid_value",
        ["/ext/org.peppol/typeCode"],
        `Type code ${code} is not a PINT A-NZ ${isCreditNote ? "credit note" : "invoice"} type code`,
      );
    }
  }
  if (doc.type === "credit_note" && (doc.preceding ?? []).length === 0) {
    warn(
      "W_NO_PRECEDING",
      "A credit note with no preceding invoice reference (BG-3)",
      "/preceding",
    );
  }

  const unsafe: string[] = [];
  const { bookkeeping: _b, evidence: _e, ext: _x, ...written } = doc;
  unsafeStrings(written, "", unsafe);
  unsafeStrings(peppol?.unmapped ?? [], "/ext/org.peppol/unmapped", unsafe);
  for (const pointer of unsafe) {
    refuse("xml-char", "invalid_value", [pointer], "The value has a character XML can't hold");
  }

  // --- Taxes other than GST, and kept fragments PINT A-NZ can't hold ----------------
  // Absent means GST; blank is refused, like any scheme that isn't GST.
  const notGst = (rule: string, pointer: string, category: string | undefined, what: string) => {
    if (category !== undefined && category.trim().toUpperCase() !== "GST")
      refuse(
        rule,
        "tax_not_gst",
        [`${pointer}/category`],
        `${what} is ${category.trim() === "" ? "blank" : category}, not GST: PINT A-NZ invoices carry GST only`,
      );
  };
  (doc.lines ?? []).forEach((line, i) => {
    notGst("aligned-ibrp-050-aunz", `/lines/${i}/tax`, line.tax?.category, `Line ${i + 1}'s tax`);
    // The base quantity's shape: { value, unit? } since this version.
    const bq: unknown = line.base_quantity;
    const unit = (bq as { unit?: unknown } | null)?.unit;
    if (
      bq !== undefined &&
      (baseQuantityOf(line) === undefined || (unit !== undefined && typeof unit !== "string"))
    ) {
      refuse(
        "ibt-149",
        "invalid_value",
        [`/lines/${i}/base_quantity`],
        `Line ${i + 1}'s base_quantity must be an object { value, unit? } with string values; the string form is no longer read`,
      );
    }
    if ((line as { base_unit_code?: unknown }).base_unit_code !== undefined) {
      refuse(
        "ibt-150",
        "invalid_value",
        [`/lines/${i}/base_unit_code`],
        `Line ${i + 1}'s base_unit_code is no longer read: give the unit as base_quantity.unit`,
      );
    }
  });
  (doc.allowances_charges ?? []).forEach((ac, j) => {
    notGst(
      ac.kind === "charge" ? "aligned-ibrp-037-aunz" : "aligned-ibrp-032-aunz",
      `/allowances_charges/${j}/tax`,
      ac.tax?.category,
      `Document ${ac.kind} ${j + 1}'s tax`,
    );
  });
  (doc.taxes ?? []).forEach((row, k) => {
    notGst("aligned-ibrp-047-aunz", `/taxes/${k}`, row.category, `Tax breakdown ${k + 1}'s tax`);
  });
  (peppol?.unmapped ?? []).forEach((fragment, i) => {
    const pointer = `/ext/org.peppol/unmapped/${i}`;
    let el: XmlElement;
    try {
      el = parseXml(fragment.xml);
    } catch {
      return; // Placing it warns.
    }
    const line =
      /^\/(?:Invoice|CreditNote)\/cac:(?:Invoice|CreditNote)Line\[(\d+)\]\/cac:Price\[\d+\]\/cbc:BaseQuantity\[\d+\]$/.exec(
        fragment.path,
      );
    if (line !== null) {
      const printed = textOf(el).trim();
      const value = parseDecimal(printed);
      if (value === null || value.units <= 0n) {
        refuse(
          "ibr-087",
          "invalid_value",
          [`/lines/${Number(line[1]) - 1}`, pointer],
          `Line ${line[1]}'s kept base quantity (ibt-149) is "${printed}"; it must be a decimal above zero`,
        );
      }
    }
    if (/\/cac:TaxTotal\[\d+\]/.test(fragment.path)) {
      const schemes: string[] = [];
      const walk = (node: XmlElement) => {
        for (const c of node.children) {
          if (c.kind !== "element") continue;
          if (c.ns === NS.cac && c.local === "TaxScheme") {
            for (const id of c.children)
              if (id.kind === "element" && id.ns === NS.cbc && id.local === "ID")
                schemes.push(textOf(id).trim());
          } else walk(c);
        }
      };
      walk(el);
      for (const scheme of schemes.filter((s) => s.toUpperCase() !== "GST")) {
        refuse(
          "aligned-ibrp-047-aunz",
          "tax_not_gst",
          [pointer],
          `A kept tax subtotal is ${scheme === "" ? "blank" : scheme}, not GST: PINT A-NZ invoices carry GST only`,
        );
      }
    }
  });

  // --- Decimals ---------------------------------------------------------------
  const currency = doc.currency;
  const minor = (currency === undefined ? undefined : currencyMinorUnits(currency)) ?? 2;
  const checkMoney = (value: string | undefined, pointer: string) => {
    if (value === undefined) return;
    if (!isDecimalString(value))
      refuse("decimal", "not_a_decimal", [pointer], `${value} is not a decimal string`);
    else if (scaleOf(value) > minor) {
      refuse(
        "aligned-ibrp-005",
        "too_many_decimals",
        [pointer],
        `${value} has more than ${minor} decimals; amounts are never rounded`,
      );
    }
  };
  const checkDecimal = (value: string | undefined, pointer: string) => {
    if (value !== undefined && !isDecimalString(value)) {
      refuse("decimal", "not_a_decimal", [pointer], `${value} is not a decimal string`);
    }
  };
  for (const key of MONEY_TOTALS) checkMoney(doc.totals?.[key], `/totals/${key}`);
  (doc.taxes ?? []).forEach((row, i) => {
    checkMoney(row.base, `/taxes/${i}/base`);
    checkMoney(row.amount, `/taxes/${i}/amount`);
    checkDecimal(row.percent, `/taxes/${i}/percent`);
  });
  const checkAc = (ac: AllowanceCharge, pointer: string) => {
    checkMoney(ac.amount, `${pointer}/amount`);
    checkMoney(ac.base, `${pointer}/base`);
    checkDecimal(ac.percent, `${pointer}/percent`);
    checkDecimal(ac.tax?.percent, `${pointer}/tax/percent`);
  };
  (doc.allowances_charges ?? []).forEach((ac, i) => {
    checkAc(ac, `/allowances_charges/${i}`);
  });
  (doc.lines ?? []).forEach((line, i) => {
    checkMoney(line.net, `/lines/${i}/net`);
    checkDecimal(line.quantity, `/lines/${i}/quantity`);
    checkDecimal(line.unit_price, `/lines/${i}/unit_price`);
    checkDecimal(baseQuantityOf(line)?.value, `/lines/${i}/base_quantity/value`);
    checkDecimal(line.tax?.percent, `/lines/${i}/tax/percent`);
    (line.allowances_charges ?? []).forEach((ac, j) => {
      checkAc(ac, `/lines/${i}/allowances_charges/${j}`);
    });
  });
  const decimalsOk = refusals.every(
    (r) => r.reason !== "not_a_decimal" && r.reason !== "too_many_decimals",
  );

  // --- Minimal invoices: a number, the totals, categories, one line --------------
  if (doc.number === undefined) {
    const number = options.id ?? doc.id ?? "n/a";
    doc = { ...doc, number };
    derive({
      ibt: "ibt-001",
      value: number,
      reason:
        number === "n/a"
          ? "No invoice number: n/a (for local validation only)"
          : "No invoice number: Bookkee's id for the document (for local validation only)",
      pointer: "/number",
    });
  }
  let splitUnknown = false;
  if (decimalsOk) ({ doc, splitUnknown } = minimalOf(doc, derive, warn, refuse));

  // --- Header terms -------------------------------------------------------------
  if (doc.number === undefined) missing("ibt-001", "/number", "The invoice number");
  if (doc.issue_date === undefined) missing("ibt-002", "/issue_date", "The issue date");
  if (currency === undefined) missing("ibt-005", "/currency", "The currency");
  if (doc.supplier?.name === undefined) missing("ibt-027", "/supplier/name", "The seller name");
  let buyerName = doc.buyer?.name;
  if (buyerName === undefined) {
    if (ownName !== undefined) {
      buyerName = ownName;
      derive({
        ibt: "ibt-044",
        value: ownName,
        reason: "Buyer name from the business's own registered name",
        pointer: "/buyer/name",
      });
    } else {
      refuse(
        "ibt-044",
        "buyer_name_missing",
        ["/buyer/name"],
        "No buyer name is printed and none is held for the ABN used (ownName)",
      );
    }
  }

  // --- Lines: checks, and GST-exclusive exact nets ----------------------------------
  const includesTax = doc.totals?.prices_include_tax === true;
  const lines = doc.lines ?? [];
  if (lines.length === 0) missing("ibg-25", "/lines", "At least one invoice line");
  const exactNets: (Decimal | undefined)[] = [];
  lines.forEach((line, i) => {
    const p = `/lines/${i}`;
    const code = categoryCode(line.tax);
    if (code === undefined) {
      refuse(
        "aligned-ibrp-050-aunz",
        splitUnknown ? "gst_split_unknown" : "missing_tax_category",
        [`${p}/tax`],
        splitUnknown
          ? `Line ${i + 1} has no tax category, and the GST shown gives none (held for review)`
          : `Line ${i + 1} has no tax category, and nothing on the document gives one`,
      );
    } else if (code !== "O" && line.tax?.percent === undefined) {
      missing("ibt-152", `${p}/tax/percent`, `Line ${i + 1}'s tax rate`);
    }
    if (line.net === undefined) missing("ibt-131", `${p}/net`, `Line ${i + 1}'s net amount`);
    if (
      line.quantity === undefined &&
      (line.unit_price !== undefined || baseQuantityOf(line) !== undefined)
    ) {
      missing("ibt-129", `${p}/quantity`, `Line ${i + 1}'s quantity`);
    }
    const baseQty = decimalsOk ? dec(baseQuantityOf(line)?.value) : undefined;
    if (baseQty !== undefined && baseQty.units <= 0n) {
      refuse(
        "ibr-087",
        "invalid_value",
        [`${p}/base_quantity/value`],
        `Line ${i + 1}'s base quantity is ${baseQuantityOf(line)?.value}; it must be above zero`,
      );
    }
    const baseUnit = baseQuantityOf(line)?.unit;
    if (baseUnit !== undefined) {
      const unitCode = unitCodeOf(line);
      if (baseUnit !== unitCode) {
        refuse(
          "ibr-088",
          "invalid_value",
          [`${p}/base_quantity/unit`, `${p}/unit_code`],
          `Line ${i + 1}'s base quantity unit is ${baseUnit}; its quantity unit is ${unitCode}`,
        );
      }
    }
    if (line.item?.name === undefined && line.description === undefined) {
      missing("ibt-153", `${p}/item/name`, `Line ${i + 1}'s item name`);
    }
    (line.allowances_charges ?? []).forEach((ac, j) => {
      if (ac.amount === undefined)
        missing(
          ac.kind === "charge" ? "ibt-141" : "ibt-136",
          `${p}/allowances_charges/${j}/amount`,
          "The line allowance or charge amount",
        );
    });
    const net = decimalsOk ? dec(line.net) : undefined;
    exactNets.push(net === undefined || !includesTax ? net : exactExclusiveOf(net, line.tax));
  });

  // --- Document allowances and charges ----------------------------------------------
  const acs = doc.allowances_charges ?? [];
  acs.forEach((ac, i) => {
    const p = `/allowances_charges/${i}`;
    const code = categoryCode(ac.tax);
    if (code === undefined) {
      refuse(
        ac.kind === "charge" ? "aligned-ibrp-037-aunz" : "aligned-ibrp-032-aunz",
        "missing_tax_category",
        [`${p}/tax`],
        `Document ${ac.kind} ${i + 1} has no tax category`,
      );
    } else if (code !== "O" && ac.tax?.percent === undefined) {
      missing(
        ac.kind === "charge" ? "ibt-103" : "ibt-096",
        `${p}/tax/percent`,
        `Document ${ac.kind} ${i + 1}'s tax rate`,
      );
    }
    if (ac.amount === undefined)
      missing(
        ac.kind === "charge" ? "ibt-099" : "ibt-092",
        `${p}/amount`,
        `Document ${ac.kind} ${i + 1}'s amount`,
      );
  });
  const t: Totals = { ...doc.totals };
  const printedRows: TaxBreakdown[] = doc.taxes ?? [];
  // GST-inclusive: the given net, GST and total are written as given and
  // tested, never changed. A missing total is the sum of the inclusive line
  // amounts, less allowances and plus charges (GST added at their rate). A
  // missing GST is the printed breakdown's sum, else the total less a printed
  // net, else G × r / (1 + r) per rate; a missing net is the total less the GST.
  const printed = document.totals ?? {};
  const inclusive = decimalsOk ? inclusiveRates(t, lines, acs) : undefined;
  const rates = inclusive?.rates;
  // A value filled in from the others is listed once.
  const rederive = (term: DerivedTerm) => {
    const kept = report.derived.filter((x) => x.pointer !== term.pointer);
    report.derived.length = 0;
    report.derived.push(...kept, term);
  };
  // Where the GST that is tested came from; undefined when worked from the shares.
  let gstFrom: "tax" | "net" | "rows" | undefined = "tax";
  if (inclusive !== undefined) {
    const { total } = inclusive;
    if (inclusive.totalDerived) {
      t.total = format(total);
      rederive({
        ibt: "ibt-112",
        value: t.total,
        reason: "Σ GST-inclusive line amounts − allowances + charges (with their GST)",
        pointer: "/totals/total",
      });
    }
    const rowAmounts = printedRows.map((row) => dec(row.amount));
    if (printed.tax === undefined) {
      let tax: Decimal;
      let reason: string;
      if (printedRows.length > 0 && rowAmounts.every((a) => a !== undefined)) {
        tax = sum(rowAmounts as Decimal[]);
        reason = "Σ tax breakdown amounts";
        gstFrom = "rows";
      } else if (printed.net !== undefined) {
        tax = subtract(total, dec(printed.net) as Decimal);
        reason = "The GST-inclusive total less the GST-exclusive total";
        gstFrom = "net";
      } else {
        tax = sum(inclusive.rates.map((r) => r.worked));
        reason = "G × r / (1 + r) for each rate, rounded half away from zero";
        gstFrom = undefined;
      }
      t.tax = format(round(tax, 2));
      rederive({ ibt: "ibt-110", value: t.tax, reason, pointer: "/totals/tax" });
    }
    if (printed.net === undefined) {
      t.net = format(round(subtract(total, dec(t.tax) as Decimal), 2));
      rederive({
        ibt: "ibt-109",
        value: t.net,
        reason: "The GST-inclusive total less the GST",
        pointer: "/totals/net",
      });
    }
  }
  if (acs.some((ac) => ac.kind === "allowance") && t.allowances === undefined)
    missing("ibt-107", "/totals/allowances", "The sum of allowances");
  if (acs.some((ac) => ac.kind === "charge") && t.charges === undefined)
    missing("ibt-108", "/totals/charges", "The sum of charges");
  const docAllowances = sumOfKind(acs, "allowance");
  const docCharges = sumOfKind(acs, "charge");

  // --- Line nets ------------------------------------------------------
  let lineNets: (Decimal | undefined)[] = exactNets;
  let netTotal = t.net;
  const allNets =
    lines.length > 0 && decimalsOk && exactNets.every((d): d is Decimal => d !== undefined);
  // The cents spread on the taxed lines only, whose GST-exclusive nets are
  // derived: a line with no GST keeps the net it was given.
  const allocateTaxed = (exact: readonly Decimal[], target: Decimal): Decimal[] | undefined => {
    const at10 = lines.flatMap((line, i) => (categoryCode(line.tax) === "S" ? [i] : []));
    const out = exact.map((e) => round(e, 2));
    const rest = sum(out.filter((_, i) => !at10.includes(i)));
    const taxed = at10.map((i) => exact[i] as Decimal);
    const spread =
      allocateCents(taxed, subtract(target, rest)) ??
      // Past a cent a line, only within 0.02 of the exact nets: the most a GST
      // that passes the share check leaves. Further is lines that don't meet the total.
      (inclusive !== undefined && within(subtract(target, rest), sum(taxed), TWO_CENTS)
        ? allocateCents(taxed, subtract(target, rest), true)
        : undefined);
    if (spread === undefined) return undefined;
    at10.forEach((i, k) => {
      out[i] = spread[k] as Decimal;
    });
    return out;
  };
  if (includesTax) {
    lineNets = exactNets.map((e) => (e === undefined ? undefined : round(e, 2)));
    if (allNets) {
      const exact = exactNets as Decimal[];
      const printedNet = dec(t.net);
      const total = dec(t.total);
      const tax = dec(t.tax);
      const target =
        printedNet ?? (total !== undefined && tax !== undefined ? subtract(total, tax) : undefined);
      if (target !== undefined) {
        const lineTarget = add(subtract(target, docCharges), docAllowances);
        const allocated = allocateTaxed(exact, lineTarget);
        if (allocated === undefined) {
          refuse(
            "ibr-co-13",
            "arithmetic",
            ["/totals/net", "/lines"],
            `The GST-exclusive line nets can't sum to ${format(lineTarget)}: their exact sum is ${format(round(sum(exact), 4))}`,
          );
        } else lineNets = allocated;
      }
      lineNets.forEach((n, i) => {
        const printed = dec(lines[i]?.net) as Decimal;
        if (compare(n as Decimal, printed) === 0) return;
        derive({
          ibt: "ibt-131",
          value: format(n as Decimal),
          reason:
            "GST-inclusive line: net × 100 / (100 + rate), rounded half-up, cents spread to meet the GST-exclusive total",
          pointer: `/lines/${i}/net`,
        });
      });
      if (netTotal === undefined) {
        netTotal = format(add(subtract(sum(lineNets as Decimal[]), docAllowances), docCharges));
        derive({
          ibt: "ibt-109",
          value: netTotal,
          reason: "Σ GST-exclusive line nets − allowances + charges",
          pointer: "/totals/net",
        });
      }
    }
  }

  // --- Quantities and prices -----------------------------------
  const lineQty: (string | undefined)[] = [];
  const linePrice: (string | undefined)[] = [];
  lines.forEach((line, i) => {
    const p = `/lines/${i}`;
    let qty = line.quantity;
    let price = line.unit_price;
    const net = lineNets[i];
    if (net !== undefined && decimalsOk) {
      const lacs = line.allowances_charges ?? [];
      // ibt-131 = ibt-129 × ibt-146 − allowances + charges, so the price covers the gross.
      const gross = subtract(add(net, sumOfKind(lacs, "allowance")), sumOfKind(lacs, "charge"));
      const qtyD = dec(qty);
      if (qty === undefined && price === undefined) {
        qty = gross.units < 0n ? "-1" : "1";
        price = format(abs(gross));
        derive({
          ibt: "ibt-129",
          value: qty,
          reason: "Amount-only line: quantity 1",
          pointer: `${p}/quantity`,
        });
        derive({
          ibt: "ibt-146",
          value: price,
          reason: "Amount-only line: the price is the net",
          pointer: `${p}/unit_price`,
        });
      } else if (qtyD !== undefined && (price === undefined || includesTax)) {
        if (qtyD.units === 0n) {
          if (gross.units !== 0n) {
            refuse(
              "ibt-129",
              "invalid_value",
              [`${p}/quantity`],
              `Line ${i + 1} has a zero quantity and a net`,
            );
          } else if (price === undefined) price = "0.00";
        } else {
          const derived = priceFor(gross, qtyD, dec(baseQuantityOf(line)?.value) ?? ONE);
          const printed = dec(price);
          if (printed === undefined || compare(printed, derived) !== 0) {
            price = format(derived);
            derive({
              ibt: "ibt-146",
              value: price,
              reason:
                (includesTax
                  ? "GST-inclusive price: the GST-exclusive net ÷ the quantity"
                  : "No price: the net ÷ the quantity") +
                (baseQuantityOf(line) === undefined ? "" : " × the base quantity"),
              pointer: `${p}/unit_price`,
            });
          }
        }
      }
      const priceD = dec(price);
      if (priceD !== undefined && priceD.units < 0n && qty !== undefined) {
        qty = format(negate(dec(qty) as Decimal));
        price = format(abs(priceD));
        derive({
          ibt: "ibt-129",
          value: qty,
          reason: "Negative price: the signs move to the quantity",
          pointer: `${p}/quantity`,
        });
        derive({
          ibt: "ibt-146",
          value: price,
          reason: "Negative price: written without its sign",
          pointer: `${p}/unit_price`,
        });
      }
    }
    lineQty.push(qty);
    linePrice.push(price);
    const [qtyD, priceD, baseD] = [dec(qty), dec(price), dec(baseQuantityOf(line)?.value)];
    // An amount-only line's quantity and price are worked out to meet it.
    if (
      net !== undefined &&
      decimalsOk &&
      line.quantity !== undefined &&
      qtyD !== undefined &&
      priceD !== undefined &&
      (baseD === undefined || baseD.units > 0n)
    ) {
      const terms = {
        net,
        quantity: qtyD,
        price: priceD,
        baseQuantity: baseD,
        allowances: line.allowances_charges,
      };
      if (!lineNetHolds(terms)) {
        refuse(
          "aligned-ibrp-053",
          "arithmetic",
          [`${p}/net`, `${p}/quantity`, `${p}/unit_price`],
          `Line ${i + 1}'s net is ${format(net)}; quantity × price${
            baseD === undefined ? "" : " ÷ base quantity"
          } + charges − allowances gives ${format(round(lineNetOf(terms), 2))}`,
        );
      }
    }
  });

  // --- Tax breakdown ----------------------------------------------------
  let taxes: TaxBreakdown[] = printedRows;
  if (taxes.length === 0) {
    // Every line and document allowance or charge needs a category, and a
    // rate unless the category is O; each gap is refused above.
    const rated = (tax: Tax | undefined) => {
      const code = categoryCode(tax);
      return code === "O" || (code !== undefined && tax?.percent !== undefined);
    };
    const allRated = lines.every((l) => rated(l.tax)) && acs.every((ac) => rated(ac.tax));
    if (!allNets || !allRated) missing("ibg-23", "/taxes", "The tax breakdown");
    else {
      const built = breakdownOf(lines, lineNets as Decimal[], acs, dec(t.tax), rates);
      if (built.failure !== undefined) {
        refuse("ibr-co-14", "arithmetic", ["/totals/tax", "/lines"], built.failure);
      }
      taxes = built.rows;
      derive({
        ibt: "ibg-23",
        value: `${taxes.length} rows`,
        reason: "Tax breakdown from the lines: one row per category and rate",
        pointer: "/taxes",
      });
      taxes.forEach((row, g) => {
        derive({
          ibt: "ibt-116",
          value: row.base as string,
          reason: "Tax breakdown: Σ line nets in the category and rate",
          pointer: `/taxes/${g}/base`,
        });
        derive({
          ibt: "ibt-117",
          value: row.amount as string,
          reason: built.reasons[g] as string,
          pointer: `/taxes/${g}/amount`,
        });
      });
    }
  } else {
    taxes.forEach((row, i) => {
      if (categoryCode(row) === undefined)
        refuse(
          "aligned-ibrp-047-aunz",
          "missing_tax_category",
          [`/taxes/${i}`],
          `Tax breakdown ${i + 1} has no category`,
        );
      if (row.base === undefined)
        missing("ibt-116", `/taxes/${i}/base`, "The category taxable amount");
      if (row.amount === undefined)
        missing("ibt-117", `/taxes/${i}/amount`, "The category tax amount");
    });
  }

  // GST-inclusive: a given GST must be within 0.02 of its share, G × r / (1 + r),
  // and is warned when it differs from the share rounded to the cent. The GST
  // total is tested against the sum of the rates' shares; with more than one
  // rate, each printed row against its own. The library's own derived rows are
  // not tested. The refusal names the business term (ibt-110, or ibt-117).
  if (rates !== undefined) {
    const test = (
      term: string,
      gst: Decimal,
      share: Decimal,
      worked: Decimal,
      pointer: string,
      at: string,
    ) => {
      const shown = format(round(share, 4));
      if (!within(gst, share, TWO_CENTS)) {
        refuse(
          term,
          "arithmetic",
          [pointer],
          `The GST${at} is ${format(gst)}; the GST share of the GST-inclusive value${at} is ${shown}, more than 0.02 away`,
        );
      } else if (compare(gst, worked) !== 0) {
        warn(
          "gst_share_differs",
          `The GST${at} is ${format(gst)}; the GST share of the GST-inclusive value${at} is ${shown} (${format(worked)} to the cent): check the rounding`,
          pointer,
        );
      }
    };
    const one = rates.length === 1;
    const atRate = (r: InclusiveRate) => ` at ${format(r.percent)}%`;
    const rowOf = (r: InclusiveRate) =>
      printedRows.findIndex(
        (row) => categoryCode(row) === "S" && compare(dec(row.percent) ?? ZERO, r.percent) === 0,
      );
    if (gstFrom === "rows") {
      // The GST is the rows' sum: each printed row is tested at its rate.
      for (const rate of rates) {
        const index = rowOf(rate);
        const amount = dec(printedRows[index]?.amount);
        if (amount === undefined) continue;
        test(
          one ? "ibt-110" : "ibt-117",
          amount,
          rate.share,
          rate.worked,
          `/taxes/${index}/amount`,
          atRate(rate),
        );
      }
    } else if (gstFrom !== undefined) {
      const gst = dec(t.tax) as Decimal;
      const only = rates[0] as InclusiveRate;
      test(
        "ibt-110",
        gst,
        sum(rates.map((r) => r.share)),
        sum(rates.map((r) => r.worked)),
        gstFrom === "net" ? "/totals/net" : "/totals/tax",
        one ? atRate(only) : "",
      );
      if (!one)
        for (const rate of rates) {
          const index = rowOf(rate);
          const amount = dec(printedRows[index]?.amount);
          if (amount !== undefined)
            test(
              "ibt-117",
              amount,
              rate.share,
              rate.worked,
              `/taxes/${index}/amount`,
              atRate(rate),
            );
        }
    }
  }

  // --- Totals --------------------------------------------------
  let linesTotal = includesTax ? undefined : dec(t.lines);
  let linesTotalText = includesTax ? undefined : t.lines;
  if (linesTotalText === undefined && allNets) {
    linesTotal = sum(lineNets as Decimal[]);
    linesTotalText = format(linesTotal);
    if (t.lines === undefined || compare(dec(t.lines) as Decimal, linesTotal) !== 0) {
      derive({
        ibt: "ibt-106",
        value: linesTotalText,
        reason: includesTax ? "Σ line nets (GST-exclusive)" : "Σ line nets",
        pointer: "/totals/lines",
      });
    }
  }
  if (netTotal === undefined) missing("ibt-109", "/totals/net", "The total without GST");
  let taxTotal = t.tax;
  if (
    taxTotal === undefined &&
    taxes.length > 0 &&
    taxes.every((row) => dec(row.amount) !== undefined) &&
    decimalsOk
  ) {
    taxTotal = format(sum(taxes.map((row) => dec(row.amount) as Decimal)));
    derive({
      ibt: "ibt-110",
      value: taxTotal,
      reason: "Σ tax breakdown amounts",
      pointer: "/totals/tax",
    });
  }
  const totalText = t.total;
  const roundingText = t.rounding;
  const netD = dec(netTotal);
  const taxD = dec(taxTotal);
  // GST-inclusive: the given figures are written as given. The total (given,
  // or derived above from the lines) must be exactly the net plus the GST
  // (ibr-co-15), and the breakdown rows must sum to the GST exactly
  // (ibr-co-14). No rounding amount is ever made: only a printed one is written.
  const exact = new Set<string>();
  if (includesTax && netD !== undefined && taxD !== undefined && decimalsOk) {
    const sumOfBoth = add(netD, taxD);
    const printedTotal = dec(t.total);
    if (printedTotal !== undefined && compare(sumOfBoth, printedTotal) !== 0) {
      exact.add("ibr-co-15");
      refuse(
        "ibr-co-15",
        "arithmetic",
        ["/totals/total", "/totals/net", "/totals/tax"],
        `The GST-exclusive total ${netTotal} + the GST ${taxTotal} is ${format(sumOfBoth)}, not the total ${t.total}`,
      );
    }
    const amounts = taxes.map((row) => dec(row.amount));
    if (taxes.length > 0 && amounts.every((a) => a !== undefined)) {
      const rows = sum(amounts as Decimal[]);
      if (compare(rows, taxD) !== 0) {
        exact.add("ibr-co-14");
        refuse(
          "ibr-co-14",
          "arithmetic",
          ["/totals/tax", "/taxes"],
          `The tax breakdown rows sum to ${format(rows)}, not the GST ${taxTotal}`,
        );
      }
    }
  }
  if (totalText === undefined) missing("ibt-112", "/totals/total", "The total with GST");
  let dueText = t.due;
  let paidText = t.paid;
  const extraNotes: string[] = [];
  const totalD = dec(totalText);
  // A payment or a carried balance: evidence label_only on /totals/paid.
  const printedDue = dec(t.due);
  if (t.paid === undefined && printedDue !== undefined && totalD !== undefined && decimalsOk) {
    const payable = add(totalD, dec(roundingText) ?? ZERO);
    const entry = evidenceAt(doc, "/totals/paid");
    const label = entry?.status === "label_only" ? entry.ext?.["dev.bookkee"]?.label : undefined;
    const paid = subtract(payable, printedDue);
    const paidFits = paid.units >= 0n && compare(paid, totalD) <= 0;
    if (label === "payment" && paidFits) {
      paidText = format(round(paid, 2));
      derive({
        ibt: "ibt-113",
        value: paidText,
        reason: "A payment label is printed: the total + rounding − the amount due",
        pointer: "/totals/paid",
      });
    } else if (
      label === undefined &&
      printedDue.units === 0n &&
      totalD.units !== 0n &&
      payable.units > 0n
    ) {
      // A paid receipt: the amount due is printed as 0.00 and no payment
      // label is printed. The whole amount payable (the total + rounding) is taken as paid.
      paidText = format(round(payable, 2));
      derive({
        ibt: "ibt-113",
        value: paidText,
        reason: "paid_receipt_inferred: the amount due is printed as 0.00, so the total is paid",
        pointer: "/totals/paid",
      });
      warn(
        "paid_receipt_inferred",
        `The amount due is printed as 0.00 with no payment shown: the invoice is taken as paid in full (${paidText})`,
        "/totals/paid",
      );
    } else if (
      // A GST-inclusive total derived from the lines: a printed amount due is a
      // given figure, tested below and never rewritten.
      inclusive?.totalDerived !== true &&
      (label === "balance_carried" ||
        label === "payment" ||
        (label === undefined && compare(printedDue, payable) > 0))
    ) {
      dueText = format(round(payable, 2));
      extraNotes.push(`Amount due as printed: ${t.due}`);
      derive({
        ibt: "ibt-115",
        value: dueText,
        reason: "A previous balance or credit is carried: the amount due is this invoice's total",
        pointer: "/totals/due",
      });
      warn(
        "balance_carried",
        `The printed amount due (${t.due}) carries a balance from outside this invoice; it is kept as a note`,
        "/totals/due",
      );
    }
  }
  if (inclusive?.totalDerived === true && printedDue !== undefined && totalD !== undefined) {
    const expected = add(subtract(totalD, dec(paidText) ?? ZERO), dec(roundingText) ?? ZERO);
    if (compare(printedDue, expected) !== 0) {
      exact.add("ibr-co-16");
      refuse(
        "ibr-co-16",
        "arithmetic",
        ["/totals/due", "/totals/total"],
        `The amount due is ${t.due}; the total derived from the GST-inclusive lines less paid plus rounding is ${format(expected)}`,
      );
    }
  }
  if (dueText === undefined && totalD !== undefined && decimalsOk) {
    dueText = format(
      round(add(subtract(totalD, dec(t.paid) ?? ZERO), dec(roundingText) ?? ZERO), 2),
    );
    derive({
      ibt: "ibt-115",
      value: dueText,
      reason: "Total − paid + rounding",
      pointer: "/totals/due",
    });
  }
  if (decimalsOk) {
    const checked: BookkeeDocument = {
      ...doc,
      taxes,
      totals: {
        ...t,
        net: netTotal,
        tax: taxTotal,
        total: totalText,
        rounding: roundingText,
        paid: paidText,
        due: dueText,
      },
    };
    for (const f of checkArithmetic(checked, lineNets, linesTotal) as ArithmeticFailure[]) {
      // Already refused by the exact GST-inclusive check.
      if (exact.has(f.rule)) continue;
      refuse(f.rule, "arithmetic", f.pointers, f.message);
    }
  }

  // --- Electronic addresses, legal ids and countries -------
  const sellerEndpoint = endpointFor(doc.supplier, "/supplier");
  const buyerEndpoint = endpointFor(doc.buyer, "/buyer");
  let omitSellerEndpoint = false;
  let seller: Ref | undefined = sellerEndpoint;
  const sellerAbn = abnOf(doc.supplier);
  const sellerNzbn = sellerAbn === undefined ? nzbnOf(doc.supplier) : undefined;
  if (seller === undefined) {
    if (sellerAbn !== undefined) {
      seller = {
        scheme: SCHEME_ABN,
        value: sellerAbn.value,
        pointer: `/supplier/${sellerAbn.pointer}`,
      };
      derive({
        ibt: "ibt-034",
        value: `${SCHEME_ABN}:${sellerAbn.value}`,
        reason: "Seller electronic address from the supplier's ABN",
        pointer: "/supplier/endpoint",
      });
    } else if (sellerNzbn !== undefined) {
      seller = {
        scheme: SCHEME_GLN,
        value: sellerNzbn.value,
        pointer: `/supplier/${sellerNzbn.pointer}`,
      };
      derive({
        ibt: "ibt-034",
        value: `${SCHEME_GLN}:${sellerNzbn.value}`,
        reason: "Seller electronic address from the supplier's NZBN",
        pointer: "/supplier/endpoint",
      });
    } else if (options.validationOnly === true) {
      omitSellerEndpoint = true;
      derive({
        ibt: "ibt-034",
        value: "",
        reason: "Validation-only: left out, the supplier has no ABN or NZBN",
        pointer: "/supplier/endpoint",
      });
      derive({
        ibt: "ibt-030",
        value: "",
        reason: "Validation-only: the seller's legal registration is left out",
        pointer: "/supplier/identifiers",
      });
    } else {
      refuse(
        "ibt-034",
        "seller_address_missing",
        ["/supplier/endpoint", "/supplier/tax_id"],
        "No ABN or NZBN for the seller's electronic address (ibt-034)",
      );
    }
  }
  let buyer: Ref | undefined = buyerEndpoint;
  const buyerAbn = abnOf(doc.buyer);
  let buyerOwn = false;
  if (buyer === undefined) {
    if (buyerAbn !== undefined) {
      buyer = { scheme: SCHEME_ABN, value: buyerAbn.value, pointer: `/buyer/${buyerAbn.pointer}` };
      derive({
        ibt: "ibt-049",
        value: `${SCHEME_ABN}:${buyerAbn.value}`,
        reason: "Buyer electronic address from the buyer's ABN",
        pointer: "/buyer/endpoint",
      });
    } else if (ownAbn !== undefined) {
      buyerOwn = true;
      buyer = { scheme: SCHEME_ABN, value: ownAbn, pointer: "/buyer/endpoint" };
      derive({
        ibt: "ibt-049",
        value: `${SCHEME_ABN}:${ownAbn}`,
        reason: "Buyer electronic address from the business's own ABN",
        pointer: "/buyer/endpoint",
      });
    } else {
      refuse(
        "ibt-049",
        "buyer_address_missing",
        ["/buyer/endpoint", "/buyer/tax_id"],
        "No ABN for the buyer's electronic address (ibt-049)",
      );
    }
  }

  function endpointFor(party: Party | undefined, pointer: string): Ref | undefined {
    const ep = party?.endpoint;
    if (ep === undefined) return undefined;
    const scheme = icdFor(ep.scheme);
    if (scheme === null || scheme === "") {
      refuse(
        pointer === "/supplier" ? "ibr-062" : "ibr-063",
        "invalid_value",
        [`${pointer}/endpoint/scheme`],
        "An electronic address needs an EAS scheme",
      );
      return undefined;
    }
    return { scheme, value: ep.value, pointer: `${pointer}/endpoint/value` };
  }

  /** The legal registration (ibt-030, ibt-047): a legal identifier, else the ABN, else the NZBN, else the own ABN. */
  const legalFor = (
    party: Party | undefined,
    ptr: string,
    ibt: string,
    own: boolean,
  ): Ref | undefined => {
    const index = (party?.identifiers ?? []).findIndex((id) => id.legal === true);
    if (index !== -1) {
      const id = party?.identifiers?.[index] as SchemedId;
      const scheme = icdFor(id.scheme);
      if (scheme !== null)
        return { scheme, value: id.value, pointer: `${ptr}/identifiers/${index}/value` };
      warn(
        "W_NOT_WRITTEN",
        `Legal identifier scheme ${id.scheme} has no ISO 6523 code`,
        `${ptr}/identifiers/${index}`,
      );
    }
    const abn = abnOf(party);
    const nzbn = abn === undefined ? nzbnOf(party) : undefined;
    let ref: Ref | undefined;
    if (abn !== undefined)
      ref = { scheme: SCHEME_ABN, value: abn.value, pointer: `${ptr}/${abn.pointer}` };
    else if (nzbn !== undefined)
      ref = { scheme: SCHEME_GLN, value: nzbn.value, pointer: `${ptr}/${nzbn.pointer}` };
    else if (own && ownAbn !== undefined)
      ref = { scheme: SCHEME_ABN, value: ownAbn, pointer: `${ptr}/identifiers` };
    if (ref !== undefined) {
      derive({
        ibt,
        value: ref.value,
        reason: `Legal registration from the party's ${ref.scheme === SCHEME_ABN ? "ABN" : "NZBN"}`,
        pointer: `${ptr}/identifiers`,
      });
    }
    return ref;
  };
  const sellerLegal = omitSellerEndpoint
    ? undefined
    : legalFor(doc.supplier, "/supplier", "ibt-030", false);
  const buyerLegal = legalFor(doc.buyer, "/buyer", "ibt-047", buyerOwn);

  const sellerCountry = countryFor(
    doc.supplier,
    "/supplier",
    "ibt-040",
    [omitSellerEndpoint ? undefined : seller, sellerLegal],
    "the identifier that keys the supplier",
  );
  const sellerCountryKnown = sellerCountry !== undefined;
  if (!sellerCountryKnown && !omitSellerEndpoint) {
    missing("ibt-040", "/supplier/address/country", "The seller country");
  }
  const buyerCountry = countryFor(
    doc.buyer,
    "/buyer",
    "ibt-055",
    [buyerLegal],
    "the identifier used for ibt-047",
  );
  if (buyerCountry === undefined) missing("ibt-055", "/buyer/address/country", "The buyer country");

  /** A party's country: from its ABN (AU) or NZBN (NZ), else as printed. */
  function countryFor(
    party: Party | undefined,
    ptr: string,
    ibt: string,
    refs: (Ref | undefined)[],
    from: string,
  ): string | undefined {
    const printed = party?.address?.country;
    const keyed = refs
      .map((ref) => (ref === undefined ? undefined : countryOfIdentifier(ref)))
      .find((c) => c !== undefined);
    if (keyed === undefined || keyed === printed) return printed;
    if (printed !== undefined) {
      warn(
        "W_COUNTRY",
        `The printed country ${printed} differs from ${from}: ${keyed} is written`,
        `${ptr}/address/country`,
      );
    }
    derive({
      ibt,
      value: keyed,
      reason: `Country from ${from}`,
      pointer: `${ptr}/address/country`,
    });
    return keyed;
  }

  let buyerReference = doc.references?.buyer_reference;
  if (buyerReference === undefined && doc.references?.purchase_order === undefined) {
    buyerReference = "n/a";
    derive({
      ibt: "ibt-010",
      value: "n/a",
      reason: "No buyer reference or purchase order reference",
      pointer: "/references/buyer_reference",
    });
  }

  // Payment means: a code, else 30 with an account; none without either. A
  // credit transfer (30, 58), given or derived, needs the account id, ibt-084
  // (aligned-ibrp-016, aligned-ibrp-018).
  const writtenMeans: { m: PaymentMeans; j: number }[] = [];
  const noAccountId = (j: number) =>
    missing("ibt-084", `/payment/means/${j}/account/id`, "The payment account identifier");
  const hasAccountId = (m: PaymentMeans) => (m.account?.id ?? "").trim() !== "";
  (doc.payment?.means ?? []).forEach((m, j) => {
    if (isBpay(m)) {
      // A-NZ Guidance Note 02 (PINT A-NZ BIS 2.5.3): code 30, the biller code as the account.
      const filled = (v: string | undefined) => (v ?? "").trim() !== "";
      if (!filled(m.bpay?.biller_code))
        missing("ibt-084", `/payment/means/${j}/bpay/biller_code`, "The BPAY biller code");
      if (!filled(m.bpay?.crn))
        missing("ibt-083", `/payment/means/${j}/bpay/crn`, "The BPAY customer reference (CRN)");
      writtenMeans.push({ m, j });
      derive({
        ibt: "ibt-081",
        value: "30",
        reason: "BPAY is a credit transfer (A-NZ Guidance Note 02)",
        pointer: `/payment/means/${j}/code`,
      });
    } else if (m.code !== undefined) {
      if (!UNCL4461.has(m.code)) {
        refuse(
          "ibr-cl-16",
          "invalid_value",
          [`/payment/means/${j}/code`],
          `Payment means code ${m.code} is not in UNCL 4461`,
        );
      }
      if (CREDIT_TRANSFER.has(m.code) && !hasAccountId(m)) noAccountId(j);
      writtenMeans.push({ m, j });
    } else if (hasAccountId(m)) {
      writtenMeans.push({ m, j });
      derive({
        ibt: "ibt-081",
        value: "30",
        reason: "A bank account with no payment means code: credit transfer",
        pointer: `/payment/means/${j}/code`,
      });
    } else if (m.account !== undefined) {
      // An account makes it a credit transfer, 30, which needs the id.
      noAccountId(j);
    } else {
      warn(
        "W_NOT_WRITTEN",
        "A payment means with no code, no account and no BPAY details is not written",
        `/payment/means/${j}`,
      );
    }
  });
  const means = writtenMeans;
  // Payment terms: n/a when an Invoice is due with no due date or terms.
  let paymentTerms = doc.payment?.terms;
  const dueD = dec(dueText);
  if (
    paymentTerms === undefined &&
    !isCreditNote &&
    doc.due_date === undefined &&
    dueD !== undefined &&
    dueD.units > 0n
  ) {
    paymentTerms = "n/a";
    derive({
      ibt: "ibt-020",
      value: "n/a",
      reason: "Amount due with no due date or payment terms (aligned-ibrp-061)",
      pointer: "/payment/terms",
    });
  }
  // A layout fault on the totals, or a GST split held for review, stands alone:
  // not the terms it leaves missing. Otherwise the try loop
  // would read the knock-on missing_term refusals as a layout failure.
  if (
    refusals.some(
      (r) =>
        r.reason === "totals_incomplete" ||
        r.reason === "gst_amount_unread" ||
        r.reason === "gst_split_unknown",
    )
  ) {
    const follows = new Set(["ibg-25", "ibg-23", "ibt-109", "ibt-112"]);
    // With the GST unknown, no line's category can be decided either.
    const gstUnknown = refusals.some(
      (r) => r.reason === "totals_incomplete" || r.reason === "gst_amount_unread",
    );
    const kept = refusals.filter(
      (r) =>
        !(r.reason === "missing_term" && follows.has(r.rule)) &&
        !(gstUnknown && r.reason === "missing_tax_category"),
    );
    refusals.length = 0;
    refusals.push(...kept);
  }
  refuseOutOfScopeMix(doc, taxes, isCreditNote ? "CreditNote" : "Invoice", refuse);
  if (refusals.length > 0) {
    return { ok: false, code: "PEPPOL_RULES_FAILED", target, refusals, warnings: report.warnings };
  }

  // --- Write ------------------------------------------------------------------------
  const rootNs = isCreditNote ? NS.creditNote : NS.invoice;
  const b = new Builder(rootNs);
  const cur = { currencyID: currency };
  const money = (step: string, value: string | undefined, pointer: string) =>
    b.leaf(step, value, pointer, cur);
  const fragments = peppol?.unmapped ?? [];
  const fragmentPaths = new Set(fragments.map((f) => f.path));

  const taxCategory = (step: string, tax: Tax | undefined, pointer: string): Built => {
    const code = categoryCode(tax);
    return b.group(step, [
      b.leaf("cbc:ID", code, `${pointer}/rate`),
      code === "O" ? undefined : b.leaf("cbc:Percent", tax?.percent, `${pointer}/percent`),
      b.group("cac:TaxScheme", [b.leaf("cbc:ID", tax?.category ?? "GST", `${pointer}/category`)]),
    ]);
  };

  const allowanceCharge = (ac: AllowanceCharge, pointer: string, documentLevel: boolean): Built =>
    b.group(
      "cac:AllowanceCharge",
      [
        b.leaf("cbc:ChargeIndicator", ac.kind === "charge" ? "true" : "false", `${pointer}/kind`),
        b.leaf("cbc:AllowanceChargeReasonCode", ac.reason_code, `${pointer}/reason_code`),
        b.leaf("cbc:AllowanceChargeReason", ac.reason, `${pointer}/reason`),
        b.leaf("cbc:MultiplierFactorNumeric", ac.percent, `${pointer}/percent`),
        money("cbc:Amount", ac.amount, `${pointer}/amount`),
        money("cbc:BaseAmount", ac.base, `${pointer}/base`),
        documentLevel ? taxCategory("cac:TaxCategory", ac.tax, `${pointer}/tax`) : undefined,
      ],
      pointer,
    );

  const address = (
    step: string,
    a: Address | undefined,
    pointer: string,
    country?: string,
  ): Built => {
    const streetLines = a?.lines ?? [];
    if (streetLines.length > 3)
      warn(
        "W_ADDRESS_LINES",
        "More than three address lines: the rest are joined into the address line",
        `${pointer}/lines`,
      );
    return b.group(
      step,
      [
        b.leaf("cbc:StreetName", streetLines[0], `${pointer}/lines/0`),
        b.leaf("cbc:AdditionalStreetName", streetLines[1], `${pointer}/lines/1`),
        b.leaf("cbc:CityName", a?.locality, `${pointer}/locality`),
        b.leaf("cbc:PostalZone", a?.postcode, `${pointer}/postcode`),
        b.leaf("cbc:CountrySubentity", a?.region, `${pointer}/region`),
        b.group("cac:AddressLine", [
          b.leaf("cbc:Line", streetLines.slice(2).join(", "), `${pointer}/lines/2`),
        ]),
        b.group("cac:Country", [
          b.leaf("cbc:IdentificationCode", country ?? a?.country, `${pointer}/country`),
        ]),
      ],
      pointer,
    );
  };

  const outOfScopeOnly =
    taxes.length > 0 &&
    taxes.every((row) => categoryCode(row) === "O") &&
    (doc.lines ?? []).every((line) => categoryCode(line.tax) === "O");
  const party = (
    p: Party | undefined,
    ptr: string,
    endpoint: Ref | undefined,
    legal: Ref | undefined,
    country?: string,
  ): Built => {
    const ids: Built[] = [];
    (p?.identifiers ?? []).forEach((id, i) => {
      if (id.legal === true || id.scheme === "AU:GST_BRANCH") return;
      const scheme = icdFor(id.scheme);
      if (scheme === null) {
        warn(
          "W_NOT_WRITTEN",
          `Identifier scheme ${id.scheme} has no ISO 6523 code`,
          `${ptr}/identifiers/${i}`,
        );
        return;
      }
      ids.push(
        b.group("cac:PartyIdentification", [
          b.leaf("cbc:ID", id.value, `${ptr}/identifiers/${i}/value`, { schemeID: scheme }),
        ]),
      );
    });
    const account = ptr === "/buyer" ? doc.references?.customer_account : undefined;
    if (
      account !== undefined &&
      !(p?.identifiers ?? []).some((id) => id.scheme === "seller_assigned" && id.value === account)
    ) {
      ids.push(
        b.group("cac:PartyIdentification", [
          b.leaf("cbc:ID", account, "/references/customer_account"),
        ]),
      );
    }
    const legalIds = (p?.identifiers ?? []).filter((id) => id.legal === true);
    if (legalIds.length > 1)
      warn(
        "W_NOT_WRITTEN",
        "Only the first legal identifier is written (ibr-100)",
        `${ptr}/identifiers`,
        "ibr-100",
      );
    // An ABN as its 11 digits, with the GST branch (3 digits) when one is given.
    const branch = p?.identifiers?.find((id) => id.scheme === "AU:GST_BRANCH")?.value?.trim();
    const abn = p?.tax_id?.scheme === "AU:ABN" ? normaliseAbn(p.tax_id.value) : null;
    const given =
      abn === null
        ? p?.tax_id?.value
        : `${abn}${branch !== undefined && /^\d{3}$/.test(branch) ? branch : ""}`;
    // A seller that charges no GST at all (every line and breakdown row O) is not
    // GST-registered: no GST tax scheme, whether or not an ABN is given. Unless it
    // would be the seller's only identifier (ibr-co-26 needs ibt-029, -030 or -031).
    const omitTax =
      ptr === "/supplier" &&
      outOfScopeOnly &&
      given !== undefined &&
      (ids.length > 0 || legal !== undefined);
    if (omitTax) {
      warn(
        "W_NOT_WRITTEN",
        "Every line and tax breakdown row is outside the scope of GST: the seller's tax id is not written as a GST registration (ibt-031)",
        "/supplier/tax_id",
      );
    }
    const taxValue = omitTax ? undefined : given;
    return b.group(
      "cac:Party",
      [
        endpoint === undefined
          ? undefined
          : b.leaf("cbc:EndpointID", endpoint.value, endpoint.pointer, {
              schemeID: endpoint.scheme,
            }),
        ...ids,
        address("cac:PostalAddress", p?.address, `${ptr}/address`, country),
        b.group("cac:PartyTaxScheme", [
          b.leaf("cbc:CompanyID", taxValue, `${ptr}/tax_id/value`),
          taxValue === undefined ? undefined : b.group("cac:TaxScheme", [b.leaf("cbc:ID", "GST")]),
        ]),
        b.group("cac:PartyLegalEntity", [
          b.leaf("cbc:RegistrationName", ptr === "/buyer" ? buyerName : p?.name, `${ptr}/name`),
          legal === undefined
            ? undefined
            : b.leaf("cbc:CompanyID", legal.value, legal.pointer, { schemeID: legal.scheme }),
        ]),
        b.group("cac:Contact", [
          b.leaf("cbc:Name", p?.contact?.name, `${ptr}/contact/name`),
          b.leaf("cbc:Telephone", p?.contact?.phone, `${ptr}/contact/phone`),
          b.leaf("cbc:ElectronicMail", p?.contact?.email, `${ptr}/contact/email`),
        ]),
      ],
      ptr,
    );
  };

  const refs = doc.references ?? {};
  if (refs.sales_order !== undefined && refs.purchase_order === undefined) {
    warn(
      "W_NOT_WRITTEN",
      "A sales order reference needs a purchase order reference in UBL",
      "/references/sales_order",
    );
  }
  if ((refs.others ?? []).length > 0)
    warn("W_NOT_WRITTEN", "Other references have no PINT term", "/references/others");
  if ((doc.attachments ?? []).length > 0) {
    warn(
      "W_NOT_WRITTEN",
      "Attachments are references by hash; their bytes are not in the document",
      "/attachments",
    );
  }
  const lineStep = isCreditNote ? "cac:CreditNoteLine" : "cac:InvoiceLine";
  const quantityStep = isCreditNote ? "cbc:CreditedQuantity" : "cbc:InvoicedQuantity";
  const rootName = isCreditNote ? "CreditNote" : "Invoice";
  // One document note.
  const notes = [...(doc.notes ?? []), ...extraNotes];
  const noteXml = (): Built => {
    if (notes.length <= 1 && extraNotes.length === 0)
      return b.leaf("cbc:Note", notes[0], "/notes/0");
    const joined = notes.join("\n\n");
    derive({
      ibt: "ibt-022",
      value: joined,
      reason: "Several notes joined into one (ibr-sr-51)",
      pointer: "/notes",
    });
    return b.leaf("cbc:Note", joined, "/notes");
  };
  if (doc.payment?.reference !== undefined && means.length === 0) {
    warn("W_NOT_WRITTEN", "A payment reference needs a payment means in UBL", "/payment/reference");
  }
  if (isCreditNote && doc.due_date !== undefined && means.length === 0) {
    warn(
      "W_NOT_WRITTEN",
      "A credit note's due date is written in its payment means; there are none",
      "/due_date",
    );
  }

  const children: Built[] = [
    b.leaf("cbc:CustomizationID", CUSTOMIZATION_ID),
    b.leaf("cbc:ProfileID", PROFILE_ID),
    b.leaf("cbc:ID", doc.number, "/number"),
    b.leaf("cbc:IssueDate", doc.issue_date, "/issue_date"),
    isCreditNote ? undefined : b.leaf("cbc:DueDate", doc.due_date, "/due_date"),
    b.leaf(isCreditNote ? "cbc:CreditNoteTypeCode" : "cbc:InvoiceTypeCode", typeCode, "/type"),
    noteXml(),
    b.leaf("cbc:DocumentCurrencyCode", currency, "/currency"),
    b.leaf("cbc:BuyerReference", buyerReference, "/references/buyer_reference"),
    b.group("cac:InvoicePeriod", [
      b.leaf("cbc:StartDate", doc.period?.start, "/period/start"),
      b.leaf("cbc:EndDate", doc.period?.end, "/period/end"),
    ]),
    refs.purchase_order === undefined
      ? undefined
      : b.group("cac:OrderReference", [
          b.leaf("cbc:ID", refs.purchase_order, "/references/purchase_order"),
          b.leaf("cbc:SalesOrderID", refs.sales_order, "/references/sales_order"),
        ]),
    ...(doc.preceding ?? []).map((pre, i) =>
      b.group("cac:BillingReference", [
        pre.number === undefined
          ? undefined
          : b.group("cac:InvoiceDocumentReference", [
              b.leaf("cbc:ID", pre.number, `/preceding/${i}/number`),
              b.leaf("cbc:IssueDate", pre.issue_date, `/preceding/${i}/issue_date`),
            ]),
      ]),
    ),
    b.group("cac:DespatchDocumentReference", [
      b.leaf("cbc:ID", refs.despatch, "/references/despatch"),
    ]),
    b.group("cac:ReceiptDocumentReference", [
      b.leaf("cbc:ID", refs.receipt, "/references/receipt"),
    ]),
    b.group("cac:OriginatorDocumentReference", [
      b.leaf("cbc:ID", refs.tender, "/references/tender"),
    ]),
    b.group("cac:ContractDocumentReference", [
      b.leaf("cbc:ID", refs.contract, "/references/contract"),
    ]),
    isCreditNote
      ? refs.project === undefined
        ? undefined
        : b.group("cac:AdditionalDocumentReference", [
            b.leaf("cbc:ID", refs.project, "/references/project"),
            b.leaf("cbc:DocumentTypeCode", "50"),
          ])
      : b.group("cac:ProjectReference", [b.leaf("cbc:ID", refs.project, "/references/project")]),
    b.group("cac:AccountingSupplierParty", [
      party(
        doc.supplier,
        "/supplier",
        omitSellerEndpoint ? undefined : seller,
        sellerLegal,
        sellerCountry,
      ),
    ]),
    b.group("cac:AccountingCustomerParty", [
      party(doc.buyer, "/buyer", buyer, buyerLegal, buyerCountry),
    ]),
    doc.delivery === undefined
      ? undefined
      : b.group(
          "cac:Delivery",
          [
            b.leaf("cbc:ActualDeliveryDate", doc.delivery.date, "/delivery/date"),
            b.group("cac:DeliveryLocation", [
              locationId(doc.delivery.location?.id),
              address("cac:Address", doc.delivery.location?.address, "/delivery/location/address"),
            ]),
            b.group("cac:DeliveryParty", [
              b.group("cac:PartyName", [
                b.leaf("cbc:Name", doc.delivery.party_name, "/delivery/party_name"),
              ]),
            ]),
          ],
          "/delivery",
        ),
    ...writtenMeans.map(({ m, j }, k) => {
      const ptr = `/payment/means/${j}`;
      if (isBpay(m)) {
        const bpay = m.bpay as { biller_code: string; crn: string };
        return b.group(
          "cac:PaymentMeans",
          [
            b.leaf("cbc:PaymentMeansCode", "30", `${ptr}/code`),
            isCreditNote && k === 0
              ? b.leaf("cbc:PaymentDueDate", doc.due_date, "/due_date")
              : undefined,
            b.leaf("cbc:PaymentID", bpay.crn, `${ptr}/bpay/crn`),
            b.group("cac:PayeeFinancialAccount", [
              b.leaf("cbc:ID", bpay.biller_code, `${ptr}/bpay/biller_code`),
              b.group("cac:FinancialInstitutionBranch", [b.leaf("cbc:ID", "BPAY", `${ptr}/code`)]),
            ]),
          ],
          ptr,
        );
      }
      const prefix = `/${rootName}/cac:PaymentMeans[${k + 1}]/cbc:PaymentID[`;
      const hasOwnId = [...fragmentPaths].some((path) => path.startsWith(prefix));
      return b.group(
        "cac:PaymentMeans",
        [
          b.leaf("cbc:PaymentMeansCode", m.code ?? "30", `${ptr}/code`),
          isCreditNote && k === 0
            ? b.leaf("cbc:PaymentDueDate", doc.due_date, "/due_date")
            : undefined,
          hasOwnId
            ? undefined
            : b.leaf("cbc:PaymentID", doc.payment?.reference, "/payment/reference"),
          m.account === undefined
            ? undefined
            : b.group("cac:PayeeFinancialAccount", [
                b.leaf("cbc:ID", m.account.id, `${ptr}/account/id`),
                b.leaf("cbc:Name", m.account.name, `${ptr}/account/name`),
                b.group("cac:FinancialInstitutionBranch", [
                  b.leaf("cbc:ID", m.account.branch, `${ptr}/account/branch`),
                ]),
              ]),
        ],
        ptr,
      );
    }),
    b.group("cac:PaymentTerms", [b.leaf("cbc:Note", paymentTerms, "/payment/terms")]),
    ...acs.map((ac, i) => allowanceCharge(ac, `/allowances_charges/${i}`, true)),
    b.group("cac:TaxTotal", [
      money("cbc:TaxAmount", taxTotal, "/totals/tax"),
      ...taxes.map((row, i) =>
        b.group(
          "cac:TaxSubtotal",
          [
            money("cbc:TaxableAmount", row.base, `/taxes/${i}/base`),
            money("cbc:TaxAmount", row.amount, `/taxes/${i}/amount`),
            taxCategory("cac:TaxCategory", row, `/taxes/${i}`),
          ],
          `/taxes/${i}`,
        ),
      ),
    ]),
    b.group("cac:LegalMonetaryTotal", [
      money("cbc:LineExtensionAmount", linesTotalText, "/totals/lines"),
      money("cbc:TaxExclusiveAmount", netTotal, "/totals/net"),
      money("cbc:TaxInclusiveAmount", totalText, "/totals/total"),
      money("cbc:AllowanceTotalAmount", t.allowances, "/totals/allowances"),
      money("cbc:ChargeTotalAmount", t.charges, "/totals/charges"),
      money("cbc:PrepaidAmount", paidText, "/totals/paid"),
      money("cbc:PayableRoundingAmount", roundingText, "/totals/rounding"),
      money("cbc:PayableAmount", dueText, "/totals/due"),
    ]),
    ...lines.map((line, i) => lineXml(line, i)),
  ];

  function locationId(id: SchemedId | undefined): Built {
    if (id === undefined) return undefined;
    const scheme = icdFor(id.scheme);
    if (scheme === null)
      warn(
        "W_NOT_WRITTEN",
        `Location scheme ${id.scheme} has no ISO 6523 code`,
        "/delivery/location/id/scheme",
      );
    return b.leaf("cbc:ID", id.value, "/delivery/location/id/value", {
      schemeID: scheme ?? undefined,
    });
  }

  function lineXml(line: Line, i: number): Built {
    const p = `/lines/${i}`;
    let id = line.id;
    if (id === undefined) {
      id = String(i + 1);
      derive({
        ibt: "ibt-126",
        value: id,
        reason: "Line identifier from the line's position",
        pointer: `${p}/id`,
      });
    }
    const unitCode = unitCodeOf(line);
    if (line.unit_code === undefined) {
      const mapped = line.unit === undefined ? undefined : unitCodeFor(line.unit);
      derive({
        ibt: "ibt-130",
        value: unitCode,
        reason:
          mapped === undefined ? "No unit code: default EA" : `Mapped from the unit "${line.unit}"`,
        pointer: `${p}/unit_code`,
      });
    } else if (!REC20.has(unitCode)) {
      warn(
        "W_UNIT_CODE",
        `Unit code ${unitCode} is not one this package knows; written as given`,
        `${p}/unit_code`,
      );
    }
    const base = baseQuantityOf(line);
    let baseUnitCode = base?.unit;
    if (base !== undefined && baseUnitCode === undefined) {
      baseUnitCode = unitCode;
      derive({
        ibt: "ibt-150",
        value: unitCode,
        reason: "The base quantity is in the line's unit",
        pointer: `${p}/base_quantity/unit`,
      });
    }
    let name = line.item?.name;
    if (name === undefined && line.description !== undefined) {
      name = line.description;
      derive({
        ibt: "ibt-153",
        value: name,
        reason: "Item name from the line description",
        pointer: `${p}/item/name`,
      });
    }
    const net = lineNets[i];
    const std = line.item?.standard_id;
    return b.group(
      lineStep,
      [
        b.leaf("cbc:ID", id, `${p}/id`),
        b.leaf(quantityStep, lineQty[i], `${p}/quantity`, { unitCode }),
        money("cbc:LineExtensionAmount", net === undefined ? line.net : format(net), `${p}/net`),
        b.group("cac:InvoicePeriod", [
          b.leaf("cbc:StartDate", line.period?.start, `${p}/period/start`),
          b.leaf("cbc:EndDate", line.period?.end, `${p}/period/end`),
        ]),
        b.group("cac:OrderLineReference", [
          b.leaf("cbc:LineID", line.order_line_ref, `${p}/order_line_ref`),
        ]),
        ...(line.allowances_charges ?? []).map((ac, j) =>
          allowanceCharge(ac, `${p}/allowances_charges/${j}`, false),
        ),
        b.group("cac:Item", [
          b.leaf("cbc:Description", line.description, `${p}/description`),
          b.leaf(
            "cbc:Name",
            name,
            line.item?.name === undefined ? `${p}/description` : `${p}/item/name`,
          ),
          b.group("cac:BuyersItemIdentification", [
            b.leaf("cbc:ID", line.item?.buyer_id, `${p}/item/buyer_id`),
          ]),
          b.group("cac:SellersItemIdentification", [
            b.leaf("cbc:ID", line.item?.seller_id, `${p}/item/seller_id`),
          ]),
          b.group("cac:StandardItemIdentification", [
            b.leaf("cbc:ID", std?.value, `${p}/item/standard_id/value`, {
              schemeID: std?.scheme === undefined ? undefined : (icdFor(std.scheme) ?? std.scheme),
            }),
          ]),
          b.group("cac:OriginCountry", [
            b.leaf("cbc:IdentificationCode", line.item?.origin_country, `${p}/item/origin_country`),
          ]),
          taxCategory("cac:ClassifiedTaxCategory", line.tax, `${p}/tax`),
        ]),
        b.group("cac:Price", [
          money("cbc:PriceAmount", linePrice[i], `${p}/unit_price`),
          b.leaf("cbc:BaseQuantity", base?.value, `${p}/base_quantity/value`, {
            unitCode: base === undefined ? undefined : baseUnitCode,
          }),
        ]),
      ],
      p,
    );
  }

  const root: XmlElement = {
    kind: "element",
    ns: rootNs,
    local: rootName,
    attrs: [],
    children: children.filter((c): c is XmlElement => c !== undefined),
  };

  placeFragments(root, fragments, warn);
  sortTree(root, isCreditNote ? "CreditNoteType" : "InvoiceType");
  const paths: Record<string, string> = {};
  walkPaths(root, `/${rootName}`, rootNs, (el, path) => {
    const pointer = b.pointers.get(el);
    if (pointer !== undefined) paths[path] = pointer;
  });

  report.mapped = b.pointers.size;
  report.preserved_unmapped = fragments.length;
  return {
    ok: true,
    xml: writeXml(root),
    report,
    paths,
    validationOnly: options.validationOnly === true,
    ignorable: omitSellerEndpoint
      ? [
          ...VALIDATION_ONLY_RULES.map((rule) => ({ rule })),
          ...(sellerCountryKnown ? [] : VALIDATION_ONLY_COUNTRY_RULES.map((rule) => ({ rule }))),
          { rule: "ibr-cl-14", location: sellerCountryPath(rootName) },
        ]
      : [],
  };
}

/** Visit each element with its path: every step after the root carries its index among same-named siblings. */
function walkPaths(
  el: XmlElement,
  path: string,
  rootNs: string,
  visit: (el: XmlElement, path: string) => void,
): void {
  visit(el, path);
  const counts = new Map<string, number>();
  for (const child of el.children) {
    if (child.kind !== "element") continue;
    const step = stepName(child, rootNs);
    const n = (counts.get(step) ?? 0) + 1;
    counts.set(step, n);
    walkPaths(child, `${path}/${step}[${n}]`, rootNs, visit);
  }
}

function placeFragments(
  root: XmlElement,
  fragments: readonly UnmappedFragment[],
  warn: (code: string, detail: string, pointer?: string) => void,
): void {
  const byPath = new Map<string, XmlElement>();
  walkPaths(root, `/${root.local}`, root.ns, (el, path) => byPath.set(path, el));
  fragments.forEach((fragment, i) => {
    const pointer = `/ext/org.peppol/unmapped/${i}`;
    const at = fragment.path.lastIndexOf("/@");
    if (at !== -1) {
      const target = byPath.get(fragment.path.slice(0, at));
      const match = /^(.+?)="([\s\S]*)"$/.exec(fragment.xml);
      if (target === undefined || match === null) {
        warn(
          "W_UNMAPPED_NOT_PLACED",
          `Unmapped attribute ${fragment.path} has no place in the output`,
          pointer,
        );
        return;
      }
      const name = match[1] as string;
      let ns = "";
      let local = name;
      if (name.startsWith("Q{")) {
        ns = name.slice(2, name.indexOf("}"));
        local = name.slice(name.indexOf("}") + 1);
      } else if (name.startsWith("xml:")) {
        ns = NS.xml;
        local = name.slice(4);
      }
      let value: string;
      try {
        value = parseXml(`<a v="${match[2]}"/>`).attrs[0]?.value ?? "";
      } catch {
        warn(
          "W_UNMAPPED_NOT_PLACED",
          `Unmapped attribute ${fragment.path} is not well-formed`,
          pointer,
        );
        return;
      }
      target.attrs = [
        ...target.attrs.filter((a) => !(a.ns === ns && a.local === local)),
        { ns, local, value },
      ];
      return;
    }
    const slash = fragment.path.lastIndexOf("/");
    const parent = byPath.get(fragment.path.slice(0, slash));
    if (parent === undefined) {
      warn(
        "W_UNMAPPED_NOT_PLACED",
        `Unmapped element ${fragment.path} has no parent in the output`,
        pointer,
      );
      return;
    }
    try {
      parent.children.push(parseXml(fragment.xml));
    } catch (error) {
      if (!(error instanceof PeppolXmlError)) throw error;
      warn(
        "W_UNMAPPED_NOT_PLACED",
        `Unmapped element ${fragment.path} is not well-formed XML`,
        pointer,
      );
    }
  });
}

/** Put children in UBL schema order; elements the order doesn't know go last, in their order. */
function sortTree(el: XmlElement, type?: string): void {
  const order = type === undefined ? undefined : UBL_ORDER[type];
  if (order !== undefined) {
    const rank = (child: XmlElement) => {
      const index = order.indexOf(stepName(child, ""));
      return index === -1 ? order.length : index;
    };
    const elements = el.children.filter((c): c is XmlElement => c.kind === "element");
    const sorted = elements
      .map((child, index) => ({ child, index }))
      .sort((a, b) => rank(a.child) - rank(b.child) || a.index - b.index)
      .map((entry) => entry.child);
    el.children = sorted;
  }
  for (const child of el.children) {
    if (child.kind !== "element") continue;
    const childType = UBL_ELEMENT_TYPE[stepName(child, "")];
    if (childType !== undefined) sortTree(child, childType);
  }
}

/**
 * PINT A-NZ allows category O (outside the scope of GST) only on its own.
 * Refuse a document that mixes it with another category, naming the rules
 * the validator would fire on the UBL as written:
 * - O used anywhere, and not exactly one O row in the breakdown:
 *   aligned-ibrp-o-01-aunz. With no O row, nothing else, since the other O
 *   rules need one. This holds for a document wholly in O too: two O rows
 *   fail PINT A-NZ;
 * - an O row beside another row in the breakdown: aligned-ibrp-o-11-aunz;
 * - an O row in the breakdown, and a line (o-12), document allowance (o-13)
 *   or charge (o-14) in another category: one finding for each.
 * A kept tax total or subtotal that will be written back into the
 * document's tax totals counts as breakdown rows too.
 * Nothing is moved to another category: that is the caller's decision. A
 * document wholly in O, or with no O, is not affected.
 */
function refuseOutOfScopeMix(
  doc: BookkeeDocument,
  taxes: readonly TaxBreakdown[],
  root: "Invoice" | "CreditNote",
  refuse: (rule: string, reason: RefusalReason, pointers: string[], message: string) => void,
): void {
  const lines = doc.lines ?? [];
  const acs = doc.allowances_charges ?? [];
  const isO = (tax: Tax | TaxBreakdown | undefined) => categoryCode(tax) === "O";
  const { rows: kept, usedO: keptUsedO } = keptGstCategories(doc, root);
  const printed = doc.taxes !== undefined && taxes === doc.taxes;
  const rowPointer = (i: number) => (printed ? `/taxes/${i}` : "/taxes");
  const oRows = [
    ...taxes.flatMap((row, i) => (isO(row) ? [rowPointer(i)] : [])),
    ...kept.flatMap((row) => (row.code === "O" ? [row.pointer] : [])),
  ];
  const why = "category O (outside the scope of GST) can't be combined with another category";

  // aligned-ibrp-o-01-aunz: wherever O is used, the breakdown has exactly one O row.
  const itemsO = [...lines, ...acs].some((item) => isO(item.tax)) || keptUsedO.length > 0;
  if (oRows.length >= 2) {
    refuse(
      "aligned-ibrp-o-01-aunz",
      "unsupported",
      [...new Set(oRows)],
      `The tax breakdown has ${oRows.length} O rows; a document with O has exactly one`,
    );
  } else if (oRows.length === 0) {
    if (itemsO && (taxes.length > 0 || kept.length > 0))
      refuse(
        "aligned-ibrp-o-01-aunz",
        "unsupported",
        ["/taxes", ...keptUsedO],
        "A line, allowance or charge is in category O, but the tax breakdown has no O row",
      );
    return; // The other O rules need an O row.
  }

  const otherRows = [
    ...taxes.flatMap((row, i) =>
      isO(row) || categoryCode(row) === undefined ? [] : [rowPointer(i)],
    ),
    ...kept.flatMap((row) => (row.code === "O" ? [] : [row.pointer])),
  ];
  if (otherRows.length > 0) {
    refuse(
      "aligned-ibrp-o-11-aunz",
      "unsupported",
      [...new Set(otherRows)],
      `The tax breakdown mixes O with other categories: ${why}`,
    );
  }
  lines.forEach((line, i) => {
    const code = categoryCode(line.tax);
    if (code === undefined || code === "O") return;
    refuse(
      "aligned-ibrp-o-12-aunz",
      "unsupported",
      [`/lines/${i}/tax`],
      `Line ${i + 1} is in category ${code} on a document with O: ${why}`,
    );
  });
  acs.forEach((ac, i) => {
    const code = categoryCode(ac.tax);
    if (code === undefined || code === "O") return;
    refuse(
      ac.kind === "charge" ? "aligned-ibrp-o-14-aunz" : "aligned-ibrp-o-13-aunz",
      "unsupported",
      [`/allowances_charges/${i}/tax`],
      `Document ${ac.kind} ${i + 1} is in category ${code} on a document with O: ${why}`,
    );
  });
}

/**
 * What the kept fragments that will be written add to the O check, each
 * with its fragment's pointer. A fragment is placed under the parent its
 * path names, if the output has it:
 * - `rows`: the GST categories of tax breakdown rows. The output has one
 *   TaxTotal, so these come from a whole TaxTotal under the document's
 *   root, or a TaxSubtotal in TaxTotal[1].
 * - `usedO`: a fragment directly under one of the document's lines that
 *   holds a GST category O. It counts as O being used, for
 *   aligned-ibrp-o-01-aunz, but is not a breakdown row.
 * Any other path (another TaxTotal's subtotal, the other root, a line the
 * document doesn't have) is never written, so it doesn't count; placing it
 * warns. Nor does a fragment that can't be read.
 */
function keptGstCategories(
  doc: BookkeeDocument,
  root: "Invoice" | "CreditNote",
): { rows: { code: string; pointer: string }[]; usedO: string[] } {
  const breakdown = new RegExp(`^/${root}/cac:TaxTotal\\[(\\d+)\\](/cac:TaxSubtotal\\[\\d+\\])?$`);
  const onLine = new RegExp(`^/${root}/cac:${root}Line\\[(\\d+)\\]/[^/]+$`);
  const lineCount = (doc.lines ?? []).length;
  const rows: { code: string; pointer: string }[] = [];
  const usedO: string[] = [];
  const child = (el: XmlElement, ns: string, local: string) =>
    el.children.find(
      (c): c is XmlElement => c.kind === "element" && c.ns === ns && c.local === local,
    );
  /** Every GST category code in a tree: TaxCategory and ClassifiedTaxCategory. */
  const gstCodes = (el: XmlElement, out: string[]): string[] => {
    if (el.ns === NS.cac && (el.local === "TaxCategory" || el.local === "ClassifiedTaxCategory")) {
      const id = child(el, NS.cbc, "ID");
      const scheme = child(el, NS.cac, "TaxScheme");
      const schemeId = scheme === undefined ? undefined : child(scheme, NS.cbc, "ID");
      if (
        id !== undefined &&
        schemeId !== undefined &&
        textOf(schemeId).trim().toUpperCase() === "GST"
      )
        out.push(textOf(id).trim());
      return out;
    }
    for (const c of el.children) if (c.kind === "element") gstCodes(c, out);
    return out;
  };
  (doc.ext?.["org.peppol"]?.unmapped ?? []).forEach((fragment, i) => {
    const pointer = `/ext/org.peppol/unmapped/${i}`;
    const total = breakdown.exec(fragment.path);
    const line = onLine.exec(fragment.path);
    const isRow = total !== null && (total[2] === undefined || total[1] === "1");
    const isOnLine = line !== null && Number(line[1]) >= 1 && Number(line[1]) <= lineCount;
    if (!isRow && !isOnLine) return;
    let el: XmlElement;
    try {
      el = parseXml(fragment.xml);
    } catch {
      return;
    }
    const codes = gstCodes(el, []);
    if (isRow) for (const code of codes) rows.push({ code, pointer });
    else if (codes.includes("O")) usedO.push(pointer);
  });
  return { rows, usedO };
}
