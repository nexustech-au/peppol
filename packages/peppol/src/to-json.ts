/**
 * UBL → Bookkee JSON, receive-tolerant.
 *
 */
import {
  isValidAbn,
  isValidNzGstNumber,
  normaliseAbn,
  parseGstBranchNumber,
} from "@nexustech/au-business";
import { checkArithmetic, lineNetHolds, lineNetOf } from "./arithmetic";
import { decodeBase64, sha256Hex } from "./bytes";
import {
  SELF_BILLED_TYPE_CODES,
  TAX_RATE_BY_CATEGORY,
  type TaxCategoryCode,
  unitLabel,
} from "./codelists";
import {
  add,
  compare,
  type Decimal,
  format,
  isDecimalString,
  parseDecimal,
  round,
  sum,
  ZERO,
} from "./decimal";

const TEN: Decimal = { units: 10n, scale: 0 };

import {
  type Address,
  type AllowanceCharge,
  type Attachment,
  type BaseQuantity,
  BOOKKEE_SCHEMA,
  BOOKKEE_VERSION,
  type BookkeeDocument,
  type Contact,
  type Delivery,
  type DocumentType,
  type Line,
  type Party,
  type PartyIdentifier,
  type PaymentAccount,
  type PaymentMeans,
  type PeppolExtension,
  type Period,
  type References,
  type SchemedId,
  type Tax,
  type TaxBreakdown,
  type Totals,
  type UnmappedFragment,
} from "./document";
import { PeppolXmlError } from "./errors";
import { type ConversionReport, newReport } from "./report";
import { bookkeeScheme } from "./schemes";
import { CUSTOMIZATION_ID, type Target } from "./targets";
import { parseXml, type XmlLimits } from "./xml/parse";
import { NS, stepName, textOf, type XmlElement } from "./xml/tree";
import { canonicalXml, escapeAttribute } from "./xml/write";

/** Options for {@link toJson}. */
export interface ToJsonOptions extends XmlLimits {
  /** The PINT A-NZ version the caller received the document under, for the report. */
  target?: Target;
  /** The Bookkee document id to write (`id`). The converter invents none. */
  id?: string;
  /**
   * The document currencies accepted, such as `["AUD"]`. When given, a
   * document whose stated currency (`DocumentCurrencyCode`) is not listed is
   * refused with `CURRENCY_NOT_ACCEPTED`. Unset accepts any currency.
   */
  currencies?: readonly string[];
}

/** A file embedded in the UBL (`AdditionalDocumentReference/Attachment`). */
export interface EmbeddedFile {
  sha256: string;
  media_type: string;
  name?: string;
  bytes: Uint8Array;
}

/** What {@link toJson} returns. */
export interface ToJsonResult {
  document: BookkeeDocument;
  report: ConversionReport;
  /** The embedded files, decoded, for the caller to store. `document.attachments` refers to them by hash. */
  files: EmbeddedFile[];
}

type Step = { ns: string; local: string };
const cbc = (local: string): Step => ({ ns: NS.cbc, local });
const cac = (local: string): Step => ({ ns: NS.cac, local });

/** Walks the tree, remembering which elements and attributes were mapped. */
class Reader {
  readonly parents = new Map<XmlElement, XmlElement>();
  readonly consumed = new Set<XmlElement>();
  readonly consumedAttrs = new Map<XmlElement, Set<string>>();
  mapped = 0;
  readonly root: XmlElement;

  constructor(root: XmlElement) {
    this.root = root;
    const walk = (el: XmlElement) => {
      for (const child of el.children) {
        if (child.kind === "element") {
          this.parents.set(child, el);
          walk(child);
        }
      }
    };
    walk(root);
    this.consumed.add(root);
  }

  all(parent: XmlElement | undefined, step: Step): XmlElement[] {
    if (parent === undefined) return [];
    return parent.children.filter(
      (c): c is XmlElement => c.kind === "element" && c.ns === step.ns && c.local === step.local,
    );
  }

  one(parent: XmlElement | undefined, step: Step): XmlElement | undefined {
    return this.all(parent, step)[0];
  }

  /** Mark an element (and its ancestors) as mapped. */
  consume(el: XmlElement): void {
    let node: XmlElement | undefined = el;
    while (node !== undefined && !this.consumed.has(node)) {
      this.consumed.add(node);
      node = this.parents.get(node);
    }
  }

  /** The trimmed text of a leaf, marking it mapped; `undefined` when absent or empty. */
  value(el: XmlElement | undefined): string | undefined {
    if (el === undefined) return undefined;
    if (el.children.some((c) => c.kind === "element")) return undefined;
    const text = textOf(el).trim();
    if (text === "") return undefined;
    this.consume(el);
    this.mapped++;
    return text;
  }

  get(parent: XmlElement | undefined, ...path: Step[]): string | undefined {
    let el = parent;
    for (const step of path) el = this.one(el, step);
    return this.value(el === parent ? undefined : el);
  }

  attr(el: XmlElement | undefined, local: string): string | undefined {
    if (el === undefined) return undefined;
    const value = el.attrs.find((a) => a.ns === "" && a.local === local)?.value;
    if (value === undefined) return undefined;
    this.useAttr(el, local);
    return value;
  }

  peekAttr(el: XmlElement | undefined, local: string): string | undefined {
    return el?.attrs.find((a) => a.ns === "" && a.local === local)?.value;
  }

