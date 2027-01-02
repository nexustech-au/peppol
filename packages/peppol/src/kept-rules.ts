import { CATEGORY_RULES } from "./kept-categories";
// The rules toUbl evaluates on kept fragments (ext["org.peppol"].unmapped),
// by where each fragment is placed. A rule evaluated on a fragment is
// refused under its own id when the kept value fails it; a rule that can
// fail on a fragment and isn't evaluated there is refused under `unmapped`
// (see kept-fragments.ts), so toJson's warning and toUbl's refusal agree.

/** The places toUbl checks a kept element in, by what it is and where it is placed. */
export type KeptPlace =
  | "tax-total"
  | "tax-currency"
  | "base-quantity"
  | "period-code"
  | "classification"
  | "line-reference"
  | "payee"
  | "tax-representative"
  | "document-reference"
  | "price-discount"
  | "charge-category"
  | "despatch-line"
  | "registration-address"
  | "prepaid-payment"
  | "line-tax-total"
  | "tax-row";

const N = "(?:\\[\\d+\\])?";

/** Each place: the kept fragment's path, with the root as R and the root's own line as L. */
const PLACES: readonly [KeptPlace, string][] = [
  ["tax-total", `R/cac:TaxTotal${N}`],
  ["tax-currency", `R/cbc:TaxCurrencyCode${N}`],
  ["base-quantity", `L/cac:Price${N}/cbc:BaseQuantity${N}`],
  ["period-code", `R/cac:InvoicePeriod${N}/cbc:DescriptionCode${N}`],
  // A line's period has no tax point date code in the JSON: one received beside
  // its dates is kept (aligned-ibrp-cl-02 reads it; ibr-sr-49 and
  // aligned-ibrp-006 read the document's period only).
  ["period-code", `L/cac:InvoicePeriod${N}/cbc:DescriptionCode${N}`],
  ["classification", `L/cac:Item${N}/cac:CommodityClassification${N}`],
  ["line-reference", `L/cac:DocumentReference${N}`],
  ["payee", `R/cac:PayeeParty${N}`],
  ["tax-representative", `R/cac:TaxRepresentativeParty${N}`],
  ["document-reference", `R/cac:AdditionalDocumentReference${N}`],
  ["price-discount", `L/cac:Price${N}/cac:AllowanceCharge${N}`],
  // A whole allowance or charge category, or anything kept inside a mapped one
  // (a second exemption reason, say).
  ["charge-category", `R/cac:AllowanceCharge${N}/cac:TaxCategory${N}(?:/.+)?`],
  ["charge-category", `L/cac:AllowanceCharge${N}/cac:TaxCategory${N}(?:/.+)?`],
  ["despatch-line", `L/cac:DespatchLineReference${N}`],
  ["prepaid-payment", `R/cac:PrepaidPayment${N}`],
  ["line-tax-total", `L/cac:TaxTotal${N}`],
  ["tax-row", `R/cac:TaxTotal${N}/cac:TaxSubtotal${N}`],
  [
    "registration-address",
    `R/cac:AccountingSupplierParty${N}/cac:Party${N}/cac:PartyLegalEntity${N}/cac:RegistrationAddress${N}`,
  ],
];

/** The place a kept fragment's path names, or undefined for one checked nowhere in particular. */
export function keptPlace(path: string): KeptPlace | undefined {
  const root = path.startsWith("/CreditNote") ? "CreditNote" : "Invoice";
  const at = (pattern: string) =>
    new RegExp(
      `^${pattern.replace(/^L/, `R/cac:${root}Line${N}`).replace(/^R/, `/${root}`)}$`,
    ).test(path);
  return PLACES.find(([, pattern]) => at(pattern))?.[0];
}

/** Identifier rules, on a kept party's identifiers. */
const IDENTIFIERS = [
  "ibr-cl-10",
  "ibr-cl-11",
  "ibr-120",
  "ibr-068",
  "ibr-127",
  "ibr-069",
  "ibr-070",
  "ibr-113",
  "ibr-114",
  "ibr-115",
  "ibr-116",
];

/**
 * The tax currency's rules that read the root's tax totals, a kept one
 * among them, beside the tax currency code (the JSON's tax_currency).
 */
const TAX_CURRENCY = ["ibr-053", "aligned-ibrp-022", "ibr-sr-66", "ibr-084", "ibr-sr-65"];

/**
 * A kept tax currency code's: its list, and the rules above. It is refused
 * under `unmapped` when it is a second one, or one on the list (which is
 * given in tax_currency), so the rules that compare it aren't reached.
 */
const TAX_CURRENCY_CODE = ["ibr-cl-05", "ibr-077", ...TAX_CURRENCY];

/**
 * Rules evaluated on every kept fragment: an empty element, an exemption
 * reason on an S or Z row, a kept
 * allowance or charge's indicator, and the tax category and scheme rules
 * the kept categories are read for.
 */
