// The rules PINT A-NZ tests on the kinds of kept fragment the library writes
// (see kept-fragments.ts), read on the document as written: toUbl places each
// kept fragment, then refuses one that would fail a rule here, at the kept
// fragment. Each check reads a value the way the rule does, so a value the
// validator accepts is never refused.

import { CO14_CREDIT_NOTE_113 } from "./arithmetic";
import { add, compare, type Decimal, parseDecimal, subtract, XS_DECIMAL_PATTERN } from "./decimal";
import { identifierFormatRule } from "./identifier-formats";
import { CATEGORY_RULES, categoryFailures, categoryFailuresLeavingIn } from "./kept-categories";
import { type KeptPlace, keptPlace } from "./kept-rules";
import { currencyDecimals, pintCodeLists } from "./pint-code-lists";
import { identifierRule } from "./schemes";
import type { Target } from "./targets";
import { UBL_BASIC_KINDS } from "./ubl-schema";
import { childrenNamed, NS, textOf, type XmlElement, xmlTrim } from "./xml/tree";

/** A kept fragment as placed in the written document. */
export interface PlacedKept {
  index: number;
  /** The path it is kept at. */
  path: string;
  el: XmlElement;
  parent: XmlElement;
}

const isLine = (el: XmlElement | undefined) =>
  el?.local === "InvoiceLine" || el?.local === "CreditNoteLine";

/** A rule kept fragments fail, at each one's pointer. */
export interface KeptFinding {
  rule: string;
  reason: "invalid_value" | "missing_term" | "too_many_decimals" | "arithmetic";
  pointers: string[];
  message: string;
}

/** XPath normalize-space: XML whitespace collapsed to one space, and trimmed. */
function normalizeSpace(value: string): string {
  return xmlTrim(value.replace(/[ \t\r\n]+/g, " "));
}

/** True when a list holds the code as PINT's list tests do: normalized, one word. */
function onList(list: ReadonlySet<string>, code: string | undefined): boolean {
  const c = normalizeSpace(code ?? "");
  return !c.includes(" ") && list.has(c);
}

const cbc = (el: XmlElement | undefined, local: string) => childrenNamed(el, NS.cbc, local);
const cac = (el: XmlElement | undefined, local: string) => childrenNamed(el, NS.cac, local);
const attrOf = (el: XmlElement, local: string) =>
  el.attrs.find((a) => a.ns === "" && a.local === local)?.value;

/** Elements down a path of children, each step `cac:X` or `cbc:X`. */
function down(from: XmlElement | undefined, ...steps: string[]): XmlElement[] {
  let at = from === undefined ? [] : [from];
  for (const step of steps) {
    const [prefix, local] = step.split(":") as [string, string];
    at = at.flatMap((el) => childrenNamed(el, prefix === "cac" ? NS.cac : NS.cbc, local));
  }
  return at;
}

/** Every element in a subtree, itself first. */
function subtree(el: XmlElement): XmlElement[] {
  return [el, ...el.children.flatMap((c) => (c.kind === "element" ? subtree(c) : []))];
}

/** A value as XPath compares an untyped value with a number: NaN when it isn't one. */
function numberOf(value: string): number {
  const v = xmlTrim(value);
  return XS_DECIMAL_PATTERN.test(v) ? Number(v) : Number.NaN;
}

/** The digits after the first point, as the rule counts them: trailing spaces too. */
const decimalsOf = (text: string) =>
  text.slice(text.indexOf(".") + 1).length * Number(text.includes("."));

/**
 * The document fields (Bookkee pointers) each kept check reads beside its
 * fragment. Where one of them is refused, the kept findings are read with it
 * left out, so a finding of a check that reads it is dropped.
 */
export const KEPT_READS: Readonly<Record<string, RegExp>> = (() => {
  const currency = /^\/currency$/;
  const taxTotals = /^\/(currency|tax_currency|totals\/tax|taxes)(\/|$)/;
  const references = /^\/(type|references)(\/|$)/;
  const rows = /^\/(taxes|tax_codes|lines|allowances_charges)(\/|$)/;
  return {
    "ibr-126": currency,
    "ibr-077": currency,
    "ibr-053": taxTotals,
    "aligned-ibrp-022": taxTotals,
    "ibr-sr-66": taxTotals,
    "ibr-084": taxTotals,
    "ibr-sr-65": taxTotals,
    "ibr-071": references,
    "ibr-072": references,
    "ibr-078": references,
    "ibr-090": references,
    "aligned-ibrp-sr-43": references,
    "ibr-017": /^\/supplier(\/|$)/,
    "ibr-092": references,
    "ibr-093": /^\/totals(\/paid)?$/,
    // A kept period part beside the period's dates (kept-exists.ts).
    "ibr-co-19": /^\/(lines\/\d+\/)?period(\/|$)/,
    // A kept tax scheme beside the party's tax identifier written (kept-exists.ts).
    "ibr-sr-57": /^\/(supplier|buyer)\/tax_id(\/|$)/,
    // The price, or what it is derived from.
    "aligned-ibrp-004": /^\/lines\/\d+\/(unit_price|base_quantity|net|quantity)(\/|$)/,
    // A kept base quantity beside its line's unit, price and net.
    "ibr-088": /^\/lines\/\d+\/(unit_code|unit|quantity)(\/|$)/,
    "aligned-ibrp-053": /^\/lines\/\d+\/(unit_price|net|quantity|base_quantity)(\/|$)/,
    // A second tax total, and the O rows, beside the breakdown written.
    "aligned-ibrp-021": taxTotals,
    "aligned-ibrp-o-01-aunz": rows,
    "aligned-ibrp-o-11-aunz": rows,
    "aligned-ibrp-o-12-aunz": rows,
    "aligned-ibrp-o-13-aunz": rows,
    "aligned-ibrp-o-14-aunz": rows,
    "aligned-ibrp-s-10-aunz": rows,
    ...Object.fromEntries(CATEGORY_RULES.map((r) => [r, rows])),
    "aligned-ibrp-z-10-aunz": rows,
  };
})();