  useAttr(el: XmlElement, local: string): void {
    const set = this.consumedAttrs.get(el) ?? new Set<string>();
    set.add(local);
    this.consumedAttrs.set(el, set);
  }
}

/** Put keys in a fixed order and drop undefined values and empty arrays and objects. */
function tidy<T extends object>(value: T): T | undefined {
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value)) {
    if (v === undefined) continue;
    if (Array.isArray(v) && v.length === 0) continue;
    out[key] = v;
  }
  return Object.keys(out).length === 0 ? undefined : (out as T);
}

function accountScheme(branch: string | undefined, id: string): string | undefined {
  if (branch !== undefined && /^\d{3}-?\d{3}$/.test(branch)) return "AU:BSB";
  if (branch?.startsWith("NPP-")) return "AU:PAYID";
  if (/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(id.replace(/\s/g, ""))) return "IBAN";
  if (/^\d{2}-?\d{4}-?\d{7}-?\d{2,3}$/.test(id)) return "NZ:BANK";
  return undefined;
}

/**
 * Convert a PINT A-NZ UBL invoice or credit note to a Bookkee JSON document.
 *
 * Always converts when the XML parses and the root is `Invoice` or
 * `CreditNote`, whatever the rules say. Values are copied as printed
 * (trimmed), but an amount that isn't a plain decimal is written plainly
 * (`W_AMOUNT_FORM`). Nothing is recomputed; when the document's own totals
 * don't add up, even within PINT's tolerance, the report says so
 * (`W_ARITH_TOTAL`). UBL with no Bookkee field is
 * kept under `ext."org.peppol".unmapped`, so {@link toUbl} can write it back.
 *
 * Pure: no I/O, no clock, no network. Throws {@link PeppolXmlError} when the
 * input is not well-formed, has a DOCTYPE, breaks a limit, or is not an
 * invoice or credit note, or (with the `currencies` option) when its
 * stated currency is not one accepted.
 */
