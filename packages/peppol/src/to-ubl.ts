/**
 * Bookkee JSON → UBL, send-strict.
 *
 */
import {
  isValidAbn,
  isValidGln,
  isValidNzbn,
  normaliseAbn,
  normaliseNzbn,
} from "@nexustech/au-business";
import {
  type ArithmeticFailure,
  CO14_CREDIT_NOTE_113,
  categoryCode,
  checkArithmetic,
  lineNetHolds,
  lineNetOf,
  type ResolvedTax,
  resolvedTax,
  rowGstFailures,
} from "./arithmetic";
import { CREDIT_NOTE_TYPE_CODES, ISO3166, unitCodeFor } from "./codelists";
import {
  abs,
  add,
  compare,
  type Decimal,
  divide,
  format,
  isDecimalString,
  multiply,
  parseDecimal,
  round,
  scaleOf,
  subtract,
  sum,
  within,
  ZERO,
} from "./decimal";
import {
  type Address,
  type AllowanceCharge,
  BOOKKEE_VERSION,
  type BookkeeDocument,
  type Line,
  type LineAllowanceCharge,
  type OptionalSchemeId,
  type Party,
  type PartyIdentifier,
  type PaymentMeans,
  type TaxCode,
  type Totals,
  type UnmappedFragment,
  type Wallet,
} from "./document";
import { PeppolXmlError } from "./errors";
import { gstDecimals } from "./gst-decimals";
import { identifierFormatRule } from "./identifier-formats";
import {
  codeGroupsOf,
  groupKey,
  groupsOf,
  type Item,
  type ItemInput,
  type ItemRefusal,
  type RateGroup,
  resolveItem,
} from "./items";
import { KEPT_READS, keptChecks, taxCurrencyFailures } from "./kept-checks";
import { keptCountFindings } from "./kept-counts";
import { keptExistsFindings } from "./kept-exists";
import {
  elementMismatch,
  keptAttribute,
  keptLimits,
  keptPath,
  keptUnchecked,
  type ReachMemo,
  schemaFailures,
  secondStandardRate,
} from "./kept-fragments";
import { keptPlace } from "./kept-rules";
import { keptValueFindings } from "./kept-values";
import { isNzbnEndpoint, SCHEME_ABN, SCHEME_GLN } from "./participant";
import { currencyDecimals, pintCodeLists } from "./pint-code-lists";
import { figureMatcher, type PointerSet, pointerSet, refusalLookup } from "./refusal-index";
import {
  type ConversionReport,
  type ConversionWarning,
  type DerivedTerm,
  newReport,
} from "./report";
import { icdFor, identifierRule } from "./schemes";
import { shown } from "./shown";
import { CUSTOMIZATION_ID, DEFAULT_TARGET, isTarget, PROFILE_ID, type Target } from "./targets";
import { carriesNoGst, taxCurrencyWarning } from "./tax-currency";
import { UBL_AGGREGATE_TYPES, UBL_MODELS } from "./ubl-schema";
import { isUuidv7 } from "./uuid";
import { parseXml } from "./xml/parse";
import {
  childrenNamed,
  NS,
  parseStepName,
  stepName,
  textOf,
  type XmlAttribute,
  type XmlElement,
  xmlTrim,
} from "./xml/tree";
import { isXmlSafe, writeXml } from "./xml/write";
import { countProblems, elementType, qname } from "./xsd";