/** What a kept category makes the document fail, in words. */
function categoryMessage(rule: string): string {
  if (rule === "ibr-sr-61") return "A kept tax category gives more than one exemption reason";
  if (/o-1[34]-aunz$/.test(rule))
    return "A kept allowance or charge has a GST category other than O beside a GST O row";
  const x = /-([egosz])-\d\d-aunz$/.exec(rule)?.[1]?.toUpperCase();
  if (rule.endsWith("-01-aunz")) return `A kept category ${x} has no GST breakdown row for it`;
  if (rule.endsWith("-08-aunz"))
    return `A kept category ${x} changes what the GST ${x} row's base must be`;
  return `A kept GST category ${x} on an allowance or charge has the wrong rate`;
}

/** The kept rules that read only their own fragment: no refused field changes them. */
export const KEPT_OWN: ReadonlySet<string> = new Set([
  "unmapped",
  "ibr-co-14",
  // The price discount rules that don't fire on one (kept-rules.ts).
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
  "ibr-054",
  "ibr-073",
  "ibr-cl-23",
  "ibr-119",
  "ibr-079",
  "ibr-082",
  "ibr-083",
  "aligned-ibrp-cl-01-aunz",
  "aligned-ibrp-032-aunz",
  "aligned-ibrp-037-aunz",
  "aligned-ibrp-047-aunz",
  "aligned-ibrp-050-aunz",
  "aligned-ibrp-059",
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
  "ibr-cl-05",
  "ibr-cl-03",
  "aligned-ibrp-005",
  "ibr-124",
  "ibr-087",
  "aligned-ibrp-cl-02",
  "ibr-sr-49",
  "aligned-ibrp-006",
  "ibr-065",
  "ibr-cl-13",
  "aligned-ibrp-060",
  "ibr-089",
  "ibr-sr-68",
  "ibr-cl-07",
  "ibr-105",
  "ibr-106",
  "ibr-sr-19",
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
  "ibr-052",
  "ibr-sr-33",
  "ibr-074",
  "ibr-075",
  "ibr-cl-24",
  "aligned-ibrp-cl-04",
  "ibr-028",
  "ibr-111",
]);

/** The basic types an empty value fails the schema in (a time is checked as one). */
const EMPTY_FAILS_SCHEMA: ReadonlySet<string> = new Set([
  "Amount",
  "Indicator",
  "Date",
  "Measure",
  "Numeric",
  "Percent",
  "Rate",
  "Quantity",
]);

/** The schemes whose identifier format rule an empty identifier fails, at 1.1.3, in place of ibr-079. */
const FORMAT_SCHEMES = new Set("0088 0007 0192 0184 0208 0201 0210 9907 0211 9906 0151".split(" "));

/**
 * True when PINT A-NZ 1.1.3 doesn't fail an empty element under ibr-079, as
 * observed with the validator on PINT A-NZ 1.1.3 (the official artefacts,
 * resources.zip as artefacts/manifest.json pins it), by emptying each leaf of
 * the official examples in turn: an identifier under a scheme with a format
 * rule, an attached document, a line's document reference type, a line
 * item's classification code or standard identifier, and the tax currency
 * code. (Amounts, dates and the like fail the schema first.) At 1.1.4 every
 * empty element fails it. `chain` is the element's ancestors, the root first.
 */
function shadowed113(el: XmlElement, chain: readonly XmlElement[]): boolean {
  const names = [...chain, el].map((e) => e.local);
  const ends = (...steps: string[]) =>
    steps.every((step, k) => names[names.length - steps.length + k] === step);
  const line = chain.some(isLine);
  const scheme = attrOf(el, "schemeID");
  if (scheme !== undefined && FORMAT_SCHEMES.has(scheme)) {
    if (el.local === "EndpointID" || el.local === "CompanyID") return true;
    if (ends("PartyIdentification", "ID")) return true;
  }
  if (el.local.endsWith("BinaryObject")) return true;
  if (line && ends("DocumentReference", "DocumentTypeCode")) return true;
  if (line && ends("Item", "CommodityClassification", "ItemClassificationCode")) return true;
  if (line && ends("Item", "StandardItemIdentification", "ID")) return true;
  return chain.length === 1 && el.local === "TaxCurrencyCode";
}

/**
 * True for xs:time, XML whitespace aside: hh:mm:ss with optional fractional
 * seconds and time zone, 24:00:00 allowed.
 */
export function isTime(value: string): boolean {
  const m = /^(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|[+-](\d{2}):(\d{2}))?$/.exec(xmlTrim(value));
  if (m === null) return false;
  const [h, min, sec] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const midnight = h === 24 && min === 0 && sec === 0 && !/\.\d*[1-9]/.test(value);
  if (!(midnight || (h < 24 && min < 60 && sec < 60))) return false;
  if (m[5] === undefined) return true;
  const [zh, zm] = [Number(m[5]), Number(m[6])];
  return zm < 60 && (zh < 14 || (zh === 14 && zm === 0));
}

/** True for xs:base64Binary: groups of four, XML whitespace between, padded as the type allows. */
function isBase64(value: string): boolean {
  const v = value.replace(/[ \t\r\n]/g, "");
  return /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/][AQgw]==|[A-Za-z0-9+/]{2}[AEIMQUYcgkosw048]=)?$/.test(
    v,
  );
}

/** A tax currency rule the root fails, at the elements it reads there. */
export interface TaxCurrencyFailure {
  rule: string;
  els: readonly XmlElement[];
  message: string;
}

/**
 * The tax currency rules the root's tax currency code and tax totals fail,
 * read as the validator reads them at `target`: a tax total in the tax
 * currency (ibr-053, the code as printed), one tax total with no breakdown
 * exactly when there is a tax currency (aligned-ibrp-022), the same sign as
 * the document currency's (ibr-084), and at 1.1.4 one tax total in each
 * currency (ibr-sr-65, ibr-sr-66), each code normalized. Each failure names
 * the code and the tax totals it reads.
 */