export function toJson(xml: string | Uint8Array, options: ToJsonOptions = {}): ToJsonResult {
  const root = parseXml(xml, options);
  const isInvoice = root.ns === NS.invoice && root.local === "Invoice";
  const isCreditNote = root.ns === NS.creditNote && root.local === "CreditNote";
  if (!isInvoice && !isCreditNote) {
    throw new PeppolXmlError(
      "NOT_INVOICE_OR_CREDIT_NOTE",
      `The root element is ${root.local}, not a UBL 2.1 Invoice or CreditNote`,
    );
  }

  const r = new Reader(root);
  const report = newReport("ubl_to_bookkee", options.target ?? null);
  const warn = (code: string, detail: string, pointer?: string, rule?: string) =>
    report.warnings.push({
      code,
      ...(rule === undefined ? {} : { rule }),
      detail,
      ...(pointer === undefined ? {} : { pointer }),
    });

  const ext: PeppolExtension = {};
  ext.customizationId = r.get(root, cbc("CustomizationID"));
  ext.profileId = r.get(root, cbc("ProfileID"));
  const number = r.get(root, cbc("ID"));
  const issueDate = r.get(root, cbc("IssueDate"));
  let dueDate = isInvoice ? r.get(root, cbc("DueDate")) : undefined;
  const typeCode = r.get(root, cbc(isInvoice ? "InvoiceTypeCode" : "CreditNoteTypeCode"));
  let type: DocumentType = "other";
  if (isInvoice && typeCode === "380") type = "invoice";
  else if (isInvoice && typeCode === "383") type = "debit_note";
  else if (isCreditNote && typeCode === "381") type = "credit_note";
  else if (typeCode !== undefined) ext.typeCode = typeCode;

  if (
    (typeCode !== undefined && SELF_BILLED_TYPE_CODES.has(typeCode)) ||
    /selfbilling/i.test(ext.customizationId ?? "")
  ) {
    ext.selfBilling = true;
    warn("W_SELF_BILLING", "Self-billed document: received for review only");
  } else if (
    ext.customizationId !== undefined &&
    !ext.customizationId.startsWith(CUSTOMIZATION_ID)
  ) {
    warn("W_CUSTOMIZATION", `CustomizationID ${ext.customizationId} is not PINT A-NZ billing`);
  }

  const notes = r
    .all(root, cbc("Note"))
    .map((n) => r.value(n))
    .filter((n) => n !== undefined);
  const currency = r.get(root, cbc("DocumentCurrencyCode"));
  if (
    options.currencies !== undefined &&
    currency !== undefined &&
    !options.currencies.includes(currency)
  ) {
    throw new PeppolXmlError(
      "CURRENCY_NOT_ACCEPTED",
      `The document currency is ${currency}, not one of ${options.currencies.join(", ") || "none"}`,
    );
  }

  // Amounts: a currencyID equal to the document currency is mapped; another is kept.
  // A valid xs:decimal that isn't a plain decimal ("+110.00", "110.") is written plainly.
  const reformatted: { el: XmlElement; printed: string; value: string }[] = [];
  const money = (parent: XmlElement | undefined, step: Step): string | undefined => {
    const el = r.one(parent, step);
    const printed = r.value(el);
    if (printed === undefined || el === undefined) return printed;
    const cur = r.peekAttr(el, "currencyID");
    if (cur === undefined || cur === currency) r.useAttr(el, "currencyID");
    if (isDecimalString(printed)) return printed;
    const parsed = parseDecimal(printed);
    if (parsed === null) return printed;
    const value = format(parsed);
    reformatted.push({ el, printed, value });
    return value;
  };

  // References
  const references: References = {};
  let buyerReference = r.get(root, cbc("BuyerReference"));
  if (buyerReference === "n/a") {
    buyerReference = undefined;
    warn(
      "W_PLACEHOLDER_BUYER_REFERENCE",
      'The buyer reference (ibt-010) is "n/a", a placeholder: read as absent',
      "/references/buyer_reference",
    );
  }
  const order = r.one(root, cac("OrderReference"));
  references.purchase_order = r.get(order, cbc("ID"));
  references.sales_order = r.get(order, cbc("SalesOrderID"));
  references.buyer_reference = buyerReference;
  references.contract = r.get(root, cac("ContractDocumentReference"), cbc("ID"));
  if (isInvoice) references.project = r.get(root, cac("ProjectReference"), cbc("ID"));
  else {
    const project = r
      .all(root, cac("AdditionalDocumentReference"))
      .find((adr) => textOf(r.one(adr, cbc("DocumentTypeCode")) ?? adr).trim() === "50");
    if (project !== undefined && textOf(r.one(project, cbc("ID")) ?? project).trim() !== "") {
      references.project = r.get(project, cbc("ID"));
      r.get(project, cbc("DocumentTypeCode"));
    }
  }
  references.despatch = r.get(root, cac("DespatchDocumentReference"), cbc("ID"));
  references.receipt = r.get(root, cac("ReceiptDocumentReference"), cbc("ID"));
  references.tender = r.get(root, cac("OriginatorDocumentReference"), cbc("ID"));

  const period = periodOf(r, r.one(root, cac("InvoicePeriod")));

  const preceding = r.all(root, cac("BillingReference")).flatMap((br) => {
    const ref = r.one(br, cac("InvoiceDocumentReference"));
    const entry = tidy({ number: r.get(ref, cbc("ID")), issue_date: r.get(ref, cbc("IssueDate")) });
    return entry === undefined ? [] : [entry];
  });

  // Embedded files: kept in UBL form (unmapped) and listed as attachments.
  const files: EmbeddedFile[] = [];
  for (const adr of r.all(root, cac("AdditionalDocumentReference"))) {
    const object = r.one(r.one(adr, cac("Attachment")), cbc("EmbeddedDocumentBinaryObject"));
    if (object === undefined) continue;
    const bytes = decodeBase64(textOf(object));
    if (bytes === null) {
      warn(
        "W_ATTACHMENT_NOT_BASE64",
        "An embedded attachment is not valid base64; kept as printed",
      );
      continue;
    }
    const mediaType = r.peekAttr(object, "mimeCode") ?? "application/octet-stream";
    const name = r.peekAttr(object, "filename");
    files.push({
      sha256: sha256Hex(bytes),
      media_type: mediaType,
      ...(name === undefined ? {} : { name }),
      bytes,
    });
  }
  const pdfs = files.filter((f) => f.media_type === "application/pdf").length;
  const attachments: Attachment[] = files.map((f) => ({
    role: f.media_type === "application/pdf" && pdfs === 1 ? "source" : "supporting",
    media_type: f.media_type,
    sha256: f.sha256,
    ...(f.name === undefined ? {} : { name: f.name }),
  }));

  // Seller identifiers printed with no scheme: kept as received (unmapped), warned once paths are final.
  const unschemed: XmlElement[] = [];
  const supplier = partyOf(
    r,
    r.one(r.one(root, cac("AccountingSupplierParty")), cac("Party")),
    "supplier",
    unschemed,
  );
  const buyer = partyOf(
    r,
    r.one(r.one(root, cac("AccountingCustomerParty")), cac("Party")),
    "buyer",
    unschemed,
  );
  const sellerAssigned = buyer?.identifiers?.find((id) => id.scheme === "seller_assigned");
  references.customer_account = sellerAssigned?.value;

  const delivery = deliveryOf(r, r.one(root, cac("Delivery")));

  // Payment
  let reference: string | undefined;
  const means: PaymentMeans[] = [];
  r.all(root, cac("PaymentMeans")).forEach((pm, index) => {
    const codeEl = r.one(pm, cbc("PaymentMeansCode"));
    const code = r.value(codeEl);
    if (code === undefined) return;
    if (isCreditNote && index === 0) dueDate = r.get(pm, cbc("PaymentDueDate"));
    const account = r.one(pm, cac("PayeeFinancialAccount"));
    const accountIdEl = r.one(account, cbc("ID"));
    const paymentIdEl = r.one(pm, cbc("PaymentID"));
    const paymentId = textOf(paymentIdEl ?? pm).trim();
    // BPAY (A-NZ Guidance Note 02): code 30, the biller code as the account, branch BPAY, the CRN as PaymentID.
    const branchEl = r.one(r.one(account, cac("FinancialInstitutionBranch")), cbc("ID"));
    if (
      code === "30" &&
      branchEl !== undefined &&
      textOf(branchEl).trim() === "BPAY" &&
      accountIdEl !== undefined &&
      paymentIdEl !== undefined &&
      paymentId !== "" &&
      r.one(account, cbc("Name")) === undefined
    ) {
      r.value(branchEl);
      const billerCode = r.value(accountIdEl) as string;
      const crn = r.value(paymentIdEl) as string;
      means.push({ code: "BPAY", bpay: { biller_code: billerCode, crn } });
      return;
    }
    if (paymentIdEl !== undefined && paymentId !== "") {
      if (reference === undefined || reference === paymentId) reference = r.value(paymentIdEl);
      else
        warn(
          "W_PAYMENT_ID_VARIES",
          "Payment means quote different payment references; the first is mapped",
        );
    }
    const id = r.value(accountIdEl);
    const entry: PaymentMeans = { code };
    if (id !== undefined) {
      const branch = r.get(account, cac("FinancialInstitutionBranch"), cbc("ID"));
      const name = r.get(account, cbc("Name"));
      const scheme = accountScheme(branch, id);
      entry.account = tidy<PaymentAccount>({ scheme, branch, id, name }) as PaymentAccount;
    }
    means.push(entry);
  });
  let terms = r.get(r.one(root, cac("PaymentTerms")), cbc("Note"));
  if (terms === "n/a") {
    terms = undefined;
    warn(
      "W_PLACEHOLDER_PAYMENT_TERMS",
      'The payment terms (ibt-020) are "n/a", a placeholder: read as absent',
      "/payment/terms",
    );
  }
  const payment = tidy({
    terms,
    reference,
    means,
  });

  const allowancesCharges = r
    .all(root, cac("AllowanceCharge"))
    .map((el) => allowanceChargeOf(r, el, money, true, warn));

  // Tax total: the GST one is mapped, wherever it sits: the first with a GST breakdown,
  // else the first in the document currency (one with no breakdown first). Others are kept.
  // A subtotal of another tax (WET, LCT, or a category PINT A-NZ doesn't use) is kept
  // as received, out of the GST taxes, with a warning.
  const taxTotals = r.all(root, cac("TaxTotal"));
  const subtotals = (tt: XmlElement) => r.all(tt, cac("TaxSubtotal"));
  const inCurrency = taxTotals.filter((tt) => {
    const cur = r.peekAttr(r.one(tt, cbc("TaxAmount")), "currencyID");
    return cur === undefined || cur === currency;
  });
  const taxTotal =
    taxTotals.find((tt) => subtotals(tt).some(isGstSubtotal)) ??
    inCurrency.find((tt) => subtotals(tt).length === 0) ??
    inCurrency[0];
  // With no GST breakdown printed at all, the mapped total's subtotals are read as before
  // (each warned); other taxes are split out only from beside a GST breakdown.
  const splitOthers = taxTotal !== undefined && subtotals(taxTotal).some(isGstSubtotal);
  const otherTaxes: { el: XmlElement; amount: Decimal | undefined; inMapped: boolean }[] = [];
  for (const tt of taxTotals) {
    for (const st of subtotals(tt)) {
      if (isGstSubtotal(st) || (tt === taxTotal && !splitOthers)) continue;
      const amount = parseDecimal(textOf(r.one(st, cbc("TaxAmount")) ?? st)) ?? undefined;
      otherTaxes.push({ el: st, amount, inMapped: tt === taxTotal });
    }
  }
  const notGstRows: { el: XmlElement; index: number }[] = [];
  const taxes: TaxBreakdown[] = subtotals(taxTotal as XmlElement)
    .filter((st) => !splitOthers || isGstSubtotal(st))
    .map((st, index) => {
      if (!isGstSubtotal(st)) notGstRows.push({ el: st, index });
      const tax = taxOf(r, r.one(st, cac("TaxCategory")));
      const base = money(st, cbc("TaxableAmount"));
      const amount = money(st, cbc("TaxAmount"));
      return tidy({ ...tax, base, amount }) as TaxBreakdown;
    });

  const lmt = r.one(root, cac("LegalMonetaryTotal"));
  const totals = tidy<Totals>({
    lines: money(lmt, cbc("LineExtensionAmount")),
    allowances: money(lmt, cbc("AllowanceTotalAmount")),
    charges: money(lmt, cbc("ChargeTotalAmount")),
    net: money(lmt, cbc("TaxExclusiveAmount")),
    tax: money(taxTotal, cbc("TaxAmount")),
    rounding: money(lmt, cbc("PayableRoundingAmount")),
    total: money(lmt, cbc("TaxInclusiveAmount")),
    paid: money(lmt, cbc("PrepaidAmount")),
    due: money(lmt, cbc("PayableAmount")),
  });

  const lineStep = cac(isInvoice ? "InvoiceLine" : "CreditNoteLine");
  const quantityStep = cbc(isInvoice ? "InvoicedQuantity" : "CreditedQuantity");
  // A base quantity that isn't a decimal above zero (ibr-087) is kept as received, unmapped.
  const badBases: { el: XmlElement; index: number; printed: string }[] = [];
  // Each line's quantity unitCode as printed, whatever the quantity's text; null when there is no quantity element (ibr-088).
  const quantityUnits: (string | undefined | null)[] = [];
  const lines: Line[] = r.all(root, lineStep).map((el, index) => {
    const quantityEl = r.one(el, quantityStep);
    quantityUnits[index] = quantityEl === undefined ? null : r.peekAttr(quantityEl, "unitCode");
    const quantity = r.value(quantityEl);
    const unitCode = quantity === undefined ? undefined : r.attr(quantityEl, "unitCode");
    const price = r.one(el, cac("Price"));
    let baseEl = r.one(price, cbc("BaseQuantity"));
    const basePrinted = baseEl === undefined ? "" : textOf(baseEl).trim();
    const baseParsed = parseDecimal(basePrinted);
    if (
      baseEl !== undefined &&
      basePrinted !== "" &&
      (baseParsed === null || baseParsed.units <= 0n)
    ) {
      badBases.push({ el: baseEl, index, printed: basePrinted });
      baseEl = undefined;
    }
    const baseQuantity = r.value(baseEl);
    const item = r.one(el, cac("Item"));
    const standard = r.one(r.one(item, cac("StandardItemIdentification")), cbc("ID"));
    const standardValue = r.value(standard);
    const standardScheme = standardValue === undefined ? undefined : r.attr(standard, "schemeID");
    return tidy<Line>({
      id: r.get(el, cbc("ID")),
      description: r.get(item, cbc("Description")),
      item: tidy({
        name: r.get(item, cbc("Name")),
        seller_id: r.get(item, cac("SellersItemIdentification"), cbc("ID")),
        buyer_id: r.get(item, cac("BuyersItemIdentification"), cbc("ID")),
        standard_id:
          standardValue === undefined
            ? undefined
            : (tidy({ scheme: standardScheme, value: standardValue }) as SchemedId),
        origin_country: r.get(item, cac("OriginCountry"), cbc("IdentificationCode")),
      }),
      order_line_ref: r.get(el, cac("OrderLineReference"), cbc("LineID")),
      quantity,
      unit: unitCode === undefined ? undefined : unitLabel(unitCode),
      unit_code: unitCode,
      unit_price: money(price, cbc("PriceAmount")),
      base_quantity:
        baseQuantity === undefined
          ? undefined
          : (tidy<BaseQuantity>({
              value: baseQuantity,
              unit: r.attr(baseEl, "unitCode"),
            }) as BaseQuantity),
      allowances_charges: r
        .all(el, cac("AllowanceCharge"))
        .map((ac) => allowanceChargeOf(r, ac, money, false, warn)),
      tax: taxOf(r, r.one(item, cac("ClassifiedTaxCategory"))),
      net: money(el, cbc("LineExtensionAmount")),
      period: periodOf(r, r.one(el, cac("InvoicePeriod"))),
    }) as Line;
  });

  // A line's or document allowance's or charge's tax in another scheme (WET, LCT): warned.
  const notGstTax = (tax: Tax | undefined, pointer: string, what: string, rule: string) => {
    if (tax?.category !== undefined && tax.category.trim().toUpperCase() !== "GST")
      warn(
        "W_TAX_NOT_GST",
        `${what} is in ${tax?.category}, not GST: PINT A-NZ invoices carry GST only`,
        `${pointer}/tax/category`,
        rule,
      );
  };
  lines.forEach((line, i) => {
    notGstTax(line.tax, `/lines/${i}`, `Line ${i + 1}'s tax`, "aligned-ibrp-050-aunz");
  });
  allowancesCharges.forEach((ac, j) => {
    notGstTax(
      ac.tax,
      `/allowances_charges/${j}`,
      `Document ${ac.kind} ${j + 1}'s tax`,
      ac.kind === "charge" ? "aligned-ibrp-037-aunz" : "aligned-ibrp-032-aunz",
    );
  });

  const sellerCountry = supplier?.address?.country;
  for (const [index, line] of lines.entries()) {
    if (line.tax?.rate === "standard" && sellerCountry === "AU") {
      const percent = parseDecimal(line.tax.percent ?? "");
      if (percent !== null && compare(percent, TEN) !== 0) {
        warn(
          "W_GST_RATE",
          `Standard-rated line at ${line.tax.percent}% from an Australian seller`,
          `/lines/${index}/tax/percent`,
        );
      }
    }
    const quantityUnit = quantityUnits[index];
    // toJson writes only the object form.
    const baseUnit = (line.base_quantity as BaseQuantity | undefined)?.unit;
    if (baseUnit !== undefined && quantityUnit !== null && baseUnit !== quantityUnit) {
      warn(
        "W_BASE_QUANTITY",
        `[ibr-088] The base quantity's unit ${baseUnit} is not the quantity's unit ${quantityUnit ?? "(none given)"}`,
        `/lines/${index}/base_quantity/unit`,
        "ibr-088",
      );
    }
    if (line.tax?.rate === "other") {
      warn(
        "W_TAX_CATEGORY",
        `Tax category ${line.tax.code} is not one PINT A-NZ uses`,
        `/lines/${index}/tax`,
      );
    }
  }

  const document = tidy<BookkeeDocument>({
    $schema: BOOKKEE_SCHEMA,
    bookkee: BOOKKEE_VERSION,
    id: options.id,
    type,
    currency,
    number,
    issue_date: issueDate,
    due_date: dueDate,
    period,
    supplier,
    buyer,
    references: tidy(references),
    delivery,
    lines,
    allowances_charges: allowancesCharges,
    taxes,
    totals,
    payment,
    preceding,
    notes,
    attachments,
  }) as BookkeeDocument;

  // Receive-tolerant arithmetic: warnings only.
  const nets = lines.map((l) =>
    l.net === undefined ? undefined : (parseDecimal(l.net) ?? undefined),
  );
  const linesTotal: Decimal | undefined =
    totals?.lines === undefined ? undefined : (parseDecimal(totals.lines) ?? undefined);
  lines.forEach((line, i) => {
    const net = nets[i];
    const [quantity, price] = [line.quantity, line.unit_price].map((v) =>
      v === undefined ? undefined : (parseDecimal(v) ?? undefined),
    );
    const baseValue = (line.base_quantity as BaseQuantity | undefined)?.value;
    const base = baseValue === undefined ? undefined : (parseDecimal(baseValue) ?? undefined);
    if (net === undefined || quantity === undefined || price === undefined) return;
    // A kept (invalid) base quantity: the formula can't be applied.
    if (badBases.some((b) => b.index === i)) return;
    const terms = {
      net,
      quantity,
      price,
      baseQuantity: base,
      allowances: line.allowances_charges,
    };
    if (!lineNetHolds(terms)) {
      report.warnings.push({
        code: "W_ARITH_LINE",
        rule: "aligned-ibrp-053",
        detail: `[aligned-ibrp-053] /lines/${i}/net is ${line.net}; the formula gives ${format(round(lineNetOf(terms), 2))}`,
        pointer: `/lines/${i}/net`,
      });
    }
  });
  // Any gap in a total is reported; a gap within PINT's 0.02 slack says so, as the rule still holds.
  // The printed tax total may include the other taxes kept beside the GST breakdown:
  // ibr-co-14 holds when it is the GST rows plus them. Other taxes in a tax total of
  // their own may be in the document total: ibr-co-15 holds when it is net + tax + them.
  const otherInTotal = otherTaxes.filter((t) => t.inMapped).map((t) => t.amount);
  const otherSum = otherInTotal.every((d) => d !== undefined) ? sum(otherInTotal) : undefined;
  const taxRows = taxes.map((t) => (t.amount === undefined ? undefined : parseDecimal(t.amount)));
  const printedTax = totals?.tax === undefined ? null : parseDecimal(totals.tax);
  const taxHoldsWithOthers =
    otherInTotal.length > 0 &&
    otherSum !== undefined &&
    printedTax !== null &&
    taxRows.every((d) => d !== undefined && d !== null) &&
    compare(printedTax, add(sum(taxRows as Decimal[]), otherSum)) === 0;
  const otherOutside = otherTaxes.filter((t) => !t.inMapped).map((t) => t.amount);
  const [printedNet, printedTotal] = [totals?.net, totals?.total].map((v) =>
    v === undefined ? null : parseDecimal(v),
  );
  const totalHoldsWithOthers =
    otherOutside.length > 0 &&
    otherOutside.every((d) => d !== undefined) &&
    printedNet !== null &&
    printedNet !== undefined &&
    printedTax !== null &&
    printedTotal !== null &&
    printedTotal !== undefined &&
    compare(printedTotal, add(add(printedNet, printedTax), sum(otherOutside as Decimal[]))) === 0;
  const failures = checkArithmetic(document, nets, linesTotal);
  for (const failure of checkArithmetic(document, nets, linesTotal, ZERO)) {
    if (failure.rule === "ibr-co-14" && taxHoldsWithOthers) continue;
    if (failure.rule === "ibr-co-15" && totalHoldsWithOthers) continue;
    const tolerated = !failures.some(
      (f) => f.rule === failure.rule && f.pointers[0] === failure.pointers[0],
    );
    report.warnings.push({
      code: "W_ARITH_TOTAL",
      rule: failure.rule,
      detail: `[${failure.rule}] ${failure.message}${tolerated ? " (within the rule's 0.02 tolerance)" : ""}`,
      pointer: failure.pointers[0] as string,
    });
  }

  const describe = (el: XmlElement) => {
    const category = r.one(el, cac("TaxCategory"));
    const scheme = textOf(r.one(r.one(category, cac("TaxScheme")), cbc("ID")) ?? el).trim();
    const code = textOf(r.one(category, cbc("ID")) ?? el).trim();
    const amount = textOf(r.one(el, cbc("TaxAmount")) ?? el).trim();
    return {
      // aligned-ibrp-047-aunz: each tax breakdown's scheme is GST.
      ...(scheme !== "" && scheme.toUpperCase() !== "GST" ? { rule: "aligned-ibrp-047-aunz" } : {}),
      what: `A ${scheme || "tax"} subtotal${code === "" ? "" : ` in category ${code}`}${amount === "" ? "" : ` of ${amount}`} is not GST`,
    };
  };
  for (const { el, index } of notGstRows) {
    const { what, ...rule } = describe(el);
    report.warnings.push({
      code: "W_TAX_NOT_GST",
      ...rule,
      detail: `${what}: no GST breakdown is printed, so it is read as the tax breakdown`,
      pointer: `/taxes/${index}`,
    });
  }
  for (const { el } of otherTaxes) {
    const { what, ...rule } = describe(el);
    report.warnings.push({
      code: "W_TAX_NOT_GST",
      ...rule,
      detail: `${what}: kept as received, out of the GST taxes`,
      pointer: "/taxes",
      path: pathOf(r, el),
    });
  }

  for (const { el, index, printed } of badBases) {
    report.warnings.push({
      code: "W_BASE_QUANTITY",
      rule: "ibr-087",
      detail: `[ibr-087] The base quantity "${printed}" is not a decimal above zero: kept as received`,
      pointer: `/lines/${index}`,
      path: pathOf(r, el),
    });
  }

  for (const { el, printed, value } of reformatted) {
    report.warnings.push({
      code: "W_AMOUNT_FORM",
      detail: `The amount "${printed}" is not a plain decimal: written as ${value}`,
      path: pathOf(r, el),
    });
  }

  for (const el of unschemed) {
    report.warnings.push({
      code: "W_ID_NO_SCHEME",
      detail: "A seller identifier has no schemeID: kept as received, not as an identifier",
      pointer: "/supplier/identifiers",
      path: pathOf(r, el),
    });
  }

  const unmapped = collectUnmapped(r);
  if (unmapped.length > 0) ext.unmapped = unmapped;
  const peppol = tidy(ext);
  if (peppol !== undefined) document.ext = { "org.peppol": peppol };
  report.mapped = r.mapped;
  report.preserved_unmapped = unmapped.length;
  return { document, report, files };
}