/** Options for {@link toUbl}. */
export interface ToUblOptions {
  /** The PINT A-NZ version to write. Default: {@link DEFAULT_TARGET}, the latest. */
  target?: Target;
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
  /** A totals formula fails as PINT A-NZ tests it: the invoice's own arithmetic. */
  | "arithmetic"
  /** An amount has more decimals than its currency allows. The converter never rounds. */
  | "too_many_decimals"
  /** A value that must be a decimal string isn't one. */
  | "not_a_decimal"
  /** A line, allowance or charge has no tax category, or none PINT A-NZ can write. */
  | "missing_tax_category"
  /** A required term is missing and can't be derived. */
  | "missing_term"
  /** A kept tax scheme isn't GST: PINT A-NZ invoices carry GST only. */
  | "tax_not_gst"
  /** No buyer name (ibt-044). */
  | "buyer_name_missing"
  /** No ABN or NZBN for the seller's electronic address (ibt-034). */
  | "seller_address_missing"
  /** No ABN for the buyer's electronic address (ibt-049). */
  | "buyer_address_missing"
  /** A value can't be written as it is. */
  | "invalid_value"
  /** The document can't be written as PINT A-NZ billing at all. */
  | "unsupported";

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

/** A value that is only XML whitespace: written, it is an empty element (ibr-079). */
const XML_BLANK = /^[ \t\r\n]+$/;

/** Builds the output tree and remembers where each value came from. */
class Builder {
  readonly pointers = new Map<XmlElement, string>();
  /** Where each value that is only XML whitespace came from: written, it fails ibr-079. */
  readonly blanks: string[] = [];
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
    /** False where PINT A-NZ doesn't fail the element empty (ibr-079). */
    blankFails = true,
  ): Built {
    if (value === undefined || value === "") return undefined;
    if (blankFails && XML_BLANK.test(value)) this.blanks.push(pointer ?? step);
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
  return typeof value !== "string" ? undefined : (parseDecimal(value) ?? undefined);
}

/** An identifier, and where it is in the input; `option` when it came from an option instead. */
type Ref = { scheme: string; value: string; pointer: string };

const TWO_CENTS: Decimal = { units: 2n, scale: 2 };
const HUNDRED: Decimal = { units: 100n, scale: 0 };
const ONE: Decimal = { units: 1n, scale: 0 };

function sumOfKind(items: readonly AllowanceCharge[], kind: AllowanceCharge["kind"]): Decimal {
  return sum(
    items
      .filter((ac) => ac.kind === kind)
      .map((ac) => dec(ac.amount))
      .filter((d): d is Decimal => d !== undefined),
  );
}

/** The most decimals a derived price (ibt-146) is given to. */
const PRICE_DECIMALS = 6;

/**
 * The net price (ibt-146): `gross` × `base` ÷ `quantity` when that division
 * is exact in at most six decimals, written with the fewest from 2 up.
 * `undefined` when it isn't exact, as 10.00 ÷ 3 isn't.
 */
function priceFor(gross: Decimal, quantity: Decimal, base: Decimal = ONE): Decimal | undefined {
  const scaledGross = multiply(gross, base);
  for (let scale = 2; scale <= PRICE_DECIMALS; scale++) {
    const candidate = divide(scaledGross, quantity, scale);
    if (compare(multiply(quantity, candidate), scaledGross) === 0) return candidate;
  }
  return undefined;
}

/** The line's unit code (ibt-130): as given, else mapped from the unit, else EA. */
function unitCodeOf(line: Pick<Line, "unit" | "unit_code">): string {
  return line.unit_code ?? (line.unit === undefined ? undefined : unitCodeFor(line.unit)) ?? "EA";
}

/** The country an ABN (AU) or NZBN (NZ) identifier gives. */
function countryOfIdentifier(ref: Ref): string | undefined {
  if (ref.scheme === SCHEME_ABN) return "AU";
  if (ref.scheme === SCHEME_GLN && isNzbnEndpoint(ref.value)) return "NZ";
  return undefined;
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
/** What a digital wallet is written as: PINT has no wallet fields. */
interface WalletTerms {
  /** ibt-081: ZZZ, mutually defined. */
  code: "ZZZ";
  /** ibt-082: the means text as given, else "<token> on <network>". */
  text: string;
  /** ibt-084: the wallet address. */
  accountId: string;
  /** ibt-083: the memo, when the payment gives no reference of its own. */
  paymentId?: string;
  /** The wallet's fields left out or blank: it is refused. */
  missing: ("network" | "token" | "address")[];
}

/** A payment means' wallet, as written (ibt-081 to ibt-084). */
function walletTerms(m: PaymentMeans & { wallet: Wallet }, reference?: string): WalletTerms {
  const w = m.wallet;
  const filled = (v: string | undefined) => typeof v === "string" && v.trim() !== "";
  const missing = (["network", "token", "address"] as const).filter((k) => !filled(w[k]));
  const terms: WalletTerms = {
    code: "ZZZ",
    text: m.text ?? `${w.token} on ${w.network}`,
    accountId: w.address,
    missing,
  };
  if (reference === undefined && filled(w.memo)) terms.paymentId = w.memo;
  return terms;
}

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

/** The party's NZBN, from its identifiers: the tax id is its GST registration. */
function nzbnOf(party: Party | undefined): { value: string; pointer: string } | undefined {
  for (const [i, id] of (party?.identifiers ?? []).entries()) {
    if (id.scheme !== "NZ:NZBN" || !isValidNzbn(id.value)) continue;
    const nzbn = normaliseNzbn(id.value);
    if (nzbn !== null) return { value: nzbn, pointer: `identifiers/${i}/value` };
  }
  return undefined;
}

/**
 * The pointers where a value contains itself: where an object or list is met
 * again inside itself, on the path from the root. No JSON value has one. One
 * met again elsewhere, such as one address given twice, is no cycle. Walked
 * with its own stack, at any depth; each cycle is reported where it closes,
 * and not walked into again.
 */
function cyclesIn(document: unknown): string[] {
  const found: string[] = [];
  const values: unknown[] = [document];
  const parents: number[] = [-1];
  const keys: string[] = [""];
  const pointerOf = (node: number): string => {
    const steps: string[] = [];
    for (let n = node; n > 0; n = parents[n] as number) steps.push(keys[n] as string);
    return steps.reverse().join("");
  };
  // The objects and lists on the path to the node walked: a node's exit (its
  // index, bitwise-negated) is pushed under its children, and takes it off.
  const onPath = new Set<object>();
  const stack = [0];
  while (stack.length > 0) {
    const node = stack.pop() as number;
    if (node < 0) {
      onPath.delete(values[~node] as object);
      continue;
    }
    const v = values[node];
    if (v === null || typeof v !== "object") continue;
    if (onPath.has(v)) {
      found.push(pointerOf(node));
      continue;
    }
    onPath.add(v);
    stack.push(~node);
    const entries: [string, unknown][] = Array.isArray(v)
      ? v.map((x, i) => [String(i), x])
      : Object.entries(v);
    for (let i = entries.length - 1; i >= 0; i--) {
      const entry = entries[i];
      // A hole in a list holds nothing.
      if (entry === undefined) continue;
      const [k, x] = entry;
      values.push(x);
      parents.push(node);
      keys.push(`/${k.replaceAll("~", "~0").replaceAll("/", "~1")}`);
      stack.push(values.length - 1);
    }
  }
  return found;
}

/**
 * Walk every string in the parts of the document that are written, in
 * document order, for those `unsafe` finds (by default, a character XML can't
 * hold). Iterative, with its own stack, so no depth the caller
 * gives can overflow the call stack; a pointer is built only for a string
 * reported. The document has no cycle (see cyclesIn): an object given at
 * two places, such as one address for two parties, is walked at each.
 */
function unsafeStrings(
  value: unknown,
  pointer: string,
  out: string[],
  unsafe: (text: string) => boolean = (text) => !isXmlSafe(text),
): void {
  // Each node: its value, its parent's index and its key (-1 for the root).
  const values: unknown[] = [value];
  const parents: number[] = [-1];
  const keys: string[] = [""];
  const pointerOf = (node: number): string => {
    const steps: string[] = [];
    for (let n = node; n > 0; n = parents[n] as number) steps.push(keys[n] as string);
    return pointer + steps.reverse().join("");
  };
  const stack = [0];
  while (stack.length > 0) {
    const node = stack.pop() as number;
    const v = values[node];
    if (typeof v === "string") {
      if (unsafe(v)) out.push(pointerOf(node));
      continue;
    }
    if (v === null || typeof v !== "object") continue;
    const entries: [string, unknown][] = Array.isArray(v)
      ? v.map((x, i) => [String(i), x])
      : Object.entries(v);
    // Pushed last first, so the first child is walked first.
    for (let i = entries.length - 1; i >= 0; i--) {
      const entry = entries[i];
      // A hole in a list holds nothing.
      if (entry === undefined) continue;
      const [k, x] = entry;
      values.push(x);
      parents.push(node);
      keys.push(`/${k.replaceAll("~", "~0").replaceAll("/", "~1")}`);
      stack.push(values.length - 1);
    }
  }
}

/**
 * SEPA (a SEPA creditor identifier) is on PINT A-NZ's list for a party
 * identifier where ibr-cl-10 reads it, which for a Bookkee document is the
 * seller's: written there as given. At the buyer it fails ibr-cl-10.
 */
const isSepa = (scheme: string | undefined, ptr: string) =>
  ptr === "/supplier" && scheme === "SEPA";

let secondPass = false;
/** Set while writing a document only for its kept fragments' findings. */
let keptOnly = false;

/** True for a refusal that is only about kept fragments. */
const onKeptOnly = (r: RefusalEntry) =>
  r.pointers.length > 0 && r.pointers.every((p) => p.startsWith("/ext/org.peppol/unmapped/"));

/**
 * The kept fragments' findings that name the document's tax currency beside
 * them (kept-checks.ts reads the two together): about the kept fragments,
 * as onKeptOnly's are.
 */
const BESIDE_FIELDS = new WeakSet<RefusalEntry>();

/**
 * Whether a tax total, at the root or on a line, is given among the kept
 * fragments. The tax currency's rules are then read on the written document,
 * with the kept fragments placed (kept-checks.ts), whether or not it is placed.
 */
function keptTaxTotalGiven(document: Pick<BookkeeDocument, "ext">, rootName: string): boolean {
  return (document.ext?.["org.peppol"]?.unmapped ?? []).some(
    (f) =>
      typeof f?.path === "string" &&
      f.path.startsWith(`/${rootName}/`) &&
      ["tax-total", "line-tax-total"].includes(keptPlace(f.path) ?? ""),
  );
}

/** A refusal about the kept fragments: on them only, or beside the fields. */
const ofKept = (r: RefusalEntry) => onKeptOnly(r) || BESIDE_FIELDS.has(r);

/** The refusals of a kept element's count beside its siblings, each with the kept fragments counted (see toUbl). */
const COUNT_REFUSALS = new WeakMap<RefusalEntry, readonly string[]>();

/**
 * The document with each object or list on the way to each path copied, one
 * level each, so the last key of each path can be changed without changing
 * the caller's document. Nothing else is walked or copied, at any depth.
 */
function copiedAlong(document: unknown, paths: readonly (readonly string[])[]): unknown {
  const copy = (v: unknown): unknown =>
    Array.isArray(v) ? v.slice() : typeof v === "object" && v !== null ? { ...v } : v;
  const root = copy(document);
  const copied = new Set<unknown>([root]);
  for (const keys of paths) {
    let at: unknown = root;
    for (const key of keys.slice(0, -1)) {
      if (typeof at !== "object" || at === null) break;
      const holder = at as Record<string, unknown>;
      const next = holder[key];
      if (typeof next !== "object" || next === null || !Object.hasOwn(holder, key)) {
        at = next;
        break;
      }
      if (!copied.has(next)) {
        const c = copy(next);
        holder[key] = c;
        copied.add(c);
        at = c;
      } else at = next;
    }
  }
  return root;
}

/** The ibr-079 refusals of values that are only XML whitespace, as writing finds them. */
const BLANK_REFUSALS = new WeakSet<RefusalEntry>();

/** The document written beside its refusals (see writtenBeside). */
interface WrittenBeside {
  /** The pointers of the caller's fields refused, left out. */
  gone: string[];
  /** The refusals writing it found, or the error it threw. */
  result?: ToUblResult | Refusal;
  error?: unknown;
}

/** The document written as far as it can be, refused or not: its findings, or the error it threw. */
function writeAnyway(document: unknown, options: ToUblOptions): Omit<WrittenBeside, "gone"> {
  keptOnly = true;
  try {
    return { result: toUbl(document as BookkeeDocument, options) };
  } catch (error) {
    return { error };
  } finally {
    keptOnly = false;
  }
}

/**
 * The document written as far as it can be, with the caller's fields refused
 * at `refused` left out, for the kept fragments' findings: refusing a field
 * never hides what they fail. Undefined when there is no kept fragment.
 */
function writtenBeside(
  document: BookkeeDocument,
  refused: readonly RefusalEntry[],
  options: ToUblOptions,
): WrittenBeside | undefined {
  const fragments = document.ext?.["org.peppol"]?.unmapped;
  if (!Array.isArray(fragments) || fragments.length === 0) return undefined;
  const gone = refused.flatMap((r) => r.pointers).filter((p) => !p.startsWith("/ext/"));
  const keysOf = (pointer: string) =>
    pointer
      .split("/")
      .slice(1)
      .map((k) => k.replaceAll("~1", "/").replaceAll("~0", "~"));
  const clean = copiedAlong(document, gone.map(keysOf)) as Record<string, unknown>;
  for (const pointer of gone) {
    const keys = keysOf(pointer);
    let at: unknown = clean;
    for (const key of keys.slice(0, -1)) at = valueAt(at, key);
    if (typeof at === "object" && at !== null && !Array.isArray(at))
      delete (at as Record<string, unknown>)[keys.at(-1) as string];
  }
  return { gone, ...writeAnyway(clean, options) };
}

/**
 * The findings on the kept fragments, as written beside the rest of the
 * document with the caller's fields refused at `refused` left out: refusing a
 * field never hides what the kept fragments fail.
 */
function keptFindings(
  document: BookkeeDocument,
  refused: readonly RefusalEntry[],
  written: WrittenBeside | undefined,
): RefusalEntry[] {
  // No kept fragment: nothing to find.
  const fragments = document.ext?.["org.peppol"]?.unmapped;
  if (!Array.isArray(fragments) || fragments.length === 0 || written === undefined) return [];
  const { gone, result, error } = written;
  if (result !== undefined) {
    // A finding whose check reads a field left out could be the leaving out's:
    // it is dropped. A bad value may hide a refusal, never add one.
    const reads = (r: RefusalEntry) => {
      const read = KEPT_READS[r.rule];
      return read !== undefined && gone.some((p) => read.test(p));
    };
    // A count refusal of a fragment refused already isn't said twice.
    const named = new Set(refused.flatMap((r) => r.pointers));
    const twice = (r: RefusalEntry) => COUNT_REFUSALS.get(r)?.some((p) => named.has(p)) === true;
    return result.ok ? [] : result.refusals.filter((r) => ofKept(r) && !reads(r) && !twice(r));
  }
  // A kept fragment already refused (one outside the types, say) is said.
  if (refused.some((r) => r.pointers.some((p) => p.startsWith("/ext/")))) return [];
  // Never lost unsaid: the kept fragments couldn't be read beside the rest.
  return [
    {
      rule: "unmapped",
      reason: "invalid_value",
      kind: "structural",
      pointers: fragments.map((_, i) => `/ext/org.peppol/unmapped/${i}`),
      message: `The kept fragments couldn't be checked beside the fields refused (${error instanceof Error ? error.message : shown(error)}), so they are refused, not written unchecked`,
    },
  ];
}

/**
 * A refused value that chooses what a payment means writes: its code, wallet
 * or BPAY details (see blanksBeside). Its index is the means'.
 */
const MEANS_CHOOSER = /^\/payment\/means\/(\d+)\/(?:code|wallet|bpay)$/;
/** A blank in a payment means: its index. */
const IN_MEANS = /^\/payment\/means\/(\d+)\//;
/** A refused value that chooses whether the customer account is the buyer's one identifier. */
const ACCOUNT_CHOOSER = /^\/buyer(?:\/identifiers(?:\/|$)|$)/;

/**
 * The values that are only XML whitespace (ibr-079), as the document is
 * written beside its refusals, each refused as it is alone. It is written as
 * given, nothing left out: what is written, and so which blanks, is what the
 * given values choose (a payment means' code, say), as it would be with the
 * refused ones put right. A blank at or under a value refused is that value's
 * own, refused under its rule: a refusal at a list, a sum or an item as a
 * whole (ibr-co-10 at /lines, ibt-117 at /lines/0) is not about the values in
 * it. A blank whose writing or rule a refused value chooses is hidden (a
 * payment means' code, wallet or BPAY details, or the buyer's identifiers).
 * None is found in a document that can't be written so.
 */
function blanksBeside(
  document: BookkeeDocument,
  refused: readonly RefusalEntry[],
  options: ToUblOptions,
): RefusalEntry[] {
  const given: string[] = [];
  unsafeStrings(document, "", given, (text) => XML_BLANK.test(text));
  if (given.length === 0) return [];
  const { result } = writeAnyway(document, options);
  if (result === undefined || result.ok) return [];
  const pointers = refused.flatMap((r) => r.pointers);
  const whole =
    /^\/(lines|taxes|allowances_charges|totals)(\/\d+)?$|^\/lines\/\d+\/allowances_charges(\/\d+)?$/;
  const at = pointerSet(pointers.filter((p) => !whole.test(p)));
  // Values that choose what is written, or the rule a blank fails: a refused
  // one hides the blanks it chooses for. What a payment means writes (BPAY
  // writes no account, say), and the rule its blank account id fails
  // (ibr-079, or aligned-ibrp-016 for a credit transfer), are its code's,
  // wallet's and BPAY details'. Whether the customer account is written as
  // the buyer's one identifier, or refused beside another (ibr-sr-16), is the
  // buyer's identifiers'.
  const means = new Set(pointers.flatMap((p) => MEANS_CHOOSER.exec(p)?.[1] ?? []));
  const account = pointers.some((p) => ACCOUNT_CHOOSER.test(p));
  const chosen = (p: string) =>
    means.has(IN_MEANS.exec(p)?.[1] ?? "") || (account && p === "/references/customer_account");
  return result.refusals.filter(
    (r) => BLANK_REFUSALS.has(r) && !r.pointers.some((p) => at.atOrUnder(p) || chosen(p)),
  );
}

/** Options Bookkee 0.3 removed: each is refused if given. */
const REMOVED_OPTIONS = ["ownAbn", "ownName", "id"] as const;

// --- Knock-ons of a bad value ------------------------------------------------
// A value that isn't a decimal, has too many decimals or is outside the types
// leaves some figures unknown: each is a token, a total (`total:net`), the
// rows' amounts (`rows`) or their categories (`rowcat`), or an item's
// figures by kind and category (`line:S`, `charge:*`). A check that reads an
// unknown figure isn't run, so it isn't refused.

const TOTAL_KEYS = [
  "lines",
  "allowances",
  "charges",
  "net",
  "tax",
  "total",
  "paid",
  "rounding",
  "due",
];
/** What each total, left out, is worked out from. */
const TOTAL_FROM: Record<string, string[]> = {
  lines: ["fig:line:*:net"],
  allowances: ["fig:allowance:*:net"],
  charges: ["fig:charge:*:net"],
  // Given: refused as missing when left out.
  net: [],
  tax: [],
  total: [],
  due: ["total:total", "total:paid", "total:rounding"],
  paid: [],
  rounding: [],
};
/** The totals each check of the totals reads. */
const RULE_TOTALS: Record<string, string[]> = {
  "ibr-co-13": ["net", "lines", "allowances", "charges"],
  "ibr-co-15": ["net", "tax", "total"],
  "ibr-co-16": ["due", "total", "paid", "rounding"],
  "ibt-106": ["lines"],
  "ibt-107": ["allowances"],
  "ibt-108": ["charges"],
  "ibt-109": ["net"],
  "ibt-110": ["tax"],
  "ibt-112": ["total"],
  "ibt-113": ["paid"],
  "ibt-114": ["rounding"],
  "ibt-115": ["due"],
  "aligned-ibrp-061": ["due"],
};
/** A row's checks: its GST (051, -09), its base (-08), or any other. */
const ROW_RULE = /^(ibt-11[6-9]|aligned-ibrp-0(48|51)-aunz|aligned-ibrp-([szego])-0([189])-aunz)$/;
/** What a row's sum checks read of its items: the nets (-08 too), or the GST. */
const ROW_PARTS: Record<string, string[]> = { "ibt-116": ["net"], "ibt-117": ["gst"] };
/** Checks that read only which categories the items and rows are in. */
const CATEGORY_RULE = /^aligned-ibrp-([szego]-01|o-1[1-4])-aunz$/;

const valueAt = (v: unknown, key: string | number): unknown =>
  typeof v === "object" && v !== null ? (v as Record<string | number, unknown>)[key] : undefined;
/**
 * An entry's rate group: its category code and, for S, its percent
 * (`S/10`); `*` when its category can't be read, `S/*` when its percent can't.
 */
const groupOf = (tax: unknown, percentKnown = true): string => {
  const [category, rate, code] = ["category", "rate", "code"].map((k) => valueAt(tax, k));
  if (typeof category !== "string" || (rate !== undefined && typeof rate !== "string")) return "*";
  if (code !== undefined && typeof code !== "string") return "*";
  const c = categoryCode(tax as ResolvedTax);
  if (c === undefined) return "*";
  if (c !== "S") return `${c}/`;
  const percent = valueAt(tax, "percent");
  const d = percentKnown && typeof percent === "string" ? parseDecimal(percent) : null;
  return d === null ? "S/*" : `S/${format(normalise(d))}`;
};
const normalise = (d: Decimal): Decimal => {
  let { units, scale } = d;
  while (scale > 0 && units % 10n === 0n) {
    units /= 10n;
    scale--;
  }
  return { units, scale };
};

/**
 * The figures a bad value at `pointer` leaves unknown: a total
 * (`total:net`); a row's GST, base, category or the row as a whole
 * (`row:0:amount`, `row:0:base`, `row:0:cat`, `row:0:entry`); an item's
 * figures by kind and rate group (`fig:line:S/10`); or an item's category
 * (`cat:line`).
 */
function unknownAt(document: unknown, pointer: string): string[] {
  const keys = pointer.split("/").slice(1);
  const [list, i, key, sub] = keys;
  if (list === "totals")
    return i === undefined ? TOTAL_KEYS.map((k) => `total:${k}`) : [`total:${i}`];
  if (list === "taxes") {
    const k = i ?? "*";
    if (i === undefined || key === undefined)
      return ["amount", "base", "cat", "code", "entry"].map((x) => `row:${k}:${x}`);
    if (key === "amount") return [`row:${k}:amount`];
    if (key === "base") return [`row:${k}:base`];
    // Its rate, or its category too.
    return key === "percent" ? [`row:${k}:cat`] : [`row:${k}:cat`, `row:${k}:code`];
  }
  if (list !== "lines" && list !== "allowances_charges") return [];
  const entry = i === undefined ? undefined : valueAt(valueAt(document, list), Number(i));
  const kindOf = valueAt(entry, "kind");
  const kinds =
    list === "lines"
      ? ["line"]
      : key !== "kind" && (kindOf === "allowance" || kindOf === "charge")
        ? [kindOf]
        : ["allowance", "charge"];
  // The entry, its kind or its category: nothing of it is known.
  const whole =
    i === undefined ||
    key === undefined ||
    key === "kind" ||
    (key === "tax" && (sub === undefined || ["category", "rate", "code"].includes(sub)));
  const figures = (group: string, parts: string[]) =>
    kinds.flatMap((k) => parts.map((part) => `fig:${k}:${group}:${part}`));
  if (whole) return [...figures("*", ["net", "gst"]), ...kinds.map((k) => `cat:${k}`)];
  const tax = valueAt(entry, "tax");
  // Its percent: which rate its net and GST are in isn't known.
  if (key === "tax" && sub === "percent") return figures(groupOf(tax, false), ["net", "gst"]);
  // Its net, or its total: the GST too, unless it is given (form B, or C with
  // tax.amount). Its GST: the net too, unless it is given. A line's own
  // allowances and charges are in its net, not in the totals.
  const net = list === "lines" ? "net" : "amount";
  const gstGiven = typeof valueAt(tax, "amount") === "string";
  const netGiven = typeof valueAt(entry, net) === "string" && key !== net;
  if (key === net || key === "total")
    return figures(groupOf(tax), gstGiven ? ["net"] : ["net", "gst"]);
  if (key === "tax" && sub === "amount")
    return figures(groupOf(tax), netGiven ? ["gst"] : ["net", "gst"]);
  return [];
}

/**
 * Whether `refusal` follows from the bad values at `bad` alone: it points at
 * one, or at an item with one in its figures, or its check reads a figure one
 * leaves unknown.
 */
function knockOn(document: unknown, bad: readonly string[]): (refusal: RefusalEntry) => boolean {
  const tokens = bad.flatMap((pointer) => unknownAt(document, pointer));
  // A line's own text, ids, origin, unit code and extensions, and an
  // allowance's or charge's reason: no check of its figures or tax reads
  // them, and their own checks read nothing else.
  const text =
    /^\/lines\/\d+\/(id|name|description|sku|buyer_item_id|barcode|origin_country|order_line_ref|unit_code|ext)(\/|$)|^\/(lines\/\d+\/)?allowances_charges\/\d+\/reason$/;
  // An item with a bad figure, tax or entry is the bad one's: its own checks
  // are out too. Its price, quantity, base, text or allowance percent are its own.
  const items = bad.flatMap((b) => {
    if (
      text.test(b) ||
      /\/(unit_price|quantity|base_quantity|unit|unit_code|id|description|period)(\/|$)/.test(b)
    )
      return [];
    if (/^\/(lines\/\d+\/)?allowances_charges\/\d+\/(base|percent|reason|reason_code)$/.test(b))
      return [];
    const m = /^(\/lines\/\d+(?:\/allowances_charges\/\d+)?|\/allowances_charges\/\d+)(\/|$)/.exec(
      b,
    );
    return m === null ? [] : [m[1] as string];
  });
  // A tax with no category or rate has none at all.
  const covers = bad.flatMap((b) => {
    // A party's endpoint and country can come from its tax id or identifiers.
    const party = /^(\/(?:supplier|buyer))\/(?:tax_id|identifiers)(\/|$)/.exec(b)?.[1];
    if (party !== undefined) return [`${party}/endpoint`, `${party}/address/country`];
    const m = /^(.*)\/tax\/(?:category|rate)$/.exec(b);
    return m === null ? [] : [`${m[1]}/tax`];
  });
  // A line's net is its quantity × price ÷ base quantity, less its allowances
  // and plus its charges (aligned-ibrp-053); a derived price reads its gross
  // and quantity (ibt-146).
  const priceFrom = new Set(
    bad.flatMap(
      (b) =>
        /^(\/lines\/\d+)\/(?:net|total|tax|quantity|base_quantity|allowances_charges)(\/|$)/.exec(
          b,
        )?.[1] ?? [],
    ),
  );
  const netFrom = new Set(
    bad.flatMap(
      (b) => /^(\/lines\/\d+)\/(?:base_quantity|allowances_charges)(\/|$)/.exec(b)?.[1] ?? [],
    ),
  );
  const collection = /^\/(lines|taxes|allowances_charges|totals)$|\/allowances_charges$/;
  // An item's checks read its figures and tax, not its price or description:
  // only a bad value among those is about the item as a whole.
  const item = /^(\/lines\/\d+(\/allowances_charges\/\d+)?|\/allowances_charges\/\d+)$/;
  const itemSet = new Set(items);
  // A pointer is about a bad value at it, above it, or under it. One at a
  // line's text is about only a bad value at it, or the line or list it is in.
  const about = (pointer: string, at: PointerSet) =>
    text.test(pointer)
      ? badSet.atOrUnder(pointer)
      : at.atOrUnder(pointer) ||
        (at.over(pointer) &&
          !collection.test(pointer) &&
          (!item.test(pointer) || itemSet.has(pointer)));
  const totals = valueAt(document, "totals");
  const rows = valueAt(document, "taxes");
  const rowList = Array.isArray(rows) ? (rows as unknown[]) : [];
  const allRows = ["row:*:amount", "row:*:cat", "row:*:entry"];
  const expand = (figures: string[]): string[] => {
    const out = new Set<string>();
    const add = (figure: string) => {
      if (out.has(figure)) return;
      out.add(figure);
      const name = /^total:(.*)$/.exec(figure)?.[1];
      if (name === undefined || valueAt(totals, name) !== undefined) return;
      for (const f of TOTAL_FROM[name] ?? []) add(f);
    };
    for (const f of figures) add(f);
    return [...out];
  };
  const reads = (refusal: RefusalEntry): string[] => {
    const rule = refusal.rule;
    if (rule === "ibr-co-10") return ["fig:line:*:net"];
    if (rule === "ibr-co-11") return ["fig:allowance:*:net"];
    if (rule === "ibr-co-12") return ["fig:charge:*:net"];
    // Which categories there are: the items' and the rows', which its pointers list.
    if (CATEGORY_RULE.test(rule)) return ["cat:item", "row:*:code", "row:*:entry"];
    // The rows, printed or added from their items' nets (GST = base × rate).
    if (rule === "ibr-co-14") return expand(["total:tax", ...allRows, "fig:item:*:net"]);
    const of = RULE_TOTALS[rule];
    if (of !== undefined) return expand(of.map((k) => `total:${k}`));
    const row = ROW_RULE.exec(rule);
    if (row === null) return [];
    // A row's checks read that row, and its group's items: a row not printed
    // is added from them.
    const k = refusal.pointers
      .map((p) => /^\/taxes\/(\d+)/.exec(p)?.[1])
      .find((x) => x !== undefined);
    const entry = k === undefined ? undefined : rowList[Number(k)];
    if (entry === undefined || typeof entry !== "object" || entry === null)
      return ["fig:item:*", "cat:item", "row:*:amount", "row:*:base", "row:*:cat", "row:*:entry"];
    const group = groupOf(entry);
    const own = [`row:${k}:cat`, `row:${k}:entry`];
    // A row's term that is missing reads nothing else of it; one outside its
    // category reads its category and rate.
    if (refusal.reason === "missing_term") return [`row:${k}:entry`];
    if (refusal.reason === "missing_tax_category" || refusal.reason === "invalid_value") return own;
    const base = [`row:${k}:base`];
    const amount = [`row:${k}:amount`];
    if (row[2] === "51" || row[4] === "9") return [...own, ...base, ...amount];
    // Its taxable amount against its items' nets, its GST against theirs, or
    // any other check against both.
    const parts = ROW_PARTS[row[4] === "8" ? "ibt-116" : rule] ?? ["net", "gst"];
    return [
      ...own,
      ...(parts.includes("net") ? base : []),
      ...(parts.includes("gst") ? amount : []),
      ...parts.map((part) => `fig:item:${group}:${part}`),
    ];
  };
  const badSet = pointerSet(bad);
  const all = pointerSet([...bad, ...items, ...covers]);
  const unknown = figureMatcher(tokens);
  // A check whose figures are listed in `reads` is out only if it points at a
  // bad value itself; any other, if it points at an item with one.
  const listed = (rule: string) =>
    rule in RULE_TOTALS || /^ibr-co-1[0-4]$/.test(rule) || ROW_RULE.test(rule);
  return (refusal) =>
    (!CATEGORY_RULE.test(refusal.rule) &&
      refusal.pointers.some((p) => about(p, listed(refusal.rule) ? badSet : all))) ||
    (refusal.rule === "aligned-ibrp-053" &&
      refusal.pointers.some((p) => netFrom.has(/^\/lines\/\d+/.exec(p)?.[0] ?? ""))) ||
    (refusal.rule === "ibt-146" &&
      refusal.pointers.some((p) => priceFrom.has(/^\/lines\/\d+/.exec(p)?.[0] ?? ""))) ||
    reads(refusal).some(unknown);
}

/** The refusals of the document with the figures at `bad` left out, or an item's as 0.00. */
function withoutFigures(
  document: BookkeeDocument,
  bad: readonly string[],
  options: ToUblOptions,
): RefusalEntry[] {
  const clean = copiedAlong(
    document,
    bad.map((pointer) => pointer.split("/").slice(1)),
  ) as Record<string, unknown>;
  for (const pointer of bad) {
    const keys = pointer.split("/").slice(1);
    let at: unknown = clean;
    for (const key of keys.slice(0, -1)) at = valueAt(at, key);
    if (typeof at !== "object" || at === null) continue;
    const last = keys.at(-1) as string;
    // An item's figure is needed to read the item: it stands as 0.00, which
    // no check that reads it is reported for. Any other figure is left out.
    if (
      /^\/(lines\/\d+\/)?allowances_charges\/\d+\/(amount|total|tax\/amount)$|^\/lines\/\d+\/(net|total|tax\/amount)$/.test(
        pointer,
      )
    )
      (at as Record<string, unknown>)[last] = "0.00";
    else delete (at as Record<string, unknown>)[last];
  }
  secondPass = true;
  try {
    const result = toUbl(clean as unknown as BookkeeDocument, options);
    // The kept fragments are read by keptFindings, beside the real figures:
    // here they would read the figures stood in.
    return result.ok ? [] : result.refusals.filter((r) => !onKeptOnly(r));
  } finally {
    secondPass = false;
  }
}

// --- The document's types, for values outside them ------------------------------
// Each field's shape, and the business term a value outside it is refused
// under. A decimal is checked as one later (not_a_decimal); `any` is not
// checked.
export type Shape =
  | "string"
  /** A key this version removed: any value given is refused. */
  | "removed"
  | "decimal"
  | "boolean"
  | "any"
  | { oneOf: readonly string[] }
  | { list: Field | ((entry: Record<string, unknown>) => Field) }
  | { fields: Readonly<Record<string, Field>> };
export interface Field {
  term: string;
  shape: Shape;
  /** A field the types require: a bad value is read as blank, not absent. */
  required?: boolean;
  /** A required field that can't be left out either: refused as missing. */
  present?: boolean;
  /** A string that, given, can't be blank: a blank one is refused as missing. */
  filled?: boolean;
}
const field = (term: string, shape: Shape): Field => ({ term, shape });
/** The document types. */
const TYPES: ReadonlySet<string> = new Set(["invoice", "credit_note", "debit_note", "other"]);
/** The PINT A-NZ tax categories (aligned-ibrp-cl-01-aunz). */
const PINT_CATEGORIES: ReadonlySet<string> = new Set(["S", "Z", "E", "G", "O"]);

const text = (term: string) => field(term, "string");
const needed = (term: string): Field => ({ term, shape: "string", required: true });
const always = (term: string): Field => ({ ...needed(term), present: true, filled: true });
/** A string the document can leave out: a blank one is read as left out. */
const filled = (term: string): Field => ({ ...text(term), filled: true });
const removed = (term: string): Field => field(term, "removed");
const figure = (term: string) => field(term, "decimal");
const schemed = (term: string) =>
  field(term, { fields: { scheme: text(term), value: always(term) } });
const period = (group: string, start: string, end: string) =>
  field(group, { fields: { start: text(start), end: text(end) } });
const address = (
  group: string,
  line: string,
  city: string,
  post: string,
  region: string,
  country: string,
) =>
  field(group, {
    fields: {
      lines: field(line, { list: text(line) }),
      locality: text(city),
      region: text(region),
      postcode: text(post),
      country: text(country),
    },
  });
const party = (
  group: string,
  [name, taxId, ids, endpoint, trading]: readonly string[],
  addr: Field,
  [contact, contactName, phone, email]: readonly string[],
) =>
  field(group, {
    fields: {
      name: filled(name as string),
      trading_name: text(trading as string),
      // A tax id's scheme is required: one left out is refused at it.
      tax_id: field(taxId as string, {
        fields: { scheme: always(taxId as string), value: always(taxId as string) },
      }),
      identifiers: field(ids as string, {
        list: field(ids as string, {
          fields: {
            scheme: text(ids as string),
            value: always(ids as string),
            legal: field(ids as string, "boolean"),
          },
        }),
      }),
      endpoint: schemed(endpoint as string),
      address: addr,
      contact: field(contact as string, {
        fields: {
          name: text(contactName as string),
          phone: text(phone as string),
          email: text(email as string),
        },
      }),
    },
  });
// An item's tax: its code, and its GST.
const taxShape = (category: string, gst: string) =>
  field(category, {
    fields: {
      code: always(category),
      amount: figure(gst),
      // 0.2's inline tax: the code carries it now.
      category: removed(category),
      rate: removed(category),
      percent: removed(category),
    },
  });
const bookkeepingShape = field("type", {
  fields: {
    account: text("type"),
    project: text("type"),
    cost_centre: text("type"),
    tracking: field("type", {
      list: field("type", { fields: { category: text("type"), option: text("type") } }),
    }),
  },
});
// An allowance or charge, by its kind: [group, reason, reason code, amount,
// base, percent, tax category, tax rate]; a document one has its tax too.
const acField = (terms: readonly string[], documentLevel = true) => {
  const [group, reason, code, amount, base, percent, category, rate] = terms as string[];
  return field(group as string, {
    fields: {
      kind: field(group as string, { oneOf: ["allowance", "charge"] }),
      reason: text(reason as string),
      reason_code: text(code as string),
      amount: figure(amount as string),
      base: figure(base as string),
      percent: figure(percent as string),
      ...(documentLevel
        ? {
            tax: taxShape(category as string, rate as string),
            total: figure(group as string),
            bookkeeping: bookkeepingShape,
          }
        : {}),
    },
  });
};
const DOCUMENT_ALLOWANCE = acField([
  "ibg-20",
  "ibt-097",
  "ibt-098",
  "ibt-092",
  "ibt-093",
  "ibt-094",
  "ibt-095",
  "ibt-096",
]);
const DOCUMENT_CHARGE = acField([
  "ibg-21",
  "ibt-104",
  "ibt-105",
  "ibt-099",
  "ibt-100",
  "ibt-101",
  "ibt-102",
  "ibt-103",
]);
const LINE_ALLOWANCE = acField(
  ["ibg-27", "ibt-139", "ibt-140", "ibt-136", "ibt-137", "ibt-138", "ibt-151", "ibt-152"],
  false,
);
const LINE_CHARGE = acField(
  ["ibg-28", "ibt-144", "ibt-145", "ibt-141", "ibt-142", "ibt-143", "ibt-151", "ibt-152"],
  false,
);
const byKind = (allowance: Field, charge: Field) => (entry: Record<string, unknown>) =>
  entry.kind === "charge" ? charge : allowance;
export const DOCUMENT_SHAPE: Field = field("type", {
  fields: {
    bookkee: always("bookkee"),
    // Checked as a UUIDv7 below.
    id: text("bookkee"),
    type: field("ibt-003", { oneOf: ["invoice", "credit_note", "debit_note", "other"] }),
    type_code: text("ibt-003"),
    currency: text("ibt-005"),
    tax_currency: field("ibt-006", {
      fields: { code: text("ibt-006"), amount: figure("ibt-111") },
    }),
    number: filled("ibt-001"),
    issue_date: filled("ibt-002"),
    due_date: filled("ibt-009"),
    period: field("ibg-14", {
      fields: { start: text("ibt-073"), end: text("ibt-074"), tax_point_code: text("ibt-008") },
    }),
    supplier: party(
      "ibg-04",
      ["ibt-027", "ibt-031", "ibt-029", "ibt-034", "ibt-028"],
      address("ibg-05", "ibt-035", "ibt-037", "ibt-038", "ibt-039", "ibt-040"),
      ["ibg-06", "ibt-041", "ibt-042", "ibt-043"],
    ),
    buyer: party(
      "ibg-07",
      ["ibt-044", "ibt-048", "ibt-046", "ibt-049", "ibt-045"],
      address("ibg-08", "ibt-050", "ibt-052", "ibt-053", "ibt-054", "ibt-055"),
      ["ibg-09", "ibt-056", "ibt-057", "ibt-058"],
    ),
    references: field("type", {
      fields: {
        purchase_order: filled("ibt-013"),
        sales_order: text("ibt-014"),
        buyer_reference: filled("ibt-010"),
        contract: text("ibt-012"),
        project: text("ibt-011"),
        despatch: text("ibt-016"),
        receipt: text("ibt-015"),
        tender: text("ibt-017"),
        customer_account: text("ibt-046"),
        // Not written: an entry is any object.
        others: field("type", { list: field("type", { fields: {} }) }),
      },
    }),
    delivery: field("ibg-13", {
      fields: {
        date: text("ibt-072"),
        location: field("ibg-13", {
          fields: {
            id: schemed("ibt-071"),
            address: address("ibg-15", "ibt-075", "ibt-077", "ibt-078", "ibt-079", "ibt-080"),
          },
        }),
        party_name: text("ibt-070"),
      },
    }),
    lines: field("ibg-25", {
      list: field("ibg-25", {
        fields: {
          id: text("ibt-126"),
          // The caller's own keys, unchecked; org.peppol is refused below.
          ext: field("type", { fields: {} }),
          name: filled("ibt-153"),
          description: text("ibt-154"),
          sku: text("ibt-155"),
          buyer_item_id: text("ibt-156"),
          barcode: schemed("ibt-157"),
          origin_country: text("ibt-159"),
          order_line_ref: text("ibt-132"),
          quantity: figure("ibt-129"),
          unit: text("ibt-130"),
          unit_code: text("ibt-130"),
          unit_price: figure("ibt-146"),
          base_quantity: field("ibg-30", {
            fields: {
              value: { ...figure("ibt-149"), required: true, present: true },
              unit: text("ibt-150"),
              unit_code: text("ibt-150"),
            },
          }),
          // 0.2's base quantity unit: in base_quantity now.
          base_unit_code: removed("ibt-150"),
          allowances_charges: field("ibg-27", { list: byKind(LINE_ALLOWANCE, LINE_CHARGE) }),
          tax: taxShape("ibt-151", "ibt-152"),
          net: figure("ibt-131"),
          total: figure("ibg-25"),
          period: period("ibg-26", "ibt-134", "ibt-135"),
          bookkeeping: bookkeepingShape,
          // 0.2's item group: name, description and ids are on the line now.
          item: removed("ibg-31"),
        },
      }),
    }),
    allowances_charges: field("ibg-20", { list: byKind(DOCUMENT_ALLOWANCE, DOCUMENT_CHARGE) }),
    tax_codes: field("tax_codes", {
      list: field("tax_codes", {
        fields: {
          id: always("tax_codes"),
          name: text("tax_codes"),
          category: field("tax_codes", { oneOf: ["GST", "other"] }),
          rate: field("tax_codes", {
            oneOf: ["standard", "free", "input_taxed", "export", "out_of_scope"],
          }),
          percent: figure("tax_codes"),
          // Checked against the list below, under the rule the validator fires.
          pint_category: text("tax_codes"),
        },
      }),
    }),
    taxes: field("ibg-23", {
      list: field("ibg-23", {
        fields: {
          code: always("ibt-118"),
          base: figure("ibt-116"),
          amount: figure("ibt-117"),
          category: removed("ibt-118"),
          rate: removed("ibt-118"),
          percent: removed("ibt-118"),
        },
      }),
    }),
    totals: field("ibg-22", {
      fields: Object.fromEntries([
        ...MONEY_TOTALS.map((k) => [k, figure("ibg-22")]),
        // 0.2's GST-inclusive reading of net: give an item its total instead.
        ["prices_include_tax", removed("ibg-22")],
      ]),
    }),
    payment: field("ibg-16", {
      fields: {
        terms: filled("ibt-020"),
        reference: filled("ibt-083"),
        means: field("ibg-16", {
          list: field("ibg-16", {
            fields: {
              code: text("ibt-081"),
              text: filled("ibt-082"),
              account: field("ibg-17", {
                fields: {
                  scheme: text("ibt-084"),
                  branch: text("ibt-086"),
                  id: needed("ibt-084"),
                  name: text("ibt-085"),
                },
              }),
              bpay: field("ibg-16", {
                fields: { biller_code: needed("ibt-084"), crn: text("ibt-083") },
              }),
              wallet: field("ibg-16", {
                fields: {
                  network: needed("ibt-082"),
                  chain_id: text("ibt-082"),
                  token: needed("ibt-082"),
                  token_contract: text("ibt-082"),
                  address: needed("ibt-084"),
                  memo: text("ibt-083"),
                },
              }),
            },
          }),
        }),
      },
    }),
    preceding: field("ibg-03", {
      list: field("ibg-03", {
        fields: { number: text("ibt-025"), issue_date: text("ibt-026"), id: text("ibt-025") },
      }),
    }),
    notes: field("ibt-022", { list: text("ibt-022") }),
    attachments: field("ibg-24", {
      list: field("ibg-24", {
        fields: {
          role: text("ibg-24"),
          media_type: text("ibg-24"),
          sha256: text("ibg-24"),
          name: text("ibg-24"),
          render_layout: text("ibg-24"),
        },
      }),
    }),
    narration: text("type"),
    // 0.2's document-level bookkeeping: narration and per-item bookkeeping replace it.
    bookkeeping: removed("type"),
    evidence: field("type", "any"),
    ext: field("type", {
      fields: {
        "org.peppol": field("type", {
          fields: {
            customizationId: text("ibt-024"),
            profileId: text("ibt-023"),
            typeCode: removed("ibt-003"),
            selfBilling: field("ibt-003", "boolean"),
            unmapped: field("type", {
              list: field("type", { fields: { path: always("type"), xml: always("type") } }),
            }),
          },
        }),
      },
    }),
  },
});

/** Why a value is refused by its shape: outside the types when not given. */
type BadKind = "absent" | "blank" | "removed";

/**
 * The value read as `shape`: one outside it is passed to `bad` and read as
 * absent, or a list entry as an empty one, so the others keep their pointers.
 */
function shaped(
  value: unknown,
  spec: Field,
  pointer: string,
  bad: (pointer: string, term: string, kind?: BadKind) => void,
  entry = false,
): unknown {
  // An entry left out of a list (undefined, or a hole) is outside the types.
  if (value === undefined && !entry) return undefined;
  const { shape, term } = spec;
  // "" is nothing given, in a string field (text, a code or a decimal): absent,
  // where the types let the key be left out. An object, a list or a boolean
  // given as "" is outside the types.
  const stringField = typeof shape === "string" ? shape !== "boolean" : "oneOf" in shape;
  if (value === "" && stringField && !entry && !spec.required && !spec.present) return undefined;
  const isObject = typeof value === "object" && value !== null && !Array.isArray(value);
  const fail = () => {
    bad(pointer, term);
    return entry ? (typeof shape === "object" && "fields" in shape ? {} : "") : undefined;
  };
  if (shape === "any" || shape === "decimal") return value;
  if (shape === "removed") {
    bad(pointer, term, "removed");
    return undefined;
  }
  if (shape === "string") {
    if (typeof value !== "string") return fail();
    if (spec.filled && value.trim() === "") {
      // A required one is refused here; any other is read as absent, and
      // refused where the document needs it, under the rule that fires.
      if (!spec.required) return undefined;
      bad(pointer, term, "blank");
    }
    return value;
  }
  if (shape === "boolean") return typeof value === "boolean" ? value : fail();
  if ("oneOf" in shape)
    return typeof value === "string" && shape.oneOf.includes(value) ? value : fail();
  if ("list" in shape) {
    if (!Array.isArray(value)) return fail();
    let changed = false;
    // Array.from visits holes too.
    const out = Array.from(value, (x, i) => {
      const of =
        typeof shape.list === "function"
          ? shape.list(typeof x === "object" && x !== null ? (x as Record<string, unknown>) : {})
          : shape.list;
      const y = shaped(x, of, `${pointer}/${i}`, bad, true);
      changed ||= y !== x;
      return y;
    });
    return changed ? out : value;
  }
  if (!isObject) return fail();
  const record = value as Record<string, unknown>;
  let out: Record<string, unknown> | undefined;
  for (const [key, of] of Object.entries(shape.fields)) {
    // "" in a string field is no value given, as if left out.
    const isString = typeof of.shape === "string" ? of.shape !== "boolean" : "oneOf" in of.shape;
    if (record[key] === undefined || (record[key] === "" && of.present && isString)) {
      // A string that can't be left out is refused as missing, read as blank.
      if (!of.present) continue;
      bad(`${pointer}/${key.replaceAll("~", "~0").replaceAll("/", "~1")}`, of.term, "absent");
      out ??= { ...record };
      out[key] = "";
      continue;
    }
    const y = shaped(
      record[key],
      of,
      `${pointer}/${key.replaceAll("~", "~0").replaceAll("/", "~1")}`,
      bad,
    );
    if (y === record[key]) continue;
    out ??= { ...record };
    if (y === undefined && of.required) out[key] = "";
    else if (y === undefined) delete out[key];
    else out[key] = y;
  }
  return out ?? value;
}

// --- The document as toUbl reads it ------------------------------------------------
// Each item's and row's tax is its code's category, rate and percent, with
// the code's id; an item's GST stays with it.
type ITax = ResolvedTax & { id: string; amount?: string };
type ILine = Omit<Line, "tax"> & { tax?: ITax };
type IAc = Omit<AllowanceCharge, "tax"> & { tax?: ITax };
type IRow = Partial<ResolvedTax> & { id?: string; base?: string; amount?: string };
type IDoc = Omit<BookkeeDocument, "lines" | "allowances_charges" | "taxes" | "totals"> & {
  lines?: ILine[];
  allowances_charges?: IAc[];
  taxes?: IRow[];
  totals?: Partial<Totals>;
};

/**
 * Each document allowance or charge (its index, from 0) given a second
 * standard rate in GST by a kept fragment: the fragment's index.
 */
function secondCategoriesOf(document: unknown): Map<number, number> {
  const found = new Map<number, number>();
  const kept = valueAt(valueAt(valueAt(document, "ext"), "org.peppol"), "unmapped");
  const acs = valueAt(document, "allowances_charges");
  const codes = valueAt(document, "tax_codes");
  (Array.isArray(kept) ? kept : []).forEach((fragment, k) => {
    const [path, xml] = [valueAt(fragment, "path"), valueAt(fragment, "xml")];
    if (typeof path !== "string" || typeof xml !== "string") return;
    const n = secondStandardRate({ path, xml }, (index) => {
      const code = valueAt(valueAt(Array.isArray(acs) ? acs[index] : undefined, "tax"), "code");
      const entry = (Array.isArray(codes) ? codes : []).find((c) => valueAt(c, "id") === code);
      const percent = valueAt(entry, "percent");
      return typeof percent === "string" ? percent : undefined;
    });
    if (n !== undefined && !found.has(n)) found.set(n, k);
  });
  return found;
}

/** Whether this conversion refuses a second standard rate (see toUbl). */
let refuseSecond = false;

/** The refusal of a second standard rate on a document allowance or charge. */
const isSecondCategory = (r: RefusalEntry) =>
  (r.rule === "ibt-095" || r.rule === "ibt-102") && r.message.includes("has two tax categories");

/**
 * Convert a Bookkee JSON document to PINT A-NZ UBL 2.1, or refuse.
 *
 * Send-strict: nothing is fixed to make the document pass. It derives only
 * the terms listed in the README, and records each in `report.derived`. It
 * refuses, with every reason at once and no partial output, when an
 * amount has too many decimals, a line has no tax category, a required term
 * is missing, or the totals don't add up as PINT A-NZ tests them (ibr-co-10
 * to ibr-co-16 exactly).
 *
 * It does not validate: run the Rust validator on the UBL. Pure: no I/O, no
 * clock, no network. It writes {@link DEFAULT_TARGET}, the latest version,
 * unless `target` names another.
 *
 * A document allowance or charge with a second standard rate in GST, kept as
 * received, is read by its first category and written with both. Only when
 * reading the first fails a check is it refused instead, under ibt-095 or
 * ibt-102 at the kept category: the JSON holds one category an allowance or
 * charge, and writing it by the other would be the library's choice. What
 * reads the code is then not checked beside it.
 */
export function toUbl(
  document: BookkeeDocument,
  optionsGiven: ToUblOptions | null = {},
): ToUblResult | Refusal {
  // The pass for a value left out keeps the mode it was called in.
  if (secondPass) return convert(document, optionsGiven);
  const first = convert(document, optionsGiven);
  if (first.ok || secondCategoriesOf(document).size === 0) return first;
  refuseSecond = true;
  let second: ToUblResult | Refusal;
  try {
    second = convert(document, optionsGiven);
  } finally {
    refuseSecond = false;
  }
  // Refused instead only where reading the first category is why: the
  // second run's other refusals are fewer, and all the first run's. (It
  // always refuses: the second category is refused in it.)
  const key = (r: RefusalEntry) => `${r.rule} ${r.reason} ${r.pointers.join(" ")}`;
  const before = new Set(first.refusals.map(key));
  const others = (second as Refusal).refusals.filter((r) => !isSecondCategory(r));
  return others.length < first.refusals.length && others.every((r) => before.has(key(r)))
    ? second
    : first;
}

function convert(
  document: BookkeeDocument,
  optionsGiven: ToUblOptions | null = {},
): ToUblResult | Refusal {
  const options: ToUblOptions =
    typeof optionsGiven === "object" && optionsGiven !== null ? optionsGiven : {};
  if (options.target !== undefined && !isTarget(options.target)) {
    throw new RangeError(`Unknown target ${shown(options.target)}`);
  }
  const target = options.target ?? DEFAULT_TARGET;
  // The code lists PINT A-NZ checks against at this target.
  const lists = pintCodeLists(target);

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
  // \`rule\`: the PINT rule that fires when the term is left out, when one does.
  const missing = (ibt: string, pointer: string, what: string, rule = ibt) =>
    refuse(rule, "missing_term", [pointer], `${what} (${ibt}) is missing and can't be derived`);
  const warn = (code: string, detail: string, pointer?: string) =>
    report.warnings.push(pointer === undefined ? { code, detail } : { code, detail, pointer });
  const derive = (term: DerivedTerm) => report.derived.push(term);

  // A document that isn't an object has nothing to read.
  if (typeof document !== "object" || document === null || Array.isArray(document)) {
    refuse("type", "invalid_value", [""], "The document isn't an object");
    return { ok: false, code: "PEPPOL_RULES_FAILED", target, refusals, warnings: report.warnings };
  }
  // Any other version is another shape: nothing more is read.
  const version = (document as unknown as Record<string, unknown>).bookkee;
  if (version !== BOOKKEE_VERSION) {
    if (version === undefined)
      refuse(
        "bookkee",
        "missing_term",
        ["/bookkee"],
        `The document gives no version (bookkee): this converter reads ${BOOKKEE_VERSION}`,
      );
    else
      refuse(
        "bookkee",
        typeof version === "string" ? "unsupported" : "invalid_value",
        ["/bookkee"],
        `The document is version ${shown(version)}: this converter reads ${BOOKKEE_VERSION} only`,
      );
    return { ok: false, code: "PEPPOL_RULES_FAILED", target, refusals, warnings: report.warnings };
  }
  // A value that contains itself isn't JSON, and nothing could be read past
  // it: that refusal, at each place a cycle closes, and nothing more.
  const cycles = cyclesIn(document);
  if (cycles.length > 0) {
    for (const pointer of cycles)
      refuse("type", "invalid_value", [pointer], `The value at ${pointer} contains itself`);
    return { ok: false, code: "PEPPOL_RULES_FAILED", target, refusals, warnings: report.warnings };
  }
  // The document's id, a UUIDv7 its first producer chose: never made up here.
  const docId = (document as unknown as Record<string, unknown>).id;
  if (docId === undefined || (typeof docId === "string" && docId.trim() === ""))
    refuse(
      "bookkee",
      "missing_term",
      ["/id"],
      "The document has no id: give the UUIDv7 its first producer chose",
    );
  else if (typeof docId === "string" && !isUuidv7(docId))
    refuse(
      "bookkee",
      "invalid_value",
      ["/id"],
      `The document id ${JSON.stringify(docId)} isn't a UUIDv7`,
    );
  // Options 0.3 removed: refused, never ignored. A document of another
  // version is that one refusal, so these are read after it.
  for (const option of REMOVED_OPTIONS)
    if ((options as unknown as Record<string, unknown>)[option] !== undefined)
      refuse(
        "options",
        "invalid_value",
        [],
        `The ${option} option was removed in Bookkee ${BOOKKEE_VERSION}: the document gives every term itself`,
      );
  // A value outside the types (null, or a list, object or string of the wrong
  // kind, or a kind outside its two) is refused at its pointer
  // (invalid_value) and read as absent, or a list entry as an empty one so the
  // other entries keep their pointers. Nothing else is refused for it alone.
  const shapeRefusals = new Set<RefusalEntry>();
  // Refusals of the tax codes, and of references to none: like a value
  // outside the types, each hides only the checks that read what it leaves unknown.
  const codeSources = new Set<RefusalEntry>();
  // Refusals at a key the document gives itself, never its code's: a removed
  // inline category, rate or percent.
  const atOwnKey = new Set<RefusalEntry>();
  // Rows read as empty: no GST of theirs is summed.
  const absentRows = new Set<number>();
  // The PINT rule that fires for a value left out or blank, where one does: a
  // line, or a document allowance or charge, with no code has no tax category
  // (050, 032, 037), and an electronic address with no value is no address
  // (ibr-080, ibr-081). Elsewhere, the term.
  const firedFor = (pointer: string, term: string): string => {
    const ac = /^\/allowances_charges\/(\d+)\/tax\/code$/.exec(pointer)?.[1];
    if (ac !== undefined) {
      const acKind = (document as unknown as { allowances_charges?: { kind?: unknown }[] })
        .allowances_charges?.[Number(ac)]?.kind;
      return acKind === "charge" ? "aligned-ibrp-037-aunz" : "aligned-ibrp-032-aunz";
    }
    if (/^\/lines\/\d+\/tax\/code$/.test(pointer)) return "aligned-ibrp-050-aunz";
    if (pointer === "/buyer/endpoint/value") return "ibr-080";
    if (pointer === "/supplier/endpoint/value") return "ibr-081";
    return term;
  };
  const given = shaped(document, DOCUMENT_SHAPE, "", (pointer, term, kind) => {
    const row = /^\/taxes\/(\d+)$/.exec(pointer)?.[1];
    if (row !== undefined) absentRows.add(Number(row));
    if (kind === "absent")
      missing(
        term,
        pointer,
        `The value at ${pointer}, which the document types require,`,
        firedFor(pointer, term),
      );
    else if (kind === "blank")
      refuse(
        firedFor(pointer, term),
        "missing_term",
        [pointer],
        `The value at ${pointer} (${term}) is blank`,
      );
    else if (kind === "removed") {
      refuse(
        term,
        "invalid_value",
        [pointer],
        `${pointer} was removed in Bookkee ${BOOKKEE_VERSION}: see the CHANGELOG for what replaces it`,
      );
      atOwnKey.add(refusals[refusals.length - 1] as RefusalEntry);
    } else
      refuse(
        term,
        "invalid_value",
        [pointer],
        `The value at ${pointer} isn't one the document types allow`,
      );
    shapeRefusals.add(refusals[refusals.length - 1] as RefusalEntry);
  }) as BookkeeDocument;
  const refused = refusalLookup(refusals);
  const refusedAt = refused.at;
  // Refused at the pointer or at what holds it.
  const refusedUnder = refused.under;

  // --- Tax codes --------------------------------------------------------------------
  // Each item's and row's tax is its code's. A code that is refused, or a
  // reference to none, leaves the items and rows that use it with no tax:
  // nothing else is refused for them.
  const taxCodes: TaxCode[] = given.tax_codes ?? [];
  // A source: the refusal its value hides others by.
  const asSource = () => codeSources.add(refusals[refusals.length - 1] as RefusalEntry);
  if (taxCodes.length === 0 && !refusedAt("/tax_codes")) {
    refuse(
      "tax_codes",
      "missing_term",
      ["/tax_codes"],
      "The document declares no tax codes: give each tax it uses in tax_codes",
    );
    asSource();
  }
  const codeRefuse = (reason: RefusalReason, pointers: string[], message: string) => {
    if (refusedAt(pointers[0] as string)) return;
    refuse("tax_codes", reason, pointers, message);
    asSource();
  };
  const codeIndex = new Map<string, number>();
  const usable = new Map<string, ITax>();
  // The ids an item or row refers to.
  const codeRef = (ref: unknown) =>
    typeof ref === "object" && ref !== null ? (ref as { code?: unknown }).code : undefined;
  const usedCodes = new Set<unknown>([
    ...(Array.isArray(given.lines) ? given.lines : []).map((l: unknown) =>
      codeRef(typeof l === "object" && l !== null ? (l as { tax?: unknown }).tax : undefined),
    ),
    ...(Array.isArray(given.allowances_charges) ? given.allowances_charges : []).map((a: unknown) =>
      codeRef(typeof a === "object" && a !== null ? (a as { tax?: unknown }).tax : undefined),
    ),
    ...(Array.isArray(given.taxes) ? given.taxes : []).map((t: unknown) => codeRef(t)),
  ]);
  taxCodes.forEach((c, k) => {
    const at = `/tax_codes/${k}`;
    const what = `Tax code ${k + 1}`;
    // An entry outside the types, or with no id, is refused already.
    if (typeof c.id !== "string" || c.id.trim() === "") return;
    const first = codeIndex.get(c.id);
    if (first !== undefined) {
      codeRefuse(
        "invalid_value",
        [`${at}/id`, `/tax_codes/${first}/id`],
        `${what}'s id ${c.id} is tax code ${first + 1}'s too: each id is unique`,
      );
      usable.delete(c.id);
      return;
    }
    codeIndex.set(c.id, k);
    let ok = true;
    if (c.category === undefined) {
      codeRefuse("missing_term", [`${at}/category`], `${what} has no category (GST or other)`);
      ok = false;
    } else if (c.category === "GST") {
      if (c.rate === undefined) {
        codeRefuse("missing_term", [`${at}/rate`], `${what} is GST with no rate`);
        ok = false;
      }
      if (c.pint_category !== undefined) {
        codeRefuse(
          "invalid_value",
          [`${at}/pint_category`],
          `${what} is GST, whose PINT category is its rate's: pint_category is for category other only`,
        );
        ok = false;
      }
    } else if (c.pint_category === undefined || xmlTrim(c.pint_category) === "") {
      codeRefuse("missing_term", [`${at}/pint_category`], `${what} is other with no pint_category`);
      ok = false;
    } else if (!PINT_CATEGORIES.has(xmlTrim(c.pint_category))) {
      // Outer XML whitespace aside, as the validator reads it.
      // A code no item or row uses is never written, so cl-01 can't fire on it.
      refuse(
        usedCodes.has(c.id) ? "aligned-ibrp-cl-01-aunz" : "tax_codes",
        "invalid_value",
        [`${at}/pint_category`],
        `${what}'s PINT category ${c.pint_category} is not one PINT A-NZ uses (S, Z, E, G or O)`,
      );
      // Its items' and rows' refusals follow from it.
      asSource();
      ok = false;
    } else if (c.pint_category !== xmlTrim(c.pint_category)) {
      // The JSON form is the code with nothing around it, as a country or
      // currency is: PINT would pass " S", so the padding is its only fault.
      codeRefuse(
        "invalid_value",
        [`${at}/pint_category`],
        `${what}'s PINT category ${JSON.stringify(c.pint_category)} isn't S, Z, E, G or O with nothing around it`,
      );
      ok = false;
    }
    // The first entry with its id, as taxCodeLookup (arithmetic.ts) finds it.
    if (ok) usable.set(c.id, { ...resolvedTax(c), id: c.id });
  });
  // Where each item's and row's tax is: its code's index, for the pointers.
  const codeOf = new Map<string, number>();
  const taxAt = (
    ref: { code?: string } | undefined,
    at: string,
    term: string,
    what: string,
  ): ITax | undefined => {
    if (ref === undefined || typeof ref.code !== "string" || ref.code.trim() === "")
      return undefined;
    const k = codeIndex.get(ref.code);
    if (k === undefined) {
      // With a code entry that can't be read, whether the id is among them isn't known.
      if (
        taxCodes.length > 0 &&
        taxCodes.every((c) => typeof c.id === "string" && c.id.trim() !== "")
      ) {
        refuse(
          term,
          "invalid_value",
          [`${at}/code`],
          `${what}'s tax code ${ref.code} is not in tax_codes`,
        );
        asSource();
      }
      return undefined;
    }
    codeOf.set(at, k);
    const tax = usable.get(ref.code);
    return tax === undefined ? undefined : { ...tax };
  };
  // The bad values the given ones stand for: each, and the items and rows
  // a code's value is read by. A bad value at /tax_codes/0/percent is at each
  // of their percents, for the checks that read it; the whole list, or a
  // code's id or category, is their tax. Called once codeOf is complete.
  // Knock-on reads them as a set, so each code's users are added once.
  const badValues = (pointers: readonly string[]): string[] => {
    const byCode = new Map<number, string[]>();
    for (const [at, k] of codeOf) {
      const users = byCode.get(k);
      if (users === undefined) byCode.set(k, [at]);
      else users.push(at);
    }
    // A code with no id that can be read may be any item's or row's.
    const everyUser = [
      ...(given.lines ?? []).map((_, i) => `/lines/${i}/tax`),
      ...(given.allowances_charges ?? []).map((_, i) => `/allowances_charges/${i}/tax`),
      ...(given.taxes ?? []).map((_, k) => `/taxes/${k}`),
    ];
    const added = new Set<string>();
    const out: string[] = [];
    for (const pointer of pointers) {
      out.push(pointer);
      const m = /^\/tax_codes(?:\/(\d+)(?:\/([a-z_]+))?)?$/.exec(pointer);
      if (m === null) continue;
      const field = m[2] === "percent" ? "percent" : "category";
      const id = m[1] === undefined ? undefined : taxCodes[Number(m[1])]?.id;
      const every = m[1] === undefined || typeof id !== "string" || id.trim() === "";
      const key = `${every ? "*" : m[1]} ${field}`;
      if (added.has(key)) continue;
      added.add(key);
      for (const at of every ? everyUser : (byCode.get(Number(m[1])) ?? []))
        out.push(`${at}/${field}`);
    }
    return out;
  };
  // An item's or row's category, rate or percent, as given: its code's.
  const external = (pointer: string): string => {
    const m =
      /^(\/lines\/\d+\/tax|\/allowances_charges\/\d+\/tax|\/taxes\/\d+)\/(category|rate|percent)$/.exec(
        pointer,
      );
    const k = m === null ? undefined : codeOf.get(m[1] as string);
    return k === undefined ? pointer : `/tax_codes/${k}/${(m as RegExpExecArray)[2]}`;
  };
  const externalWarnings = () =>
    report.warnings.map((w) =>
      w.pointer === undefined ? w : { ...w, pointer: external(w.pointer) },
    );
  // Each item's GST as given, which its code doesn't change.
  const lineGst = (given.lines ?? []).map((line) => line?.tax?.amount);
  const acGst = (given.allowances_charges ?? []).map((ac) => ac?.tax?.amount);
  // Each document allowance or charge with a second standard rate kept as
  // received, refused when reading its first fails a check (see toUbl).
  const secondCategories = refuseSecond ? secondCategoriesOf(given) : new Map<number, number>();
  // Each id's first tax code, as a scan with === finds it: one with no id,
  // or no entry, is undefined's; NaN is no code's. Made on first use.
  let firstCodes: Map<unknown, { percent?: unknown } | null | undefined> | undefined;
  const firstCodeOf = () => {
    if (firstCodes === undefined) {
      firstCodes = new Map();
      for (const c of (given.tax_codes ?? []) as ({ id?: unknown; percent?: unknown } | null)[]) {
        const id = c?.id;
        const nan = typeof id === "number" && Number.isNaN(id);
        if (!nan && !firstCodes.has(id)) firstCodes.set(id, c);
      }
    }
    return firstCodes;
  };
  const doc: IDoc = {
    ...given,
    lines: given.lines?.map((line, i) => {
      const at = `/lines/${i}/tax`;
      if (line.tax === undefined && !refusedUnder(at)) {
        refuse(
          "aligned-ibrp-050-aunz",
          "missing_tax_category",
          [at],
          `Line ${i + 1} has no tax code (ibt-151)`,
        );
        asSource();
      }
      const tax = taxAt(line.tax, at, "ibt-151", `Line ${i + 1}`);
      const { tax: _t, ...rest } = line;
      return tax === undefined ? rest : { ...rest, tax };
    }),
    allowances_charges: given.allowances_charges?.map((ac, i) => {
      const at = `/allowances_charges/${i}/tax`;
      const kind = ac.kind === "charge" ? "charge" : "allowance";
      // A second tax category, kept as received: UBL and PINT A-NZ accept
      // it, but the JSON holds one an allowance or charge, and choosing one
      // would be the library's choice. Its code isn't read, so nothing
      // that reads it is checked.
      const second = secondCategories.get(i);
      if (second !== undefined) {
        const firstPercent = firstCodeOf().get(ac.tax?.code)?.percent;
        refuse(
          kind === "charge" ? "ibt-102" : "ibt-095",
          "invalid_value",
          [`/ext/org.peppol/unmapped/${second}`, at],
          `Document ${kind} ${i + 1} has two tax categories, and reading the first, S ${shown(firstPercent)}%, fails the tax checks: the JSON holds one category ${kind === "charge" ? "a charge" : "an allowance"}, so it is refused`,
        );
        asSource();
        const { tax: _t, ...rest } = ac;
        return rest;
      }
      if (ac.tax === undefined && !refusedUnder(at)) {
        refuse(
          kind === "charge" ? "aligned-ibrp-037-aunz" : "aligned-ibrp-032-aunz",
          "missing_tax_category",
          [at],
          `Document ${kind} ${i + 1} has no tax code (${kind === "charge" ? "ibt-102" : "ibt-095"})`,
        );
        asSource();
      }
      const tax = taxAt(
        ac.tax,
        at,
        kind === "charge" ? "ibt-102" : "ibt-095",
        `Document ${kind} ${i + 1}`,
      );
      const { tax: _t, ...rest } = ac;
      return tax === undefined ? rest : { ...rest, tax };
    }),
    taxes: given.taxes?.map((row, k) => {
      const tax = taxAt(row, `/taxes/${k}`, "ibt-118", `Tax breakdown ${k + 1}`);
      const out: IRow = { ...(tax ?? {}) } as IRow;
      if (row.base !== undefined) out.base = row.base;
      if (row.amount !== undefined) out.amount = row.amount;
      return out;
    }),
  };

  // Every given code is checked, used or not. A used code's rate is checked at
  // each item and row, under the rule that fires; an unused one is never
  // written, so its faults are the code's own.
  const codesUsed = new Set(codeOf.values());
  // Beside an item or row whose code can't be read, any code may be used.
  const codeUnread = refusals.some((r) =>
    r.pointers.some((p) => /^\/(lines|allowances_charges|taxes)(\/\d+(\/tax)?(\/code)?)?$/.test(p)),
  );
  taxCodes.forEach((c, k) => {
    const tax = usable.get(c.id);
    if (codeUnread || codesUsed.has(k) || tax === undefined || codeIndex.get(c.id) !== k) return;
    const code = categoryCode(tax);
    const at = `/tax_codes/${k}/percent`;
    const what = `Tax code ${k + 1} (${c.id})`;
    if (code === "S" && tax.percent === undefined) {
      refuse("tax_codes", "missing_term", [at], `${what} is standard-rated with no percent`);
      return;
    }
    const percent = dec(tax.percent);
    if (percent === undefined || code === undefined) return;
    if (code === "S" ? percent.units <= 0n : percent.units !== 0n)
      refuse(
        "tax_codes",
        "invalid_value",
        [at],
        code === "S"
          ? `${what} is standard-rated, whose rate is above 0; its rate is ${tax.percent}%`
          : `${what} is in category ${code}, whose rate is 0; its rate is ${tax.percent}%`,
      );
  });

  // --- What can be written at all -----------------------------------------
  const peppol = doc.ext?.["org.peppol"];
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
  // A given code is matched with its outer XML whitespace trimmed, as PINT
  // reads it, and written as given.
  else if (doc.type === "other" && doc.type_code !== undefined) typeCode = xmlTrim(doc.type_code);
  // A type outside the four is refused as such: no type code is missing too.
  const typeKnown = doc.type === undefined || TYPES.has(doc.type);
  if (doc.type === "other" && typeCode === undefined)
    missing("ibt-003", "/type_code", "The type code of a document of type other", "ibr-004");
  else if (typeCode === undefined && typeKnown)
    missing("ibt-003", "/type", "The document type code", "ibr-004");
  if (doc.type !== "other" && doc.type_code !== undefined)
    refuse(
      "ibt-003",
      "invalid_value",
      ["/type_code"],
      `type_code (ibt-003) applies only to type "other": this document's type, ${doc.type ?? "absent"}, gives its code`,
    );
  const isCreditNote =
    doc.type === "credit_note" || (typeCode !== undefined && CREDIT_NOTE_TYPE_CODES.has(typeCode));
  // ibr-cl-01: only these type codes pass, per root.
  if (typeCode !== undefined) {
    const code = typeCode;
    if (SELF_BILLED_CODES.has(code)) {
      // Already refused as self-billed (ibt-024) when the flag is set.
      if (peppol?.selfBilling !== true)
        refuse(
          "ibr-cl-01",
          "unsupported",
          ["/type_code"],
          `Type code ${code} is self-billed; self-billed documents are received only, never written`,
        );
    } else if (!(isCreditNote ? CREDIT_NOTE_CODES : INVOICE_CODES).has(code)) {
      refuse(
        "ibr-cl-01",
        "invalid_value",
        ["/type_code"],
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
  // A tax currency that isn't the seller country's GST currency, or none with
  // an invoice in another currency: written as given, and warned. One that
  // carries no GST, every category out of scope, isn't.
  const taxCurrencyWarned = taxCurrencyWarning(
    doc.supplier?.address?.country,
    doc.currency,
    doc.tax_currency?.code,
    carriesNoGst(given),
  );
  if (taxCurrencyWarned !== undefined)
    warn("W_TAX_CURRENCY", taxCurrencyWarned.detail, taxCurrencyWarned.pointer);

  const unsafe: string[] = [];
  // Only what is written: not the codes' names, the narration or the bookkeeping.
  const {
    narration: _n,
    evidence: _e,
    ext: _x,
    tax_codes: _c,
    lines: _l,
    allowances_charges: _a,
    ...written
  } = given;
  // Other references aren't written either.
  const { others: _o, ...references } = written.references ?? {};
  unsafeStrings(
    { ...written, ...(written.references === undefined ? {} : { references }) },
    "",
    unsafe,
  );
  (given.lines ?? []).forEach((line, i) => {
    const { bookkeeping: _k, ext: _x, ...rest } = line ?? {};
    unsafeStrings(rest, `/lines/${i}`, unsafe);
  });
  (given.allowances_charges ?? []).forEach((ac, i) => {
    const { bookkeeping: _k, ...rest } = ac ?? {};
    unsafeStrings(rest, `/allowances_charges/${i}`, unsafe);
  });
  unsafeStrings(peppol?.unmapped ?? [], "/ext/org.peppol/unmapped", unsafe);
  for (const pointer of unsafe) {
    refuse("xml-char", "invalid_value", [pointer], "The value has a character XML can't hold");
  }

  // --- Kept fragments PINT A-NZ can't hold ------------------------------------------
  // A kept fragment is written only if it is one of the kinds the library
  // checks (see kept-fragments.ts): one whose element isn't what its path
  // names, or that carries a figure, category, scheme, date or code of
  // another kind, is refused under `unmapped`, and read no further.
  // A line's org.peppol holds nothing: refused rather than dropped.
  (doc.lines ?? []).forEach((line, i) => {
    if (line?.ext !== undefined && Object.hasOwn(line.ext, "org.peppol"))
      refuse(
        "unmapped",
        "invalid_value",
        [`/lines/${i}/ext/org.peppol`],
        `Line ${i + 1}'s org.peppol holds nothing: kept fragments are the document's`,
      );
  });
  // A second category on a document allowance or charge refused above.
  const keptRefused = new Set<number>(secondCategories.values());
  // Those refused because the schema fails them: the validator reads nothing past that.
  const keptSchemaFailed = new Set<number>();
  const reach: ReachMemo = new Map();
  (peppol?.unmapped ?? []).forEach((fragment, i) => {
    const pointer = `/ext/org.peppol/unmapped/${i}`;
    if (keptAttribute(fragment) === "xml-char") {
      keptRefused.add(i);
      refuse("xml-char", "invalid_value", [pointer], "The value has a character XML can't hold");
      return;
    }
    if (elementMismatch(fragment)) {
      keptRefused.add(i);
      refuse(
        "unmapped",
        "invalid_value",
        [pointer],
        fragment.path.includes("/@")
          ? `The kept fragment at ${fragment.path} isn't one well-formed attribute, named as its path names`
          : `The kept fragment at ${fragment.path} isn't the element its path names: it would be written in the wrong place`,
      );
      return;
    }
    // The validator runs no rule on a document the schema refuses: a fragment
    // that fails it is refused once, under `unmapped`, and checked no further.
    const schema = schemaFailures(fragment);
    if (schema.length > 0) {
      keptRefused.add(i);
      keptSchemaFailed.add(i);
      refuse(
        "unmapped",
        "invalid_value",
        [pointer],
        `The kept fragment at ${fragment.path} isn't what the UBL 2.1 schema allows: ${schema.join("; ")}`,
      );
      return;
    }
    // One the schema allows, but the library can't write as received.
    const limits = keptLimits(fragment);
    if (limits.length > 0) {
      keptRefused.add(i);
      refuse(
        "unmapped",
        "invalid_value",
        [pointer],
        `The kept fragment at ${fragment.path} may be valid UBL, but toUbl can't write an xsi:type (${limits.join(", ")}): the prefixes its value is read against aren't kept`,
      );
      return;
    }
    const unchecked = keptUnchecked(fragment, target, reach);
    if (unchecked.length === 0) return;
    keptRefused.add(i);
    refuse(
      "unmapped",
      "invalid_value",
      [pointer],
      `The kept fragment at ${fragment.path} can fail PINT A-NZ rules this library doesn't evaluate there (${unchecked.join(", ")}), so it is refused, not written unchecked`,
    );
  });
  // A base quantity kept as received, on a line given, where it is written (any index:
  // it is placed after what the line has).
  // One refused here leaves its line's price and net unchecked; another counts in them,
  // as the validator counts it.
  const keptBaseLines = new Set<number>();
  const keptBase = new Map<number, string>();
  // The categories kept on a document allowance or charge, or in a whole one kept, that
  // PINT's row rules (-08) count it in too, whatever their scheme. The library doesn't
  // sum them: a row of one is refused (keptNotGst), and no -08 or base refusal of the
  // library's own is given for it.
  const keptDocCategories = new Set<string>();
  const ownCategory = (index: number) => {
    const tax = doc.allowances_charges?.[index]?.tax;
    return tax === undefined ? undefined : { code: categoryCode(tax), percent: tax.percent };
  };
  const keptRoot = isCreditNote ? "CreditNote" : "Invoice";
  const basePath = new RegExp(
    `^/${keptRoot}/cac:${keptRoot}Line\\[(\\d+)\\]/cac:Price\\[1\\]/cbc:BaseQuantity\\[\\d+\\]$`,
  );
  (peppol?.unmapped ?? []).forEach((fragment, i) => {
    if (keptRefused.has(i)) {
      // A base quantity the schema fails leaves its line's price and net unchecked too.
      const refusedLine = keptSchemaFailed.has(i) ? basePath.exec(keptPath(fragment.path)) : null;
      if (refusedLine !== null) keptBaseLines.add(Number(refusedLine[1]) - 1);
      return;
    }
    const pointer = `/ext/org.peppol/unmapped/${i}`;
    let el: XmlElement;
    try {
      el = parseXml(fragment.xml);
    } catch {
      return; // Placing it warns.
    }
    for (const category of docAcCategories(doc, fragment.path, el, keptRoot, ownCategory))
      keptDocCategories.add(categoryIdOf(category));
    const line = typeof fragment.path === "string" ? basePath.exec(keptPath(fragment.path)) : null;
    if (line === null || el.ns !== NS.cbc || el.local !== "BaseQuantity") return;
    const n = Number(line[1]);
    if (!inRange(n, (doc.lines ?? []).length)) return;
    const given = doc.lines?.[n - 1];
    const at = [`/lines/${n - 1}`, pointer];
    const refuseBase = (rule: string, message: string) => {
      keptBaseLines.add(n - 1);
      refuse(rule, "invalid_value", at, `Line ${n}'s kept base quantity (ibt-149) ${message}`);
    };
    const printed = xmlTrim(textOf(el));
    // A decimal: one that isn't fails the schema, refused above. Zero or below, ibr-087.
    const value = parseDecimal(printed) as Decimal;
    if (given?.base_quantity !== undefined || keptBase.has(n - 1) || keptBaseLines.has(n - 1))
      refuseBase("ibt-149", "is a second one: PINT A-NZ allows one");
    else if (value.units <= 0n) refuseBase("ibr-087", `is "${printed}"; it must be above zero`);
    else {
      keptBase.set(n - 1, printed);
      const unit = el.attrs.find((a) => a.ns === "" && a.local === "unitCode")?.value;
      const quantityUnit = given === undefined ? undefined : unitCodeOf(given);
      if (unit !== undefined && unit !== quantityUnit)
        refuse(
          "ibr-088",
          "invalid_value",
          at,
          `Line ${n}'s kept base quantity unit is ${unit}; its quantity unit is ${quantityUnit}`,
        );
    }
  });

  // --- Decimals ---------------------------------------------------------------
  const currency = doc.currency;
  const minor = currencyDecimals(currency, target);
  // GST's own: the decimals its figures are given with, at least the
  // currency's ISO 4217 minor unit (or 2, where it has more) and at most what
  // the target allows. Each item's
  // GST, a row's and the sole code's are checked at one unit of it an item.
  const gstMinor = gstDecimals(
    [
      ...lineGst,
      ...acGst,
      ...(doc.taxes ?? []).map((row) => (row as { amount?: string } | undefined)?.amount),
      doc.totals?.tax,
    ],
    currency,
    target,
  );
  const checkMoney = (value: string | undefined, pointer: string) => {
    if (value === undefined) return;
    if (typeof value !== "string" || !isDecimalString(value))
      refuse(
        "decimal",
        "not_a_decimal",
        [pointer],
        `${shown(value)} is not a decimal in the JSON form: an optional minus, digits with no leading zero, and an optional fraction`,
      );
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
    if (value !== undefined && (typeof value !== "string" || !isDecimalString(value))) {
      refuse(
        "decimal",
        "not_a_decimal",
        [pointer],
        `${shown(value)} is not a decimal in the JSON form: an optional minus, digits with no leading zero, and an optional fraction`,
      );
    }
  };
  for (const key of MONEY_TOTALS) checkMoney(doc.totals?.[key], `/totals/${key}`);
  // The tax total's own amount is tested by ibr-124 too, wherever aligned-ibrp-005
  // is: on an invoice at both targets, on a credit note at 1.1.4 only.
  const tax = doc.totals?.tax;
  if (
    typeof tax === "string" &&
    isDecimalString(tax) &&
    scaleOf(tax) > minor &&
    (!isCreditNote || target !== "pint-aunz@1.1.3")
  )
    refuse(
      "ibr-124",
      "too_many_decimals",
      ["/totals/tax"],
      `The tax total ${tax} has more than ${minor} decimals`,
    );
  taxCodes.forEach((c, k) => {
    checkDecimal(c.percent, `/tax_codes/${k}/percent`);
  });
  (given.taxes ?? []).forEach((row, i) => {
    checkMoney(row.base, `/taxes/${i}/base`);
    checkMoney(row.amount, `/taxes/${i}/amount`);
  });
  const checkAc = (ac: LineAllowanceCharge, pointer: string) => {
    checkMoney(ac.amount, `${pointer}/amount`);
    checkMoney(ac.base, `${pointer}/base`);
    checkDecimal(ac.percent, `${pointer}/percent`);
  };
  (given.allowances_charges ?? []).forEach((ac, i) => {
    checkAc(ac, `/allowances_charges/${i}`);
    checkMoney(ac.total, `/allowances_charges/${i}/total`);
    checkMoney(ac.tax?.amount, `/allowances_charges/${i}/tax/amount`);
  });
  (given.lines ?? []).forEach((line, i) => {
    checkMoney(line.net, `/lines/${i}/net`);
    checkMoney(line.total, `/lines/${i}/total`);
    checkMoney(line.tax?.amount, `/lines/${i}/tax/amount`);
    checkDecimal(line.quantity, `/lines/${i}/quantity`);
    checkDecimal(line.unit_price, `/lines/${i}/unit_price`);
    // A base quantity with no value is refused as missing already.
    if (!refusedAt(`/lines/${i}/base_quantity/value`))
      checkDecimal(line.base_quantity?.value, `/lines/${i}/base_quantity/value`);
    (line.allowances_charges ?? []).forEach((ac, j) => {
      checkAc(ac, `/lines/${i}/allowances_charges/${j}`);
    });
  });
  // An allowance or charge with no kind: neither's figures can be read, so,
  // as with a figure that isn't a decimal, none of the items' arithmetic is
  // checked behind it.
  let kindsKnown = true;
  const kindOf = (ac: { kind?: unknown } | undefined, pointer: string, term: string) => {
    if (ac === undefined || ac.kind !== undefined) return;
    kindsKnown = false;
    // An entry refused itself (null, say) is that one refusal.
    if (refusedUnder(`${pointer}/kind`)) return;
    refuse(term, "missing_term", [`${pointer}/kind`], "An allowance or charge with no kind");
  };
  (given.allowances_charges ?? []).forEach((ac, i) => {
    kindOf(ac, `/allowances_charges/${i}`, "ibt-092");
  });
  (given.lines ?? []).forEach((line, i) => {
    (line?.allowances_charges ?? []).forEach((ac, j) => {
      kindOf(ac, `/lines/${i}/allowances_charges/${j}`, "ibt-136");
    });
  });
  const decimalsOk =
    kindsKnown &&
    refusals.every((r) => r.reason !== "not_a_decimal" && r.reason !== "too_many_decimals");

  // --- Header terms -------------------------------------------------------------
  // The UBL schema requires cbc:ID before any rule runs: the term.
  if (doc.number === undefined) missing("ibt-001", "/number", "The invoice number");
  if (doc.issue_date === undefined) missing("ibt-002", "/issue_date", "The issue date");
  if (currency === undefined) missing("ibt-005", "/currency", "The currency");
  if (doc.supplier?.name === undefined)
    missing("ibt-027", "/supplier/name", "The seller name", "ibr-006");
  const buyerName = doc.buyer?.name;
  if (buyerName === undefined)
    refuse("ibr-007", "buyer_name_missing", ["/buyer/name"], "The buyer name (ibt-044) is missing");
  // A buyer reference or a purchase order reference (ibt-010, ibt-013): "n/a" is
  // a buyer reference like any other.
  if (doc.references?.buyer_reference === undefined && doc.references?.purchase_order === undefined)
    refuse(
      "aligned-ibrp-003",
      "missing_term",
      ["/references/buyer_reference", "/references/purchase_order"],
      'The document has no buyer reference (ibt-010) and no purchase order reference (ibt-013): give one, or "n/a" as the buyer reference',
    );

  // --- Lines and document allowances and charges: checks ---------------------------
  // Z, E and G have a rate of 0 when none is given.
  const zeroRated = (tax: ITax | undefined, pointer: string, ibt: string) => {
    const code = categoryCode(tax);
    if (tax === undefined || !["Z", "E", "G"].includes(code ?? "") || tax.percent !== undefined)
      return tax;
    derive({
      ibt,
      value: "0",
      reason: `Category ${code}: a rate of 0`,
      pointer: `${pointer}/tax/percent`,
    });
    return { ...tax, percent: "0" };
  };
  const lines = (doc.lines ?? []).map((line, i) => {
    const tax = zeroRated(line.tax, `/lines/${i}`, "ibt-152");
    return tax === line.tax ? line : { ...line, tax };
  });
  let acs = (doc.allowances_charges ?? []).map((ac, i) => {
    const tax = zeroRated(
      ac.tax,
      `/allowances_charges/${i}`,
      ac.kind === "charge" ? "ibt-103" : "ibt-096",
    );
    return tax === ac.tax ? ac : { ...ac, tax };
  });
  if (lines.length === 0) missing("ibg-25", "/lines", "At least one invoice line");
  // Z, E and G have a rate of 0, and S one above 0: aligned-ibrp-{s,z,e,g}-05
  // (lines), -06 (allowances) and -07 (charges).
  const rateOf = (tax: ITax | undefined, at: string, rule: string, what: string) => {
    const code = categoryCode(tax);
    const percent = dec(tax?.percent);
    if (code === undefined || percent === undefined) return;
    // PINT A-NZ gives O no rate: a rate of 0 is left out, any other
    // contradicts the category.
    if (code === "O") {
      if (percent.units === 0n)
        derive({
          ibt: rule === "05" ? "ibt-152" : rule === "06" ? "ibt-096" : "ibt-103",
          value: "",
          reason: "Category O: a rate of 0 is left out, as PINT A-NZ gives O no rate",
          pointer: `${at}/tax/percent`,
        });
      // O's rate is never written, so no PINT rule fires: the rate's term.
      else
        refuse(
          rule === "05" ? "ibt-152" : rule === "06" ? "ibt-096" : "ibt-103",
          "invalid_value",
          [`${at}/tax/percent`],
          `${what} is in category O (not subject to GST), which has no rate; its rate is ${tax?.percent}%`,
        );
      return;
    }
    const fails =
      code === "S" ? percent.units <= 0n : ["Z", "E", "G"].includes(code) && percent.units !== 0n;
    if (!fails) return;
    refuse(
      `aligned-ibrp-${code.toLowerCase()}-${rule}-aunz`,
      "invalid_value",
      [`${at}/tax/percent`],
      code === "S"
        ? `${what} is standard-rated, whose rate is above 0; its rate is ${tax?.percent}%`
        : `${what} is in category ${code}, whose rate is 0; its rate is ${tax?.percent}%`,
    );
  };
  // An allowance or charge amount is its base × percent ÷ 100 within 0.02
  // when both are given (aligned-ibrp-054, allowances; -055, charges).
  const baseTimesPercent = (ac: LineAllowanceCharge, at: string, what: string) => {
    // Both or neither of the base and percent (aligned-ibrp-057, -058).
    if ((ac.base === undefined) !== (ac.percent === undefined)) {
      const given = ac.base === undefined ? "percent" : "base";
      const absent = ac.base === undefined ? "base" : "percent";
      refuse(
        ac.kind === "charge" ? "aligned-ibrp-058" : "aligned-ibrp-057",
        "missing_term",
        [`${at}/${absent}`, `${at}/${given}`],
        `${what} gives its ${given} with no ${absent}: give both, or neither`,
      );
      return;
    }
    const [amount, base, percent] = [dec(ac.amount), dec(ac.base), dec(ac.percent)];
    if (amount === undefined || base === undefined || percent === undefined) return;
    const expected = divide(multiply(base, percent), HUNDRED, base.scale + percent.scale + 2);
    if (within(amount, expected, TWO_CENTS)) return;
    refuse(
      ac.kind === "charge" ? "aligned-ibrp-055" : "aligned-ibrp-054",
      "arithmetic",
      [`${at}/amount`, `${at}/base`, `${at}/percent`],
      `${what}'s amount is ${ac.amount}; its base ${ac.base} × ${ac.percent}% is ${format(expected)}, more than 0.02 away`,
    );
  };
  lines.forEach((line, i) => {
    const p = `/lines/${i}`;
    const code = categoryCode(line.tax);
    if (
      code !== undefined &&
      !["O", "Z", "E", "G"].includes(code) &&
      line.tax?.percent === undefined
    )
      // aligned-ibrp-s-05-aunz, as for an allowance or charge.
      missing(
        "ibt-152",
        `${p}/tax/percent`,
        `Line ${i + 1}'s tax rate`,
        code === "S" ? "aligned-ibrp-s-05-aunz" : undefined,
      );
    rateOf(line.tax, p, "05", `Line ${i + 1}`);
    const baseQty = decimalsOk ? dec(line.base_quantity?.value) : undefined;
    if (baseQty !== undefined && baseQty.units <= 0n) {
      refuse(
        "ibr-087",
        "invalid_value",
        [`${p}/base_quantity/value`],
        `Line ${i + 1}'s base quantity is ${line.base_quantity?.value}; it must be above zero`,
      );
    }
    const baseUnit = line.base_quantity?.unit_code;
    if (baseUnit !== undefined) {
      const unitCode = unitCodeOf(line);
      if (baseUnit !== unitCode) {
        refuse(
          "ibr-088",
          "invalid_value",
          [`${p}/base_quantity/unit_code`, `${p}/unit_code`],
          `Line ${i + 1}'s base quantity unit is ${baseUnit}; its quantity unit is ${unitCode}`,
        );
      }
    }
    if (line.name === undefined)
      missing("ibt-153", `${p}/name`, `Line ${i + 1}'s item name`, "ibr-025");
    // An item's standard id names its ISO 6523 scheme (ibr-064, ibr-cl-21),
    // and its country of origin is an ISO 3166-1 code (ibr-cl-15).
    if (line.barcode !== undefined) {
      // An ICD code, as given: no scheme name is mapped to one.
      const scheme = line.barcode.scheme;
      const icd = scheme ?? "";
      if (icd === "")
        missing("ibt-157", `${p}/barcode/scheme`, `Line ${i + 1}'s standard id scheme`, "ibr-064");
      else if (!lists.icd.has(icd))
        refuse(
          "ibr-cl-21",
          "invalid_value",
          [`${p}/barcode/scheme`],
          `Line ${i + 1}'s standard id scheme ${scheme} (ibt-157) isn't an ISO 6523 ICD code`,
        );
    }
    // Matched as the validator reads it, outer XML whitespace aside.
    if (line.origin_country !== undefined && !ISO3166.has(xmlTrim(line.origin_country)))
      refuse(
        "ibr-cl-15",
        "invalid_value",
        [`${p}/origin_country`],
        `Line ${i + 1}'s country of origin ${line.origin_country} (ibt-159) isn't an ISO 3166-1 code`,
      );
    else if (
      typeof line.origin_country === "string" &&
      !/^([A-Z]{2}|1A)$/.test(line.origin_country)
    )
      refuse(
        "ibt-159",
        "invalid_value",
        [`${p}/origin_country`],
        `Line ${i + 1}'s country of origin ${JSON.stringify(line.origin_country)} isn't two upper-case letters (or 1A), with nothing around them`,
      );
    (line.allowances_charges ?? []).forEach((ac, j) => {
      baseTimesPercent(ac, `${p}/allowances_charges/${j}`, `Line ${i + 1}'s ${ac.kind} ${j + 1}`);
      if (ac.amount === undefined)
        missing(
          ac.kind === "charge" ? "ibt-141" : "ibt-136",
          `${p}/allowances_charges/${j}/amount`,
          "The line allowance or charge amount",
        );
    });
  });
  acs.forEach((ac, i) => {
    const p = `/allowances_charges/${i}`;
    const code = categoryCode(ac.tax);
    if (
      code !== undefined &&
      !["O", "Z", "E", "G"].includes(code) &&
      ac.tax?.percent === undefined
    ) {
      // aligned-ibrp-s-06-aunz (allowance) or -07-aunz (charge).
      missing(
        ac.kind === "charge" ? "ibt-103" : "ibt-096",
        `${p}/tax/percent`,
        `Document ${ac.kind} ${i + 1}'s tax rate`,
        code === "S" ? `aligned-ibrp-s-${ac.kind === "charge" ? "07" : "06"}-aunz` : undefined,
      );
    }
    rateOf(ac.tax, p, ac.kind === "charge" ? "07" : "06", `Document ${ac.kind} ${i + 1}`);
  });

  // The output has its own tax total with a breakdown: one kept beside it
  // makes two, which aligned-ibrp-021 refuses.
  for (const pointer of keptBreakdowns(doc, isCreditNote ? "CreditNote" : "Invoice", keptRefused))
    refuse(
      "aligned-ibrp-021",
      "invalid_value",
      [pointer],
      "A second tax total with a tax breakdown, kept as received: PINT A-NZ allows one",
    );
  // PINT A-NZ allows category O only on its own (aligned-ibrp-o-11 to -14):
  // wherever an O row is written (for an O item or a printed O row), no row,
  // line, allowance or charge may be in another category. The categories
  // come from the codes, whatever the figures. A kept tax total with a GST
  // breakdown is refused before this, under `unmapped` (kept-fragments.ts).
  const oItems = [...lines, ...acs].some((x) => categoryCode(x.tax) === "O");
  const outOfScope = [
    ...lines.flatMap((line, i) => (categoryCode(line.tax) === "O" ? [`/lines/${i}/tax`] : [])),
    ...acs.flatMap((ac, i) =>
      categoryCode(ac.tax) === "O" ? [`/allowances_charges/${i}/tax`] : [],
    ),
    ...(doc.taxes ?? []).flatMap((row, k) =>
      categoryCode(row) === "O" && !oItems ? [`/taxes/${k}`] : [],
    ),
  ];
  if (outOfScope.length > 0) {
    const others = (list: readonly { tax?: ITax }[], at: string, keep: (i: number) => boolean) =>
      list.flatMap((x, i) => {
        const code = categoryCode(x.tax);
        return code !== undefined && code !== "O" && keep(i) ? [`${at}/${i}/tax`] : [];
      });
    const kindOf = (kind: AllowanceCharge["kind"]) => (i: number) => acs[i]?.kind === kind;
    const lineOthers = others(lines, "/lines", () => true);
    const allowanceOthers = others(acs, "/allowances_charges", kindOf("allowance"));
    const chargeOthers = others(acs, "/allowances_charges", kindOf("charge"));
    const rowOthers = (doc.taxes ?? []).flatMap((row, k) => {
      const code = categoryCode(row);
      return code !== undefined && code !== "O" ? [`/taxes/${k}`] : [];
    });
    const allOthers = [...rowOthers, ...lineOthers, ...allowanceOthers, ...chargeOthers];
    for (const [rule, found, what] of [
      ["o-11", allOthers, "tax breakdown rows in another category"],
      ["o-12", lineOthers, "lines in another category"],
      ["o-13", allowanceOthers, "allowances in another category"],
      ["o-14", chargeOthers, "charges in another category"],
    ] as const) {
      if (found.length === 0) continue;
      refuse(
        `aligned-ibrp-${rule}-aunz`,
        "invalid_value",
        [...outOfScope, ...found],
        `An item or tax breakdown row in category O (not subject to GST) can't be beside ${what}`,
      );
    }
  }

  // --- Each item's figures (issue #43) ----------------------------------------------
  // Each line and document allowance or charge gives its net or total, and
  // its GST or its code's percent; the rest follows. Every item is checked; only an item whose own
  // figures are all decimals is refused here, and the figures go on only
  // when all are.
  const malformed = new Set(
    refusals
      .filter((r) => r.reason === "not_a_decimal" || r.reason === "too_many_decimals")
      .flatMap((r) => {
        const m = /^(\/(?:lines|allowances_charges)\/\d+)\/(?:net|total|amount|tax\/amount)$/.exec(
          r.pointers[0] ?? "",
        );
        return m === null ? [] : [m[1]];
      }),
  );
  const itemRefusals: ItemRefusal[] = [];
  const itemDerived: DerivedTerm[] = [];
  const inputs: ItemInput[] = [
    ...lines.map(
      (line, i): ItemInput => ({
        kind: "line",
        at: `/lines/${i}`,
        label: `Line ${i + 1}`,
        net: line.net,
        gst: lineGst[i],
        total: line.total,
        tax: line.tax,
        ref: line.tax?.id,
        percentAt: `/lines/${i}/tax/percent`,
        netField: "net",
        terms: { net: "ibt-131", category: "ibt-151", rate: "ibt-152" },
        minor: gstMinor,
      }),
    ),
    ...acs.map((ac, i): ItemInput => {
      const kind = ac.kind === "charge" ? "charge" : "allowance";
      return {
        kind,
        at: `/allowances_charges/${i}`,
        label: `Document ${kind} ${i + 1}`,
        net: ac.amount,
        gst: acGst[i],
        total: ac.total,
        tax: ac.tax,
        ref: ac.tax?.id,
        percentAt: `/allowances_charges/${i}/tax/percent`,
        netField: "amount",
        minor: gstMinor,
        terms:
          kind === "charge"
            ? { net: "ibt-099", category: "ibt-102", rate: "ibt-103" }
            : { net: "ibt-092", category: "ibt-095", rate: "ibt-096" },
      };
    }),
  ];
  const resolvedItems = inputs.map((input) => resolveItem(input, itemRefusals, itemDerived));
  for (const r of itemRefusals) {
    const at = /^\/(?:lines|allowances_charges)\/\d+/.exec(r.pointers[0] ?? "")?.[0];
    if (at === undefined || !malformed.has(at)) refuse(r.rule, r.reason, r.pointers, r.message);
  }
  const items = decimalsOk ? resolvedItems : [];
  // A percent an item's figure comes from is its code's.
  if (decimalsOk)
    for (const term of itemDerived)
      derive(term.from === undefined ? term : { ...term, from: term.from.map(external) });
  const allItems =
    lines.length > 0 &&
    items.length === lines.length + acs.length &&
    items.every((item): item is Item => item !== undefined);
  const printed: Partial<Totals> = doc.totals ?? {};
  const t: Partial<Totals> = { ...printed };
  const printedRows: IRow[] = doc.taxes ?? [];
  // A document allowance or charge given by its total and GST is written with its net.
  acs = acs.map((ac, i) => {
    const net = items[lines.length + i]?.net;
    return ac.amount !== undefined || net === undefined ? ac : { ...ac, amount: format(net) };
  });
  acs.forEach((ac, i) => {
    baseTimesPercent(ac, `/allowances_charges/${i}`, `Document ${ac.kind} ${i + 1}`);
  });
  const lineNets: (Decimal | undefined)[] = lines.map((_, i) => items[i]?.net);
  const allNets =
    lines.length > 0 && decimalsOk && lineNets.every((d): d is Decimal => d !== undefined);
  const groups = allItems ? groupsOf(items as Item[]) : [];
  // Each code's items: a printed row is its code's.
  const codeGroups = allItems ? codeGroupsOf(items as Item[]) : [];
  const percentOf = (g: RateGroup) => (g.rate === undefined ? "" : ` at ${format(g.rate)}%`);
  // The given entries a group's figures come from: its items.
  const itemsAt = (g: RateGroup) => g.items.map((item) => item.at);

  // --- Tax breakdown ----------------------------------------------------
  // A printed row is its code's: its base is the code's items' nets,
  // exactly, and its GST within a minor unit an item of their GST. A code
  // with no printed row gets one, after the printed ones: the nets' sum, and
  // its GST that × its rate. UBL has one row a category and rate, so the rows
  // of one (a ledger's expense and capital codes, say) are written as one,
  // at the first, their exact sum.
  // Every printed row of a rate: one a code, or more. By the rate's key, so
  // a rate's rows are found without reading every row.
  const printedByKey = new Map<string, number[]>();
  printedRows.forEach((row, k) => {
    const code = categoryCode(row);
    if (code === undefined) return;
    const key = groupKey(code, code === "O" ? undefined : (dec(row.percent) ?? ZERO));
    entryOf(printedByKey, key).push(k);
  });
  const rowsOfGroup = (g: RateGroup) => printedByKey.get(groupKey(g.code, g.rate)) ?? [];
  // A breakdown printed in the GST tax total with rows in another scheme
  // only, kept as received: it was printed, so no GST row is added, and the
  // categories with no row are refused (-01, below).
  const keptRowCategories = (doc.ext?.["org.peppol"]?.unmapped ?? []).flatMap((fragment) => {
    if (
      typeof fragment?.path !== "string" ||
      typeof fragment.xml !== "string" ||
      !new RegExp(`^/${keptRoot}/cac:TaxTotal\\[1\\]/cac:TaxSubtotal\\[\\d+\\]$`).test(
        keptPath(fragment.path),
      )
    )
      return [];
    try {
      const [category] = childrenNamed(parseXml(fragment.xml), NS.cac, "TaxCategory");
      return [category === undefined ? "" : categoryIdOf(category)];
    } catch {
      return [""];
    }
  });
  // (Not in the pass for the kept fragments' findings, which leaves the
  // refused rows out: there the rows are added, as before.)
  const keptRowsOnly = !keptOnly && printedRows.length === 0 && keptRowCategories.length > 0;
  const printedIds = new Set(printedRows.map((row) => row.id));
  const addedRows = keptRowsOnly ? [] : codeGroups.filter((g) => !printedIds.has(g.ref));
  // Beside a printed row whose code can't be read, which codes have none isn't known.
  const rowCodesKnown = printedRows.every((row) => row.id !== undefined);
  // A rate's rows, printed and added, by their index in the rows written.
  const addedByKey = new Map<string, number[]>();
  for (const [j, a] of addedRows.entries())
    entryOf(addedByKey, groupKey(a.code, a.rate)).push(printedRows.length + j);
  const rowsInGroup = (g: RateGroup) => [
    ...rowsOfGroup(g),
    ...(addedByKey.get(groupKey(g.code, g.rate)) ?? []),
  ];
  const addedAt = (k: number) => addedRows[k - printedRows.length];
  const idOf = (k: number) => (k < printedRows.length ? printedRows[k]?.id : addedAt(k)?.ref);
  // Two rows for one code aren't merged: they are refused (ibt-118, or -01).
  const mergedInto = new Map<number, number>();
  const mergedRows = new Map<number, number[]>();
  for (const g of groups) {
    const ks = rowsInGroup(g);
    const ids = ks.map(idOf);
    if (ks.length < 2 || ids.some((id) => id === undefined) || new Set(ids).size < ids.length)
      continue;
    mergedRows.set(ks[0] as number, ks);
    for (const k of ks.slice(1)) mergedInto.set(k, ks[0] as number);
  }
  const mergedRow = (first: number): IRow => {
    const ks = mergedRows.get(first) as number[];
    const figure = (key: "base" | "amount") => {
      const ds = ks.map((k) => dec((taxes[k] as IRow)[key]));
      return ds.every((d): d is Decimal => d !== undefined) ? format(sum(ds)) : undefined;
    };
    return { ...(taxes[first] as IRow), base: figure("base"), amount: figure("amount") };
  };
  // A row as written: a merged one's sums, or none for a row merged into another.
  const writtenRow = (row: IRow, k: number): IRow | undefined =>
    mergedInto.has(k) ? undefined : mergedRows.has(k) ? { ...row, ...pick(mergedRow(k)) } : row;
  const pick = (row: IRow) => ({ base: row.base, amount: row.amount });
  // A pointer at a merged row is at each row merged into it: a printed one,
  // or the items an added one comes from.
  const atRows = (ks: number[], rest: string) =>
    ks.flatMap((k) =>
      k < printedRows.length ? [`/taxes/${k}${rest}`] : itemsAt(addedAt(k) as RateGroup),
    );
  const atMerged = (pointers: string[]) =>
    pointers.flatMap((p) => {
      const m = /^\/taxes\/(\d+)(\/.*)?$/.exec(p);
      const ks = m === null ? undefined : mergedRows.get(Number(m[1]));
      return ks === undefined ? [p] : atRows(ks, (m as RegExpExecArray)[2] ?? "");
    });
  // A missing row's GST: its base × its rate, rounded half away from zero to
  // the currency's decimals; 0 in Z, E, G and O.
  const rowGst = (g: RateGroup): Decimal =>
    ["Z", "E", "G", "O"].includes(g.code) || g.rate === undefined
      ? { units: 0n, scale: gstMinor }
      : round(divide(multiply(g.base, g.rate), HUNDRED, gstMinor + 10), gstMinor);
  // A rate's items' GST may differ from its row's by at most one minor unit
  // an item, at the decimals the GST is given with (gstMinor): 0.01 in AUD,
  // 0.001 in BHD at 1.1.4, 1 in JPY given in whole yen. The allowance is for
  // each item's rounding.
  const unit = format({ units: 1n, scale: gstMinor });
  const gstSlack = (n: number): Decimal => ({ units: BigInt(n), scale: gstMinor });
  // Each printed row is its own code's items' sums. In a rate with rows for
  // more than one code, printed or added, no PINT rule tests that, as the
  // UBL has only their sum: it is checked here, and where one fails, what
  // reads that row (the GST total less the printed rows, and the rate's row
  // as written) isn't checked beside it.
  // Nor, beside a code whose percent isn't a decimal, which codes are one rate.
  const percentsRead = !refusals.some((r) =>
    r.pointers.some((p) => /^\/tax_codes(\/\d+(\/percent)?)?$/.test(p)),
  );
  const rowsReadable =
    absentRows.size === 0 &&
    percentsRead &&
    printedRows.every(
      (row) =>
        categoryCode(row) !== undefined &&
        (categoryCode(row) !== "S" || dec(row.percent) !== undefined),
    );
  const ownChecked = new Set<RateGroup>();
  const ownRefusals: { group: RateGroup; refusal: RefusalEntry }[] = [];
  if (rowsReadable)
    for (const g of groups) {
      const ks = rowsOfGroup(g);
      if (
        ks.length === 0 ||
        (!mergedRows.has(ks[0] as number) && rowsInGroup(g).length === ks.length)
      )
        continue;
      ownChecked.add(g);
      // The group's items by code, in order: each row's are its code's.
      const byRef = new Map<unknown, Item[]>();
      for (const item of g.items) entryOf(byRef, item.ref).push(item);
      for (const k of ks) {
        const row = printedRows[k] as IRow;
        const mine = byRef.get(row.id) ?? [];
        const signed = (d: Decimal, item: Item) => ({
          units: d.units * item.sign,
          scale: d.scale,
        });
        for (const [key, expected, ibt, of, verb] of [
          ["base", sum(mine.map((i) => signed(i.net, i))), "ibt-116", "taxable amount", "sum"],
          ["amount", sum(mine.map((i) => signed(i.gst, i))), "ibt-117", "GST", "sums"],
        ] as const) {
          const given = dec(row[key]);
          if (given === undefined) continue;
          if (
            key === "base"
              ? compare(given, expected) === 0
              : within(given, expected, gstSlack(mine.length))
          )
            continue;
          if (key === "base" && keptDocCategories.has(g.code)) continue;
          ownRefusals.push({
            group: g,
            refusal: {
              rule: ibt,
              reason: "arithmetic",
              kind: "invoice_invalid",
              pointers: [`/taxes/${k}/${key}`, ...mine.map((item) => item.at)],
              message: `Tax breakdown ${k + 1}'s ${of} is ${row[key]}; the ${key === "base" ? "nets" : "GST"} of the items at tax code ${row.id}, less allowances and plus charges, ${verb} to ${format(expected)}${key === "base" ? "" : `, more than ${unit} an item away (${mine.length} ${mine.length === 1 ? "item" : "items"})`}`,
            },
          });
        }
      }
    }
  const ownFailed = new Set(ownRefusals.map((o) => o.group));
  // The rows, printed and added, of a rate one of whose printed rows is off
  // its own code's items. Made on first use.
  let ownFailedRowSet: Set<number> | undefined;
  const ownFailedRows = () => {
    ownFailedRowSet ??= new Set([...ownFailed].flatMap(rowsInGroup));
    return ownFailedRowSet;
  };
  // When one code with a rate above 0 has no printed row, its row's GST is
  // the GST total less the other rows' (printed, or 0.00 for the zero
  // categories), when that is within a minor unit an item (its lines,
  // allowances and charges) of base × rate; otherwise it is refused there.
  // Two such codes, even at one rate, would need it split: each is base × rate.
  const printedTax = dec(printed.tax);
  const printedGst = printedRows.map((row) => dec(row.amount));
  const taxed = addedRows.filter(
    (g) => !["Z", "E", "G", "O"].includes(g.code) && g.rate !== undefined && g.rate.units !== 0n,
  );
  const sole =
    taxed.length === 1 &&
    printedTax !== undefined &&
    absentRows.size === 0 &&
    rowCodesKnown &&
    printedGst.every((d) => d !== undefined)
      ? (taxed[0] as RateGroup)
      : undefined;
  const soleGst =
    sole === undefined ? undefined : subtract(printedTax as Decimal, sum(printedGst as Decimal[]));
  const soleFits =
    sole !== undefined && within(soleGst as Decimal, rowGst(sole), gstSlack(sole.items.length));
  const rowFor = (g: RateGroup): IRow => {
    const tax = g.items[0]?.tax as ResolvedTax;
    // The base is the nets' sum, exact: each net has its currency's decimals at most.
    const row: IRow = { ...tax, id: g.ref, base: format(g.base) };
    if (g.code === "O") delete row.percent;
    row.amount = format(g === sole && soleFits ? (soleGst as Decimal) : rowGst(g));
    return row;
  };
  const otherRows = printedRows.map((_, k) => `/taxes/${k}/amount`);
  if (sole !== undefined && !soleFits && ownFailed.size === 0)
    refuse(
      "ibt-117",
      "arithmetic",
      ["/totals/tax", ...otherRows, ...itemsAt(sole)],
      `The GST total is ${printed.tax}${printedRows.length === 0 ? "" : `, ${format(soleGst as Decimal)} less the printed rows`}, and tax code ${sole.ref} the only one with GST and no printed row: its taxable amount ${format(sole.base)} × ${format(sole.rate as Decimal)}% is ${format(rowGst(sole))}, more than ${unit} an item away (${sole.items.length} ${sole.items.length === 1 ? "item" : "items"})`,
    );
  // Z, E and G rows have a rate of 0 when their code gives none, as their
  // items do: PINT A-NZ requires a row's rate (aligned-ibrp-048-aunz).
  const taxes: IRow[] = [...printedRows, ...addedRows.map(rowFor)].map((row, k) => {
    const code = categoryCode(row);
    if (!["Z", "E", "G"].includes(code ?? "") || row.percent !== undefined) return row;
    derive({
      ibt: "ibt-119",
      value: "0",
      reason: `Category ${code}: a rate of 0`,
      pointer: `/taxes/${k}/percent`,
    });
    return { ...row, percent: "0" };
  });
  addedRows.forEach((g, j) => {
    const k = printedRows.length + j;
    // An added row's category and rate are its first item's code's.
    const code = codeIndex.get(g.ref);
    if (code !== undefined) codeOf.set(`/taxes/${k}`, code);
    derive({
      ibt: "ibt-118",
      value: g.ref,
      reason: `A code with no printed row: its items' code${percentOf(g)}`,
      pointer: `/taxes/${k}/code`,
    });
    derive({
      ibt: "ibt-116",
      value: taxes[k]?.base as string,
      reason: `A code with no printed row: Σ the nets of its items${percentOf(g)}, less allowances and plus charges`,
      pointer: `/taxes/${k}/base`,
    });
    derive(
      g === sole && soleFits
        ? {
            ibt: "ibt-117",
            value: taxes[k]?.amount as string,
            reason: `The only code with GST and no printed row: the GST total${printedRows.length === 0 ? "" : " less the printed rows"}, within ${unit} an item of its taxable amount × its rate${percentOf(g)}`,
            pointer: `/taxes/${k}/amount`,
            from: ["/totals/tax", ...otherRows],
          }
        : {
            ibt: "ibt-117",
            value: taxes[k]?.amount as string,
            reason: `A code with no printed row: its taxable amount × its rate${percentOf(g)}, rounded half away from zero to ${gstMinor} decimals`,
            pointer: `/taxes/${k}/amount`,
          },
    );
  });
  for (const [first, ks] of mergedRows) {
    const ids = ks.map(idOf).join(", ");
    const row = mergedRow(first);
    if (row.base !== undefined)
      derive({
        ibt: "ibt-116",
        value: row.base,
        reason: `Tax codes ${ids} are one rate: one row, the sum of their rows' taxable amounts`,
        pointer: `/taxes/${first}/base`,
        from: ks.map((k) => `/taxes/${k}/base`),
      });
    if (row.amount !== undefined)
      derive({
        ibt: "ibt-117",
        value: row.amount,
        reason: `Tax codes ${ids} are one rate: one row, the sum of their rows' GST`,
        pointer: `/taxes/${first}/amount`,
        from: ks.map((k) => `/taxes/${k}/amount`),
      });
  }
  // An added row's GST is within a minor unit an item of its items' GST, unless
  // one of them is refused already.
  const itemRefused = new Set(
    itemRefusals.map((r) => /^\/(?:lines|allowances_charges)\/\d+/.exec(r.pointers[0] ?? "")?.[0]),
  );
  addedRows.forEach((g, j) => {
    const k = printedRows.length + j;
    const rowGst = dec(taxes[k]?.amount) as Decimal;
    if (
      !rowCodesKnown ||
      g.items.some((item) => itemRefused.has(item.at)) ||
      (g === sole && !soleFits)
    )
      return;
    if (within(g.gst, rowGst, gstSlack(g.items.length))) return;
    refuse(
      "ibt-117",
      "arithmetic",
      itemsAt(g),
      `The tax breakdown row added for tax code ${g.ref}${percentOf(g)}: its GST is ${format(rowGst)}, ${g !== sole ? "its taxable amount × its rate" : printedRows.length === 0 ? "the GST total" : "the GST total less the printed rows"}; the GST of its items, less allowances and plus charges, sums to ${format(g.gst)}, more than ${unit} an item away (${g.items.length} ${g.items.length === 1 ? "item" : "items"})`,
    );
  });
  // A rate's printed rows, together, are its items' sums: their bases and
  // their GST. Each that isn't is refused once the PINT row rules have run,
  // and only where none of them fires (-08 for a base; 051 or -09 for GST).
  // Beside a row that can't be read, or whose code can't be used, which rate
  // it is isn't known.
  const rowSums: {
    rows: number[];
    part: "base" | "gst";
    refusal: RefusalEntry;
    group: RateGroup;
  }[] = [];
  if (rowsReadable)
    for (const g of groups) {
      const ks = rowsOfGroup(g);
      if (ks.length === 0) continue;
      // A rate with rows for more than one code: each printed row is checked
      // against its own code's items, above.
      if (ownChecked.has(g)) {
        for (const o of ownRefusals) if (o.group === g) refusals.push(o.refusal);
        continue;
      }
      const which = ks.length === 1 ? `Tax breakdown ${(ks[0] as number) + 1}'s` : "The rows'";
      for (const [part, key, expected, ibt, of] of [
        ["base", "base", g.base, "ibt-116", "taxable amount"],
        ["gst", "amount", g.gst, "ibt-117", "GST"],
      ] as const) {
        if (part === "base" && keptDocCategories.has(g.code)) continue;
        const figures = ks.map((k) => dec((printedRows[k] as IRow)[key]));
        if (!figures.every((d): d is Decimal => d !== undefined)) continue;
        const printed = sum(figures);
        if (
          part === "base"
            ? compare(printed, expected) === 0
            : within(printed, expected, gstSlack(g.items.length))
        )
          continue;
        rowSums.push({
          rows: ks,
          part,
          group: g,
          refusal: {
            rule: ibt,
            reason: "arithmetic",
            kind: "invoice_invalid",
            pointers: [...ks.map((k) => `/taxes/${k}/${key}`), ...itemsAt(g)],
            message: `${which} ${ks.length === 1 ? of : part === "base" ? "taxable amounts" : "GST"} ${ks.length === 1 ? "is" : part === "base" ? "sum to" : "sums to"} ${format(printed)}; the ${part === "base" ? "nets" : "GST"} of the items${percentOf(g)}, less allowances and plus charges, ${part === "base" ? "sum" : "sums"} to ${format(expected)}${part === "base" ? "" : `, more than ${unit} an item away (${g.items.length} ${g.items.length === 1 ? "item" : "items"})`}`,
          },
        });
      }
    }
  // Two standard-rated rows for one code: PINT allows them, but the code's
  // GST is then printed twice. Z, E, G and O are one row a category (-01).
  // Each id's first row (an id that isn't itself, NaN, is no row's).
  const firstRowOf = new Map<unknown, number>();
  printedRows.forEach((row, k) => {
    const nan = typeof row.id === "number" && Number.isNaN(row.id);
    if (row.id !== undefined && !nan && !firstRowOf.has(row.id)) firstRowOf.set(row.id, k);
  });
  printedRows.forEach((row, k) => {
    const first = firstRowOf.get(row.id) ?? -1;
    if (first < 0 || first === k || categoryCode(row) !== "S") return;
    refuse(
      "ibt-118",
      "invalid_value",
      [`/taxes/${k}/code`, `/taxes/${first}/code`],
      `Tax breakdown ${k + 1} is for tax code ${row.id}, as tax breakdown ${first + 1} is: give each code one row`,
    );
  });
  printedRows.forEach((row, i) => {
    const rowCode = categoryCode(row);
    // A row whose code is refused, or that has none, is refused already.
    if (rowCode === undefined) return;
    // An O row has no rate: 0 is left out. Z, E and G rows have a rate of 0.
    // Any other rate contradicts the category, whether or not PINT tests it.
    const zeroRate = ["O", "Z", "E", "G"].includes(rowCode) ? dec(row.percent) : undefined;
    if (rowCode === "O" && zeroRate !== undefined && zeroRate.units === 0n)
      derive({
        ibt: "ibt-119",
        value: "",
        reason: "Category O: a rate of 0 is left out, as PINT A-NZ gives O no rate",
        pointer: `/taxes/${i}/percent`,
      });
    else if (zeroRate !== undefined && zeroRate.units !== 0n)
      refuse(
        "ibt-119",
        "invalid_value",
        [`/taxes/${i}/percent`],
        rowCode === "O"
          ? `Tax breakdown ${i + 1} is in category O (not subject to GST), which has no rate; its rate is ${row.percent}%`
          : `Tax breakdown ${i + 1} is in category ${rowCode}, whose rate is 0; its rate is ${row.percent}%`,
      );
    if (rowCode !== "O" && !["Z", "E", "G"].includes(rowCode) && row.percent === undefined)
      missing(
        "ibt-119",
        `/taxes/${i}/percent`,
        `Tax breakdown ${i + 1}'s rate`,
        "aligned-ibrp-048-aunz",
      );
    if (row.base === undefined)
      missing("ibt-116", `/taxes/${i}/base`, "The category taxable amount");
    if (row.amount === undefined)
      missing("ibt-117", `/taxes/${i}/amount`, "The category tax amount");
  });
  // A standard-rated code with no percent, used by an item and no printed
  // row: the row added for its items would have no rate either, and fail
  // aligned-ibrp-048-aunz beside the item's -05, -06 or -07.
  {
    const printedCodes = new Set(printedRows.map((row) => row.id));
    const flagged = new Set<number>();
    for (const [at, k] of codeOf) {
      if (!/^\/(lines|allowances_charges)\/\d+\/tax$/.test(at) || flagged.has(k)) continue;
      const c = taxCodes[k];
      const tax = c === undefined ? undefined : usable.get(c.id);
      if (tax === undefined || categoryCode(tax) !== "S" || tax.percent !== undefined) continue;
      if (printedCodes.has(c?.id)) continue;
      flagged.add(k);
      missing(
        "ibt-119",
        `/tax_codes/${k}/percent`,
        `The rate of the tax breakdown row for tax code ${c?.id}`,
        "aligned-ibrp-048-aunz",
      );
    }
  }
  // Each category's rows: at least one for S, exactly one for Z, E, G and O
  // (aligned-ibrp-s-01-aunz and the z-, e-, g- and o-01 rules). A category
  // with items has a row, printed or added, so only a printed row too many,
  // or an S row with no S item, is refused. The categories come from the
  // codes, whatever the figures.
  {
    const itemCodes = new Set(
      [...lines, ...acs].map((x) => categoryCode(x.tax)).filter((c) => c !== undefined),
    );
    // With only kept rows, a category in use with none of its own, in any
    // scheme (as the rules count them), fires its -01.
    if (keptRowsOnly)
      for (const code of itemCodes) {
        if (keptRowCategories.includes(code as string)) continue;
        const at = [
          ...lines.flatMap((x, i) => (categoryCode(x.tax) === code ? [`/lines/${i}/tax`] : [])),
          ...acs.flatMap((x, i) =>
            categoryCode(x.tax) === code ? [`/allowances_charges/${i}/tax`] : [],
          ),
        ];
        refuse(
          `aligned-ibrp-${(code as string).toLowerCase()}-01-aunz`,
          "missing_term",
          at,
          `The tax breakdown has no row in category ${code}, which ${at.length === 1 ? "an item is" : "items are"} in: it holds only rows in another tax scheme, kept as received`,
        );
      }
    const codes = new Set(
      [...printedRows.map((row) => categoryCode(row)), ...itemCodes].filter(
        (c): c is string => c !== undefined,
      ),
    );
    const rowsOfCode = new Map<string, number[]>();
    printedRows.forEach((row, k) => {
      const code = categoryCode(row);
      if (code !== undefined) entryOf(rowsOfCode, code).push(k);
    });
    const groupCodes = new Set(groups.map((g) => g.code));
    for (const code of codes) {
      const rows = rowsOfCode.get(code) ?? [];
      // Rows for distinct codes of a category its items use are one rate,
      // merged into one row, whether or not their figures can be read. Rows
      // for a category no item uses aren't merged: there is no rate to merge
      // them into, so they are written as given, and -01 fires.
      const ids = rows.map((k) => printedRows[k]?.id);
      const used = allItems ? groupCodes.has(code) : itemCodes.has(code);
      const merged =
        used && ids.every((id) => id !== undefined) && new Set(ids).size === ids.length;
      if (code === "S" && !itemCodes.has("S")) {
        refuse(
          "aligned-ibrp-s-01-aunz",
          "invalid_value",
          rows.map((k) => `/taxes/${k}`),
          "The tax breakdown has a row in category S, which no item is in",
        );
        continue;
      }
      if (code === "S" || rows.length <= 1 || merged) continue;
      refuse(
        `aligned-ibrp-${code.toLowerCase()}-01-aunz`,
        "invalid_value",
        rows.map((k) => `/taxes/${k}`),
        `The tax breakdown has ${rows.length} rows in category ${code}, which PINT A-NZ allows one of`,
      );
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
    // A base quantity given that can't be read, or at zero or below (each
    // refused at it already), leaves the line's price and net unchecked: no
    // price is worked out from it, and none is read as if it were absent.
    const givenBase = line.base_quantity === undefined ? undefined : dec(line.base_quantity.value);
    const baseUnread =
      keptBaseLines.has(i) ||
      (line.base_quantity !== undefined && (givenBase === undefined || givenBase.units <= 0n));
    // The base quantity written: the line's, or one kept as received.
    const baseValue = line.base_quantity?.value ?? keptBase.get(i);
    if (net !== undefined && decimalsOk && !baseUnread) {
      const lacs = line.allowances_charges ?? [];
      // ibt-131 = ibt-129 × ibt-146 − allowances + charges, so the price covers the gross.
      const gross = subtract(add(net, sumOfKind(lacs, "allowance")), sumOfKind(lacs, "charge"));
      const qtyD = dec(qty);
      if (qty === undefined && price === undefined) {
        qty = gross.units < 0n ? "-1" : "1";
        // Per the base quantity written, given or kept.
        const exact = priceFor(abs(gross), ONE, dec(baseValue) ?? ONE);
        price = exact === undefined ? undefined : format(exact);
        derive({
          ibt: "ibt-129",
          value: qty,
          reason: "Amount-only line: quantity 1",
          pointer: `${p}/quantity`,
        });
        if (price === undefined)
          refuse(
            "ibt-146",
            "missing_term",
            [`${p}/unit_price`],
            `Line ${i + 1} has no price, and its net × its base quantity isn't exact in ${PRICE_DECIMALS} decimals: give the price`,
          );
        else
          derive({
            ibt: "ibt-146",
            value: price,
            reason: "Amount-only line: the price is the net",
            pointer: `${p}/unit_price`,
          });
      } else if (qty === undefined) {
        // A price with no quantity: 1, or −1 for a negative net. The
        // price is as given; aligned-ibrp-053 judges the line.
        qty = net.units < 0n ? "-1" : "1";
        derive({
          ibt: "ibt-129",
          value: qty,
          reason: net.units < 0n ? "No quantity: −1, for a negative net" : "No quantity: 1",
          pointer: `${p}/quantity`,
        });
      } else if (qtyD !== undefined && price === undefined) {
        if (qtyD.units === 0n) {
          if (gross.units !== 0n) {
            refuse(
              "ibt-129",
              "invalid_value",
              [`${p}/quantity`],
              `Line ${i + 1} has a zero quantity and a net`,
            );
          } else if (price === undefined) {
            price = "0.00";
            derive({
              ibt: "ibt-146",
              value: price,
              reason: "No price, a quantity of 0 and a net of 0: a price of 0",
              pointer: `${p}/unit_price`,
            });
          }
        } else {
          const exact = priceFor(gross, qtyD, dec(baseValue) ?? ONE);
          if (exact === undefined)
            refuse(
              "ibt-146",
              "missing_term",
              [`${p}/unit_price`],
              `Line ${i + 1} has no price, and its net${line.allowances_charges === undefined ? "" : " before allowances and charges"}, ${format(gross)}, ÷ its quantity ${qty}${line.base_quantity === undefined ? "" : ` × its base quantity ${line.base_quantity.value}`} isn't exact in ${PRICE_DECIMALS} decimals: give the price`,
            );
          price = exact === undefined ? undefined : format(exact);
        }
        if (price !== undefined && line.unit_price === undefined && qtyD.units !== 0n) {
          derive({
            ibt: "ibt-146",
            value: price,
            reason:
              "No price: the net ÷ the quantity" +
              (line.base_quantity === undefined ? "" : " × the base quantity"),
            pointer: `${p}/unit_price`,
          });
        }
      }
      // PINT A-NZ refuses a negative price (ibr-027): a given one at the
      // price, one worked out from the net and a given quantity at those.
      // A given quantity is never rewritten.
      const priceD = dec(price);
      if (priceD !== undefined && priceD.units < 0n) {
        if (line.unit_price !== undefined)
          refuse(
            "ibr-027",
            "invalid_value",
            [`${p}/unit_price`],
            `Line ${i + 1}'s price ${line.unit_price} (ibt-146) is negative: PINT A-NZ refuses that; a negative line takes a negative quantity`,
          );
        else
          refuse(
            "ibr-027",
            "invalid_value",
            [
              ...(line.net === undefined ? [`${p}/total`, `${p}/tax/amount`] : [`${p}/net`]),
              `${p}/quantity`,
            ],
            `Line ${i + 1}'s net ${format(net)} ÷ its quantity ${qty} gives a negative price (ibt-146), which PINT A-NZ refuses: a negative line takes a negative quantity`,
          );
      }
    }
    lineQty.push(qty);
    linePrice.push(price);
    const [qtyD, priceD, baseD] = [dec(qty), dec(price), dec(baseValue)];
    // Checked on every line, an amount-only one's worked-out figures too.
    if (
      net !== undefined &&
      decimalsOk &&
      qtyD !== undefined &&
      priceD !== undefined &&
      !baseUnread &&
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
          // A net not given is the figures it was worked out from.
          [
            ...(line.net === undefined ? [`${p}/total`, `${p}/tax/amount`] : [`${p}/net`]),
            `${p}/quantity`,
            `${p}/unit_price`,
          ],
          `Line ${i + 1}'s net is ${format(net)}; quantity × price${
            baseD === undefined ? "" : " ÷ base quantity"
          } + charges − allowances gives ${format(round(lineNetOf(terms), 2))}`,
        );
      }
    }
  });

  // --- Totals --------------------------------------------------
  // The GST-exclusive total, the GST and the total are given; the sums of the
  // lines, allowances and charges are added when absent, as their exact sums.
  // The rule that fires without it: ibr-013 and ibr-014; the GST total has
  // none. With no total and no amount due, the UBL has no PayableAmount,
  // which its schema requires: the term.
  for (const [key, ibt, what, rule] of [
    ["net", "ibt-109", "The GST-exclusive total", "ibr-013"],
    ["tax", "ibt-110", "The GST total", "ibt-110"],
    [
      "total",
      "ibt-112",
      "The GST-inclusive total",
      printed.due === undefined ? "ibt-112" : "ibr-014",
    ],
  ] as const) {
    if (printed[key] === undefined) missing(ibt, `/totals/${key}`, what, rule);
  }
  let linesTotal = dec(t.lines);
  if (t.lines === undefined && allNets) {
    linesTotal = sum(lineNets as Decimal[]);
    t.lines = format(linesTotal);
    derive({ ibt: "ibt-106", value: t.lines, reason: "Σ line nets", pointer: "/totals/lines" });
  }
  for (const [kind, key, ibt] of [
    ["allowance", "allowances", "ibt-107"],
    ["charge", "charges", "ibt-108"],
  ] as const) {
    if (t[key] !== undefined || !acs.some((ac) => ac.kind === kind)) continue;
    const nets = acs.flatMap((ac, i) => (ac.kind === kind ? [items[lines.length + i]?.net] : []));
    if (!decimalsOk || !nets.every((d): d is Decimal => d !== undefined)) continue;
    t[key] = format(sum(nets));
    derive({ ibt, value: t[key], reason: `Σ document ${key}`, pointer: `/totals/${key}` });
  }
  // A printed amount due or paid amount is a given figure: never inferred
  // or rewritten, and a due that disagrees is refused (ibr-co-16).
  let dueText = t.due;
  const totalD = dec(t.total);
  if (dueText === undefined && totalD !== undefined && decimalsOk) {
    dueText = format(add(subtract(totalD, dec(t.paid) ?? ZERO), dec(t.rounding) ?? ZERO));
    derive({
      ibt: "ibt-115",
      value: dueText,
      reason: "Total − paid + rounding",
      pointer: "/totals/due",
    });
  }
  // A total that was added is replaced, in a refusal, by the figures it was added from.
  const printedAt = (pointers: readonly string[]): string[] => [
    ...new Set(
      pointers.map((pointer) => {
        const field = /^\/totals\/(lines|allowances|charges)$/.exec(pointer)?.[1];
        if (field === undefined || printed[field as "lines"] !== undefined) return pointer;
        return field === "lines" ? "/lines" : "/allowances_charges";
      }),
    ),
  ];
  // The rows are complete when each item's rate, from its code, has one:
  // printed, or added from items whose figures are all known.
  // (By groupKey, equal just when the category matches and, but for Z, E,
  // G and O, the rate.)
  const printedKeys = new Set(
    printedRows.flatMap((row) => {
      const rowCode = categoryCode(row);
      return rowCode === undefined ? [] : [groupKey(rowCode, dec(row.percent) ?? ZERO)];
    }),
  );
  const rowsComplete =
    allItems ||
    [...lines, ...acs].every((x) => {
      const code = categoryCode(x.tax);
      if (code === undefined) return false;
      const rate = code === "O" ? undefined : (dec(x.tax?.percent) ?? ZERO);
      return printedKeys.has(groupKey(code, rate));
    });
  // The rows each PINT row rule fired for: their base (-08) or GST (051, -09).
  const rowRuleFired = { base: new Set<number>(), gst: new Set<number>() };
  // Nor, with an item that can't be read, which rows were merged.
  const rowsUnknown =
    printedRows.length > 1 &&
    (!percentsRead ||
      !allItems ||
      printedRows.some(
        (row, k) =>
          absentRows.has(k) ||
          categoryCode(row) === undefined ||
          (categoryCode(row) === "S" && dec(row.percent) === undefined),
      ));
  // 1.1.3's ibr-co-14 doesn't run on a credit note (its rule names the tax
  // total "Taxtotal"): the library applies it anyway, as its own limit.
  const co14Note = isCreditNote && target === "pint-aunz@1.1.3" ? CO14_CREDIT_NOTE_113 : "";
  // Rows kept in the tax total GST's rows are written to: ibr-co-14 sums every
  // row in it, another scheme's included (observed).
  const keptRows = (doc.ext?.["org.peppol"]?.unmapped ?? []).flatMap((fragment, i) => {
    if (
      typeof fragment?.path !== "string" ||
      typeof fragment.xml !== "string" ||
      !new RegExp(`^/${keptRoot}/cac:TaxTotal\\[1\\]/cac:TaxSubtotal\\[\\d+\\]$`).test(
        keptPath(fragment.path),
      )
    )
      return [];
    try {
      const el = parseXml(fragment.xml);
      return el.ns === NS.cac && el.local === "TaxSubtotal"
        ? [{ amount: rowTaxAmount(el), pointer: `/ext/org.peppol/unmapped/${i}` }]
        : [];
    } catch {
      return [];
    }
  });
  if (decimalsOk) {
    const checked = {
      lines,
      allowances_charges: acs,
      // A row read as empty sums as none.
      taxes: taxes.map((row, k) =>
        absentRows.has(k) ? { amount: "0.00" } : (writtenRow(row, k) ?? { amount: "0.00" }),
      ),
      totals: { ...t, due: dueText },
    };
    // Exact, as the validator tests ibr-co-10 to -16: no 0.02 slack.
    const failures = checkArithmetic(
      checked,
      lineNets,
      linesTotal,
      ZERO,
      (tax) => tax as ResolvedTax | undefined,
    ) as ArithmeticFailure[];
    // The tax total beside kept rows: the GST rows plus theirs.
    const given = dec(t.tax);
    const rowAmounts = [
      ...checked.taxes.map((row) => dec(row.amount)),
      ...keptRows.map((row) =>
        row.amount === undefined ? undefined : (parseDecimal(xmlTrim(row.amount)) ?? undefined),
      ),
    ];
    if (
      keptRows.length > 0 &&
      given !== undefined &&
      rowsComplete &&
      !(sole !== undefined && !soleFits) &&
      ownFailed.size === 0 &&
      rowAmounts.every((a) => a !== undefined)
    ) {
      const sum = (rowAmounts as Decimal[]).reduce((a, b) => add(a, b), ZERO);
      if (compare(given, sum) !== 0)
        refuse(
          "ibr-co-14",
          "arithmetic",
          ["/totals/tax", "/taxes", ...keptRows.map((row) => row.pointer)],
          `The GST total is ${t.tax}; the rows in its tax total, the kept ones in another scheme included, sum to ${format(sum)}${co14Note}`,
        );
    }
    for (const f of failures) {
      // An allowance or charge with no amount is refused already, and the
      // sums that read it aren't known.
      if (
        /^(ibr-co-1[123]|aligned-ibrp-[szego]-08-aunz)$/.test(f.rule) &&
        acs.some((ac) => ac.amount === undefined)
      )
        continue;
      // Beside a printed row whose code can't be read, which rows are one
      // rate, and so merged, isn't known: no row rule is reported.
      if (rowsUnknown && /^aligned-ibrp-(051|[szego]-0[89])-aunz$/.test(f.rule)) continue;
      const eight = /^aligned-ibrp-([szego])-08-aunz$/.exec(f.rule);
      if (eight !== null && keptDocCategories.has((eight[1] as string).toUpperCase())) continue;
      const k = Number(/^\/taxes\/(\d+)\//.exec(f.pointers[0] ?? "")?.[1] ?? -1);
      // A rate's row as written, beside a printed row of it off its own code's
      // items: that is refused, and the sums of the row it is in follow from it.
      if (/^aligned-ibrp-(051|[szego]-0[89])-aunz$/.test(f.rule) && ownFailedRows().has(k))
        continue;
      if (/^aligned-ibrp-[szego]-08-aunz$/.test(f.rule)) rowRuleFired.base.add(k);
      if (/^aligned-ibrp-(051|[szego]-09)-aunz$/.test(f.rule)) rowRuleFired.gst.add(k);
      if (f.rule === "ibr-co-14") {
        // Beside kept rows, the rule sums them too (below).
        if (keptRows.length > 0) continue;
        // With an item's rate, from its code, in no row, the rows aren't all
        // known; a sole code's GST total too far off is refused already.
        if (!rowsComplete || (sole !== undefined && !soleFits) || ownFailed.size > 0) continue;
        refuse(
          f.rule,
          "arithmetic",
          [
            "/totals/tax",
            ...(printedRows.length > 0 ? ["/taxes"] : []),
            ...addedRows.flatMap(itemsAt),
          ],
          `${f.message}${co14Note}`,
        );
        continue;
      }
      // A row added for codes with none printed: the items it came from.
      // (A zero-rated code given a percent: its row's GST is 0.00.)
      const added = addedAt(k);
      if (k >= printedRows.length && added !== undefined) {
        refuse(
          f.rule,
          "arithmetic",
          atRows(mergedRows.get(k) ?? [k], ""),
          `The tax breakdown row${percentOf(added)} added from its items: ${f.message.replace(/^\/taxes\/\d+\/amount is /, "its GST is ").replace("the formula gives", "taxable amount × rate gives")}`,
        );
        continue;
      }
      refuse(
        f.rule,
        "arithmetic",
        /^ibr-co-1[0-6]$/.test(f.rule) ? printedAt(f.pointers) : atMerged(f.pointers),
        f.message,
      );
    }
  }
  // Whether a row's PINT rule may fire: it fired, or a figure it reads is
  // unknown. Its base: -08, against its items exactly (S within 1.00). Its
  // GST: 051 and -09, tested as the arithmetic check tests them.
  const mayFire = (k: number, part: "base" | "gst", g: RateGroup) => {
    const at = mergedInto.get(k) ?? k;
    if (rowRuleFired[part].has(at)) return true;
    const row = mergedRows.has(at) ? mergedRow(at) : (printedRows[at] as IRow);
    const [base, amount] = [dec(row.base), dec(row.amount)];
    if (base === undefined || (part === "gst" && amount === undefined)) return true;
    const slack = g.code === "S" ? ONE : ZERO;
    if (part === "base") {
      // s-08's branch for the other document type: within 1.00 of the
      // rate's document charges less allowances, when there are any.
      const acs = g.items.filter((item) => item.kind !== "line");
      const acsOnly = sum(
        acs.map((item) => ({ units: item.net.units * item.sign, scale: item.net.scale })),
      );
      const other = g.code === "S" && acs.length > 0 && within(base, acsOnly, ONE);
      return !(within(base, g.base, slack) || other);
    }
    return rowGstFailures(g.code, base, amount as Decimal, g.rate).length > 0;
  };
  for (const { rows, part, refusal, group } of rowSums)
    if (!rows.some((k) => mayFire(k, part, group))) refusals.push(refusal);

  // --- Codes, dates and reasons, as PINT A-NZ checks them -------------------------
  // A code is checked against the list the target uses, as the validator
  // reads it (outer XML whitespace aside), under the rule that fires. A date
  // the UBL schema can't read is refused at its term.
  {
    const offList = (rules: string[], pointer: string, what: string, code: string) => {
      for (const rule of rules)
        refuse(
          rule,
          "invalid_value",
          [pointer],
          `${what} ${JSON.stringify(code)} isn't on PINT A-NZ's list`,
        );
    };
    const check = (
      list: ReadonlySet<string>,
      code: string | undefined,
      rules: string[],
      pointer: string,
      what: string,
    ) => {
      if (typeof code === "string" && !list.has(xmlTrim(code)) && !refusedAt(pointer))
        offList(rules, pointer, what, code);
    };
    check(lists.currency, doc.currency, ["ibr-cl-04", "ibr-cl-03"], "/currency", "The currency");
    // The currency is written as given, so with spaces around it each amount's
    // currencyID has them too. 1.1.4 counts the tax totals in the document
    // currency with the code trimmed (ibr-sr-65), so none has it there.
    if (
      target !== "pint-aunz@1.1.3" &&
      typeof doc.currency === "string" &&
      doc.currency !== xmlTrim(doc.currency) &&
      !refusedAt("/currency")
    )
      refuse(
        "ibr-sr-65",
        "invalid_value",
        ["/currency"],
        `The currency ${JSON.stringify(doc.currency)} has spaces around it: PINT A-NZ 1.1.4 then finds no tax total in it`,
      );
    for (const [party, ptr] of [
      [doc.supplier, "/supplier"],
      [doc.buyer, "/buyer"],
    ] as const)
      check(
        lists.country,
        party?.address?.country,
        ["ibr-cl-14"],
        `${ptr}/address/country`,
        "The country",
      );
    check(
      lists.country,
      doc.delivery?.location?.address?.country,
      ["ibr-cl-14"],
      "/delivery/location/address/country",
      "The delivery country",
    );
    // The JSON form: a currency is three upper-case letters, a country two
    // (or 1A, Kosovo, as PINT A-NZ's list has it),
    // with nothing around them. One no rule above fires on, such as " AUD"
    // at 1.1.3, is refused at its term.
    for (const [value, pattern, term, pointer, what] of [
      [doc.currency, /^[A-Z]{3}$/, "ibt-005", "/currency", "The currency"],
      [
        doc.supplier?.address?.country,
        /^([A-Z]{2}|1A)$/,
        "ibt-040",
        "/supplier/address/country",
        "The seller country",
      ],
      [
        doc.buyer?.address?.country,
        /^([A-Z]{2}|1A)$/,
        "ibt-055",
        "/buyer/address/country",
        "The buyer country",
      ],
      [
        doc.delivery?.location?.address?.country,
        /^([A-Z]{2}|1A)$/,
        "ibt-080",
        "/delivery/location/address/country",
        "The delivery country",
      ],
    ] as const)
      if (typeof value === "string" && !pattern.test(value) && !refusedAt(pointer))
        refuse(
          term,
          "invalid_value",
          [pointer],
          `${what} ${JSON.stringify(value)} isn't ${term === "ibt-005" ? "three upper-case letters" : "two upper-case letters (or 1A)"}, with nothing around them`,
        );
    const reasons = (
      acs: readonly { kind?: string; reason?: string; reason_code?: string }[] | undefined,
      at: string,
      onLine: boolean,
    ) =>
      (acs ?? []).forEach((ac, i) => {
        const p = `${at}/${i}`;
        const charge = ac?.kind === "charge";
        check(
          charge ? lists.chargeReason : lists.allowanceReason,
          ac?.reason_code,
          [charge ? "ibr-cl-20" : "ibr-cl-19"],
          `${p}/reason_code`,
          `The ${charge ? "charge" : "allowance"} reason code`,
        );
        // An allowance or charge gives its reason, as text or a code.
        if (ac?.kind !== undefined && ac.reason === undefined && ac.reason_code === undefined) {
          const rules = onLine
            ? [charge ? "ibr-044" : "ibr-042"]
            : charge
              ? target === "pint-aunz@1.1.3"
                ? ["ibr-038", "ibr-044"]
                : ["ibr-038"]
              : ["ibr-033"];
          for (const rule of rules)
            refuse(
              rule,
              "missing_term",
              [`${p}/reason`],
              `The ${charge ? "charge" : "allowance"}'s reason (${
                onLine ? (charge ? "ibt-144" : "ibt-139") : charge ? "ibt-104" : "ibt-097"
              }) or reason code is missing`,
            );
        }
      });
    reasons(doc.allowances_charges, "/allowances_charges", false);
    (doc.lines ?? []).forEach((line, i) => {
      reasons(line.allowances_charges, `/lines/${i}/allowances_charges`, true);
      check(lists.unit, line.unit_code, ["ibr-cl-23"], `/lines/${i}/unit_code`, "The unit code");
    });
    check(
      lists.taxPoint,
      doc.period?.tax_point_code,
      ["aligned-ibrp-cl-02"],
      "/period/tax_point_code",
      "The tax point date code",
    );
    // The tax currency (ibt-006) and its tax total (ibt-111), written as
    // given: each rule PINT A-NZ tests them under, read as the validator
    // reads the document written. Nothing is converted or derived.
    {
      const code = given.tax_currency?.code;
      const amount = given.tax_currency?.amount;
      const amountOk = typeof amount === "string" && isDecimalString(amount);
      if (amount !== undefined && !amountOk)
        refuse(
          "decimal",
          "not_a_decimal",
          ["/tax_currency/amount"],
          `${shown(amount)} is not a decimal in the JSON form: an optional minus, digits with no leading zero, and an optional fraction`,
        );
      // A tax total with no breakdown is for a tax currency: with none, it
      // can't be written in one (aligned-ibrp-022).
      if (code === undefined && amount !== undefined && !refusedAt("/tax_currency/code"))
        refuse(
          "aligned-ibrp-022",
          "missing_term",
          ["/tax_currency/code"],
          "The tax currency (ibt-006) is missing: the tax total in it (ibt-111) has no currency",
        );
      if (typeof code === "string") {
        // Its code, and the tax total's currencyID, which is the code.
        check(
          lists.currency,
          code,
          amountOk ? ["ibr-cl-05", "ibr-cl-03"] : ["ibr-cl-05"],
          "/tax_currency/code",
          "The tax currency",
        );
        const spaced = (v: string) => xmlTrim(v.replace(/[ \t\r\n]+/g, " "));
        if (
          typeof doc.currency === "string" &&
          !refusedAt("/currency") &&
          spaced(code) === spaced(doc.currency)
        )
          refuse(
            "ibr-077",
            "invalid_value",
            ["/tax_currency/code"],
            `The tax currency ${JSON.stringify(code)} is the document's currency: give one only when the tax is accounted in another`,
          );
      }
      if (amountOk) {
        const allowed = currencyDecimals(typeof code === "string" ? code : undefined, target);
        if (scaleOf(amount) > allowed) {
          refuse(
            "aligned-ibrp-005",
            "too_many_decimals",
            ["/tax_currency/amount"],
            `${amount} has more than ${allowed} decimals; amounts are never rounded`,
          );
          // ibr-124 too, as for the tax total: not on a credit note at 1.1.3.
          if (!isCreditNote || target !== "pint-aunz@1.1.3")
            refuse(
              "ibr-124",
              "too_many_decimals",
              ["/tax_currency/amount"],
              `The tax total in the tax currency, ${amount}, has more than ${allowed} decimals`,
            );
        }
      }
      // The rules that read the tax totals too, on the document as written:
      // its own tax total and this one. A kept tax total, at the root or on a
      // line, is read beside them with the kept fragments (kept-checks.ts). A
      // bad currency, tax total or amount hides them.
      const keptTotal = keptTaxTotalGiven(given, isCreditNote ? "CreditNote" : "Invoice");
      const tax = doc.totals?.tax;
      if (
        typeof code === "string" &&
        (amount === undefined || amountOk) &&
        !keptTotal &&
        typeof doc.currency === "string" &&
        !refusedAt("/currency") &&
        typeof tax === "string" &&
        isDecimalString(tax)
      ) {
        const leaf = (local: string, value: string, currencyID?: string): XmlElement => ({
          kind: "element",
          ns: NS.cbc,
          local,
          attrs:
            currencyID === undefined ? [] : [{ ns: "", local: "currencyID", value: currencyID }],
          children: [{ kind: "text", value }],
        });
        const group = (local: string, children: XmlElement[]): XmlElement => ({
          kind: "element",
          ns: NS.cac,
          local,
          attrs: [],
          children,
        });
        const codeEl = leaf("TaxCurrencyCode", code);
        const own = group("TaxTotal", [
          leaf("TaxAmount", tax, doc.currency),
          group("TaxSubtotal", []),
        ]);
        const inTax =
          amount === undefined ? undefined : group("TaxTotal", [leaf("TaxAmount", amount, code)]);
        const written: XmlElement = {
          kind: "element",
          ns: isCreditNote ? NS.creditNote : NS.invoice,
          local: isCreditNote ? "CreditNote" : "Invoice",
          attrs: [],
          children: [
            leaf("DocumentCurrencyCode", doc.currency),
            codeEl,
            own,
            ...(inTax === undefined ? [] : [inTax]),
          ],
        };
        const named = new Map<XmlElement, string>([[codeEl, "/tax_currency/code"]]);
        if (inTax !== undefined) named.set(inTax, "/tax_currency/amount");
        for (const f of taxCurrencyFailures(written, target)) {
          const pointers = [...new Set(f.els.flatMap((el) => named.get(el) ?? []))];
          if (pointers.length > 0) refuse(f.rule, "invalid_value", pointers, f.message);
        }
      }
    }
    // xs:date, as the schema reads it: XML whitespace aside, a year (four
    // digits, not 0000, or more with no leading zero, and an optional minus),
    // a month and a day that exist, and an optional time zone.
    const isDate = (value: string) => {
      const m =
        /^(-?(?:[1-9]\d{4,}|\d{4}))-(\d{2})-(\d{2})(?:Z|[+-](?:0\d|1[0-3]):[0-5]\d|[+-]14:00)?$/.exec(
          xmlTrim(value),
        );
      if (m === null || /^-?0000$/.test(m[1] as string)) return false;
      const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
      const days = [
        31,
        y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0) ? 29 : 28,
        31,
        30,
        31,
        30,
        31,
        31,
        30,
        31,
        30,
        31,
      ];
      return mo >= 1 && mo <= 12 && d >= 1 && d <= (days[mo - 1] as number);
    };
    const dates: [string | undefined, string, string][] = [
      [doc.issue_date, "/issue_date", "ibt-002"],
      [doc.due_date, "/due_date", "ibt-009"],
      [doc.period?.start, "/period/start", "ibt-073"],
      [doc.period?.end, "/period/end", "ibt-074"],
      [doc.delivery?.date, "/delivery/date", "ibt-072"],
      ...(doc.preceding ?? []).map((pre, i): [string | undefined, string, string] => [
        pre?.issue_date,
        `/preceding/${i}/issue_date`,
        "ibt-026",
      ]),
      ...(doc.lines ?? []).flatMap((line, i): [string | undefined, string, string][] => [
        [line.period?.start, `/lines/${i}/period/start`, "ibt-134"],
        [line.period?.end, `/lines/${i}/period/end`, "ibt-135"],
      ]),
    ];
    for (const [value, pointer, ibt] of dates)
      if (typeof value !== "string" || refusedAt(pointer)) continue;
      else if (!isDate(value))
        refuse(
          ibt,
          "invalid_value",
          [pointer],
          `${JSON.stringify(value)} (${ibt}) isn't a date the UBL schema reads: give YYYY-MM-DD`,
        );
      // One the schema reads, PINT takes only as its ten characters (ibr-073):
      // no spaces around it, no time zone and a four-digit year.
      else if (!/^\d{4}-\d{2}-\d{2}$/.test(value))
        refuse(
          "ibr-073",
          "invalid_value",
          [pointer],
          `${JSON.stringify(value)} (${ibt}) is a date, but PINT A-NZ takes it only as YYYY-MM-DD: no spaces, no time zone`,
        );
    // A period ends on or after its start (ibr-029, a line's ibr-030), and a
    // line's lies within the document's (ibr-085, ibr-086). Dates that passed
    // above are YYYY-MM-DD, so they compare as text.
    const good = (value: unknown, pointer: string): value is string =>
      typeof value === "string" &&
      /^\d{4}-\d{2}-\d{2}$/.test(value) &&
      isDate(value) &&
      !refusedAt(pointer);
    const order = (start: unknown, end: unknown, at: string, rule: string, what: string) => {
      if (good(start, `${at}/start`) && good(end, `${at}/end`) && end < start)
        refuse(
          rule,
          "invalid_value",
          [`${at}/start`, `${at}/end`],
          `${what} ends (${end}) before it starts (${start})`,
        );
    };
    order(doc.period?.start, doc.period?.end, "/period", "ibr-029", "The invoicing period");
    (doc.lines ?? []).forEach((line, i) => {
      const at = `/lines/${i}/period`;
      order(line?.period?.start, line?.period?.end, at, "ibr-030", `Line ${i + 1}'s period`);
      const [start, end] = [line?.period?.start, line?.period?.end];
      if (
        good(start, `${at}/start`) &&
        good(doc.period?.start, "/period/start") &&
        start < doc.period.start
      )
        refuse(
          "ibr-085",
          "invalid_value",
          [`${at}/start`, "/period/start"],
          `Line ${i + 1}'s period starts (${start}) before the invoicing period (${doc.period.start})`,
        );
      if (good(end, `${at}/end`) && good(doc.period?.end, "/period/end") && end > doc.period.end)
        refuse(
          "ibr-086",
          "invalid_value",
          [`${at}/end`, "/period/end"],
          `Line ${i + 1}'s period ends (${end}) after the invoicing period (${doc.period.end})`,
        );
    });
  }

  // --- Electronic addresses, legal ids and countries -------
  // An ABN or NZBN given as an address or identifier is written as given:
  // one that isn't its digits (outer spaces aside, which the rules trim), or
  // isn't valid, is refused under the rule that fires, ibr-120 (ABN) or
  // ibr-068 (an NZBN, written as a GLN). Only
  // what the library builds from them is normalised. A tax id is the GST
  // registration: an NZBN there is refused.
  const partyIds = [
    [
      doc.supplier,
      "/supplier",
      { endpoint: "ibt-034", id: "ibt-029", legal: "ibt-030", tax: "ibt-031" },
    ],
    [doc.buyer, "/buyer", { endpoint: "ibt-049", id: "ibt-046", legal: "ibt-047", tax: "ibt-048" }],
  ] as const;
  for (const [party, ptr, terms] of partyIds) {
    const who = ptr === "/buyer" ? "The buyer" : "The seller";
    // A GST branch is part of the tax id, as given: 14 digits, the ABN and the branch.
    (party?.identifiers ?? []).forEach((id, i) => {
      if (id?.scheme === "AU:GST_BRANCH")
        refuse(
          terms.tax,
          "invalid_value",
          [`${ptr}/identifiers/${i}/scheme`],
          `${who}'s GST branch belongs in tax_id.value, as the ABN and the branch together (14 digits)`,
        );
    });
    if (party?.tax_id?.scheme === "NZ:NZBN")
      refuse(
        terms.tax,
        "invalid_value",
        [`${ptr}/tax_id/scheme`],
        `${ptr === "/buyer" ? "The buyer" : "The seller"}'s tax id (${terms.tax}) is its GST registration: an NZBN belongs in identifiers`,
      );
    const listed: [OptionalSchemeId | undefined, string, string][] = [
      [party?.endpoint, `${ptr}/endpoint/value`, terms.endpoint],
      ...(party?.identifiers ?? []).map((id, i): [OptionalSchemeId, string, string] => [
        id,
        `${ptr}/identifiers/${i}/value`,
        id.legal === true ? terms.legal : terms.id,
      ]),
    ];
    for (const [id, at, ibt] of listed) {
      if (id === undefined || typeof id.value !== "string" || typeof id.scheme !== "string")
        continue;
      // By the scheme it is written under: an ABN (0151), an NZBN, or
      // another GLN (0088), given by name or by code; an electronic
      // address's by its EAS code only.
      const endpoint = id === party?.endpoint;
      const nzbn = !endpoint && id.scheme === "NZ:NZBN";
      const icd = endpoint ? id.scheme : icdFor(id.scheme);
      const abn = icd === SCHEME_ABN;
      const gln = !nzbn && icd === SCHEME_GLN;
      if (!abn && !nzbn && !gln) {
        // Another scheme whose values PINT tests: the rule its format fails.
        const rule = icd === null ? undefined : identifierFormatRule(icd, id.value, target);
        if (rule !== undefined)
          refuse(
            rule,
            "invalid_value",
            [at],
            `${JSON.stringify(id.value)} (${ibt}) isn't in the format PINT A-NZ takes for scheme ${icd}`,
          );
        continue;
      }
      // A GLN is tested as PINT tests any GS1 number: digits, of any length,
      // with their check digit (ibr-068).
      if (gln && identifierRule(SCHEME_GLN, id.value) === undefined) continue;
      const glnDigits = id.value.replace(/[\s.-]/g, "");
      const digits = abn
        ? normaliseAbn(id.value)
        : nzbn
          ? normaliseNzbn(id.value)
          : /^\d{13}$/.test(glnDigits)
            ? glnDigits
            : null;
      const valid =
        digits !== null &&
        (abn ? isValidAbn(digits) : nzbn ? isValidNzbn(digits) : isValidGln(digits));
      const kind = abn ? "ABN" : nzbn ? "NZBN" : "GLN";
      // PINT tests the value with normalize-space(), which trims only XML
      // whitespace (space, tab, CR, LF): those pass, and nothing else does.
      if (valid && digits === xmlTrim(id.value)) continue;
      refuse(
        abn ? "ibr-120" : "ibr-068",
        "invalid_value",
        [at],
        valid
          ? `${id.value} (${ibt}) is written as given: give the ${kind} as its ${abn ? 11 : 13} digits, ${digits}`
          : `${id.value} (${ibt}) isn't a valid ${kind}`,
      );
    }
  }
  const sellerEndpoint = endpointFor(doc.supplier, "/supplier");
  const buyerEndpoint = endpointFor(doc.buyer, "/buyer");
  let omitSellerEndpoint = false;
  // A tax id given with no scheme is refused at it: no address follows from it.
  const schemeMissing = (pointer: string) =>
    refusals.some((r) => r.reason === "missing_term" && r.pointers[0] === pointer);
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
        from: [`/supplier/${sellerAbn.pointer}`],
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
        from: [`/supplier/${sellerNzbn.pointer}`],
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
    } else if (!schemeMissing("/supplier/tax_id/scheme")) {
      refuse(
        "ibr-081",
        "seller_address_missing",
        ["/supplier/endpoint", "/supplier/tax_id"],
        "No ABN or NZBN for the seller's electronic address (ibt-034)",
      );
    }
  }
  let buyer: Ref | undefined = buyerEndpoint;
  const buyerAbn = abnOf(doc.buyer);
  const buyerNzbn = buyerAbn === undefined ? nzbnOf(doc.buyer) : undefined;
  if (buyer === undefined) {
    if (buyerAbn !== undefined) {
      buyer = { scheme: SCHEME_ABN, value: buyerAbn.value, pointer: `/buyer/${buyerAbn.pointer}` };
      derive({
        ibt: "ibt-049",
        value: `${SCHEME_ABN}:${buyerAbn.value}`,
        reason: "Buyer electronic address from the buyer's ABN",
        pointer: "/buyer/endpoint",
        from: [`/buyer/${buyerAbn.pointer}`],
      });
    } else if (buyerNzbn !== undefined) {
      buyer = {
        scheme: SCHEME_GLN,
        value: buyerNzbn.value,
        pointer: `/buyer/${buyerNzbn.pointer}`,
      };
      derive({
        ibt: "ibt-049",
        value: `${SCHEME_GLN}:${buyerNzbn.value}`,
        reason: "Buyer electronic address from the buyer's NZBN",
        pointer: "/buyer/endpoint",
        from: [`/buyer/${buyerNzbn.pointer}`],
      });
    } else if (!schemeMissing("/buyer/tax_id/scheme")) {
      refuse(
        "ibr-080",
        "buyer_address_missing",
        ["/buyer/endpoint", "/buyer/tax_id"],
        "No ABN or NZBN for the buyer's electronic address (ibt-049)",
      );
    }
  }

  function endpointFor(party: Party | undefined, pointer: string): Ref | undefined {
    const ep = party?.endpoint;
    if (ep === undefined) return undefined;
    // An EAS code, as given: no scheme name is mapped to one.
    const scheme = ep.scheme ?? "";
    if (scheme.trim() === "") {
      refuse(
        pointer === "/supplier" ? "ibr-062" : "ibr-063",
        "invalid_value",
        [`${pointer}/endpoint/scheme`],
        "An electronic address needs an EAS scheme",
      );
      return undefined;
    }
    if (!lists.eas.has(xmlTrim(scheme)))
      refuse(
        "ibr-cl-25",
        "invalid_value",
        [`${pointer}/endpoint/scheme`],
        `The electronic address scheme ${JSON.stringify(ep.scheme)} isn't on PINT A-NZ's EAS list`,
      );
    const at = `${pointer}/endpoint/value`;
    return { scheme, value: ep.value, pointer: at };
  }

  /** The legal registration (ibt-030, ibt-047): a legal identifier, else the ABN, else the NZBN. */
  const legalFor = (party: Party | undefined, ptr: string, ibt: string): Ref | undefined => {
    const index = (party?.identifiers ?? []).findIndex((id) => id.legal === true);
    if (index !== -1) {
      const id = party?.identifiers?.[index] as PartyIdentifier;
      const scheme = icdFor(id.scheme);
      const at = `${ptr}/identifiers/${index}/value`;
      // One with no ISO 6523 code is refused under ibr-cl-11, below.
      if (scheme !== null) return { scheme, value: id.value, pointer: at };
    }
    const abn = abnOf(party);
    const nzbn = abn === undefined ? nzbnOf(party) : undefined;
    let ref: Ref | undefined;
    if (abn !== undefined)
      ref = { scheme: SCHEME_ABN, value: abn.value, pointer: `${ptr}/${abn.pointer}` };
    else if (nzbn !== undefined)
      ref = { scheme: SCHEME_GLN, value: nzbn.value, pointer: `${ptr}/${nzbn.pointer}` };
    if (ref !== undefined) {
      derive({
        ibt,
        value: ref.value,
        reason: `Legal registration from the party's ${ref.scheme === SCHEME_ABN ? "ABN" : "NZBN"}`,
        pointer: `${ptr}/identifiers`,
        from: [ref.pointer],
      });
    }
    return ref;
  };
  const sellerLegal = omitSellerEndpoint
    ? undefined
    : legalFor(doc.supplier, "/supplier", "ibt-030");
  const buyerLegal = legalFor(doc.buyer, "/buyer", "ibt-047");

  const sellerCountry = countryFor(
    doc.supplier,
    "/supplier",
    "ibt-040",
    [omitSellerEndpoint ? undefined : seller, sellerLegal],
    "the identifier that keys the supplier",
  );
  const sellerCountryKnown = sellerCountry !== undefined;
  // No country is taken from an identifier: an absent address is ibr-008,
  // an absent country ibr-009 (for the buyer, ibr-010 and ibr-011).
  if (!sellerCountryKnown && !omitSellerEndpoint) {
    if (doc.supplier?.address === undefined)
      missing("ibg-05", "/supplier/address", "The seller postal address", "ibr-008");
    else missing("ibt-040", "/supplier/address/country", "The seller country", "ibr-009");
  }
  const buyerCountry = countryFor(
    doc.buyer,
    "/buyer",
    "ibt-055",
    [buyerLegal],
    "the identifier used for ibt-047",
  );
  if (buyerCountry === undefined) {
    if (doc.buyer?.address === undefined)
      missing("ibg-08", "/buyer/address", "The buyer postal address", "ibr-010");
    else missing("ibt-055", "/buyer/address/country", "The buyer country", "ibr-011");
  }

  // --- Party identifiers, as PINT A-NZ checks them ------------------------------
  // The legal registration an AU party needs is its ABN (0151), an NZ
  // party's its NZBN (0088): aligned-ibr-001 to 005.
  for (const [legal, country, ptr, ibt, rules] of [
    [sellerLegal, sellerCountry, "/supplier", "ibt-030", ["001", "002"]],
    [buyerLegal, buyerCountry, "/buyer", "ibt-047", ["004", "005"]],
  ] as const) {
    if (ptr === "/supplier" && omitSellerEndpoint) continue;
    const want = country === "AU" ? SCHEME_ABN : country === "NZ" ? SCHEME_GLN : undefined;
    // A printed country that conflicts with the party's identifier is refused already.
    if (want === undefined || legal?.scheme === want || refusedAt(`${ptr}/address/country`))
      continue;
    const rule = `aligned-ibr-${country === "AU" ? rules[0] : rules[1]}-aunz`;
    const what = `${ptr === "/buyer" ? "The buyer" : "The seller"} is in ${country}: its legal registration (${ibt}) is its ${country === "AU" ? "ABN, scheme 0151" : "NZBN, scheme 0088"}`;
    // With none, a refusal already at the party (its ABN, NZBN or address) says why.
    if (legal === undefined) {
      if (!refusals.some((r) => r.pointers.some((at) => at.startsWith(`${ptr}/`))))
        refuse(rule, "missing_term", [`${ptr}/identifiers`], `${what}, and none is given`);
    } else
      refuse(
        rule,
        "invalid_value",
        [legal.pointer.replace(/\/value$/, "/scheme")],
        `${what}, not scheme ${JSON.stringify(legal.scheme)}`,
      );
  }
  // A scheme that is written is on PINT A-NZ's ISO 6523 list: ibr-cl-10 for
  // a party identifier, ibr-cl-11 for a legal registration, ibr-cl-26 for a
  // delivery location.
  for (const [party, ptr] of [
    [doc.supplier, "/supplier"],
    [doc.buyer, "/buyer"],
  ] as const)
    (party?.identifiers ?? []).forEach((id, i) => {
      if (typeof id?.scheme !== "string" || id.scheme === "AU:GST_BRANCH") return;
      if (id.legal !== true && isSepa(id.scheme, ptr)) return;
      const icd = icdFor(id.scheme);
      if (icd === "" || (icd !== null && lists.icd.has(xmlTrim(icd)))) return;
      refuse(
        id.legal === true ? "ibr-cl-11" : "ibr-cl-10",
        "invalid_value",
        [`${ptr}/identifiers/${i}/scheme`],
        icd === null
          ? `The identifier scheme ${JSON.stringify(id.scheme)} has no ISO 6523 code PINT A-NZ takes there`
          : `The identifier scheme ${JSON.stringify(id.scheme)} isn't on PINT A-NZ's ISO 6523 list`,
      );
    });
  // At 1.1.4 the seller has at most one identifier in scheme SEPA (ibr-sr-69).
  const sepa = (doc.supplier?.identifiers ?? []).flatMap((id, i) =>
    id?.legal !== true && isSepa(id?.scheme, "/supplier") ? [`/supplier/identifiers/${i}`] : [],
  );
  if (target === "pint-aunz@1.1.4" && sepa.length > 1)
    refuse(
      "ibr-sr-69",
      "invalid_value",
      sepa,
      `The seller has ${sepa.length} identifiers in scheme SEPA: PINT A-NZ allows one`,
    );
  // A party has one legal registration identifier (ibt-030, ibt-047): UBL's
  // legal entity holds one, and 1.1.4 tests that one is given (ibr-100, ibr-103).
  for (const [party, ptr, rule, ibt] of [
    [doc.supplier, "/supplier", "ibr-100", "ibt-030"],
    [doc.buyer, "/buyer", "ibr-103", "ibt-047"],
  ] as const) {
    const legal = (party?.identifiers ?? []).flatMap((id, i) => (id?.legal === true ? [i] : []));
    if (legal.length > 1)
      refuse(
        target === "pint-aunz@1.1.3" ? ibt : rule,
        "invalid_value",
        legal.map((i) => `${ptr}/identifiers/${i}`),
        `${ptr === "/supplier" ? "The seller" : "The buyer"} has ${legal.length} legal registration identifiers: PINT A-NZ takes one`,
      );
  }
  {
    const scheme = doc.delivery?.location?.id?.scheme;
    const icd = typeof scheme === "string" ? icdFor(scheme) : "";
    if (icd !== "" && (icd === null || !lists.icd.has(xmlTrim(icd))))
      refuse(
        "ibr-cl-26",
        "invalid_value",
        ["/delivery/location/id/scheme"],
        `The delivery location scheme ${JSON.stringify(scheme)} isn't on PINT A-NZ's ISO 6523 list`,
      );
  }
  // The buyer has one identifier at most (ibr-sr-16): its identifiers that
  // are written, and the customer account when it isn't one of them.
  {
    const ids = doc.buyer?.identifiers ?? [];
    const written = ids.flatMap((id, i) =>
      id?.legal === true || id?.scheme === "AU:GST_BRANCH" || icdFor(id?.scheme) === null
        ? []
        : [`/buyer/identifiers/${i}`],
    );
    const account = doc.references?.customer_account;
    if (
      account !== undefined &&
      !ids.some((id) => id?.scheme === "seller_assigned" && id.value === account)
    )
      written.push("/references/customer_account");
    if (written.length > 1)
      refuse(
        "ibr-sr-16",
        "invalid_value",
        written,
        `The buyer would have ${written.length} identifiers (ibt-046): PINT A-NZ allows one`,
      );
  }
  // A delivery address gives its country (ibr-057).
  {
    const address = doc.delivery?.location?.address;
    const { country, ...rest } = address ?? {};
    if (
      address !== undefined &&
      country === undefined &&
      Object.values(rest).some((v) => v !== undefined && !(Array.isArray(v) && v.length === 0))
    )
      missing("ibt-080", "/delivery/location/address/country", "The delivery country", "ibr-057");
  }

  /**
   * A party's country, as printed. One that conflicts with the party's ABN
   * (AU) or NZBN (NZ) is refused; none is never taken from them.
   */
  function countryFor(
    party: Party | undefined,
    ptr: string,
    ibt: string,
    refs: (Ref | undefined)[],
    from: string,
  ): string | undefined {
    const printed = party?.address?.country;
    const keyedBy = refs.find((ref) => ref !== undefined && countryOfIdentifier(ref) !== undefined);
    const keyed = keyedBy === undefined ? undefined : countryOfIdentifier(keyedBy);
    // A country whose only fault is its padding is refused for that alone.
    if (
      keyed === undefined ||
      printed === undefined ||
      keyed === printed ||
      keyed === xmlTrim(printed)
    )
      return printed;
    // A printed country is a given figure: one that conflicts is refused.
    const by = keyedBy as Ref;
    refuse(
      ibt,
      "invalid_value",
      [`${ptr}/address/country`, by.pointer],
      `The printed country ${printed} differs from ${from}, which is ${keyed}`,
    );
    return printed;
  }

  const buyerReference = doc.references?.buyer_reference;

  // Payment means: a code, else 30 with an account; none without either. A
  // credit transfer (30, 58), given or derived, needs the account id, ibt-084
  // (aligned-ibrp-016, aligned-ibrp-018).
  const writtenMeans: { m: PaymentMeans; j: number }[] = [];
  // `rule`: aligned-ibrp-018 when a credit transfer code is given; with no
  // code the entry isn't written, so no rule fires and the term is the rule.
  const noAccountId = (j: number, rule?: string) =>
    missing("ibt-084", `/payment/means/${j}/account/id`, "The payment account identifier", rule);
  const hasAccountId = (m: PaymentMeans) => (m.account?.id ?? "").trim() !== "";
  (doc.payment?.means ?? []).forEach((m, j) => {
    if (m.wallet !== undefined) {
      const ptr = `/payment/means/${j}`;
      const terms = walletTerms(m as PaymentMeans & { wallet: Wallet }, doc.payment?.reference);
      for (const k of terms.missing)
        missing(k === "address" ? "ibt-084" : "ibt-082", `${ptr}/wallet/${k}`, `The wallet's ${k}`);
      if (m.code !== undefined && m.code !== "ZZZ")
        refuse(
          "ibt-081",
          "invalid_value",
          [`${ptr}/code`, `${ptr}/wallet`],
          `Payment means ${j + 1} is a wallet, written with code ZZZ; its code is ${m.code}`,
        );
      for (const other of ["account", "bpay"] as const)
        if (m[other] !== undefined)
          refuse(
            "ibt-084",
            "invalid_value",
            [`${ptr}/${other}`, `${ptr}/wallet`],
            `Payment means ${j + 1} gives a wallet and ${other === "bpay" ? "BPAY details" : "an account"}: the wallet's address is its account`,
          );
      writtenMeans.push({ m, j });
      if (m.code === undefined)
        derive({
          ibt: "ibt-081",
          value: "ZZZ",
          reason: "A digital wallet",
          pointer: `${ptr}/code`,
        });
      if (m.text === undefined && terms.missing.length === 0)
        derive({
          ibt: "ibt-082",
          value: terms.text,
          reason: "A digital wallet: its token and network",
          pointer: `${ptr}/text`,
        });
      if (terms.paymentId !== undefined)
        derive({
          ibt: "ibt-083",
          value: terms.paymentId,
          reason: "A digital wallet's memo, with no payment reference",
          pointer: `${ptr}/wallet/memo`,
        });
      // What UBL has no place for, or what the text or payment reference replaces.
      const w = m.wallet;
      const notWritten: [keyof Wallet, string][] = [
        ["chain_id", "UBL has no place for a wallet's chain id"],
        ["token_contract", "UBL has no place for a wallet's token contract"],
        ...(m.text === undefined
          ? []
          : ([
              ["network", "the means' text is written in place of the wallet's network"],
              ["token", "the means' text is written in place of the wallet's token"],
            ] as [keyof Wallet, string][])),
        ...(doc.payment?.reference === undefined
          ? []
          : ([["memo", "the payment reference is written in place of the wallet's memo"]] as [
              keyof Wallet,
              string,
            ][])),
      ];
      for (const [key, why] of notWritten)
        if (w[key] !== undefined)
          warn("W_NOT_WRITTEN", `Not written: ${why}`, `${ptr}/wallet/${key}`);
    } else if (isBpay(m)) {
      // A-NZ Guidance Note 02 (PINT A-NZ BIS 2.5.3): code 30, the biller code as the account.
      const filled = (v: string | undefined) => (v ?? "").trim() !== "";
      if (!filled(m.bpay?.biller_code))
        // The account is written with branch BPAY: aligned-ibrp-016.
        missing(
          "ibt-084",
          `/payment/means/${j}/bpay/biller_code`,
          "The BPAY biller code",
          "aligned-ibrp-016",
        );
      writtenMeans.push({ m, j });
      derive({
        ibt: "ibt-081",
        value: "30",
        reason: "BPAY is a credit transfer (A-NZ Guidance Note 02)",
        pointer: `/payment/means/${j}/code`,
      });
    } else if (m.code !== undefined) {
      // PINT A-NZ's list: UNCL 4461 as EN 16931 restricts it, with Z01 to Z08.
      if (!lists.paymentMeans.has(xmlTrim(m.code))) {
        refuse(
          "ibr-cl-16",
          "invalid_value",
          [`/payment/means/${j}/code`],
          `Payment means code ${m.code} isn't on PINT A-NZ's list`,
        );
      }
      // A missing or empty id fails aligned-ibrp-018; a blank one is written and fails 016.
      if (CREDIT_TRANSFER.has(m.code) && !hasAccountId(m))
        noAccountId(j, (m.account?.id ?? "") === "" ? "aligned-ibrp-018" : "aligned-ibrp-016");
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
      // Nothing to write: a means needs its code (ibt-081), given or derived
      // from an account, BPAY or wallet details.
      missing("ibt-081", `/payment/means/${j}`, `Payment means ${j + 1}'s code`);
    }
  });
  const means = writtenMeans;
  // A kept first payment identifier on the k-th written means (not BPAY or a
  // wallet) is that means' own, in the reference's place; one kept after it
  // is beside the reference. Kept paths as placement reads them (a last step
  // with no index is [1]), each to its first fragment's index.
  const keptIds = new Map<string, number>();
  (peppol?.unmapped ?? []).forEach((f, i) => {
    if (typeof f?.path === "string" && !keptIds.has(keptPath(f.path)))
      keptIds.set(keptPath(f.path), i);
  });
  const ownPaymentId = (k: number): number | undefined =>
    keptIds.get(
      `/${isCreditNote ? "CreditNote" : "Invoice"}/cac:PaymentMeans[${k + 1}]/cbc:PaymentID[1]`,
    );
  // The payment reference is written as the payment id of each means that
  // has no other: a wallet always takes it, BPAY writes its CRN instead, and
  // a means with its own kept payment id writes that. With none taking it,
  // the reference is reported as not written.
  const reference = doc.payment?.reference;
  if (typeof reference === "string" && reference.trim() !== "" && means.length > 0) {
    const why = means.map(({ m, j }, k) => {
      if (m.wallet !== undefined) return undefined;
      if (isBpay(m)) return { bpay: true, text: `payment means ${j + 1} is BPAY` };
      const i = ownPaymentId(k);
      return i === undefined
        ? undefined
        : {
            bpay: false,
            text: `payment means ${j + 1} writes the payment id kept at /ext/org.peppol/unmapped/${i}`,
          };
    });
    if (why.every((w) => w !== undefined)) {
      const bpayNote = why.some((w) => w.bpay)
        ? " (BPAY carries the CRN as the payment id, A-NZ Guidance Note 02)"
        : "";
      const detail = why.every((w) => w.bpay)
        ? "Not written: BPAY carries the CRN as the payment id (A-NZ Guidance Note 02), so the payment reference has no place"
        : `Not written: no payment means takes the payment reference as its payment id: ${why.map((w) => w.text).join("; ")}${bpayNote}`;
      warn("W_NOT_WRITTEN", detail, "/payment/reference");
    }
  }
  // A payment reference (ibt-083) is written in a payment means: with none
  // given, it has nowhere to go.
  if (doc.payment?.reference !== undefined && (doc.payment.means ?? []).length === 0)
    missing("ibt-081", "/payment/means", "The payment means for the payment reference");
  // Payment terms: an Invoice with an amount due gives a due date or terms (aligned-ibrp-061).
  const paymentTerms = doc.payment?.terms;
  const dueD = dec(dueText);
  if (
    paymentTerms === undefined &&
    // An invoice's rule: with no type code, whether it is one isn't known.
    typeCode !== undefined &&
    !isCreditNote &&
    doc.due_date === undefined &&
    dueD !== undefined &&
    dueD.units > 0n
  )
    refuse(
      "aligned-ibrp-061",
      "missing_term",
      ["/due_date", "/payment/terms"],
      `The amount due is ${format(dueD)}, with no due date (ibt-009) and no payment terms (ibt-020): give one`,
    );
  // Every independent check has run: one refusal never hides another. A bad
  // value hides only the checks that read it: with a figure that isn't a
  // decimal, the others run on the document without it.
  const isSource = (r: RefusalEntry) =>
    shapeRefusals.has(r) ||
    codeSources.has(r) ||
    r.reason === "not_a_decimal" ||
    r.reason === "too_many_decimals";
  if (!decimalsOk && !secondPass && !keptOnly) {
    const bad = refusals
      .filter((r) => r.reason === "not_a_decimal" || r.reason === "too_many_decimals")
      .flatMap((r) => r.pointers);
    const seen = new Set(refusals.map((r) => `${r.rule} ${r.reason} ${r.pointers.join(" ")}`));
    for (const r of withoutFigures(document, bad, options)) {
      const key = `${r.rule} ${r.reason} ${r.pointers.join(" ")}`;
      if (!seen.has(key)) {
        seen.add(key);
        refusals.push(r);
      }
    }
  }
  // A kept tax scheme that isn't GST, whose parent is always in the output; the rest
  // once placed, below.
  refusals.push(
    ...keptNotGst(
      doc,
      peppol?.unmapped ?? [],
      isCreditNote ? "CreditNote" : "Invoice",
      (path, i) =>
        !keptRefused.has(i) &&
        keptAlwaysWritten(doc, path, isCreditNote ? "CreditNote" : "Invoice"),
    ),
    ...keptIndicators(
      target,
      peppol?.unmapped ?? [],
      (path, i) =>
        !keptRefused.has(i) &&
        keptAlwaysWritten(doc, path, isCreditNote ? "CreditNote" : "Invoice"),
    ),
  );
  // What the bad values leave unknown: a check that reads it is out.
  let follows: ((refusal: RefusalEntry) => boolean) | undefined;
  if (!secondPass) {
    const sources = refusals.filter(isSource);
    if (sources.length > 0) {
      const isKnockOn = knockOn(doc, badValues(sources.flatMap((r) => r.pointers)));
      follows = isKnockOn;
      let kept = 0;
      for (const r of refusals) if (isSource(r) || !isKnockOn(r)) refusals[kept++] = r;
      refusals.length = kept;
    }
  }
  if (refusals.length > 0 && !keptOnly) {
    if (secondPass)
      return {
        ok: false,
        code: "PEPPOL_RULES_FAILED",
        target,
        refusals,
        warnings: report.warnings,
      };
    // The kept fragments are read with the document written as far as it can
    // be. One that fails the schema is named alone among the kept refusals:
    // the validator then runs no schematron.
    // A kept fragment the schema refuses, before writing or after, leaves no
    // kept rule to name, on any fragment; the schema's own findings stay.
    // The document is written beside the refusals for what only writing
    // finds: its kept fragments' findings, and its values that are only XML
    // whitespace (ibr-079), each as it is alone, unless a bad value hides it.
    const found = keptFindings(document, refusals, writtenBeside(document, refusals, options));
    const blanks = blanksBeside(document, refusals, options).filter(
      (r) => follows === undefined || !follows(r),
    );
    const schemaFails = keptSchemaFailed.size > 0 || found.some((r) => r.rule === "unmapped");
    const kept = schemaFails ? found.filter((r) => r.rule === "unmapped") : found;
    // Each refusal at the code its items and rows read, once.
    const seen = new Set<string>();
    const out: RefusalEntry[] = [];
    for (const r of [
      ...refusals.filter((r) => !(schemaFails && onKeptOnly(r) && r.rule !== "unmapped")),
      ...kept,
      ...blanks,
    ]) {
      const pointers = atOwnKey.has(r) ? r.pointers : [...new Set(r.pointers.map(external))];
      // A refusal with no pointer (a removed option) is told apart by its message.
      const key = `${r.rule} ${r.reason} ${pointers.join(" ")}${pointers.length === 0 ? ` ${r.message}` : ""}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ ...r, pointers });
    }
    return {
      ok: false,
      code: "PEPPOL_RULES_FAILED",
      target,
      refusals: out,
      warnings: externalWarnings(),
    };
  }

  // --- Write ------------------------------------------------------------------------
  const rootNs = isCreditNote ? NS.creditNote : NS.invoice;
  const b = new Builder(rootNs);
  const cur = { currencyID: currency };
  const money = (step: string, value: string | undefined, pointer: string) =>
    b.leaf(step, value, pointer, cur);
  const fragments = peppol?.unmapped ?? [];

  const taxCategory = (step: string, tax: IRow | undefined, pointer: string): Built => {
    const code = categoryCode(tax);
    // A PINT category is written as given, one of the five with nothing around it.
    const given = tax?.rate === "other" || tax?.rate === undefined ? tax?.code : code;
    return b.group(step, [
      b.leaf("cbc:ID", given, `${pointer}/rate`),
      code === "O" ? undefined : b.leaf("cbc:Percent", tax?.percent, `${pointer}/percent`),
      b.group("cac:TaxScheme", [b.leaf("cbc:ID", tax?.category ?? "GST", `${pointer}/category`)]),
    ]);
  };

  const allowanceCharge = (
    ac: LineAllowanceCharge & { tax?: ITax },
    pointer: string,
    documentLevel: boolean,
  ): Built =>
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
    (doc.lines ?? []).every((line) => categoryCode(line.tax) === "O") &&
    (doc.allowances_charges ?? []).every((ac) => categoryCode(ac.tax) === "O");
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
      // SEPA, on PINT A-NZ's list for the seller's identifier (ibr-cl-10),
      // is written as given; any other scheme with no ISO 6523 code is refused
      // under the rule, below.
      const scheme = isSepa(id.scheme, ptr) ? id.scheme : icdFor(id.scheme);
      if (scheme === null) return;
      const at = `${ptr}/identifiers/${i}/value`;
      ids.push(
        b.group("cac:PartyIdentification", [
          b.leaf("cbc:ID", id.value, at, {
            schemeID: scheme,
          }),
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
    // The tax id is written as given, a GST branch in it included.
    const given = p?.tax_id?.value;
    // A seller that charges no GST at all (every line, allowance, charge and
    // breakdown row O) is not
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
        b.group("cac:PartyName", [b.leaf("cbc:Name", p?.trading_name, `${ptr}/trading_name`)]),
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
  const notes = doc.notes ?? [];
  const noteXml = (): Built => {
    if (notes.length <= 1) return b.leaf("cbc:Note", notes[0], "/notes/0");
    const joined = notes.join("\n\n");
    derive({
      ibt: "ibt-022",
      value: joined,
      reason: "Several notes joined into one (ibr-sr-51)",
      pointer: "/notes",
    });
    return b.leaf("cbc:Note", joined, "/notes");
  };
  if (isCreditNote && doc.due_date !== undefined && means.length === 0) {
    warn(
      "W_NOT_WRITTEN",
      "A credit note's due date is written in its payment means; there are none",
      "/due_date",
    );
  }

  // The tax currency and its tax total, as given: an empty code isn't
  // failed at 1.1.3 (ibr-079, observed), and a total needs its currency.
  const taxCurrencyCode = doc.tax_currency?.code;
  const taxCurrencyAmount = doc.tax_currency?.amount;
  const taxCurrencyCodeEl = b.leaf(
    "cbc:TaxCurrencyCode",
    typeof taxCurrencyCode === "string" ? taxCurrencyCode : undefined,
    "/tax_currency/code",
    {},
    target !== "pint-aunz@1.1.3",
  );
  const taxCurrencyTotalEl =
    typeof taxCurrencyCode !== "string" || typeof taxCurrencyAmount !== "string"
      ? undefined
      : b.group(
          "cac:TaxTotal",
          [
            b.leaf("cbc:TaxAmount", taxCurrencyAmount, "/tax_currency/amount", {
              currencyID: taxCurrencyCode,
            }),
          ],
          "/tax_currency",
        );
  const children: Built[] = [
    b.leaf("cbc:CustomizationID", CUSTOMIZATION_ID),
    b.leaf("cbc:ProfileID", PROFILE_ID),
    b.leaf("cbc:ID", doc.number, "/number"),
    b.leaf("cbc:IssueDate", doc.issue_date, "/issue_date"),
    isCreditNote ? undefined : b.leaf("cbc:DueDate", doc.due_date, "/due_date"),
    doc.type === "other"
      ? b.leaf(
          isCreditNote ? "cbc:CreditNoteTypeCode" : "cbc:InvoiceTypeCode",
          doc.type_code,
          "/type_code",
        )
      : b.leaf(isCreditNote ? "cbc:CreditNoteTypeCode" : "cbc:InvoiceTypeCode", typeCode, "/type"),
    noteXml(),
    b.leaf("cbc:DocumentCurrencyCode", currency, "/currency"),
    taxCurrencyCodeEl,
    b.leaf("cbc:BuyerReference", buyerReference, "/references/buyer_reference"),
    b.group("cac:InvoicePeriod", [
      b.leaf("cbc:StartDate", doc.period?.start, "/period/start"),
      b.leaf("cbc:EndDate", doc.period?.end, "/period/end"),
      b.leaf("cbc:DescriptionCode", doc.period?.tax_point_code, "/period/tax_point_code"),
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
      if (m.wallet !== undefined) return walletXml(m as PaymentMeans & { wallet: Wallet }, ptr, k);
      if (isBpay(m)) {
        // Refused before writing when it isn't one; the kept pass writes on without it.
        const bpay = (m.bpay ?? {}) as { biller_code?: string; crn?: string };
        // PINT does not require the CRN: a missing or blank one is left out.
        const crn = (bpay.crn ?? "").trim() === "" ? undefined : bpay.crn;
        return b.group(
          "cac:PaymentMeans",
          [
            b.leaf("cbc:PaymentMeansCode", "30", `${ptr}/code`, { name: m.text }),
            isCreditNote && k === 0
              ? b.leaf("cbc:PaymentDueDate", doc.due_date, "/due_date")
              : undefined,
            b.leaf("cbc:PaymentID", crn, `${ptr}/bpay/crn`),
            b.group("cac:PayeeFinancialAccount", [
              b.leaf("cbc:ID", bpay.biller_code, `${ptr}/bpay/biller_code`),
              b.group("cac:FinancialInstitutionBranch", [b.leaf("cbc:ID", "BPAY", `${ptr}/code`)]),
            ]),
          ],
          ptr,
        );
      }
      // A kept first payment identifier is this means' own, in the
      // reference's place (reported above); one kept after it is beside the reference.
      const hasOwnId = ownPaymentId(k) !== undefined;
      return b.group(
        "cac:PaymentMeans",
        [
          b.leaf("cbc:PaymentMeansCode", m.code ?? "30", `${ptr}/code`, { name: m.text }),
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
      money("cbc:TaxAmount", t.tax, "/totals/tax"),
      ...taxes.flatMap((given, i) => {
        const row = writtenRow(given, i);
        if (row === undefined) return [];
        return b.group(
          "cac:TaxSubtotal",
          [
            money("cbc:TaxableAmount", row.base, `/taxes/${i}/base`),
            money("cbc:TaxAmount", row.amount, `/taxes/${i}/amount`),
            taxCategory("cac:TaxCategory", row, `/taxes/${i}`),
          ],
          `/taxes/${i}`,
        );
      }),
    ]),
    // After the document currency's: 1.1.3 reads the first tax total as the document's tax (ibr-co-15).
    taxCurrencyTotalEl,
    b.group("cac:LegalMonetaryTotal", [
      money("cbc:LineExtensionAmount", t.lines, "/totals/lines"),
      money("cbc:TaxExclusiveAmount", t.net, "/totals/net"),
      money("cbc:TaxInclusiveAmount", t.total, "/totals/total"),
      money("cbc:AllowanceTotalAmount", t.allowances, "/totals/allowances"),
      money("cbc:ChargeTotalAmount", t.charges, "/totals/charges"),
      money("cbc:PrepaidAmount", t.paid, "/totals/paid"),
      money("cbc:PayableRoundingAmount", t.rounding, "/totals/rounding"),
      money("cbc:PayableAmount", dueText, "/totals/due"),
    ]),
    ...lines.map((line, i) => lineXml(line, i)),
  ];

  /** A digital wallet's payment means: code ZZZ, its text, address and memo. */
  function walletXml(m: PaymentMeans & { wallet: Wallet }, ptr: string, k: number): Built {
    const terms = walletTerms(m, doc.payment?.reference);
    return b.group(
      "cac:PaymentMeans",
      [
        b.leaf("cbc:PaymentMeansCode", terms.code, `${ptr}/code`, { name: terms.text }),
        isCreditNote && k === 0
          ? b.leaf("cbc:PaymentDueDate", doc.due_date, "/due_date")
          : undefined,
        b.leaf(
          "cbc:PaymentID",
          terms.paymentId ?? doc.payment?.reference,
          terms.paymentId === undefined ? "/payment/reference" : `${ptr}/wallet/memo`,
        ),
        b.group("cac:PayeeFinancialAccount", [
          b.leaf("cbc:ID", terms.accountId, `${ptr}/wallet/address`),
        ]),
      ],
      ptr,
    );
  }

  function locationId(id: OptionalSchemeId | undefined): Built {
    if (id === undefined) return undefined;
    // One with no ISO 6523 code is refused under ibr-cl-26.
    const scheme = icdFor(id.scheme);
    return b.leaf("cbc:ID", id.value, "/delivery/location/id/value", {
      schemeID: scheme ?? undefined,
    });
  }

  function lineXml(line: ILine, i: number): Built {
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
    }
    let baseUnitCode = line.base_quantity?.unit_code;
    if (line.base_quantity !== undefined && baseUnitCode === undefined) {
      baseUnitCode = unitCode;
      derive({
        ibt: "ibt-150",
        value: unitCode,
        reason: "The base quantity is in the line's unit",
        pointer: `${p}/base_quantity/unit_code`,
      });
    }
    const net = lineNets[i];
    const std = line.barcode;
    return b.group(
      lineStep,
      [
        b.leaf("cbc:ID", id, `${p}/id`),
        b.leaf(quantityStep, lineQty[i], `${p}/quantity`, { unitCode }),
        // A given net is written as given (any xs:decimal form); a derived one plainly.
        money(
          "cbc:LineExtensionAmount",
          typeof line.net === "string" || net === undefined ? line.net : format(net),
          `${p}/net`,
        ),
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
          b.leaf("cbc:Name", line.name, `${p}/name`),
          b.group("cac:BuyersItemIdentification", [
            b.leaf("cbc:ID", line.buyer_item_id, `${p}/buyer_item_id`),
          ]),
          b.group("cac:SellersItemIdentification", [b.leaf("cbc:ID", line.sku, `${p}/sku`)]),
          b.group("cac:StandardItemIdentification", [
            b.leaf("cbc:ID", std?.value, `${p}/barcode/value`, {
              schemeID: std?.scheme,
            }),
          ]),
          b.group("cac:OriginCountry", [
            b.leaf("cbc:IdentificationCode", line.origin_country, `${p}/origin_country`),
          ]),
          taxCategory("cac:ClassifiedTaxCategory", line.tax, `${p}/tax`),
        ]),
        b.group("cac:Price", [
          money("cbc:PriceAmount", linePrice[i], `${p}/unit_price`),
          b.leaf("cbc:BaseQuantity", line.base_quantity?.value, `${p}/base_quantity/value`, {
            unitCode: line.base_quantity === undefined ? undefined : baseUnitCode,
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

  const placed = placeFragments(root, fragments, warn);
  // A kept element more of which, beside what is kept or written from the
  // document's fields, than its parent's schema type allows fails the schema.
  const keptCounts: { refusal: RefusalEntry; group: string[] }[] = [];
  // Each parent's children of each name, and the kept fragments among them, counted once.
  const named = (el: XmlElement) => `${el.ns} ${el.local}`;
  const counted = new Map<XmlElement, Map<string, { count: number; group: string[] }>>();
  for (const [index, { el, parent }] of placed) {
    let names = counted.get(parent);
    if (names === undefined) {
      names = new Map();
      for (const c of parent.children) {
        if (c.kind !== "element") continue;
        const entry = names.get(named(c)) ?? { count: 0, group: [] };
        entry.count++;
        names.set(named(c), entry);
      }
      counted.set(parent, names);
    }
    names.get(named(el))?.group.push(`/ext/org.peppol/unmapped/${index}`);
  }
  for (const [index, { el, parent }] of placed) {
    const type = elementType(parent, parent === root);
    if (type === undefined) continue;
    // The kept fragments counted with it.
    // Every placed element is among its parent's children, so counted there.
    const { count, group } = (
      counted.get(parent) as Map<string, { count: number; group: string[] }>
    ).get(named(el)) as { count: number; group: string[] };
    // Named in any namespace, as the models name it: a root's ext:UBLExtensions
    // is counted as its cac and cbc children are (#65); a name in no model has no count.
    const problems = countProblems(type, qname(el), count);
    if (problems.length > 0)
      keptCounts.push({
        group,
        refusal: {
          rule: "unmapped",
          reason: "invalid_value",
          kind: "structural",
          pointers: [`/ext/org.peppol/unmapped/${index}`],
          message: `The kept fragment at ${(fragments[index] as UnmappedFragment).path} isn't what the UBL 2.1 schema allows where it is written: ${problems.join("; ")}`,
        },
      });
  }
  const placedNotGst = keptNotGst(
    doc,
    fragments,
    rootName,
    (path, i) => placed.has(i) && !keptAlwaysWritten(doc, path, rootName),
  );
  placedNotGst.push(
    ...keptIndicators(
      target,
      fragments,
      (path, i) => placed.has(i) && !keptAlwaysWritten(doc, path, rootName),
    ),
  );
  placedNotGst.push(
    ...keptChecks(
      root,
      [...placed].map(([index, { el, parent }]) => ({
        index,
        path: (fragments[index] as UnmappedFragment).path,
        el,
        parent,
      })),
      target,
      new Map(
        [
          [taxCurrencyCodeEl, "/tax_currency/code"],
          [taxCurrencyTotalEl, "/tax_currency/amount"],
        ].filter((e): e is [XmlElement, string] => e[0] !== undefined),
      ),
      keptTaxTotalGiven(doc, rootName),
    ).map((f) => {
      const refusal: RefusalEntry = { ...f, kind: "structural" };
      if (!onKeptOnly(refusal)) BESIDE_FIELDS.add(refusal);
      return refusal;
    }),
  );
  // One refused already for what it holds (another tax scheme, say, kept beside
  // the GST one written), or counted with one refused, is named for that, not
  // for the count as well.
  const refusedFor = new Set([...refusals, ...placedNotGst].flatMap((r) => r.pointers));
  for (const { refusal, group } of keptCounts) {
    COUNT_REFUSALS.set(refusal, group);
    if (!group.some((p) => refusedFor.has(p))) placedNotGst.push(refusal);
  }
  for (const f of [
    ...keptCountFindings(root, placed, target),
    ...keptExistsFindings(root, placed, target),
    ...keptValueFindings(root, placed, fragments, target),
  ]) {
    const pointers = f.indexes.map((i) => `/ext/org.peppol/unmapped/${i}`);
    // One rule found at a place's check too is named once, at every fragment.
    const same = placedNotGst.find((r) => r.rule === f.rule && r.kind === "structural");
    if (same === undefined)
      placedNotGst.push({
        rule: f.rule,
        reason: "invalid_value",
        kind: "structural",
        pointers,
        message: f.message,
      });
    else for (const p of pointers) if (!same.pointers.includes(p)) same.pointers.push(p);
  }
  // A kept fragment that fails the schema is named alone among the kept refusals.
  const keptSchema = placedNotGst.filter((r) => r.rule === "unmapped");
  if (keptSchema.length > 0) placedNotGst.splice(0, placedNotGst.length, ...keptSchema);
  // A value that is only XML whitespace, written, is an empty element (ibr-079).
  const blanks = [...new Set(b.blanks)].map((at) => {
    const refusal: RefusalEntry = {
      rule: "ibr-079",
      reason: "invalid_value",
      kind: "structural",
      pointers: [external(at)],
      message: `The value at ${external(at)} is only spaces: it would be an empty element`,
    };
    BLANK_REFUSALS.add(refusal);
    return refusal;
  });
  if (keptOnly)
    return {
      ok: false,
      code: "PEPPOL_RULES_FAILED",
      target,
      refusals: [...placedNotGst, ...blanks],
      warnings: [],
    };
  if (placedNotGst.length > 0 || blanks.length > 0) {
    return {
      ok: false,
      code: "PEPPOL_RULES_FAILED",
      target,
      refusals: [...placedNotGst, ...blanks],
      warnings: externalWarnings(),
    };
  }
  // A kept element is placed among its parent's children, and kept as it is
  // inside: one in an order the schema refuses was refused before this.
  const keptElements = new Set([...placed.values()].map((p) => p.el));
  sortTree(root, isCreditNote ? "CreditNoteType" : "InvoiceType", keptElements);
  const paths: Record<string, string> = {};
  walkPaths(root, `/${rootName}`, rootNs, (el, path) => {
    const pointer = b.pointers.get(el);
    if (pointer !== undefined) paths[path] = external(pointer);
  });

  // A derived rate is its code's, once.
  const derivedSeen = new Set<string>();
  report.derived = report.derived.flatMap((term) => {
    const pointer = term.pointer === undefined ? undefined : external(term.pointer);
    const key = `${term.ibt} ${pointer} ${term.value}`;
    if (derivedSeen.has(key)) return [];
    derivedSeen.add(key);
    return [pointer === undefined ? term : { ...term, pointer }];
  });
  report.warnings = externalWarnings();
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

