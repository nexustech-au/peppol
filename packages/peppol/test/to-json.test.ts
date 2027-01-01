/**
 * toJson: UBL → Bookkee JSON, receive-tolerant.
 *
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { BOOKKEE_VERSION, type TaxBreakdown } from "../src/document";
import { PeppolXmlError } from "../src/errors";
import { TARGETS } from "../src/targets";
import { type ToUblResult, toUbl } from "../src/to-ubl";
import { bestMs, growth, HAVE_ARTEFACTS, officialExamples, toJson, VECTORS } from "./helpers";

/** The pointers of toUbl's `unmapped` refusals for a document, each refusal's list. */
function unmappedRefusals(document: Parameters<typeof toUbl>[0]): string[][] {
  const out = toUbl(document, { target: "pint-aunz@1.1.4" });
  if (out.ok) throw new Error("expected a refusal");
  return out.refusals.filter((r) => r.rule === "unmapped").map((r) => r.pointers);
}

/** A vector's UBL, as written to `vectors/converter/out`. */
function ubl(name: string): string {
  return readFileSync(new URL(`converter/out/${name}.xml`, VECTORS), "utf8");
}

const INVOICE = ubl("payment");
const CREDIT_NOTE = ubl("credit-note-two-references");

function edit(xml: string, from: string | RegExp, to: string): string {
  const out = xml.replace(from, to);
  if (out === xml) throw new Error(`edit: ${String(from)} not found`);
  return out;
}

const codes = (xml: string) => toJson(xml).report.warnings.map((w) => w.code);

function errorCode(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    if (error instanceof PeppolXmlError) return error.code;
    throw error;
  }
  return "none";
}

describe("toJson refuses what isn't a UBL invoice or credit note", () => {
  test("another root, or Invoice in another namespace", () => {
    expect(
      errorCode(() =>
        toJson('<Order xmlns="urn:oasis:names:specification:ubl:schema:xsd:Order-2"/>'),
      ),
    ).toBe("NOT_INVOICE_OR_CREDIT_NOTE");
    expect(errorCode(() => toJson('<Invoice xmlns="urn:example"/>'))).toBe(
      "NOT_INVOICE_OR_CREDIT_NOTE",
    );
  });

  test("hostile XML is refused with its reason", () => {
    expect(
      errorCode(() => toJson(`<!DOCTYPE Invoice>${INVOICE.slice(INVOICE.indexOf("<Invoice"))}`)),
    ).toBe("XML_DOCTYPE");
    expect(errorCode(() => toJson(INVOICE, { maxBytes: 100 }))).toBe("XML_TOO_LARGE");
    expect(errorCode(() => toJson(INVOICE, { maxDepth: 3 }))).toBe("XML_TOO_DEEP");
    // Too many elements is a size limit, as the error code docs say.
    expect(errorCode(() => toJson(INVOICE, { maxElements: 10 }))).toBe("XML_TOO_LARGE");
    expect(errorCode(() => toJson("<Invoice"))).toBe("XML_NOT_WELL_FORMED");
  });
});

