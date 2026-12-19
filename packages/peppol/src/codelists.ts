/**
 * Code lists used by PINT A-NZ invoices and credit notes, as typed constants
 * with a lookup. Each list names its public source and the version its codes
 * and labels were taken from. Lists marked `complete: false` hold only the
 * codes this package needs or that are common on Australian and New Zealand
 * invoices; a code outside them may still be valid.
 *
 * The lists are written from the publishers' own lists, not from OpenPeppol's
 * validation artefacts.
 */

/** One code and its label. */
export interface Code {
  readonly code: string;
  readonly label: string;
}

/** A code list with its source and version. */
export interface CodeList {
  /** Short name, such as "UNCL5305". */
  readonly id: string;
  /** What the list is. */
  readonly name: string;
  /** Who publishes it, and where. */
  readonly source: string;
  /** The version of the source the codes were taken from. */
  readonly version: string;
  /** False when only a subset of the source list is held. */
  readonly complete: boolean;
  readonly codes: readonly Code[];
  /** True when the code is in this list. */
  has(code: string): boolean;
  /** The label of a code, or `undefined` when it isn't in this list. */
  label(code: string): string | undefined;
}

interface Meta {
  id: string;
  name: string;
  source: string;
  version: string;
  complete: boolean;
}

function codeList(meta: Meta, entries: readonly (readonly [string, string])[]): CodeList {
  const labels = new Map(entries);
  const codes = Object.freeze(entries.map(([code, label]) => Object.freeze({ code, label })));
  return Object.freeze({
    ...meta,
    codes,
    has: (code: string) => labels.has(code),
    label: (code: string) => labels.get(code),
  });
}

// ---------------------------------------------------------------------------
// UNCL1001 document name codes
// ---------------------------------------------------------------------------

/**
 * UNTDID 1001 document name codes used for invoices (`InvoiceTypeCode`) and
 * credit notes (`CreditNoteTypeCode`).
 */
export const UNCL1001: CodeList = codeList(
  {
    id: "UNCL1001",
    name: "Document name code (invoice and credit note codes)",
    source: "UN/CEFACT UNTDID 1001, https://service.unece.org/trade/untdid/d17a/tred/tred1001.htm",
    version: "D.17A",
    complete: false,
  },
  [
    ["71", "Request for payment"],
    ["80", "Debit note related to goods or services"],
    ["81", "Credit note related to goods or services"],
    ["82", "Metered services invoice"],
    ["83", "Credit note related to financial adjustments"],
    ["84", "Debit note related to financial adjustments"],
    ["102", "Tax notification"],
    ["218", "Final payment request based on completion of work"],
    ["219", "Payment request for completed units"],
    ["261", "Self billed credit note"],
    ["331", "Commercial invoice which includes a packing list"],
    ["380", "Commercial invoice"],
    ["381", "Credit note"],
    ["382", "Commission note"],
    ["383", "Debit note"],
    ["386", "Prepayment invoice"],
    ["388", "Tax invoice"],
    ["389", "Self-billed invoice"],
    ["393", "Factored invoice"],
    ["395", "Consignment invoice"],
    ["396", "Factored credit note"],
    ["480", "Invoice information for accounting purposes"],
    ["532", "Forwarder's credit note"],
    ["553", "Forwarder's invoice discrepancy report"],
    ["575", "Insurer's invoice"],
    ["623", "Forwarder's invoice"],
    ["780", "Freight invoice"],
    ["817", "Claim notification"],
    ["870", "Consular invoice"],
    ["875", "Partial construction invoice"],
    ["876", "Partial final construction invoice"],
    ["877", "Final construction invoice"],
  ],
);

/** Type codes that belong on a UBL `CreditNote` root rather than an `Invoice`. */
export const CREDIT_NOTE_TYPE_CODES: ReadonlySet<string> = new Set([
  "81",
  "83",
  "261",
  "381",
  "396",
  "532",
]);

/** Type codes of self-billed documents (receive only). */
export const SELF_BILLED_TYPE_CODES: ReadonlySet<string> = new Set(["261", "389"]);

// ---------------------------------------------------------------------------
// UNCL5305 tax categories
// ---------------------------------------------------------------------------

/** The PINT A-NZ tax category codes. */
export type TaxCategoryCode = "S" | "Z" | "E" | "G" | "O";

/** Bookkee JSON's GST rate names. */
export type TaxRate = "standard" | "free" | "input_taxed" | "export" | "out_of_scope";

/** UNTDID 5305 duty or tax or fee category codes: the five PINT A-NZ uses. */
export const UNCL5305: CodeList = codeList(
  {
    id: "UNCL5305",
    name: "Duty or tax or fee category code (the PINT A-NZ subset)",
    source: "UN/CEFACT UNTDID 5305, https://service.unece.org/trade/untdid/d16b/tred/tred5305.htm",
    version: "D.16B",
    complete: false,
  },
  [
    ["E", "Exempt from tax"],
    ["G", "Free export item, tax not charged"],
    ["O", "Services outside scope of tax"],
    ["S", "Standard rate"],
    ["Z", "Zero rated goods"],
  ],
);