/**
 * Whether a kept element at `path` is always written: its parent is one the
 * output always has, the document's root, its TaxTotal[1], one of its lines,
 * a line's item or its tax category, or a document allowance's or charge's tax
 * category. Any other kept element is written only if its parent turns out to
 * be in the output, which placeFragments decides.
 */
function keptAlwaysWritten(doc: IDoc, path: string, root: string): boolean {
  const parent = path.slice(0, path.lastIndexOf("/"));
  if (parent === `/${root}` || parent === `/${root}/cac:TaxTotal[1]`) return true;
  const line = new RegExp(
    `^/${root}/cac:${root}Line\\[(\\d+)\\](?:/cac:Item\\[1\\](?:/cac:ClassifiedTaxCategory\\[1\\])?)?$`,
  ).exec(parent);
  if (line !== null) return inRange(Number(line[1]), (doc.lines ?? []).length);
  const ac = new RegExp(
    `^/${root}/cac:AllowanceCharge\\[(\\d+)\\](?:/cac:TaxCategory\\[1\\])?$`,
  ).exec(parent);
  return ac !== null && inRange(Number(ac[1]), (doc.allowances_charges ?? []).length);
}

/** A category's ID as the validator reads it, outer XML whitespace aside. */
function categoryIdOf(category: XmlElement): string {
  const [id] = childrenNamed(category, NS.cbc, "ID");
  return id === undefined ? "" : xmlTrim(textOf(id));
}