describe("toJson maps the document", () => {
  test("a plain invoice: header, parties, payment, totals, lines", () => {
    const { document, report, files } = toJson(new TextEncoder().encode(INVOICE), {
      target: "pint-aunz@1.1.4",
      id: "019400A0-0000-7000-B000-0000000000AB",
    });
    expect(document.bookkee).toBe(BOOKKEE_VERSION);
    expect(document.bookkee).toBe("0.3");
    expect(document.id).toBe("019400A0-0000-7000-B000-0000000000AB");
    expect(document.type).toBe("invoice");
    expect(document.number).toBe("INV-1004");
    expect(document.supplier?.endpoint).toEqual({ scheme: "0151", value: "51824753556" });
    expect(document.payment?.means?.[1]).toEqual({
      code: "30",
      account: {
        scheme: "AU:BSB",
        branch: "082-001",
        id: "87654321",
        name: "Harbour Office Supplies",
      },
    });
    expect(document.payment?.means?.[0]?.account?.scheme).toBe("AU:BSB");
    expect(document.payment?.reference).toBe("INV-1004");
    expect(document.tax_codes).toEqual([
      { id: "S10", category: "GST", rate: "standard", percent: "10" },
    ]);
    expect(document.lines).toEqual([
      {
        id: "1",
        name: "Toner cartridge",
        description: "Printer toner",
        quantity: "2",
        unit: "each",
        unit_code: "EA",
        unit_price: "89.95",
        tax: { code: "S10", amount: "17.99" },
        net: "179.90",
        total: "197.89",
      },
    ]);
    expect(document.taxes).toEqual([{ code: "S10", base: "179.90", amount: "17.99" }]);
    expect(document.totals).toMatchObject({ net: "179.90", tax: "17.99", total: "197.89" });
    expect(document).not.toHaveProperty("bookkeeping");
    expect(report.derived).toEqual([
      {
        ibt: "tax.amount",
        value: "17.99",
        reason: "net × 10%, rounded half away from zero",
        pointer: "/lines/0/tax/amount",
      },
      { ibt: "total", value: "197.89", reason: "The net plus its GST", pointer: "/lines/0/total" },
    ]);
    expect(report.direction).toBe("ubl_to_bookkee");
    expect(report.target).toBe("pint-aunz@1.1.4");
    expect(report.validation).toEqual({ engine: null, official: null });
    expect(report.warnings).toEqual([]);
    expect(files).toEqual([]);
  });

  test("the report's target is the one given, or the latest, 1.1.4", () => {
    expect(toJson(INVOICE).report.target).toBe("pint-aunz@1.1.4");
    expect(toJson(INVOICE, { target: "pint-aunz@1.1.3" }).report.target).toBe("pint-aunz@1.1.3");
    expect(JSON.stringify(toJson(INVOICE))).toBe(
      JSON.stringify(toJson(INVOICE, { target: "pint-aunz@1.1.4" })),
    );
  });

  test("a credit note: type, the due date from the first payment means, two preceding invoices", () => {
    const { document } = toJson(CREDIT_NOTE);
    expect(document.type).toBe("credit_note");
    expect(document.preceding?.map((p) => p.number)).toEqual(["INV-1001", "INV-1002"]);
    const withDue = toJson(
      edit(
        CREDIT_NOTE,
        "<cac:TaxTotal>",
        "<cac:PaymentMeans><cbc:PaymentMeansCode>30</cbc:PaymentMeansCode><cbc:PaymentDueDate>2027-01-12</cbc:PaymentDueDate><cac:PayeeFinancialAccount><cbc:ID>12345678</cbc:ID></cac:PayeeFinancialAccount></cac:PaymentMeans><cac:PaymentMeans><cbc:PaymentMeansCode>30</cbc:PaymentMeansCode><cbc:PaymentDueDate>2027-01-19</cbc:PaymentDueDate><cac:PayeeFinancialAccount><cbc:ID>12345678</cbc:ID></cac:PayeeFinancialAccount></cac:PaymentMeans><cac:TaxTotal>",
      ),
    );
    expect(withDue.document.due_date).toBe("2027-01-12");
    expect(withDue.document.ext?.["org.peppol"]?.unmapped?.map((u) => u.path)).toEqual([
      "/CreditNote/cac:PaymentMeans[2]/cbc:PaymentDueDate[1]",
    ]);
    // A kept date is read for its form where it is placed (ibr-073), and written.
    const back = toUbl(withDue.document, { target: "pint-aunz@1.1.4" }) as ToUblResult;
    expect(back.xml).toContain("<cbc:PaymentDueDate>2027-01-19</cbc:PaymentDueDate>");
  });

  test("a credit note's project is its AdditionalDocumentReference with type code 50", () => {
    const xml = edit(
      CREDIT_NOTE,
      "<cac:AccountingSupplierParty>",
      "<cac:AdditionalDocumentReference><cbc:ID>PRJ-9</cbc:ID><cbc:DocumentTypeCode>50</cbc:DocumentTypeCode></cac:AdditionalDocumentReference><cac:AccountingSupplierParty>",
    );
    const { document, report } = toJson(xml);
    expect(document.references?.project).toBe("PRJ-9");
    expect(report.preserved_unmapped).toBe(0);
  });

  test("type codes: 383 is a debit note, others are kept", () => {
    expect(toJson(edit(INVOICE, ">380<", ">383<")).document.type).toBe("debit_note");
    const other = toJson(edit(INVOICE, ">380<", ">386<")).document;
    expect(other.type).toBe("other");
    expect(other.type_code).toBe("386");
    expect(other.ext?.["org.peppol"]).not.toHaveProperty("typeCode");
    expect(toJson(INVOICE).document).not.toHaveProperty("type_code");
  });

  test("self-billing and other specifications are flagged", () => {
    const self = toJson(edit(INVOICE, ">380<", ">389<"));
    expect(self.document.ext?.["org.peppol"]?.selfBilling).toBe(true);
    expect(self.report.warnings.map((w) => w.code)).toEqual(["W_SELF_BILLING"]);
    expect(
      codes(edit(INVOICE, "urn:peppol:pint:billing-1@aunz-1", "urn:cen.eu:en16931:2017")),
    ).toEqual(["W_CUSTOMIZATION"]);
  });

  test("values are trimmed; a buyer reference of n/a is read as given", () => {
    const xml = edit(
      edit(INVOICE, "<cbc:ID>INV-1004</cbc:ID>", "<cbc:ID>\n  INV-1004 \n</cbc:ID>"),
      "<cac:OrderReference>",
      "<cbc:BuyerReference> n/a </cbc:BuyerReference><cac:OrderReference>",
    );
    const { document, report } = toJson(xml);
    expect(document.number).toBe("INV-1004");
    expect(document.references?.buyer_reference).toBe("n/a");
    expect(report.warnings).toEqual([]);
  });

  test("embedded files become attachments, with their bytes and SHA-256", () => {
    const pdf = btoa("%PDF-1.4 fictitious");
    const xml = edit(
      INVOICE,
      "<cac:AccountingSupplierParty>",
      `<cac:AdditionalDocumentReference><cbc:ID>1</cbc:ID><cac:Attachment><cbc:EmbeddedDocumentBinaryObject mimeCode="application/pdf" filename="INV-1004.pdf">${pdf}</cbc:EmbeddedDocumentBinaryObject></cac:Attachment></cac:AdditionalDocumentReference><cac:AdditionalDocumentReference><cbc:ID>2</cbc:ID><cac:Attachment><cbc:EmbeddedDocumentBinaryObject>${btoa("x")}</cbc:EmbeddedDocumentBinaryObject></cac:Attachment></cac:AdditionalDocumentReference><cac:AdditionalDocumentReference><cbc:ID>3</cbc:ID><cac:Attachment><cbc:EmbeddedDocumentBinaryObject mimeCode="image/png">not base64!</cbc:EmbeddedDocumentBinaryObject></cac:Attachment></cac:AdditionalDocumentReference><cac:AccountingSupplierParty>`,
    );
    const { document, files, report } = toJson(xml);
    expect(document.attachments).toEqual([
      {
        role: "source",
        media_type: "application/pdf",
        sha256: files[0]?.sha256 as string,
        name: "INV-1004.pdf",
      },
      {
        role: "supporting",
        media_type: "application/octet-stream",
        sha256: files[1]?.sha256 as string,
      },
    ]);
    expect(new TextDecoder().decode(files[0]?.bytes)).toBe("%PDF-1.4 fictitious");
    expect(report.warnings.map((w) => [w.code, w.path])).toEqual([
      ["W_ATTACHMENT_NOT_BASE64", undefined],
      // The second has no mimeCode, which the UBL 2.1 schema requires.
      ["W_UNMAPPED_REFUSED", report.warnings[1]?.path],
    ]);
    expect(report.warnings[1]?.detail).toContain("@mimeCode: required");
    // The ADRs themselves are kept in UBL form, so the UBL can be rebuilt.
    expect(report.preserved_unmapped).toBe(3);
    // Written back, the one with no mimeCode and the one that isn't base64
    // fail the schema, so toUbl refuses each at its kept fragment.
    const back = toUbl(document, { target: "pint-aunz@1.1.4" });
    expect(back.ok ? [] : back.refusals.map((r) => [r.rule, r.pointers])).toEqual([
      ["unmapped", ["/ext/org.peppol/unmapped/1"]],
      ["unmapped", ["/ext/org.peppol/unmapped/2"]],
    ]);
    // Without it, the one that isn't base64 is refused at its own.
    const one = structuredClone(document);
    one.ext?.["org.peppol"]?.unmapped?.splice(1, 1);
    const notBase64 = toUbl(one, { target: "pint-aunz@1.1.4" });
    expect(notBase64.ok ? [] : notBase64.refusals.map((r) => [r.rule, r.pointers])).toContainEqual([
      "unmapped",
      ["/ext/org.peppol/unmapped/1"],
    ]);
    const good = structuredClone(document);
    good.ext?.["org.peppol"]?.unmapped?.splice(1, 2);
    good.attachments = good.attachments?.slice(0, 1);
    const written = toUbl(good, { target: "pint-aunz@1.1.4" }) as ToUblResult;
    expect(written.xml).toContain('filename="INV-1004.pdf"');
  });

  test("a second tax total in the tax currency is kept unmapped", () => {
    const xml = edit(
      INVOICE,
      "<cac:LegalMonetaryTotal>",
      '<cac:TaxTotal><cbc:TaxAmount currencyID="NZD">19.50</cbc:TaxAmount></cac:TaxTotal><cac:LegalMonetaryTotal>',
    );
    const { document } = toJson(xml);
    expect(document.totals?.tax).toBe("17.99");
    expect(document.ext?.["org.peppol"]?.unmapped?.map((u) => u.path)).toEqual([
      "/Invoice/cac:TaxTotal[2]",
    ]);
  });

  test("a tax total with no breakdown is still read", () => {
    const xml = INVOICE.replace(/<cac:TaxSubtotal>[\s\S]*<\/cac:TaxSubtotal>/, "");
    expect(toJson(xml).document.totals?.tax).toBe("17.99");
  });

  test("amounts in another currency are kept with their currency", () => {
    const xml = edit(
      INVOICE,
      '<cbc:PayableAmount currencyID="AUD">',
      '<cbc:PayableAmount currencyID="NZD">',
    );
    const { document, report } = toJson(xml);
    expect(document.totals?.due).toBe("197.89");
    expect(report.warnings.filter((w) => w.code === "W_CURRENCY")).toEqual([
      {
        code: "W_CURRENCY",
        rule: "ibr-126",
        detail:
          "[ibr-126] PayableAmount 197.89 is in NZD, not the document currency AUD: its currency is kept as received",
        path: "/Invoice/cac:LegalMonetaryTotal[1]/cbc:PayableAmount[1]",
      },
    ]);
    expect(document.ext?.["org.peppol"]?.unmapped).toEqual([
      {
        path: "/Invoice/cac:LegalMonetaryTotal[1]/cbc:PayableAmount[1]/@currencyID",
        xml: 'currencyID="NZD"',
      },
    ]);
    // A kept currency is a code the library doesn't check there: refused on the way back out.
    expect(unmappedRefusals(document)).toEqual([["/ext/org.peppol/unmapped/0"]]);
  });

  describe("a ChargeIndicator, read as an xs:boolean", () => {
    const ac = ubl("allowances-charges");
    const base = toJson(ac);
    const docAcs = (xml: string) => [
      ...xml.slice(0, xml.indexOf("<cac:InvoiceLine>")).matchAll(/<cbc:ChargeIndicator>([^<]*)</g),
    ];
    // The document's first allowance or charge, and the first line's.
    const firstDoc = (xml: string, to: string) =>
      xml.replace(/<cbc:ChargeIndicator>(true|false)</, `<cbc:ChargeIndicator>${to}<`);
    const firstLine = (xml: string, to: string) => {
      const at = xml.indexOf("<cac:InvoiceLine>");
      return xml.slice(0, at) + firstDoc(xml.slice(at), to);
    };

    test("1 and 0 are true and false, warned under ibr-082", () => {
      expect(docAcs(ac).length).toBeGreaterThan(1);
      for (const edit of [firstDoc, firstLine]) {
        const from = edit === firstDoc ? ac : ac.slice(ac.indexOf("<cac:InvoiceLine>"));
        const was = /<cbc:ChargeIndicator>(true|false)</.exec(from)?.[1];
        const printed = was === "true" ? "1" : "0";
        const { document, report } = toJson(edit(ac, ` ${printed}\n`));
        expect(document).toEqual(base.document);
        expect(report.warnings).toEqual([
          ...base.report.warnings,
          {
            code: "W_CHARGE_INDICATOR",
            rule: "ibr-082",
            detail: `[ibr-082] ChargeIndicator "${printed}" is read as ${was === "true" ? "true, a charge" : "false, an allowance"}: PINT A-NZ 1.1.4 takes only true or false`,
          },
        ]);
      }
    });

    test("another is kept whole, out of the totals, with a warning", () => {
      for (const to of ["TRUE", "no", ""]) {
        const { document, report } = toJson(firstDoc(ac, to));
        // The rate's row no longer adds up without it, so no item GST is allocated.
        const noGst = (acs: readonly object[] | undefined) =>
          acs?.map((x) => ({ ...x, tax: { code: (x as { tax?: { code: string } }).tax?.code } }));
        expect(noGst(document.allowances_charges)).toEqual(
          noGst(base.document.allowances_charges?.slice(1)),
        );
        expect(document.ext?.["org.peppol"]?.unmapped?.[0]?.path).toBe(
          "/Invoice/cac:AllowanceCharge[1]",
        );
        expect(report.warnings).toContainEqual({
          code: "W_CHARGE_INDICATOR",
          detail: `ChargeIndicator "${to}" is not true, false, 1 or 0: the allowance or charge is kept as received, out of the totals`,
        });
        // The first line allowance or charge is on the line with any: kept out of
        // that line, whole, with the same warning.
        const at = (base.document.lines ?? []).findIndex((l) => l.allowances_charges?.length);
        expect(at).toBeGreaterThan(-1);
        const kept = base.document.lines?.[at]?.allowances_charges ?? [];
        const line = toJson(firstLine(ac, to));
        expect(line.document.lines?.[at]?.allowances_charges ?? []).toEqual(kept.slice(1));
        expect(line.document.ext?.["org.peppol"]?.unmapped?.map((u) => u.path)).toEqual([
          `/Invoice/cac:InvoiceLine[${at + 1}]/cac:AllowanceCharge[1]`,
        ]);
        expect(line.report.warnings).toContainEqual({
          code: "W_CHARGE_INDICATOR",
          detail: `ChargeIndicator "${to}" is not true, false, 1 or 0: the allowance or charge is kept as received, out of the totals`,
        });
      }
      const none = toJson(
        ac.replace(/<cbc:ChargeIndicator>(true|false)<\/cbc:ChargeIndicator>/, ""),
      );
      expect(none.report.warnings.map((w) => w.detail)).toContain(
        "An allowance or charge has no ChargeIndicator: it is kept as received, out of the totals",
      );
      // Out of the totals, which still count it: toUbl refuses them, as the schema
      // refuses the UBL.
      const back = toUbl(toJson(firstDoc(ac, "TRUE")).document, { target: "pint-aunz@1.1.4" });
      if (back.ok) throw new Error("expected a refusal");
      expect(back.refusals.map((r) => r.rule)).toContain("ibr-co-11");
    });
  });

  describe("a tax total in another currency", () => {
    const total = /<cac:TaxTotal>[\s\S]*?<\/cac:TaxTotal>/.exec(INVOICE)?.[0] as string;
    const inUsd = (tt: string) => tt.replaceAll('currencyID="AUD"', 'currencyID="USD"');
    const withTaxCurrency = (xml: string) =>
      edit(
        xml,
        "</cbc:DocumentCurrencyCode>",
        "</cbc:DocumentCurrencyCode><cbc:TaxCurrencyCode>USD</cbc:TaxCurrencyCode>",
      );
    const alone = inUsd(total.replace(/<cac:TaxSubtotal>[\s\S]*<\/cac:TaxSubtotal>\s*/, ""));
    const base = toJson(INVOICE).document;

    test("with a GST breakdown, before or after the document currency's: not read, and warned", () => {
      // Observed: two breakdowns fire aligned-ibrp-021; with a tax currency and no tax
      // total without a breakdown, aligned-ibrp-022 too.
      const no022 = {
        code: "W_CURRENCY",
        rule: "aligned-ibrp-022",
        detail:
          "[aligned-ibrp-022] 0 tax totals have no tax breakdown: PINT A-NZ takes 1, with a tax currency",
      };
      for (const [xml, more] of [
        [withTaxCurrency(edit(INVOICE, total, inUsd(total) + total)), [no022]],
        [withTaxCurrency(edit(INVOICE, total, total + inUsd(total))), [no022]],
        [edit(INVOICE, total, inUsd(total) + total), []],
      ] as const) {
        const { document, report } = toJson(xml);
        expect(document.taxes).toEqual(base.taxes);
        expect(document.totals?.tax).toBe(base.totals?.tax);
        expect(report.warnings.filter((w) => w.code === "W_CURRENCY")).toEqual([
          {
            code: "W_CURRENCY",
            rule: "aligned-ibrp-021",
            detail:
              "[aligned-ibrp-021] A tax total in USD has a tax breakdown: it is kept as received, and only the AUD one is read",
          },
          ...more,
        ]);
        expect(report.warnings.map((w) => w.code)).not.toContain("W_TAX_NOT_GST");
        expect(
          document.ext?.["org.peppol"]?.unmapped?.some((u) => u.xml.includes('currencyID="USD"')),
        ).toBe(true);
      }
    });

    test("as the tax total alone, as PINT A-NZ has it: no warning", () => {
      const { document, report } = toJson(withTaxCurrency(edit(INVOICE, total, total + alone)));
      expect(document.taxes).toEqual(base.taxes);
      expect(report.warnings.map((w) => w.code)).not.toContain("W_CURRENCY");
    });

    test("with no tax total in the document currency: no breakdown is read", () => {
      const { document, report } = toJson(edit(INVOICE, total, inUsd(total)));
      expect(document.taxes).toBeUndefined();
      expect(document.totals?.tax).toBeUndefined();
      expect(report.warnings.map((w) => w.code)).toContain("W_CURRENCY");
    });
  });

  test("a percent with a long run of zeros inside is read in time linear in its length", () => {
    const at = (zeros: number) =>
      ubl("allowances-charges").replace(
        "<cbc:Percent>10</cbc:Percent>",
        `<cbc:Percent>10.${"0".repeat(zeros)}1</cbc:Percent>`,
      );
    expect(toJson(at(3)).document.tax_codes.map((c) => c.percent)).toContain("10.0001");
    // 25,000 zeros in about 3.5 ms, about 15 ms on a busy 4-core machine: held under 0.25 s,
    // first: the regex it replaced took 0.6 s, and it fails here before the
    // long runs below.
    expect(bestMs(() => toJson(at(25_000)))).toBeLessThan(250);
    // 16 times the zeros: about 34 times the time (reading a long decimal isn't
    // quite linear), where the regex it replaced took about 256.
    expect(growth((n) => toJson(at(n)), 25_000, 16)).toBeLessThan(96);
    // And 400,000 zeros in about 0.12 s, about 0.6 s on a busy 4-core machine: held under 9 s.
    const long = at(400_000);
    expect(bestMs(() => toJson(long))).toBeLessThan(9000);
  }, 60_000);

  test("a tax category's percent in another xs:decimal form is one code, in the JSON form", () => {
    const plain = toJson(INVOICE).document;
    const forms = ["+10", "10.", "010", "\n10\t"];
    let n = 0;
    // Each printed percent in a different form, in turn.
    const xml = INVOICE.replace(/<cbc:Percent>10<\/cbc:Percent>/g, () => {
      const form = forms[n++ % forms.length];
      return `<cbc:Percent>${form}</cbc:Percent>`;
    });
    expect(n).toBeGreaterThan(1);
    const { document } = toJson(xml);
    expect(document.tax_codes).toEqual(plain.tax_codes);
    const back = toUbl(document, { target: "pint-aunz@1.1.4" });
    const again = toUbl(plain, { target: "pint-aunz@1.1.4" });
    expect(back.ok && again.ok && back.xml === again.xml).toBe(true);
    // "10" and "10.00" are one rate: one code, with the tax breakdown row's
    // text, and its other text recorded.
    let m = 0;
    const two = INVOICE.replace(/<cbc:Percent>10<\/cbc:Percent>/g, (x) =>
      m++ === 0 ? "<cbc:Percent>10.00</cbc:Percent>" : x,
    );
    const one = toJson(two);
    expect(one.document.tax_codes.map((c) => c.percent)).toEqual(["10.00"]);
    expect(one.report.derived.filter((d) => d.pointer === "/tax_codes/0/percent")).toEqual([
      {
        ibt: "ibt-119",
        value: "10.00",
        reason:
          "The percent is printed as 10 and 10.00, one rate: one tax code, with the tax breakdown's text",
        pointer: "/tax_codes/0/percent",
      },
    ]);
  });

  test("warnings: GST rate, tax category, arithmetic, charge indicator, differing payment ids", () => {
    expect(
      codes(edit(INVOICE, /<cbc:Percent>10<\/cbc:Percent>/g, "<cbc:Percent>15</cbc:Percent>")),
    ).toContain("W_GST_RATE");
    const k = INVOICE.replace(/<cbc:ID>S<\/cbc:ID>/g, "<cbc:ID>K</cbc:ID>");
    const read = toJson(k);
    expect(read.report.warnings).toContainEqual({
      code: "W_TAX_CATEGORY",
      detail: "Tax category K is not one PINT A-NZ uses",
      pointer: "/tax_codes/0/pint_category",
    });
    // K is outside the type's categories: kept as printed, for toUbl to refuse.
    expect(read.document.tax_codes as unknown[]).toEqual([
      { id: "K10", category: "other", percent: "10", pint_category: "K" },
    ]);
    expect(read.document.lines?.[0]?.tax).toEqual({ code: "K10" });
    expect(read.report.derived).toEqual([]);
    expect(
      codes(edit(INVOICE, ">197.89</cbc:PayableAmount>", ">198.89</cbc:PayableAmount>")),
    ).toEqual(["W_ARITH_TOTAL"]);
    const ac = ubl("allowances-charges");
    expect(
      codes(
        edit(
          ac,
          "<cbc:ChargeIndicator>false</cbc:ChargeIndicator>",
          "<cbc:ChargeIndicator>no</cbc:ChargeIndicator>",
        ),
      ),
    ).toContain("W_CHARGE_INDICATOR");
    const last = INVOICE.lastIndexOf("<cbc:PaymentID>INV-1004</cbc:PaymentID>");
    const second = `${INVOICE.slice(0, last)}<cbc:PaymentID>OTHER</cbc:PaymentID>${INVOICE.slice(last + 39)}`;
    const varied = toJson(second);
    expect(varied.report.warnings.map((w) => w.code)).toEqual(["W_PAYMENT_ID_VARIES"]);
    // The second PaymentID is kept, and written back in its own payment means.
    const back = toUbl(varied.document, { target: "pint-aunz@1.1.4" }) as ToUblResult;
    expect(back.xml).toContain("<cbc:PaymentID>OTHER</cbc:PaymentID>");
    expect(back.xml.match(/<cbc:PaymentID>/g)?.length).toBe(3);
  });

  test("BPAY as A-NZ Guidance Note 02 writes it is read back as a BPAY entry", () => {
    const { document, report } = toJson(INVOICE);
    expect(document.payment?.means?.[2]).toEqual({
      code: "BPAY",
      bpay: { biller_code: "123456", crn: "1004000017" },
    });
    // Its CRN is that entry's own PaymentID, not a differing payment reference.
    expect(report.warnings.map((w) => w.code)).not.toContain("W_PAYMENT_ID_VARIES");
    expect(document.payment?.reference).toBe("INV-1004");
    // A named account at a branch called BPAY is an ordinary account.
    const named = toJson(
      edit(
        INVOICE,
        "<cbc:ID>123456</cbc:ID>",
        "<cbc:ID>123456</cbc:ID><cbc:Name>Gully Lane Plumbing</cbc:Name>",
      ),
    );
    expect(named.document.payment?.means?.[2]?.code).toBe("30");
  });

  describe("BPAY with no CRN (issue 38)", () => {
    const payment = () =>
      structuredClone(
        JSON.parse(readFileSync(new URL("converter/payment.json", VECTORS), "utf8")).document,
      );
    const written = (d: Parameters<typeof toUbl>[0]) =>
      (toUbl(d, { target: "pint-aunz@1.1.4" }) as ToUblResult).xml;
    const bank = {
      code: "30",
      account: {
        scheme: "AU:BSB",
        branch: "062-000",
        id: "12345678",
        name: "Harbour Office Supplies",
      },
    };
    const NO_CRN = INVOICE.replace("<cbc:PaymentID>1004000017</cbc:PaymentID>", "");
    /** The nth PaymentMeans block, whitespace removed. */
    const block = (xml: string, n: number) =>
      xml.match(/<cac:PaymentMeans>[\s\S]*?<\/cac:PaymentMeans>/g)?.[n]?.replace(/\s+/g, "");
    /** NO_CRN with the BPAY entry's code replaced. */
    const bpayCode = (code: string) => {
      const at = NO_CRN.lastIndexOf("<cbc:PaymentMeansCode>30</cbc:PaymentMeansCode>");
      return `${NO_CRN.slice(0, at)}<cbc:PaymentMeansCode>${code}</cbc:PaymentMeansCode>${NO_CRN.slice(at + 47)}`;
    };
    const unmappedWarning = (path: string) => ({
      code: "W_UNMAPPED_REFUSED",
      rule: "unmapped",
      detail: `The kept fragment at ${path} can fail PINT A-NZ rules the library doesn't evaluate there (aligned-ibrp-016, aligned-ibrp-018): it is kept as received, and toUbl refuses it`,
      pointer: "/ext/org.peppol/unmapped/0",
      path,
    });

    test("a BPAY entry with no crn is read back as BPAY with no crn, and writes the same UBL", () => {
      const d = payment();
      d.payment.means[2] = { code: "BPAY", bpay: { biller_code: "123456" } };
      const xml = written(d);
      const { document, report } = toJson(xml);
      // Every means exactly: the BPAY entry has no crn key, and the others read as before.
      expect(document.payment).toEqual({
        terms: "30 days from invoice date",
        reference: "INV-1004",
        means: [
          bank,
          {
            code: "30",
            account: {
              scheme: "AU:BSB",
              branch: "082-001",
              id: "87654321",
              name: "Harbour Office Supplies",
            },
          },
          { code: "BPAY", bpay: { biller_code: "123456" } },
        ],
      });
      expect(Object.keys(document.payment?.means?.[2]?.bpay ?? {})).toEqual(["biller_code"]);
      expect(report.warnings).toEqual([]);
      expect(report.preserved_unmapped).toBe(0);
      expect(written(document)).toBe(xml);
    });

    test("a blank crn is left out by toUbl and read back as no crn", () => {
      const d = payment();
      d.payment.means[2] = { code: "BPAY", bpay: { biller_code: "123456", crn: "  " } };
      const xml = written(d);
      const none = payment();
      none.payment.means[2] = { code: "BPAY", bpay: { biller_code: "123456" } };
      expect(xml).toBe(written(none));
      const { document } = toJson(xml);
      expect(document.payment?.means?.[2]).toEqual({
        code: "BPAY",
        bpay: { biller_code: "123456" },
      });
      expect(Object.keys(document.payment?.means?.[2]?.bpay ?? {})).toEqual(["biller_code"]);
      expect(document.payment?.reference).toBe("INV-1004");
    });

    test("received UBL with code 30, branch BPAY, a biller code and no PaymentID is read as BPAY", () => {
      expect(NO_CRN).not.toContain("1004000017");
      const { document, report } = toJson(NO_CRN);
      expect(document.payment?.means?.[2]).toEqual({
        code: "BPAY",
        bpay: { biller_code: "123456" },
      });
      expect(Object.keys(document.payment?.means?.[2]?.bpay ?? {})).toEqual(["biller_code"]);
      expect(document.payment?.reference).toBe("INV-1004");
      expect(report.warnings).toEqual([]);
      expect(report.preserved_unmapped).toBe(0);
      // Written back, the entry is as received: it does not gain the reference as a PaymentID.
      const back = written(document);
      expect(block(back, 2)).toBe(block(NO_CRN, 2));
      expect(block(back, 2)).not.toContain("PaymentID");
    });

    test("a received blank PaymentID on BPAY is no crn, and is kept as received as before", () => {
      const { document, report } = toJson(
        INVOICE.replace(
          "<cbc:PaymentID>1004000017</cbc:PaymentID>",
          "<cbc:PaymentID> </cbc:PaymentID>",
        ),
      );
      expect(document.payment?.means?.[2]).toEqual({
        code: "BPAY",
        bpay: { biller_code: "123456" },
      });
      expect(document.payment?.reference).toBe("INV-1004");
      expect(report.warnings).toEqual([]);
      // The blank element is not read, so it is kept, as it was when this read as an account.
      expect(report.preserved_unmapped).toBe(1);
    });

    test("a named account at branch BPAY with no PaymentID stays a plain credit transfer", () => {
      const { document, report } = toJson(
        NO_CRN.replace(
          "<cbc:ID>123456</cbc:ID>",
          "<cbc:ID>123456</cbc:ID><cbc:Name>Example Biller</cbc:Name>",
        ),
      );
      expect(document.payment?.means?.[2]).toEqual({
        code: "30",
        account: { branch: "BPAY", id: "123456", name: "Example Biller" },
      });
      expect(document.payment?.reference).toBe("INV-1004");
      expect(report.warnings).toEqual([]);
    });

    test("a blank biller code with no PaymentID reads as code 30 alone, as before", () => {
      const { document, report } = toJson(
        NO_CRN.replace("<cbc:ID>123456</cbc:ID>", "<cbc:ID> </cbc:ID>"),
      );
      expect(document.payment?.means?.[2]).toEqual({ code: "30" });
      expect(report.warnings).toEqual([
        unmappedWarning("/Invoice/cac:PaymentMeans[3]/cac:PayeeFinancialAccount[1]"),
      ]);
    });

    test("a blank biller code with a CRN reads as BPAY with only the crn, as before", () => {
      const { document, report } = toJson(
        INVOICE.replace("<cbc:ID>123456</cbc:ID>", "<cbc:ID> </cbc:ID>"),
      );
      expect(JSON.parse(JSON.stringify(document.payment?.means?.[2]))).toEqual({
        code: "BPAY",
        bpay: { crn: "1004000017" },
      });
      expect(report.warnings).toEqual([
        unmappedWarning("/Invoice/cac:PaymentMeans[3]/cac:PayeeFinancialAccount[1]/cbc:ID[1]"),
      ]);
    });

    test("code 31 or 58, or a lowercase bpay branch, with no PaymentID stays a plain account", () => {
      for (const code of ["31", "58"]) {
        const { document, report } = toJson(bpayCode(code));
        expect(document.payment?.means?.[2]).toEqual({
          code,
          account: { branch: "BPAY", id: "123456" },
        });
        expect(report.warnings).toEqual([]);
      }
      const lower = toJson(NO_CRN.replace("<cbc:ID>BPAY</cbc:ID>", "<cbc:ID>bpay</cbc:ID>"));
      expect(lower.document.payment?.means?.[2]).toEqual({
        code: "30",
        account: { branch: "bpay", id: "123456" },
      });
      expect(lower.report.warnings).toEqual([]);
    });

    test("a no-CRN BPAY entry with a channel code and instruction note keeps both, unchanged", () => {
      const at = NO_CRN.lastIndexOf("<cbc:PaymentMeansCode>30</cbc:PaymentMeansCode>") + 47;
      const xml = `${NO_CRN.slice(0, at)}<cbc:PaymentChannelCode>ZZ</cbc:PaymentChannelCode><cbc:InstructionNote>Quote the invoice number</cbc:InstructionNote>${NO_CRN.slice(at)}`;
      const { document, report } = toJson(xml);
      expect(document.payment?.means?.[2]).toEqual({
        code: "BPAY",
        bpay: { biller_code: "123456" },
      });
      expect(report.warnings).toEqual([]);
      expect(report.preserved_unmapped).toBe(2);
      expect(block(written(document), 2)).toBe(block(xml, 2));
    });

    test("a credit note with a no-CRN BPAY entry first round-trips, due date and all", () => {
      const d = structuredClone(
        JSON.parse(
          readFileSync(new URL("converter/credit-note-two-references.json", VECTORS), "utf8"),
        ).document,
      );
      d.due_date = "2027-01-12";
      d.payment = {
        terms: "7 days",
        means: [{ code: "BPAY", bpay: { biller_code: "123456" } }, bank],
      };
      const xml = written(d);
      // The due date is written in the first means, the BPAY one.
      expect(block(xml, 0)).toBe(
        "<cac:PaymentMeans><cbc:PaymentMeansCode>30</cbc:PaymentMeansCode><cbc:PaymentDueDate>2027-01-12</cbc:PaymentDueDate><cac:PayeeFinancialAccount><cbc:ID>123456</cbc:ID><cac:FinancialInstitutionBranch><cbc:ID>BPAY</cbc:ID></cac:FinancialInstitutionBranch></cac:PayeeFinancialAccount></cac:PaymentMeans>",
      );
      const { document, report } = toJson(xml);
      expect(document.due_date).toBe("2027-01-12");
      expect(document.payment).toEqual(d.payment);
      expect(report.warnings).toEqual([]);
      expect(report.preserved_unmapped).toBe(0);
      expect(written(document)).toBe(xml);
    });

    test("BPAY with no PaymentID first: the reference is read from the next means' PaymentID", () => {
      const d = payment();
      d.payment.reference = "REF-77";
      d.payment.means = [{ code: "BPAY", bpay: { biller_code: "123456" } }, bank];
      const xml = written(d);
      expect(xml.match(/<cbc:PaymentID>[^<]*<\/cbc:PaymentID>/g)).toEqual([
        "<cbc:PaymentID>REF-77</cbc:PaymentID>",
      ]);
      const { document, report } = toJson(xml);
      expect(document.payment).toEqual({
        terms: "30 days from invoice date",
        reference: "REF-77",
        means: [{ code: "BPAY", bpay: { biller_code: "123456" } }, bank],
      });
      expect(report.warnings).toEqual([]);
    });
  });

  test("ZZZ with an account id is read as given: code, text and account, never a wallet", () => {
    const xml = edit(
      INVOICE,
      "<cac:PaymentTerms>",
      '<cac:PaymentMeans><cbc:PaymentMeansCode name="USDC on ethereum">ZZZ</cbc:PaymentMeansCode><cac:PayeeFinancialAccount><cbc:ID>0x0000000000000000000000000000000000000001</cbc:ID></cac:PayeeFinancialAccount></cac:PaymentMeans><cac:PaymentTerms>',
    );
    const { document, report } = toJson(xml);
    expect(document.payment?.means?.[3]).toEqual({
      code: "ZZZ",
      text: "USDC on ethereum",
      account: { id: "0x0000000000000000000000000000000000000001" },
    });
    expect(report.preserved_unmapped).toBe(0);
  });

  test("ZZZ named BPAY in UBL is read as an ordinary payment means, and comes back the same", () => {
    const xml = edit(
      INVOICE,
      "<cac:PaymentTerms>",
      '<cac:PaymentMeans><cbc:PaymentMeansCode name="BPAY">ZZZ</cbc:PaymentMeansCode><cbc:PaymentID>INV-1004</cbc:PaymentID><cac:PayeeFinancialAccount><cbc:ID>123456</cbc:ID></cac:PayeeFinancialAccount></cac:PaymentMeans><cac:PaymentTerms>',
    );
    const { document } = toJson(xml);
    expect(document.payment?.means?.[3]).toEqual({
      code: "ZZZ",
      text: "BPAY",
      account: { id: "123456" },
    });
    const back = toUbl(document, { target: "pint-aunz@1.1.4" }) as ToUblResult;
    expect(back.xml).toContain('<cbc:PaymentMeansCode name="BPAY">ZZZ</cbc:PaymentMeansCode>');
  });

  test("a legal registration with no scheme, and an attribute it has no field for, are kept", () => {
    const parties = ubl("parties");
    const xml = edit(
      parties,
      '<cbc:CompanyID schemeID="0151">51824753556</cbc:CompanyID>',
      '<cbc:CompanyID schemeName="x">ACN 004 085 616</cbc:CompanyID>',
    );
    const { document } = toJson(xml);
    expect(document.supplier?.identifiers?.find((i) => i.legal)).toEqual({
      value: "ACN 004 085 616",
      legal: true,
    });
    expect(document.ext?.["org.peppol"]?.unmapped).toEqual([
      {
        path: "/Invoice/cac:AccountingSupplierParty[1]/cac:Party[1]/cac:PartyLegalEntity[1]/cbc:CompanyID[1]/@schemeName",
        xml: 'schemeName="x"',
      },
    ]);
    // An AU seller's legal registration is its ABN (aligned-ibr-001-aunz).
    const refused = toUbl(document, { target: "pint-aunz@1.1.4" });
    expect(refused.ok ? [] : refused.refusals.map((r) => [r.rule, r.pointers])).toEqual([
      ["aligned-ibr-001-aunz", ["/supplier/identifiers/1/scheme"]],
    ]);
    // With its ABN as the legal registration, the kept attribute is written.
    const legal = document.supplier?.identifiers?.find((i) => i.legal);
    if (legal !== undefined) Object.assign(legal, { scheme: "AU:ABN", value: "51824753556" });
    const back = toUbl(document, { target: "pint-aunz@1.1.4" }) as ToUblResult;
    expect(back.xml).toContain(
      '<cbc:CompanyID schemeID="0151" schemeName="x">51824753556</cbc:CompanyID>',
    );
  });

  test("a seller identifier with no schemeID is an identifier with no scheme, with no warning", () => {
    const xml = edit(
      INVOICE,
      '<cbc:EndpointID schemeID="0151">51824753556</cbc:EndpointID>',
      '<cbc:EndpointID schemeID="0151">51824753556</cbc:EndpointID>' +
        "<cac:PartyIdentification><cbc:ID>SUP-0042</cbc:ID></cac:PartyIdentification>" +
        '<cac:PartyIdentification><cbc:ID schemeID="0151">51100000170</cbc:ID></cac:PartyIdentification>',
    );
    const { document, report } = toJson(xml);
    expect(document.supplier?.identifiers?.filter((i) => i.legal !== true)).toEqual([
      { value: "SUP-0042" },
      { scheme: "AU:ABN", value: "51100000170" },
    ]);
    expect(document.ext?.["org.peppol"]?.unmapped).toBeUndefined();
    expect(report.warnings).toEqual([]);
    // toUbl writes it back with no scheme, beside the other.
    const back = toUbl(document, { target: "pint-aunz@1.1.4" }) as ToUblResult;
    expect(back.ok).toBe(true);
    expect(back.xml).toMatch(
      /<cac:PartyIdentification>\s*<cbc:ID>SUP-0042<\/cbc:ID>\s*<\/cac:PartyIdentification>/,
    );
    expect(back.xml).toContain('<cbc:ID schemeID="0151">51100000170</cbc:ID>');
    expect(toJson(back.xml).document.supplier).toEqual(document.supplier);
  });

  test("an xsi:schemaLocation is kept unwarned; an attribute with a non-ASCII name is warned of as the schema refuses it", () => {
    const xml = edit(
      edit(
        INVOICE,
        '<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2"',
        '<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2" ' +
          'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="urn:x x.xsd"',
      ),
      "<cbc:ID>INV-1004</cbc:ID>",
      '<cbc:ID é="1">INV-1004</cbc:ID>',
    );
    const { document, report } = toJson(xml);
    const kept = document.ext?.["org.peppol"]?.unmapped ?? [];
    expect(kept).toEqual([
      {
        path: "/Invoice/@Q{http://www.w3.org/2001/XMLSchema-instance}schemaLocation",
        xml: 'Q{http://www.w3.org/2001/XMLSchema-instance}schemaLocation="urn:x x.xsd"',
      },
      { path: "/Invoice/cbc:ID[1]/@é", xml: 'é="1"' },
    ]);
    expect(report.warnings.map((w) => [w.code, w.rule, w.pointer, w.detail])).toEqual([
      [
        "W_UNMAPPED_REFUSED",
        "unmapped",
        "/ext/org.peppol/unmapped/1",
        "The kept fragment at /Invoice/cbc:ID[1]/@é isn't what the UBL 2.1 schema allows (cbc:ID/@é: not an attribute of Identifier): it is kept as received, and toUbl refuses it",
      ],
    ]);
    expect(unmappedRefusals(document)).toEqual([["/ext/org.peppol/unmapped/1"]]);
  });

  test("a blank schemeID counts as none, and is kept as received", () => {
    const xml = edit(
      INVOICE,
      '<cbc:EndpointID schemeID="0151">51824753556</cbc:EndpointID>',
      '<cbc:EndpointID schemeID="0151">51824753556</cbc:EndpointID>' +
        '<cac:PartyIdentification><cbc:ID schemeID=" ">SUP-0042</cbc:ID></cac:PartyIdentification>',
    );
    const { document, report } = toJson(xml);
    expect(document.supplier?.identifiers?.filter((i) => i.legal !== true)).toEqual([
      { value: "SUP-0042" },
    ]);
    // The blank attribute isn't read: it's kept, as a code toUbl refuses under `unmapped`.
    expect(report.warnings.map((w) => [w.code, w.rule, w.pointer])).toEqual([
      ["W_UNMAPPED_REFUSED", "unmapped", "/ext/org.peppol/unmapped/0"],
    ]);
    expect(document.ext?.["org.peppol"]?.unmapped?.map((u) => u.xml)).toEqual(['schemeID=" "']);
    expect(unmappedRefusals(document)).toEqual([["/ext/org.peppol/unmapped/0"]]);
    const buyer = edit(
      INVOICE,
      /(<cac:AccountingCustomerParty>\s*<cac:Party>\s*<cbc:EndpointID[^>]*>[^<]*<\/cbc:EndpointID>)/,
      '$1<cac:PartyIdentification><cbc:ID schemeID="">CUST-7</cbc:ID></cac:PartyIdentification>',
    );
    expect(toJson(buyer).document.buyer?.identifiers).toContainEqual({
      scheme: "seller_assigned",
      value: "CUST-7",
    });
  });

  test("a buyer identifier with no schemeID is still the seller-assigned one", () => {
    const xml = edit(
      INVOICE,
      /(<cac:AccountingCustomerParty>\s*<cac:Party>\s*<cbc:EndpointID[^>]*>[^<]*<\/cbc:EndpointID>)/,
      "$1<cac:PartyIdentification><cbc:ID>CUST-7</cbc:ID></cac:PartyIdentification>",
    );
    const { document, report } = toJson(xml);
    expect(document.buyer?.identifiers).toContainEqual({
      scheme: "seller_assigned",
      value: "CUST-7",
    });
    expect(document.references?.customer_account).toBe("CUST-7");
    expect(report.warnings).toEqual([]);
  });

  test.skipIf(!HAVE_ARTEFACTS)(
    "official seller identifiers with no scheme are read with none",
    () => {
      let unschemed = 0;
      for (const example of officialExamples()) {
        const { document } = toJson(example.xml);
        for (const id of document.buyer?.identifiers ?? []) expect(id.scheme).toBeDefined();
        unschemed += (document.supplier?.identifiers ?? []).filter(
          (id) => id.legal !== true && id.scheme === undefined,
        ).length;
      }
      // Every 1.1.3 and 1.1.4 AU seller example that prints its id with no scheme: one each.
      expect(unschemed).toBe(24);
    },
  );

  test("a one-cent gap in a total is warned", () => {
    const xml = edit(
      edit(INVOICE, ">197.89</cbc:TaxInclusiveAmount>", ">197.90</cbc:TaxInclusiveAmount>"),
      ">197.89</cbc:PayableAmount>",
      ">197.90</cbc:PayableAmount>",
    );
    expect(toJson(xml).report.warnings).toEqual([
      {
        code: "W_ARITH_TOTAL",
        rule: "ibr-co-15",
        detail: "[ibr-co-15] /totals/total is 197.90; the formula gives 197.89",
        pointer: "/totals/total",
      },
    ]);
    // A larger gap reads the same way.
    const far = edit(
      edit(INVOICE, ">197.89</cbc:TaxInclusiveAmount>", ">197.92</cbc:TaxInclusiveAmount>"),
      ">197.89</cbc:PayableAmount>",
      ">197.92</cbc:PayableAmount>",
    );
    expect(toJson(far).report.warnings.map((w) => w.detail)).toEqual([
      "[ibr-co-15] /totals/total is 197.92; the formula gives 197.89",
    ]);
    // No gap, no warning.
    expect(codes(INVOICE)).toEqual([]);
  });

  test("the issue's GST-inclusive example: net 9.14, GST 0.90, total 10.05", () => {
    // The issue's totals (three lines of 3.35 including GST), set on the test invoice.
    let xml = INVOICE.replace(/>179\.90</g, ">9.14<").replace(/>17\.99</g, ">0.90<");
    xml = xml.replace(/>197\.89</g, ">10.05<");
    const gap = toJson(xml).report.warnings.filter((w) => w.detail.startsWith("[ibr-co-15]"));
    expect(gap).toEqual([
      {
        code: "W_ARITH_TOTAL",
        rule: "ibr-co-15",
        detail: "[ibr-co-15] /totals/total is 10.05; the formula gives 10.04",
        pointer: "/totals/total",
      },
    ]);
  });

  test("an amount in any xs:decimal form is read in the JSON form, every decimal place kept", () => {
    const xml = edit(
      edit(
        INVOICE,
        '<cbc:PriceAmount currencyID="AUD">89.95</cbc:PriceAmount>',
        '<cbc:PriceAmount currencyID="AUD">+89.95</cbc:PriceAmount>',
      ),
      '<cbc:PayableAmount currencyID="AUD">197.89</cbc:PayableAmount>',
      '<cbc:PrepaidAmount currencyID="AUD">0.</cbc:PrepaidAmount><cbc:PayableAmount currencyID="AUD">0197.89</cbc:PayableAmount>',
    );
    const { document, report } = toJson(xml);
    expect(document.lines?.[0]?.unit_price).toBe("89.95");
    expect(document.totals?.paid).toBe("0");
    expect(document.totals?.due).toBe("197.89");
    expect(report.warnings).toEqual([]);
    const back = toUbl(document, { target: "pint-aunz@1.1.4" });
    if (!back.ok) throw new Error(JSON.stringify(back.refusals));
    for (const printed of [">89.95<", ">0<", ">197.89<"]) expect(back.xml).toContain(printed);
    // Quantities, base quantities and allowance percents too.
    const quantity = edit(INVOICE, /(<cbc:InvoicedQuantity[^>]*>)([^<]+)</, "$1+$2<");
    const q = toJson(quantity).document.lines?.[0]?.quantity as string;
    expect(q.startsWith("+")).toBe(false);
    expect(q).toBe(toJson(INVOICE).document.lines?.[0]?.quantity as string);
    // Outer XML whitespace aside only: a no-break space isn't one, and is kept for toUbl.
    const nbsp = edit(INVOICE, ">89.95</cbc:PriceAmount>", ">89.95\u00a0</cbc:PriceAmount>");
    expect(toJson(nbsp).document.lines?.[0]?.unit_price).toBe("89.95\u00a0");
    const spaced = edit(INVOICE, ">89.95</cbc:PriceAmount>", ">\n 89.95\t</cbc:PriceAmount>");
    expect(toJson(spaced).document.lines?.[0]?.unit_price).toBe("89.95");
    // What isn't a decimal at all is still copied as printed.
    const bad = edit(INVOICE, ">89.95</cbc:PriceAmount>", ">about 90</cbc:PriceAmount>");
    expect(toJson(bad).document.lines?.[0]?.unit_price).toBe("about 90");
  });

  test('payment terms of "n/a" are kept as given, with no warning', () => {
    const terms = (note: string) =>
      edit(
        INVOICE,
        "<cbc:Note>30 days from invoice date</cbc:Note>",
        `<cbc:Note>${note}</cbc:Note>`,
      );
    for (const note of ["n/a", "N/A", "Net 30"]) {
      const { document, report } = toJson(terms(note));
      expect(document.payment?.terms).toBe(note);
      expect(report.warnings).toEqual([]);
    }
    // toUbl writes "n/a" back as given.
    const back = toUbl(toJson(terms("n/a")).document, { target: "pint-aunz@1.1.4" }) as ToUblResult;
    expect(back.xml).toMatch(/<cac:PaymentTerms>\s*<cbc:Note>n\/a<\/cbc:Note>/);
  });

  describe("the seller's GST id", () => {
    const sellerTax = (value: string) =>
      toJson(
        edit(
          INVOICE,
          /(<cac:AccountingSupplierParty>[\s\S]*?<cac:PartyTaxScheme>\s*<cbc:CompanyID>)[^<]*/,
          `$1${value}`,
        ),
      ).document.supplier;

    test("a valid ABN is kept as received, for the seller and the buyer", () => {
      for (const printed of ["51 100 000 170", "ABN 51100000170", "51100000170"]) {
        expect(sellerTax(printed)?.tax_id).toEqual({ scheme: "AU:ABN", value: printed });
        const buyer = toJson(
          edit(
            INVOICE,
            /(<cac:AccountingCustomerParty>[\s\S]*?<cac:PartyTaxScheme>\s*<cbc:CompanyID>)[^<]*/,
            `$1${printed.replace("51100000170", "89111111111").replace("51 100 000 170", "89 111 111 111")}`,
          ),
        ).document.buyer;
        expect(buyer?.tax_id?.value).toBe(
          printed.replace("51100000170", "89111111111").replace("51 100 000 170", "89 111 111 111"),
        );
      }
      // Not a valid ABN: kept as printed too.
      expect(sellerTax("51 100 000 171")?.tax_id).toEqual({
        scheme: "AU:ABN",
        value: "51 100 000 171",
      });
    });

    test("an ABN with a GST branch number is an ABN, kept as received, spaced or not", () => {
      const noCountry = (value: string) =>
        toJson(
          edit(
            edit(
              INVOICE,
              /(<cac:AccountingSupplierParty>[\s\S]*?<cac:PartyTaxScheme>\s*<cbc:CompanyID>)[^<]*/,
              `$1${value}`,
            ),
            /(<cac:AccountingSupplierParty>[\s\S]*?)<cac:Country>[\s\S]*?<\/cac:Country>/,
            "$1",
          ),
        ).document.supplier;
      for (const printed of ["51100000170002", "51 100 000 170 002"]) {
        const supplier = sellerTax(printed);
        expect(supplier?.tax_id).toEqual({ scheme: "AU:ABN", value: printed });
        expect(supplier?.identifiers?.map((i) => i.scheme)).not.toContain("AU:GST_BRANCH");
        // An ABN by its digits, with no country to say so.
        expect(noCountry(printed)?.tax_id).toEqual({ scheme: "AU:ABN", value: printed });
      }
      // The first 11 digits not a valid ABN, with no country: not read as one.
      expect(noCountry("51100000171002")?.tax_id).toEqual({
        scheme: "TAX",
        value: "51100000171002",
      });
    });
  });

  test("any document currency is read as stated", () => {
    const nzd = INVOICE.replaceAll('"AUD"', '"NZD"').replace(
      "<cbc:DocumentCurrencyCode>AUD<",
      "<cbc:DocumentCurrencyCode>NZD<",
    );
    expect(toJson(nzd).document.currency).toBe("NZD");
    // An option the converter doesn't take changes nothing.
    expect(toJson(INVOICE, { currencies: ["NZD"] } as never).document.currency).toBe("AUD");
    const none = edit(INVOICE, /<cbc:DocumentCurrencyCode>AUD<\/cbc:DocumentCurrencyCode>/, "");
    expect(toJson(none).document).not.toHaveProperty("currency");
  });

  describe("taxes other than GST", () => {
    const WET =
      '<cac:TaxSubtotal><cbc:TaxableAmount currencyID="AUD">179.90</cbc:TaxableAmount>' +
      '<cbc:TaxAmount currencyID="AUD">29.00</cbc:TaxAmount><cac:TaxCategory><cbc:ID>S</cbc:ID>' +
      "<cbc:Percent>29</cbc:Percent><cac:TaxScheme><cbc:ID>WET</cbc:ID></cac:TaxScheme></cac:TaxCategory></cac:TaxSubtotal>";
    const GST_ROW: TaxBreakdown = { code: "S10", base: "179.90", amount: "17.99" };
    const total = (xml: string, amount: string) =>
      edit(
        edit(xml, ">197.89</cbc:TaxInclusiveAmount>", `>${amount}</cbc:TaxInclusiveAmount>`),
        ">197.89</cbc:PayableAmount>",
        `>${amount}</cbc:PayableAmount>`,
      );

    test("a WET subtotal in the GST tax total is kept out of the GST taxes and sums", () => {
      const xml = total(
        edit(
          edit(
            INVOICE,
            '<cbc:TaxAmount currencyID="AUD">17.99</cbc:TaxAmount>',
            '<cbc:TaxAmount currencyID="AUD">46.99</cbc:TaxAmount>',
          ),
          "</cac:TaxSubtotal>",
          `</cac:TaxSubtotal>${WET}`,
        ),
        "226.89",
      );
      const { document, report } = toJson(xml);
      expect(document.taxes).toEqual([GST_ROW]);
      // The printed tax total is copied as printed; it is the GST rows plus the WET, so no ibr-co-14.
      expect(document.totals?.tax).toBe("46.99");
      const path = "/Invoice/cac:TaxTotal[1]/cac:TaxSubtotal[2]";
      expect(document.ext?.["org.peppol"]?.unmapped?.map((u) => u.path)).toEqual([path]);
      expect(report.warnings).toEqual([
        {
          code: "W_TAX_NOT_GST",
          rule: "aligned-ibrp-047-aunz",
          detail:
            "A WET subtotal in category S of 29.00 is not GST: kept as received, out of the GST taxes",
          pointer: "/taxes",
          path,
        },
        // A row in another scheme fails the GST rate rule, and with tax, the GST
        // amount rule too (observed).
        {
          code: "W_TAX_NOT_GST",
          rule: "aligned-ibrp-048-aunz",
          detail:
            "[aligned-ibrp-048-aunz] A WET subtotal in category S of 29.00 is not GST: its rate isn't a GST rate",
          pointer: "/taxes",
          path,
        },
        {
          code: "W_TAX_NOT_GST",
          rule: "aligned-ibrp-051-aunz",
          detail:
            "[aligned-ibrp-051-aunz] A WET subtotal in category S of 29.00 is not GST: its tax amount isn't GST on its taxable amount",
          pointer: "/taxes",
          path,
        },
      ]);
      // A tax total that is neither the GST rows nor the GST rows and the others still fails ibr-co-14.
      const off = edit(xml, ">46.99</cbc:TaxAmount>", ">47.99</cbc:TaxAmount>");
      expect(toJson(off).report.warnings.map((w) => w.rule)).toContain("ibr-co-14");
    });

    test("the GST tax total is read wherever it sits", () => {
      const xml = edit(
        INVOICE,
        "<cac:TaxTotal>",
        `<cac:TaxTotal><cbc:TaxAmount currencyID="AUD">29.00</cbc:TaxAmount>${WET}</cac:TaxTotal><cac:TaxTotal>`,
      );
      const { document, report } = toJson(xml);
      expect(document.taxes).toEqual([GST_ROW]);
      expect(document.totals?.tax).toBe("17.99");
      expect(document.ext?.["org.peppol"]?.unmapped?.map((u) => u.path)).toEqual([
        "/Invoice/cac:TaxTotal[1]",
      ]);
      // Two tax totals with a breakdown: aligned-ibrp-021, as the validator fires;
      // ibr-co-15, which reads the first tax total, the WET one (observed); and,
      // at 1.1.4, ibr-sr-65 on two tax totals in the document currency.
      expect(report.warnings.map((w) => [w.code, w.path ?? w.rule])).toEqual([
        ["W_CURRENCY", "aligned-ibrp-021"],
        ["W_ARITH_TOTAL", "ibr-co-15"],
        ["W_TAX_NOT_GST", "/Invoice/cac:TaxTotal[1]/cac:TaxSubtotal[1]"],
        ["W_TAX_NOT_GST", "/Invoice/cac:TaxTotal[1]/cac:TaxSubtotal[1]"],
        ["W_TAX_NOT_GST", "/Invoice/cac:TaxTotal[1]/cac:TaxSubtotal[1]"],
        ["W_CURRENCY", "/Invoice/cbc:DocumentCurrencyCode[1]"],
      ]);
    });

    test("with no GST breakdown at all: another scheme's subtotal kept whole, a GST one in another category read, each warned", () => {
      // A VAT scheme; WET only: kept as received, the taxes hold no row, and
      // toUbl adds none, as a breakdown was printed, naming what the kept rows
      // fail (047, 048, 051). All category K, in GST: read into the taxes, as
      // nothing is rewritten, and toUbl refuses the K code, which the
      // document types don't allow.
      const cases = [
        {
          xml: INVOICE.replace(/<cbc:ID>S<\/cbc:ID>/g, "<cbc:ID>K</cbc:ID>"),
          detail: "A GST subtotal in category K of 17.99 is not GST",
          rule: undefined,
        },
        {
          xml: INVOICE.replace(
            /(<cac:TaxSubtotal>[\s\S]*?<cac:TaxScheme>\s*<cbc:ID>)GST</,
            "$1VAT<",
          ),
          detail: "A VAT subtotal in category S of 17.99 is not GST",
          rule: "aligned-ibrp-047-aunz",
        },
        {
          xml: INVOICE.replace(
            /<cac:TaxSubtotal>[\s\S]*<\/cac:TaxSubtotal>/,
            WET.replace(">29.00<", ">17.99<").replace(">29<", ">10<"),
          ),
          detail: "A WET subtotal in category S of 17.99 is not GST",
          rule: "aligned-ibrp-047-aunz",
        },
      ];
      const path = "/Invoice/cac:TaxTotal[1]/cac:TaxSubtotal[1]";
      for (const c of cases) {
        const { document, report } = toJson(c.xml);
        expect(document.totals?.tax).toBe("17.99");
        if (c.rule === undefined) {
          expect(document.taxes).toEqual([{ code: "K10", base: "179.90", amount: "17.99" }]);
          expect(document.ext?.["org.peppol"]?.unmapped).toBeUndefined();
          expect(report.warnings.filter((w) => w.code === "W_TAX_NOT_GST")).toEqual([
            {
              code: "W_TAX_NOT_GST",
              detail: `${c.detail}: no GST breakdown is printed, so it is read as the tax breakdown`,
              pointer: "/taxes/0",
            },
          ]);
          const back = toUbl(document, { target: "pint-aunz@1.1.4" });
          if (back.ok) throw new Error("expected the K code to be refused");
          expect(back.refusals.map((x) => x.pointers)).toEqual([["/tax_codes/0/pint_category"]]);
          continue;
        }
        expect(document.taxes).toBeUndefined();
        expect(document.ext?.["org.peppol"]?.unmapped?.map((f) => f.path)).toEqual([path]);
        expect(
          report.warnings
            .filter((w) => w.code === "W_TAX_NOT_GST")
            .map((w) => [w.rule, w.detail, w.pointer, w.path]),
        ).toEqual([
          [c.rule, `${c.detail}: kept as received, out of the GST taxes`, "/taxes", path],
          // In another scheme, with tax: 048 and 051 too (observed).
          [
            "aligned-ibrp-048-aunz",
            `[aligned-ibrp-048-aunz] ${c.detail}: its rate isn't a GST rate`,
            "/taxes",
            path,
          ],
          [
            "aligned-ibrp-051-aunz",
            `[aligned-ibrp-051-aunz] ${c.detail}: its tax amount isn't GST on its taxable amount`,
            "/taxes",
            path,
          ],
        ]);
        const back = toUbl(document, { target: "pint-aunz@1.1.4" });
        if (back.ok) throw new Error("expected a refusal");
        expect(back.refusals.map((x) => [x.rule, x.reason, x.pointers])).toEqual([
          ["aligned-ibrp-047-aunz", "tax_not_gst", ["/ext/org.peppol/unmapped/0"]],
          ["aligned-ibrp-048-aunz", "tax_not_gst", ["/ext/org.peppol/unmapped/0"]],
          ["aligned-ibrp-051-aunz", "tax_not_gst", ["/ext/org.peppol/unmapped/0"]],
        ]);
      }
      // A WET row in category E beside S lines: no row in S, in any scheme (s-01).
      const e = toJson(
        INVOICE.replace(
          /<cac:TaxSubtotal>[\s\S]*<\/cac:TaxSubtotal>/,
          WET.replace(">29.00<", ">0.00<").replace(
            /<cbc:ID>S<\/cbc:ID>\s*<cbc:Percent>29</,
            "<cbc:ID>E</cbc:ID><cbc:Percent>0<",
          ),
        ),
      ).document;
      const eBack = toUbl(e, { target: "pint-aunz@1.1.4" });
      if (eBack.ok) throw new Error("expected a refusal");
      expect(eBack.refusals.find((x) => x.rule === "aligned-ibrp-s-01-aunz")).toEqual({
        rule: "aligned-ibrp-s-01-aunz",
        reason: "missing_term",
        kind: "structural",
        pointers: (e.lines ?? []).map((_, i) => `/lines/${i}/tax`),
        message: `The tax breakdown has no row in category S, which ${(e.lines ?? []).length === 1 ? "an item is" : "items are"} in: it holds only rows in another tax scheme, kept as received`,
      });
      // A document allowance in S too: at it as well.
      e.allowances_charges = [
        {
          kind: "allowance",
          reason: "Discount",
          amount: "1.00",
          tax: { code: e.lines?.[0]?.tax.code as string },
        },
      ];
      const withAc = toUbl(e, { target: "pint-aunz@1.1.4" });
      expect(
        withAc.ok ? [] : withAc.refusals.find((x) => x.rule === "aligned-ibrp-s-01-aunz")?.pointers,
      ).toEqual([...(e.lines ?? []).map((_, i) => `/lines/${i}/tax`), "/allowances_charges/0/tax"]);
    });

    test("a WET tax total of its own is never in the document total (ibr-co-15)", () => {
      // ibr-co-15 reads the first tax total in the document currency (observed):
      // with the WET one first, net + WET holds, and net + GST + WET doesn't.
      const withWet = edit(
        INVOICE,
        "<cac:TaxTotal>",
        `<cac:TaxTotal><cbc:TaxAmount currencyID="AUD">29.00</cbc:TaxAmount>${WET}</cac:TaxTotal><cac:TaxTotal>`,
      );
      // W_CURRENCY: aligned-ibrp-021, and ibr-sr-65 at 1.1.4 (two in the document currency).
      expect(codes(total(withWet, "208.90"))).toEqual([
        "W_CURRENCY",
        "W_TAX_NOT_GST",
        "W_TAX_NOT_GST",
        "W_TAX_NOT_GST",
        "W_CURRENCY",
      ]);
      expect(codes(total(withWet, "226.89"))).toContain("W_ARITH_TOTAL");
      // With it second, net + GST holds, and net + GST + WET doesn't.
      const after = edit(
        INVOICE,
        "</cac:TaxTotal>",
        `</cac:TaxTotal><cac:TaxTotal><cbc:TaxAmount currencyID="AUD">29.00</cbc:TaxAmount>${WET}</cac:TaxTotal>`,
      );
      expect(codes(after)).not.toContain("W_ARITH_TOTAL");
      expect(codes(total(after, "226.89"))).toContain("W_ARITH_TOTAL"); // With no document total, there is nothing for ibr-co-15 to compare.
      const noTotal = withWet.replace(
        /<cbc:TaxInclusiveAmount[^>]*>[^<]*<\/cbc:TaxInclusiveAmount>/,
        "",
      );
      expect(toJson(noTotal).report.warnings.map((w) => w.rule)).not.toContain("ibr-co-15");
    });
  });

  test("warnings from a PINT rule name it in rule", () => {
    const line = toJson(edit(INVOICE, ">89.95</cbc:PriceAmount>", ">89.97</cbc:PriceAmount>"));
    expect(line.report.warnings.map((w) => [w.code, w.rule])).toEqual([
      ["W_ARITH_LINE", "aligned-ibrp-053"],
    ]);
    const totalGap = toJson(
      edit(INVOICE, ">197.89</cbc:PayableAmount>", ">198.89</cbc:PayableAmount>"),
    );
    expect(totalGap.report.warnings.map((w) => [w.code, w.rule])).toEqual([
      ["W_ARITH_TOTAL", "ibr-co-16"],
    ]);
    // A warning that comes from no PINT rule has none.
    const plain = toJson(
      edit(
        ubl("allowances-charges"),
        "<cbc:ChargeIndicator>false</cbc:ChargeIndicator>",
        "<cbc:ChargeIndicator>no</cbc:ChargeIndicator>",
      ),
    );
    const indicator = plain.report.warnings.find((w) => w.code === "W_CHARGE_INDICATOR");
    expect(indicator).toBeDefined();
    expect(indicator).not.toHaveProperty("rule");
  });

  test("an ABN or GLN that fails its check is warned W_IDENTIFIER, read under its code's scheme", () => {
    const sellerId = (icd: string, value: string) =>
      edit(
        INVOICE,
        /(<cac:AccountingSupplierParty>\s*<cac:Party>\s*<cbc:EndpointID[^>]*>[^<]*<\/cbc:EndpointID>)/,
        `$1<cac:PartyIdentification><cbc:ID schemeID="${icd}">${value}</cbc:ID></cac:PartyIdentification>`,
      );
    const cases = [
      ["0151", "51824753557", "AU:ABN", "ibr-120"],
      ["0151", "51824753556", "AU:ABN", undefined],
      ["0088", "9429000000001", "NZ:NZBN", "ibr-068"],
      ["0088", "9429000000000", "NZ:NZBN", undefined],
      ["0088", "4012345000000", "GLN", "ibr-068"],
      ["0088", "4012345000009", "GLN", undefined],
    ] as const;
    for (const [icd, value, scheme, rule] of cases) {
      const { document, report } = toJson(sellerId(icd, value));
      expect(document.supplier?.identifiers?.[0]).toEqual({ scheme, value });
      const warned = report.warnings.filter((w) => w.code === "W_IDENTIFIER");
      expect(warned.map((w) => [w.rule, w.path])).toEqual(
        rule === undefined
          ? []
          : [
              [
                rule,
                "/Invoice/cac:AccountingSupplierParty[1]/cac:Party[1]/cac:PartyIdentification[1]/cbc:ID[1]",
              ],
            ],
      );
    }
  });

  test("an AU or NZ seller's address, identifier and legal id read alike: as given, a failed check warned", () => {
    // The seller's EndpointID, PartyIdentification ID and legal CompanyID, all
    // under one ICD code, one of them `bad`.
    const sellerIds = (xml: string, icd: string, good: string, bad: string, where: string) => {
      const from = xml.indexOf("<cac:AccountingSupplierParty>");
      const to = xml.indexOf("</cac:AccountingSupplierParty>");
      const v = (at: string) => (where === at ? bad : good);
      const party = xml
        .slice(from, to)
        .replace(
          /<cbc:EndpointID schemeID="\d+">[^<]*</,
          `<cbc:EndpointID schemeID="${icd}">${v("endpoint")}<`,
        )
        .replace(
          /(<cac:PartyIdentification>\s*)<cbc:ID schemeID="\d+">[^<]*</,
          `$1<cbc:ID schemeID="${icd}">${v("id")}<`,
        )
        .replace(
          /(<cac:PartyLegalEntity>[\s\S]*?)<cbc:CompanyID schemeID="\d+">[^<]*</,
          `$1<cbc:CompanyID schemeID="${icd}">${v("legal")}<`,
        );
      return xml.slice(0, from) + party + xml.slice(to);
    };
    const PARTY = "/Invoice/cac:AccountingSupplierParty[1]/cac:Party[1]";
    const paths = {
      endpoint: [`${PARTY}/cbc:EndpointID[1]`, "EndpointID"],
      id: [`${PARTY}/cac:PartyIdentification[1]/cbc:ID[1]`, "ID"],
      legal: [`${PARTY}/cac:PartyLegalEntity[1]/cbc:CompanyID[1]`, "CompanyID"],
    } as const;
    const countries = [
      [
        "AU",
        ubl("parties"),
        "0151",
        "AU:ABN",
        "51824753556",
        "51824753557",
        "ibr-120",
        "ABN: 11 digits",
      ],
      [
        "NZ",
        ubl("nz-seller"),
        "0088",
        "NZ:NZBN",
        "9429000000017",
        "9429000000018",
        "ibr-068",
        "GLN: digits",
      ],
    ] as const;
    for (const [country, xml, icd, scheme, good, bad, rule, what] of countries) {
      for (const where of ["none", "endpoint", "id", "legal"] as const) {
        const { document, report } = toJson(sellerIds(xml, icd, good, bad, where));
        const v = (at: string) => (where === at ? bad : good);
        expect({ country, where, endpoint: document.supplier?.endpoint }).toEqual({
          country,
          where,
          endpoint: { scheme: icd, value: v("endpoint") },
        });
        expect({ country, where, ids: document.supplier?.identifiers }).toEqual({
          country,
          where,
          ids: [
            { scheme, value: v("id") },
            { scheme, value: v("legal"), legal: true },
          ],
        });
        const warned = report.warnings.filter((w) => w.code === "W_IDENTIFIER");
        expect({ country, where, warned }).toEqual({
          country,
          where,
          warned:
            where === "none"
              ? []
              : [
                  {
                    code: "W_IDENTIFIER",
                    rule,
                    detail: `[${rule}] ${paths[where][1]} ${bad} (schemeID ${icd}) isn't a valid ${what} with its check digit; it is read as given`,
                    path: paths[where][0],
                  },
                ],
        });
      }
    }
  });

  test("an identifier is trimmed of XML whitespace only: a no-break space is kept, and warned", () => {
    const xml = edit(
      INVOICE,
      ">51824753556</cbc:EndpointID>",
      ">51824753556\u00a0</cbc:EndpointID>",
    );
    const { document, report } = toJson(xml);
    expect(document.supplier?.endpoint?.value).toBe("51824753556\u00a0");
    expect(report.warnings.map((w) => [w.code, w.rule])).toContainEqual([
      "W_IDENTIFIER",
      "ibr-120",
    ]);
    const spaced = toJson(
      edit(INVOICE, ">51824753556</cbc:EndpointID>", ">\n 51824753556\t</cbc:EndpointID>"),
    );
    expect(spaced.document.supplier?.endpoint?.value).toBe("51824753556");
    expect(spaced.report.warnings).toEqual([]);
  });

  test("an amount in another currency is warned wherever ibr-126 tests it, kept amounts too, by target", () => {
    const cases = [
      [
        edit(
          INVOICE,
          /(<cbc:PriceAmount[^>]*>[^<]*<\/cbc:PriceAmount>)/,
          '$1<cac:AllowanceCharge><cbc:ChargeIndicator>false</cbc:ChargeIndicator><cbc:Amount currencyID="NZD">1.00</cbc:Amount><cbc:BaseAmount currencyID="NZD">10.00</cbc:BaseAmount></cac:AllowanceCharge>',
        ),
        ["cac:AllowanceCharge[1]/cbc:Amount[1]", "cac:AllowanceCharge[1]/cbc:BaseAmount[1]"],
        true,
      ],
      [
        edit(
          INVOICE,
          /(<cac:TaxSubtotal>[\s\S]*?)(<cac:TaxCategory>)/,
          '$1<cbc:PerUnitAmount currencyID="NZD">1.00</cbc:PerUnitAmount>$2',
        ),
        ["cbc:PerUnitAmount[1]"],
        false,
      ],
      [
        edit(
          INVOICE,
          /(<cac:TaxTotal>)/,
          '<cac:PrepaidPayment><cbc:ID>P1</cbc:ID><cbc:PaidAmount currencyID="NZD">1.00</cbc:PaidAmount></cac:PrepaidPayment>$1',
        ),
        ["cbc:PaidAmount[1]"],
        false,
      ],
    ] as const;
    for (const [xml, ends, both] of cases)
      for (const target of ["pint-aunz@1.1.3", "pint-aunz@1.1.4", undefined] as const) {
        const warned = toJson(xml, target === undefined ? {} : { target }).report.warnings.filter(
          (w) => w.code === "W_CURRENCY",
        );
        // With no target, what 1.1.4 fires.
        const expected = both || target !== "pint-aunz@1.1.3" ? ends.length : 0;
        expect({ target, n: warned.length }).toEqual({ target, n: expected });
        for (const [i, w] of warned.entries())
          expect(w.path?.endsWith(ends[i] as string)).toBe(true);
      }
  });

  test("the tax totals, with and without a breakdown, are warned as the validator counts them", () => {
    const total = /<cac:TaxTotal>[\s\S]*?<\/cac:TaxTotal>/.exec(INVOICE)?.[0] as string;
    const amount = /<cbc:TaxAmount currencyID="AUD">([^<]*)</.exec(total)?.[1];
    const bare = (c: string) =>
      `<cac:TaxTotal><cbc:TaxAmount currencyID="${c}">${amount}</cbc:TaxAmount></cac:TaxTotal>`;
    const breakdown = (c: string) => total.replaceAll('currencyID="AUD"', `currencyID="${c}"`);
    const rules = (totals: string, tax?: string) => {
      let xml = edit(INVOICE, total, totals);
      if (tax !== undefined)
        xml = edit(
          xml,
          "</cbc:DocumentCurrencyCode>",
          `</cbc:DocumentCurrencyCode><cbc:TaxCurrencyCode>${tax}</cbc:TaxCurrencyCode>`,
        );
      return toJson(xml, { target: "pint-aunz@1.1.4" })
        .report.warnings.filter((w) => w.code === "W_CURRENCY")
        .map((w) => w.rule)
        .sort();
    };
    // Observed at 1.1.4: no breakdown fires aligned-ibrp-021 and, with no tax
    // currency and a tax total without one, aligned-ibrp-022.
    expect(rules(bare("AUD"))).toEqual(["aligned-ibrp-021", "aligned-ibrp-022"]);
    // Two in the document currency, both with a breakdown: 021 and ibr-sr-65.
    expect(rules(breakdown("AUD") + breakdown("AUD"))).toEqual(["aligned-ibrp-021", "ibr-sr-65"]);
    // One with a breakdown and one without, no tax currency: 022 and ibr-sr-65.
    expect(rules(breakdown("AUD") + bare("AUD"))).toEqual(["aligned-ibrp-022", "ibr-sr-65"]);
    // Two in the tax currency: 022 and ibr-sr-66; one: none.
    expect(rules(breakdown("AUD") + bare("USD") + bare("USD"), "USD")).toEqual([
      "aligned-ibrp-022",
      "ibr-sr-66",
    ]);
    expect(rules(breakdown("AUD") + bare("USD"), "USD")).toEqual([]);
  });

  test("a credit note's tax total off its rows is warned under ibr-co-14, at 1.1.3 as the library's limit", () => {
    // 1.1.3's ibr-co-14 doesn't run on a credit note (observed); the library applies it anyway.
    const cn = ubl("credit-note-two-references");
    const off = cn.replace(
      /(<cac:TaxTotal>\s*<cbc:TaxAmount currencyID="AUD">)([^<]*)</,
      (_m, open, v) => `${open}${(Number(v) + 1).toFixed(2)}<`,
    );
    const rules = (target?: "pint-aunz@1.1.3" | "pint-aunz@1.1.4") =>
      toJson(off, target === undefined ? {} : { target }).report.warnings.map((w) => w.rule);
    expect(rules("pint-aunz@1.1.4")).toContain("ibr-co-14");
    expect(rules("pint-aunz@1.1.3")).toContain("ibr-co-14");
    expect(rules()).toContain("ibr-co-14");
    const detail = (target?: "pint-aunz@1.1.3" | "pint-aunz@1.1.4") =>
      toJson(off, target === undefined ? {} : { target }).report.warnings.find(
        (w) => w.rule === "ibr-co-14",
      )?.detail;
    expect(detail("pint-aunz@1.1.3")).toEndWith(
      "(PINT A-NZ's ibr-co-14: 1.1.3's check doesn't run on a credit note, and the library applies it anyway)",
    );
    expect(detail("pint-aunz@1.1.4")).not.toContain("1.1.3");
    // With no target, as at 1.1.4: no 1.1.3 note.
    expect(detail()).toBe(detail("pint-aunz@1.1.4"));
    expect(rules("pint-aunz@1.1.3")).toContain("ibr-co-15");
  });

  test("a currency off the list, or a tax currency with no tax total in it, is warned as the validator fires", () => {
    const rules = (xml: string) =>
      toJson(xml, { target: "pint-aunz@1.1.4" })
        .report.warnings.filter((w) => w.code === "W_CURRENCY")
        .map((w) => w.rule);
    // Observed: every amount in "aud" fires ibr-cl-03 (each one) and ibr-cl-04, and no other.
    const aud = edit(
      INVOICE,
      "<cbc:DocumentCurrencyCode>AUD<",
      "<cbc:DocumentCurrencyCode>aud<",
    ).replaceAll('currencyID="AUD"', 'currencyID="aud"');
    expect([...new Set(rules(aud))].sort()).toEqual(["ibr-cl-03", "ibr-cl-04"]);
    expect(rules(aud).filter((r) => r === "ibr-cl-03").length).toBeGreaterThan(5);
    // Observed: a tax currency "aud" with a tax total in NZD fires ibr-053, ibr-084 and ibr-cl-05.
    const total = /<cac:TaxTotal>[\s\S]*?<cbc:TaxAmount currencyID="AUD">([^<]*)</.exec(
      INVOICE,
    )?.[1];
    const taxCurrency = (code: string) =>
      edit(
        edit(
          INVOICE,
          "</cbc:DocumentCurrencyCode>",
          `</cbc:DocumentCurrencyCode><cbc:TaxCurrencyCode>${code}</cbc:TaxCurrencyCode>`,
        ),
        "<cac:LegalMonetaryTotal>",
        `<cac:TaxTotal><cbc:TaxAmount currencyID="NZD">${total}</cbc:TaxAmount></cac:TaxTotal><cac:LegalMonetaryTotal>`,
      );
    expect(rules(taxCurrency("aud")).sort()).toEqual(["ibr-053", "ibr-084", "ibr-cl-05"]);
    // Observed: padded, it fires ibr-053 alone (compared as printed); NZD, none.
    expect(rules(taxCurrency(" NZD "))).toEqual(["ibr-053"]);
    expect(rules(taxCurrency("NZD"))).toEqual([]);
  });

  test("a padded document currency or amount is trimmed, and warned under the raw-text rule it fails", () => {
    const cur = toJson(
      edit(INVOICE, "<cbc:DocumentCurrencyCode>AUD<", "<cbc:DocumentCurrencyCode> AUD <"),
    );
    expect(cur.document.currency).toBe("AUD");
    expect(cur.report.warnings.map((w) => [w.code, w.rule, w.path])).toEqual([
      ["W_CURRENCY", "ibr-co-15", "/Invoice/cbc:DocumentCurrencyCode[1]"],
      ["W_CURRENCY", "ibr-126", "/Invoice/cbc:DocumentCurrencyCode[1]"],
    ]);
    const rules = (xml: string, target?: "pint-aunz@1.1.3" | "pint-aunz@1.1.4") =>
      toJson(xml, target === undefined ? {} : { target })
        .report.warnings.filter((w) => w.code === "W_AMOUNT_TRIMMED")
        .map((w) => w.detail.match(/^\[([^\]]*)\]/)?.[1]);
    const trail = edit(INVOICE, ">197.89</cbc:PayableAmount>", ">197.89 </cbc:PayableAmount>");
    expect(toJson(trail).document.totals?.due).toBe("197.89");
    expect(rules(trail)).toEqual(["ibr-091, aligned-ibrp-005"]);
    expect(rules(trail, "pint-aunz@1.1.3")).toEqual(["ibr-091, aligned-ibrp-005"]);
    // 1.1.4's totals refuse any whitespace; 1.1.3 counts only what follows the point.
    const lead = edit(INVOICE, ">197.89</cbc:PayableAmount>", "> 197.89</cbc:PayableAmount>");
    expect(rules(lead, "pint-aunz@1.1.4")).toEqual(["ibr-091"]);
    expect(rules(lead, "pint-aunz@1.1.3")).toEqual([]);
    // A price isn't tested on its raw text.
    expect(rules(edit(INVOICE, /(<cbc:PriceAmount[^>]*>)([^<]+)</, "$1$2 <"))).toEqual([]);
    // At 1.1.4 a three-decimal currency allows one more character after the point.
    const bhd = edit(
      edit(INVOICE, /currencyID="AUD"/g, 'currencyID="BHD"'),
      "<cbc:DocumentCurrencyCode>AUD<",
      "<cbc:DocumentCurrencyCode>BHD<",
    );
    const line = edit(
      bhd,
      /(<cac:InvoiceLine>[\s\S]*?<cbc:LineExtensionAmount[^>]*>)([^<]+)</,
      "$1$2 <",
    );
    expect(rules(line, "pint-aunz@1.1.4")).toEqual([]);
    expect(rules(line, "pint-aunz@1.1.3")).toEqual(["aligned-ibrp-005"]);
  });

  test("is pure: the same input gives the same output", () => {
    expect(JSON.stringify(toJson(INVOICE))).toBe(JSON.stringify(toJson(INVOICE)));
  });
});

