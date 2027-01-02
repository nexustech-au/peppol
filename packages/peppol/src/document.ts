/**
 * The Bookkee JSON invoice document (schema 0.3), the parts this package
 * reads and writes. Money, quantities, prices and percents are decimal
 * strings kept at the scale printed; they are never JS numbers. Omitted means
 * not known.
 */

import type { TaxCategoryCode, TaxRate } from "./codelists";

/**
 * A decimal string such as "10.00" or "-0.02": an optional minus, digits with
 * no leading zero, and an optional fraction. Any other form ("+1", ".5",
 * "10.", "0100", padding) is refused. Written as given.
 */
export type DecimalString = string;

/** A calendar date, YYYY-MM-DD. */
export type IsoDate = string;

/**
 * The document type (ibt-003): 380, 381 or 383, or for `other` the
 * `type_code` given.
 */
export type DocumentType = "invoice" | "credit_note" | "debit_note" | "other";

/** An identifier with its scheme: a tax id's, for one. */
export interface Identifier {
  scheme: string;
  value: string;
}

/**
 * An identifier whose scheme may be absent: a party's (ibt-029, ibt-046) or a
 * delivery location's (ibt-071), where PINT A-NZ doesn't require one, and an
 * electronic address or barcode, where it does and `toUbl` refuses one with
 * none.
 */
export interface OptionalSchemeId {
  /** Absent when the document gives the id with no scheme; written with no schemeID. */
  scheme?: string;
  value: string;
}

/** An identifier printed for a party. */
export interface PartyIdentifier extends OptionalSchemeId {
  /** True for the party's legal registration (UBL `PartyLegalEntity/CompanyID`). */
  legal?: boolean;
}

/** A postal address. */
export interface Address {
  /** Street lines in order: street, additional street, address line. */
  lines?: string[];
  /** Suburb, town or city. */
  locality?: string;
  /** State, territory or region. */
  region?: string;
  postcode?: string;
  /** ISO 3166-1 alpha-2. */
  country?: string;
}

/** A contact at a party. */
export interface Contact {
  name?: string;
  phone?: string;
  email?: string;
}

/** The supplier (seller) or buyer. */
export interface Party {
  /** The legal (registration) name. */
  name?: string;
  /** Trading name. PINT ibt-028 (seller) and ibt-045 (buyer): the party's `PartyName`. */
  trading_name?: string;
  /**
   * The GST registration the document quotes: `AU:ABN` or `NZ:GST`. An NZBN
   * isn't one, and is refused here: give it in `identifiers`.
   */
  tax_id?: Identifier;
  identifiers?: PartyIdentifier[];
  /**
   * Peppol electronic address. `scheme` is an EAS code such as "0151".
   * @remarks The scheme is mandatory: `toUbl` refuses one with none under
   * ibr-062 (seller) or ibr-063 (buyer).
   */
  endpoint?: OptionalSchemeId;
  address?: Address;
  contact?: Contact;
}

/** Document references, as printed. */
export interface References {
  purchase_order?: string;
  sales_order?: string;
  buyer_reference?: string;
  contract?: string;
  project?: string;
  despatch?: string;
  receipt?: string;
  tender?: string;
  /** The supplier's account number for the buyer. */
  customer_account?: string;
  /** Other references, in any shape. Not written. */
  others?: object[];
}

/** A delivery. */
export interface Delivery {
  date?: IsoDate;
  location?: { id?: OptionalSchemeId; address?: Address };
  party_name?: string;
}

/**
 * A tax, declared once in `tax_codes` and referred to by its `id` from the
 * lines, document allowances and charges, and tax breakdown rows.
 */