/** Bookkee rate → PINT category, one to one. */
export const TAX_CATEGORY_BY_RATE: Readonly<Record<TaxRate, TaxCategoryCode>> = {
  standard: "S",
  free: "Z",
  input_taxed: "E",
  export: "G",
  out_of_scope: "O",
};

/** PINT category → Bookkee rate. */
export const TAX_RATE_BY_CATEGORY: Readonly<Record<TaxCategoryCode, TaxRate>> = {
  S: "standard",
  Z: "free",
  E: "input_taxed",
  G: "export",
  O: "out_of_scope",
};

// ---------------------------------------------------------------------------
// ISO 4217 currencies
// ---------------------------------------------------------------------------

const CURRENCY_ENTRIES: readonly (readonly [string, string, number | null])[] = [
  ["AED", "UAE Dirham", 2],
  ["AFN", "Afghani", 2],
  ["ALL", "Lek", 2],
  ["AMD", "Armenian Dram", 2],
  ["AOA", "Kwanza", 2],
  ["ARS", "Argentine Peso", 2],
  ["AUD", "Australian Dollar", 2],
  ["AWG", "Aruban Florin", 2],
  ["AZN", "Azerbaijan Manat", 2],
  ["BAM", "Convertible Mark", 2],
  ["BBD", "Barbados Dollar", 2],
  ["BDT", "Taka", 2],
  ["BHD", "Bahraini Dinar", 3],
  ["BIF", "Burundi Franc", 0],
  ["BMD", "Bermudian Dollar", 2],
  ["BND", "Brunei Dollar", 2],
  ["BOB", "Boliviano", 2],
  ["BOV", "Mvdol", 2],
  ["BRL", "Brazilian Real", 2],
  ["BSD", "Bahamian Dollar", 2],
  ["BTN", "Ngultrum", 2],
  ["BWP", "Pula", 2],
  ["BYN", "Belarusian Ruble", 2],
  ["BZD", "Belize Dollar", 2],
  ["CAD", "Canadian Dollar", 2],
  ["CDF", "Congolese Franc", 2],
  ["CHE", "WIR Euro", 2],
  ["CHF", "Swiss Franc", 2],
  ["CHW", "WIR Franc", 2],
  ["CLF", "Unidad de Fomento", 4],
  ["CLP", "Chilean Peso", 0],
  ["CNY", "Yuan Renminbi", 2],
  ["COP", "Colombian Peso", 2],
  ["COU", "Unidad de Valor Real", 2],
  ["CRC", "Costa Rican Colon", 2],
  ["CUP", "Cuban Peso", 2],
  ["CVE", "Cabo Verde Escudo", 2],
  ["CZK", "Czech Koruna", 2],
  ["DJF", "Djibouti Franc", 0],
  ["DKK", "Danish Krone", 2],
  ["DOP", "Dominican Peso", 2],
  ["DZD", "Algerian Dinar", 2],
  ["EGP", "Egyptian Pound", 2],
  ["ERN", "Nakfa", 2],
  ["ETB", "Ethiopian Birr", 2],
  ["EUR", "Euro", 2],
  ["FJD", "Fiji Dollar", 2],
  ["FKP", "Falkland Islands Pound", 2],
  ["GBP", "Pound Sterling", 2],
  ["GEL", "Lari", 2],
  ["GHS", "Ghana Cedi", 2],
  ["GIP", "Gibraltar Pound", 2],
  ["GMD", "Dalasi", 2],
  ["GNF", "Guinean Franc", 0],
  ["GTQ", "Quetzal", 2],
  ["GYD", "Guyana Dollar", 2],
  ["HKD", "Hong Kong Dollar", 2],
  ["HNL", "Lempira", 2],
  ["HTG", "Gourde", 2],
  ["HUF", "Forint", 2],
  ["IDR", "Rupiah", 2],
  ["ILS", "New Israeli Sheqel", 2],
  ["INR", "Indian Rupee", 2],
  ["IQD", "Iraqi Dinar", 3],
  ["IRR", "Iranian Rial", 2],
  ["ISK", "Iceland Krona", 0],
  ["JMD", "Jamaican Dollar", 2],
  ["JOD", "Jordanian Dinar", 3],
  ["JPY", "Yen", 0],
  ["KES", "Kenyan Shilling", 2],
  ["KGS", "Som", 2],
  ["KHR", "Riel", 2],
  ["KMF", "Comorian Franc", 0],
  ["KPW", "North Korean Won", 2],
  ["KRW", "Won", 0],
  ["KWD", "Kuwaiti Dinar", 3],
  ["KYD", "Cayman Islands Dollar", 2],
  ["KZT", "Tenge", 2],
  ["LAK", "Lao Kip", 2],
  ["LBP", "Lebanese Pound", 2],
  ["LKR", "Sri Lanka Rupee", 2],
  ["LRD", "Liberian Dollar", 2],
  ["LSL", "Loti", 2],
  ["LYD", "Libyan Dinar", 3],
  ["MAD", "Moroccan Dirham", 2],
  ["MDL", "Moldovan Leu", 2],
  ["MGA", "Malagasy Ariary", 2],
  ["MKD", "Denar", 2],
  ["MMK", "Kyat", 2],
  ["MNT", "Tugrik", 2],
  ["MOP", "Pataca", 2],
  ["MRU", "Ouguiya", 2],
  ["MUR", "Mauritius Rupee", 2],
  ["MVR", "Rufiyaa", 2],
  ["MWK", "Malawi Kwacha", 2],
  ["MXN", "Mexican Peso", 2],
  ["MXV", "Mexican Unidad de Inversion (UDI)", 2],
  ["MYR", "Malaysian Ringgit", 2],
  ["MZN", "Mozambique Metical", 2],
  ["NAD", "Namibia Dollar", 2],
  ["NGN", "Naira", 2],
  ["NIO", "Cordoba Oro", 2],
  ["NOK", "Norwegian Krone", 2],
  ["NPR", "Nepalese Rupee", 2],
  ["NZD", "New Zealand Dollar", 2],
  ["OMR", "Rial Omani", 3],
  ["PAB", "Balboa", 2],
  ["PEN", "Sol", 2],
  ["PGK", "Kina", 2],
  ["PHP", "Philippine Peso", 2],
  ["PKR", "Pakistan Rupee", 2],
  ["PLN", "Zloty", 2],
  ["PYG", "Guarani", 0],
  ["QAR", "Qatari Rial", 2],
  ["RON", "Romanian Leu", 2],
  ["RSD", "Serbian Dinar", 2],
  ["RUB", "Russian Ruble", 2],
  ["RWF", "Rwanda Franc", 0],
  ["SAR", "Saudi Riyal", 2],
  ["SBD", "Solomon Islands Dollar", 2],
  ["SCR", "Seychelles Rupee", 2],
  ["SDG", "Sudanese Pound", 2],
  ["SEK", "Swedish Krona", 2],
  ["SGD", "Singapore Dollar", 2],
  ["SHP", "Saint Helena Pound", 2],
  ["SLE", "Leone", 2],
  ["SOS", "Somali Shilling", 2],
  ["SRD", "Surinam Dollar", 2],
  ["SSP", "South Sudanese Pound", 2],
  ["STN", "Dobra", 2],
  ["SVC", "El Salvador Colon", 2],
  ["SYP", "Syrian Pound", 2],
  ["SZL", "Lilangeni", 2],
  ["THB", "Baht", 2],
  ["TJS", "Somoni", 2],
  ["TMT", "Turkmenistan New Manat", 2],
  ["TND", "Tunisian Dinar", 3],
  ["TOP", "Pa'anga", 2],
  ["TRY", "Turkish Lira", 2],
  ["TTD", "Trinidad and Tobago Dollar", 2],
  ["TWD", "New Taiwan Dollar", 2],
  ["TZS", "Tanzanian Shilling", 2],
  ["UAH", "Hryvnia", 2],
  ["UGX", "Uganda Shilling", 0],
  ["USD", "US Dollar", 2],
  ["USN", "US Dollar (Next day)", 2],
  ["UYI", "Uruguay Peso en Unidades Indexadas (UI)", 0],
  ["UYU", "Peso Uruguayo", 2],
  ["UYW", "Unidad Previsional", 4],
  ["UZS", "Uzbekistan Sum", 2],
  ["VED", "Bolívar Soberano", 2],
  ["VES", "Bolívar Soberano", 2],
  ["VND", "Dong", 0],
  ["VUV", "Vatu", 0],
  ["WST", "Tala", 2],
  ["XAF", "CFA Franc BEAC", 0],
  ["XAG", "Silver", null],
  ["XAU", "Gold", null],
  ["XBA", "Bond Markets Unit European Composite Unit (EURCO)", null],
  ["XBB", "Bond Markets Unit European Monetary Unit (E.M.U.-6)", null],
  ["XBC", "Bond Markets Unit European Unit of Account 9 (E.U.A.-9)", null],
  ["XBD", "Bond Markets Unit European Unit of Account 17 (E.U.A.-17)", null],
  ["XCD", "East Caribbean Dollar", 2],
  ["XCG", "Caribbean Guilder", 2],
  ["XDR", "SDR (Special Drawing Right)", null],
  ["XOF", "CFA Franc BCEAO", 0],
  ["XPD", "Palladium", null],
  ["XPF", "CFP Franc", 0],
  ["XPT", "Platinum", null],
  ["XSU", "Sucre", null],
  ["XTS", "Codes specifically reserved for testing purposes", null],
  ["XUA", "ADB Unit of Account", null],
  ["XXX", "The codes assigned for transactions where no currency is involved", null],
  ["YER", "Yemeni Rial", 2],
  ["ZAR", "Rand", 2],
  ["ZMW", "Zambian Kwacha", 2],
  ["ZWG", "Zimbabwe Gold", 2],
];