describe("toJson: base quantity and line nets", () => {
  const withPrice = (amount: string, base?: string) =>
    edit(
      INVOICE,
      '<cbc:PriceAmount currencyID="AUD">89.95</cbc:PriceAmount>',
      `<cbc:PriceAmount currencyID="AUD">${amount}</cbc:PriceAmount>${
        base === undefined ? "" : `<cbc:BaseQuantity unitCode="EA">${base}</cbc:BaseQuantity>`
      }`,
    );

  test("the base quantity and its unit are read", () => {
    const { document, report } = toJson(withPrice("8995", "100"));
    expect(document.lines?.[0]).toMatchObject({
      unit_price: "8995",
      base_quantity: { value: "100", unit: "each", unit_code: "EA" },
    });
    expect(report.warnings).toEqual([]);
    expect(toJson(INVOICE).document.lines?.[0]).not.toHaveProperty("base_quantity");
  });

  test("a line net the formula doesn't give is a warning (aligned-ibrp-053)", () => {
    expect(codes(withPrice("8995"))).toEqual(["W_ARITH_LINE"]);
    expect(toJson(withPrice("9000", "100")).report.warnings[0]?.detail).toBe(
      "[aligned-ibrp-053] /lines/0/net is 179.90; the formula gives 180.00",
    );
    expect(codes(withPrice("89.96"))).toEqual([]);
    expect(codes(withPrice("89.97"))).toEqual(["W_ARITH_LINE"]);
  });

  test("a base quantity of zero or less, or not a decimal, is kept as received with a warning (ibr-087)", () => {
    const path = "/Invoice/cac:InvoiceLine[1]/cac:Price[1]/cbc:BaseQuantity[1]";
    for (const base of ["0", "-1", "lots"]) {
      const { document, report } = toJson(withPrice("8995", base));
      expect(document.lines?.[0]).not.toHaveProperty("base_quantity");
      expect(document.ext?.["org.peppol"]?.unmapped?.map((u) => u.path)).toEqual([path]);
      // The net check is skipped: the formula needs a base quantity above zero.
      // One that isn't a decimal fails the schema too: toUbl refuses it.
      const schema =
        base === "lots"
          ? [
              {
                code: "W_UNMAPPED_REFUSED",
                rule: "unmapped",
                detail: `The kept fragment at ${path} isn't what the UBL 2.1 schema allows (cbc:BaseQuantity: not a decimal): it is kept as received, and toUbl refuses it`,
                pointer: "/ext/org.peppol/unmapped/0",
                path,
              },
            ]
          : [];
      expect(report.warnings).toEqual([
        {
          code: "W_BASE_QUANTITY",
          rule: "ibr-087",
          detail: `[ibr-087] The base quantity "${base}" is not a decimal above zero: kept as received`,
          pointer: "/lines/0",
          path,
        },
        ...schema,
      ]);
      expect(document.ext?.["org.peppol"]?.unmapped?.[0]?.xml).toContain(
        `unitCode="EA">${base}</cbc:BaseQuantity>`,
      );
    }
  });

  test("a base quantity in another unit than the quantity is a warning (ibr-088)", () => {
    const xml = edit(
      withPrice("8995", "100"),
      '<cbc:BaseQuantity unitCode="EA">',
      '<cbc:BaseQuantity unitCode="KGM">',
    );
    const { document, report } = toJson(xml);
    expect(document.lines?.[0]?.base_quantity).toEqual({
      value: "100",
      unit: "kg",
      unit_code: "KGM",
    });
    expect(report.warnings).toEqual([
      {
        code: "W_BASE_QUANTITY",
        rule: "ibr-088",
        detail: "[ibr-088] The base quantity's unit KGM is not the quantity's unit EA",
        pointer: "/lines/0/base_quantity/unit_code",
      },
    ]);
    // A unit on the base quantity only, with none on the quantity, also differs.
    const noUnit = edit(
      withPrice("8995", "100"),
      '<cbc:InvoicedQuantity unitCode="EA">',
      "<cbc:InvoicedQuantity>",
    );
    expect(toJson(noUnit).report.warnings.map((w) => w.detail)).toEqual([
      "[ibr-088] The base quantity's unit EA is not the quantity's unit (none given)",
    ]);
    // No quantity element at all: the rule doesn't apply.
    const noQuantity = INVOICE.replace(
      /<cbc:InvoicedQuantity[^>]*>[^<]*<\/cbc:InvoicedQuantity>/,
      "",
    );
    const bare = edit(
      edit(noQuantity, ">89.95</cbc:PriceAmount>", ">8995</cbc:PriceAmount>"),
      "</cbc:PriceAmount>",
      '</cbc:PriceAmount><cbc:BaseQuantity unitCode="EA">100</cbc:BaseQuantity>',
    );
    expect(codes(bare)).not.toContain("W_BASE_QUANTITY");
    // A quantity with its unit but no value: the units are compared all the same.
    const empty = edit(
      withPrice("8995", "100"),
      /<cbc:InvoicedQuantity unitCode="EA">[^<]*</,
      '<cbc:InvoicedQuantity unitCode="EA"><',
    );
    expect(codes(empty)).not.toContain("W_BASE_QUANTITY");
    const emptyOther = edit(
      empty,
      '<cbc:BaseQuantity unitCode="EA">',
      '<cbc:BaseQuantity unitCode="KGM">',
    );
    expect(codes(emptyOther)).toContain("W_BASE_QUANTITY");
  });
});

