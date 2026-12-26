/**
 * Bookkee JSON → UBL, send-strict.
 *
 */
import { isValidAbn, isValidNzbn, normaliseAbn, normaliseNzbn } from "@nexustech/au-business";
import {
  type ArithmeticFailure,
  categoryCode,
  checkArithmetic,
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
  LineTax,
  Party,
  PaymentMeans,
  SchemedId,
  Tax,
  TaxBreakdown,
  Totals,
  UnmappedFragment,
} from "./document";
import { PeppolXmlError } from "./errors";
import {
  centsOf,
  derivedOfMovable,
  groupsOf,
  type Item,
  itemsOf,
  moveNets,
  type RateGroup,
  shareOf,
} from "./items";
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
import { NS, parseStepName, stepName, type XmlAttribute, type XmlElement } from "./xml/tree";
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
  /**
   * No GST total is printed and the lines' nets add up to the total, with a
   * rate that has GST: the GST is unknown, not none. The caller gives it.
   */
  | "totals_incomplete"
  /** A GST label is on the page but no amount was read beside it. A layout fault. */
  | "gst_amount_unread"
  /**
   * A GST over two or more rates that its lines don't fix, with no breakdown
   * printed, is more than rounding, a cent a rate, from the rows' taxable
   * amount × rate (ibg-23): the caller gives the rows.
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
  return typeof value !== "string" ? undefined : (parseDecimal(value) ?? undefined);
}

/** An identifier, and where it is in the input; `option` when it came from an option instead. */
type Ref = { scheme: string; value: string; pointer: string; option?: string };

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

const ZERO_CENTS: Decimal = { units: 0n, scale: 2 };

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
 * is missing, or the totals don't add up as PINT A-NZ tests them (ibr-co-10
 * to ibr-co-16 exactly).
 *
 * It does not validate: run the Rust validator on the UBL. Pure: no I/O, no
 * clock, no network. Pass `target`, or `conversionDate` to pick the version
 * mandatory that day.
 */
let secondPass = false;

/** The totals and what each, left out, is worked out from. */
const WORKED_FROM: Record<string, string[]> = {
  lines: ["items"],
  net: ["items", "lines", "allowances", "charges", "total", "tax"],
  tax: ["rows", "items", "total", "net"],
  total: ["net", "tax"],
  due: ["total", "paid", "rounding"],
};
/** The figures each sum rule tests; any other sum rule tests them all. */
const SUM_INPUTS: Record<string, string[]> = {
  "ibr-co-10": ["lines", "items"],
  "ibr-co-11": ["allowances", "items"],
  "ibr-co-12": ["charges", "items"],
  "ibr-co-13": ["net", "lines", "allowances", "charges", "items"],
  "ibr-co-14": ["tax", "rows", "items"],
  "ibr-co-15": ["net", "tax", "total"],
  "ibr-co-16": ["due", "total", "paid", "rounding"],
};
// The breakdown rules test the rows and the items, and the GST total when
// the rows come from it; the other sum rules all the GST-exclusive figures.
const ROW_FIGURES = ["items", "rows", "tax"];
const ROW_RULE =
  /^(ibt-11[67]|ibg-23|aligned-ibrp-0(48|51)-aunz|aligned-ibrp-[szego]-0[189]-aunz)$/;
const OTHER_FIGURES = ["items", "rows", "lines", "allowances", "charges", "net", "tax", "total"];
const SUM_RULE =
  /^(ibr-co-1[0-6]|ibt-1(0[6-9]|1[0-7])|ibg-23|aligned-ibrp-0(48|51)-aunz|aligned-ibrp-[szego]-0[189]-aunz)$/;

/**
 * The refusals of a document whose figures at `bad` aren't decimals, from
 * the checks that use none of them: run on the document without them.
 */