/** The GST categories PINT A-NZ uses. */
const GST_CATEGORIES = new Set(["S", "Z", "E", "G", "O"]);

/** A subtotal of GST: scheme GST (or none printed) and a category PINT A-NZ uses (or none). */
function isGstSubtotal(st: XmlElement): boolean {
  const child = (el: XmlElement | undefined, ns: string, local: string) =>
    el?.children.find(
      (c): c is XmlElement => c.kind === "element" && c.ns === ns && c.local === local,
    );
  const category = child(st, NS.cac, "TaxCategory");
  const scheme = child(child(category, NS.cac, "TaxScheme"), NS.cbc, "ID");
  const code = child(category, NS.cbc, "ID");
  const schemeText = scheme === undefined ? "" : textOf(scheme).trim();
  const codeText = code === undefined ? "" : textOf(code).trim();
  return (
    (schemeText === "" || schemeText.toUpperCase() === "GST") &&
    (codeText === "" || GST_CATEGORIES.has(codeText))
  );
}

function periodOf(r: Reader, el: XmlElement | undefined): Period | undefined {
  return tidy({ start: r.get(el, cbc("StartDate")), end: r.get(el, cbc("EndDate")) });
}

/**
 * A party's GST id: an ABN with a GST branch number (14 digits, spaced or
 * not) is split; a seller's valid ABN is written as its 11 digits.
 */
