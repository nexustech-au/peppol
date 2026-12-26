/**
 * The Bookkee JSON invoice document (schema 0.2), the parts this package
 * reads and writes. Money, quantities, prices and percents are decimal
 * strings kept at the scale printed; they are never JS numbers. Omitted means
 * not known.
 */

/** A decimal string such as "10.00" or "-0.02". */
export type DecimalString = string;

/** A calendar date, YYYY-MM-DD. */
export type IsoDate = string;

/** The document type, as the receiver sees it. */
export type DocumentType =
  "invoice" | "credit_note" | "debit_note" | "other" | "purchase_order" | "delivery_docket";

/** An identifier with its scheme (`AU:ABN`, `NZ:NZBN`, `GLN`, an ISO 6523 ICD code, ...). */
export interface SchemedId {
  /** Absent when the document printed the id with no scheme. */
  scheme?: string;
  value: string;
}

/** An identifier printed for a party. */
export interface PartyIdentifier extends SchemedId {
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
  /** The tax registration the document quotes: `AU:ABN`, `NZ:GST`. */
  tax_id?: SchemedId;
  identifiers?: PartyIdentifier[];
  /** Peppol electronic address. `scheme` is an EAS code such as "0151". */
  endpoint?: SchemedId;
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
  others?: { label: string; value: string }[];
}

/** A delivery. */
export interface Delivery {
  date?: IsoDate;
  location?: { id?: SchemedId; address?: Address };
  party_name?: string;
}

/** A tax category and rate. */
export interface Tax {
  /** The tax: "GST" (also "WET" or "LCT"). */
  category: string;
  /** The GST rate name; "other" when the PINT category isn't one of the five. */
  rate?: "standard" | "free" | "input_taxed" | "export" | "out_of_scope" | "other";
  /** The PINT category code, kept when `rate` is "other". */
  code?: string;
  /** Percent units: "10" is 10 %. Absent for out of scope. */
  percent?: DecimalString;
}

/** A line's tax: its category and rate, and the line's GST when given. */
export interface LineTax extends Tax {
  /**
   * The line's GST. With `net` it is form B; with `total` it is form C (see
   * `Line`).
   */
  amount?: DecimalString;
}

/** A tax breakdown row (one per category and percent). */
export interface TaxBreakdown extends Tax {
  base?: DecimalString;
  amount?: DecimalString;
}

/** An allowance or charge, on the document or a line. */
/**
 * An allowance or charge. At document level it takes the forms a line does
 * (see {@link Line}), with `amount` as its GST-exclusive net (ibt-092,
 * ibt-099): `amount` and the percent (A), `amount` and `tax.amount` (B), or
 * `total` with `tax.amount` or the percent (C). In a 0.2.x document with
 * `totals.prices_include_tax`, `amount` stays GST-exclusive.
 */
export interface AllowanceCharge {
  kind: "allowance" | "charge";
  reason?: string;
  reason_code?: string;
  /** GST-exclusive. */
  amount?: DecimalString;
  base?: DecimalString;
  percent?: DecimalString;
  /** Document level only. */
  tax?: LineTax;
  /** Document level only: GST-inclusive, `amount` + `tax.amount`. */
  total?: DecimalString;
}

/** The item on a line. */
export interface Item {
  name?: string;
  seller_id?: string;
  buyer_id?: string;
  standard_id?: SchemedId;
  origin_country?: string;
}

/** A period. */
export interface Period {
  start?: IsoDate;
  end?: IsoDate;
}

/**
 * An invoice line. Its figures are `net` (GST-exclusive, ibt-131),
 * `tax.amount` (the line's GST) and `total` (GST-inclusive), and a line gives
 * one of three complete forms:
 *
 * - A: `net` and `tax.percent`. A Z, E, G or O rate implies 0, so a line at
 *   those rates needs no percent and its GST is 0.00. A standard-rated line
 *   needs an explicit percent.
 * - B: `net` and `tax.amount`.
 * - C: `total`, with `tax.amount` or `tax.percent`.
 *
 * The figures a form leaves out follow by one fixed calculation per line,
 * and every figure given is checked.
 */
export interface Line {
  id?: string;
  description?: string;
  item?: Item;
  order_line_ref?: string;
  quantity?: DecimalString;
  /** As printed. */
  unit?: string;
  /** UN/ECE Rec 20 (or Rec 21 with X) code. */
  unit_code?: string;
  unit_price?: DecimalString;
  /**
   * How many units the price is for (ibt-149), above zero: 12.00 per 100
   * screws is `unit_price` "12.00", `base_quantity` "100". Absent means 1.
   */
  base_quantity?: DecimalString;
  /** The unit of the base quantity (ibt-150): the same as `unit_code`. */
  base_unit_code?: string;
  allowances_charges?: AllowanceCharge[];
  tax?: LineTax;
  /**
   * GST-exclusive (ibt-131).
   *
   * @deprecated as the GST-inclusive amount: in a 0.2.x document with
   * `totals.prices_include_tax`, a line with no `total` and no `tax.amount`
   * has its GST-inclusive amount here, and is read as form C with it as
   * `total`. Give `total` instead.
   */
  net?: DecimalString;
  /** GST-inclusive: `net` + `tax.amount`. */
  total?: DecimalString;
  period?: Period;
}

/** Document totals. */
export interface Totals {
  lines?: DecimalString;
  allowances?: DecimalString;
  charges?: DecimalString;
  net?: DecimalString;
  tax?: DecimalString;
  rounding?: DecimalString;
  total?: DecimalString;
  /**
   * Whether the printed prices include GST.
   *
   * @deprecated for the line figures: give each line's `total` and
   * `tax.amount`. In a 0.2.x document a line's `net` was then its
   * GST-inclusive amount; that reading is kept for lines with no `total` and
   * no `tax.amount`.
   */
  prices_include_tax?: boolean;
  paid?: DecimalString;
  due?: DecimalString;
  converted?: unknown;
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
   * a missing or blank CRN is left out (PINT does not require it).
   */
  code?: string;
  account?: PaymentAccount;
  bpay?: { biller_code: string; crn?: string };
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
  role: "source" | "supporting" | "rendition";
  media_type: string;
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
  /** The UNCL1001 type code when `type` is "other". */
  typeCode?: string;
  selfBilling?: boolean;
  unmapped?: UnmappedFragment[];
}

/** A Bookkee JSON document. */
export interface BookkeeDocument {
  $schema?: string;
  bookkee?: string;
  id?: string;
  type?: DocumentType;
  currency?: string;
  number?: string;
  issue_date?: IsoDate;
  due_date?: IsoDate;
  period?: Period;
  supplier?: Party;
  buyer?: Party;
  references?: References;
  delivery?: Delivery;
  lines?: Line[];
  allowances_charges?: AllowanceCharge[];
  taxes?: TaxBreakdown[];
  totals?: Totals;
  payment?: Payment;
  preceding?: PrecedingInvoice[];
  notes?: string[];
  attachments?: Attachment[];
  bookkeeping?: unknown;
  evidence?: unknown;
  ext?: { "org.peppol"?: PeppolExtension; [key: string]: unknown };
}

/** The schema URI toJson writes. */
export const BOOKKEE_SCHEMA = "https://bookkee.dev/schema/invoice/v1";
/** The schema version toJson writes. */
export const BOOKKEE_VERSION = "0.2";
