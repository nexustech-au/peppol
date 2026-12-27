/**
 * UBL → Bookkee JSON, receive-tolerant.
 *
 */
import { isValidAbn, isValidNzGstNumber, parseGstBranchNumber } from "@nexustech/au-business";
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
  multiply,
  parseDecimal,
  plainDecimal,
  round,
  subtract,
  sum,
  ZERO,
} from "./decimal";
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
  type ItemTax,
  type Line,
  type LineAllowanceCharge,
  type Party,
  type PartyIdentifier,
  type PaymentAccount,
  type PaymentMeans,
  type PeppolExtension,
  type Period,
  type References,
  type SchemedId,
  type TaxBreakdown,
  type TaxCode,
  type Totals,
  type UnmappedFragment,
} from "./document";
import { PeppolXmlError } from "./errors";
import { categoryFailures } from "./kept-categories";
import { keptUnchecked, schemaFailures } from "./kept-fragments";
import { currencyDecimals, pintCodeLists } from "./pint-code-lists";
import { PUBLISHED_RULES } from "./published-rules";
import { type ConversionReport, type DerivedTerm, newReport } from "./report";
import { bookkeeScheme, identifierRule } from "./schemes";
import { CUSTOMIZATION_ID, isTarget, TARGETS, type Target } from "./targets";
import { parseXml, type XmlLimits } from "./xml/parse";
import { NS, stepName, textOf, type XmlElement } from "./xml/tree";
import { canonicalXml, escapeAttribute } from "./xml/write";

const TEN: Decimal = { units: 10n, scale: 0 };

/** Options for {@link toJson}. */
export interface ToJsonOptions extends XmlLimits {
  /**
   * The PINT A-NZ version the caller received the document under: recorded in the
   * report, and the version whose rules a warning follows where 1.1.3 and 1.1.4
   * differ. With none, a warning is given where either version's rule fires.
   */
  target?: Target;
  /** The Bookkee document id to write (`id`). The converter invents none. */
  id?: string;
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
  /**
   * An element's text, trimmed, and consumed; `undefined` for none or an element with
   * children. `xml` trims XML whitespace only (space, tab, CR, LF), as the schema does.
   */
  value(el: XmlElement | undefined, trim: "js" | "xml" = "js"): string | undefined {
    if (el === undefined) return undefined;
    if (el.children.some((c) => c.kind === "element")) return undefined;
    const text = trim === "xml" ? xmlTrim(textOf(el)) : textOf(el).trim();
    if (text === "") return undefined;
    this.consume(el);
    this.mapped++;
    return text;
  }