describe("toJson: a line or tax row with nothing read is kept, empty", () => {
  /** The payment invoice with a line put first, before its own. */
  const withLine = (line: string) => edit(INVOICE, "<cac:InvoiceLine>", `${line}<cac:InvoiceLine>`);
  const kept = (xml: string) => {
    const { document, report } = toJson(xml);
    return {
      lines: document.lines as unknown[] | undefined,
      warned: report.warnings.map((w) => [w.code, w.pointer]),
      paths: document.ext?.["org.peppol"]?.unmapped?.map((u) => u.path),
      refused: toUbl(document).ok === false,
    };
  };
  const second = toJson(INVOICE).document.lines?.[0];

  for (const [what, line] of [
    ["an empty line", "<cac:InvoiceLine/>"],
    ["a line holding only a note", "<cac:InvoiceLine><cbc:Note>n</cbc:Note></cac:InvoiceLine>"],
    ["a line holding only an empty id", "<cac:InvoiceLine><cbc:ID></cbc:ID></cac:InvoiceLine>"],
    [
      "a line holding only a foreign element",
      '<cac:InvoiceLine><x:Y xmlns:x="urn:x">1</x:Y></cac:InvoiceLine>',
    ],
  ] as const) {
    test(`${what} is an empty line, kept whole as received, and every line after it keeps its place`, () => {
      expect(kept(withLine(line))).toEqual({
        lines: [{}, second],
        warned: [["W_UNMAPPED_REFUSED", "/ext/org.peppol/unmapped/0"]],
        paths: ["/Invoice/cac:InvoiceLine[1]"],
        refused: true,
      });
    });
  }

  test("a line whose every element is in another namespace than UBL's is read as an empty line", () => {
    const xml = edit(
      INVOICE,
      'xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2"',
      'xmlns:cbc="urn:x:cbc"',
    );
    const result = kept(xml);
    expect(result.lines).toEqual([{}]);
    expect(result.warned).toContainEqual(["W_TAX_CATEGORY", "/lines/0/tax"]);
    expect(result.refused).toBe(true);
  });

  test("a GST tax row with nothing read is kept as an empty row, and the rows after it keep theirs", () => {
    const xml = edit(
      INVOICE,
      "<cac:TaxSubtotal>",
      "<cac:TaxSubtotal><cac:TaxCategory><cac:TaxScheme><cbc:ID>GST</cbc:ID></cac:TaxScheme></cac:TaxCategory></cac:TaxSubtotal><cac:TaxSubtotal>",
    );
    const { document, report } = toJson(xml);
    expect(document.taxes as unknown[]).toEqual([{}, ...(toJson(INVOICE).document.taxes ?? [])]);
    expect(report.warnings.map((w) => [w.code, w.pointer])).toContainEqual([
      "W_TAX_CATEGORY",
      "/taxes/0",
    ]);
    expect(toUbl(document).ok).toBe(false);
  });
});