function taxIdOf(
  value: string,
  country: string | undefined,
  role: "supplier" | "buyer",
): { taxId: SchemedId; branch?: string } {
  const branch = parseGstBranchNumber(value);
  if (branch !== null)
    return { taxId: { scheme: "AU:ABN", value: branch.abn }, branch: branch.branch };
  if (isValidAbn(value)) {
    const abn = role === "supplier" ? (normaliseAbn(value) ?? value) : value;
    return { taxId: { scheme: "AU:ABN", value: abn } };
  }
  if (isValidNzGstNumber(value)) return { taxId: { scheme: "NZ:GST", value } };
  const scheme = country === "AU" ? "AU:ABN" : country === "NZ" ? "NZ:GST" : "TAX";
  return { taxId: { scheme, value } };
}

function addressOf(r: Reader, el: XmlElement | undefined): Address | undefined {
  if (el === undefined) return undefined;
  const lines: string[] = [];
  const street = r.get(el, cbc("StreetName"));
  if (street !== undefined) {
    lines.push(street);
    const additional = r.get(el, cbc("AdditionalStreetName"));
    if (additional !== undefined) {
      lines.push(additional);
      const line = r.get(el, cac("AddressLine"), cbc("Line"));
      if (line !== undefined) lines.push(line);
    }
  }
  return tidy({
    lines,
    locality: r.get(el, cbc("CityName")),
    region: r.get(el, cbc("CountrySubentity")),
    postcode: r.get(el, cbc("PostalZone")),
    country: r.get(el, cac("Country"), cbc("IdentificationCode")),
  });
}

