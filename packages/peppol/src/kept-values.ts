// PINT A-NZ rules on the form of an amount or a date, evaluated on the
// written document at each amount or date in a kept fragment, wherever the
// fragment is placed, a quantity's unit code (ibr-cl-23), an allowance or
// charge reason code (ibr-cl-19, ibr-cl-20), and the rule that
// a tax point date and an invoicing period description code are not both
// given.
//
// Each is written by hand from the rule's published page (docs.peppol.eu,
// PINT A-NZ 1.1.3 invoice rules), and was observed with the validator on
// PINT A-NZ 1.1.3 and 1.1.4 (artefacts as of December 2026) in a passing
// document changed to fail it, at payment terms, a prepaid payment, a
// withholding tax total, a tax total's rounding amount, a line's tax total,
// an item price extension, a tax point date, an order reference's issue
// date and a base quantity's unit code: each fires at both. ibr-cl-23 reads
// the code with spaces normalised, and not at all where none is given. At 1.1.4 an amount may have as many decimals as
// its currency's minor unit (currencyDecimals), a paid amount and a per-unit
// tax amount are read for their currency too, and a payment's received date
// and an instalment's due date for their form: observed to fire at 1.1.4
// only. A reason code is read trimmed, against the list its allowance or
// charge's indicator names (false or 0, true or 1, trimmed): observed on a
// price discount at both. No rule text is taken from
// the validation artefacts, and no publisher XPath is run.
//
// A kept tax total's decimals and currency code, and a kept price discount's
// currency, are read where they are placed (kept-checks.ts), so those rules
// here leave them out.

import { isTime } from "./kept-checks";
import { keptPlace } from "./kept-rules";
import { currencyDecimals, pintCodeLists } from "./pint-code-lists";
import type { Target } from "./targets";
import { NS, textOf, type XmlElement } from "./xml/tree";

/** XPath normalize-space: XML whitespace runs to one space, trimmed. */
const normalizeSpace = (value: string) => value.replace(/[ \t\r\n]+/g, " ").trim();

/** The amounts ibr-cl-03 reads the currency of. */
const CURRENCY_LISTED = new Set([
  "Amount",
  "BaseAmount",
  "PriceAmount",
  "TaxAmount",
  "TaxableAmount",
  "LineExtensionAmount",
  "TaxExclusiveAmount",
  "TaxInclusiveAmount",
  "AllowanceTotalAmount",
  "ChargeTotalAmount",
  "PrepaidAmount",
  "PayableRoundingAmount",
  "PayableAmount",
]);

/** The amounts ibr-126 reads anywhere: ibr-cl-03's but the tax amounts. */
const IN_DOCUMENT_CURRENCY = new Set(
  [...CURRENCY_LISTED].filter((n) => n !== "TaxAmount" && n !== "TaxableAmount"),
);

/** The amounts both read at 1.1.4 as well: a prepaid payment's, and a per-unit tax. */
const AMOUNTS_114 = new Set(["PaidAmount", "PerUnitAmount"]);

/** The dates ibr-073 reads at 1.1.4 as well: a payment's received date, an instalment's due date. */
const DATES_114 = new Set(["ReceivedDate", "InstallmentDueDate"]);

/** The dates ibr-073 reads. */
const DATES = new Set([
  "IssueDate",
  "DueDate",
  "TaxPointDate",
  "StartDate",
  "EndDate",
  "ActualDeliveryDate",
]);

/** The quantities ibr-cl-23 reads the unit code of. */
const QUANTITIES = new Set(["InvoicedQuantity", "BaseQuantity", "CreditedQuantity"]);

/** The rules evaluated here. */
export const VALUE_RULE_IDS: ReadonlySet<string> = new Set([
  "ibr-119",
  "ibr-cl-23",
  "ibr-cl-19",
  "ibr-cl-20",
  "aligned-ibrp-005",
  "ibr-cl-03",
  "ibr-126",
  "ibr-073",
  "aligned-ibrp-006",
]);

/**
 * The places whose amounts are read, for some of these rules, where they are
 * placed (kept-checks.ts): a tax total's decimals and currency code, and a
 * price discount's currency. The rules left here for each.
 */
const READ_THERE: Readonly<Record<string, ReadonlySet<string>>> = {
  "tax-total": new Set([
    "ibr-126",
    "ibr-073",
    "aligned-ibrp-006",
    "ibr-cl-23",
    "ibr-119",
    "ibr-cl-19",
    "ibr-cl-20",
  ]),
  "price-discount": new Set([
    "ibr-073",
    "aligned-ibrp-006",
    "ibr-cl-23",
    "ibr-119",
    "ibr-cl-19",
    "ibr-cl-20",
  ]),
};