/**
 * The categories a kept fragment adds to a document allowance or charge, as the
 * -08 rules count them, which test any of its categories' IDs, and any of their
 * percents: a TaxCategory kept on one given, unless it is that one's own
 * category (and, for S, percent) again; or a whole one's own.
 */
function docAcCategories(
  doc: IDoc,
  path: unknown,
  el: XmlElement,
  root: string,
  own: (index: number) => { code?: string; percent?: string } | undefined,
): XmlElement[] {
  if (typeof path !== "string" || el.ns !== NS.cac) return [];
  const at = keptPath(path);
  const one = new RegExp(
    `^/${root}/cac:AllowanceCharge\\[(\\d+)\\]/cac:TaxCategory\\[\\d+\\]$`,
  ).exec(at);
  if (one !== null && el.local === "TaxCategory") {
    const n = Number(one[1]);
    if (!inRange(n, (doc.allowances_charges ?? []).length)) return [];
    const mine = own(n - 1);
    const id = categoryIdOf(el);
    const [percent] = childrenNamed(el, NS.cbc, "Percent");
    const [a, b] = [
      dec(percent === undefined ? undefined : xmlTrim(textOf(percent))),
      dec(mine?.percent),
    ];
    const samePercent = a !== undefined && b !== undefined && compare(a, b) === 0;
    return mine?.code === id && (id !== "S" || samePercent) ? [] : [el];
  }
  if (
    new RegExp(`^/${root}/cac:AllowanceCharge\\[\\d+\\]$`).test(at) &&
    el.local === "AllowanceCharge"
  )
    return childrenNamed(el, NS.cac, "TaxCategory");
  return [];
}