function partyOf(
  r: Reader,
  el: XmlElement | undefined,
  role: "supplier" | "buyer",
  unschemed: XmlElement[],
): Party | undefined {
  if (el === undefined) return undefined;
  const endpointEl = r.one(el, cbc("EndpointID"));
  const endpointValue = r.value(endpointEl);
  const endpointScheme = endpointValue === undefined ? undefined : r.attr(endpointEl, "schemeID");
  const identifiers: PartyIdentifier[] = [];
  for (const pi of r.all(el, cac("PartyIdentification"))) {
    const idEl = r.one(pi, cbc("ID"));
    // No scheme (or a blank one): a buyer's id is the seller-assigned one (ibt-046);
    // a seller's is kept as received.
    const noScheme = (r.peekAttr(idEl, "schemeID") ?? "").trim() === "";
    if (role === "supplier" && idEl !== undefined && noScheme) {
      if (textOf(idEl).trim() !== "") unschemed.push(pi);
      continue;
    }
    const value = r.value(idEl);
    if (value === undefined) continue;
    identifiers.push(
      noScheme
        ? { scheme: "seller_assigned", value }
        : { scheme: bookkeeScheme(r.attr(idEl, "schemeID") as string, value), value },
    );
  }
  const address = addressOf(r, r.one(el, cac("PostalAddress")));

  let taxId: SchemedId | undefined;
  let branch: string | undefined;
  const pts = r.one(el, cac("PartyTaxScheme"));
  const schemeId = textOf(r.one(r.one(pts, cac("TaxScheme")), cbc("ID")) ?? el).trim();
  const companyText = textOf(r.one(pts, cbc("CompanyID")) ?? el).trim();
  if (pts !== undefined && schemeId.toUpperCase() === "GST" && companyText !== "") {
    const company = r.get(pts, cbc("CompanyID")) as string;
    r.get(pts, cac("TaxScheme"), cbc("ID"));
    ({ taxId, branch } = taxIdOf(company, address?.country, role));
  }

  const legal = r.one(el, cac("PartyLegalEntity"));
  const name = r.get(legal, cbc("RegistrationName"));
  const legalIdEl = r.one(legal, cbc("CompanyID"));
  const legalId = r.value(legalIdEl);
  if (legalId !== undefined) {
    const scheme = r.attr(legalIdEl, "schemeID");
    identifiers.push(
      scheme === undefined
        ? { value: legalId, legal: true }
        : { scheme: bookkeeScheme(scheme, legalId), value: legalId, legal: true },
    );
  }
  if (branch !== undefined) identifiers.push({ scheme: "AU:GST_BRANCH", value: branch });

  const contactEl = r.one(el, cac("Contact"));
  const contact = tidy<Contact>({
    name: r.get(contactEl, cbc("Name")),
    phone: r.get(contactEl, cbc("Telephone")),
    email: r.get(contactEl, cbc("ElectronicMail")),
  });

  return tidy<Party>({
    name,
    tax_id: taxId,
    identifiers,
    endpoint:
      endpointValue === undefined
        ? undefined
        : (tidy({ scheme: endpointScheme, value: endpointValue }) as SchemedId),
    address,
    contact,
  });
}

