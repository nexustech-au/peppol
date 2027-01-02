// The currency a seller's GST is accounted in, and the warning when an
// invoice's tax currency isn't it. A tax is accounted in the currency of the
// country that levies it. PINT A-NZ ties the tax currency (ibt-006) to no
// country, so another is written and warned, never refused, and nothing is
// converted: the caller gives the tax total in the tax currency.

import { xmlTrim } from "./xml/tree";

/** Each country's GST currency, and how its seller is named in a warning. */
export const GST_CURRENCY: ReadonlyMap<string, { currency: string; seller: string }> = new Map([
  ["AU", { currency: "AUD", seller: "an Australian seller" }],
  ["NZ", { currency: "NZD", seller: "a New Zealand seller" }],
]);

/** A W_TAX_CURRENCY warning: its detail and pointer. */
export interface TaxCurrencyWarning {
  detail: string;
  pointer: string;
}

/**
 * Whether the document carries no GST: every tax category its lines,
 * document allowances and charges, and breakdown rows use is O (out of
 * scope). It carries GST, or can't be told not to, when any of them uses
 * another, or a tax code that isn't in `tax_codes`, or when none uses one.
 */
export function carriesNoGst(document: unknown): boolean {
  const d = (typeof document === "object" && document !== null ? document : {}) as Record<
    string,
    unknown
  >;
  const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
  const field = (value: unknown, key: string): unknown =>
    typeof value === "object" && value !== null
      ? (value as Record<string, unknown>)[key]
      : undefined;
  const outOfScope = new Set(
    list(d.tax_codes)
      .filter((c) => {
        const rate = field(c, "rate");
        const pint = field(c, "pint_category");
        return field(c, "category") === "other"
          ? typeof pint === "string" && xmlTrim(pint) === "O"
          : rate === "out_of_scope";
      })
      .map((c) => field(c, "id")),
  );
  const used = [
    ...list(d.lines).map((l) => field(field(l, "tax"), "code")),
    ...list(d.allowances_charges).map((a) => field(field(a, "tax"), "code")),
    ...list(d.taxes).map((t) => field(t, "code")),
  ];
  return used.length > 0 && used.every((id) => typeof id === "string" && outOfScope.has(id));
}

const code = (value: unknown) => (typeof value === "string" ? xmlTrim(value) : undefined);

/**
 * W_TAX_CURRENCY, or undefined: a tax currency given that isn't the seller
 * country's GST currency, or, with none given, an invoice currency that isn't
 * it. A seller in another country, or with none, isn't warned, and nor is an
 * invoice in its country's currency with no tax currency. An invoice that
 * carries no GST (`noGst`: every category out of scope) isn't warned,
 * whatever its currency.
 */
export function taxCurrencyWarning(
  sellerCountry: unknown,
  currency: unknown,
  taxCurrency: unknown,
  noGst = false,
): TaxCurrencyWarning | undefined {
  if (noGst) return undefined;
  const country = code(sellerCountry);
  const gst = country === undefined ? undefined : GST_CURRENCY.get(country);
  if (gst === undefined) return undefined;
  const tax = code(taxCurrency);
  if (tax !== undefined && tax !== "") {
    if (tax === gst.currency) return undefined;
    return {
      detail: `The tax currency is ${tax}: ${gst.seller}'s GST is accounted in ${gst.currency}`,
      pointer: "/tax_currency/code",
    };
  }
  const invoice = code(currency);
  if (invoice === undefined || invoice === "" || invoice === gst.currency) return undefined;
  return {
    detail: `The invoice is in ${invoice} with no tax currency: ${gst.seller}'s GST is accounted in ${gst.currency}, so give its tax total in ${gst.currency} in tax_currency`,
    pointer: "/currency",
  };
}