/** The list at `key`, made empty when there is none. */
function entryOf<K, V>(map: Map<K, V[]>, key: K): V[] {
  let list = map.get(key);
  if (list === undefined) {
    list = [];
    map.set(key, list);
  }
  return list;
}

/** Whether a 1-based UBL index names one of `count` items given. */
function inRange(n: number, count: number): boolean {
  return Number.isInteger(n) && n >= 1 && n <= count;
}

/**
 * A TaxScheme's ID as the validator reads it, outer XML whitespace aside, or
 * `null` when it has none. GST is upper-cased, so a check is one comparison.
 */
function schemeIdOf(scheme: XmlElement): string | null {
  const [id] = childrenNamed(scheme, NS.cbc, "ID");
  if (id === undefined) return null;
  const text = xmlTrim(textOf(id));
  return text.toUpperCase() === "GST" ? "GST" : text;
}

/** How a scheme that isn't GST reads in a message. */
function schemeText(id: string | null): string {
  return id === null ? "has no ID" : id === "" ? "is blank" : `is ${id}`;
}

/** Whether a tax category's TaxScheme is GST. */
function inGst(category: XmlElement): boolean {
  return childrenNamed(category, NS.cac, "TaxScheme").some((s) => schemeIdOf(s) === "GST");
}

/**
 * The refusals for each kept fragment that `written` selects and that would
 * fail a PINT A-NZ rule on tax schemes or categories where it is written, under
 * the rule the validator fires there:
 * - a TaxScheme kept inside an item's own category, whose ID isn't GST or that
 *   has none: aligned-ibrp-050-aunz on a line, -037-aunz or -032-aunz on a
 *   document charge or allowance (tax_not_gst);
 * - a second ClassifiedTaxCategory kept on a line: aligned-ibrp-059, which
 *   allows one, whatever its scheme (invalid_value);
 * - a whole line, or document allowance or charge, kept with no category in
 *   GST: 050, 037 or 032 as above, the last two by its own ChargeIndicator;
 *   a line with more than one category: 059;
 * - anything under a tax total or withholding tax total holding a scheme that
 *   isn't GST: aligned-ibrp-047-aunz.
 * A category in another scheme beside one in GST passes 050, 032 and 037, and a
 * line's own allowance or charge has no tax rule: neither is refused.
 *
 * A fragment that would be written wrong is refused under `unmapped` before
 * this: an element other than the one its path names, or one the schema
 * refuses, such as a ChargeIndicator that isn't an xs:boolean.
 *
 * Whatever its scheme, a kept category whose ID isn't S, Z, E, G or O is
 * refused under aligned-ibrp-cl-01-aunz, which reads every one. The row
 * rules (-08) a kept category counts in are read on the written document
 * (kept-categories.ts).
 */
