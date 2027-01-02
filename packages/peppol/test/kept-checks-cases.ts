// Cases for keptChecks: a whole document, the paths of the elements in it
// that are kept, and the rules each target fails them under. Used by
// kept-checks.test.ts; each case's document is one the validator was run on,
// and fails it under the rules listed (or passes, where none are).
import { readFileSync } from "node:fs";
import type { BookkeeDocument } from "../src/document";
import type { Target } from "../src/targets";
import { type ToUblResult, toUbl } from "../src/to-ubl";
import { VECTORS } from "./helpers";

function document(name: string): BookkeeDocument {
  return structuredClone(
    JSON.parse(readFileSync(new URL(`converter/${name}.json`, VECTORS), "utf8")).document,
  );
}

const T114: Target = "pint-aunz@1.1.4";
const INVOICE = (toUbl(document("payment"), { target: T114 }) as ToUblResult).xml;
const CREDIT_NOTE = (toUbl(document("credit-note-two-references"), { target: T114 }) as ToUblResult)
  .xml;

/** Insert `xml` before the first `before` in `base`. */
function before(base: string, at: string, xml: string): string {
  const i = base.indexOf(at);
  if (i === -1) throw new Error(`before: ${at} not found`);
  return base.slice(0, i) + xml + base.slice(i);
}

export interface KeptCase {
  name: string;
  xml: string;
  /** The kept elements' paths, each as toJson keeps it. */
  kept: string[];
  /**
   * The paths of elements written from the document's own fields, which a
   * kept check reads beside the kept ones: the tax currency code, the
   * JSON's tax_currency.code.
   */
  fields?: string[];
  /** The rules each target fails the kept elements under. */
  expect: Record<Target, string[]>;
  /** Of those, the ones keptChecks leaves to another check: a finding left out, never one added. */
  hidden?: string[];
  /**
   * Refused beyond what the validator fires, as the library's own documented
   * limit: ibr-co-14 on a 1.1.3 credit note, whose check doesn't run there.
   */
  limit?: Partial<Record<Target, string[]>>;
}

const both = (rules: string[]): Record<Target, string[]> => ({
  "pint-aunz@1.1.3": rules,
  "pint-aunz@1.1.4": rules,
});
const by = (t113: string[], t114: string[]): Record<Target, string[]> => ({
  "pint-aunz@1.1.3": t113,
  "pint-aunz@1.1.4": t114,
});

// --- Builders ------------------------------------------------------------

const payee = (inner: string) => `<cac:PayeeParty>${inner}</cac:PayeeParty>`;
const PAYEE_ID = `<cac:PartyIdentification><cbc:ID schemeID="0151">89111111111</cbc:ID></cac:PartyIdentification>`;
const PAYEE_NAME = `<cac:PartyName><cbc:Name>Payee Trust</cbc:Name></cac:PartyName>`;
const PAYEE_LEGAL = `<cac:PartyLegalEntity><cbc:CompanyID schemeID="0151">89111111111</cbc:CompanyID></cac:PartyLegalEntity>`;
const withPayee = (...parties: string[]) => ({
  xml: before(INVOICE, "<cac:PaymentMeans>", parties.join("")),
  kept: parties.map((_, i) => `/Invoice/cac:PayeeParty[${i + 1}]`),
});

const address = (inner = "") =>
  `<cac:PostalAddress><cbc:StreetName>1 Quay St</cbc:StreetName><cbc:CityName>Wellington</cbc:CityName>${inner}<cac:Country><cbc:IdentificationCode>NZ</cbc:IdentificationCode></cac:Country></cac:PostalAddress>`;
const REP_TAX = `<cac:PartyTaxScheme><cbc:CompanyID>123-456-789</cbc:CompanyID><cac:TaxScheme><cbc:ID>GST</cbc:ID></cac:TaxScheme></cac:PartyTaxScheme>`;
const rep = (
  name = "<cac:PartyName><cbc:Name>Rep Ltd</cbc:Name></cac:PartyName>",
  addr = address(),
  tax = REP_TAX,
) => `<cac:TaxRepresentativeParty>${name}${addr}${tax}</cac:TaxRepresentativeParty>`;
const withRep = (...parties: string[]) => ({
  xml: before(INVOICE, "<cac:PaymentMeans>", parties.join("")),
  kept: parties.map((_, i) => `/Invoice/cac:TaxRepresentativeParty[${i + 1}]`),
});

const PDF = btoa("%PDF-1.4 fictitious");
const attachment = (text = PDF, attrs = 'mimeCode="application/pdf" filename="a.pdf"') =>
  `<cac:Attachment><cbc:EmbeddedDocumentBinaryObject ${attrs}>${text}</cbc:EmbeddedDocumentBinaryObject></cac:Attachment>`;
const adr = (inner: string) =>
  `<cac:AdditionalDocumentReference>${inner}</cac:AdditionalDocumentReference>`;
const withAdr = (base: string, ...refs: string[]) => {
  const root = base === CREDIT_NOTE ? "CreditNote" : "Invoice";
  const at =
    base.indexOf("<cac:AdditionalDocumentReference>") === -1
      ? "<cac:AccountingSupplierParty>"
      : "<cac:AdditionalDocumentReference>";
  return {
    xml: before(base, at, refs.join("")),
    kept: refs.map((_, i) => `/${root}/cac:AdditionalDocumentReference[${i + 1}]`),
  };
};

const lineRef = (type: string | undefined, id = "<cbc:ID>MTR-7</cbc:ID>") =>
  `<cac:DocumentReference>${id}${type === undefined ? "" : `<cbc:DocumentTypeCode>${type}</cbc:DocumentTypeCode>`}</cac:DocumentReference>`;
const withLineRefs = (...refs: string[]) => ({
  xml: before(INVOICE, "<cac:Item>", refs.join("")),
  kept: refs.map((_, i) => `/Invoice/cac:InvoiceLine[1]/cac:DocumentReference[${i + 1}]`),
});

const classification = (attrs: string, text = "12345") =>
  `<cac:CommodityClassification><cbc:ItemClassificationCode${attrs}>${text}</cbc:ItemClassificationCode></cac:CommodityClassification>`;
const withClassification = (c: string) => ({
  xml: before(INVOICE, "<cac:ClassifiedTaxCategory>", c),
  kept: ["/Invoice/cac:InvoiceLine[1]/cac:Item[1]/cac:CommodityClassification[1]"],
});

const discount = (amount = "10.00", base: string | undefined = "99.95", currency = "AUD") =>
  `<cac:AllowanceCharge><cbc:ChargeIndicator>false</cbc:ChargeIndicator><cbc:Amount currencyID="${currency}">${amount}</cbc:Amount>${base === undefined ? "" : `<cbc:BaseAmount currencyID="AUD">${base}</cbc:BaseAmount>`}</cac:AllowanceCharge>`;
const withDiscounts = (...ds: string[]) => ({
  xml: before(INVOICE, "</cac:Price>", ds.join("")),
  kept: ds.map((_, i) => `/Invoice/cac:InvoiceLine[1]/cac:Price[1]/cac:AllowanceCharge[${i + 1}]`),
});