export function taxCurrencyFailures(root: XmlElement, target: Target): TaxCurrencyFailure[] {
  const v114 = target !== "pint-aunz@1.1.3";
  const out: TaxCurrencyFailure[] = [];
  const docCurrency = normalizeSpace(cbc(root, "DocumentCurrencyCode").map(textOf)[0] ?? "");
  const codes = cbc(root, "TaxCurrencyCode");
  const totals = cac(root, "TaxTotal");
  // A tax total's own amount, at any depth (a line's counts); not a breakdown row's.
  const taxCurrencies = new Set(
    subtree(root)
      .filter((el) => el.ns === NS.cac && el.local === "TaxTotal")
      .flatMap((t) => cbc(t, "TaxAmount"))
      .map((a) => attrOf(a, "currencyID")),
  );
  // Each code's totals are named with the first such code, once: a later one
  // adds only itself.
  let no053 = true;
  for (const code of codes) {
    const text = textOf(code);
    if (taxCurrencies.has(text)) continue;
    out.push({
      rule: "ibr-053",
      els: no053 ? [code, ...totals] : [code],
      message: `No tax total is in the tax currency, "${text}"`,
    });
    no053 = false;
  }
  const amountOnly = totals.filter((t) => cac(t, "TaxSubtotal").length === 0);
  if (amountOnly.length !== (codes.length > 0 ? 1 : 0))
    out.push({
      rule: "aligned-ibrp-022",
      els: [...amountOnly, ...codes],
      message:
        codes.length > 0
          ? "A tax currency needs exactly one tax total in it, with no breakdown"
          : "A tax total with no breakdown is for a tax currency, and the document has none",
    });
  const totalsIn = (currency: string) =>
    totals.filter((t) => cbc(t, "TaxAmount").some((a) => attrOf(a, "currencyID") === currency));
  const amountsIn = (currency: string) =>
    totals
      .flatMap((t) => cbc(t, "TaxAmount"))
      .filter((a) => attrOf(a, "currencyID") === currency)
      .map((a) => numberOf(textOf(a)));
  const first = codes[0];
  if (first !== undefined) {
    const tax = normalizeSpace(textOf(first));
    const inTax = totalsIn(tax);
    if (v114 && inTax.length > 1)
      out.push({
        rule: "ibr-sr-66",
        els: inTax,
        message: "More than one tax total is in the tax currency",
      });
    const a = amountsIn(tax);
    const b = amountsIn(docCurrency);
    const signs =
      (a.some((n) => n <= 0) && b.some((n) => n <= 0)) ||
      (a.some((n) => n >= 0) && b.some((n) => n >= 0));
    if (!signs)
      out.push({
        rule: "ibr-084",
        els: [first, ...totals],
        message:
          "The tax total in the tax currency and the one in the document's currency don't have the same sign",
      });
  }
  const inDoc = totalsIn(docCurrency);
  if (v114 && inDoc.length !== 1)
    out.push({
      rule: "ibr-sr-65",
      els: inDoc,
      message: "More than one tax total is in the document's currency",
    });
  return out;
}

/**
 * The rules kept fragments fail in the written document `root`. `fields`
 * names the written elements of the document's own fields a finding may
 * name beside a kept fragment: the tax currency code and its tax total.
 * `taxTotalKept` says a tax total is given among the kept fragments, placed
 * or not: the tax currency's rules are then read here, not on the fields alone.
 */