function deliveryOf(r: Reader, el: XmlElement | undefined): Delivery | undefined {
  if (el === undefined) return undefined;
  const location = r.one(el, cac("DeliveryLocation"));
  const idEl = r.one(location, cbc("ID"));
  const idValue = r.value(idEl);
  const idScheme = idValue === undefined ? undefined : r.attr(idEl, "schemeID");
  return tidy<Delivery>({
    date: r.get(el, cbc("ActualDeliveryDate")),
    location: tidy({
      id:
        idValue === undefined
          ? undefined
          : (tidy({
              scheme: idScheme === undefined ? undefined : bookkeeScheme(idScheme, idValue),
              value: idValue,
            }) as SchemedId),
      address: addressOf(r, r.one(location, cac("Address"))),
    }),
    party_name: r.get(el, cac("DeliveryParty"), cac("PartyName"), cbc("Name")),
  });
}

function taxOf(r: Reader, el: XmlElement | undefined): Tax | undefined {
  if (el === undefined) return undefined;
  const code = r.get(el, cbc("ID"));
  const percent = r.get(el, cbc("Percent"));
  const category = r.get(el, cac("TaxScheme"), cbc("ID")) ?? "GST";
  if (code === undefined) return tidy({ category, percent }) as Tax | undefined;
  const rate = TAX_RATE_BY_CATEGORY[code as TaxCategoryCode];
  return tidy<Tax>({
    category,
    rate: rate ?? "other",
    code: rate === undefined ? code : undefined,
    percent,
  });
}