const taxTotal = (amount: string, currency = "NZD") =>
  `<cac:TaxTotal><cbc:TaxAmount${currency === "" ? "" : ` currencyID="${currency}"`}>${amount}</cbc:TaxAmount></cac:TaxTotal>`;
/**
 * A tax currency code (or none) and amount-only tax totals, kept. The first
 * code is the document's own (tax_currency.code); an empty one, which the
 * JSON can't give, and a second are kept.
 */
function withTaxCurrency(codes: string[], totals: string[]) {
  let xml = INVOICE;
  xml = before(
    xml,
    "<cac:OrderReference>",
    codes.map((c) => `<cbc:TaxCurrencyCode>${c}</cbc:TaxCurrencyCode>`).join(""),
  );
  xml = before(xml, "<cac:LegalMonetaryTotal>", totals.join(""));
  return {
    xml,
    kept: [
      ...codes.flatMap((code, i) =>
        i === 0 && code !== "" ? [] : [`/Invoice/cbc:TaxCurrencyCode[${i + 1}]`],
      ),
      ...totals.map((_, i) => `/Invoice/cac:TaxTotal[${i + 2}]`),
    ],
    fields: codes[0] === undefined || codes[0] === "" ? [] : ["/Invoice/cbc:TaxCurrencyCode[1]"],
  };
}

const period = (codes: string[], taxPoint = false) => {
  let xml = before(
    INVOICE,
    "<cac:OrderReference>",
    `<cac:InvoicePeriod><cbc:StartDate>2026-11-01</cbc:StartDate><cbc:EndDate>2026-11-30</cbc:EndDate>${codes.map((c) => `<cbc:DescriptionCode>${c}</cbc:DescriptionCode>`).join("")}</cac:InvoicePeriod>`,
  );
  if (taxPoint)
    xml = before(
      xml,
      "<cbc:DocumentCurrencyCode>",
      "<cbc:TaxPointDate>2026-11-28</cbc:TaxPointDate>",
    );
  return {
    xml,
    kept: codes.map((_, i) => `/Invoice/cac:InvoicePeriod[1]/cbc:DescriptionCode[${i + 1}]`),
  };
};

const c = (
  name: string,
  doc: { xml: string; kept: string[]; fields?: string[] },
  expect: Record<Target, string[]>,
  hidden?: string[],
  limit?: KeptCase["limit"],
): KeptCase => ({
  name,
  xml: doc.xml,
  kept: doc.kept,
  ...(doc.fields === undefined ? {} : { fields: doc.fields }),
  expect,
  ...(hidden === undefined ? {} : { hidden }),
  ...(limit === undefined ? {} : { limit }),
});

const issueTime = (time: string) => ({
  xml: before(INVOICE, "<cbc:DueDate>", `<cbc:IssueTime>${time}</cbc:IssueTime>`),
  kept: ["/Invoice/cbc:IssueTime[1]"],
});

const MULTI_RATE = (toUbl(document("multi-rate"), { target: T114 }) as ToUblResult).xml;

/** `base` with `xml` after the percent of its `category` row, kept there. */
const onRow = (base: string, category: string, xml: string, local: string) => {
  const rows = base.split("<cac:TaxSubtotal>");
  const n = rows.findIndex((r, i) => i > 0 && r.includes(`<cbc:ID>${category}</cbc:ID>`));
  rows[n] = (rows[n] as string).replace(/(<\/cbc:Percent>)/, `$1${xml}`);
  return {
    xml: rows.join("<cac:TaxSubtotal>"),
    kept: [`/Invoice/cac:TaxTotal[1]/cac:TaxSubtotal[${n}]/cac:TaxCategory[1]/cbc:${local}[1]`],
  };
};

// --- Allowance and charge categories (kept-categories.ts) ----------------

const compact = (name: string) =>
  (toUbl(document(name), { target: T114 }) as ToUblResult).xml.replace(/>\s+</g, "><");
const ZERO_RATED = compact("delivery");
const OUT_OF_SCOPE = compact("out-of-scope-only");
const MULTI = compact("multi-rate");
const category = (id: string, percent: string | null, scheme = "GST", extra = "") =>
  `<cac:TaxCategory><cbc:ID>${id}</cbc:ID>${percent === null ? "" : `<cbc:Percent>${percent}</cbc:Percent>`}${extra}<cac:TaxScheme><cbc:ID>${scheme}</cbc:ID></cac:TaxScheme></cac:TaxCategory>`;
const allowance = (amount: string, categories: string, kind = "false") =>
  `<cac:AllowanceCharge><cbc:ChargeIndicator>${kind}</cbc:ChargeIndicator><cbc:AllowanceChargeReason>Discount</cbc:AllowanceChargeReason><cbc:Amount currencyID="AUD">${amount}</cbc:Amount>${categories}</cac:AllowanceCharge>`;
/** `base` with a document allowance (or charge) and its total; `kept` names its categories kept, from 1. */
const withAllowance = (
  base: string,
  amount: string,
  categories: string[],
  kept: number[],
  kind = "false",
) => ({
  xml: before(
    before(base, "<cac:TaxTotal>", allowance(amount, categories.join(""), kind)),
    "<cbc:PayableAmount",
    `<cbc:${kind === "true" ? "Charge" : "Allowance"}TotalAmount currencyID="AUD">${amount}</cbc:${kind === "true" ? "Charge" : "Allowance"}TotalAmount>`,
  ),
  kept: kept.map((n) =>
    n === 0
      ? "/Invoice/cac:AllowanceCharge[1]"
      : `/Invoice/cac:AllowanceCharge[1]/cac:TaxCategory[${n}]`,
  ),
});
/** `base` with a discount in line 1's price, kept whole. */
const withPriceDiscount = (base: string, inner: string) => ({
  xml: base.replace(
    /(<cbc:PriceAmount[^>]*>[^<]*<\/cbc:PriceAmount>)/,
    `$1<cac:AllowanceCharge><cbc:ChargeIndicator>false</cbc:ChargeIndicator>${inner}</cac:AllowanceCharge>`,
  ),
  kept: ["/Invoice/cac:InvoiceLine[1]/cac:Price[1]/cac:AllowanceCharge[1]"],
});
const NIL = '<cbc:Amount currencyID="AUD">0.00</cbc:Amount>';
const TWO_REASONS =
  "<cbc:TaxExemptionReason>One</cbc:TaxExemptionReason><cbc:TaxExemptionReason>Two</cbc:TaxExemptionReason>";
/** MULTI with a 10.00 allowance in Z: its Z row and totals hold. */
const MULTI_LESS_TEN = MULTI.replace(
  '<cbc:TaxableAmount currencyID="AUD">25.00</cbc:TaxableAmount>',
  '<cbc:TaxableAmount currencyID="AUD">15.00</cbc:TaxableAmount>',
)
  .replace(
    '<cbc:TaxExclusiveAmount currencyID="AUD">165.00',
    '<cbc:TaxExclusiveAmount currencyID="AUD">155.00',
  )
  .replace(
    '<cbc:TaxInclusiveAmount currencyID="AUD">175.00',
    '<cbc:TaxInclusiveAmount currencyID="AUD">165.00',
  )
  .replace(
    '<cbc:PayableAmount currencyID="AUD">175.00',
    '<cbc:PayableAmount currencyID="AUD">165.00',
  );