/** ISO 4217 currency codes. */
export const ISO4217: CodeList = codeList(
  {
    id: "ISO4217",
    name: "Currency codes",
    source:
      "ISO 4217 list one, maintained by SIX Financial Information, https://www.six-group.com/en/products-services/financial-information/data-standards.html",
    version:
      "List one as current in 2026 (XCG and ZWG added; ANG, BGN, HRK, SLL and ZWL withdrawn)",
    complete: true,
  },
  CURRENCY_ENTRIES.map(([code, label]) => [code, label] as const),
);

const MINOR_UNITS = new Map(CURRENCY_ENTRIES.map(([code, , minor]) => [code, minor]));

/**
 * The number of decimal places ISO 4217 gives a currency: 2 for AUD and NZD,
 * 0 for JPY. `null` for a code with no minor unit (such as XAU), and
 * `undefined` for a code not in the list.
 */
export function currencyMinorUnits(code: string): number | null | undefined {
  return MINOR_UNITS.get(code);
}

// ---------------------------------------------------------------------------
// EAS: electronic address schemes (ISO 6523 ICD and others)
// ---------------------------------------------------------------------------

/** Electronic address scheme codes for `EndpointID/@schemeID`. */
export const EAS: CodeList = codeList(
  {
    id: "EAS",
    name: "Electronic Address Scheme (EAS)",
    source:
      "European Commission, CEF eDelivery EAS code list, https://ec.europa.eu/digital-building-blocks/sites/display/DIGITAL/Registry+of+supporting+artefacts+to+implement+EN16931",
    version: "Version 13 (2024); codes withdrawn before then are left out",
    complete: false,
  },
  [
    ["0002", "System Information et Repertoire des Entreprise et des Etablissements: SIRENE"],
    ["0007", "Organisationsnummer (Swedish legal entities)"],
    ["0009", "SIRET-CODE"],
    ["0037", "LY-tunnus"],
    ["0060", "Data Universal Numbering System (D-U-N-S Number)"],
    ["0088", "Global Location Number (GLN)"],
    ["0096", "Danish Chamber of Commerce Scheme (EDIRA compliant)"],
    ["0097", "FTI - Ediforum Italia (EDIRA compliant)"],
    [
      "0106",
      "Association of Chambers of Commerce and Industry in the Netherlands (EDIRA compliant)",
    ],
    ["0130", "Directorates of the European Commission"],
    ["0135", "SIA Object Identifiers"],
    ["0142", "SECETI Object Identifiers"],
    ["0151", "Australian Business Number (ABN) Scheme"],
    ["0183", "Swiss Unique Business Identification Number (UIDB)"],
    ["0184", "DIGSTORG"],
    ["0188", "Corporate Number of The Social Security and Tax Number System"],
    ["0190", "Dutch Originator's Identification Number"],
    ["0191", "Centre of Registers and Information Systems of the Ministry of Justice"],
    ["0192", "Enhetsregisteret ved Bronnoysundregisterne"],
    ["0193", "UBL.BE party identifier"],
    ["0195", "Singapore UEN identifier"],
    ["0196", "Kennitala - Iceland legal id for individuals and legal entities"],
    ["0198", "ERSTORG"],
    ["0199", "Legal Entity Identifier (LEI)"],
    ["0200", "Legal entity code (Lithuania)"],
    ["0201", "Codice Univoco Unità Organizzativa iPA"],
    ["0202", "Indirizzo di Posta Elettronica Certificata"],
    ["0204", "Leitweg-ID"],
    ["0208", "Numero d'entreprise / ondernemingsnummer / Unternehmensnummer"],
    ["0209", "GS1 identification keys"],
    ["0210", "Codice Fiscale"],
    ["0211", "Partita IVA"],
    ["0212", "Finnish Organization Identifier"],
    ["0213", "Finnish Organization Value Add Tax Identifier"],
    ["0215", "Net service ID"],
    ["0216", "OVTcode"],
    ["9910", "Hungary VAT number"],
    ["9913", "Business Registers Network"],
    ["9914", "Österreichische Umsatzsteuer-Identifikationsnummer"],
    ["9915", "Österreichisches Verwaltungs bzw. Organisationskennzeichen"],
    ["9918", "SOCIETY FOR WORLDWIDE INTERBANK FINANCIAL, TELECOMMUNICATION S.W.I.F.T"],
    ["9919", "Kennziffer des Unternehmensregisters"],
    ["9920", "Agencia Española de Administración Tributaria"],
    ["9922", "Andorra VAT number"],
    ["9923", "Albania VAT number"],
    ["9924", "Bosnia and Herzegovina VAT number"],
    ["9925", "Belgium VAT number"],
    ["9926", "Bulgaria VAT number"],
    ["9927", "Switzerland VAT number"],
    ["9928", "Cyprus VAT number"],
    ["9929", "Czech Republic VAT number"],
    ["9930", "Germany VAT number"],
    ["9931", "Estonia VAT number"],
    ["9932", "United Kingdom VAT number"],
    ["9933", "Greece VAT number"],
    ["9934", "Croatia VAT number"],
    ["9935", "Ireland VAT number"],
    ["9936", "Liechtenstein VAT number"],
    ["9937", "Lithuania VAT number"],
    ["9938", "Luxemburg VAT number"],
    ["9939", "Latvia VAT number"],
    ["9940", "Monaco VAT number"],
    ["9941", "Montenegro VAT number"],
    ["9942", "North Macedonia VAT number"],
    ["9943", "Malta VAT number"],
    ["9944", "Netherlands VAT number"],
    ["9945", "Poland VAT number"],
    ["9946", "Portugal VAT number"],
    ["9947", "Romania VAT number"],
    ["9948", "Serbia VAT number"],
    ["9949", "Slovenia VAT number"],
    ["9950", "Slovakia VAT number"],
    ["9951", "San Marino VAT number"],
    ["9952", "Türkiye VAT number"],
    ["9953", "Holy See (Vatican City State) VAT number"],
    ["9957", "French VAT number"],
    ["9959", "Employer Identification Number (EIN, USA)"],
  ],
);