function allowanceChargeOf(
  r: Reader,
  el: XmlElement,
  money: (parent: XmlElement | undefined, step: Step) => string | undefined,
  documentLevel: boolean,
  warn: (code: string, detail: string) => void,
): AllowanceCharge {
  const indicator = r.get(el, cbc("ChargeIndicator"));
  if (indicator !== "true" && indicator !== "false") {
    warn(
      "W_CHARGE_INDICATOR",
      `ChargeIndicator "${indicator ?? ""}" is not true or false; read as an allowance`,
    );
  }
  return tidy<AllowanceCharge>({
    kind: indicator === "true" ? "charge" : "allowance",
    reason: r.get(el, cbc("AllowanceChargeReason")),
    reason_code: r.get(el, cbc("AllowanceChargeReasonCode")),
    amount: money(el, cbc("Amount")),
    base: money(el, cbc("BaseAmount")),
    percent: r.get(el, cbc("MultiplierFactorNumeric")),
    tax: documentLevel ? taxOf(r, r.one(el, cac("TaxCategory"))) : undefined,
  }) as AllowanceCharge;
}

/** Index of an element among its same-named siblings: mapped ones only when it was mapped. */
function stepOf(r: Reader, el: XmlElement, rootNs: string): string {
  const parent = r.parents.get(el) as XmlElement;
  const consumed = r.consumed.has(el);
  let index = 0;
  for (const sibling of parent.children) {
    if (sibling.kind !== "element" || sibling.ns !== el.ns || sibling.local !== el.local) continue;
    if (consumed && !r.consumed.has(sibling)) continue;
    index++;
    if (sibling === el) break;
  }
  return `${stepName(el, rootNs)}[${index}]`;
}

/** The path of an element, as {@link UnmappedFragment.path} and toUbl's `paths` use. */
function pathOf(r: Reader, el: XmlElement): string {
  const steps: string[] = [];
  let node: XmlElement | undefined = el;
  while (node !== undefined && node !== r.root) {
    steps.unshift(stepOf(r, node, r.root.ns));
    node = r.parents.get(node);
  }
  return `/${r.root.local}${steps.length === 0 ? "" : `/${steps.join("/")}`}`;
}

function collectUnmapped(r: Reader): UnmappedFragment[] {
  const out: UnmappedFragment[] = [];
  const walk = (el: XmlElement) => {
    const used = r.consumedAttrs.get(el);
    for (const a of el.attrs) {
      if (used?.has(a.local) && a.ns === "") continue;
      const name =
        a.ns === "" ? a.local : a.ns === NS.xml ? `xml:${a.local}` : `Q{${a.ns}}${a.local}`;
      out.push({ path: `${pathOf(r, el)}/@${name}`, xml: `${name}="${escapeAttribute(a.value)}"` });
    }
    for (const child of el.children) {
      if (child.kind !== "element") continue;
      if (r.consumed.has(child)) walk(child);
      else out.push({ path: pathOf(r, child), xml: canonicalXml(child) });
    }
  };
  walk(r.root);
  return out;
}