/** MULTI with two standard-rated allowances of 0.60, kept whole: S's row is off by 1.20. */
const TWO_WITHIN_ONE = {
  xml: before(
    MULTI.replace(
      '<cbc:TaxExclusiveAmount currencyID="AUD">165.00',
      '<cbc:TaxExclusiveAmount currencyID="AUD">163.80',
    )
      .replace(
        '<cbc:TaxInclusiveAmount currencyID="AUD">175.00',
        '<cbc:TaxInclusiveAmount currencyID="AUD">173.80',
      )
      .replace(
        '<cbc:PayableAmount currencyID="AUD">175.00',
        '<cbc:PayableAmount currencyID="AUD">173.80',
      )
      .replace(
        "<cac:TaxTotal>",
        `${allowance("0.60", category("S", "10")).repeat(2)}<cac:TaxTotal>`,
      ),
    "<cbc:PayableAmount",
    '<cbc:AllowanceTotalAmount currencyID="AUD">1.20</cbc:AllowanceTotalAmount>',
  ),
  kept: ["/Invoice/cac:AllowanceCharge[1]", "/Invoice/cac:AllowanceCharge[2]"],
};

/** INVOICE with a despatch reference on line 1, kept, and the document's own if `own`. */
const withDespatchLine = (inner: string, own = false) => {
  const line = before(
    INVOICE,
    "<cac:Item>",
    `<cac:DespatchLineReference><cbc:LineID>NA</cbc:LineID><cac:DocumentReference>${inner}</cac:DocumentReference></cac:DespatchLineReference>`,
  );
  return {
    xml: own
      ? before(
          line,
          "<cac:AccountingSupplierParty>",
          "<cac:DespatchDocumentReference><cbc:ID>DDR-1</cbc:ID></cac:DespatchDocumentReference>",
        )
      : line,
    kept: ["/Invoice/cac:InvoiceLine[1]/cac:DespatchLineReference[1]"],
  };
};

/** INVOICE in tax currency NZD, with a second tax total kept. */
const secondTotal = (inner: string) => {
  const withCode = INVOICE.replace(
    /(<cbc:DocumentCurrencyCode>[^<]*<\/cbc:DocumentCurrencyCode>)/,
    "$1<cbc:TaxCurrencyCode>NZD</cbc:TaxCurrencyCode>",
  );
  const at = withCode.indexOf("</cac:TaxTotal>") + "</cac:TaxTotal>".length;
  return {
    xml: `${withCode.slice(0, at)}<cac:TaxTotal>${inner}</cac:TaxTotal>${withCode.slice(at)}`,
    kept: ["/Invoice/cac:TaxTotal[2]"],
  };
};
const nzdRow = (base: string, tax: string) =>
  `<cac:TaxSubtotal><cbc:TaxableAmount currencyID="NZD">${base}</cbc:TaxableAmount><cbc:TaxAmount currencyID="NZD">${tax}</cbc:TaxAmount><cac:TaxCategory><cbc:ID>S</cbc:ID><cbc:Percent>10</cbc:Percent><cac:TaxScheme><cbc:ID>GST</cbc:ID></cac:TaxScheme></cac:TaxCategory></cac:TaxSubtotal>`;

const NZD = (v: string) => `<cbc:TaxAmount currencyID="NZD">${v}</cbc:TaxAmount>`;
/**
 * Second tax totals the validator was run on, with the rules it fires. A
 * breakdown there also fires aligned-ibrp-021, refused by toUbl itself, so
 * these are read through toUbl. The second's own row fails s-08, which toUbl
 * doesn't return: a finding left out, never one added.
 */
export const SECOND_TOTALS = [
  { name: "with no breakdown", ...secondTotal(NZD("12.00")), fired: [] as string[] },
  {
    name: "that is its breakdown's sum",
    ...secondTotal(NZD("12.00") + nzdRow("120.00", "12.00")),
    fired: ["aligned-ibrp-021", "aligned-ibrp-022", "aligned-ibrp-s-08-aunz"],
  },
  {
    name: "that isn't its breakdown's sum",
    ...secondTotal(NZD("12.00") + nzdRow("110.00", "11.00")),
    fired: ["ibr-co-14", "aligned-ibrp-021", "aligned-ibrp-022", "aligned-ibrp-s-08-aunz"],
  },
];

const ADDRESS = (code: string, local = "PostalAddress") =>
  `<cac:${local}><cbc:CityName>Sydney</cbc:CityName><cac:Country><cbc:IdentificationCode>${code}</cbc:IdentificationCode></cac:Country></cac:${local}>`;
/** INVOICE with the seller's registration address, kept. */
const withRegistration = (code: string) => ({
  xml: INVOICE.replace(
    /(<cac:AccountingSupplierParty>(?:(?!<\/cac:PartyLegalEntity>)[\s\S])*<cbc:CompanyID[^>]*>[^<]*<\/cbc:CompanyID>)/,
    `$1${ADDRESS(code, "RegistrationAddress")}`,
  ),
  kept: [
    "/Invoice/cac:AccountingSupplierParty[1]/cac:Party[1]/cac:PartyLegalEntity[1]/cac:RegistrationAddress[1]",
  ],
});
const COUNTRY_CASES: KeptCase[] = [
  c("a payee's address in AU", withPayee(payee(PAYEE_NAME + ADDRESS("AU"))), both([])),
  c(
    "a payee's address with spaces around AU",
    withPayee(payee(PAYEE_NAME + ADDRESS(" AU"))),
    both([]),
  ),
  c("a payee's address in XX", withPayee(payee(PAYEE_NAME + ADDRESS("XX"))), both(["ibr-cl-14"])),
  c("a payee's address in au", withPayee(payee(PAYEE_NAME + ADDRESS("au"))), both(["ibr-cl-14"])),
  c("a registration address in AU", withRegistration("AU"), both([])),
  c("a registration address in XX", withRegistration("XX"), both(["ibr-cl-14"])),
];