const EVERYWHERE = [
  "ibr-079",
  "aligned-ibrp-s-10-aunz",
  "aligned-ibrp-z-10-aunz",
  "ibr-082",
  "ibr-083",
  "aligned-ibrp-cl-01-aunz",
  "aligned-ibrp-032-aunz",
  "aligned-ibrp-037-aunz",
  "aligned-ibrp-047-aunz",
  "aligned-ibrp-050-aunz",
  "aligned-ibrp-059",
];

const BY_PLACE: Readonly<Record<KeptPlace, readonly string[]>> = {
  "tax-total": [
    ...TAX_CURRENCY,
    "ibr-cl-03",
    "aligned-ibrp-005",
    "ibr-124",
    "ibr-co-14",
    "aligned-ibrp-021",
    "aligned-ibrp-o-01-aunz",
    "aligned-ibrp-o-11-aunz",
    "aligned-ibrp-o-12-aunz",
    "aligned-ibrp-o-13-aunz",
    "aligned-ibrp-o-14-aunz",
  ],
  "tax-currency": TAX_CURRENCY_CODE,
  "base-quantity": ["ibr-087", "ibr-088", "aligned-ibrp-053"],
  "period-code": ["aligned-ibrp-cl-02", "ibr-sr-49", "aligned-ibrp-006"],
  classification: ["ibr-065", "ibr-cl-13"],
  "line-reference": ["aligned-ibrp-060", "ibr-089", "ibr-sr-68", "ibr-cl-07"],
  payee: ["ibr-017", "ibr-105", "ibr-106", "ibr-sr-19", "ibr-cl-14", ...IDENTIFIERS],
  "tax-representative": [
    "ibr-018",
    "ibr-019",
    "ibr-020",
    "ibr-sr-22",
    "ibr-sr-23",
    "ibr-sr-55",
    "ibr-sr-64",
    "ibr-cl-14",
    "ibr-056",
    "aligned-ibr-006-aunz",
    ...IDENTIFIERS,
  ],
  "document-reference": [
    "ibr-052",
    "aligned-ibrp-sr-43",
    "ibr-sr-33",
    "ibr-071",
    "ibr-072",
    "ibr-cl-07",
    "ibr-074",
    "ibr-075",
    "ibr-cl-24",
    "aligned-ibrp-cl-04",
    "ibr-078",
    "ibr-090",
  ],
  "price-discount": [
    "ibr-cl-03",
    "ibr-126",
    "aligned-ibrp-004",
    "ibr-028",
    "ibr-111",
    ...CATEGORY_RULES,
    // Observed shadowed at both targets: the validator tests a price discount
    // against its own rule first, and a node only against the first rule it
    // matches, so these allowance and charge rules don't fire on one (the
    // published rule pages don't show that order). Its reason (033, 038,
    // 042, 044, sr-30, sr-31) and its base amount and percentage (054, 055,
    // 057, 058) go untested there; its amount (031, 036, 041, 043) the
    // schema requires. kept-taxes-validator.test.ts fails if that changes.
    "ibr-031",
    "ibr-033",
    "ibr-036",
    "ibr-038",
    "ibr-041",
    "ibr-042",
    "ibr-043",
    "ibr-044",
    "ibr-sr-30",
    "ibr-sr-31",
    "aligned-ibrp-054",
    "aligned-ibrp-055",
    "aligned-ibrp-057",
    "aligned-ibrp-058",
  ],
  "charge-category": CATEGORY_RULES,
  "despatch-line": ["ibr-092", "ibr-cl-07"],
  "registration-address": ["ibr-cl-14"],
  "prepaid-payment": ["ibr-093"],
  // A line's tax amount counts as one in the tax currency (ibr-053): it can
  // only meet the rule, as observed with the validator.
  "line-tax-total": ["ibr-053"],
  // A tax subtotal kept in the tax total the library writes: its amounts are
  // in the document's currency (ibr-126, kept-checks.ts).
  "tax-row": ["ibr-126"],
};

/**
 * The rules toUbl evaluates on a kept fragment at `path`, at each target
 * where the rule exists. A rule here is never refused under `unmapped` there
 * for want of a check. What fails the schema is refused under `unmapped` in
 * any case.
 */
/** Every rule toUbl evaluates on some kept fragment. */
export const KEPT_RULES: ReadonlySet<string> = new Set([
  ...EVERYWHERE,
  ...Object.values(BY_PLACE).flat(),
]);

export function keptEvaluated(path: string): ReadonlySet<string> {
  // A kept attribute is set on an element the library writes: no check reads it.
  if (path.includes("/@")) return new Set();
  const place = keptPlace(path);
  return new Set([...EVERYWHERE, ...(place === undefined ? [] : BY_PLACE[place])]);
}