// ---------------------------------------------------------------------------
// UNCL4461 payment means
// ---------------------------------------------------------------------------

/** UNTDID 4461 payment means codes. */
export const UNCL4461: CodeList = codeList(
  {
    id: "UNCL4461",
    name: "Payment means code",
    source: "UN/CEFACT UNTDID 4461, https://service.unece.org/trade/untdid/d16b/tred/tred4461.htm",
    version: "D.16B",
    complete: true,
  },
  [
    ["1", "Instrument not defined"],
    ["2", "Automated clearing house credit"],
    ["3", "Automated clearing house debit"],
    ["4", "ACH demand debit reversal"],
    ["5", "ACH demand credit reversal"],
    ["6", "ACH demand credit"],
    ["7", "ACH demand debit"],
    ["8", "Hold"],
    ["9", "National or regional clearing"],
    ["10", "In cash"],
    ["11", "ACH savings credit reversal"],
    ["12", "ACH savings debit reversal"],
    ["13", "ACH savings credit"],
    ["14", "ACH savings debit"],
    ["15", "Bookentry credit"],
    ["16", "Bookentry debit"],
    ["17", "ACH demand cash concentration/disbursement (CCD) credit"],
    ["18", "ACH demand cash concentration/disbursement (CCD) debit"],
    ["19", "ACH demand corporate trade payment (CTP) credit"],
    ["20", "Cheque"],
    ["21", "Banker's draft"],
    ["22", "Certified banker's draft"],
    ["23", "Bank cheque (issued by a banking or similar establishment)"],
    ["24", "Bill of exchange awaiting acceptance"],
    ["25", "Certified cheque"],
    ["26", "Local cheque"],
    ["27", "ACH demand corporate trade payment (CTP) debit"],
    ["28", "ACH demand corporate trade exchange (CTX) credit"],
    ["29", "ACH demand corporate trade exchange (CTX) debit"],
    ["30", "Credit transfer"],
    ["31", "Debit transfer"],
    ["32", "ACH demand cash concentration/disbursement plus (CCD+) credit"],
    ["33", "ACH demand cash concentration/disbursement plus (CCD+) debit"],
    ["34", "ACH prearranged payment and deposit (PPD)"],
    ["35", "ACH savings cash concentration/disbursement (CCD) credit"],
    ["36", "ACH savings cash concentration/disbursement (CCD) debit"],
    ["37", "ACH savings corporate trade payment (CTP) credit"],
    ["38", "ACH savings corporate trade payment (CTP) debit"],
    ["39", "ACH savings corporate trade exchange (CTX) credit"],
    ["40", "ACH savings corporate trade exchange (CTX) debit"],
    ["41", "ACH savings cash concentration/disbursement plus (CCD+) credit"],
    ["42", "Payment to bank account"],
    ["43", "ACH savings cash concentration/disbursement plus (CCD+) debit"],
    ["44", "Accepted bill of exchange"],
    ["45", "Referenced home-banking credit transfer"],
    ["46", "Interbank debit transfer"],
    ["47", "Home-banking debit transfer"],
    ["48", "Bank card"],
    ["49", "Direct debit"],
    ["50", "Payment by postgiro"],
    [
      "51",
      "FR, norme 6 97-Telereglement CFONB (French Organisation for Banking Standards) - Option A",
    ],
    ["52", "Urgent commercial payment"],
    ["53", "Urgent Treasury Payment"],
    ["54", "Credit card"],
    ["55", "Debit card"],
    ["56", "Bankgiro"],
    ["57", "Standing agreement"],
    ["58", "SEPA credit transfer"],
    ["59", "SEPA direct debit"],
    ["60", "Promissory note"],
    ["61", "Promissory note signed by the debtor"],
    ["62", "Promissory note signed by the debtor and endorsed by a bank"],
    ["63", "Promissory note signed by the debtor and endorsed by a third party"],
    ["64", "Promissory note signed by a bank"],
    ["65", "Promissory note signed by a bank and endorsed by another bank"],
    ["66", "Promissory note signed by a third party"],
    ["67", "Promissory note signed by a third party and endorsed by a bank"],
    ["68", "Online payment service"],
    ["69", "Transfer Advice"],
    ["70", "Bill drawn by the creditor on the debtor"],
    ["74", "Bill drawn by the creditor on a bank"],
    ["75", "Bill drawn by the creditor, endorsed by another bank"],
    ["76", "Bill drawn by the creditor on a bank and endorsed by a third party"],
    ["77", "Bill drawn by the creditor on a third party"],
    ["78", "Bill drawn by creditor on third party, accepted and endorsed by bank"],
    ["91", "Not transferable banker's draft"],
    ["92", "Not transferable local cheque"],
    ["93", "Reference giro"],
    ["94", "Urgent giro"],
    ["95", "Free format giro"],
    ["96", "Requested method for payment was not used"],
    ["97", "Clearing between partners"],
    ["ZZZ", "Mutually defined"],
  ],
);