/** INVOICE with a prepaid payment kept, and the prepaid amount if `paid`. */
const withPrepaid = (paid: boolean) => {
  const xml = before(
    INVOICE,
    "<cac:TaxTotal>",
    '<cac:PrepaidPayment><cbc:ID>PP-1</cbc:ID><cbc:PaidAmount currencyID="AUD">5.00</cbc:PaidAmount></cac:PrepaidPayment>',
  );
  return {
    xml: paid
      ? before(
          xml,
          "<cbc:PayableAmount",
          '<cbc:PrepaidAmount currencyID="AUD">0.00</cbc:PrepaidAmount>',
        )
      : xml,
    kept: ["/Invoice/cac:PrepaidPayment[1]"],
  };
};
/** INVOICE in tax currency NZD (tax_currency.code), with a tax total kept on line 1 in `currency`. */
const withLineTotal = (currency: string | undefined, rows = "") => {
  const code = INVOICE.replace(
    /(<cbc:DocumentCurrencyCode>[^<]*<\/cbc:DocumentCurrencyCode>)/,
    "$1<cbc:TaxCurrencyCode>NZD</cbc:TaxCurrencyCode>",
  );
  const fields = ["/Invoice/cbc:TaxCurrencyCode[1]"];
  return currency === undefined
    ? { xml: code, kept: [], fields }
    : {
        xml: before(
          code,
          "<cac:Item>",
          `<cac:TaxTotal><cbc:TaxAmount currencyID="${currency}">1.00</cbc:TaxAmount>${rows}</cac:TaxTotal>`,
        ),
        kept: ["/Invoice/cac:InvoiceLine[1]/cac:TaxTotal[1]"],
        fields,
      };
};
const TOTAL_CASES: KeptCase[] = [
  c("a prepaid payment with no prepaid amount", withPrepaid(false), both(["ibr-093"])),
  c("a prepaid payment beside the prepaid amount", withPrepaid(true), both([])),
  c(
    "a tax currency with no tax total in it",
    withLineTotal(undefined),
    both(["ibr-053", "ibr-084", "aligned-ibrp-022"]),
    // With nothing kept, toUbl's own checks of tax_currency.
    ["ibr-053", "ibr-084", "aligned-ibrp-022"],
  ),
  c(
    "a credit note's second tax total that isn't its breakdown's sum, refused at 1.1.3 as the library's limit",
    {
      xml: before(
        CREDIT_NOTE,
        "<cac:LegalMonetaryTotal>",
        '<cac:TaxTotal><cbc:TaxAmount currencyID="AUD">2.00</cbc:TaxAmount><cac:TaxSubtotal><cbc:TaxableAmount currencyID="AUD">10.00</cbc:TaxableAmount><cbc:TaxAmount currencyID="AUD">1.00</cbc:TaxAmount><cac:TaxCategory><cbc:ID>S</cbc:ID><cbc:Percent>10</cbc:Percent><cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:TaxCategory></cac:TaxSubtotal></cac:TaxTotal>',
      ),
      kept: ["/CreditNote/cac:TaxTotal[2]"],
    },
    {
      "pint-aunz@1.1.3": [
        "aligned-ibrp-021",
        "aligned-ibrp-047-aunz",
        "aligned-ibrp-048-aunz",
        "aligned-ibrp-051-aunz",
      ],
      "pint-aunz@1.1.4": [
        "ibr-sr-65",
        "ibr-co-14",
        "aligned-ibrp-021",
        "aligned-ibrp-047-aunz",
        "aligned-ibrp-048-aunz",
        "aligned-ibrp-051-aunz",
      ],
    },
    // toUbl's own checks: 021 on a breakdown, and the S rows' rules on the GST rows it writes.
    ["aligned-ibrp-021", "aligned-ibrp-047-aunz", "aligned-ibrp-048-aunz", "aligned-ibrp-051-aunz"],
    // 1.1.3 doesn't run ibr-co-14 on a credit note; the library applies it anyway.
    { "pint-aunz@1.1.3": ["ibr-co-14"] },
  ),
  c(
    "a tax currency whose only amount in it is a line breakdown row's",
    withLineTotal(
      "AUD",
      '<cac:TaxSubtotal><cbc:TaxableAmount currencyID="AUD">10.00</cbc:TaxableAmount><cbc:TaxAmount currencyID="NZD">1.00</cbc:TaxAmount><cac:TaxCategory><cbc:ID>S</cbc:ID><cbc:Percent>10</cbc:Percent><cac:TaxScheme><cbc:ID>GST</cbc:ID></cac:TaxScheme></cac:TaxCategory></cac:TaxSubtotal>',
    ),
    both(["ibr-053", "ibr-084", "ibr-126", "aligned-ibrp-022"]),
    // A kept amount in another currency is the generic amount check's.
    ["ibr-126"],
  ),
  c(
    "a line's tax total that isn't its breakdown's sum, which ibr-co-14 doesn't read there",
    {
      xml: before(
        INVOICE,
        "<cac:Item>",
        '<cac:TaxTotal><cbc:TaxAmount currencyID="AUD">2.00</cbc:TaxAmount><cac:TaxSubtotal><cbc:TaxableAmount currencyID="AUD">10.00</cbc:TaxableAmount><cbc:TaxAmount currencyID="AUD">1.00</cbc:TaxAmount><cac:TaxCategory><cbc:ID>S</cbc:ID><cbc:Percent>10</cbc:Percent><cac:TaxScheme><cbc:ID>GST</cbc:ID></cac:TaxScheme></cac:TaxCategory></cac:TaxSubtotal></cac:TaxTotal>',
      ),
      kept: ["/Invoice/cac:InvoiceLine[1]/cac:TaxTotal[1]"],
    },
    both([]),
  ),
  c(
    "a tax currency whose only tax amount is a line's",
    withLineTotal("NZD"),
    both(["ibr-084", "aligned-ibrp-022"]),
  ),
];

const DESPATCH_CASES: KeptCase[] = [
  c("a line despatch reference", withDespatchLine("<cbc:ID>D-9</cbc:ID>"), both([])),
  c(
    "a line despatch reference beside the document's",
    withDespatchLine("<cbc:ID>D-9</cbc:ID>", true),
    both(["ibr-092"]),
  ),
  c(
    "a line despatch reference of type 130 in a scheme off the list",
    withDespatchLine(
      '<cbc:ID schemeID="XX">D-9</cbc:ID><cbc:DocumentTypeCode>130</cbc:DocumentTypeCode>',
    ),
    both(["ibr-cl-07"]),
  ),
  c(
    "a line despatch reference of type 130 in a listed scheme",
    withDespatchLine(
      '<cbc:ID schemeID="AAA">D-9</cbc:ID><cbc:DocumentTypeCode>130</cbc:DocumentTypeCode>',
    ),
    both([]),
  ),
  c(
    "a line despatch reference in a scheme off the list, of no type, which no rule reads",
    withDespatchLine('<cbc:ID schemeID="XX">D-9</cbc:ID>'),
    both([]),
  ),
];