/**
 * The rules evaluated here on a kept fragment at `path`. None on a kept
 * attribute: it is set on an element the library writes, and read only
 * where its element is kept.
 */
export function valueRulesAt(path: string): ReadonlySet<string> {
  if (path.includes("/@")) return new Set();
  return READ_THERE[keptPlace(path) ?? ""] ?? VALUE_RULE_IDS;
}

/** A rule's finding: the kept fragments it fails at, by index. */
export interface ValueFinding {
  rule: string;
  indexes: number[];
  message: string;
}

/** An element's string value: all the text in it. */
function stringValue(el: XmlElement): string {
  return el.children
    .map((c) => (c.kind === "text" ? c.value : c.kind === "element" ? stringValue(c) : ""))
    .join("");
}

const attrOf = (el: XmlElement, local: string) =>
  el.attrs.find((a) => a.ns === "" && a.local === local)?.value;

const childrenOf = (el: XmlElement) =>
  el.children.filter((c): c is XmlElement => c.kind === "element");

const isCbc = (el: XmlElement, local: string) => el.ns === NS.cbc && el.local === local;
const isCac = (el: XmlElement, local: string) => el.ns === NS.cac && el.local === local;

/**
 * Each value rule that fails on the written document at an amount or date
 * in a kept fragment, and aligned-ibrp-006 where a kept fragment holds the
 * tax point date or a period description code that fails it.
 */