// ---------------------------------------------------------------------------
// UNCL5189 allowance reasons, UNCL7161 charge reasons
// ---------------------------------------------------------------------------

/** UNTDID 5189 allowance reason codes (the EN 16931 subset). */
export const UNCL5189: CodeList = codeList(
  {
    id: "UNCL5189",
    name: "Allowance or charge identification code (allowances)",
    source: "UN/CEFACT UNTDID 5189, https://service.unece.org/trade/untdid/d16b/tred/tred5189.htm",
    version: "D.16B, the codes EN 16931 allows",
    complete: true,
  },
  [
    ["41", "Bonus for works ahead of schedule"],
    ["42", "Other bonus"],
    ["60", "Manufacturer's consumer discount"],
    ["62", "Due to military status"],
    ["63", "Due to work accident"],
    ["64", "Special agreement"],
    ["65", "Production error discount"],
    ["66", "New outlet discount"],
    ["67", "Sample discount"],
    ["68", "End-of-range discount"],
    ["70", "Incoterm discount"],
    ["71", "Point of sales threshold allowance"],
    ["88", "Material surcharge/deduction"],
    ["95", "Discount"],
    ["100", "Special rebate"],
    ["102", "Fixed long term"],
    ["103", "Temporary"],
    ["104", "Standard"],
    ["105", "Yearly turnover"],
  ],
);