const CATEGORY_CASES: KeptCase[] = [
  c(
    "two standard-rated allowances, each within the row's allowance and over it together",
    TWO_WITHIN_ONE,
    both(["aligned-ibrp-s-08-aunz"]),
  ),
  c(
    "another scheme's category on an allowance of 0.00",
    withAllowance(MULTI, "0.00", [category("S", "10"), category("Z", "0", "VAT")], [2]),
    both([]),
  ),
  c(
    "an allowance's row holds, with another scheme's category in another row's category",
    withAllowance(MULTI_LESS_TEN, "10.00", [category("Z", "0"), category("Z", "0", "VAT")], [2]),
    both([]),
  ),
  c(
    "another scheme's category counts the allowance in a row it isn't in",
    withAllowance(MULTI_LESS_TEN, "10.00", [category("Z", "0"), category("E", "0", "VAT")], [2]),
    both(["aligned-ibrp-e-08-aunz"]),
  ),
  c(
    "another scheme's standard rate counts the allowance in that rate's row",
    withAllowance(MULTI_LESS_TEN, "10.00", [category("Z", "0"), category("S", "10", "VAT")], [2]),
    both(["aligned-ibrp-s-08-aunz"]),
  ),
  c(
    "another scheme's standard rate that has no row",
    withAllowance(MULTI_LESS_TEN, "10.00", [category("Z", "0"), category("S", "15", "VAT")], [2]),
    both([]),
  ),
  c(
    "another scheme's standard category with no standard row",
    withAllowance(ZERO_RATED, "0.00", [category("Z", "0"), category("S", "10", "VAT")], [2]),
    both(["aligned-ibrp-s-01-aunz"]),
  ),
  c(
    "two exemption reasons on another scheme's category",
    withAllowance(
      ZERO_RATED,
      "0.00",
      [category("Z", "0"), category("Z", "0", "VAT", TWO_REASONS)],
      [2],
    ),
    both(["ibr-sr-61"]),
  ),
  c(
    "a second GST category, at a wrong rate",
    withAllowance(ZERO_RATED, "0.00", [category("Z", "0"), category("Z", "5")], [2]),
    both(["aligned-ibrp-z-06-aunz"]),
  ),
  c(
    "a second GST category on a charge, with no rate",
    withAllowance(ZERO_RATED, "0.00", [category("Z", "0"), category("Z", null)], [2], "true"),
    both(["aligned-ibrp-z-07-aunz"]),
  ),
  c(
    "a zero-rated GST category on an allowance beside an out-of-scope row",
    withAllowance(OUT_OF_SCOPE, "0.00", [category("O", null), category("Z", "0")], [2]),
    both(["aligned-ibrp-o-13-aunz", "aligned-ibrp-z-01-aunz"]),
  ),
  c(
    "a zero-rated GST category on a charge beside an out-of-scope row",
    withAllowance(OUT_OF_SCOPE, "0.00", [category("O", null), category("Z", "0")], [2], "true"),
    both(["aligned-ibrp-o-14-aunz", "aligned-ibrp-z-01-aunz"]),
  ),
  c(
    "an out-of-scope GST category with a rate",
    withAllowance(OUT_OF_SCOPE, "0.00", [category("O", null), category("O", "0")], [2]),
    both(["aligned-ibrp-o-06-aunz"]),
  ),
  c(
    "a standard GST category with no rate",
    withAllowance(MULTI, "0.00", [category("S", "10"), category("S", null)], [2]),
    both(["aligned-ibrp-s-06-aunz"]),
  ),
  c(
    "a whole allowance kept, standard-rated with no standard row",
    withAllowance(ZERO_RATED, "0.00", [category("S", "10")], [0]),
    both(["aligned-ibrp-s-01-aunz"]),
  ),
  c(
    "a price discount with a GST category at a wrong rate",
    withPriceDiscount(MULTI, NIL + category("Z", "5")),
    both(["aligned-ibrp-z-06-aunz"]),
  ),
  c(
    "a price discount with a GST category that has no row",
    withPriceDiscount(MULTI, NIL + category("G", "0")),
    both(["aligned-ibrp-g-01-aunz"]),
  ),
  c(
    "a price discount with a standard rate that has no row",
    withPriceDiscount(MULTI, NIL + category("S", "15")),
    both([]),
  ),
  c(
    "a price discount with two exemption reasons",
    withPriceDiscount(MULTI, NIL + category("S", "10", "GST", TWO_REASONS)),
    both(["ibr-sr-61"]),
  ),
  c(
    "a price discount beside an out-of-scope row, in another GST category",
    withPriceDiscount(OUT_OF_SCOPE, NIL + category("Z", "0")),
    both(["aligned-ibrp-o-13-aunz", "aligned-ibrp-z-01-aunz"]),
  ),
  c(
    "a price discount with two reasons, a percentage and no base amount, which no rule reads there",
    withPriceDiscount(
      MULTI,
      "<cbc:AllowanceChargeReason>One</cbc:AllowanceChargeReason><cbc:AllowanceChargeReason>Two</cbc:AllowanceChargeReason><cbc:MultiplierFactorNumeric>10</cbc:MultiplierFactorNumeric>" +
        NIL,
    ),
    both([]),
  ),
];