export function keptValueFindings(
  root: XmlElement,
  placed: ReadonlyMap<number, { el: XmlElement }>,
  paths: readonly { path: string }[],
  target: Target,
): ValueFinding[] {
  const lists = pintCodeLists(target);
  const v114 = target !== "pint-aunz@1.1.3";
  const documentCurrencies = childrenOf(root)
    .filter((c) => isCbc(c, "DocumentCurrencyCode"))
    .map(textOf);
  const found = new Map<string, ValueFinding>();
  const fail = (rule: string, index: number, message: string) => {
    const entry = found.get(rule) ?? { rule, indexes: [], message };
    if (!entry.indexes.includes(index)) entry.indexes.push(index);
    found.set(rule, entry);
  };
  // Each element's ancestors, nearest last.
  const visit = (
    el: XmlElement,
    chain: readonly XmlElement[],
    index: number,
    rules: ReadonlySet<string>,
  ) => {
    const parent = chain[chain.length - 1];
    const grandparent = chain[chain.length - 2];
    const underPriceDiscount = chain.some(
      (a, i) => isCac(a, "AllowanceCharge") && i > 0 && isCac(chain[i - 1] as XmlElement, "Price"),
    );
    if (el.local.endsWith("Amount")) {
      const text = stringValue(el);
      const currency = attrOf(el, "currencyID");
      if (
        rules.has("aligned-ibrp-005") &&
        !el.local.endsWith("PriceAmount") &&
        !underPriceDiscount
      ) {
        const allowed = currencyDecimals(currency, target);
        const decimals = text.includes(".") ? text.slice(text.indexOf(".") + 1).length : 0;
        if (decimals > allowed)
          fail(
            "aligned-ibrp-005",
            index,
            `A kept ${el.local}, "${text}", has more than ${allowed} decimals`,
          );
      }
      if (el.ns === NS.cbc && currency !== undefined) {
        const code = normalizeSpace(currency);
        if (
          rules.has("ibr-cl-03") &&
          (CURRENCY_LISTED.has(el.local) || (v114 && AMOUNTS_114.has(el.local))) &&
          (code.includes(" ") || !lists.currency.has(code))
        )
          fail(
            "ibr-cl-03",
            index,
            `A kept ${el.local}'s currency, "${currency}", isn't an ISO 4217 code`,
          );
        // A tax subtotal's amounts, in a tax total whose tax amount is in the
        // document's currency, are read too.
        const inSubtotal =
          (el.local === "TaxableAmount" || el.local === "TaxAmount") &&
          parent !== undefined &&
          isCac(parent, "TaxSubtotal") &&
          grandparent !== undefined &&
          isCac(grandparent, "TaxTotal") &&
          childrenOf(grandparent).some(
            (t) =>
              isCbc(t, "TaxAmount") && documentCurrencies.includes(attrOf(t, "currencyID") ?? ""),
          );
        if (
          rules.has("ibr-126") &&
          (IN_DOCUMENT_CURRENCY.has(el.local) ||
            (v114 && AMOUNTS_114.has(el.local)) ||
            inSubtotal) &&
          !chain.some((a) => isCac(a, "ItemPriceExtension")) &&
          !documentCurrencies.includes(currency)
        )
          fail(
            "ibr-126",
            index,
            `A kept ${el.local} is in "${currency}", not the document's currency`,
          );
      }
    }
    // A time, as xs:time reads one: the schema reads it so first (xsd.ts),
    // so one that fails here is refused under `unmapped` before this.
    if (el.ns === NS.cbc && el.local.endsWith("Time") && !isTime(stringValue(el)))
      fail("ibr-119", index, `A kept ${el.local}, "${stringValue(el)}", isn't a time`);
    // A reason code, on the list its allowance or charge's indicator names.
    if (
      isCbc(el, "AllowanceChargeReasonCode") &&
      parent !== undefined &&
      isCac(parent, "AllowanceCharge")
    ) {
      const indicator = childrenOf(parent).find((c) => isCbc(c, "ChargeIndicator"));
      const kind = normalizeSpace(indicator === undefined ? "" : stringValue(indicator));
      const charge = kind === "true" || kind === "1";
      const rule = charge ? "ibr-cl-20" : "ibr-cl-19";
      const code = normalizeSpace(stringValue(el));
      if (
        (charge || kind === "false" || kind === "0") &&
        rules.has(rule) &&
        (code.includes(" ") || !(charge ? lists.chargeReason : lists.allowanceReason).has(code))
      )
        fail(
          rule,
          index,
          `A kept ${charge ? "charge" : "allowance"} reason code, "${stringValue(el)}", isn't on the UNCL ${charge ? "7161" : "5189"} list PINT A-NZ takes`,
        );
    }
    // A quantity's unit code, where one is given, on the UN/ECE list.
    const unit = attrOf(el, "unitCode");
    if (el.ns === NS.cbc && QUANTITIES.has(el.local) && unit !== undefined) {
      const code = normalizeSpace(unit);
      if (code.includes(" ") || !lists.unit.has(code))
        fail(
          "ibr-cl-23",
          index,
          `A kept ${el.local}'s unit code, "${unit}", isn't a UN/ECE Recommendation 20 or 21 code`,
        );
    }
    if (el.ns === NS.cbc && (DATES.has(el.local) || (v114 && DATES_114.has(el.local)))) {
      const text = textOf(el);
      // One the schema reads (kept-fragments.ts checks that), PINT takes only
      // as its ten characters: no spaces around it and no time zone.
      if (!/^\d{4}-\d{2}-\d{2}$/.test(text))
        fail(
          "ibr-073",
          index,
          `A kept ${el.local}, "${text}", isn't a date as PINT A-NZ takes it: YYYY-MM-DD, no spaces, no time zone`,
        );
    }
    for (const c of childrenOf(el)) visit(c, [...chain, el], index, rules);
  };
  const keptBy = new Map<XmlElement, number>();
  for (const [index, { el }] of placed) keptBy.set(el, index);
  const walk = (el: XmlElement, chain: readonly XmlElement[]) => {
    const index = keptBy.get(el);
    if (index === undefined) {
      for (const c of childrenOf(el)) walk(c, [...chain, el]);
      return;
    }
    const path = paths[index]?.path ?? "";
    visit(el, chain, index, valueRulesAt(path));
  };
  walk(root, []);

  // A tax point date and a period description code: one of them, not both.
  const points = childrenOf(root).filter((c) => isCbc(c, "TaxPointDate"));
  const codes = childrenOf(root)
    .filter((c) => isCac(c, "InvoicePeriod"))
    .flatMap((p) => childrenOf(p).filter((c) => isCbc(c, "DescriptionCode")));
  if (points.length > 0 && codes.length > 0) {
    const kept = (el: XmlElement, owner: XmlElement | undefined): number | undefined =>
      keptBy.get(el) ?? (owner === undefined ? undefined : keptBy.get(owner));
    for (const el of points) {
      const index = kept(el, undefined);
      if (index !== undefined)
        fail(
          "aligned-ibrp-006",
          index,
          "The invoice has a tax point date, and the invoicing period a description code: PINT A-NZ allows one of them",
        );
    }
    for (const p of childrenOf(root).filter((c) => isCac(c, "InvoicePeriod")))
      for (const el of childrenOf(p).filter((c) => isCbc(c, "DescriptionCode"))) {
        const index = kept(el, p);
        if (index !== undefined)
          fail(
            "aligned-ibrp-006",
            index,
            "The invoice has a tax point date, and the invoicing period a description code: PINT A-NZ allows one of them",
          );
      }
  }
  return [...found.values()];
}