function keptNotGst(
  doc: IDoc,
  fragments: readonly UnmappedFragment[],
  root: string,
  written: (path: string, index: number) => boolean,
): RefusalEntry[] {
  const out: RefusalEntry[] = [];
  const lines = (doc.lines ?? []).length;
  const acs = doc.allowances_charges ?? [];
  const tail = "not GST: PINT A-NZ invoices carry GST only";
  fragments.forEach((fragment, i) => {
    // One of another shape is refused by type already.
    if (typeof fragment?.path !== "string" || typeof fragment.xml !== "string") return;
    const path = fragment.path;
    if (path.includes("/@") || !written(path, i)) return;
    let el: XmlElement;
    try {
      el = parseXml(fragment.xml);
    } catch {
      return; // Placing it warns.
    }
    const pointer = `/ext/org.peppol/unmapped/${i}`;
    const isA = (local: string) => el.ns === NS.cac && el.local === local;
    const offList = new Set<string>();
    const categoriesIn = (node: XmlElement) => {
      if (
        node.ns === NS.cac &&
        (node.local === "TaxCategory" || node.local === "ClassifiedTaxCategory")
      ) {
        const id = categoryIdOf(node);
        if (!PINT_CATEGORIES.has(id)) offList.add(id);
      }
      for (const c of node.children) if (c.kind === "element") categoriesIn(c);
    };
    categoriesIn(el);
    for (const id of offList)
      out.push({
        rule: "aligned-ibrp-cl-01-aunz",
        reason: "invalid_value",
        kind: "structural",
        pointers: [pointer],
        message: `The kept fragment at ${path} has tax category "${id}", which isn't one PINT A-NZ uses (S, Z, E, G or O)`,
      });
    const lineStep = `/${root}/cac:${root}Line\\[(\\d+)\\]`;
    const placedAt = keptPath(path);
    const lineAt = (re: string) => new RegExp(`^${lineStep}${re}$`).exec(placedAt);
    const acAt = (re: string) =>
      new RegExp(`^/${root}/cac:AllowanceCharge\\[(\\d+)\\]${re}$`).exec(placedAt);

    if (/\/cac:(?:Withholding)?TaxTotal\[\d+\]/.test(placedAt)) {
      // Every scheme in it, of a subtotal's category or its own.
      const schemes: (string | null)[] = [];
      const visit = (node: XmlElement) => {
        if (node.ns === NS.cac && node.local === "TaxScheme") {
          schemes.push(schemeIdOf(node));
          return;
        }
        for (const c of node.children) if (c.kind === "element") visit(c);
      };
      visit(el);
      const row = new RegExp(`^/${root}/cac:TaxTotal\\[1\\]/cac:TaxSubtotal\\[(\\d+)\\]/`).exec(
        placedAt,
      );
      for (const id of new Set(schemes)) {
        if (id === "GST") continue;
        if (row !== null && inRange(Number(row[1]), (doc.taxes ?? []).length)) {
          const n = Number(row[1]);
          out.push(
            notGstEntry(
              "aligned-ibrp-047-aunz",
              [pointer, `/taxes/${n - 1}`],
              `Tax breakdown ${n}'s kept tax scheme ${schemeText(id)}, ${tail}`,
            ),
          );
        } else
          out.push(
            notGstEntry(
              "aligned-ibrp-047-aunz",
              [pointer],
              `A kept tax subtotal${id === null ? "'s scheme" : ""} ${schemeText(id)}, ${tail}`,
            ),
          );
      }
      // A subtotal in another scheme also fails the GST rate rule (048), and
      // the GST amount rule (051) unless its tax amount is zero (observed).
      const subtotals: XmlElement[] = [];
      const findRows = (node: XmlElement) => {
        if (node.ns === NS.cac && node.local === "TaxSubtotal") subtotals.push(node);
        else for (const c of node.children) if (c.kind === "element") findRows(c);
      };
      findRows(el);
      const others = subtotals.filter((st) => {
        const category = st.children.find(
          (c): c is XmlElement =>
            c.kind === "element" && c.ns === NS.cac && c.local === "TaxCategory",
        );
        const scheme = category?.children.find(
          (c): c is XmlElement =>
            c.kind === "element" && c.ns === NS.cac && c.local === "TaxScheme",
        );
        return scheme !== undefined && schemeIdOf(scheme) !== "GST";
      });
      if (others.length > 0)
        out.push(
          notGstEntry(
            "aligned-ibrp-048-aunz",
            [pointer],
            `A kept tax subtotal in another scheme has no GST rate`,
          ),
        );
      if (others.some((st) => !isZeroAmount(rowTaxAmount(st))))
        out.push(
          notGstEntry(
            "aligned-ibrp-051-aunz",
            [pointer],
            `A kept tax subtotal in another scheme has a tax amount, which isn't GST on its taxable amount`,
          ),
        );
      return;
    }

    // A scheme kept inside an item's own category.
    if (isA("TaxScheme")) {
      const id = schemeIdOf(el);
      if (id === "GST") return;
      const line = lineAt(
        "/cac:Item\\[1\\]/cac:ClassifiedTaxCategory\\[1\\]/cac:TaxScheme\\[\\d+\\]",
      );
      if (line !== null && inRange(Number(line[1]), lines)) {
        const n = Number(line[1]);
        out.push(
          notGstEntry(
            "aligned-ibrp-050-aunz",
            [pointer, `/lines/${n - 1}/tax`],
            `Line ${n}'s kept tax scheme ${schemeText(id)}, ${tail}`,
          ),
        );
      }
      const ac = acAt("/cac:TaxCategory\\[1\\]/cac:TaxScheme\\[\\d+\\]");
      if (ac !== null && inRange(Number(ac[1]), acs.length)) {
        const n = Number(ac[1]);
        const charge = acs[n - 1]?.kind === "charge";
        out.push(
          notGstEntry(
            charge ? "aligned-ibrp-037-aunz" : "aligned-ibrp-032-aunz",
            [pointer, `/allowances_charges/${n - 1}/tax`],
            `Document ${charge ? "charge" : "allowance"} ${n}'s kept tax scheme ${schemeText(id)}, ${tail}`,
          ),
        );
      }
      return;
    }

    // A second category kept on a line: aligned-ibrp-059 allows one.
    if (isA("ClassifiedTaxCategory")) {
      const line = lineAt("/cac:Item\\[1\\]/cac:ClassifiedTaxCategory\\[\\d+\\]");
      if (line === null) return;
      const n = Number(line[1]);
      out.push({
        rule: "aligned-ibrp-059",
        reason: "invalid_value",
        kind: "structural",
        pointers: inRange(n, lines) ? [pointer, `/lines/${n - 1}/tax`] : [pointer],
        message: `Line ${n} would have a second tax category, kept as received: PINT A-NZ allows one`,
      });
      return;
    }

    // A whole line kept.
    if ((isA("InvoiceLine") || isA("CreditNoteLine")) && lineAt("") !== null) {
      const n = Number(lineAt("")?.[1]);
      const categories = childrenNamed(
        childrenNamed(el, NS.cac, "Item")[0],
        NS.cac,
        "ClassifiedTaxCategory",
      );
      if (categories.length > 0 && !categories.some(inGst)) {
        const [first] = childrenNamed(categories[0], NS.cac, "TaxScheme");
        out.push(
          notGstEntry(
            "aligned-ibrp-050-aunz",
            [pointer],
            `Kept line ${n}'s tax scheme ${schemeText(first === undefined ? null : schemeIdOf(first))}, ${tail}`,
          ),
        );
      }
      if (categories.length > 1)
        out.push({
          rule: "aligned-ibrp-059",
          reason: "invalid_value",
          kind: "structural",
          pointers: [pointer],
          message: `Kept line ${n} has ${categories.length} tax categories: PINT A-NZ allows one`,
        });
      return;
    }

    // A whole document allowance or charge kept: its own ChargeIndicator, an
    // xs:boolean, says which.
    if (isA("AllowanceCharge") && acAt("") !== null) {
      const n = Number(acAt("")?.[1]);
      const categories = childrenNamed(el, NS.cac, "TaxCategory");
      if (categories.length === 0 || categories.some(inGst)) return;
      const [indicator] = childrenNamed(el, NS.cbc, "ChargeIndicator");
      const flag = indicator === undefined ? "" : xmlTrim(textOf(indicator));
      // An xs:boolean: another is refused above.
      const charge = flag === "true" || flag === "1";
      const [first] = childrenNamed(categories[0], NS.cac, "TaxScheme");
      out.push(
        notGstEntry(
          charge ? "aligned-ibrp-037-aunz" : "aligned-ibrp-032-aunz",
          [pointer],
          `Kept document ${charge ? "charge" : "allowance"} ${n}'s tax scheme ${schemeText(first === undefined ? null : schemeIdOf(first))}, ${tail}`,
        ),
      );
    }
  });
  return out;
}