export interface TaxCode {
  /** Unique in the document. */
  id: string;
  /** The ledger's name for the tax. Not written. */
  name?: string;
  /** `GST`, or `other` for a tax given by its PINT category. */
  category: "GST" | "other";
  /** The GST rate. For category `GST`. */
  rate?: TaxRate;
  /**
   * Percent units: "10" is 10 %. Required for `standard`; 0 or absent for
   * `free`, `input_taxed` and `export`; 0 or absent, and never written, for
   * `out_of_scope`.
   */
  percent?: DecimalString;
  /**
   * The PINT category, for category `other` only. S, Z, E, G and O are the
   * codes PINT A-NZ uses: `toUbl` refuses any other value under
   * aligned-ibrp-cl-01-aunz, a blank one as missing_term, and one with
   * anything around it, as " S". `toJson` reads a received one with its
   * outer XML whitespace trimmed, as the validator reads it.
   */
  pint_category?: TaxCategoryCode | (string & {});
}

/** An item's tax: its code, and its GST when printed. */
export interface ItemTax {
  /** A `tax_codes` id. */
  code: string;
  /** The item's GST. */
  amount?: DecimalString;
}

/**
 * A tax breakdown row: one per code. Rows for codes of one rate are written
 * as one, their sum.
 */
export interface TaxBreakdown {
  /** A `tax_codes` id. */
  code: string;
  base: DecimalString;
  amount: DecimalString;
}

/** A tracking category and option a ledger codes an item to. */
export interface Tracking {
  category?: string;
  option?: string;
}

/** How the ledger codes an item. `toUbl` ignores it. */
export interface Bookkeeping {
  account?: string;
  project?: string;
  cost_centre?: string;
  tracking?: Tracking[];
}

/** A line's allowance or charge (ibg-27, ibg-28): GST-exclusive, in the line's net. */
export interface LineAllowanceCharge {
  kind: "allowance" | "charge";
  reason?: string;
  reason_code?: string;
  amount?: DecimalString;
  base?: DecimalString;
  percent?: DecimalString;
}

/**
 * A document allowance or charge (ibg-20, ibg-21). Like a line, it gives a
 * tax code, its `amount` (its net, ibt-092 or ibt-099) or its `total`, and
 * its `tax.amount` when it has one to give.
 */
export interface AllowanceCharge extends LineAllowanceCharge {
  tax?: ItemTax;
  /** GST-inclusive: `amount` + `tax.amount`. */
  total?: DecimalString;
  bookkeeping?: Bookkeeping;
}

/** A period. */
export interface Period {
  start?: IsoDate;
  end?: IsoDate;
}

/**
 * The invoicing period (ibg-14). It has a start, an end, or both, or only a
 * `tax_point_code` (ibr-co-19).
 */
export interface InvoicePeriod extends Period {
  /**
   * When GST falls due, as a code (ibt-008, the period's DescriptionCode):
   * "3", the invoice's issue date; "35", the delivery date; "432", the date
   * paid to. Another is refused (aligned-ibrp-cl-02). A document with a tax
   * point date (ibt-007) can't have one too (aligned-ibrp-006). A line's
   * period has none.
   */
  tax_point_code?: string;
}

/**
 * How many units a line's price is for (ibg-30's base quantity): 12.00 per
 * 100 screws is `unit_price` "12.00" and a base quantity of "100".
 */
export interface BaseQuantity {
  /** Above zero (ibt-149, ibr-087). */
  value: DecimalString;
  /** As printed. Without one, it is the line's unit. Not written to UBL. */
  unit?: string;
  /** The UN/ECE code (ibt-150), the same as the line's (ibr-088). Without one, it is the line's `unit_code`. */
  unit_code?: string;
}

/**
 * An invoice line. It gives a tax code, its `net` (GST-exclusive, ibt-131)
 * or its `total` (GST-inclusive), and its `tax.amount` (its GST) when it
 * has one to give. Without it, `toUbl` works out the GST from the code's
 * percent: net × percent, or total × percent ÷ (100 + percent), rounded half
 * away from zero to the currency's decimals. Net + GST = total, and all
 * three, when given, agree exactly.
 */