/** UNTDID 7161 special service codes, used as charge reasons. */
export const UNCL7161: CodeList = codeList(
  {
    id: "UNCL7161",
    name: "Special service description code (charges)",
    source: "UN/CEFACT UNTDID 7161, https://service.unece.org/trade/untdid/d16b/tred/tred7161.htm",
    version: "D.16B",
    complete: false,
  },
  [
    ["AA", "Advertising"],
    ["AAA", "Telecommunication"],
    ["AAC", "Technical modification"],
    ["AAD", "Job-order production"],
    ["AAE", "Outlays"],
    ["AAF", "Off-premises"],
    ["AAH", "Additional processing"],
    ["AAI", "Attesting"],
    ["AAS", "Acceptance"],
    ["AAT", "Rush delivery"],
    ["AAV", "Special construction"],
    ["AAY", "Airport facilities"],
    ["AAZ", "Concession"],
    ["ABA", "Compulsory storage"],
    ["ABB", "Fuel removal"],
    ["ABC", "Into plane"],
    ["ABD", "Overtime"],
    ["ABF", "Tooling"],
    ["ABK", "Miscellaneous"],
    ["ABL", "Additional packaging"],
    ["ABN", "Dunnage"],
    ["ABR", "Containerisation"],
    ["ABS", "Carton packing"],
    ["ABT", "Hessian wrapped"],
    ["ABU", "Polyethylene wrap packing"],
    ["ACF", "Miscellaneous treatment"],
    ["ACG", "Enamelling treatment"],
    ["ACH", "Heat treatment"],
    ["ACI", "Plating treatment"],
    ["ACJ", "Painting"],
    ["ACK", "Polishing"],
    ["ACL", "Priming"],
    ["ACM", "Preservation treatment"],
    ["ACS", "Fitting"],
    ["ADC", "Consolidation"],
    ["ADE", "Bill of lading"],
    ["ADJ", "Airbag"],
    ["ADK", "Transfer"],
    ["ADL", "Slipsheet"],
    ["ADM", "Binding"],
    ["ADN", "Repair or replacement of broken returnable package"],
    ["ADO", "Efficient logistics"],
    ["ADP", "Merchandising"],
    ["ADQ", "Product mix"],
    ["ADR", "Other services"],
    ["ADT", "Pick-up"],
    ["ADW", "Chronic illness"],
    ["ADY", "New product introduction"],
    ["ADZ", "Direct delivery"],
    ["AEA", "Diversion"],
    ["AEB", "Disconnect"],
    ["AEC", "Distribution"],
    ["AED", "Handling of hazardous cargo"],
    ["AEF", "Rents and leases"],
    ["AEH", "Location differential"],
    ["AEI", "Aircraft refueling"],
    ["AEJ", "Fuel shipped into storage"],
    ["AEK", "Cash on delivery"],
    ["AEL", "Small order processing service"],
    ["AEM", "Clerical or administrative services"],
    ["AEN", "Guarantee"],
    ["AEO", "Collection and recycling"],
    ["AEP", "Copyright fee collection"],
    ["AES", "Veterinary inspection service"],
    ["AET", "Pensioner service"],
    ["AEU", "Medicine free pass holder"],
    ["AEV", "Environmental protection service"],
    ["AEW", "Environmental clean-up service"],
    ["AEX", "National cheque processing service outside account area"],
    ["AEY", "National payment service outside account area"],
    ["AEZ", "National payment service within account area"],
    ["AJ", "Adjustments"],
    ["AU", "Authentication"],
    ["CA", "Cataloguing"],
    ["CAB", "Cartage"],
    ["CAD", "Certification"],
    ["CAE", "Certificate of conformance"],
    ["CAF", "Certificate of origin"],
    ["CAI", "Cutting"],
    ["CAJ", "Consular service"],
    ["CAK", "Customer collection"],
    ["CAL", "Payroll payment service"],
    ["CAM", "Cash transportation"],
    ["CAN", "Home banking service"],
    ["CAO", "Bilateral agreement service"],
    ["CAP", "Insurance brokerage service"],
    ["CAQ", "Cheque generation"],
    ["CAR", "Preferential merchandising location"],
    ["CAS", "Crane"],
    ["CAT", "Special colour service"],
    ["CAU", "Sorting"],
    ["CAV", "Battery collection and recycling"],
    ["CAW", "Product take back fee"],
    ["CAX", "Quality control released"],
    ["CAY", "Quality control held"],
    ["CAZ", "Quality control embargo"],
    ["CD", "Car loading"],
    ["CG", "Cleaning"],
    ["CS", "Cigarette stamping"],
    ["CT", "Count and recount"],
    ["DAB", "Layout/design"],
    ["DAC", "Assortment allowance"],
    ["DAD", "Driver assigned unloading"],
    ["DAF", "Debtor bound"],
    ["DAG", "Dealer allowance"],
    ["DAH", "Allowance transferable to the consumer"],
    ["DAI", "Growth of business"],
    ["DAJ", "Introduction allowance"],
    ["DAK", "Multi-buy promotion"],
    ["DAL", "Partnership"],
    ["DAM", "Return handling"],
    ["DAN", "Minimum order not fulfilled charge"],
    ["DAO", "Point of sales threshold allowance"],
    ["DAP", "Wholesaling discount"],
    ["DAQ", "Documentary credits transfer commission"],
    ["DL", "Delivery"],
    ["EG", "Engraving"],
    ["EP", "Expediting"],
    ["ER", "Exchange rate guarantee"],
    ["FAA", "Fabrication"],
    ["FAB", "Freight equalization"],
    ["FAC", "Freight extraordinary handling"],
    ["FC", "Freight service"],
    ["FH", "Filling/handling"],
    ["FI", "Financing"],
    ["GAA", "Grinding"],
    ["HAA", "Hose"],
    ["HD", "Handling"],
    ["HH", "Hoisting and hauling"],
    ["IAA", "Installation"],
    ["IAB", "Installation and warranty"],
    ["ID", "Inside delivery"],
    ["IF", "Inspection"],
    ["IR", "Installation and training"],
    ["IS", "Invoicing"],
    ["KO", "Koshering"],
    ["L1", "Carrier count"],
    ["LA", "Labelling"],
    ["LAA", "Labour"],
    ["LAB", "Repair and return"],
    ["LF", "Legalisation"],
    ["MAE", "Mounting"],
    ["MI", "Mail invoice"],
    ["ML", "Mail invoice to each location"],
    ["NAA", "Non-returnable containers"],
    ["OA", "Outside cable connectors"],
    ["PA", "Invoice with shipment"],
    ["PAA", "Phosphatizing (steel treatment)"],
    ["PC", "Packing"],
    ["PL", "Palletizing"],
    ["RAB", "Repacking"],
    ["RAC", "Repair"],
    ["RAD", "Returnable container"],
    ["RAF", "Restocking"],
    ["RE", "Re-delivery"],
    ["RF", "Refurbishing"],
    ["RH", "Rail wagon hire"],
    ["RV", "Loading"],
    ["SA", "Salvaging"],
    ["SAA", "Shipping and handling"],
    ["SAD", "Special packaging"],
    ["SAE", "Stamping"],
    ["SAI", "Consignee unload"],
    ["SG", "Shrink-wrap"],
    ["SH", "Special handling"],
    ["SM", "Special finish"],
    ["SU", "Set-up"],
    ["TAB", "Tank renting"],
    ["TAC", "Testing"],
    ["TT", "Transportation - third party billing"],
    ["TV", "Transportation by vendor"],
    ["V1", "Drop yard"],
    ["V2", "Drop dock"],
    ["WH", "Warehousing"],
    ["XAA", "Combine all same day shipment"],
    ["YY", "Split pick-up"],
    ["ZZZ", "Mutually defined"],
  ],
);