  /** {@link get} for a code or a decimal: outer XML whitespace trimmed, and nothing else. */
  code(parent: XmlElement | undefined, ...path: Step[]): string | undefined {
    let el = parent;
    for (const step of path) el = this.one(el, step);
    return this.value(el === parent ? undefined : el, "xml");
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
    // A scheme is a code: its XML whitespace is no part of it, as for codes.
    return local === "schemeID" ? xmlTrim(value) : value;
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
 * (trimmed); an amount with outer XML whitespace aside only, in any form
 * xs:decimal allows ("+110.00", "110."). Nothing is recomputed; when the document's own totals
 * don't add up exactly, the report says so (`W_ARITH_TOTAL`). Each tax
 * category and percent becomes a `tax_codes` entry the items and rows refer
 * to. UBL carries no item GST, so each item's `tax.amount` is derived (see
 * {@link allocateGst}) and listed in `report.derived`. UBL with no Bookkee field is
 * kept under `ext."org.peppol".unmapped`, so {@link toUbl} can write it back.
 *
 * Pure: no I/O, no clock, no network. Throws {@link PeppolXmlError} when the
 * input is not well-formed, has a DOCTYPE, breaks a limit, or is not an
 * invoice or credit note, and a RangeError for a `target` that isn't one of
 * {@link TARGETS}, as {@link toUbl} does.
 */
export function toJson(xml: string | Uint8Array, options: ToJsonOptions = {}): ToJsonResult {
  if (options.target !== undefined && !isTarget(options.target)) {
    throw new RangeError(`Unknown target ${String(options.target)}`);
  }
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
  const typeCode = r.code(root, cbc(isInvoice ? "InvoiceTypeCode" : "CreditNoteTypeCode"));
  let type: DocumentType = "other";
  if (isInvoice && typeCode === "380") type = "invoice";
  else if (isInvoice && typeCode === "383") type = "debit_note";
  else if (isCreditNote && typeCode === "381") type = "credit_note";
  const typeOther = type === "other" ? typeCode : undefined;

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
  const currency = r.code(root, cbc("DocumentCurrencyCode"));
  // Amounts: a currencyID equal to the document currency is mapped; another is kept.
  // Any xs:decimal form ("+110.00", "110.") is written in the JSON form, with every
  // decimal place kept; anything else is kept as printed for toUbl to refuse.
  const money = (parent: XmlElement | undefined, step: Step): string | undefined => {
    const el = r.one(parent, step);
    const printed = r.value(el, "xml");
    if (printed === undefined || el === undefined) return printed;
    const cur = r.peekAttr(el, "currencyID");
    // Another currency is warned with every position ibr-126 tests (see below).
    if (cur === undefined || cur === currency) r.useAttr(el, "currencyID");
    // PINT A-NZ reads some amounts as raw text: padding that it counts is warned.
    const raw = textOf(el);
    if (raw !== printed) {
      const rules = rawTextRules(el.local, parent?.local, raw, printed, cur, options.target);
      if (rules.length > 0)
        report.warnings.push({
          code: "W_AMOUNT_TRIMMED",
          rule: rules[0],
          detail: `[${rules.join(", ")}] ${el.local} "${raw}" is padded, which PINT A-NZ reads as part of the amount: read as ${printed}`,
          path: pathOf(r, el),
        });
    }
    return plainDecimal(printed);
  };

  // References
  const references: References = {};
  // As given, "n/a" too: it is the caller's, and toUbl writes it as such.
  const buyerReference = r.get(root, cbc("BuyerReference"));
  const order = r.one(root, cac("OrderReference"));
  references.purchase_order = r.get(order, cbc("ID"));
  references.sales_order = r.get(order, cbc("SalesOrderID"));
  references.buyer_reference = buyerReference;
  references.contract = r.get(root, cac("ContractDocumentReference"), cbc("ID"));
  if (isInvoice) references.project = r.get(root, cac("ProjectReference"), cbc("ID"));
  else {
    const project = r
      .all(root, cac("AdditionalDocumentReference"))
      .find((adr) => xmlTrim(textOf(r.one(adr, cbc("DocumentTypeCode")) ?? adr)) === "50");
    if (project !== undefined && textOf(r.one(project, cbc("ID")) ?? project).trim() !== "") {
      references.project = r.get(project, cbc("ID"));
      r.code(project, cbc("DocumentTypeCode"));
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

  const supplier = partyOf(
    r,
    r.one(r.one(root, cac("AccountingSupplierParty")), cac("Party")),
    "supplier",
  );
  const buyer = partyOf(
    r,
    r.one(r.one(root, cac("AccountingCustomerParty")), cac("Party")),
    "buyer",
  );
  const sellerAssigned = buyer?.identifiers?.find((id) => id.scheme === "seller_assigned");
  references.customer_account = sellerAssigned?.value;

  const delivery = deliveryOf(r, r.one(root, cac("Delivery")));

  // Payment
  let reference: string | undefined;
  const means: PaymentMeans[] = [];
  r.all(root, cac("PaymentMeans")).forEach((pm, index) => {
    const codeEl = r.one(pm, cbc("PaymentMeansCode"));
    const code = r.value(codeEl, "xml");
    if (code === undefined) return;
    // The payment means text (ibt-082) is PaymentMeansCode/@name.
    const text = r.attr(codeEl, "name");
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
      means.push(
        tidy<PaymentMeans>({
          code: "BPAY",
          text,
          bpay: { biller_code: billerCode, crn },
        }) as PaymentMeans,
      );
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
    // A wallet (code ZZZ) is read back as given: the code, text and account id.
    const entry: PaymentMeans = text === undefined ? { code } : { code, text };
    if (id !== undefined) {
      const branch = r.get(account, cac("FinancialInstitutionBranch"), cbc("ID"));
      const name = r.get(account, cbc("Name"));
      const scheme = accountScheme(branch, id);
      entry.account = tidy<PaymentAccount>({ scheme, branch, id, name }) as PaymentAccount;
    }
    means.push(entry);
  });
  const payment = tidy({
    // As given, "n/a" too: PINT A-NZ accepts it.
    terms: r.get(r.one(root, cac("PaymentTerms")), cbc("Note")),
    reference,
    means,
  });

  const codes = new TaxCodes();
  // An item whose tax scheme isn't GST: its scheme is kept as received. PINT's row
  // rules (s-08 and the rest) count it by its category, whatever its scheme, so the
  // arithmetic does too.
  const notGstWarn = (what: string, pointer: string, rule: string, kept: XmlElement) =>
    report.warnings.push({
      code: "W_TAX_NOT_GST",
      rule,
      detail: `${what}, not GST: kept as received, as PINT A-NZ invoices carry GST only`,
      pointer,
      path: pathOf(r, kept),
    });

  // Lines first, so tax codes are numbered in the order lines, document
  // allowances and charges, then breakdown rows use them.
  const lineStep = cac(isInvoice ? "InvoiceLine" : "CreditNoteLine");
  const quantityStep = cbc(isInvoice ? "InvoicedQuantity" : "CreditedQuantity");
  // A base quantity that isn't a decimal above zero (ibr-087) is kept as received, unmapped.
  const badBases: { el: XmlElement; index: number; printed: string }[] = [];
  // Each line's quantity unitCode as printed, whatever the quantity's text; null when there is no quantity element (ibr-088).
  const quantityUnits: (string | undefined | null)[] = [];
  // The categories of the items and rows read: a row of one may be the validator's sum.
  const itemCategories = new Set<string>();
  const seen = (...args: Parameters<typeof readTax>) => {
    const raw = readTax(...args);
    if (raw !== undefined) itemCategories.add(raw.category);
    return raw;
  };
  const lines: Line[] = r.all(root, lineStep).map((el, index) => {
    const quantityEl = r.one(el, quantityStep);
    quantityUnits[index] = quantityEl === undefined ? null : r.peekAttr(quantityEl, "unitCode");
    const quantityRead = r.value(quantityEl, "xml");
    const quantity = quantityRead === undefined ? undefined : plainDecimal(quantityRead);
    const unitCode = quantity === undefined ? undefined : r.attr(quantityEl, "unitCode");
    const price = r.one(el, cac("Price"));
    let baseEl = r.one(price, cbc("BaseQuantity"));
    const basePrinted = baseEl === undefined ? "" : xmlTrim(textOf(baseEl));
    const baseParsed = parseDecimal(basePrinted);
    if (
      baseEl !== undefined &&
      basePrinted !== "" &&
      (baseParsed === null || baseParsed.units <= 0n)
    ) {
      badBases.push({ el: baseEl, index, printed: basePrinted });
      baseEl = undefined;
    }
    const baseRead = r.value(baseEl, "xml");
    const baseQuantity = baseRead === undefined ? undefined : plainDecimal(baseRead);
    const item = r.one(el, cac("Item"));
    const standard = r.one(r.one(item, cac("StandardItemIdentification")), cbc("ID"));
    const standardValue = r.value(standard);
    const standardScheme = standardValue === undefined ? undefined : r.attr(standard, "schemeID");
    // aligned-ibrp-059: a line has one tax category. The others are kept as received.
    const categories = r.all(item, cac("ClassifiedTaxCategory")).length;
    if (categories > 1)
      warn(
        "W_TAX_CATEGORY",
        `Line ${index + 1} has ${categories} tax categories: the GST one is read, the others kept as received`,
        `/lines/${index}/tax`,
        "aligned-ibrp-059",
      );
    return tidy<Line>({
      id: r.get(el, cbc("ID")),
      name: r.get(item, cbc("Name")) as string,
      description: r.get(item, cbc("Description")),
      sku: r.get(item, cac("SellersItemIdentification"), cbc("ID")),
      buyer_item_id: r.get(item, cac("BuyersItemIdentification"), cbc("ID")),
      barcode:
        standardValue === undefined
          ? undefined
          : (tidy({ scheme: standardScheme, value: standardValue }) as SchemedId),
      origin_country: r.code(item, cac("OriginCountry"), cbc("IdentificationCode")),
      order_line_ref: r.get(el, cac("OrderLineReference"), cbc("LineID")),
      quantity,
      unit: unitCode === undefined ? undefined : unitLabel(unitCode),
      unit_code: unitCode,
      unit_price: money(price, cbc("PriceAmount")),
      base_quantity: baseQuantityOf(
        baseQuantity,
        baseQuantity === undefined ? undefined : r.attr(baseEl, "unitCode"),
      ),
      allowances_charges: readable(r, r.all(el, cac("AllowanceCharge")), warn).map((ac) =>
        lineAllowanceChargeOf(r, ac, money),
      ),
      // A line with no tax category has no tax (W_TAX_CATEGORY).
      tax: itemTaxOf(
        codes,
        seen(
          r,
          taxCategoryOf(r, item, cac("ClassifiedTaxCategory")),
          `/lines/${index}/tax`,
          warn,
          (scheme, kept) => {
            notGstWarn(
              `Line ${index + 1}'s tax is ${scheme}`,
              `/lines/${index}/tax`,
              "aligned-ibrp-050-aunz",
              kept,
            );
          },
        ),
      ) as ItemTax,
      net: money(el, cbc("LineExtensionAmount")),
      period: periodOf(r, r.one(el, cac("InvoicePeriod"))),
    }) as Line;
  });

  // The document allowances' and charges' kept categories that count them in another row.
  const docExtras: { index: number; kind: string; id: string }[] = [];
  const allowancesCharges: AllowanceCharge[] = readable(
    r,
    r.all(root, cac("AllowanceCharge")),
    warn,
  ).map((el, index) => {
    const base = lineAllowanceChargeOf(r, el, money);
    const chosen = taxCategoryOf(r, el, cac("TaxCategory"));
    const raw = readTax(r, chosen, `/allowances_charges/${index}/tax`, warn, (scheme, kept) => {
      notGstWarn(
        `Document ${base.kind} ${index + 1}'s tax is ${scheme}`,
        `/allowances_charges/${index}/tax`,
        base.kind === "charge" ? "aligned-ibrp-037-aunz" : "aligned-ibrp-032-aunz",
        kept,
      );
    });
    // Its other categories are kept as received. PINT's row rules (-08) test any of its
    // categories' IDs, and any of their percents: one that isn't its own again counts it
    // in that category's row too.
    for (const other of r.all(el, cac("TaxCategory"))) {
      if (other === chosen) continue;
      const id = xmlTrim(textOf(r.one(other, cbc("ID")) ?? other));
      const percent = parseDecimal(xmlTrim(textOf(r.one(other, cbc("Percent")) ?? other)));
      const own = raw === undefined ? null : parseDecimal(raw.percent ?? "");
      const again =
        raw?.category === id &&
        (id !== "S" || (percent !== null && own !== null && compare(percent, own) === 0));
      if (!again) docExtras.push({ index, kind: base.kind, id });
    }
    if (raw !== undefined) itemCategories.add(raw.category);
    return tidy<AllowanceCharge>({ ...base, tax: itemTaxOf(codes, raw) }) as AllowanceCharge;
  });

  // Tax total: the GST one is mapped, among those in the document currency: the first
  // with a GST breakdown, else the first with no breakdown, else the first. Others are kept.
  // A subtotal of another tax (WET, LCT, or a category PINT A-NZ doesn't use) is kept
  // as received, out of the GST taxes, with a warning.
  const taxTotals = r.all(root, cac("TaxTotal"));
  const subtotals = (tt: XmlElement) => r.all(tt, cac("TaxSubtotal"));
  const inCurrency = taxTotals.filter((tt) => {
    const cur = r.peekAttr(r.one(tt, cbc("TaxAmount")), "currencyID");
    return cur === undefined || cur === currency;
  });
  const taxTotal =
    inCurrency.find((tt) => subtotals(tt).some(isGstSubtotal)) ??
    inCurrency.find((tt) => subtotals(tt).length === 0) ??
    inCurrency[0];
  // With no GST breakdown printed at all, the mapped total's subtotals are read as before
  // (each warned); other taxes are split out only from beside a GST breakdown.
  const splitOthers = taxTotal !== undefined && subtotals(taxTotal).some(isGstSubtotal);
  const otherTaxes: { el: XmlElement; amount: Decimal | undefined; inMapped: boolean }[] = [];
  // A breakdown in another currency's tax total is kept as received, not read: PINT A-NZ
  // allows one tax total with a breakdown, and the other currency's is the tax total alone.
  // aligned-ibrp-021 holds where exactly one tax total has a breakdown, whatever
  // its currency: none, or a second, fails it.
  const breakdowns = taxTotals.filter((tt) => subtotals(tt).length > 0).length;
  let warned021 = false;
  for (const tt of taxTotals) {
    if (inCurrency.includes(tt) || subtotals(tt).length === 0) continue;
    if (breakdowns < 2) continue;
    const cur = r.peekAttr(r.one(tt, cbc("TaxAmount")), "currencyID") as string;
    warned021 = true;
    warn(
      "W_CURRENCY",
      `[aligned-ibrp-021] A tax total in ${cur} has a tax breakdown: it is kept as received, and only the ${currency ?? "document currency"} one is read`,
      undefined,
      "aligned-ibrp-021",
    );
  }
  if (taxTotals.length > 0 && !warned021 && breakdowns !== 1)
    warn(
      "W_CURRENCY",
      `[aligned-ibrp-021] ${breakdowns} tax totals have a tax breakdown: PINT A-NZ takes exactly one`,
      undefined,
      "aligned-ibrp-021",
    );
  // aligned-ibrp-022: the tax totals with no breakdown are one with a tax
  // currency, and none without.
  const bare = taxTotals.length - breakdowns;
  const wantBare = r.one(root, cbc("TaxCurrencyCode")) === undefined ? 0 : 1;
  if (taxTotals.length > 0 && bare !== wantBare)
    warn(
      "W_CURRENCY",
      `[aligned-ibrp-022] ${bare} tax totals have no tax breakdown: PINT A-NZ takes ${wantBare}, with${wantBare === 0 ? " no" : " a"} tax currency`,
      undefined,
      "aligned-ibrp-022",
    );
  for (const tt of inCurrency) {
    for (const st of subtotals(tt)) {
      if (isGstSubtotal(st) || (tt === taxTotal && !splitOthers)) continue;
      const amount = parseDecimal(textOf(r.one(st, cbc("TaxAmount")) ?? st)) ?? undefined;
      otherTaxes.push({ el: st, amount, inMapped: tt === taxTotal });
    }
  }
  const notGstRows: { el: XmlElement; index: number }[] = [];
  const taxes: TaxBreakdown[] = (taxTotal === undefined ? [] : subtotals(taxTotal))
    .filter((st) => !splitOthers || isGstSubtotal(st))
    .map((st, index) => {
      const notGst = !isGstSubtotal(st);
      if (notGst) notGstRows.push({ el: st, index });
      // A row's scheme that isn't GST is kept, and warned once, as W_TAX_NOT_GST, below.
      const raw = readTax(r, r.one(st, cac("TaxCategory")), `/taxes/${index}`, warn);
      if (raw !== undefined) itemCategories.add(raw.category);
      const base = money(st, cbc("TaxableAmount"));
      const amount = money(st, cbc("TaxAmount"));
      return tidy({ code: itemTaxOf(codes, raw, true)?.code, base, amount }) as TaxBreakdown;
    });

  const lmt = r.one(root, cac("LegalMonetaryTotal"));
  const totals = tidy<Partial<Totals>>({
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

  lines.forEach((line, index) => {
    const quantityUnit = quantityUnits[index];
    const baseUnit = line.base_quantity?.unit_code;
    if (baseUnit !== undefined && quantityUnit !== null && baseUnit !== quantityUnit) {
      warn(
        "W_BASE_QUANTITY",
        `[ibr-088] The base quantity's unit ${baseUnit} is not the quantity's unit ${quantityUnit ?? "(none given)"}`,
        `/lines/${index}/base_quantity/unit_code`,
        "ibr-088",
      );
    }
  });

  const sellerCountry = supplier?.address?.country;
  for (const [index, code] of codes.list.entries()) {
    // One percent printed more than one way: one code, with one text.
    const texts = codes.texts.get(code.id);
    if (texts !== undefined && texts.printed.size > 1 && code.percent !== undefined)
      report.derived.push({
        ibt: texts.fromRow ? "ibt-119" : "ibt-152",
        value: code.percent,
        reason: `The percent is printed as ${[...texts.printed].join(" and ")}, one rate: one tax code, with ${texts.fromRow ? "the tax breakdown's" : "its first item's"} text`,
        pointer: `/tax_codes/${index}/percent`,
      });
    if (code.rate === "standard" && sellerCountry === "AU") {
      const percent = parseDecimal(code.percent ?? "");
      if (percent !== null && compare(percent, TEN) !== 0) {
        warn(
          "W_GST_RATE",
          `Standard rate of ${code.percent}% from an Australian seller`,
          `/tax_codes/${index}/percent`,
        );
      }
    }
    if (code.category === "other") {
      warn(
        "W_TAX_CATEGORY",
        `Tax category ${code.pint_category} is not one PINT A-NZ uses`,
        `/tax_codes/${index}/pint_category`,
      );
    }
  }

  // Each item's GST is derived to the decimals the document prints its own GST
  // with (its breakdown and total), else its line nets, else two: never more
  // or fewer than the figures it is checked against.
  const decimalsOf = (values: readonly (string | undefined)[]) => {
    const counts = values.flatMap((v) => {
      if (v === undefined || parseDecimal(v) === null) return [];
      const point = xmlTrim(v).indexOf(".");
      return [point === -1 ? 0 : xmlTrim(v).length - point - 1];
    });
    return counts.length === 0 ? undefined : Math.max(...counts);
  };
  const scale =
    decimalsOf([...taxes.map((t) => t.amount), totals?.tax]) ??
    decimalsOf(lines.map((l) => l.net)) ??
    2;
  report.derived.push(...allocateGst(codes.list, lines, allowancesCharges, taxes, scale, warn));

  const document = tidy<BookkeeDocument>({
    $schema: BOOKKEE_SCHEMA,
    bookkee: BOOKKEE_VERSION,
    id: options.id,
    type,
    type_code: typeOther,
    currency,
    // Required in the type; a UBL with no ID (ibt-001) is read without one.
    number: number as string,
    issue_date: issueDate,
    due_date: dueDate,
    period,
    supplier,
    buyer,
    references: tidy(references),
    delivery,
    tax_codes: codes.list,
    lines,
    allowances_charges: allowancesCharges,
    taxes,
    // net, tax and total are required in the type; written as the UBL has them.
    totals: totals as Totals | undefined,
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
    const base =
      line.base_quantity === undefined
        ? undefined
        : (parseDecimal(line.base_quantity.value) ?? undefined);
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
  // Any gap in a total is reported: the totals rules (ibr-co-10 to 16) are exact.
  // The printed tax total may include the other taxes kept beside the GST breakdown:
  // ibr-co-14 holds when it is the GST rows plus them. Other taxes in a tax total of
  // their own are never in the document total: ibr-co-15 reads one tax total (below).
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
  // A kept category that counts a document allowance or charge in a row toJson doesn't
  // sum: warned, and toJson's own sum of that row (-08) isn't the validator's.
  const unsummed = new Set<string>();
  for (const { index, kind, id } of docExtras) {
    if (!itemCategories.has(id)) continue;
    unsummed.add(id);
    warn(
      "W_TAX_CATEGORY",
      `Document ${kind} ${index + 1} has another tax category, ${id}, kept as received: PINT A-NZ's row rule (aligned-ibrp-${id.toLowerCase()}-08-aunz) counts it in the category ${id} row too, which toJson doesn't sum, and toUbl refuses`,
      `/allowances_charges/${index}/tax`,
    );
  }
  let mappedCo15: ReturnType<typeof checkArithmetic>[number] | undefined;
  for (const failure of checkArithmetic(document, nets, linesTotal, ZERO)) {
    const eight = /^aligned-ibrp-([szego])-08-aunz$/.exec(failure.rule);
    if (eight !== null && unsummed.has((eight[1] as string).toUpperCase())) continue;
    // The row rules read GST rows only: a row in another scheme read as the
    // breakdown fails 047, 048 and 051 as warned below, never its GST sums.
    const row = Number(/^\/taxes\/(\d+)(\/|$)/.exec(failure.pointers[0] ?? "")?.[1] ?? -1);
    if (
      notGstRows.some((n) => n.index === row) &&
      /^aligned-ibrp-(051|[szego]-0[89])-aunz$/.test(failure.rule)
    )
      continue;
    // Beside other taxes' rows, the rule sums every row in the tax total (below).
    if (failure.rule === "ibr-co-14" && otherInTotal.length > 0) continue;
    // 1.1.3 doesn't test a credit note's tax total by ibr-co-14: with no target,
    // only what both targets fire is warned.
    if (failure.rule === "ibr-co-14" && isCreditNote && options.target !== "pint-aunz@1.1.4")
      continue;
    if (failure.rule === "ibr-co-15") {
      mappedCo15 = failure;
      continue;
    }
    report.warnings.push({
      code: "W_ARITH_TOTAL",
      rule: failure.rule,
      detail: `[${failure.rule}] ${failure.message}`,
      pointer: failure.pointers[0] as string,
    });
  }
  // ibr-co-14 sums every row in the tax total, another tax's included (observed):
  // beside them, the printed tax total is the GST rows plus them.
  if (
    otherInTotal.length > 0 &&
    !taxHoldsWithOthers &&
    printedTax !== null &&
    printedTax !== undefined &&
    !(isCreditNote && options.target !== "pint-aunz@1.1.4")
  )
    warn(
      "W_ARITH_TOTAL",
      `[ibr-co-14] The tax total, ${totals?.tax}, isn't the sum of every row in it, the other taxes' included`,
      "/totals/tax",
      "ibr-co-14",
    );
  // ibr-co-15 reads one tax total's amount as the document's tax (observed):
  // 1.1.4 the first in the document currency, 1.1.3 the first tax total, and
  // none when that one is in another currency, which fails the rule. Where
  // that isn't the total mapped, it is read on its own; with no target, it is
  // warned where both targets fire it.
  {
    const read = (target: Target) =>
      target === "pint-aunz@1.1.3"
        ? taxTotals.slice(0, 1).filter((tt) => inCurrency.includes(tt))[0]
        : inCurrency[0];
    const fails = (target: Target): string | undefined => {
      const tt = read(target);
      if (tt !== undefined && tt === taxTotal)
        return mappedCo15 === undefined ? undefined : `[ibr-co-15] ${mappedCo15.message}`;
      const el = tt === undefined ? undefined : r.one(tt, cbc("TaxAmount"));
      const amount = el === undefined ? undefined : textOf(el);
      const tax = amount === undefined ? null : parseDecimal(xmlTrim(amount));
      if (tax === null)
        return `[ibr-co-15] PINT A-NZ ${target.slice(-5)} reads the first tax total${target === "pint-aunz@1.1.4" ? " in the document currency" : ""} as the document's tax, and finds none in ${currency}`;
      const [net, total] = [totals?.net, totals?.total].map((v) =>
        v === undefined ? null : parseDecimal(v),
      );
      if (net === null || net === undefined || total === null || total === undefined)
        return undefined;
      return compare(total, add(net, tax)) === 0
        ? undefined
        : `[ibr-co-15] The total, ${totals?.total}, isn't the net plus the tax PINT A-NZ ${target.slice(-5)} reads, ${xmlTrim(amount as string)}, from another tax total than the one mapped`;
    };
    const at = options.target === undefined ? TARGETS : [options.target];
    const found = at.map(fails);
    if (found.every((f) => f !== undefined))
      warn(
        "W_ARITH_TOTAL",
        found[0] as string,
        at.some((t) => read(t) !== taxTotal)
          ? "/totals/total"
          : (mappedCo15?.pointers[0] as string),
        "ibr-co-15",
      );
  }
  // A GST category used with no row for it in any tax total (-01), read as
  // PINT A-NZ reads it on the received document.
  for (const rule of categoryFailures(root))
    if (/^aligned-ibrp-[szego]-01-aunz$/.test(rule))
      warn(
        "W_TAX_CATEGORY",
        `[${rule}] A line, allowance or charge has GST category ${rule.charAt(13).toUpperCase()}, and the tax breakdown has no row for it`,
        "/taxes",
        rule,
      );

  const describe = (el: XmlElement) => {
    const category = r.one(el, cac("TaxCategory"));
    const schemeEl = r.one(category, cac("TaxScheme"));
    const schemeId = r.one(schemeEl, cbc("ID"));
    const scheme = schemeId === undefined ? undefined : xmlTrim(textOf(schemeId));
    const code = xmlTrim(textOf(r.one(category, cbc("ID")) ?? el));
    const amount = xmlTrim(textOf(r.one(el, cbc("TaxAmount")) ?? el));
    const named =
      schemeEl === undefined
        ? "A tax subtotal"
        : scheme === undefined
          ? "A tax subtotal in a scheme with no ID"
          : scheme === ""
            ? "A blank-scheme subtotal"
            : `A ${scheme} subtotal`;
    return {
      // aligned-ibrp-047-aunz: each tax breakdown's scheme is GST.
      ...(schemeEl !== undefined && (scheme === undefined || !isGstScheme(scheme))
        ? { rule: "aligned-ibrp-047-aunz" }
        : {}),
      what: `${named}${code === "" ? "" : ` in category ${code}`}${amount === "" ? "" : ` of ${amount}`} is not GST`,
    };
  };
  // A breakdown row in another scheme also fails the GST rate rule (048), and
  // the GST amount rule (051) unless its tax amount is zero (observed).
  const alsoFails = (el: XmlElement, rule: string | undefined) => {
    if (rule === undefined) return [];
    const amount = parseDecimal(xmlTrim(textOf(r.one(el, cbc("TaxAmount")) ?? el)));
    const zero = amount !== null && compare(amount, { units: 0n, scale: 0 }) === 0;
    return [
      ["aligned-ibrp-048-aunz", "its rate isn't a GST rate"],
      ...(zero
        ? []
        : [["aligned-ibrp-051-aunz", "its tax amount isn't GST on its taxable amount"]]),
    ] as const;
  };
  for (const { el, index } of notGstRows) {
    const { what, ...rule } = describe(el);
    const pointer = `/taxes/${index}`;
    report.warnings.push({
      code: "W_TAX_NOT_GST",
      ...rule,
      detail: `${what}: no GST breakdown is printed, so it is read as the tax breakdown`,
      pointer,
    });
    for (const [also, why] of alsoFails(el, rule.rule))
      warn("W_TAX_NOT_GST", `[${also}] ${what}: ${why}`, pointer, also);
  }
  for (const { el } of otherTaxes) {
    const { what, ...rule } = describe(el);
    const path = pathOf(r, el);
    report.warnings.push({
      code: "W_TAX_NOT_GST",
      ...rule,
      detail: `${what}: kept as received, out of the GST taxes`,
      pointer: "/taxes",
      path,
    });
    for (const [also, why] of alsoFails(el, rule.rule))
      report.warnings.push({
        code: "W_TAX_NOT_GST",
        rule: also,
        detail: `[${also}] ${what}: ${why}`,
        pointer: "/taxes",
        path,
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

  // The document currency is kept as given. The warnings are each rule the source
  // fails, at the target; with none given, only what both targets fire.
  const at114 = options.target === "pint-aunz@1.1.4";
  const currencyEl = r.one(root, cbc("DocumentCurrencyCode"));
  // A currency code fails at the target's list; with no target, only one on neither
  // list fails at both.
  const currencyLists = (
    options.target === undefined
      ? (["pint-aunz@1.1.3", "pint-aunz@1.1.4"] as const)
      : [options.target]
  ).map((t) => pintCodeLists(t).currency);
  const listed = (code: string) => currencyLists.some((list) => list.has(code));
  const currencyWarning = (rule: string, detail: string, el: XmlElement) =>
    report.warnings.push({
      code: "W_CURRENCY",
      rule,
      detail: `[${rule}] ${detail}`,
      path: pathOf(r, el),
    });
  // ibr-cl-04 and ibr-cl-05: a currency code not on the list, once trimmed.
  if (currency !== undefined && currencyEl !== undefined && !listed(currency))
    currencyWarning(
      "ibr-cl-04",
      `The document currency "${currency}" isn't an ISO 4217 code PINT A-NZ takes: it is kept as given`,
      currencyEl,
    );
  const taxCurrencyEl = r.one(root, cbc("TaxCurrencyCode"));
  const taxCurrency = taxCurrencyEl === undefined ? undefined : xmlTrim(textOf(taxCurrencyEl));
  if (taxCurrencyEl !== undefined && !listed(taxCurrency as string))
    currencyWarning(
      "ibr-cl-05",
      `The tax currency "${taxCurrency}" isn't an ISO 4217 code PINT A-NZ takes: it is kept as received`,
      taxCurrencyEl,
    );
  // ibr-cl-03: each amount's currencyID, once trimmed (at 1.1.4 a paid and a per-unit amount too).
  const clThree = new Set(CL_03_AMOUNTS);
  if (at114) for (const n of IBR_126_AMOUNTS_114) clThree.add(n);
  const scanCodes = (el: XmlElement) => {
    const cur =
      el.ns === NS.cbc && clThree.has(el.local) ? r.peekAttr(el, "currencyID") : undefined;
    if (cur !== undefined && !listed(xmlTrim(cur)))
      currencyWarning(
        "ibr-cl-03",
        `${el.local} ${xmlTrim(textOf(el))} is in "${cur}", which isn't an ISO 4217 code PINT A-NZ takes: it is kept as received`,
        el,
      );
    for (const c of el.children) if (c.kind === "element") scanCodes(c);
  };
  scanCodes(root);
  // A tax total's currency: ibr-co-15 compares the document currency as printed,
  // and ibr-053 the tax currency; ibr-sr-65 (at 1.1.4) and ibr-084, each trimmed. A tax total with no tax amount is the
  // schema's to refuse: its currency isn't judged.
  const taxCurrencies = taxTotals.flatMap((tt) => {
    const amount = r.one(tt, cbc("TaxAmount"));
    return amount === undefined ? [] : [r.peekAttr(amount, "currencyID")];
  });
  const printed = currencyEl === undefined ? undefined : textOf(currencyEl);
  if (currencyEl !== undefined && printed !== undefined && taxCurrencies.length > 0) {
    const totalIn = (code: string) => taxCurrencies.includes(code);
    const net = parseDecimal(xmlTrim(textOf(r.one(lmt, cbc("TaxExclusiveAmount")) ?? root)));
    const gross = parseDecimal(xmlTrim(textOf(r.one(lmt, cbc("TaxInclusiveAmount")) ?? root)));
    if (!totalIn(printed) && net !== null && gross !== null && compare(net, gross) !== 0)
      currencyWarning(
        "ibr-co-15",
        `No tax total is in the document currency "${printed}" as printed, so PINT A-NZ finds the total with tax isn't the total without tax plus tax`,
        currencyEl,
      );
    // At 1.1.4: exactly one tax total in the document currency (ibr-sr-65), and at
    // most one in the tax currency (ibr-sr-66).
    const totalsIn = (code: string) => taxCurrencies.filter((c) => c === code).length;
    if (at114 && totalsIn(xmlTrim(printed)) !== 1)
      currencyWarning(
        "ibr-sr-65",
        `${totalsIn(xmlTrim(printed))} tax totals are in the document currency "${xmlTrim(printed)}": PINT A-NZ takes one`,
        currencyEl,
      );
    if (at114 && taxCurrency !== undefined && totalsIn(taxCurrency) > 1)
      currencyWarning(
        "ibr-sr-66",
        `${totalsIn(taxCurrency)} tax totals are in the tax currency "${taxCurrency}": PINT A-NZ takes one`,
        taxCurrencyEl as XmlElement,
      );
    if (taxCurrencyEl !== undefined && !totalIn(textOf(taxCurrencyEl)))
      currencyWarning(
        "ibr-053",
        `No tax total is in the tax currency "${textOf(taxCurrencyEl)}" as printed`,
        taxCurrencyEl,
      );
    if (taxCurrency !== undefined && (!totalIn(xmlTrim(printed)) || !totalIn(taxCurrency)))
      currencyWarning(
        "ibr-084",
        `With a tax currency "${taxCurrency}", there must be a tax total in it and one in the document currency "${xmlTrim(printed)}"`,
        taxCurrencyEl as XmlElement,
      );
  }
  // ibr-126: every amount it tests is in the document currency, as printed.
  const tested = new Set(IBR_126_AMOUNTS);
  if (at114) for (const n of IBR_126_AMOUNTS_114) tested.add(n);
  const inTaxTotal = new Set(["TaxAmount", "TaxableAmount"]);
  const mismatched: { el: XmlElement; cur: string | undefined }[] = [];
  const scanAmounts = (el: XmlElement, ancestors: XmlElement[]) => {
    if (el.ns === NS.cac && el.local === "ItemPriceExtension") return;
    let isTested = el.ns === NS.cbc && tested.has(el.local);
    if (el.ns === NS.cbc && inTaxTotal.has(el.local)) {
      // TaxTotal/TaxAmount, or TaxTotal/TaxSubtotal/(TaxableAmount | TaxAmount), of a
      // tax total whose own TaxAmount is in the document currency.
      const parent = ancestors.at(-1);
      const total =
        parent?.local === "TaxTotal" && el.local === "TaxAmount"
          ? parent
          : parent?.local === "TaxSubtotal" && ancestors.at(-2)?.local === "TaxTotal"
            ? ancestors.at(-2)
            : undefined;
      const own = total?.children.find(
        (c): c is XmlElement => c.kind === "element" && c.ns === NS.cbc && c.local === "TaxAmount",
      );
      isTested = own !== undefined && r.peekAttr(own, "currencyID") === printed;
    }
    const cur = isTested ? r.peekAttr(el, "currencyID") : undefined;
    if (isTested && cur !== printed) mismatched.push({ el, cur });
    for (const c of el.children) if (c.kind === "element") scanAmounts(c, [...ancestors, el]);
  };
  scanAmounts(root, []);
  // A padded currency code fails it for every amount: it is warned once.
  if (currencyEl !== undefined && printed !== currency) {
    if (mismatched.length > 0)
      currencyWarning(
        "ibr-126",
        `The document currency "${printed}" is padded: PINT A-NZ compares it as printed with each amount's currencyID; read as ${currency}`,
        currencyEl,
      );
  } else
    for (const { el, cur } of mismatched)
      currencyWarning(
        "ibr-126",
        `${el.local} ${xmlTrim(textOf(el))} is in ${cur ?? "(no currency)"}, not the document currency ${currency ?? "(none given)"}: its currency is kept as received`,
        el,
      );

  // An ABN or GLN (an NZBN is one) that fails its check, where PINT tests it: an
  // electronic address, a party identifier or a company id, by its schemeID.
  const checkIds = (el: XmlElement, parent: XmlElement | undefined) => {
    const tested =
      el.ns === NS.cbc &&
      (el.local === "EndpointID" ||
        el.local === "CompanyID" ||
        (el.local === "ID" && parent?.ns === NS.cac && parent.local === "PartyIdentification"));
    const icd = tested ? r.peekAttr(el, "schemeID") : undefined;
    const rule = icd === undefined ? undefined : identifierRule(icd, textOf(el));
    if (rule !== undefined)
      report.warnings.push({
        code: "W_IDENTIFIER",
        rule,
        detail: `[${rule}] ${el.local} ${textOf(el)} (schemeID ${icd}) isn't a valid ${rule === "ibr-120" ? "ABN: 11 digits" : "GLN: digits"} with its check digit; it is read as given`,
        path: pathOf(r, el),
      });
    for (const c of el.children) if (c.kind === "element") checkIds(c, el);
  };
  checkIds(root, undefined);
  // A kept tax category PINT A-NZ doesn't use: toUbl refuses the fragment under cl-01.
  const offList = (el: XmlElement, index: number) => {
    const scan = (node: XmlElement) => {
      if (
        node.ns === NS.cac &&
        (node.local === "TaxCategory" || node.local === "ClassifiedTaxCategory")
      ) {
        const idEl = node.children.find(
          (c): c is XmlElement => c.kind === "element" && c.ns === NS.cbc && c.local === "ID",
        );
        const id = idEl === undefined ? "" : xmlTrim(textOf(idEl));
        if (!GST_CATEGORIES.has(id))
          report.warnings.push({
            code: "W_TAX_CATEGORY",
            rule: "aligned-ibrp-cl-01-aunz",
            detail: `[aligned-ibrp-cl-01-aunz] The kept tax category "${id}" isn't one PINT A-NZ uses (S, Z, E, G or O): it is kept as received, and toUbl refuses it`,
            pointer: `/ext/org.peppol/unmapped/${index}`,
            path: pathOf(r, node),
          });
      }
      for (const c of node.children) if (c.kind === "element") scan(c);
    };
    scan(el);
  };
  const unmapped = collectUnmapped(r, offList);
  // A kept fragment that carries what the library doesn't check is refused by toUbl.
  unmapped.forEach((fragment, index) => {
    const schema = schemaFailures(fragment);
    if (schema.length > 0) {
      report.warnings.push({
        code: "W_UNMAPPED_REFUSED",
        rule: "unmapped",
        detail: `The kept fragment at ${fragment.path} isn't what the UBL 2.1 schema allows (${schema.join("; ")}): it is kept as received, and toUbl refuses it`,
        pointer: `/ext/org.peppol/unmapped/${index}`,
        path: fragment.path,
      });
      return;
    }
    const unchecked = keptUnchecked(fragment, options.target);
    if (unchecked.length > 0)
      report.warnings.push({
        code: "W_UNMAPPED_REFUSED",
        rule: "unmapped",
        detail: `The kept fragment at ${fragment.path} can fail PINT A-NZ rules the library doesn't evaluate there (${unchecked.join(", ")}): it is kept as received, and toUbl refuses it`,
        pointer: `/ext/org.peppol/unmapped/${index}`,
        path: fragment.path,
      });
  });
  if (unmapped.length > 0) ext.unmapped = unmapped;
  const peppol = tidy(ext);
  if (peppol !== undefined) document.ext = { "org.peppol": peppol };
  report.mapped = r.mapped;
  report.preserved_unmapped = unmapped.length;
  return { document, report, files };
}

/** The GST categories PINT A-NZ uses. */
const GST_CATEGORIES = new Set(["S", "Z", "E", "G", "O"]);

/**
 * A subtotal of GST: scheme GST as the validator reads it (or none printed; a
 * blank one isn't GST) and a category PINT A-NZ uses (or none).
 */
function isGstSubtotal(st: XmlElement): boolean {
  const child = (el: XmlElement | undefined, ns: string, local: string) =>
    el?.children.find(
      (c): c is XmlElement => c.kind === "element" && c.ns === ns && c.local === local,
    );
  const category = child(st, NS.cac, "TaxCategory");
  const schemeEl = child(category, NS.cac, "TaxScheme");
  const scheme = child(schemeEl, NS.cbc, "ID");
  const code = child(category, NS.cbc, "ID");
  const codeText = code === undefined ? "" : xmlTrim(textOf(code));
  // No TaxScheme is read as GST; one with no ID isn't GST.
  return (
    (schemeEl === undefined || (scheme !== undefined && isGstScheme(textOf(scheme)))) &&
    (codeText === "" || GST_CATEGORIES.has(codeText))
  );
}

/** A line's base quantity: its value, and its unit code with that code's label, as for the line. */
function baseQuantityOf(
  value: string | undefined,
  unitCode: string | undefined,
): BaseQuantity | undefined {
  if (value === undefined) return undefined;
  return tidy<BaseQuantity>({
    value,
    unit: unitCode === undefined ? undefined : unitLabel(unitCode),
    unit_code: unitCode,
  });
}

function periodOf(r: Reader, el: XmlElement | undefined): Period | undefined {
  return tidy({ start: r.get(el, cbc("StartDate")), end: r.get(el, cbc("EndDate")) });
}

/**
 * A party's GST id, kept as received. An ABN with a GST branch number (14
 * digits, spaced or not, the first 11 a valid ABN) is an ABN too.
 */
function taxIdOf(value: string, country: string | undefined): SchemedId {
  if (isValidAbn(value) || parseGstBranchNumber(value) !== null) return { scheme: "AU:ABN", value };
  if (isValidNzGstNumber(value)) return { scheme: "NZ:GST", value };
  const scheme = country === "AU" ? "AU:ABN" : country === "NZ" ? "NZ:GST" : "TAX";
  return { scheme, value };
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
    country: r.code(el, cac("Country"), cbc("IdentificationCode")),
  });
}

function partyOf(
  r: Reader,
  el: XmlElement | undefined,
  role: "supplier" | "buyer",
): Party | undefined {
  if (el === undefined) return undefined;
  const endpointEl = r.one(el, cbc("EndpointID"));
  const endpointValue = r.value(endpointEl, "xml");
  const endpointScheme = endpointValue === undefined ? undefined : r.attr(endpointEl, "schemeID");
  const identifiers: PartyIdentifier[] = [];
  for (const pi of r.all(el, cac("PartyIdentification"))) {
    const idEl = r.one(pi, cbc("ID"));
    // No scheme (or a blank one): a buyer's id is the seller-assigned one (ibt-046);
    // a seller's is kept with no scheme. A blank schemeID isn't read, so it's kept as received.
    const noScheme = (r.peekAttr(idEl, "schemeID") ?? "").trim() === "";
    const value = r.value(idEl, "xml");
    if (value === undefined) continue;
    identifiers.push(
      !noScheme
        ? { scheme: bookkeeScheme(r.attr(idEl, "schemeID") as string, value), value }
        : role === "buyer"
          ? { scheme: "seller_assigned", value }
          : { value },
    );
  }
  const address = addressOf(r, r.one(el, cac("PostalAddress")));

  let taxId: SchemedId | undefined;
  const pts = r.one(el, cac("PartyTaxScheme"));
  const schemeId = xmlTrim(textOf(r.one(r.one(pts, cac("TaxScheme")), cbc("ID")) ?? el));
  const companyText = textOf(r.one(pts, cbc("CompanyID")) ?? el).trim();
  if (pts !== undefined && schemeId.toUpperCase() === "GST" && companyText !== "") {
    const company = r.code(pts, cbc("CompanyID")) as string;
    r.get(pts, cac("TaxScheme"), cbc("ID"));
    taxId = taxIdOf(company, address?.country);
  }

  const legal = r.one(el, cac("PartyLegalEntity"));
  const name = r.get(legal, cbc("RegistrationName"));
  const legalIdEl = r.one(legal, cbc("CompanyID"));
  const legalId = r.value(legalIdEl, "xml");
  if (legalId !== undefined) {
    const scheme = r.attr(legalIdEl, "schemeID");
    identifiers.push(
      scheme === undefined
        ? { value: legalId, legal: true }
        : { scheme: bookkeeScheme(scheme, legalId), value: legalId, legal: true },
    );
  }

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
  const idValue = r.value(idEl, "xml");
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

/** A tax category as the UBL prints it. */
interface RawTax {
  /** The TaxCategory ID: S, Z, E, G, O, or another code as printed. */
  category: string;
  percent?: string;
}

type Warn = (code: string, detail: string, pointer?: string, rule?: string) => void;

/** Outer XML whitespace (space, tab, CR, LF) trimmed, as the validator's normalize-space does at the ends. */
function xmlTrim(text: string): string {
  return text.replace(/^[ \t\n\r]+|[ \t\n\r]+$/g, "");
}

/** Whether a TaxScheme ID is GST as PINT A-NZ reads it: outer XML whitespace and case aside. */
function isGstScheme(text: string): boolean {
  return xmlTrim(text).toUpperCase() === "GST";
}

/** Whether a tax category's TaxScheme has an ID that is GST. */
function hasGstScheme(r: Reader, category: XmlElement): boolean {
  const id = r.one(r.one(category, cac("TaxScheme")), cbc("ID"));
  return id !== undefined && isGstScheme(textOf(id));
}

/**
 * The tax category to read among an item's: the first in GST, else the first.
 * PINT A-NZ's rules ask for one in GST (aligned-ibrp-050-aunz, -032-aunz,
 * -037-aunz), so another beside it is kept as received.
 */
function taxCategoryOf(
  r: Reader,
  parent: XmlElement | undefined,
  step: Step,
): XmlElement | undefined {
  const all = r.all(parent, step);
  return all.find((c) => hasGstScheme(r, c)) ?? all[0];
}

/**
 * Read a TaxCategory or ClassifiedTaxCategory. One with no category id is
 * left unmapped (kept under `ext."org.peppol".unmapped`), and so is the
 * percent of an O, which a tax code never carries. A scheme that isn't GST
 * is kept as received too, never read as GST: `notGst` says how to warn of
 * it, and is called with the kept TaxScheme.
 */
function readTax(
  r: Reader,
  el: XmlElement | undefined,
  pointer: string,
  warn: Warn,
  notGst?: (scheme: string, kept: XmlElement) => void,
): RawTax | undefined {
  if (el === undefined) return undefined;
  const idEl = r.one(el, cbc("ID"));
  if (idEl === undefined || xmlTrim(textOf(idEl)) === "") {
    warn("W_TAX_CATEGORY", "A tax category has no category id; kept as printed", pointer);
    return undefined;
  }
  // Trimmed of XML whitespace only, as the validator reads it: "S" and a no-break
  // space isn't S.
  r.value(idEl);
  const category = xmlTrim(textOf(idEl));
  // In the JSON form, every decimal place kept: "+10", "10." and "010" are "10".
  const percent = category === "O" ? undefined : plainOf(r.code(el, cbc("Percent")));
  const schemeEl = r.one(el, cac("TaxScheme"));
  if (schemeEl !== undefined) {
    const schemeId = r.one(schemeEl, cbc("ID"));
    const scheme = schemeId === undefined ? undefined : xmlTrim(textOf(schemeId));
    if (scheme !== undefined && isGstScheme(scheme)) r.value(schemeId);
    // A scheme with no ID fails the same rules as a blank one.
    else
      notGst?.(
        scheme === undefined ? "in a scheme with no ID" : scheme === "" ? "blank" : scheme,
        schemeEl,
      );
  }
  return percent === undefined ? { category } : { category, percent };
}

const ZERO_RATED: ReadonlySet<string> = new Set(["Z", "E", "G"]);

/** A decimal read from UBL, in the JSON form; absent stays absent. */
function plainOf(value: string | undefined): string | undefined {
  return value === undefined ? undefined : plainDecimal(value);
}

/** A percent with trailing zeros dropped: "10.00" is "10", "12.50" is "12.5". */
function canonicalPercent(percent: string): string {
  const d = parseDecimal(percent);
  if (d === null) return percent;
  const text = format(d);
  return text.includes(".") ? text.replace(/0+$/, "").replace(/\.$/, "") : text;
}

/**
 * The document's tax codes: one for each distinct category and percent read,
 * numerically equal percents being one ("10" and "10.00"), in the order
 * first seen. A code's percent is written as a printed tax breakdown row's,
 * else as its first item's; where its items print it another way, that is
 * recorded (`texts`). A percent left out is another code than one given. Ids
 * are `S` and the percent for S (`S10`, `S12.5`; `S` with no percent), the
 * bare letter for Z, E, G and O (a Z, E or G with a percent other than 0 adds
 * it: `Z5`), and the code as printed, with its percent, for another category.
 * An id already taken gets `-2`, `-3`, ...
 */
class TaxCodes {
  readonly list: TaxCode[] = [];
  private readonly byKey = new Map<string, string>();
  /** Each code's percents as printed, and whether a row gave its text. */
  readonly texts = new Map<string, { printed: Set<string>; fromRow: boolean }>();

  idOf(raw: RawTax, row = false): string {
    const { category } = raw;
    const canonical = raw.percent === undefined ? undefined : canonicalPercent(raw.percent);
    const percentKey =
      category === "O" ? undefined : ZERO_RATED.has(category) ? (canonical ?? "0") : canonical;
    // One code a category and numeric percent: "10", "10.00" and "+10" are one.
    const key = `${category}|${category === "O" ? "" : raw.percent === undefined ? "none" : canonical}`;
    const known = this.byKey.get(key);
    if (known !== undefined) {
      const texts = this.texts.get(known) as { printed: Set<string>; fromRow: boolean };
      if (raw.percent !== undefined) texts.printed.add(raw.percent);
      if (row && !texts.fromRow && category !== "O") {
        texts.fromRow = true;
        const code = this.list.find((c) => c.id === known) as TaxCode;
        if (raw.percent !== undefined) code.percent = raw.percent;
      }
      return known;
    }
    const base =
      category === "O" || (ZERO_RATED.has(category) && percentKey === "0")
        ? category
        : `${category}${percentKey ?? ""}`;
    let id = base;
    for (let n = 2; this.list.some((c) => c.id === id); n++) id = `${base}-${n}`;
    const rate = Object.hasOwn(TAX_RATE_BY_CATEGORY, category)
      ? TAX_RATE_BY_CATEGORY[category as TaxCategoryCode]
      : undefined;
    const code =
      rate === undefined
        ? // Not a PINT A-NZ category: kept as printed, with a warning (W_TAX_CATEGORY).
          tidy<TaxCode>({
            id,
            category: "other",
            percent: raw.percent,
            pint_category: category as TaxCategoryCode,
          })
        : tidy<TaxCode>({ id, category: "GST", rate, percent: raw.percent });
    this.list.push(code as TaxCode);
    this.byKey.set(key, id);
    this.texts.set(id, {
      printed: new Set(raw.percent === undefined ? [] : [raw.percent]),
      fromRow: row,
    });
    return id;
  }
}

function itemTaxOf(codes: TaxCodes, raw: RawTax | undefined, row = false): ItemTax | undefined {
  return raw === undefined ? undefined : { code: codes.idOf(raw, row) };
}

/** A ChargeIndicator read as the xs:boolean it is: true or 1 a charge, false or 0 an allowance. */
function kindOf(r: Reader, el: XmlElement): "charge" | "allowance" | undefined {
  const indicator = r.one(el, cbc("ChargeIndicator"));
  if (indicator === undefined || indicator.children.some((c) => c.kind === "element")) return;
  const text = xmlTrim(textOf(indicator));
  return text === "true" || text === "1"
    ? "charge"
    : text === "false" || text === "0"
      ? "allowance"
      : undefined;
}

/**
 * The allowances and charges with a ChargeIndicator that can be read. Another is kept
 * whole, as received, out of the totals, with a warning.
 */
function readable(r: Reader, els: XmlElement[], warn: Warn): XmlElement[] {
  return els.filter((el) => {
    const indicator = r.one(el, cbc("ChargeIndicator"));
    const kind = kindOf(r, el);
    if (kind !== undefined) {
      // 1 and 0 are xs:boolean, but PINT A-NZ 1.1.4 runs ibr-082, which takes only true or false.
      const text = xmlTrim(textOf(indicator as XmlElement));
      if (text === "1" || text === "0")
        warn(
          "W_CHARGE_INDICATOR",
          `[ibr-082] ChargeIndicator "${text}" is read as ${kind === "charge" ? "true, a charge" : "false, an allowance"}: PINT A-NZ 1.1.4 takes only true or false`,
          undefined,
          "ibr-082",
        );
      return true;
    }
    warn(
      "W_CHARGE_INDICATOR",
      indicator === undefined
        ? "An allowance or charge has no ChargeIndicator: it is kept as received, out of the totals"
        : `ChargeIndicator "${textOf(indicator)}" is not true, false, 1 or 0: the allowance or charge is kept as received, out of the totals`,
    );
    return false;
  });
}

function lineAllowanceChargeOf(
  r: Reader,
  el: XmlElement,
  money: (parent: XmlElement | undefined, step: Step) => string | undefined,
): LineAllowanceCharge {
  // Only a readable one (see readable) is read.
  const kind = kindOf(r, el) as "charge" | "allowance";
  r.consume(r.one(el, cbc("ChargeIndicator")) as XmlElement);
  r.mapped++;
  return tidy<LineAllowanceCharge>({
    kind,
    reason: r.get(el, cbc("AllowanceChargeReason")),
    reason_code: r.code(el, cbc("AllowanceChargeReasonCode")),
    amount: money(el, cbc("Amount")),
    base: money(el, cbc("BaseAmount")),
    percent: plainOf(r.code(el, cbc("MultiplierFactorNumeric"))),
  }) as LineAllowanceCharge;
}

/** A line or document allowance or charge whose GST toJson writes. */
interface GstItem {
  tax: ItemTax;
  pointer: string;
  /** The line's net, or the allowance's or charge's amount. */
  net: Decimal | undefined;
  /** −1 for an allowance, whose GST comes off its rate's row. */
  sign: 1n | -1n;
}

/**
 * Write each item's GST (`tax.amount`), which UBL doesn't carry.
 *
 * Z, E, G and O items get 0. For each standard rate (the codes with its
 * category, rate and percent), each item's GST is its net × the percent ÷ 100, rounded half away from zero to
 * the decimals the document prints its GST with (`scale`; a "cent" below is one
 * of its last unit). Lines and document allowances and charges are allocated alike:
 * an allowance counts against the row, a charge for it. While the items'
 * signed sum is off the rate's breakdown GST (the sum of its rows), a cent is
 * moved on one item at a time: the items whose rounding remainder lies
 * furthest in the direction needed go first, ties by order (lines in line
 * order, then allowances and charges in document order). No item moves more
 * than one cent, so each stays within one cent of net × percent rounded, as
 * toUbl checks. When that can't reach the row, `W_LINE_GST` is
 * warned at the row and the rate's items are left with no GST. A code with
 * no breakdown row keeps the rounded figures; one with no percent, or an
 * item with no net, gets none (`W_LINE_GST`). Codes of another category get
 * none, and no warning beyond W_TAX_CATEGORY.
 */
/** -1, 0 or 1. */
function signOf(d: Decimal): number {
  return d.units < 0n ? -1 : d.units > 0n ? 1 : 0;
}

function allocateGst(
  codes: readonly TaxCode[],
  lines: readonly Line[],
  acs: readonly AllowanceCharge[],
  taxes: readonly TaxBreakdown[],
  scale: number,
  warn: Warn,
): DerivedTerm[] {
  const dec = (v: string | undefined) =>
    v === undefined ? undefined : (parseDecimal(v) ?? undefined);
  const items: GstItem[] = [];
  lines.forEach((line, i) => {
    if (line.tax !== undefined)
      items.push({
        tax: line.tax,
        pointer: `/lines/${i}/tax/amount`,
        net: dec(line.net),
        sign: 1n,
      });
  });
  acs.forEach((ac, i) => {
    if (ac.tax !== undefined)
      items.push({
        tax: ac.tax,
        pointer: `/allowances_charges/${i}/tax/amount`,
        net: dec(ac.amount),
        sign: ac.kind === "allowance" ? -1n : 1n,
      });
  });
  const cent: Decimal = { units: 1n, scale };
  const derived: DerivedTerm[] = [];
  const write = (item: GstItem, value: Decimal, reason: string) => {
    item.tax.amount = format(value);
    derived.push({ ibt: "tax.amount", value: item.tax.amount, reason, pointer: item.pointer });
  };

  // Codes of one category and percent ("10" and "10.00" alike) are one rate:
  // their items and rows are matched together, at the first code.
  const rateOf = (c: TaxCode) =>
    `${c.category}|${c.rate ?? ""}|${c.percent === undefined ? "" : canonicalPercent(c.percent)}`;
  const done = new Set<string>();
  codes.forEach((code, codeIndex) => {
    if (done.has(rateOf(code))) return;
    done.add(rateOf(code));
    const ids = new Set(codes.filter((c) => rateOf(c) === rateOf(code)).map((c) => c.id));
    const members = items.filter((item) => ids.has(item.tax.code));
    if (members.length === 0 || code.category !== "GST") return;
    if (code.rate !== "standard") {
      for (const item of members)
        write(item, round({ units: 0n, scale: 0 }, scale), `${code.rate} (${code.id}): no GST`);
      return;
    }
    const rows = taxes.flatMap((row, i) => (ids.has(row.code) ? [i] : []));
    const pointer = rows.length > 0 ? `/taxes/${rows[0]}` : `/tax_codes/${codeIndex}`;
    const percent = dec(code.percent);
    if (percent === undefined) {
      warn(
        "W_LINE_GST",
        `Tax code ${code.id} has no percent: its items' GST is not written`,
        pointer,
      );
      return;
    }
    if (members.some((item) => item.net === undefined)) {
      warn(
        "W_LINE_GST",
        `An item at ${code.id} has no net: its items' GST is not written`,
        pointer,
      );
      return;
    }
    // net × percent ÷ 100, exactly: the percent's scale grows by 2.
    const exact = members.map((item) => {
      const product = multiply(item.net as Decimal, percent);
      return { units: product.units, scale: product.scale + 2 };
    });
    const rounded = exact.map((e) => round(e, scale));
    const formula = `net × ${code.percent}%, rounded half away from zero`;
    if (rows.length === 0) {
      for (const [i, item] of members.entries())
        write(item, rounded[i] as Decimal, `${formula}; no breakdown row at ${code.id} to match`);
      return;
    }
    const rowAmounts = rows.map((i) => dec(taxes[i]?.amount));
    if (rowAmounts.some((d) => d === undefined)) {
      warn(
        "W_LINE_GST",
        `The breakdown GST at ${code.id} is not a number: its items' GST is not written`,
        pointer,
      );
      return;
    }
    const target = sum(rowAmounts as Decimal[]);
    const times = (d: Decimal, k: bigint): Decimal => ({ units: d.units * k, scale: d.scale });
    const roundedSum = sum(rounded.map((d, i) => times(d, (members[i] as GstItem).sign)));
    const gap = subtract(target, roundedSum);
    const gapCents = round(gap, scale);
    const needed = gapCents.units < 0n ? -gapCents.units : gapCents.units;
    const direction = gapCents.units < 0n ? -1n : 1n;
    // How far each item's rounding fell short in the direction needed.
    const shortfall = members.map((item, i) =>
      times(subtract(exact[i] as Decimal, rounded[i] as Decimal), direction * item.sign),
    );
    // A cent moved never gives an item a GST of the opposite sign to its net,
    // which toUbl refuses: only items whose moved GST is 0 or of the net's sign.
    const movedTo = (i: number) =>
      add(rounded[i] as Decimal, times(cent, direction * (members[i] as GstItem).sign));
    const sameSign = (i: number) => {
      const net = signOf((members[i] as GstItem).net as Decimal);
      const gst = signOf(movedTo(i));
      return gst === 0 || gst === net;
    };
    const order = members
      .map((_, i) => i)
      .filter(sameSign)
      .sort((a, b) => compare(shortfall[b] as Decimal, shortfall[a] as Decimal) || a - b);
    if (compare(gapCents, gap) !== 0 || needed > BigInt(order.length)) {
      warn(
        "W_LINE_GST",
        `The GST of the items at ${code.id}, each rounded, sums to ${format(roundedSum)}; it can't be made the breakdown's ${format(target)} by moving at most one cent an item, keeping each of its net's sign, so their GST is not written`,
        pointer,
      );
      return;
    }
    const moved = new Set(order.slice(0, Number(needed)));
    members.forEach((item, i) => {
      if (!moved.has(i)) {
        write(item, rounded[i] as Decimal, formula);
        return;
      }
      write(
        item,
        movedTo(i),
        `${formula}, then moved a cent so the items at ${code.id} sum to the breakdown GST ${format(target)}`,
      );
    });
  });
  return derived;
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

function collectUnmapped(
  r: Reader,
  onKept?: (el: XmlElement, index: number) => void,
): UnmappedFragment[] {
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
      else {
        onKept?.(child, out.length);
        out.push({ path: pathOf(r, child), xml: canonicalXml(child) });
      }
    }
  };
  walk(r.root);
  return out;
}

/** The amounts ibr-126 tests wherever they are, at both targets, and those 1.1.4 adds. */
const IBR_126_AMOUNTS = [
  "Amount",
  "BaseAmount",
  "PriceAmount",
  "LineExtensionAmount",
  "TaxExclusiveAmount",
  "TaxInclusiveAmount",
  "AllowanceTotalAmount",
  "ChargeTotalAmount",
  "PrepaidAmount",
  "PayableRoundingAmount",
  "PayableAmount",
];
const IBR_126_AMOUNTS_114 = ["PaidAmount", "PerUnitAmount"];

/** The amounts ibr-cl-03 tests the currencyID of, at both targets: its published contexts. */
const CL_03_AMOUNTS = (PUBLISHED_RULES.find((rule) => rule.id === "ibr-cl-03")?.context ?? []).map(
  (step) => (step.at(-1) as string).replace(/^cbc:/, ""),
);

/** The rule each monetary total (and the tax total's amount) is tested under as raw text. */
const RAW_TOTAL_RULES: ReadonlyMap<string, string> = new Map([
  ["PayableAmount", "ibr-091"],
  ["AllowanceTotalAmount", "ibr-121"],
  ["ChargeTotalAmount", "ibr-122"],
  ["TaxExclusiveAmount", "ibr-123"],
  ["TaxInclusiveAmount", "ibr-125"],
]);

/**
 * The rules a padded amount fails on its raw text, which its trimmed value passes:
 * aligned-ibrp-005 (any amount but a price) and, on a monetary total or the tax
 * total's amount, ibr-091 or ibr-121 to -125. Both count the characters after the
 * point (2 at 1.1.3, the currency's decimals at 1.1.4); 1.1.4's totals refuse any
 * whitespace. With no target, either version's.
 */
function rawTextRules(
  name: string,
  parent: string | undefined,
  raw: string,
  printed: string,
  currency: string | undefined,
  target: Target | undefined,
): string[] {
  const total =
    parent === "LegalMonetaryTotal"
      ? RAW_TOTAL_RULES.get(name)
      : parent === "TaxTotal" && name === "TaxAmount"
        ? "ibr-124"
        : undefined;
  const at113 = target !== "pint-aunz@1.1.4";
  const at114 = target !== "pint-aunz@1.1.3";
  const decimals = (text: string) => {
    const point = text.indexOf(".");
    return point === -1 ? 0 : text.length - point - 1;
  };
  const counts = (allowed: number) => decimals(raw) > allowed && decimals(printed) <= allowed;
  const rules: string[] = [];
  if (total !== undefined && ((at114 && /[ \t\n\r]/.test(raw)) || (at113 && counts(2))))
    rules.push(total);
  if (
    name.endsWith("Amount") &&
    !name.endsWith("PriceAmount") &&
    ((at113 && counts(currencyDecimals(currency, "pint-aunz@1.1.3"))) ||
      (at114 && counts(currencyDecimals(currency, "pint-aunz@1.1.4"))))
  )
    rules.push("aligned-ibrp-005");
  return rules;
}