export const CASES: KeptCase[] = [
  ...TOTAL_CASES,
  ...COUNTRY_CASES,
  ...DESPATCH_CASES,
  ...CATEGORY_CASES,
  // An exemption reason on a standard or zero-rated GST row.
  c(
    "an exemption reason on a standard-rated row",
    onRow(
      INVOICE,
      "S",
      "<cbc:TaxExemptionReason>Reason</cbc:TaxExemptionReason>",
      "TaxExemptionReason",
    ),
    both(["aligned-ibrp-s-10-aunz"]),
  ),
  c(
    "an exemption reason on a standard-rated row beside a zero-rated one",
    onRow(
      MULTI_RATE,
      "S",
      "<cbc:TaxExemptionReason>Reason</cbc:TaxExemptionReason>",
      "TaxExemptionReason",
    ),
    both(["aligned-ibrp-s-10-aunz"]),
  ),
  c(
    "an exemption reason on a standard-rated line, which no rule reads",
    {
      xml: INVOICE.replace(
        /(<cac:ClassifiedTaxCategory>\s*<cbc:ID>S<\/cbc:ID>\s*<cbc:Percent>[^<]*<\/cbc:Percent>)/,
        "$1<cbc:TaxExemptionReason>Reason</cbc:TaxExemptionReason>",
      ),
      kept: [
        "/Invoice/cac:InvoiceLine[1]/cac:Item[1]/cac:ClassifiedTaxCategory[1]/cbc:TaxExemptionReason[1]",
      ],
    },
    both([]),
  ),
  c(
    "an exemption reason code on a zero-rated row",
    onRow(
      MULTI_RATE,
      "Z",
      "<cbc:TaxExemptionReasonCode>VATEX-X</cbc:TaxExemptionReasonCode>",
      "TaxExemptionReasonCode",
    ),
    both(["aligned-ibrp-z-10-aunz"]),
  ),
  c(
    "an attached document with no file name",
    withAdr(INVOICE, adr(`<cbc:ID>REF-1</cbc:ID>${attachment(PDF, 'mimeCode="application/pdf"')}`)),
    both(["ibr-075"]),
  ),
  // A kept time, read as the schema reads an xs:time.
  c("an issue time", issueTime("10:30:00"), both([])),
  c("an issue time with fractions and a zone", issueTime(" 10:30:00.25+10:00 "), both([])),
  c("an issue time at the day's end", issueTime("24:00:00Z"), both([])),
  c(
    "an issue time with no seconds (the schema refuses it)",
    issueTime("10:30"),
    both(["unmapped"]),
  ),
  c(
    "an issue time past the day's end (the schema refuses it)",
    issueTime("24:00:00.5"),
    both(["unmapped"]),
  ),
  c("an issue time of no hour (the schema refuses it)", issueTime("25:00:00"), both(["unmapped"])),
  c(
    "an issue time in no zone (the schema refuses it)",
    issueTime("10:30:00+14:30"),
    both(["unmapped"]),
  ),
  c(
    "an issue time in a zone past its minutes (the schema refuses it)",
    issueTime("10:30:00-10:60"),
    both(["unmapped"]),
  ),

  // The payee.
  c("a payee", withPayee(payee(PAYEE_ID + PAYEE_NAME + PAYEE_LEGAL)), both([])),
  c(
    "a payee with a blank name",
    withPayee(payee(PAYEE_ID + "<cac:PartyName><cbc:Name> </cbc:Name></cac:PartyName>")),
    by(["ibr-079"], ["ibr-017", "ibr-079"]),
  ),
  c(
    "a payee named as the seller",
    withPayee(
      payee("<cac:PartyName><cbc:Name>Harbour Office Supplies Pty Ltd</cbc:Name></cac:PartyName>"),
    ),
    by([], ["ibr-017"]),
  ),
  c(
    "a payee with the seller's legal id",
    withPayee(
      payee(
        PAYEE_NAME +
          `<cac:PartyLegalEntity><cbc:CompanyID schemeID="0151">51824753556</cbc:CompanyID></cac:PartyLegalEntity>`,
      ),
    ),
    by([], ["ibr-017"]),
  ),
  c(
    "a payee with two names",
    withPayee(
      payee(
        "<cac:PartyName><cbc:Name>A</cbc:Name></cac:PartyName><cac:PartyName><cbc:Name>B</cbc:Name></cac:PartyName>",
      ),
    ),
    both(["ibr-sr-19"]),
  ),
  c(
    "a payee with two identifiers",
    withPayee(payee(PAYEE_ID + PAYEE_ID + PAYEE_NAME)),
    both(["ibr-105"]),
  ),
  c(
    "a payee with a SEPA identifier and another",
    withPayee(
      payee(
        `<cac:PartyIdentification><cbc:ID schemeID="SEPA">DE98ZZZ09999999999</cbc:ID></cac:PartyIdentification>${PAYEE_ID}${PAYEE_NAME}`,
      ),
    ),
    both([]),
  ),
  c(
    "a payee with an identifier with no scheme and another",
    withPayee(
      payee(
        `<cac:PartyIdentification><cbc:ID>P-1</cbc:ID></cac:PartyIdentification>${PAYEE_ID}${PAYEE_NAME}`,
      ),
    ),
    both(["ibr-105"]),
  ),
  c(
    "a payee with two legal ids",
    withPayee(payee(PAYEE_NAME + PAYEE_LEGAL + PAYEE_LEGAL)),
    both(["ibr-106"]),
  ),
  c(
    "a payee identifier in an unknown scheme",
    withPayee(
      payee(
        `<cac:PartyIdentification><cbc:ID schemeID="ZZ99">P-1</cbc:ID></cac:PartyIdentification>${PAYEE_NAME}`,
      ),
    ),
    both(["ibr-cl-10"]),
  ),
  c(
    "a payee legal id in an unknown scheme",
    withPayee(
      payee(
        PAYEE_NAME +
          `<cac:PartyLegalEntity><cbc:CompanyID schemeID="ZZ99">P-1</cbc:CompanyID></cac:PartyLegalEntity>`,
      ),
    ),
    both(["ibr-cl-11"]),
  ),
  c(
    "a payee ABN that isn't one",
    withPayee(
      payee(
        `<cac:PartyIdentification><cbc:ID schemeID="0151">123</cbc:ID></cac:PartyIdentification>${PAYEE_NAME}`,
      ),
    ),
    both(["ibr-120"]),
  ),
  c(
    "a payee identifier failing its scheme's format",
    withPayee(
      payee(
        `<cac:PartyIdentification><cbc:ID schemeID="0007">12345</cbc:ID></cac:PartyIdentification>${PAYEE_NAME}`,
      ),
    ),
    both(["ibr-127"]),
  ),
  c(
    "an empty payee ABN",
    withPayee(
      payee(
        `<cac:PartyIdentification><cbc:ID schemeID="0151"></cbc:ID></cac:PartyIdentification>${PAYEE_NAME}`,
      ),
    ),
    by(["ibr-120"], ["ibr-079"]),
  ),
  c(
    "a payee with the seller's identifier",
    {
      xml: withPayee(payee(PAYEE_ID + PAYEE_NAME)).xml.replace(
        /(<cac:AccountingSupplierParty>\s*<cac:Party>\s*<cbc:EndpointID[^>]*>[^<]*<\/cbc:EndpointID>)/,
        "$1" + PAYEE_ID,
      ),
      kept: ["/Invoice/cac:PayeeParty[1]"],
    },
    both(["ibr-017"]),
  ),
  c(
    "two payees (the schema refuses it)",
    withPayee(payee(PAYEE_NAME), payee(PAYEE_NAME)),
    both(["unmapped"]),
  ),

  // The tax representative.
  c("a tax representative", withRep(rep()), both([])),
  c("a tax representative with no name", withRep(rep("")), both(["ibr-018"])),
  c(
    "a tax representative with a blank name",
    withRep(rep("<cac:PartyName><cbc:Name> </cbc:Name></cac:PartyName>")),
    both(["ibr-018", "ibr-079"]),
  ),
  c(
    "a tax representative with two names",
    withRep(
      rep(
        "<cac:PartyName><cbc:Name>A</cbc:Name></cac:PartyName><cac:PartyName><cbc:Name>B</cbc:Name></cac:PartyName>",
      ),
    ),
    by([], ["ibr-sr-22"]),
  ),
  c("a tax representative with no address", withRep(rep(undefined, "")), both(["ibr-019"])),
  c(
    "a tax representative's address with no country",
    withRep(
      rep(
        undefined,
        "<cac:PostalAddress><cbc:CityName>Wellington</cbc:CityName></cac:PostalAddress>",
      ),
    ),
    both(["ibr-020"]),
  ),
  c(
    "a tax representative's country off the list",
    withRep(rep(undefined, address().replace(">NZ<", ">ZZ<"))),
    both(["ibr-cl-14"]),
  ),
  c(
    "a tax representative's address with two lines",
    withRep(
      rep(
        undefined,
        address(
          "<cac:AddressLine><cbc:Line>A</cbc:Line></cac:AddressLine><cac:AddressLine><cbc:Line>B</cbc:Line></cac:AddressLine>",
        ),
      ),
    ),
    both(["ibr-sr-55"]),
  ),
  c(
    "a tax representative with no tax id",
    withRep(rep(undefined, undefined, "")),
    by(["ibr-056"], ["aligned-ibr-006-aunz"]),
  ),
  c(
    "a tax representative with two tax schemes",
    withRep(rep(undefined, undefined, REP_TAX + REP_TAX)),
    by([], ["ibr-sr-23", "ibr-sr-64"]),
  ),
  c(
    "a tax representative's ABN that isn't one",
    withRep(
      rep(
        undefined,
        undefined,
        REP_TAX.replace("<cbc:CompanyID>123-456-789", '<cbc:CompanyID schemeID="0151">123'),
      ),
    ),
    both(["ibr-120"]),
  ),
  c("two tax representatives (the schema refuses it)", withRep(rep(), rep()), both(["unmapped"])),

  // An additional document reference.
  c("a document reference", withAdr(INVOICE, adr("<cbc:ID>REF-1</cbc:ID>")), both([])),
  // A time inside a kept fragment is read as the issue time is, by its schema type.
  c(
    "a document reference issued at a time",
    withAdr(INVOICE, adr("<cbc:ID>REF-1</cbc:ID><cbc:IssueTime>23:59:59.999999</cbc:IssueTime>")),
    both([]),
  ),
  c(
    "a document reference issued at no time (the schema refuses it)",
    withAdr(INVOICE, adr("<cbc:ID>REF-1</cbc:ID><cbc:IssueTime>10:30:00,5</cbc:IssueTime>")),
    both(["unmapped"]),
  ),
  c(
    "a line document reference issued at a time",
    withLineRefs(
      lineRef("130", "<cbc:ID>MTR-7</cbc:ID><cbc:IssueTime>24:00:00.000</cbc:IssueTime>"),
    ),
    both([]),
  ),
  c(
    "a line document reference issued at no time (the schema refuses it)",
    withLineRefs(
      lineRef("130", "<cbc:ID>MTR-7</cbc:ID><cbc:IssueTime>\u00a010:30:00</cbc:IssueTime>"),
    ),
    both(["unmapped"]),
  ),
  c(
    "a time that fails the schema beside an empty element (the schema refuses it)",
    withAdr(
      INVOICE,
      adr(
        "<cbc:ID>REF-1</cbc:ID><cbc:IssueTime>10:30</cbc:IssueTime><cbc:DocumentType></cbc:DocumentType>",
      ),
    ),
    both(["unmapped"]),
  ),
  c(
    "an attached document",
    withAdr(INVOICE, adr(`<cbc:ID>REF-1</cbc:ID>${attachment()}`)),
    both([]),
  ),
  c(
    "a document reference with a blank id",
    withAdr(INVOICE, adr("<cbc:ID> </cbc:ID>")),
    both(["ibr-052", "ibr-079"]),
  ),
  c(
    "a document reference of another type",
    withAdr(INVOICE, adr("<cbc:ID>REF-1</cbc:ID><cbc:DocumentTypeCode>916</cbc:DocumentTypeCode>")),
    both(["aligned-ibrp-sr-43"]),
  ),
  c(
    "a document reference with a scheme and no type",
    withAdr(INVOICE, adr('<cbc:ID schemeID="AAA">REF-1</cbc:ID>')),
    both(["aligned-ibrp-sr-43"]),
  ),
  c(
    "a document reference with two descriptions",
    withAdr(
      INVOICE,
      adr(
        "<cbc:ID>REF-1</cbc:ID><cbc:DocumentDescription>A</cbc:DocumentDescription><cbc:DocumentDescription>B</cbc:DocumentDescription>",
      ),
    ),
    both(["ibr-sr-33"]),
  ),
  c(
    "an invoiced object with an attachment and a description",
    withAdr(
      INVOICE,
      adr(
        `<cbc:ID>OBJ-1</cbc:ID><cbc:DocumentTypeCode>130</cbc:DocumentTypeCode><cbc:DocumentDescription>A</cbc:DocumentDescription>${attachment()}`,
      ),
    ),
    both(["ibr-071", "ibr-072"]),
  ),
  c(
    "an invoiced object in an unknown scheme",
    withAdr(
      INVOICE,
      adr('<cbc:ID schemeID="ZZ9">OBJ-1</cbc:ID><cbc:DocumentTypeCode>130</cbc:DocumentTypeCode>'),
    ),
    both(["ibr-cl-07"]),
  ),
  c(
    "two invoiced objects",
    withAdr(
      INVOICE,
      adr("<cbc:ID>OBJ-1</cbc:ID><cbc:DocumentTypeCode>130</cbc:DocumentTypeCode>"),
      adr("<cbc:ID>OBJ-2</cbc:ID><cbc:DocumentTypeCode>130</cbc:DocumentTypeCode>"),
    ),
    both(["ibr-078"]),
  ),
  c(
    "an attached document in XML",
    withAdr(
      INVOICE,
      adr(
        `<cbc:ID>REF-1</cbc:ID>${attachment(PDF, 'mimeCode="application/xml" filename="a.xml"')}`,
      ),
    ),
    both(["aligned-ibrp-cl-04"]),
  ),
  c(
    "an attached document in another type",
    withAdr(
      INVOICE,
      adr(`<cbc:ID>REF-1</cbc:ID>${attachment(PDF, 'mimeCode="image/gif" filename="a.gif"')}`),
    ),
    both(["aligned-ibrp-cl-04", "ibr-cl-24"]),
  ),
  c(
    "an attached document that isn't base64 (the schema refuses it)",
    withAdr(INVOICE, adr(`<cbc:ID>REF-1</cbc:ID>${attachment("not base64!")}`)),
    both(["unmapped"]),
  ),
  c(
    "an attached document with base64 padding",
    withAdr(
      INVOICE,
      adr(`<cbc:ID>REF-1</cbc:ID>${attachment("QQ==")}`),
      adr(`<cbc:ID>REF-2</cbc:ID>${attachment("QUI=")}`),
    ),
    both([]),
  ),
  c(
    "an empty attached document",
    withAdr(INVOICE, adr(`<cbc:ID>REF-1</cbc:ID>${attachment("")}`)),
    by([], ["ibr-079"]),
  ),
  c(
    "a credit note's project reference",
    withAdr(
      CREDIT_NOTE,
      adr("<cbc:ID>PRJ-1</cbc:ID><cbc:DocumentTypeCode>50</cbc:DocumentTypeCode>"),
    ),
    both([]),
  ),
  c(
    "two credit note project references",
    withAdr(
      CREDIT_NOTE,
      adr("<cbc:ID>PRJ-1</cbc:ID><cbc:DocumentTypeCode>50</cbc:DocumentTypeCode>"),
      adr("<cbc:ID>PRJ-2</cbc:ID><cbc:DocumentTypeCode>50</cbc:DocumentTypeCode>"),
    ),
    both(["ibr-090"]),
  ),
  c(
    "an invoice's project reference",
    withAdr(INVOICE, adr("<cbc:ID>PRJ-1</cbc:ID><cbc:DocumentTypeCode>50</cbc:DocumentTypeCode>")),
    both(["aligned-ibrp-sr-43"]),
  ),

  // A line's document reference.
  c("a line document reference", withLineRefs(lineRef("130")), both([])),
  c(
    "a line document reference of another type",
    withLineRefs(lineRef("916")),
    both(["aligned-ibrp-060"]),
  ),
  c(
    "a line document reference with no type",
    withLineRefs(lineRef(undefined)),
    both(["aligned-ibrp-060"]),
  ),
  c(
    "a line document reference with an empty type",
    withLineRefs(lineRef("")),
    by(["aligned-ibrp-060"], ["aligned-ibrp-060", "ibr-079"]),
  ),
  c(
    "two line document references of type 130",
    withLineRefs(lineRef("130"), lineRef(" 130 ")),
    both(["ibr-089"]),
  ),
  c(
    "a line's references of two other types",
    withLineRefs(lineRef("130"), lineRef("916"), lineRef(undefined)),
    by([], ["ibr-sr-68"]),
  ),
  c(
    "a line document reference in an unknown scheme",
    withLineRefs(lineRef("130", '<cbc:ID schemeID="ZZ9">MTR-7</cbc:ID>')),
    both(["ibr-cl-07"]),
  ),

  // A line item's classification.
  c("a classification", withClassification(classification(' listID="STI"')), both([])),
  c("a classification with no list", withClassification(classification("")), both(["ibr-065"])),
  c(
    "a classification off the list",
    withClassification(classification(' listID="QQ9"')),
    both(["ibr-cl-13"]),
  ),
  c(
    "an empty classification",
    withClassification(classification(' listID="STI"', "")),
    by([], ["ibr-079"]),
  ),

  // A line's price discount (the line's price is 89.95).
  c("a price discount", withDiscounts(discount()), both([])),
  c("a price discount with no base", withDiscounts(discount("10.00", undefined)), both([])),
  c(
    "a price discount whose base less its amount isn't the price",
    withDiscounts(discount("10.00", "100.00")),
    both(["aligned-ibrp-004"]),
  ),
  c(
    "a price discount in another currency",
    withDiscounts(discount("10.00", "99.95", "NZD")),
    both(["ibr-126"]),
  ),
  c(
    "a price discount in no currency on the list",
    withDiscounts(discount("10.00", "99.95", "QQQ")),
    both(["ibr-126", "ibr-cl-03"]),
  ),
  c("two price discounts", withDiscounts(discount(), discount()), both(["ibr-111"])),
  c(
    "a price discount of no amount (the schema refuses it)",
    withDiscounts(discount("")),
    both(["unmapped"]),
  ),
  c(
    "a price discount of no base (the schema refuses it)",
    withDiscounts(discount("10.00", " ")),
    both(["unmapped"]),
  ),
  c(
    "a price discount that is neither (the schema refuses it)",
    withDiscounts(discount().replace(">false<", "><")),
    both(["unmapped"]),
  ),
  c(
    "a price discount on a base below zero",
    withDiscounts(discount("-90.95", "-1.00")),
    both(["ibr-028"]),
  ),

  // The invoicing period's description code.
  c("a period description code", period(["432"]), both([])),
  c("a period description code off the list", period(["99"]), both(["aligned-ibrp-cl-02"])),
  c("two period description codes", period(["3", "35"]), both(["ibr-sr-49"])),
  c(
    "a period description code beside a tax point date",
    period(["432"], true),
    both(["aligned-ibrp-006"]),
  ),

  // The tax currency.
  c("a tax currency and its total", withTaxCurrency(["NZD"], [taxTotal("30.00")]), both([])),
  c(
    "a tax currency total that is empty (the schema refuses it)",
    withTaxCurrency(["NZD"], [taxTotal("")]),
    both(["unmapped"]),
  ),
  c(
    "a tax total in a currency of three decimals",
    withTaxCurrency(["BHD"], [taxTotal("3.001", "BHD")]),
    by(["aligned-ibrp-005", "ibr-124"], []),
  ),
  c(
    "a tax total in a currency of four decimals",
    withTaxCurrency(["CLF"], [taxTotal("0.0001", "CLF")]),
    by(["aligned-ibrp-005", "ibr-124"], []),
  ),
  c(
    "a tax total with too many decimals",
    withTaxCurrency(["NZD"], [taxTotal("30.001")]),
    both(["aligned-ibrp-005", "ibr-124"]),
  ),
  c(
    "a tax total with a space before it",
    withTaxCurrency(["NZD"], [taxTotal(" 30.00")]),
    by([], ["ibr-124"]),
  ),
  c(
    "a tax total with a space after it",
    withTaxCurrency(["NZD"], [taxTotal("30.00 ")]),
    both(["aligned-ibrp-005", "ibr-124"]),
  ),
  c("a tax total in whole units", withTaxCurrency(["NZD"], [taxTotal("30")]), both([])),
  c("a tax total below zero", withTaxCurrency(["NZD"], [taxTotal("-30.00")]), both(["ibr-084"])),
  c(
    "a tax total in no currency on the list",
    withTaxCurrency(["NZD"], [taxTotal("30.00", "QQQ")]),
    both(["ibr-053", "ibr-084", "ibr-cl-03"]),
  ),
  c(
    "a tax total in no currency (the schema refuses it first)",
    withTaxCurrency(["NZD"], [taxTotal("30.00", "")]),
    both(["ibr-053", "ibr-084"]),
  ),
  c(
    "a tax currency with no total",
    withTaxCurrency(["NZD"], []),
    both(["aligned-ibrp-022", "ibr-053", "ibr-084"]),
    // With nothing kept, toUbl's own checks of tax_currency.
    ["aligned-ibrp-022", "ibr-053", "ibr-084"],
  ),
  c(
    "a tax currency that is the document's",
    withTaxCurrency(["AUD"], [taxTotal("30.00")]),
    both(["ibr-077"]),
    // The code alone: toUbl's own check of tax_currency.code.
    ["ibr-077"],
  ),
  c(
    "a tax currency off the list",
    withTaxCurrency(["ZZZ"], [taxTotal("30.00", "ZZZ")]),
    both(["ibr-cl-03", "ibr-cl-05"]),
    // The code alone: toUbl's own check of tax_currency.code.
    ["ibr-cl-05"],
  ),
  c(
    "a tax currency with a space",
    withTaxCurrency([" NZD"], [taxTotal("30.00")]),
    both(["ibr-053"]),
  ),
  c(
    "an empty tax currency",
    withTaxCurrency([""], [taxTotal("30.00")]),
    // toJson keeps an empty code: checked against the list (ibr-cl-05).
    by(["ibr-053", "ibr-084", "ibr-cl-05"], ["ibr-053", "ibr-079", "ibr-084", "ibr-cl-05"]),
  ),
  c(
    "two tax currencies (the schema refuses it)",
    withTaxCurrency(["NZD", "NZD"], [taxTotal("30.00")]),
    // The kept second code is refused beside the first: the schema allows one.
    both(["unmapped"]),
  ),
  c(
    "two totals in the tax currency",
    withTaxCurrency(["NZD"], [taxTotal("30.00"), taxTotal("30.00")]),
    by(["aligned-ibrp-022"], ["aligned-ibrp-022", "ibr-sr-66"]),
  ),
  c(
    "a tax total with no breakdown and no tax currency",
    withTaxCurrency([], [taxTotal("0.00", "AUD")]),
    by(["aligned-ibrp-022"], ["aligned-ibrp-022", "ibr-sr-65"]),
  ),
];