// ---------------------------------------------------------------------------
// UN/ECE Recommendation 20 and 21 units
// ---------------------------------------------------------------------------

/** UN/ECE Recommendation 20 unit codes, and Recommendation 21 codes with an X prefix. */
export const REC20: CodeList = codeList(
  {
    id: "UNECERec20",
    name: "Units of measure (Rec 20), with Rec 21 package codes prefixed X",
    source:
      "UNECE Recommendation 20 and Recommendation 21, https://unece.org/trade/uncefact/cl-recommendations",
    version: "Rec 20 Revision 17, Rec 21 Revision 12 (common units only)",
    complete: false,
  },
  [
    ["ACT", "activity"],
    ["ANN", "year"],
    ["C62", "one"],
    ["CMT", "centimetre"],
    ["DAY", "day"],
    ["DZN", "dozen"],
    ["E48", "service unit"],
    ["EA", "each"],
    ["GRM", "gram"],
    ["GWH", "gigawatt hour"],
    ["H87", "piece"],
    ["HUR", "hour"],
    ["KGM", "kilogram"],
    ["KMT", "kilometre"],
    ["KWH", "kilowatt hour"],
    ["KWT", "kilowatt"],
    ["LS", "lump sum"],
    ["LTR", "litre"],
    ["MIN", "minute unit"],
    ["MLT", "millilitre"],
    ["MMT", "millimetre"],
    ["MON", "month"],
    ["MTK", "square metre"],
    ["MTQ", "cubic metre"],
    ["MTR", "metre"],
    ["MWH", "megawatt hour (1000 kW.h)"],
    ["NAR", "number of articles"],
    ["PR", "pair"],
    ["SEC", "second unit of time"],
    ["SET", "set"],
    ["TNE", "tonne (metric ton)"],
    ["WEE", "week"],
    ["XBG", "Bag"],
    ["XBX", "Box"],
    ["XCT", "Carton"],
    ["XPK", "Package"],
    ["XPX", "Pallet"],
    ["XRO", "Roll"],
  ],
);