/** A tax subtotal's own TaxAmount, as printed. */
function rowTaxAmount(subtotal: XmlElement): string | undefined {
  const amount = subtotal.children.find(
    (c): c is XmlElement => c.kind === "element" && c.ns === NS.cbc && c.local === "TaxAmount",
  );
  return amount === undefined ? undefined : textOf(amount);
}

/** True for a printed amount that reads as zero. */
function isZeroAmount(text: string | undefined): boolean {
  const amount = text === undefined ? null : parseDecimal(xmlTrim(text));
  return amount !== null && amount.units === 0n;
}

function notGstEntry(rule: string, pointers: string[], message: string): RefusalEntry {
  return { rule, reason: "tax_not_gst", kind: "structural", pointers, message };
}

/**
 * A kept allowance or charge whose ChargeIndicator the rules refuse, where
 * the schema passes it as an xs:boolean:
 * - 1 or 0: PINT A-NZ 1.1.4 tests it as true or false (ibr-082); 1.1.3's
 *   rule doesn't reach it, so there it is written as given;
 * - under a Price, anything but false (ibr-083), at both targets.
 * One refusal for each rule, at every kept fragment `written` selects that
 * holds one.
 */
function keptIndicators(
  target: Target,
  fragments: readonly UnmappedFragment[],
  written: (path: string, i: number) => boolean,
): RefusalEntry[] {
  const found = { "ibr-082": [] as string[], "ibr-083": [] as string[] };
  /** The rules an allowance or charge in this tree fails, its parent a Price or not. */
  const fails = (el: XmlElement, inPrice: boolean, out: Set<keyof typeof found>) => {
    if (el.ns === NS.cac && el.local === "AllowanceCharge") {
      const flags = childrenNamed(el, NS.cbc, "ChargeIndicator").map((c) => xmlTrim(textOf(c)));
      if (target !== "pint-aunz@1.1.3" && flags.some((f) => f === "1" || f === "0"))
        out.add("ibr-082");
      if (inPrice && flags.some((f) => f !== "false")) out.add("ibr-083");
    }
    const price = el.ns === NS.cac && el.local === "Price";
    for (const c of el.children) if (c.kind === "element") fails(c, price, out);
    return out;
  };
  fragments.forEach((fragment, i) => {
    // One of another shape is refused by type already; an attribute holds none.
    if (typeof fragment?.path !== "string" || typeof fragment.xml !== "string") return;
    if (fragment.path.includes("/@") || !written(fragment.path, i)) return;
    let el: XmlElement;
    try {
      el = parseXml(fragment.xml);
    } catch {
      return; // Placing it warns.
    }
    const parent = fragment.path.slice(0, fragment.path.lastIndexOf("/"));
    const inPrice = /\/cac:Price(\[\d+\])?$/.test(parent);
    for (const rule of fails(el, inPrice, new Set()))
      found[rule].push(`/ext/org.peppol/unmapped/${i}`);
  });
  const messages = {
    "ibr-082":
      "A kept allowance or charge's ChargeIndicator is 1 or 0: PINT A-NZ 1.1.4 needs true or false",
    "ibr-083": "A kept price allowance's ChargeIndicator isn't false: PINT A-NZ needs false there",
  };
  return (["ibr-082", "ibr-083"] as const).flatMap((rule) =>
    found[rule].length === 0
      ? []
      : [
          {
            rule,
            reason: "invalid_value" as const,
            kind: "structural" as const,
            pointers: found[rule],
            message: messages[rule],
          },
        ],
  );
}