function independentOf(
  document: BookkeeDocument,
  bad: readonly string[],
  options: ToUblOptions,
): RefusalEntry[] {
  const clean = structuredClone(document) as unknown as Record<string, unknown>;
  const badFigures = new Set<string>();
  for (const pointer of bad) {
    const keys = pointer.split("/").slice(1);
    let at: unknown = clean;
    for (const key of keys.slice(0, -1)) at = (at as Record<string, unknown> | undefined)?.[key];
    if (typeof at === "object" && at !== null)
      delete (at as Record<string, unknown>)[keys.at(-1) as string];
    if (keys[0] === "totals") badFigures.add(keys[1] as string);
    else if (keys[0] === "taxes") badFigures.add("rows");
    else if (!/\/(unit_price|quantity|base_quantity)$/.test(pointer)) badFigures.add("items");
  }
  const printed = (document.totals ?? {}) as Record<string, unknown>;
  const uses = (rule: string): Set<string> => {
    const out = new Set<string>();
    const add = (figure: string) => {
      if (out.has(figure)) return;
      out.add(figure);
      if (printed[figure] === undefined) for (const from of WORKED_FROM[figure] ?? []) add(from);
    };
    for (const figure of SUM_INPUTS[rule] ?? (ROW_RULE.test(rule) ? ROW_FIGURES : OTHER_FIGURES))
      add(figure);
    return out;
  };
  let result: ToUblResult | Refusal;
  secondPass = true;
  try {
    result = toUbl(clean as unknown as BookkeeDocument, options);
  } finally {
    secondPass = false;
  }
  if (result.ok) return [];
  // An item with a bad figure is the bad one's: its own checks are out too.
  const items = bad
    .filter((b) => !/\/(unit_price|quantity|base_quantity)$/.test(b))
    .map(
      (b) =>
        /^(\/lines\/\d+(?:\/allowances_charges\/\d+)?|\/allowances_charges\/\d+)\//.exec(b)?.[1],
    )
    .filter((b): b is string => b !== undefined);
  const about = (pointer: string) =>
    [...bad, ...items].some(
      (b) => pointer === b || pointer.startsWith(`${b}/`) || b.startsWith(`${pointer}/`),
    );
  return result.refusals.filter(
    (r) =>
      !r.pointers.some(about) &&
      !(SUM_RULE.test(r.rule) && [...uses(r.rule)].some((figure) => badFigures.has(figure))),
  );
}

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
  // \`rule\`: the PINT rule that fires when the term is left out, when one does.
  const missing = (ibt: string, pointer: string, what: string, rule = ibt) =>
    refuse(rule, "missing_term", [pointer], `${what} (${ibt}) is missing and can't be derived`);
  const warn = (code: string, detail: string, pointer?: string) =>
    report.warnings.push(pointer === undefined ? { code, detail } : { code, detail, pointer });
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
          "ibr-cl-01",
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

  // A value outside the types (null, or a list, object or string of the wrong
  // kind) is refused at its pointer (invalid_value) and read as absent, or a
  // list entry as an empty one so the other entries keep their pointers.
  // Nothing else is refused for it alone.
  const shapeBad: string[] = [];
  // The pointers whose refusals follow from a bad value alone.
  const shapeCovered: string[] = [];
  const shapeRefusals = new Set<RefusalEntry>();
  const rawAcs = (doc as { allowances_charges?: unknown }).allowances_charges;
  const kindAt = (i: string) =>
    Array.isArray(rawAcs) && (rawAcs[Number(i)] as { kind?: unknown } | null)?.kind === "charge"
      ? "charge"
      : "allowance";
  // The business term the value belongs to.
  const termAt = (pointer: string): string => {
    let m = /^\/lines\/\d+\/allowances_charges(?:\/\d+)?(\/[a-z_]+)?/.exec(pointer);
    if (m) return m[1] === undefined ? "ibg-27" : "ibt-151";
    m = /^\/lines(?:\/\d+)?(\/[a-z_]+)?/.exec(pointer);
    if (m) return m[1] === undefined ? "ibg-25" : m[1] === "/tax" ? "ibt-151" : "ibt-153";
    m = /^\/allowances_charges(?:\/(\d+))?(\/[a-z_]+)?/.exec(pointer);
    if (m) {
      const charge = m[1] !== undefined && kindAt(m[1]) === "charge";
      if (m[2] === "/tax") return charge ? "ibt-102" : "ibt-095";
      if (m[2] === "/reason" || m[2] === "/reason_code") return charge ? "ibt-104" : "ibt-097";
      return charge ? "ibg-21" : "ibg-20";
    }
    if (pointer.startsWith("/taxes")) return /^\/taxes\/\d+\//.test(pointer) ? "ibt-118" : "ibg-23";
    return "ibg-22";
  };
  const badShape = (pointer: string, what: string) => {
    shapeBad.push(pointer);
    shapeCovered.push(pointer);
    // A tax with no category or rate has none; a line with no description,
    // no item name.
    const m = /^(.*)\/(?:tax\/(?:category|rate)|description)$/.exec(pointer);
    if (m) shapeCovered.push(pointer.endsWith("/description") ? `${m[1]}/item` : `${m[1]}/tax`);
    refuse(
      termAt(pointer),
      "invalid_value",
      [pointer],
      `${what} isn't a value the document types allow`,
    );
    shapeRefusals.add(refusals[refusals.length - 1] as RefusalEntry);
  };
  const isObject = (v: unknown): v is Record<string, unknown> =>
    typeof v === "object" && v !== null && !Array.isArray(v);
  const objectOr = <T>(v: unknown, pointer: string, what: string): T | undefined => {
    if (v === undefined) return undefined;
    if (isObject(v)) return v as T;
    badShape(pointer, what);
    return undefined;
  };
  const listOf = <T>(
    v: unknown,
    pointer: string,
    what: string,
    entry: (x: Record<string, unknown>, at: string) => T,
  ): T[] | undefined => {
    if (v === undefined) return undefined;
    if (!Array.isArray(v)) {
      badShape(pointer, what);
      return undefined;
    }
    return v.map((x, i) => {
      const at = `${pointer}/${i}`;
      if (isObject(x)) return entry(x, at);
      badShape(at, `${what}: entry ${i + 1}`);
      return entry({}, at);
    });
  };
  const strings = (x: Record<string, unknown>, at: string, keys: readonly string[]) => {
    let out = x;
    for (const key of keys) {
      if (out[key] !== undefined && typeof out[key] !== "string") {
        badShape(`${at}/${key}`, `The ${key.replace("_", " ")}`);
        const { [key]: _drop, ...rest } = out;
        out = rest;
      }
    }
    return out;
  };
  const taxOf = (x: Record<string, unknown>, at: string) => {
    if (!("tax" in x)) return x;
    const tax = objectOr<Record<string, unknown>>(x.tax, `${at}/tax`, "The tax");
    const { tax: _drop, ...rest } = x;
    return tax === undefined
      ? rest
      : { ...rest, tax: strings(tax, `${at}/tax`, ["category", "rate"]) };
  };
  const acShape = (x: Record<string, unknown>, at: string) =>
    taxOf(strings(x, at, ["kind", "reason", "reason_code"]), at);
  {
    const raw = doc as unknown as Record<string, unknown>;
    const lines = listOf(raw.lines, "/lines", "The lines", (x, at) => {
      let line = taxOf(strings(x, at, ["description"]), at);
      if ("item" in line) {
        const item = objectOr<Record<string, unknown>>(line.item, `${at}/item`, "The item");
        const { item: _drop, ...rest } = line;
        line = item === undefined ? rest : { ...rest, item: strings(item, `${at}/item`, ["name"]) };
      }
      const acs = listOf(
        line.allowances_charges,
        `${at}/allowances_charges`,
        "The line's allowances and charges",
        acShape,
      );
      const { allowances_charges: _drop, ...rest } = line;
      return acs === undefined ? rest : { ...rest, allowances_charges: acs };
    });
    const acs = listOf(
      raw.allowances_charges,
      "/allowances_charges",
      "The allowances and charges",
      acShape,
    );
    const taxes = listOf(raw.taxes, "/taxes", "The tax breakdown", (x, at) =>
      strings(x, at, ["category", "rate"]),
    );
    const totals = objectOr<BookkeeDocument["totals"]>(raw.totals, "/totals", "The totals");
    if (shapeBad.length > 0) {
      const { lines: _l, allowances_charges: _a, taxes: _t, totals: _s, ...rest } = doc;
      doc = {
        ...rest,
        ...(lines === undefined ? {} : { lines: lines as unknown as Line[] }),
        ...(acs === undefined ? {} : { allowances_charges: acs as unknown as AllowanceCharge[] }),
        ...(taxes === undefined ? {} : { taxes: taxes as unknown as TaxBreakdown[] }),
        ...(totals === undefined ? {} : { totals }),
      };
    }
  }

  const unsafe: string[] = [];
  const { bookkeeping: _b, evidence: _e, ext: _x, ...written } = doc;
  unsafeStrings(written, "", unsafe);
  unsafeStrings(peppol?.unmapped ?? [], "/ext/org.peppol/unmapped", unsafe);
  for (const pointer of unsafe) {
    refuse("xml-char", "invalid_value", [pointer], "The value has a character XML can't hold");
  }

  // --- Decimals ---------------------------------------------------------------
  const currency = doc.currency;
  const minor = (currency === undefined ? undefined : currencyMinorUnits(currency)) ?? 2;
  const checkMoney = (value: string | undefined, pointer: string) => {
    if (value === undefined) return;
    if (typeof value !== "string" || !isDecimalString(value))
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
    if (value !== undefined && (typeof value !== "string" || !isDecimalString(value))) {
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
    checkMoney(ac.total, `${pointer}/total`);
    checkMoney(ac.tax?.amount, `${pointer}/tax/amount`);
    checkMoney(ac.base, `${pointer}/base`);
    checkDecimal(ac.percent, `${pointer}/percent`);
    checkDecimal(ac.tax?.percent, `${pointer}/tax/percent`);
  };
  (doc.allowances_charges ?? []).forEach((ac, i) => {
    checkAc(ac, `/allowances_charges/${i}`);
  });
  (doc.lines ?? []).forEach((line, i) => {
    checkMoney(line.net, `/lines/${i}/net`);
    checkMoney(line.total, `/lines/${i}/total`);
    checkMoney(line.tax?.amount, `/lines/${i}/tax/amount`);
    checkDecimal(line.quantity, `/lines/${i}/quantity`);
    checkDecimal(line.unit_price, `/lines/${i}/unit_price`);
    checkDecimal(line.base_quantity, `/lines/${i}/base_quantity`);
    checkDecimal(line.tax?.percent, `/lines/${i}/tax/percent`);
    (line.allowances_charges ?? []).forEach((ac, j) => {
      checkAc(ac, `/lines/${i}/allowances_charges/${j}`);
    });
  });
  const decimalsOk = refusals.every(
    (r) => r.reason !== "not_a_decimal" && r.reason !== "too_many_decimals",
  );

  // --- Light invoices: the invoice number, and the terms each needs ---------------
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

  // --- Lines and document allowances and charges: checks ---------------------------
  const includesTax = doc.totals?.prices_include_tax === true;
  // The 0.2.x reading (deprecated): with prices_include_tax, a line with no
  // total and no GST holds its GST-inclusive amount in net, and its price is
  // GST-inclusive. For a line that gives its total or GST, the flag is a
  // record only: its price and the line total are checked as given.
  const legacyLine = (line: Line) =>
    includesTax && line.total === undefined && line.tax?.amount === undefined;
  const legacy = (doc.lines ?? []).some(legacyLine);
  // Z, E and G have a rate of 0 when none is given.
  const zeroRated = (tax: LineTax | undefined, pointer: string, ibt: string) => {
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
  const rateOf = (tax: Tax | undefined, at: string, rule: string, what: string) => {
    const code = categoryCode(tax);
    const percent = dec(tax?.percent);
    if (code === undefined || percent === undefined) return;
    // PINT A-NZ gives O no rate (aligned-ibrp-o-05 to -07): a rate of 0 is
    // left out, any other contradicts the category.
    if (code === "O") {
      if (percent.units === 0n)
        derive({
          ibt: rule === "05" ? "ibt-152" : rule === "06" ? "ibt-096" : "ibt-103",
          value: "",
          reason: "Category O: a rate of 0 is left out, as PINT A-NZ gives O no rate",
          pointer: `${at}/tax/percent`,
        });
      else
        refuse(
          `aligned-ibrp-o-${rule}-aunz`,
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
  const baseTimesPercent = (ac: AllowanceCharge, at: string, what: string) => {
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
    if (code === undefined) {
      refuse(
        "aligned-ibrp-050-aunz",
        "missing_tax_category",
        [`${p}/tax`],
        `Line ${i + 1} has no tax category (ibt-151) that PINT A-NZ can write`,
      );
    } else if (
      code !== undefined &&
      !["O", "Z", "E", "G"].includes(code) &&
      line.tax?.percent === undefined
    ) {
      missing("ibt-152", `${p}/tax/percent`, `Line ${i + 1}'s tax rate`);
    }
    rateOf(line.tax, p, "05", `Line ${i + 1}`);
    if (line.net === undefined && line.total === undefined)
      missing("ibt-131", `${p}/net`, `Line ${i + 1}'s net amount`);
    if (
      line.quantity === undefined &&
      (line.unit_price !== undefined || line.base_quantity !== undefined)
    ) {
      missing("ibt-129", `${p}/quantity`, `Line ${i + 1}'s quantity`);
    }
    const baseQty = decimalsOk ? dec(line.base_quantity) : undefined;
    if (baseQty !== undefined && baseQty.units <= 0n) {
      refuse(
        "ibr-087",
        "invalid_value",
        [`${p}/base_quantity`],
        `Line ${i + 1}'s base quantity is ${line.base_quantity}; it must be above zero`,
      );
    }
    if (line.base_unit_code !== undefined) {
      const unitCode = unitCodeOf(line);
      if (line.base_unit_code !== unitCode) {
        refuse(
          "ibr-088",
          "invalid_value",
          [`${p}/base_unit_code`, `${p}/unit_code`],
          `Line ${i + 1}'s base quantity unit is ${line.base_unit_code}; its quantity unit is ${unitCode}`,
        );
      }
    }
    if (line.item?.name === undefined && line.description === undefined) {
      missing("ibt-153", `${p}/item/name`, `Line ${i + 1}'s item name`);
    }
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
    if (code === undefined) {
      refuse(
        ac.kind === "charge" ? "aligned-ibrp-037-aunz" : "aligned-ibrp-032-aunz",
        "missing_tax_category",
        [`${p}/tax`],
        `Document ${ac.kind} ${i + 1} has no tax category`,
      );
    } else if (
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
    if (ac.amount === undefined && ac.total === undefined)
      missing(
        ac.kind === "charge" ? "ibt-099" : "ibt-092",
        `${p}/amount`,
        `Document ${ac.kind} ${i + 1}'s amount`,
      );
  });

  // A document allowance or charge in category O, or a printed O row that
  // no item uses, beside items in another category; O lines beside a document
  // allowance or charge, or a printed row no item uses, in another category:
  // PINT A-NZ allows O only on its own (aligned-ibrp-o-11 to -14). O lines
  // beside other lines, and their row, are issue #32.
  const oItems = [...lines, ...acs].some((x) => categoryCode(x.tax) === "O");
  // O lines beside a document allowance or charge in another category.
  const otherAcs = acs.some((ac) => {
    const code = categoryCode(ac.tax);
    return code !== undefined && code !== "O";
  });
  // Or beside a printed row in another category that no item uses.
  const used = new Set([...lines, ...acs].map((x) => categoryCode(x.tax)));
  const unusedOther = (doc.taxes ?? []).some((row) => {
    const code = categoryCode(row);
    return code !== undefined && code !== "O" && !used.has(code);
  });
  const outOfScope = [
    ...(otherAcs || unusedOther
      ? lines.flatMap((line, i) => (categoryCode(line.tax) === "O" ? [`/lines/${i}/tax`] : []))
      : []),
    ...acs.flatMap((ac, i) =>
      categoryCode(ac.tax) === "O" ? [`/allowances_charges/${i}/tax`] : [],
    ),
    ...(doc.taxes ?? []).flatMap((row, k) =>
      categoryCode(row) === "O" && !oItems ? [`/taxes/${k}`] : [],
    ),
  ];
  if (outOfScope.length > 0) {
    const others = (list: readonly { tax?: Tax }[], at: string, keep: (i: number) => boolean) =>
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

  // --- Each item's figures (issue #41) ----------------------------------------------
  // Each line and document allowance or charge gives its net, GST and total
  // in one of three forms; the rest follows by one fixed calculation.
  // Every item is checked; only an item whose own figures are all decimals
  // is refused here, and the figures go on only when all are.
  const malformed = new Set(
    refusals
      .filter((r) => r.reason === "not_a_decimal" || r.reason === "too_many_decimals")
      .flatMap((r) => {
        const m =
          /^(\/(?:lines|allowances_charges)\/\d+)\/(?:net|total|amount|tax\/amount|tax\/percent)$/.exec(
            r.pointers[0] ?? "",
          );
        return m === null ? [] : [m[1]];
      }),
  );
  const checkedItems = itemsOf(lines, acs, includesTax);
  for (const r of checkedItems.refusals) {
    const at = /^\/(?:lines|allowances_charges)\/\d+/.exec(r.pointers[0] ?? "")?.[0];
    if (at === undefined || !malformed.has(at)) refuse(r.rule, r.reason, r.pointers, r.message);
  }
  const resolved = decimalsOk ? checkedItems : undefined;
  const items = resolved?.items ?? [];
  const allItems =
    lines.length > 0 &&
    items.length === lines.length + acs.length &&
    items.every((item): item is Item => item !== undefined);
  const printed = doc.totals ?? {};
  const t: Totals = { ...printed };
  const printedRows: TaxBreakdown[] = doc.taxes ?? [];
  const gstUnread =
    printed.tax === undefined &&
    printedRows.length === 0 &&
    !hasIncludesGstStatement(doc) &&
    gstAmountUnread(doc);
  if (gstUnread)
    refuse(
      "ibt-110",
      "gst_amount_unread",
      ["/totals/tax"],
      "A GST label is on the page but no amount was read beside it: the GST field was not read",
    );
  // Form C given with only the percent: the nets may move by a cent an item
  // to meet the GST-exclusive total, which is the printed one, else the
  // total less the GST, else the items' totals less the GST.
  let netsRefused = false;
  // The rules already refused for the sums (a failed move, or missing rows):
  // not refused again.
  const movedRules = new Set<string>();
  if (allItems) {
    const list = items as Item[];
    const signed = (item: Item, d: Decimal) => (item.sign < 0n ? negate(d) : d);
    const sumOf = (f: (item: Item) => Decimal | undefined) => {
      const values = list.map((item) => f(item));
      return values.every((d) => d !== undefined)
        ? list.reduce((s, item, k) => add(s, signed(item, values[k] as Decimal)), ZERO)
        : undefined;
    };
    const [net, tax, total] = [dec(printed.net), dec(printed.tax), dec(printed.total)];
    const totals = sumOf((item) => item.total);
    const target =
      net ??
      (total !== undefined && tax !== undefined ? subtract(total, tax) : undefined) ??
      (totals !== undefined && tax !== undefined ? subtract(totals, tax) : undefined);
    // A rate with a printed row moves its items to meet the row's taxable
    // amount; the rates without one share what remains of the target.
    const rowOf = (item: Item) =>
      printedRows.findIndex(
        (row) =>
          categoryCode(row) === item.code &&
          dec(row.base) !== undefined &&
          (item.code === "O" || compare(dec(row.percent) ?? ZERO, item.rate ?? ZERO) === 0),
      );
    const parts = new Map<number, Item[]>();
    for (const item of list) parts.set(rowOf(item), [...(parts.get(rowOf(item)) ?? []), item]);
    const signedSum = (part: Item[], f: (item: Item) => Decimal) =>
      part.reduce((s, item) => add(s, signed(item, f(item))), ZERO);
    for (const [k, part] of [...parts.entries()].sort(([a], [b]) => b - a)) {
      if (!part.some((item) => item.movable)) continue;
      const rowBase = k < 0 ? undefined : (dec(printedRows[k]?.base) as Decimal);
      const rowBases = [...parts.keys()]
        .filter((j) => j >= 0)
        .reduce((s, j) => add(s, dec(printedRows[j]?.base) as Decimal), ZERO);
      const partTarget = rowBase ?? (target === undefined ? undefined : subtract(target, rowBases));
      if (partTarget === undefined) continue;
      const before = signedSum(part, (item) => item.net as Decimal);
      if (moveNets(part, partTarget)) continue;
      netsRefused = true;
      const from =
        rowBase !== undefined
          ? `tax breakdown ${k + 1}'s taxable amount`
          : net !== undefined
            ? "the GST-exclusive total"
            : total !== undefined
              ? "the total less the GST"
              : "the lines' totals less the GST";
      const at =
        rowBase !== undefined
          ? [`/taxes/${k}/base`]
          : net !== undefined
            ? ["/totals/net"]
            : [...(total === undefined ? [] : ["/totals/total"]), "/totals/tax"];
      const rest =
        rowBases.units === 0n || rowBase !== undefined
          ? ""
          : " less the printed rows' taxable amounts";
      // The rules the unmoved nets would fail: the row's taxable amount, the
      // GST-exclusive total, net + GST = total, or the GST total. Against a
      // printed GST-exclusive total, each of ibr-co-10 (a printed line total
      // that isn't the line nets) and ibr-co-13 (the net that isn't the line
      // total less allowances plus charges) that fails.
      const movedTotals = part.filter((item) => item.movable).map((item) => item.pointers.total);
      const rules: [string, string[]][] = [];
      if (rowBase !== undefined) rules.push(["ibt-116", at]);
      else if (net !== undefined) {
        const sumWhere = (keep: (item: Item) => boolean) =>
          list.filter(keep).reduce((s, item) => add(s, item.net as Decimal), ZERO);
        const lineSum = sumWhere((item) => item.kind === "line");
        const lineTotal = dec(printed.lines) ?? lineSum;
        const allowances = dec(printed.allowances) ?? sumWhere((item) => item.kind === "allowance");
        const charges = dec(printed.charges) ?? sumWhere((item) => item.kind === "charge");
        if (printed.lines !== undefined && compare(lineTotal, lineSum) !== 0) {
          refuse(
            "ibr-co-10",
            "arithmetic",
            ["/totals/lines", ...movedTotals],
            `The line nets, each GST-inclusive amount given with only its rate taken less its GST, sum to ${format(lineSum)}; the line total is ${format(lineTotal)}: more than a cent a line can move`,
          );
          movedRules.add("ibr-co-10");
        }
        if (
          compare(net, add(subtract(lineTotal, allowances), charges)) !== 0 ||
          !movedRules.has("ibr-co-10")
        )
          rules.push(["ibr-co-13", at]);
      } else rules.push([total !== undefined ? "ibr-co-15" : "ibr-co-14", at]);
      for (const [rule, pointers] of rules) {
        movedRules.add(rule);
        refuse(
          rule,
          "arithmetic",
          [...pointers, ...movedTotals],
          `The GST-exclusive nets${k < 0 && parts.size === 1 ? "" : k < 0 ? " at the rates with no printed row" : ` at the rate of tax breakdown ${k + 1}`}, less allowances and plus charges, sum to ${format(before)}, each GST-inclusive amount given with only its rate taken less its GST, total × r / (1 + r) rounded; ${from}${rest} is ${format(partTarget)}, ${format(abs(subtract(partTarget, before)))} away: more than a cent an item can move without taking a net to 0.00, to the other sign or past its GST-inclusive amount`,
        );
      }
    }
    report.derived.push(...derivedOfMovable(list));
  }
  for (const term of resolved?.derived ?? []) derive(term);
  // A document allowance or charge given by its total is written with its net.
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
  const open = groups.filter((g) => g.fixed === undefined);
  const percentOf = (g: RateGroup) => (g.rate === undefined ? "" : ` at ${format(g.rate)}%`);
  const fixedGst = groups.reduce(
    (s, g) => (g.fixed === undefined ? s : add(s, g.fixed)),
    ZERO_CENTS,
  );
  // A rate's row: its category, rate and code from its first item.
  const rowFor = (g: RateGroup, amount: Decimal): TaxBreakdown => {
    const tax = g.items[0]?.tax as LineTax;
    const row: TaxBreakdown = {
      category: tax.category,
      rate: tax.rate,
      base: format(round(g.base, 2)),
    };
    if (tax.code !== undefined) row.code = tax.code;
    if (g.code !== "O" && tax.percent !== undefined) row.percent = tax.percent;
    row.amount = format(amount);
    return row;
  };
  // Beside printed rows, a rate with none gets one after them. A fixed rate's
  // is its items' GST. One open rate's is what a printed GST total leaves:
  // with no GST total, or more than one such rate, it is refused (ibg-23).
  const unprinted =
    printedRows.length > 0 && allNets && allItems && !netsRefused
      ? groups.filter(
          (g) =>
            !printedRows.some(
              (row) =>
                categoryCode(row) === g.code &&
                // Z, E, G and O rows are per category, as PINT sums them.
                (["Z", "E", "G", "O"].includes(g.code) ||
                  compare(dec(row.percent) ?? ZERO, g.rate ?? ZERO) === 0),
            ),
        )
      : [];
  const fixedAdded = unprinted.filter((g) => g.fixed !== undefined);
  const openAdded = unprinted.filter((g) => g.fixed === undefined);
  const printedRowAmounts = printedRows.map((row) => dec(row.amount));
  // The GST total: printed, else the total less the GST-exclusive total,
  // printed or the exact sum of the items.
  const itemsNet = () =>
    (items as Item[]).reduce(
      (s, item) => add(s, item.sign < 0n ? negate(item.net as Decimal) : (item.net as Decimal)),
      ZERO,
    );
  const printedTax =
    dec(t.tax) ??
    (dec(t.total) === undefined || openAdded.length === 0
      ? undefined
      : subtract(dec(t.total) as Decimal, dec(t.net) ?? itemsNet()));
  let openAmount: Decimal | undefined;
  if (openAdded.length > 0) {
    if (
      openAdded.length === 1 &&
      printedTax !== undefined &&
      printedRowAmounts.every((a) => a !== undefined)
    ) {
      openAmount = subtract(
        subtract(printedTax, sum(printedRowAmounts as Decimal[])),
        fixedAdded.reduce((s, g) => add(s, g.fixed as Decimal), ZERO_CENTS),
      );
    } else if (printedRowAmounts.every((a) => a !== undefined)) {
      // (A printed row with no GST is refused already: what remains is unknown.)
      refuse(
        "ibg-23",
        "missing_term",
        ["/taxes", ...openAdded.flatMap((g) => g.items.map((item) => item.pointers.percent))],
        `The tax breakdown has no row${openAdded.length === 1 ? "" : "s"} for the lines${openAdded.map(percentOf).join(" and")}, whose GST they don't give${printedTax === undefined ? ", and no GST total or total is printed" : ""}: give the row${openAdded.length === 1 ? "" : "s"}`,
      );
    }
  }
  const addedRows = openAmount === undefined ? fixedAdded : [...fixedAdded, ...openAdded];
  const givenRows: TaxBreakdown[] = [
    ...printedRows,
    ...addedRows.map((g) => rowFor(g, g.fixed ?? (openAmount as Decimal))),
  ];
  addedRows.forEach((g, j) => {
    const k = printedRows.length + j;
    derive({
      ibt: "ibt-116",
      value: givenRows[k]?.base as string,
      reason: `A rate with no printed row: Σ its line nets${percentOf(g)}, less allowances and plus charges`,
      pointer: `/taxes/${k}/base`,
    });
    derive({
      ibt: "ibt-117",
      value: givenRows[k]?.amount as string,
      reason:
        g.fixed === undefined
          ? t.tax === undefined
            ? "A rate with no printed row: the total less the GST-exclusive total, less the printed rows and the GST of the other rates' lines"
            : "A rate with no printed row: the GST total less the printed rows and the GST of the other rates' lines"
          : g.code === "S"
            ? "A rate with no printed row: Σ the GST of its lines, less allowances and plus charges"
            : `A rate with no printed row: no GST in category ${g.code}`,
      pointer: `/taxes/${k}/amount`,
    });
  });
  if (acs.some((ac) => ac.kind === "allowance") && t.allowances === undefined)
    missing("ibt-107", "/totals/allowances", "The sum of allowances");
  if (acs.some((ac) => ac.kind === "charge") && t.charges === undefined)
    missing("ibt-108", "/totals/charges", "The sum of charges");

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
      } else if (qtyD !== undefined && (price === undefined || legacyLine(line))) {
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
          const derived = priceFor(gross, qtyD, dec(line.base_quantity) ?? ONE);
          const printed = dec(price);
          if (printed === undefined || compare(printed, derived) !== 0) {
            price = format(derived);
            derive({
              ibt: "ibt-146",
              value: price,
              reason:
                (legacyLine(line)
                  ? "GST-inclusive price: the GST-exclusive net ÷ the quantity"
                  : "No price: the net ÷ the quantity") +
                (line.base_quantity === undefined ? "" : " × the base quantity"),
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
    const [qtyD, priceD, baseD] = [dec(qty), dec(price), dec(line.base_quantity)];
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

  // --- The GST total ----------------------------------------------------------------
  // A rate's GST is fixed when every item at it gives or derives its GST
  // (forms B and C), or its category has none; otherwise it is open. Each
  // missing total is the exact sum, recorded as derived.
  let netTotal = t.net;
  let netFrom: "lines" | "totals" = "lines";
  if (netTotal === undefined && decimalsOk) {
    if (allItems) {
      netTotal = format(
        (items as Item[]).reduce(
          (s, item) =>
            item.sign < 0n ? subtract(s, item.net as Decimal) : add(s, item.net as Decimal),
          ZERO_CENTS,
        ),
      );
      derive({
        ibt: "ibt-109",
        value: netTotal,
        reason: "Σ line nets − allowances + charges",
        pointer: "/totals/net",
      });
    } else if (dec(t.total) !== undefined && dec(t.tax) !== undefined) {
      netTotal = format(subtract(dec(t.total) as Decimal, dec(t.tax) as Decimal));
      netFrom = "totals";
      derive({
        ibt: "ibt-109",
        value: netTotal,
        reason: "The total less the GST",
        pointer: "/totals/net",
      });
    }
  }
  const workedOf = (g: RateGroup) => shareOf(g).worked;
  let taxTotal = t.tax;
  let taxFrom: "tax" | "rows" | "net" | "lines" = "tax";
  if (taxTotal === undefined && decimalsOk && !gstUnread) {
    const rowAmounts = givenRows.map((row) => dec(row.amount));
    const [netD, totalD] = [dec(netTotal), dec(t.total)];
    if (givenRows.length > 0 && rowAmounts.every((a) => a !== undefined)) {
      taxTotal = format(sum(rowAmounts as Decimal[]));
      taxFrom = "rows";
      derive({
        ibt: "ibt-110",
        value: taxTotal,
        reason: "Σ tax breakdown amounts",
        pointer: "/totals/tax",
      });
    } else if (t.net !== undefined && totalD !== undefined) {
      // The printed total less the printed GST-exclusive total.
      taxTotal = format(subtract(totalD, dec(t.net) as Decimal));
      taxFrom = "net";
      derive({
        ibt: "ibt-110",
        value: taxTotal,
        reason: "The total less the GST-exclusive total",
        pointer: "/totals/tax",
      });
    } else if (netD !== undefined && totalD !== undefined) {
      // The printed total less the GST-exclusive total, printed or the exact
      // sum of the items.
      if (compare(totalD, netD) === 0 && open.length > 0) {
        // Line nets that add up to the total, with no GST printed: an unread
        // GST is unknown, not none.
        refuse(
          "ibt-110",
          "totals_incomplete",
          ["/totals/tax"],
          "The lines add up to the total and no GST is printed: the GST is unknown, not none. Give the GST total",
        );
      } else {
        taxTotal = format(subtract(totalD, netD));
        taxFrom = "net";
        derive({
          ibt: "ibt-110",
          value: taxTotal,
          reason: "The total less the GST-exclusive total",
          pointer: "/totals/tax",
        });
      }
    } else if (allItems && open.length === 0) {
      taxTotal = format(fixedGst);
      taxFrom = "lines";
      derive({
        ibt: "ibt-110",
        value: taxTotal,
        reason: "Σ the GST of the lines, less allowances and plus charges",
        pointer: "/totals/tax",
      });
    } else if (hasIncludesGstStatement(doc)) {
      // The total is stated to include GST, and no GST amount is printed.
      missing("ibt-110", "/totals/tax", "The GST amount the total is stated to include");
    } else if (allItems) {
      taxTotal = format(open.reduce((s, g) => add(s, workedOf(g)), fixedGst));
      taxFrom = "lines";
      derive({
        ibt: "ibt-110",
        value: taxTotal,
        reason:
          "The GST of the lines, less allowances and plus charges, and taxable amount × rate rounded half away from zero at each rate whose lines give only their net",
        pointer: "/totals/tax",
      });
    }
  }
  // A refusal points at given figures only: a total that wasn't printed is
  // replaced by the figures it was derived from.
  const sourcesOf = (field: string): string[] => {
    if (field === "net")
      return netFrom === "totals" ? ["/totals/total", "/totals/tax"] : ["/lines"];
    if (field === "tax")
      return taxFrom === "rows"
        ? ["/taxes"]
        : taxFrom === "net"
          ? ["/totals/net", "/totals/total"]
          : ["/lines"];
    if (field === "total") return ["/totals/net", "/totals/tax"];
    return field === "lines" ? ["/lines"] : [];
  };
  const printedAt = (pointers: readonly string[], seen = new Set<string>()): string[] => {
    const out: string[] = [];
    for (const pointer of pointers) {
      const field = /^\/totals\/([a-z_]+)$/.exec(pointer)?.[1];
      if (field === undefined || (printed as Record<string, unknown>)[field] !== undefined)
        out.push(pointer);
      else if (!seen.has(pointer)) {
        seen.add(pointer);
        out.push(...printedAt(sourcesOf(field), seen));
      }
    }
    return [...new Set(out)];
  };
  // The given figures a rate's items' GST comes from.
  const gstSourcesOf = (g: RateGroup) => [...new Set(g.items.flatMap((item) => item.gstFrom))];

  // --- Tax breakdown ----------------------------------------------------
  let taxes: TaxBreakdown[] = givenRows;
  // The derived breakdown was refused: its rows aren't refused again.
  let breakdownRefused = false;
  // The breakdown rows were derived, none given.
  let rowsDerived = false;
  if (taxes.length === 0) {
    // Without every item's figures, the item is refused, and no row is derived.
    if (allNets && allItems) {
      const tax = dec(taxTotal);
      const amounts: Decimal[] = [];
      const reasons: string[] = [];
      const openGst = tax === undefined ? undefined : subtract(tax, fixedGst);
      // Several open rates: each taxable amount × rate, and the GST total less
      // the fixed GST matches their sum within a cent a rate, the cents going
      // by largest rounding remainder, then larger taxable amount, then order.
      let cents: Decimal[] | undefined;
      if (open.length > 1 && openGst !== undefined) {
        cents = centsOf(openGst, open);
        if (cents === undefined) {
          breakdownRefused = true;
          const worked = open.reduce((s, g) => add(s, workedOf(g)), ZERO_CENTS);
          refuse(
            "ibg-23",
            "gst_split_unknown",
            printedAt(["/totals/tax"]),
            `The GST ${format(tax as Decimal)}${fixedGst.units === 0n ? "" : `, less ${format(fixedGst)} given by the lines,`} is ${format(abs(subtract(openGst, worked)))} from the rates' taxable amount × rate (${open.map((g) => `${format(workedOf(g))}${percentOf(g)}`).join(", ")}), more than rounding, a cent a rate, explains, so its split over the rates can't be derived: give the tax breakdown rows`,
          );
        }
      }
      for (const g of groups) {
        if (g.fixed !== undefined) {
          amounts.push(g.fixed);
          reasons.push(
            g.code === "S"
              ? "Σ the GST of the lines at the rate, less allowances and plus charges"
              : `No GST in category ${g.code}`,
          );
        } else if (open.length === 1 && openGst !== undefined) {
          amounts.push(openGst);
          reasons.push(
            fixedGst.units === 0n
              ? "The GST total"
              : "The GST total less the GST of the other rates",
          );
        } else {
          const k = open.indexOf(g);
          amounts.push(add(workedOf(g), cents?.[k] ?? ZERO_CENTS));
          reasons.push(
            (cents?.[k]?.units ?? 0n) === 0n
              ? "Taxable amount × rate ÷ 100, rounded half away from zero"
              : "Taxable amount × rate ÷ 100, rounded half away from zero, plus a cent of rounding that makes the rows sum to the GST total",
          );
        }
      }
      taxes = groups.map((g, k) => rowFor(g, amounts[k] as Decimal));
      rowsDerived = true;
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
          reason:
            "Tax breakdown: Σ line nets in the category and rate, less allowances and plus charges",
          pointer: `/taxes/${g}/base`,
        });
        derive({
          ibt: "ibt-117",
          value: row.amount as string,
          reason: reasons[g] as string,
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
      const rowCode = categoryCode(row);
      // An O row has no rate: 0 is left out; any other, written, would fail 051.
      const oRate = rowCode === "O" ? dec(row.percent) : undefined;
      if (oRate !== undefined && oRate.units === 0n)
        derive({
          ibt: "ibt-119",
          value: "",
          reason: "Category O: a rate of 0 is left out, as PINT A-NZ gives O no rate",
          pointer: `/taxes/${i}/percent`,
        });
      else if (oRate !== undefined)
        refuse(
          "aligned-ibrp-051-aunz",
          "invalid_value",
          [`/taxes/${i}/percent`],
          `Tax breakdown ${i + 1} is in category O (not subject to GST), which has no rate; its rate is ${row.percent}%`,
        );
      if (rowCode !== undefined && rowCode !== "O" && row.percent === undefined)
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
    // A printed standard-rated row whose lines all give their GST must equal
    // their sum: when the nets couldn't move to the totals, that is refused.
    for (const g of netsRefused ? [] : groups) {
      if (g.fixed === undefined || g.code !== "S") continue;
      const k = printedRows.findIndex(
        (row) =>
          categoryCode(row) === "S" && compare(dec(row.percent) ?? ZERO, g.rate ?? ZERO) === 0,
      );
      const amount = dec(printedRows[k]?.amount);
      if (amount === undefined || compare(amount, g.fixed) === 0) continue;
      refuse(
        "ibt-117",
        "arithmetic",
        [`/taxes/${k}/amount`, ...gstSourcesOf(g)],
        `Tax breakdown ${k + 1}'s GST is ${format(amount)}; the GST of its lines${percentOf(g)}, less allowances and plus charges, sums to ${format(g.fixed)}`,
      );
    }
  }

  // --- Totals --------------------------------------------------
  let linesTotal = legacy ? undefined : dec(t.lines);
  let linesTotalText = legacy ? undefined : t.lines;
  if (linesTotalText === undefined && allNets) {
    linesTotal = sum(lineNets as Decimal[]);
    linesTotalText = format(linesTotal);
    if (t.lines === undefined || compare(dec(t.lines) as Decimal, linesTotal) !== 0) {
      derive({
        ibt: "ibt-106",
        value: linesTotalText,
        reason: legacy ? "Σ line nets (GST-exclusive)" : "Σ line nets",
        pointer: "/totals/lines",
      });
    }
  }
  let totalText = t.total;
  const roundingText = t.rounding;
  const netD = dec(netTotal);
  const taxD = dec(taxTotal);
  if (totalText === undefined && netD !== undefined && taxD !== undefined) {
    totalText = format(add(netD, taxD));
    derive({
      ibt: "ibt-112",
      value: totalText,
      reason: "The GST-exclusive total plus the GST",
      pointer: "/totals/total",
    });
  }
  // A printed amount due or paid amount is a given figure: never inferred
  // or rewritten, and a due that disagrees is refused (ibr-co-16).
  let dueText = t.due;
  const paidText = t.paid;
  const totalD = dec(totalText);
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
  // Each category with items has its rows in the breakdown written: at least
  // one for S, exactly one for Z, E, G and O (aligned-ibrp-s-01-aunz and the
  // z-, e-, g- and o-01 rules).
  // (A printed row with no category is refused already.)
  if (
    allItems &&
    printedRows.length > 0 &&
    printedRows.every((row) => categoryCode(row) !== undefined)
  ) {
    const codes = [...new Set((items as Item[]).map((item) => item.code))];
    for (const code of codes) {
      const rows = taxes.flatMap((row, k) => (categoryCode(row) === code ? [k] : []));
      if (code === "S" ? rows.length > 0 : rows.length === 1) continue;
      const of = (items as Item[])
        .filter((item) => item.code === code)
        .map((item) => item.pointers.percent);
      refuse(
        `aligned-ibrp-${code.toLowerCase()}-01-aunz`,
        rows.length === 0 ? "missing_term" : "invalid_value",
        rows.length === 0 ? ["/taxes", ...of] : rows.map((k) => `/taxes/${k}`),
        rows.length === 0
          ? `The tax breakdown has no row in category ${code}, which its items are in`
          : `The tax breakdown has ${rows.length} rows in category ${code}, which PINT A-NZ allows one of`,
      );
    }
  }
  if (decimalsOk) {
    const checked: BookkeeDocument = {
      ...doc,
      lines,
      allowances_charges: acs,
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
    // Exact, as the validator tests ibr-co-10 to -16: no 0.02 slack.
    for (const f of checkArithmetic(checked, lineNets, linesTotal, ZERO) as ArithmeticFailure[]) {
      // Already refused as nets that can't meet the GST-exclusive total, and
      // the GST of the lines with them.
      if (movedRules.has(f.rule)) continue;
      // An allowance or charge with no amount is refused already.
      if (/^ibr-co-1[12]$/.test(f.rule) && acs.some((ac) => ac.amount === undefined)) continue;
      // The derived breakdown was refused: its rows aren't refused again.
      if (
        rowsDerived &&
        breakdownRefused &&
        /^(ibr-co-14|aligned-ibrp-(051|s-09)-aunz)$/.test(f.rule)
      )
        continue;
      // A row added for a rate with none printed: the figures it came from,
      // its items' GST, are refused.
      const addedAt = Number(/^\/taxes\/(\d+)\//.exec(f.pointers[0] ?? "")?.[1] ?? -1);
      const added = rowsDerived ? undefined : addedRows[addedAt - printedRows.length];
      if (added !== undefined) {
        refuse(
          f.rule,
          "arithmetic",
          added.fixed === undefined ? ["/totals/tax", "/taxes"] : gstSourcesOf(added),
          `The tax breakdown row${percentOf(added)} added from ${added.fixed === undefined ? "the GST total less the other rows" : "the GST of its lines"}: ${f.message.replace(/^\/taxes\/\d+\/amount is /, "its GST is ").replace("the formula gives", "taxable amount × rate gives")}`,
        );
        continue;
      }
      if (rowsDerived && /^(ibr-co-14|aligned-ibrp-(051|s-09)-aunz)$/.test(f.rule)) {
        // A derived row: the figures it came from are refused, the lines'
        // GST at a fixed rate, the GST total at an open one.
        const k = Number(/^\/taxes\/(\d+)\//.exec(f.pointers[0] ?? "")?.[1] ?? -1);
        const fixed = f.rule === "ibr-co-14" ? groups.filter((g) => g.fixed !== undefined) : [];
        const g = groups[k];
        const sources =
          g === undefined
            ? fixed.flatMap(gstSourcesOf)
            : g.fixed !== undefined
              ? gstSourcesOf(g)
              : [];
        const message =
          f.rule === "ibr-co-14"
            ? `The GST total ${taxTotal} is not the GST of the lines, less allowances and plus charges: the tax breakdown derived from them sums to ${format(sum(taxes.map((row) => dec(row.amount) as Decimal)))}`
            : `The tax breakdown row${g === undefined ? "" : percentOf(g)} derived from ${g?.fixed !== undefined ? "the GST of its lines" : "the GST total"} would be more than PINT's 1.00 from its taxable amount × rate: ${f.message.replace(/^\/taxes\/\d+\/amount is /, "the row's GST is ").replace("the formula gives", "taxable amount × rate gives")}`;
        refuse(
          f.rule,
          "arithmetic",
          [
            ...new Set([
              ...sources,
              // The GST total, or the figures it came from: for ibr-co-14
              // always, for a row past 051 when printed or when no line's GST
              // is the source.
              ...(f.rule !== "ibr-co-14" && printed.tax === undefined && sources.length > 0
                ? []
                : printedAt(["/totals/tax"])),
            ]),
          ],
          message,
        );
        continue;
      }
      refuse(
        f.rule,
        "arithmetic",
        /^ibr-co-1[0-6]$/.test(f.rule) ? printedAt(f.pointers) : f.pointers,
        f.message,
      );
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
      ref = { scheme: SCHEME_ABN, value: ownAbn, pointer: `${ptr}/identifiers`, option: "ownAbn" };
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
    const keyedBy = refs.find((ref) => ref !== undefined && countryOfIdentifier(ref) !== undefined);
    const keyed = keyedBy === undefined ? undefined : countryOfIdentifier(keyedBy);
    if (keyed === undefined || keyed === printed) return printed;
    if (printed !== undefined) {
      // A printed country is a given figure: one that conflicts is refused.
      const by = keyedBy as Ref;
      refuse(
        ibt,
        "invalid_value",
        [`${ptr}/address/country`, ...(by.option === undefined ? [by.pointer] : [])],
        `The printed country ${printed} differs from ${by.option === undefined ? from : `the ${by.option} option's ABN`}, which is ${keyed}`,
      );
      return printed;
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
  // `rule`: aligned-ibrp-018 when a credit transfer code is given; with no
  // code the entry isn't written, so no rule fires and the term is the rule.
  const noAccountId = (j: number, rule?: string) =>
    missing("ibt-084", `/payment/means/${j}/account/id`, "The payment account identifier", rule);
  const hasAccountId = (m: PaymentMeans) => (m.account?.id ?? "").trim() !== "";
  (doc.payment?.means ?? []).forEach((m, j) => {
    if (isBpay(m)) {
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
      if (!UNCL4461.has(m.code)) {
        refuse(
          "ibr-cl-16",
          "invalid_value",
          [`/payment/means/${j}/code`],
          `Payment means code ${m.code} is not in UNCL 4461`,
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
  // Every independent check has run: one refusal never hides another.
  // A figure that isn't a decimal: the checks that don't use it still run, on
  // the document without it.
  if (!decimalsOk && !secondPass) {
    const bad = refusals
      .filter((r) => r.reason === "not_a_decimal" || r.reason === "too_many_decimals")
      .flatMap((r) => r.pointers);
    const seen = new Set(refusals.map((r) => `${r.rule} ${r.pointers.join(" ")}`));
    for (const r of independentOf(document, bad, options)) {
      const key = `${r.rule} ${r.pointers.join(" ")}`;
      if (!seen.has(key)) {
        seen.add(key);
        refusals.push(r);
      }
    }
  }
  // A value outside the types: nothing else is refused for it alone.
  const underBad = (pointer: string) =>
    shapeCovered.some((bad) => pointer === bad || pointer.startsWith(`${bad}/`));
  for (let i = refusals.length - 1; i >= 0; i--) {
    const r = refusals[i] as RefusalEntry;
    if (!shapeRefusals.has(r) && r.pointers.length > 0 && r.pointers.every(underBad))
      refusals.splice(i, 1);
  }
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
        const bpay = m.bpay as { biller_code: string; crn?: string };
        // PINT does not require the CRN: a missing or blank one is left out.
        const crn = (bpay.crn ?? "").trim() === "" ? undefined : bpay.crn;
        return b.group(
          "cac:PaymentMeans",
          [
            b.leaf("cbc:PaymentMeansCode", "30", `${ptr}/code`),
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
    let baseUnitCode = line.base_unit_code;
    if (line.base_quantity !== undefined && baseUnitCode === undefined) {
      baseUnitCode = unitCode;
      derive({
        ibt: "ibt-150",
        value: unitCode,
        reason: "The base quantity is in the line's unit",
        pointer: `${p}/base_unit_code`,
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
          b.leaf("cbc:BaseQuantity", line.base_quantity, `${p}/base_quantity`, {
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