/**
 * Readable labels for unit codes, written to `lines[].unit` by toJson. A code
 * not here is written as the code itself.
 */
export const UNIT_LABELS: Readonly<Record<string, string>> = {
  EA: "each",
  C62: "unit",
  H87: "piece",
  HUR: "hour",
  MIN: "minute",
  DAY: "day",
  WEE: "week",
  MON: "month",
  ANN: "year",
  KGM: "kg",
  GRM: "g",
  TNE: "tonne",
  LTR: "litre",
  MLT: "ml",
  MTR: "metre",
  KMT: "km",
  MTK: "m2",
  MTQ: "m3",
  KWH: "kWh",
  SET: "set",
  PR: "pair",
  DZN: "dozen",
  LS: "lump sum",
  XBX: "box",
  XCT: "carton",
  XPK: "pack",
  XPX: "pallet",
  XBG: "bag",
  XRO: "roll",
};

const UNIT_ALIASES: Readonly<Record<string, string>> = {
  ea: "EA",
  each: "EA",
  pc: "EA",
  pcs: "EA",
  piece: "EA",
  item: "EA",
  unit: "C62",
  h: "HUR",
  hr: "HUR",
  hrs: "HUR",
  hour: "HUR",
  min: "MIN",
  mins: "MIN",
  minute: "MIN",
  day: "DAY",
  wk: "WEE",
  week: "WEE",
  mth: "MON",
  mo: "MON",
  month: "MON",
  yr: "ANN",
  year: "ANN",
  kg: "KGM",
  kilogram: "KGM",
  g: "GRM",
  gram: "GRM",
  t: "TNE",
  tonne: "TNE",
  l: "LTR",
  lt: "LTR",
  ltr: "LTR",
  litre: "LTR",
  liter: "LTR",
  ml: "MLT",
  m: "MTR",
  metre: "MTR",
  meter: "MTR",
  km: "KMT",
  m2: "MTK",
  sqm: "MTK",
  "m²": "MTK",
  m3: "MTQ",
  "m³": "MTQ",
  kwh: "KWH",
  set: "SET",
  pair: "PR",
  dozen: "DZN",
  doz: "DZN",
  "lump sum": "LS",
  box: "XBX",
  carton: "XCT",
  ctn: "XCT",
  pack: "XPK",
  pkt: "XPK",
  package: "XPK",
  pallet: "XPX",
  bag: "XBG",
  roll: "XRO",
};

/**
 * Map a unit as printed to a Rec 20/21 code: case-insensitive and
 * plural-tolerant ("Hrs", "hours" → "HUR"). A Rec 20 code itself is returned
 * as is. `undefined` when the unit isn't known.
 */
export function unitCodeFor(printed: string): string | undefined {
  const text = printed.trim().replace(/\.$/, "");
  if (REC20.has(text)) return text;
  const lower = text.toLowerCase();
  const candidates = [lower, lower.replace(/s$/, ""), lower.replace(/es$/, "")];
  for (const candidate of candidates) {
    const code = UNIT_ALIASES[candidate];
    if (code !== undefined) return code;
  }
  return undefined;
}

/** The readable label for a unit code: from {@link UNIT_LABELS}, else the code. */
export function unitLabel(code: string): string {
  return UNIT_LABELS[code] ?? code;
}

/** Every code list in this module. */
export const CODE_LISTS: readonly CodeList[] = [
  UNCL1001,
  UNCL5305,
  ISO4217,
  EAS,
  UNCL4461,
  UNCL5189,
  UNCL7161,
  REC20,
];