describe("toJson: lines carry the item", () => {
  test("name, description, sku, buyer item id, barcode and origin country are on the line", () => {
    const { document, report } = toJson(ubl("lines-and-items"));
    const line = document.lines?.[0];
    expect(line).toMatchObject({
      id: "A1",
      name: "Wall bracket",
      description: "Wall bracket, steel",
      sku: "WB-100",
      buyer_item_id: "STAT-009",
      barcode: { scheme: "0160", value: "09312345678907" },
      origin_country: "AU",
      order_line_ref: "3",
      tax: { code: "S10", amount: "6.00" },
      net: "60.00",
    });
    expect(line).not.toHaveProperty("item");
    // Its total is derived: the net plus its GST.
    expect(line?.total).toBe("66.00");
    expect(report.preserved_unmapped).toBe(0);
  });

  test("line allowances and charges carry no tax", () => {
    const xml = edit(
      INVOICE,
      '<cbc:LineExtensionAmount currencyID="AUD">179.90</cbc:LineExtensionAmount>\n    <cac:Item>',
      '<cbc:LineExtensionAmount currencyID="AUD">179.90</cbc:LineExtensionAmount><cac:AllowanceCharge><cbc:ChargeIndicator>false</cbc:ChargeIndicator><cbc:AllowanceChargeReason>Promotion</cbc:AllowanceChargeReason><cbc:Amount currencyID="AUD">0.00</cbc:Amount></cac:AllowanceCharge><cac:Item>',
    );
    expect(toJson(xml).document.lines?.[0]?.allowances_charges).toEqual([
      { kind: "allowance", reason: "Promotion", amount: "0.00" },
    ]);
  });
});