export interface Line {
  id?: string;
  /** The item's name (ibt-153). */
  name: string;
  /** The item's description (ibt-154). */
  description?: string;
  /** The seller's item id (ibt-155). */
  sku?: string;
  /** The buyer's item id (ibt-156). */
  buyer_item_id?: string;
  /**
   * The item's standard id (ibt-157): its scheme an ISO 6523 ICD code, such
   * as `0160` for a GTIN (ibr-cl-21). No scheme name is read as one.
   * @remarks The scheme is mandatory: `toUbl` refuses one with none under
   * ibr-064.
   */
  barcode?: OptionalSchemeId;
  /** ISO 3166-1 alpha-2 (ibt-159, ibr-cl-15). */
  origin_country?: string;
  order_line_ref?: string;
  /** Absent means 1, or −1 when the net is negative. */
  quantity?: DecimalString;
  /** As printed. */
  unit?: string;
  /** UN/ECE Rec 20 (or Rec 21 with X) code. */
  unit_code?: string;
  /**
   * GST-exclusive. Absent means the net ÷ the quantity (× the base quantity),
   * only where that division is exact in at most 6 decimals: otherwise the
   * line is refused as missing its price (ibt-146).
   */
  unit_price?: DecimalString;
  /** How many units the price is for. Absent means 1. */
  base_quantity?: BaseQuantity;
  allowances_charges?: LineAllowanceCharge[];
  tax: ItemTax;
  /** GST-exclusive (ibt-131). */
  net?: DecimalString;
  /** GST-inclusive: `net` + `tax.amount`. */
  total?: DecimalString;
  period?: Period;
  bookkeeping?: Bookkeeping;
  /**
   * The caller's own extensions, keyed by reverse DNS. `toUbl` ignores every
   * key but `org.peppol`, which it refuses on a line (`unmapped`): a line's
   * kept fragments are the document's, in its `ext`, with their paths.
   * `toJson` never writes one.
   */
  ext?: Ext;
}

/** Extensions keyed by reverse DNS. */
export type Ext = Record<string, object>;

/**
 * Document totals. `net`, `tax` and `total` are required; the sums of the
 * lines, allowances and charges are their exact sums when absent.
 */
export interface Totals {
  lines?: DecimalString;
  allowances?: DecimalString;
  charges?: DecimalString;
  net: DecimalString;
  tax: DecimalString;
  rounding?: DecimalString;
  total: DecimalString;
  paid?: DecimalString;
  due?: DecimalString;
}

/** A bank or other account to pay into. */
export interface PaymentAccount {
  /** `AU:BSB`, `NZ:BANK`, `IBAN`, `AU:PAYID`; absent when not known. */
  scheme?: string;
  branch?: string;
  id: string;
  name?: string;
}

/** One way to pay. */
export interface PaymentMeans {
  /**
   * UNCL4461 code, or `BPAY` (Bookkee's marker, with `bpay`). With an account
   * and no code, toUbl writes 30 (credit transfer); a credit transfer (30, 58)
   * with no account id (ibt-084) is refused (aligned-ibrp-018 when the code
   * is given). BPAY is written as A-NZ
   * Guidance Note 02 shows: code 30, the biller code as the account, branch
   * `BPAY` and the CRN as the payment id. The biller code must be non-blank;
   * a missing or blank CRN is left out (PINT does not require it), and toJson
   * reads such an entry back as BPAY with no `crn`.
   */
  code?: string;
  /** The payment means text (ibt-082). */
  text?: string;
  account?: PaymentAccount;
  bpay?: { biller_code: string; crn?: string };
  /**
   * A digital wallet. PINT has no wallet fields: it is written as code
   * `ZZZ`, the text "<token> on <network>" unless `text` is given, the
   * `address` as the account id and the `memo` as the remittance reference
   * when `payment.reference` isn't given.
   */
  wallet?: Wallet;
}