/** Place each kept fragment under the parent its path names; returns each element placed, by index. */
function placeFragments(
  root: XmlElement,
  fragments: readonly UnmappedFragment[],
  warn: (code: string, detail: string, pointer?: string) => void,
): Map<number, { el: XmlElement; parent: XmlElement }> {
  const placed = new Map<number, { el: XmlElement; parent: XmlElement }>();
  const byPath = new Map<string, XmlElement>();
  walkPaths(root, `/${root.local}`, root.ns, (el, path) => byPath.set(path, el));
  fragments.forEach((fragment, i) => {
    const pointer = `/ext/org.peppol/unmapped/${i}`;
    const at = fragment.path.lastIndexOf("/@");
    if (at !== -1) {
      const target = byPath.get(fragment.path.slice(0, at));
      // Read as the checks read it; one that isn't a well-formed attribute is refused before this.
      const attribute = keptAttribute(fragment);
      if (target === undefined || typeof attribute !== "object") {
        warn(
          "W_UNMAPPED_NOT_PLACED",
          `Unmapped attribute ${fragment.path} has no place in the output`,
          pointer,
        );
        return;
      }
      // Named as the path names it (the writer declares an xsi prefix); the serializer escapes the value.
      const { ns, local, value } = attribute;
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
      const el = parseXml(fragment.xml);
      parent.children.push(el);
      placed.set(i, { el, parent });
    } catch (error) {
      if (!(error instanceof PeppolXmlError)) throw error;
      warn(
        "W_UNMAPPED_NOT_PLACED",
        `Unmapped element ${fragment.path} is not well-formed XML`,
        pointer,
      );
    }
  });
  return placed;
}

// Each aggregate type's child order, and each aggregate element's type, from the
// UBL 2.1 schemas (ubl-schema.ts). As Maps, so an element named after an
// Object.prototype member is no type.
const ORDER: ReadonlyMap<string, readonly string[]> = new Map(
  Object.entries(UBL_MODELS).map(([type, model]) => [
    type,
    model.split(" ").map((entry) => entry.replace(/[?*+]$/, "")),
  ]),
);
const ELEMENT_TYPE: ReadonlyMap<string, string> = new Map(Object.entries(UBL_AGGREGATE_TYPES));

/**
 * Put children in UBL schema order; elements the order doesn't know go last,
 * in their order. Inside a kept element nothing is moved.
 */
function sortTree(el: XmlElement, type: string | undefined, kept: ReadonlySet<XmlElement>): void {
  const order = type === undefined ? undefined : ORDER.get(type);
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
    const childType = ELEMENT_TYPE.get(stepName(child, ""));
    if (childType !== undefined && !kept.has(child)) sortTree(child, childType, kept);
  }
}

/**
 * The kept tax totals at the document's root with a breakdown, by their
 * fragment's pointer: each a second beside the output's (aligned-ibrp-021).
 * The parent its path names places it, whatever its last step says. One at
 * the other root isn't placed, and doesn't count; placing it warns. Nor does
 * a fragment that can't be read.
 */
function keptBreakdowns(
  doc: IDoc,
  root: "Invoice" | "CreditNote",
  refused: ReadonlySet<number>,
): string[] {
  const totals: string[] = [];
  (doc.ext?.["org.peppol"]?.unmapped ?? []).forEach((fragment, i) => {
    if (refused.has(i)) return;
    // One of another shape is refused by type already.
    if (typeof fragment?.path !== "string" || typeof fragment.xml !== "string") return;
    // An attribute is no tax total.
    if (fragment.path.includes("/@")) return;
    if (fragment.path.slice(0, fragment.path.lastIndexOf("/")) !== `/${root}`) return;
    let el: XmlElement;
    try {
      el = parseXml(fragment.xml);
    } catch {
      return; // Placing it warns.
    }
    if (el.ns !== NS.cac || el.local !== "TaxTotal") return;
    if (
      el.children.some((c) => c.kind === "element" && c.ns === NS.cac && c.local === "TaxSubtotal")
    )
      totals.push(`/ext/org.peppol/unmapped/${i}`);
  });
  return totals;
}