/** A tax category in UBL. */
interface Cat {
  id: string;
  percent?: string;
}

const category = (tag: string, c: Cat) =>
  `<cac:${tag}><cbc:ID>${c.id}</cbc:ID>${
    c.percent === undefined ? "" : `<cbc:Percent>${c.percent}</cbc:Percent>`
  }<cac:TaxScheme><cbc:ID>GST</cbc:ID></cac:TaxScheme></cac:${tag}>`;

/** A bare invoice with the given lines, document allowances and charges, and breakdown rows. */
function invoice(spec: {
  currency?: string;
  lines: (Cat & { net: string })[];
  acs?: (Cat & { charge: boolean; amount: string })[];
  rows: (Cat & { base: string; amount: string })[];
}): string {
  const cur = spec.currency ?? "AUD";
  const amt = (tag: string, v: string) => `<cbc:${tag} currencyID="${cur}">${v}</cbc:${tag}>`;
  const acs = (spec.acs ?? [])
    .map(
      (ac) =>
        `<cac:AllowanceCharge><cbc:ChargeIndicator>${ac.charge}</cbc:ChargeIndicator>${amt("Amount", ac.amount)}${category("TaxCategory", ac)}</cac:AllowanceCharge>`,
    )
    .join("");
  const rows = spec.rows
    .map(
      (row) =>
        `<cac:TaxSubtotal>${amt("TaxableAmount", row.base)}${amt("TaxAmount", row.amount)}${category("TaxCategory", row)}</cac:TaxSubtotal>`,
    )
    .join("");
  const lines = spec.lines
    .map(
      (line, i) =>
        `<cac:InvoiceLine><cbc:ID>${i + 1}</cbc:ID>${amt("LineExtensionAmount", line.net)}<cac:Item><cbc:Name>Item ${i + 1}</cbc:Name>${category("ClassifiedTaxCategory", line)}</cac:Item></cac:InvoiceLine>`,
    )
    .join("");
  return `<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2" xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2" xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2"><cbc:ID>INV-1</cbc:ID><cbc:InvoiceTypeCode>380</cbc:InvoiceTypeCode><cbc:DocumentCurrencyCode>${cur}</cbc:DocumentCurrencyCode>${acs}<cac:TaxTotal>${rows}</cac:TaxTotal>${lines}</Invoice>`;
}