/** A digital wallet to pay into. */
export interface Wallet {
  network: string;
  chain_id?: string;
  token: string;
  token_contract?: string;
  address: string;
  memo?: string;
}

/** Payment terms and instructions. */
export interface Payment {
  terms?: string;
  reference?: string;
  means?: PaymentMeans[];
}

/** An invoice a credit or debit note refers to. */
export interface PrecedingInvoice {
  number?: string;
  issue_date?: IsoDate;
  id?: string;
}

/** A file referenced by hash. */
export interface Attachment {
  role?: string;
  media_type?: string;
  sha256?: string;
  name?: string;
  render_layout?: string;
}

/** A UBL element (or attribute) with no Bookkee field, kept so UBL → JSON → UBL loses nothing. */
export interface UnmappedFragment {
  /** Where it sits: `/Invoice/cac:InvoiceLine[2]/cac:Item[1]/cac:CommodityClassification[1]`, or `.../@name` for an attribute. */
  path: string;
  /** Its canonical XML (for an attribute, `name="value"`). */
  xml: string;
}

/** Peppol-specific values kept with the document under `ext."org.peppol"`. */
export interface PeppolExtension {
  customizationId?: string;
  profileId?: string;
  selfBilling?: boolean;
  unmapped?: UnmappedFragment[];
}

/**
 * The tax accounting currency (ibt-006) and the document's tax total in it
 * (ibt-111), for an invoice whose currency isn't the one its tax is accounted
 * in: a USD invoice with AU GST gives its AUD tax total here. Written as the
 * root's TaxCurrencyCode and a tax total in it with no breakdown. Nothing is
 * converted: the caller gives the amount in the tax currency.
 */
export interface TaxCurrency {
  /**
   * An ISO 4217 code (ibr-cl-05), not the document's currency (ibr-077). A
   * tax is accounted in the currency of the country that levies it: AU GST
   * in AUD, NZ GST in NZD. Another is written, and warned (W_TAX_CURRENCY).
   */
  code: string;
  /**
   * The tax total in the tax currency, with its currency's decimals
   * (aligned-ibrp-005, ibr-124), and of the same sign as `totals.tax`
   * (ibr-084). Required with a code (ibr-053, aligned-ibrp-022).
   */
  amount: DecimalString;
}

/** A Bookkee JSON document. */
export interface BookkeeDocument {
  /** The schema version: "0.3". Any other is refused. */
  bookkee: string;
  /**
   * A UUIDv7 chosen by the first producer of the record, Bookkee: `toUbl`
   * refuses a document with none, or one that isn't a UUIDv7, under
   * `bookkee`. Not written to UBL. Optional in the type, so a partial
   * document, such as `toJson`'s with no `options.id`, can be held.
   */
  id?: string;
  type?: DocumentType;
  /** The UNCL1001 type code (ibt-003), for `type` "other" only. */
  type_code?: string;
  currency?: string;
  /** The tax accounting currency and the tax total in it, when the tax isn't accounted in `currency`. */
  tax_currency?: TaxCurrency;
  /** The invoice number (ibt-001). */
  number: string;
  issue_date?: IsoDate;
  due_date?: IsoDate;
  period?: InvoicePeriod;
  supplier?: Party;
  buyer?: Party;
  references?: References;
  delivery?: Delivery;
  /** Each tax the document uses, at least one. */
  tax_codes: TaxCode[];
  lines?: Line[];
  allowances_charges?: AllowanceCharge[];
  taxes?: TaxBreakdown[];
  totals?: Totals;
  payment?: Payment;
  preceding?: PrecedingInvoice[];
  notes?: string[];
  attachments?: Attachment[];
  /** The ledger's narration. `toUbl` ignores it. */
  narration?: string;
  evidence?: unknown;
  ext?: { "org.peppol"?: PeppolExtension; [key: string]: unknown };
}

/** The schema version toJson writes. */
export const BOOKKEE_VERSION = "0.3";