export function keptChecks(
  root: XmlElement,
  placed: readonly PlacedKept[],
  target: Target,
  fields: ReadonlyMap<XmlElement, string> = new Map(),
  taxTotalKept = false,
): KeptFinding[] {
  const lists = pintCodeLists(target);
  const v114 = target !== "pint-aunz@1.1.3";
  const isCreditNote = root.local === "CreditNote";
  const found = new Map<string, KeptFinding>();
  // Each finding's pointers as a set, so adding one doesn't search the list.
  const pointersOf = new Map<KeptFinding, Set<string>>();
  const indexOf = new Map(placed.map((p) => [p.el, p.index]));
  const fail = (
    rule: string,
    reason: KeptFinding["reason"],
    els: readonly XmlElement[] | number,
    message: string,
  ) => {
    const named =
      typeof els === "number"
        ? [`/ext/org.peppol/unmapped/${els}`]
        : els.flatMap((el) => {
            const i = indexOf.get(el);
            const field = fields.get(el);
            return i !== undefined
              ? [`/ext/org.peppol/unmapped/${i}`]
              : field === undefined
                ? []
                : [field];
          });
    if (named.length === 0) return;
    // Schema failures share the rule `unmapped`: each is told apart by its message.
    const key = rule === "unmapped" ? `unmapped ${message}` : rule;
    const entry = found.get(key) ?? { rule, reason, pointers: [], message };
    const seen = pointersOf.get(entry) ?? new Set<string>();
    pointersOf.set(entry, seen);
    for (const pointer of named) {
      if (!seen.has(pointer)) {
        seen.add(pointer);
        entry.pointers.push(pointer);
      }
    }
    found.set(key, entry);
  };
  const kept = (place: KeptPlace) => placed.filter((p) => placeAt.get(p.index) === place);
  const docCurrency = cbc(root, "DocumentCurrencyCode")[0];
  const docCurrencyText = docCurrency === undefined ? undefined : textOf(docCurrency);

  // Any kept element: no empty element (ibr-079).
  const parents = new Map<XmlElement, XmlElement>();
  for (const el of subtree(root))
    for (const c of el.children) if (c.kind === "element") parents.set(c, el);
  const placeAt = new Map(placed.map((p) => [p.index, keptPlace(p.path)]));
  const chainOf = (el: XmlElement) => {
    const chain: XmlElement[] = [];
    for (let at = parents.get(el); at !== undefined; at = parents.get(at)) chain.unshift(at);
    return chain;
  };
  for (const p of placed) {
    const leaves = subtree(p.el).filter(
      (el) => !el.children.some((c) => c.kind === "element") && normalizeSpace(textOf(el)) === "",
    );
    // An empty number, indicator or date isn't one as the schema reads it, so
    // the schema fails first (a time is read below).
    const unreadable = leaves.find((el) =>
      EMPTY_FAILS_SCHEMA.has(UBL_BASIC_KINDS[el.local] ?? "Text"),
    );
    if (unreadable !== undefined) {
      fail(
        "unmapped",
        "invalid_value",
        p.index,
        `A kept fragment holds an empty ${unreadable.local}, which the schema can't read`,
      );
      continue;
    }
    const empty = leaves.find((el) => v114 || !shadowed113(el, chainOf(el)));
    if (empty !== undefined)
      fail(
        "ibr-079",
        "invalid_value",
        p.index,
        `A kept fragment holds an empty ${empty.local}: PINT A-NZ refuses an empty element`,
      );
  }

  // An exemption reason on a standard or zero-rated GST row (s-10, z-10).
  for (const p of placed)
    for (const el of subtree(p.el)) {
      if (el.local !== "TaxExemptionReason" && el.local !== "TaxExemptionReasonCode") continue;
      // Its ancestors, the root first: the root's TaxTotal, a TaxSubtotal and its TaxCategory.
      const chain = chainOf(el);
      const category = chain.at(-1) as XmlElement;
      if (
        chain.length !== 4 ||
        chain
          .slice(1)
          .map((e) => e.local)
          .join("/") !== "TaxTotal/TaxSubtotal/TaxCategory"
      )
        continue;
      const scheme = cac(category, "TaxScheme").flatMap((s) => cbc(s, "ID"));
      if (!scheme.some((id) => normalizeSpace(textOf(id)).toUpperCase() === "GST")) continue;
      const id = normalizeSpace(cbc(category, "ID").map(textOf).join(""));
      if (id === "S" || id === "Z")
        fail(
          id === "S" ? "aligned-ibrp-s-10-aunz" : "aligned-ibrp-z-10-aunz",
          "invalid_value",
          p.index,
          `A kept tax exemption reason is on a ${id === "S" ? "standard" : "zero"}-rated GST row, which has none`,
        );
    }

  // The GST category rules, read on the document with and without each kept
  // allowance or charge category, price discount and whole document allowance
  // or charge (kept-categories.ts).
  const categoryKept = placed.filter((p) => {
    const at = placeAt.get(p.index);
    return (
      at === "charge-category" ||
      at === "price-discount" ||
      (p.parent === root && p.el.ns === NS.cac && p.el.local === "AllowanceCharge")
    );
  });
  if (categoryKept.length > 0) {
    const all = new Set(categoryKept.map((p) => p.el));
    const without = categoryFailures(root, all);
    const added = [...categoryFailures(root)].filter((r) => !without.has(r));
    if (added.length > 0) {
      const explained = new Set<string>();
      // Each fragment's rules, read without the rest of the document read
      // again. Where two or more are new findings, they're found in the
      // document's order, which reading it again gives; that is at most once
      // for each two of the category rules.
      const leavingIn = categoryFailuresLeavingIn(
        root,
        categoryKept.map((p) => p.el),
      );
      for (const p of categoryKept) {
        let rules = [...leavingIn(p.el)].filter((r) => added.includes(r));
        if (rules.filter((r) => !found.has(r)).length > 1) {
          const others = { has: (x: XmlElement) => x !== p.el && all.has(x) };
          rules = [...categoryFailures(root, others)].filter((r) => added.includes(r));
        }
        for (const r of rules) {
          explained.add(r);
          fail(r, "invalid_value", p.index, categoryMessage(r));
        }
      }
      // One that no fragment fails alone, such as two within S's allowance of 1.00
      // each and over it together: at each of them.
      for (const r of added)
        if (!explained.has(r))
          for (const p of categoryKept) fail(r, "invalid_value", p.index, categoryMessage(r));
    }
  }

  // A kept tax subtotal in the tax total the library writes, whose tax amount
  // is in the document's currency: its amounts are in the document's currency
  // too (ibr-126, observed at both targets; a total in another currency is
  // exempt). That tax amount may be left out here, refused, so it isn't read.
  // A whole tax total kept is read on its own (kept-values.ts).
  const firstTotal = cac(root, "TaxTotal")[0];
  for (const p of kept("tax-row")) {
    if (p.el.ns !== NS.cac || p.el.local !== "TaxSubtotal") continue;
    if (parents.get(p.el) !== firstTotal) continue;
    for (const el of [...cbc(p.el, "TaxableAmount"), ...cbc(p.el, "TaxAmount")]) {
      const currency = attrOf(el, "currencyID");
      if (currency !== undefined && currency !== docCurrencyText)
        fail(
          "ibr-126",
          "invalid_value",
          p.index,
          `A kept tax subtotal's ${el.local} is in "${currency}", not the document's currency`,
        );
    }
  }

  // A kept time is an xs:time, as the schema reads one.
  for (const p of placed)
    for (const el of subtree(p.el))
      if (
        el.ns === NS.cbc &&
        UBL_BASIC_KINDS[el.local] === "Time" &&
        !el.children.some((c) => c.kind === "element") &&
        !isTime(textOf(el))
      )
        fail(
          "unmapped",
          "invalid_value",
          p.index,
          `A kept ${el.local}, "${textOf(el)}", isn't a time as the schema reads one (hh:mm:ss)`,
        );

  // Amounts in a kept tax total or price discount. The root tax totals' own
  // amounts are read once, not once for each amount.
  const rootTaxAmounts = new Set(cac(root, "TaxTotal").flatMap((t) => cbc(t, "TaxAmount")));
  for (const p of placed) {
    if (placeAt.get(p.index) !== "tax-total" && placeAt.get(p.index) !== "price-discount") continue;
    for (const el of subtree(p.el)) {
      if (!el.local.endsWith("Amount")) continue;
      const text = textOf(el);
      const currency = attrOf(el, "currencyID");
      // One that isn't a decimal fails the schema, which kept-fragments.ts checks.
      if (!XS_DECIMAL_PATTERN.test(xmlTrim(text))) continue;
      // An amount with no currency fails the schema first (kept-fragments.ts checks it).
      if (currency !== undefined && !onList(lists.currency, currency))
        fail(
          "ibr-cl-03",
          "invalid_value",
          p.index,
          `A kept ${el.local}'s currency, "${currency ?? ""}", isn't an ISO 4217 code`,
        );
      if (placeAt.get(p.index) === "price-discount") {
        if (currency !== docCurrencyText)
          fail(
            "ibr-126",
            "invalid_value",
            p.index,
            `A kept price discount's ${el.local} is in "${currency ?? ""}", not the document's currency`,
          );
        continue;
      }
      const allowed = currencyDecimals(currency, target);
      if (decimalsOf(text) > allowed)
        fail(
          "aligned-ibrp-005",
          "too_many_decimals",
          p.index,
          `A kept ${el.local}, "${text}", has more than ${allowed} decimals`,
        );
      if (el.local === "TaxAmount" && rootTaxAmounts.has(el)) {
        const ok = v114 ? !/\s/.test(text) && decimalsOf(text) <= allowed : decimalsOf(text) <= 2;
        if (!ok)
          fail(
            "ibr-124",
            "too_many_decimals",
            p.index,
            `A kept tax total's amount, "${text}", has more decimals than its currency allows`,
          );
      }
    }
  }

  // The tax currency: its code and the tax totals at the root.
  // A kept tax total with a breakdown: its tax is its own rows' sum (ibr-co-14),
  // whatever their currency, as observed with the validator. One with none
  // isn't tested. A credit note's at 1.1.3 is tested too, though 1.1.3's
  // check doesn't run there: the library's own limit.
  const co14Note =
    target === "pint-aunz@1.1.3" && root.local === "CreditNote" ? CO14_CREDIT_NOTE_113 : "";
  for (const p of kept("tax-total")) {
    const rows = cac(p.el, "TaxSubtotal").flatMap((s) => cbc(s, "TaxAmount"));
    const total = cbc(p.el, "TaxAmount")[0];
    if (rows.length === 0 || total === undefined) continue;
    const amounts = rows.map((r) => parseDecimal(xmlTrim(textOf(r))));
    const given = parseDecimal(xmlTrim(textOf(total)));
    if (given === null || amounts.some((a) => a === null)) continue;
    const sum = amounts.reduce((a, b) => add(a as Decimal, b as Decimal), { units: 0n, scale: 0 });
    if (compare(given, sum as Decimal) !== 0)
      fail(
        "ibr-co-14",
        "arithmetic",
        p.index,
        `A kept tax total's amount, ${xmlTrim(textOf(total))}, isn't the sum of its own breakdown's tax amounts${co14Note}`,
      );
  }

  // The tax currency rules, read on the root's tax currency code (the JSON's
  // tax_currency, written) and tax totals, where a tax total is kept, at the
  // A kept tax currency code: toJson reads the first into tax_currency, and
  // keeps one only when it is a second, which the schema refuses, or blank,
  // which isn't on the currency list (ibr-cl-05). Any other is given there.
  const keptCodes = kept("tax-currency").map((p) => p.el);
  if (keptCodes.length > 0) {
    const codes = cbc(root, "TaxCurrencyCode");
    if (codes.length > 1)
      fail(
        "unmapped",
        "invalid_value",
        keptCodes,
        "A kept tax currency code is a second one: the UBL schema allows one",
      );
    for (const code of keptCodes) {
      const text = textOf(code);
      if (!onList(lists.currency, text))
        fail(
          "ibr-cl-05",
          "invalid_value",
          [code],
          `The kept tax currency, "${text}", isn't an ISO 4217 code`,
        );
      else if (codes.length === 1)
        fail(
          "unmapped",
          "invalid_value",
          [code],
          "A kept tax currency code is the document's tax currency: give it in tax_currency",
        );
    }
  }

  // The tax currency rules, read on the root's tax currency code (the JSON's
  // tax_currency, written) and tax totals, where a tax total or code is kept,
  // at the root or on a line (ibr-053 reads a line's too). A tax total given
  // but not placed leaves the fields to be read here alone.
  if (
    taxTotalKept ||
    keptCodes.length > 0 ||
    kept("tax-total").length > 0 ||
    kept("line-tax-total").length > 0
  )
    for (const f of taxCurrencyFailures(root, target)) {
      const els = f.els.filter((el) => indexOf.has(el) || fields.has(el));
      fail(f.rule, "invalid_value", els, f.message);
    }

  // A period's description code, the document's or a line's (aligned-ibrp-cl-02 reads both).
  for (const p of kept("period-code")) {
    if (!lists.taxPoint.has(normalizeSpace(textOf(p.el))))
      fail(
        "aligned-ibrp-cl-02",
        "invalid_value",
        p.index,
        `The kept period description code, "${textOf(p.el)}", isn't 3, 35 or 432`,
      );
  }
  const periodCodes = down(root, "cac:InvoicePeriod", "cbc:DescriptionCode");
  if (periodCodes.length > 0 && cbc(root, "TaxPointDate").length > 0)
    fail(
      "aligned-ibrp-006",
      "invalid_value",
      periodCodes,
      "The invoicing period has a description code, and the invoice a tax point date: PINT A-NZ allows one of them",
    );
  if (periodCodes.length > 1)
    fail(
      "ibr-sr-49",
      "invalid_value",
      periodCodes,
      "The invoicing period has more than one description code",
    );

  // A line item's commodity classification.
  for (const p of kept("classification")) {
    for (const code of cbc(p.el, "ItemClassificationCode")) {
      const list = attrOf(code, "listID");
      if (list === undefined)
        fail("ibr-065", "missing_term", p.index, "A kept item classification code has no listID");
      else if (!onList(lists.itemClassification, list))
        fail(
          "ibr-cl-13",
          "invalid_value",
          p.index,
          `A kept item classification's listID, "${list}", isn't a UNCL 7143 code`,
        );
    }
  }

  /** The reference scheme of an id under a reference of type 130 (ibr-cl-07). */
  const schemes = (ref: XmlElement, index: number) => {
    if (!cbc(ref, "DocumentTypeCode").some((t) => textOf(t) === "130")) return;
    for (const id of cbc(ref, "ID")) {
      const scheme = attrOf(id, "schemeID");
      if (scheme !== undefined && !onList(lists.documentReference, scheme))
        fail(
          "ibr-cl-07",
          "invalid_value",
          index,
          `A kept document reference's schemeID, "${scheme}", isn't a UNCL 1153 code`,
        );
    }
  };

  // A line's despatch reference: none beside the document's (ibr-092), and its
  // reference's scheme as a document reference's (ibr-cl-07).
  const despatch = cac(root, "DespatchDocumentReference").length > 0;
  for (const p of kept("despatch-line")) {
    if (despatch)
      fail(
        "ibr-092",
        "invalid_value",
        p.index,
        "A kept line despatch reference is beside the document's despatch advice reference: PINT A-NZ allows one or the other",
      );
    for (const ref of cac(p.el, "DocumentReference")) schemes(ref, p.index);
  }

  // A line's document reference.
  for (const line of new Set(kept("line-reference").map((p) => p.parent))) {
    const refs = cac(line, "DocumentReference");
    const type = (ref: XmlElement) => cbc(ref, "DocumentTypeCode");
    if (!refs.some((r) => type(r).some((t) => textOf(t) === "130")))
      fail(
        "aligned-ibrp-060",
        "invalid_value",
        refs,
        "A kept line document reference's type isn't 130",
      );
    const typed = refs.filter((r) =>
      type(r).some((t) =>
        v114 ? normalizeSpace(textOf(t)) === "130" : numberOf(textOf(t)) === 130,
      ),
    );
    if (typed.length > 1)
      fail(
        "ibr-089",
        "invalid_value",
        typed,
        "A line has more than one document reference of type 130",
      );
    if (v114) {
      const others = refs.filter((r) => {
        const [t] = type(r);
        return t === undefined || normalizeSpace(textOf(t)) !== "130";
      });
      if (others.length > 1)
        fail(
          "ibr-sr-68",
          "invalid_value",
          others,
          "A line has more than one document reference of another type",
        );
    }
    for (const ref of refs) {
      const index = indexOf.get(ref);
      if (index === undefined) continue;
      schemes(ref, index);
    }
  }

  // An additional document reference.
  if (kept("document-reference").length > 0) {
    const refs = cac(root, "AdditionalDocumentReference");
    const types = (ref: XmlElement) => cbc(ref, "DocumentTypeCode").map(textOf);
    for (const p of kept("document-reference")) {
      const ref = p.el;
      const t = types(ref);
      const [id] = cbc(ref, "ID");
      if (id === undefined || normalizeSpace(textOf(id)) === "")
        fail("ibr-052", "missing_term", p.index, "A kept additional document reference has no ID");
      const schemed = cbc(ref, "ID").some((i) => attrOf(i, "schemeID") !== undefined);
      if (
        !(t.includes("130") || (isCreditNote && t.includes("50")) || (!schemed && t.length === 0))
      )
        fail(
          "aligned-ibrp-sr-43",
          "invalid_value",
          p.index,
          `A kept additional document reference's type, "${t.join(", ")}", isn't 130${isCreditNote ? " or 50" : ""}, and it has a type or a schemeID`,
        );
      if (cbc(ref, "DocumentDescription").length > 1)
        fail(
          "ibr-sr-33",
          "invalid_value",
          p.index,
          "A kept additional document reference has more than one description",
        );
      if (t.includes("130")) {
        if (cac(ref, "Attachment").length > 0)
          fail(
            "ibr-071",
            "invalid_value",
            p.index,
            "A kept invoiced object reference (type 130) has an attachment",
          );
        if (cbc(ref, "DocumentDescription").length > 0)
          fail(
            "ibr-072",
            "invalid_value",
            p.index,
            "A kept invoiced object reference (type 130) has a description",
          );
      }
      schemes(ref, p.index);
      for (const object of subtree(ref).filter((el) => el.local.endsWith("BinaryObject"))) {
        // The schema needs a mimeCode: one with none was refused before writing (xsd.ts).
        const mime = attrOf(object, "mimeCode") as string;
        if (attrOf(object, "filename") === undefined)
          fail("ibr-075", "missing_term", p.index, "A kept attached document has no file name");
        if (!isBase64(textOf(object)))
          fail(
            "unmapped",
            "invalid_value",
            p.index,
            "A kept attached document isn't base64, which the schema needs",
          );
        if (!lists.mime.has(mime)) {
          if (mime !== "application/xml")
            fail(
              "ibr-cl-24",
              "invalid_value",
              p.index,
              `A kept attached document's mimeCode, "${mime}", isn't one PINT A-NZ allows`,
            );
          fail(
            "aligned-ibrp-cl-04",
            "invalid_value",
            p.index,
            `A kept attached document's mimeCode, "${mime}", isn't one PINT A-NZ allows`,
          );
        }
      }
    }
    const invoiced = refs.filter((r) => types(r).includes("130"));
    if (invoiced.length > 1)
      fail(
        "ibr-078",
        "invalid_value",
        invoiced,
        "More than one additional document reference is of type 130",
      );
    const projects = refs.filter((r) => types(r).includes("50"));
    if (projects.length > 1)
      fail(
        "ibr-090",
        "invalid_value",
        projects,
        "More than one additional document reference is of type 50",
      );
  }

  // Identifiers in a kept party, as their schemes' rules test them.
  const identifiers = (p: PlacedKept) => {
    // Read once for the fragment, not once for each of its identifiers.
    const legal = new Set(down(p.el, "cac:PartyLegalEntity", "cbc:CompanyID"));
    for (const el of subtree(p.el)) {
      const scheme = attrOf(el, "schemeID");
      if (scheme === undefined || el.ns !== NS.cbc) continue;
      if (el.local === "ID" && p.el !== el) {
        const sepa = normalizeSpace(scheme) === "SEPA" && placeAt.get(p.index) === "payee";
        if (!sepa && !onList(lists.icd, scheme))
          fail(
            "ibr-cl-10",
            "invalid_value",
            p.index,
            `A kept party identifier's scheme, "${scheme}", isn't an ISO 6523 ICD code`,
          );
      }
      if (el.local === "CompanyID" && !onList(lists.icd, scheme) && legal.has(el))
        fail(
          "ibr-cl-11",
          "invalid_value",
          p.index,
          `A kept legal registration's scheme, "${scheme}", isn't an ISO 6523 ICD code`,
        );
      if (el.local !== "ID" && el.local !== "CompanyID" && el.local !== "EndpointID") continue;
      // At 1.1.4 an empty identifier fails ibr-079 alone: observed with the
      // validator, no format rule is tested on it there.
      if (v114 && normalizeSpace(textOf(el)) === "") continue;
      const rule =
        identifierRule(scheme, textOf(el)) ?? identifierFormatRule(scheme, textOf(el), target);
      if (rule !== undefined)
        fail(
          rule,
          "invalid_value",
          p.index,
          `A kept identifier, "${textOf(el)}", isn't valid under its scheme ${scheme}`,
        );
    }
  };

  // The payee.
  const payees = cac(root, "PayeeParty");
  if (payees.length > 1)
    fail(
      "unmapped",
      "invalid_value",
      payees,
      "A kept payee is a second one: the UBL schema allows one",
    );
  const supplier = down(root, "cac:AccountingSupplierParty", "cac:Party")[0];
  // A kept prepaid payment needs the prepaid amount (ibr-093), as observed with
  // the validator, whatever the payment holds.
  const prepaid = cac(root, "LegalMonetaryTotal").some((t) => cbc(t, "PrepaidAmount").length > 0);
  if (!prepaid)
    for (const p of kept("prepaid-payment"))
      fail(
        "ibr-093",
        "missing_term",
        p.index,
        "A kept prepaid payment needs the prepaid amount (ibt-113, totals.paid)",
      );

  // A kept payee's address, and the seller's registration address: an ISO 3166
  // country (ibr-cl-14), as the tax representative's.
  for (const [place, at, whose] of [
    ["payee", ["cac:PostalAddress"], "payee"],
    ["registration-address", [], "seller's registration address"],
  ] as const)
    for (const p of kept(place))
      for (const country of down(p.el, ...at, "cac:Country", "cbc:IdentificationCode"))
        if (!onList(lists.country, textOf(country)))
          fail(
            "ibr-cl-14",
            "invalid_value",
            p.index,
            `The kept ${whose}'s country, "${textOf(country)}", isn't an ISO 3166 code`,
          );

  // The seller's names and identifiers, read once for every payee, as sets
  // of what is compared: a payee's are each looked up, not searched for.
  const registration = down(supplier, "cac:PartyLegalEntity", "cbc:RegistrationName").map(textOf);
  const registrationSet = new Set(registration);
  const registrationUpper = new Set(registration.map((r) => normalizeSpace(r).toUpperCase()));
  const notSepa = (els: XmlElement[]) =>
    els.filter((e) => normalizeSpace(attrOf(e, "schemeID") ?? "").toUpperCase() !== "SEPA");
  // An identifier as sameAsSeller compares it: its text and its scheme, normalized.
  const idKey = (x: XmlElement) =>
    JSON.stringify([
      normalizeSpace(textOf(x)),
      normalizeSpace(attrOf(x, "schemeID") ?? "").toUpperCase(),
    ]);
  const sellerCompanies = down(supplier, "cac:PartyLegalEntity", "cbc:CompanyID");
  const sellerCompanyKeys = new Set(sellerCompanies.map(idKey));
  const sellerIds114 = notSepa(down(supplier, "cac:PartyIdentification", "cbc:ID"));
  const sellerIdKeys = new Set(sellerIds114.map(idKey));
  const sellerNames = new Set(down(supplier, "cac:PartyName", "cbc:Name").map(textOf));
  const sellerIdTexts = new Set(down(supplier, "cac:PartyIdentification", "cbc:ID").map(textOf));
  for (const p of kept("payee")) {
    const names = down(p.el, "cac:PartyName", "cbc:Name");
    const ids = down(p.el, "cac:PartyIdentification", "cbc:ID");
    const companies = down(p.el, "cac:PartyLegalEntity", "cbc:CompanyID");
    const sameAsSeller = (a: XmlElement[], seller: ReadonlySet<string>) =>
      a.some((x) => seller.has(idKey(x)));
    let distinct: boolean;
    if (v114) {
      if (companies.length > 0 && sellerCompanies.length > 0)
        distinct = !sameAsSeller(companies, sellerCompanyKeys);
      else if (notSepa(ids).length > 0 && sellerIds114.length > 0)
        distinct = !sameAsSeller(notSepa(ids), sellerIdKeys);
      else
        distinct = !names.some((n) =>
          registrationUpper.has(normalizeSpace(textOf(n)).toUpperCase()),
        );
      if (!names.some((n) => normalizeSpace(textOf(n)) !== "")) distinct = false;
    } else {
      distinct =
        names.length > 0 &&
        !names.some((n) => sellerNames.has(textOf(n))) &&
        !ids.some((i) => sellerIdTexts.has(textOf(i)));
    }
    if (!distinct)
      fail(
        "ibr-017",
        "invalid_value",
        p.index,
        "The kept payee needs a name, and must be a party other than the seller",
      );
    const namedAsSeller = !v114 && names.some((n) => registrationSet.has(textOf(n)));
    // At 1.1.3 the scheme isn't normalized; one with none is counted at both.
    const counted = v114
      ? notSepa(ids)
      : ids.filter((i) => (attrOf(i, "schemeID") ?? "").toUpperCase() !== "SEPA");
    if (counted.length > 1 && !namedAsSeller)
      fail(
        "ibr-105",
        "invalid_value",
        p.index,
        "The kept payee has more than one identifier other than SEPA",
      );
    if (companies.length > 1 && !namedAsSeller)
      fail(
        "ibr-106",
        "invalid_value",
        p.index,
        "The kept payee has more than one legal registration",
      );
    if (names.length > 1 && !namedAsSeller)
      fail("ibr-sr-19", "invalid_value", p.index, "The kept payee has more than one name");
    identifiers(p);
  }

  // The seller's tax representative.
  const representatives = cac(root, "TaxRepresentativeParty");
  if (representatives.length > 1)
    fail(
      "unmapped",
      "invalid_value",
      representatives,
      "A kept tax representative is a second one: the UBL schema allows one",
    );
  for (const p of kept("tax-representative")) {
    const names = down(p.el, "cac:PartyName", "cbc:Name");
    const named = v114
      ? names.some((n) => normalizeSpace(textOf(n)) !== "")
      : normalizeSpace(names[0] === undefined ? "" : textOf(names[0])) !== "";
    if (!named) fail("ibr-018", "missing_term", p.index, "The kept tax representative has no name");
    // Observed with the validator: 1.1.3 passes a second name here.
    if (v114 && names.length > 1)
      fail(
        "ibr-sr-22",
        "invalid_value",
        p.index,
        "The kept tax representative has more than one name",
      );
    const addresses = cac(p.el, "PostalAddress");
    if (addresses.length === 0)
      fail("ibr-019", "missing_term", p.index, "The kept tax representative has no postal address");
    for (const address of addresses) {
      const [country] = down(address, "cac:Country", "cbc:IdentificationCode");
      if (normalizeSpace(country === undefined ? "" : textOf(country)) === "")
        fail(
          "ibr-020",
          "missing_term",
          p.index,
          "The kept tax representative's address has no country",
        );
      if (down(address, "cac:AddressLine", "cbc:Line").length > 1)
        fail(
          "ibr-sr-55",
          "invalid_value",
          p.index,
          "The kept tax representative's address has more than one address line",
        );
    }
    for (const country of down(p.el, "cac:PostalAddress", "cac:Country", "cbc:IdentificationCode"))
      if (!onList(lists.country, textOf(country)))
        fail(
          "ibr-cl-14",
          "invalid_value",
          p.index,
          `The kept tax representative's country, "${textOf(country)}", isn't an ISO 3166 code`,
        );
    const taxIds = down(p.el, "cac:PartyTaxScheme", "cbc:CompanyID");
    if (taxIds.length === 0)
      fail(
        v114 ? "aligned-ibr-006-aunz" : "ibr-056",
        "missing_term",
        p.index,
        "The kept tax representative has no tax identifier",
      );
    if (v114 && taxIds.length > 1)
      fail(
        "ibr-sr-23",
        "invalid_value",
        p.index,
        "The kept tax representative has more than one tax identifier",
      );
    if (v114 && cac(p.el, "PartyTaxScheme").length > 1)
      fail(
        "ibr-sr-64",
        "invalid_value",
        p.index,
        "The kept tax representative has more than one tax scheme",
      );
    identifiers(p);
  }

  // A line's price discount. Each price's amount is read once, however many
  // discounts it holds.
  const priceAmounts = new Map<XmlElement, XmlElement | undefined>();
  for (const p of kept("price-discount")) {
    const [base] = cbc(p.el, "BaseAmount");
    const [amount] = cbc(p.el, "Amount");
    if (!priceAmounts.has(p.parent)) priceAmounts.set(p.parent, cbc(p.parent, "PriceAmount")[0]);
    const price = priceAmounts.get(p.parent);
    if (base !== undefined) {
      const b = parseDecimal(xmlTrim(textOf(base)));
      const a = amount === undefined ? null : parseDecimal(xmlTrim(textOf(amount)));
      const pr = price === undefined ? null : parseDecimal(xmlTrim(textOf(price)));
      if (b !== null && a !== null && (pr === null || compare(pr, subtract(b, a)) !== 0))
        fail(
          "aligned-ibrp-004",
          "arithmetic",
          p.index,
          "A kept price discount's base amount less its amount isn't the line's price",
        );
    }
  }
  const lines = new Set(kept("price-discount").map((p) => p.parent));
  for (const price of lines) {
    const discounts = cac(price, "AllowanceCharge");
    const bases = discounts.flatMap((d) => cbc(d, "BaseAmount")).map((b) => numberOf(textOf(b)));
    if (bases.length > 0 && !bases.some((n) => n >= 0))
      fail(
        "ibr-028",
        "invalid_value",
        discounts,
        "A kept price discount's base amount is below zero",
      );
    if (discounts.flatMap((d) => cbc(d, "Amount")).length > 1)
      fail("ibr-111", "invalid_value", discounts, "A line's price has more than one discount");
  }

  // A document the schema fails gets no schematron, so a kept schema failure
  // is named alone: the rules beside it don't fire.
  const findings = [...found.values()];
  const schema = findings.filter((f) => f.rule === "unmapped");
  return schema.length > 0 ? schema : findings;
}