const S10 = { id: "S", percent: "10" };
const gst = (xml: string) => {
  const { document, report } = toJson(xml);
  return {
    lines: document.lines?.map((l) => l.tax.amount),
    acs: document.allowances_charges?.map((ac) => ac.tax?.amount),
    derived: report.derived,
    lineGst: report.warnings.filter((w) => w.code === "W_LINE_GST"),
  };
};

describe("toJson: tax codes by reference", () => {
  test("one code per category and percent as written, in the order lines, allowances and charges, rows", () => {
    const { document, report } = toJson(
      invoice({
        lines: [
          { id: "S", percent: "15", net: "10.00" },
          { ...S10, net: "10.00" },
          { id: "S", percent: "10.00", net: "10.00" },
          { id: "S", percent: "12.50", net: "8.00" },
          { id: "Z", percent: "0", net: "5.00" },
          { id: "E", percent: "0", net: "5.00" },
          { id: "G", percent: "0", net: "5.00" },
          { id: "O", net: "5.00" },
        ],
        acs: [
          { id: "Z", percent: "0", charge: true, amount: "1.00" },
          { charge: false, amount: "2.00", id: "S", percent: "5" },
        ],
        rows: [
          { id: "S", percent: "15", base: "10.00", amount: "1.50" },
          { ...S10, base: "20.00", amount: "2.00" },
          { id: "S", percent: "12.50", base: "8.00", amount: "1.00" },
          { id: "S", percent: "5", base: "-2.00", amount: "-0.10" },
          { id: "Z", percent: "0", base: "6.00", amount: "0.00" },
          { id: "E", percent: "0", base: "5.00", amount: "0.00" },
          { id: "G", percent: "0", base: "5.00", amount: "0.00" },
          { id: "O", base: "5.00", amount: "0.00" },
          { id: "S", percent: "20", base: "0.00", amount: "0.00" },
        ],
      }),
    );
    expect(document.tax_codes).toEqual([
      { id: "S15", category: "GST", rate: "standard", percent: "15" },
      // 10.00 is the rate of S10, written otherwise: one code, with its row's text.
      { id: "S10", category: "GST", rate: "standard", percent: "10" },
      { id: "S12.5", category: "GST", rate: "standard", percent: "12.50" },
      { id: "Z", category: "GST", rate: "free", percent: "0" },
      { id: "E", category: "GST", rate: "input_taxed", percent: "0" },
      { id: "G", category: "GST", rate: "export", percent: "0" },
      { id: "O", category: "GST", rate: "out_of_scope" },
      { id: "S5", category: "GST", rate: "standard", percent: "5" },
      { id: "S20", category: "GST", rate: "standard", percent: "20" },
    ]);
    expect(document.lines?.map((l) => l.tax)).toEqual([
      { code: "S15", amount: "1.50" },
      { code: "S10", amount: "1.00" },
      { code: "S10", amount: "1.00" },
      { code: "S12.5", amount: "1.00" },
      { code: "Z", amount: "0.00" },
      { code: "E", amount: "0.00" },
      { code: "G", amount: "0.00" },
      { code: "O", amount: "0.00" },
    ]);
    expect(document.allowances_charges?.map((ac) => ac.tax)).toEqual([
      { code: "Z", amount: "0.00" },
      { code: "S5", amount: "0.10" },
    ]);
    expect(document.taxes?.map((row) => row.code)).toEqual([
      "S15",
      "S10",
      "S12.5",
      "S5",
      "Z",
      "E",
      "G",
      "O",
      "S20",
    ]);
    expect(report.warnings.filter((w) => w.code === "W_LINE_GST")).toEqual([]);
    expect(report.derived.find((d) => d.pointer === "/lines/4/tax/amount")).toEqual({
      ibt: "tax.amount",
      value: "0.00",
      reason: "free (Z): no GST",
      pointer: "/lines/4/tax/amount",
    });
    expect(report.derived).toContainEqual({
      ibt: "ibt-119",
      value: "10",
      reason:
        "The percent is printed as 10 and 10.00, one rate: one tax code, with the tax breakdown's text",
      pointer: "/tax_codes/1/percent",
    });
    // And each item's total, the net plus its GST.
    expect(report.derived.filter((d) => d.ibt !== "total")).toHaveLength(11);
  });

  test("an O's percent is kept unmapped, not on its code", () => {
    const { document } = toJson(
      invoice({
        lines: [{ id: "O", percent: "0", net: "5.00" }],
        rows: [{ id: "O", base: "5.00", amount: "0.00" }],
      }),
    );
    expect(document.tax_codes).toEqual([{ id: "O", category: "GST", rate: "out_of_scope" }]);
    expect(document.ext?.["org.peppol"]?.unmapped?.map((u) => u.path)).toEqual([
      "/Invoice/cac:InvoiceLine[1]/cac:Item[1]/cac:ClassifiedTaxCategory[1]/cbc:Percent[1]",
    ]);
  });

  test("a standard rate other than 10% from an Australian seller is flagged at its code", () => {
    const read = toJson(
      edit(INVOICE, /<cbc:Percent>10<\/cbc:Percent>/g, "<cbc:Percent>15</cbc:Percent>"),
    );
    expect(read.report.warnings).toContainEqual({
      code: "W_GST_RATE",
      detail: "Standard rate of 15% from an Australian seller",
      pointer: "/tax_codes/0/percent",
    });
  });

  test("W_GST_RATE follows the seller's country: AU 10%, NZ 15%, no other country", () => {
    const NZ_15 = ubl("minimal-q-nz-15");
    const percent = (xml: string, from: string, to: string) =>
      edit(
        xml,
        new RegExp(`<cbc:Percent>${from}</cbc:Percent>`, "g"),
        `<cbc:Percent>${to}</cbc:Percent>`,
      );
    // The seller's country, the first IdentificationCode in each vector's UBL.
    const sellerIn = (xml: string, from: string, to: string) =>
      edit(
        xml,
        `<cbc:IdentificationCode>${from}</cbc:IdentificationCode>`,
        `<cbc:IdentificationCode>${to}</cbc:IdentificationCode>`,
      );
    const rate = (xml: string) =>
      toJson(xml).report.warnings.filter((w) => w.code === "W_GST_RATE");
    const at = (detail: string) => [
      { code: "W_GST_RATE", detail, pointer: "/tax_codes/0/percent" },
    ];
    expect(rate(percent(INVOICE, "10", "15"))).toEqual(
      at("Standard rate of 15% from an Australian seller"),
    );
    expect(rate(percent(NZ_15, "15", "10"))).toEqual(
      at("Standard rate of 10% from a New Zealand seller"),
    );
    expect(rate(percent(NZ_15, "15", "12.5"))).toEqual(
      at("Standard rate of 12.5% from a New Zealand seller"),
    );
    // Each country's own rate, however printed, is not warned.
    expect(rate(INVOICE)).toEqual([]);
    expect(rate(NZ_15)).toEqual([]);
    expect(rate(percent(NZ_15, "15", "15.00"))).toEqual([]);
    // Nor is a seller in another country, or one with no country, at either rate.
    expect(rate(sellerIn(INVOICE, "AU", "SG"))).toEqual([]);
    expect(rate(percent(sellerIn(INVOICE, "AU", "SG"), "10", "15"))).toEqual([]);
    expect(rate(sellerIn(NZ_15, "NZ", "SG"))).toEqual([]);
    expect(rate(edit(NZ_15, "<cbc:IdentificationCode>NZ</cbc:IdentificationCode>", ""))).toEqual(
      [],
    );
    // The seller's country counts, not the buyer's: an NZ seller to an AU buyer at 10%.
    expect(rate(sellerIn(INVOICE, "AU", "NZ"))).toEqual(
      at("Standard rate of 10% from a New Zealand seller"),
    );
  });
});

describe("toJson: each item's GST is its net × its percent, rounded, and its total the net plus that", () => {
  test("each item's own, never moved to meet the row: within a unit an item of it, as toUbl checks", () => {
    const r = gst(
      invoice({
        lines: [
          { ...S10, net: "10.03" },
          { ...S10, net: "10.04" },
          { ...S10, net: "10.06" },
        ],
        rows: [{ ...S10, base: "30.13", amount: "3.02" }],
      }),
    );
    // 1.003, 1.004 and 1.006 round to 1.00, 1.00 and 1.01: 3.01, a cent from the row's 3.02.
    expect(r.lines).toEqual(["1.00", "1.00", "1.01"]);
    expect(r.lineGst).toEqual([]);
    expect(r.derived).toEqual(
      (
        [
          ["0", "1.00", "11.03"],
          ["1", "1.00", "11.04"],
          ["2", "1.01", "11.07"],
        ] as const
      ).flatMap(([i, gst, total]) => [
        {
          ibt: "tax.amount",
          value: gst,
          reason: "net × 10%, rounded half away from zero",
          pointer: `/lines/${i}/tax/amount`,
        },
        {
          ibt: "total",
          value: total,
          reason: "The net plus its GST",
          pointer: `/lines/${i}/total`,
        },
      ]),
    );
    const { document } = toJson(
      invoice({
        lines: [{ ...S10, net: "10.03" }],
        rows: [{ ...S10, base: "10.03", amount: "1.00" }],
      }),
    );
    expect([
      document.lines?.[0]?.net,
      document.lines?.[0]?.tax,
      document.lines?.[0]?.total,
    ]).toEqual(["10.03", { code: "S10", amount: "1.00" }, "11.03"]);
  });

  test("a document allowance or charge at the rate: its own GST and total, the allowance off the row", () => {
    const r = gst(
      invoice({
        lines: [{ ...S10, net: "100.00" }],
        acs: [
          { ...S10, charge: false, amount: "0.05" },
          { ...S10, charge: true, amount: "15.00" },
        ],
        rows: [{ ...S10, base: "114.95", amount: "11.49" }],
      }),
    );
    // 0.005 rounds to 0.01: 10.00 − 0.01 + 1.50 is 11.49.
    expect(r.lines).toEqual(["10.00"]);
    expect(r.acs).toEqual(["0.01", "1.50"]);
    expect(r.lineGst).toEqual([]);
    expect(r.derived.filter((d) => d.ibt === "total").map((d) => [d.pointer, d.value])).toEqual([
      ["/lines/0/total", "110.00"],
      ["/allowances_charges/0/total", "0.06"],
      ["/allowances_charges/1/total", "16.50"],
    ]);
  });

  test("a row more than a unit an item from its items' GST is warned, as toUbl refuses it; the GST is still the items' own", () => {
    const xml = invoice({
      lines: [
        { ...S10, net: "100.00" },
        { id: "Z", percent: "0", net: "5.00" },
      ],
      rows: [
        { id: "Z", percent: "0", base: "5.00", amount: "0.00" },
        { ...S10, base: "100.00", amount: "12.00" },
      ],
    });
    const r = gst(xml);
    expect(r.lines).toEqual(["10.00", "0.00"]);
    expect(r.lineGst).toEqual([
      {
        code: "W_LINE_GST",
        detail:
          "The GST of the items at S10, each its net × its percent rounded, sums to 10.00; the breakdown's is 12.00, more than 0.01 an item away (1 item), which toUbl refuses",
        pointer: "/taxes/1",
      },
    ]);
    // Two lines 0.01 each, at 0.00: a row of -0.01 is a unit an item away, and holds.
    const S15 = { id: "S", percent: "15" };
    const near = gst(
      invoice({
        lines: [
          { ...S15, net: "0.01" },
          { ...S15, net: "0.01" },
        ],
        rows: [{ ...S15, base: "0.02", amount: "-0.01" }],
      }),
    );
    expect(near.lines).toEqual(["0.00", "0.00"]);
    expect(near.lineGst).toEqual([]);
  });

  test("two rows at one code are summed against its items' GST, and warned at the first", () => {
    // 100.00 at 10% is 10.00: rows of 5.00 and 5.00 hold, 5.00 and 6.00 don't.
    const at = (second: string) =>
      gst(
        invoice({
          lines: [{ ...S10, net: "100.00" }],
          rows: [
            { ...S10, base: "50.00", amount: "5.00" },
            { ...S10, base: "50.00", amount: second },
          ],
        }),
      );
    const held = at("5.00");
    expect(held.lines).toEqual(["10.00"]);
    expect(held.lineGst).toEqual([]);
    expect(at("6.00").lineGst).toEqual([
      {
        code: "W_LINE_GST",
        detail:
          "The GST of the items at S10, each its net × its percent rounded, sums to 10.00; the breakdown's is 11.00, more than 0.01 an item away (1 item), which toUbl refuses",
        pointer: "/taxes/0",
      },
    ]);
  });

  test("the row's allowance is toUbl's: one minor unit an item at each target, 0.001 in BHD at 1.1.4", () => {
    // 10.000 × 10% is 1.000; the row's 1.005 is 0.005 off: within 0.01 at
    // 1.1.3, more than 0.001 at 1.1.4.
    const xml = invoice({
      currency: "BHD",
      lines: [{ ...S10, net: "10.000" }],
      rows: [{ ...S10, base: "10.000", amount: "1.005" }],
    });
    const detail = (target?: (typeof TARGETS)[number]) =>
      toJson(xml, target === undefined ? {} : { target })
        .report.warnings.filter((w) => w.code === "W_LINE_GST")
        .map((w) => w.detail);
    // With no target, as at 1.1.4.
    const atRow = (sum: string) =>
      `The GST of the items at S10, each its net × its percent rounded, sums to ${sum}; the breakdown's is 1.005, more than 0.001 an item away (1 item), which toUbl refuses`;
    expect(detail()).toEqual([atRow("1.000")]);
    expect(detail("pint-aunz@1.1.4")).toEqual([atRow("1.000")]);
    expect(detail("pint-aunz@1.1.3")).toEqual([]);
    // toUbl's own check, at each target.
    const { document } = toJson(xml);
    const ibt117 = (target: (typeof TARGETS)[number]) => {
      const back = toUbl(document, { target });
      return back.ok
        ? []
        : back.refusals.filter((x) => x.rule === "ibt-117").map((x) => x.pointers[0]);
    };
    expect(ibt117("pint-aunz@1.1.4")).toEqual(["/taxes/0/amount"]);
    expect(ibt117("pint-aunz@1.1.3")).toEqual([]);
  });

  test("a code whose items' GST can't be worked out gets none, with a warning at its row or code", () => {
    // A standard rate with no percent: at the code, with no row.
    const noPercent = gst(invoice({ lines: [{ id: "S", net: "10.00" }], rows: [] }));
    expect(noPercent.lines).toEqual([undefined]);
    expect(noPercent.lineGst.map((w) => [w.detail, w.pointer])).toEqual([
      ["Tax code S has no percent: its items' GST is not written", "/tax_codes/0"],
    ]);
    // An item with no net: at the code's row.
    const noNet = gst(
      edit(
        invoice({
          lines: [
            { ...S10, net: "10.00" },
            { ...S10, net: "20.00" },
          ],
          rows: [{ ...S10, base: "30.00", amount: "3.00" }],
        }),
        '<cbc:LineExtensionAmount currencyID="AUD">20.00</cbc:LineExtensionAmount>',
        "",
      ),
    );
    expect(noNet.lines).toEqual([undefined, undefined]);
    expect(noNet.lineGst.map((w) => [w.detail, w.pointer])).toEqual([
      ["An item at S10 has no net: its items' GST is not written", "/taxes/0"],
    ]);
    // A row's GST that isn't a number: the items' own, and toUbl refuses the row.
    const badRow = gst(
      invoice({
        lines: [{ ...S10, net: "10.00" }],
        rows: [{ ...S10, base: "10.00", amount: "1.0x" }],
      }),
    );
    expect(badRow.lines).toEqual(["1.00"]);
    expect(badRow.lineGst).toEqual([]);
  });

  test("a tax scheme other than GST is kept as received, and a category with no id is kept as printed", () => {
    const vat = toJson(
      edit(
        invoice({
          lines: [{ ...S10, net: "10.00" }],
          rows: [{ ...S10, base: "10.00", amount: "1.00" }],
        }),
        /(<cac:ClassifiedTaxCategory>[\s\S]*?<cac:TaxScheme><cbc:ID>)GST/,
        "$1VAT",
      ),
    );
    expect(vat.report.warnings).toEqual([
      {
        code: "W_TAX_NOT_GST",
        rule: "aligned-ibrp-050-aunz",
        detail:
          "Line 1's tax is VAT, not GST: kept as received, as PINT A-NZ invoices carry GST only",
        pointer: "/lines/0/tax",
        path: "/Invoice/cac:InvoiceLine[1]/cac:Item[1]/cac:ClassifiedTaxCategory[1]/cac:TaxScheme[1]",
      },
    ]);
    expect(vat.document.lines?.[0]?.tax).toEqual({ code: "S10", amount: "1.00" });
    expect(vat.document.ext?.["org.peppol"]?.unmapped).toEqual([
      {
        path: "/Invoice/cac:InvoiceLine[1]/cac:Item[1]/cac:ClassifiedTaxCategory[1]/cac:TaxScheme[1]",
        xml: expect.stringContaining("<cbc:ID>VAT</cbc:ID></cac:TaxScheme>"),
      },
    ]);
    const noId = toJson(
      edit(
        invoice({
          lines: [{ ...S10, net: "10.00" }],
          rows: [{ ...S10, base: "10.00", amount: "1.00" }],
        }),
        /<cac:ClassifiedTaxCategory><cbc:ID>S<\/cbc:ID>/,
        "<cac:ClassifiedTaxCategory><cbc:ID> </cbc:ID>",
      ),
    );
    // The S row then has no item: W_ARITH_TOTAL too. The kept category's blank id is
    // one toUbl refuses under cl-01, which the last warning says.
    expect(noId.report.warnings.map((w) => [w.code, w.pointer, w.rule])).toEqual([
      ["W_TAX_CATEGORY", "/lines/0/tax", undefined],
      ["W_ARITH_TOTAL", "/taxes/0/base", "aligned-ibrp-s-08-aunz"],
      ["W_TAX_CATEGORY", "/ext/org.peppol/unmapped/0", "aligned-ibrp-cl-01-aunz"],
      ["W_UNMAPPED_REFUSED", "/ext/org.peppol/unmapped/0", "unmapped"],
    ]);
  });

  test("with no breakdown row, the same: net × percent, rounded", () => {
    const r = gst(invoice({ lines: [{ ...S10, net: "10.05" }], rows: [] }));
    expect(r.lines).toEqual(["1.01"]);
    expect(r.derived[0]?.reason).toBe("net × 10%, rounded half away from zero");
  });

  test("GST is rounded to the currency's minor unit", () => {
    const r = gst(
      invoice({
        currency: "JPY",
        lines: [
          { ...S10, net: "1005" },
          { ...S10, net: "1003" },
        ],
        rows: [{ ...S10, base: "2008", amount: "201" }],
      }),
    );
    // 100.5 and 100.3 round to 101 and 100; the row is 201.
    expect(r.lines).toEqual(["101", "100"]);
    expect(r.lineGst).toEqual([]);
  });

  test("a document toUbl wrote reads back to its own GST, each of its net's sign, and toUbl takes it back", () => {
    // S15; a line of 0.01 with GST 0.00, one of -0.25 with GST -0.04 (-0.0375 rounded).
    const v = JSON.parse(readFileSync(new URL("converter/payment.json", VECTORS), "utf8"));
    const d = structuredClone(v.document);
    d.tax_codes = [{ id: "S15", category: "GST", rate: "standard", percent: "15" }];
    d.lines = [
      { name: "A", net: "0.01", tax: { code: "S15", amount: "0.00" } },
      { name: "B", net: "-0.25", tax: { code: "S15", amount: "-0.05" } },
    ];
    delete d.allowances_charges;
    d.taxes = [{ code: "S15", base: "-0.24", amount: "-0.05" }];
    d.totals = { net: "-0.24", tax: "-0.05", total: "-0.29" };
    const written = toUbl(d, { target: "pint-aunz@1.1.4" });
    if (!written.ok) throw new Error(JSON.stringify(written.refusals));
    const { document, report } = toJson(written.xml);
    expect(report.warnings.filter((w) => w.code === "W_LINE_GST")).toEqual([]);
    expect((document.lines ?? []).map((l) => [l.net, l.tax.amount, l.total])).toEqual([
      ["0.01", "0.00", "0.01"],
      ["-0.25", "-0.04", "-0.29"],
    ]);
    const again = toUbl(document, { target: "pint-aunz@1.1.4" });
    expect(again.ok ? [] : again.refusals).toEqual([]);
  });
});

describe("an item's GST is derived to the decimals GST is given with, as toUbl checks it", () => {
  const source = readFileSync(new URL("converter/out/allowances-charges.xml", VECTORS), "utf8");
  const inCurrency = (code: string) =>
    source
      .replace(/currencyID="AUD"/g, `currencyID="${code}"`)
      .replace("<cbc:DocumentCurrencyCode>AUD", `<cbc:DocumentCurrencyCode>${code}`);

  test("the decimals GST is given with, raised to the currency's ISO 4217 minor unit, lowered to the target's", () => {
    const amounts = (code: string, target?: (typeof TARGETS)[number]) =>
      toJson(inCurrency(code), target === undefined ? {} : { target }).document.lines?.map(
        (l) => l.tax?.amount,
      );
    // Given with two: two, in JPY, BHD and CLF at each target, as the floor
    // is the currency's minor unit or 2, the fewer. With no target, as at 1.1.4.
    expect(amounts("JPY")).toEqual(["10.00", "5.50"]);
    expect(amounts("BHD", "pint-aunz@1.1.4")).toEqual(["10.00", "5.50"]);
    expect(amounts("BHD", "pint-aunz@1.1.3")).toEqual(["10.00", "5.50"]);
    expect(amounts("CLF", "pint-aunz@1.1.4")).toEqual(["10.00", "5.50"]);
    expect(amounts("BHD")).toEqual(["10.00", "5.50"]);
    expect(amounts("CLF")).toEqual(["10.00", "5.50"]);
    for (const code of ["JPY", "BHD", "CLF"]) {
      const written = (target?: (typeof TARGETS)[number]) => {
        const { document } = toJson(inCurrency(code), target === undefined ? {} : { target });
        return TARGETS.filter((t) => target === undefined || t === target).map((t) => {
          const back = toUbl(document, { target: t });
          return back.ok ? [] : back.refusals;
        });
      };
      for (const target of [undefined, ...TARGETS])
        for (const refusals of written(target)) expect(refusals).toEqual([]);
    }
  });

  test("BHD at 1.1.4: two decimals given, two and a cent an item, and it round-trips; three given, three", () => {
    const target = "pint-aunz@1.1.4";
    const { document } = toJson(inCurrency("BHD"), { target });
    expect(document.lines?.map((l) => l.tax?.amount)).toEqual(["10.00", "5.50"]);
    const back = toUbl(document, { target });
    if (!back.ok) throw new Error(JSON.stringify(back.refusals));
    expect(toJson(back.xml, { target }).document.lines?.map((l) => l.tax?.amount)).toEqual([
      "10.00",
      "5.50",
    ]);
    const three = inCurrency("BHD").replace(/(currencyID="BHD">-?\d+\.\d\d)</g, "$10<");
    const read = toJson(three, { target }).document;
    expect(read.lines?.map((l) => l.tax?.amount)).toEqual(["10.000", "5.500"]);
    const again = toUbl(read, { target });
    expect(again.ok ? [] : again.refusals).toEqual([]);
  });

  const wholeYen = () => inCurrency("JPY").replace(/(currencyID="JPY">-?\d+)\.00</g, "$1<");

  test("whole yen, for a document that prints its GST in whole yen: one yen an item, and it round-trips", () => {
    const { document, report } = toJson(wholeYen());
    expect(document.taxes?.[0]?.amount).toBe("16");
    // 10 and 5.5 rounded: with an allowance of -1 and a charge of 2, 17, a
    // yen from the row's 16, within a yen an item.
    expect(document.lines?.map((l) => l.tax?.amount)).toEqual(["10", "6"]);
    expect(report.warnings.filter((w) => w.code === "W_LINE_GST")).toEqual([]);
    for (const target of TARGETS) {
      const back = toUbl(document, { target });
      if (!back.ok) throw new Error(JSON.stringify(back.refusals));
      expect(toJson(back.xml).document.lines?.map((l) => l.tax?.amount)).toEqual(["10", "6"]);
    }
  });

  test("a mix of decimals never widens the allowance: the most given is used", () => {
    // The whole-yen figures, with the GST total given to two: 0.01 an item.
    const mixed = structuredClone(toJson(wholeYen()).document);
    if (mixed.totals === undefined) throw new Error("expected totals");
    mixed.totals.tax = "16.00";
    const back = toUbl(mixed, { target: "pint-aunz@1.1.4" });
    expect(
      back.ok ? [] : back.refusals.filter((r) => r.rule === "ibt-152").map((r) => r.message),
    ).toEqual(["Line 2's GST is 6; its net 55 × 10% is 5.50, more than 0.01 away"]);
  });

  test("AUD is always checked at 0.01: a GST given in whole dollars gets no dollar's allowance", () => {
    const dollars = structuredClone(toJson(source).document);
    // 55.00 × 10% is 5.50; every GST figure given in whole dollars, this one as 6.
    const whole = (v: string | undefined) => (v === undefined ? v : String(Math.round(Number(v))));
    for (const l of dollars.lines ?? []) l.tax.amount = whole(l.tax.amount) as string;
    for (const ac of dollars.allowances_charges ?? [])
      if (ac.tax !== undefined) ac.tax.amount = whole(ac.tax.amount) as string;
    for (const row of dollars.taxes ?? []) row.amount = whole(row.amount) as string;
    if (dollars.totals !== undefined) dollars.totals.tax = whole(dollars.totals.tax) as string;
    const back = toUbl(dollars, { target: "pint-aunz@1.1.4" });
    expect(
      back.ok ? [] : back.refusals.filter((r) => r.rule === "ibt-152").map((r) => r.message),
    ).toEqual(["Line 2's GST is 6; its net 55.00 × 10% is 5.50, more than 0.01 away"]);
  });
});

describe("a party's trading name", () => {
  const named = (xml: string, ...names: string[][]) => {
    let out = xml;
    let from = 0;
    for (const party of names) {
      const at = out.indexOf("<cac:PostalAddress>", from);
      const inserted = party
        .map((n) => `<cac:PartyName><cbc:Name>${n}</cbc:Name></cac:PartyName>`)
        .join("");
      out = out.slice(0, at) + inserted + out.slice(at);
      from = at + inserted.length + 1;
    }
    return out;
  };

  test("is its PartyName (ibt-028, ibt-045), read and written; the legal name stays its RegistrationName", () => {
    const xml = named(INVOICE, ["Harbour Supplies"], ["Bayside Cafe"]);
    const { document } = toJson(xml);
    expect(document.supplier?.trading_name).toBe("Harbour Supplies");
    expect(document.buyer?.trading_name).toBe("Bayside Cafe");
    expect(document.supplier?.name).toBe(toJson(INVOICE).document.supplier?.name);
    expect(document.ext).toEqual(toJson(INVOICE).document.ext);
    for (const target of TARGETS) {
      const back = toUbl(document, { target });
      if (!back.ok) throw new Error(JSON.stringify(back.refusals));
      for (const [party, name] of [
        ["AccountingSupplierParty", "Harbour Supplies"],
        ["AccountingCustomerParty", "Bayside Cafe"],
      ])
        expect(back.xml).toMatch(
          new RegExp(
            `<cac:${party}>[\\s\\S]*?<cac:PartyName>\\s*<cbc:Name>${name}</cbc:Name>\\s*</cac:PartyName>\\s*<cac:PostalAddress>`,
          ),
        );
      expect(Object.values(back.paths)).toEqual(
        expect.arrayContaining(["/supplier/trading_name", "/buyer/trading_name"]),
      );
      expect(toJson(back.xml).document.supplier?.trading_name).toBe("Harbour Supplies");
    }
  });

  test("a second one is kept, and refused as PINT A-NZ allows one (ibr-099)", () => {
    const { document } = toJson(named(INVOICE, ["Harbour Supplies", "Harbour Trading"]));
    expect(document.supplier?.trading_name).toBe("Harbour Supplies");
    expect(document.ext?.["org.peppol"]?.unmapped?.map((f) => f.path)).toContain(
      "/Invoice/cac:AccountingSupplierParty[1]/cac:Party[1]/cac:PartyName[2]",
    );
    const back = toUbl(document, { target: "pint-aunz@1.1.4" });
    expect(back.ok ? [] : back.refusals.map((r) => r.rule)).toContain("ibr-099");
  });
});

describe("a received PINT category", () => {
  test("is read with its outer XML whitespace trimmed, as the validator reads it", () => {
    const padded = INVOICE.replace(/<cbc:ID>S<\/cbc:ID>/g, "<cbc:ID>\tK \n</cbc:ID>");
    const { document } = toJson(padded);
    expect(document.tax_codes?.map((c) => c.pint_category)).toEqual(["K"]);
  });
});
