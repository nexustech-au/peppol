/**
 * The kept fragments the library writes: the kinds it checks, and what any
 * other one carries that it refuses. The official examples' kept fragments
 * are all of those kinds, or carry nothing.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { elementMismatch, keptKind, uncheckedKind } from "../src/kept-fragments";
import { toJson } from "../src/to-json";
import { HAVE_ARTEFACTS } from "./helpers";

const REPO = new URL("../../../", import.meta.url).pathname;
const NS =
  'xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2" ' +
  'xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2"';
const el = (name: string, inner: string, attrs = "") => `<${name} ${NS}${attrs}>${inner}</${name}>`;

describe("kept fragments", () => {
  test.if(HAVE_ARTEFACTS)(
    "every official example's kept fragment is a kind checked, or carries nothing",
    () => {
      const flagged: string[] = [];
      let kept = 0;
      for (const target of ["pint-aunz@1.1.3", "pint-aunz@1.1.4"] as const)
        for (const kind of ["trn-invoice", "trn-creditnote"]) {
          const dir = join(REPO, "artefacts/cache", target, kind, "example");
          for (const name of readdirSync(dir))
            for (const f of toJson(readFileSync(join(dir, name)), { target }).document.ext?.[
              "org.peppol"
            ]?.unmapped ?? []) {
              kept++;
              if (uncheckedKind(f) !== undefined || elementMismatch(f)) flagged.push(f.path);
            }
        }
      expect(kept).toBeGreaterThan(400);
      expect(flagged).toEqual([]);
    },
  );

  test("the kinds checked, by the parent the path names and what the element is", () => {
    const cases: [string, string, string][] = [
      [
        "/Invoice/cac:TaxTotal[2]",
        el("cac:TaxTotal", '<cbc:TaxAmount currencyID="NZD">1</cbc:TaxAmount>'),
        "tax-total",
      ],
      ["/Invoice/cbc:TaxCurrencyCode[1]", el("cbc:TaxCurrencyCode", "NZD"), "tax-currency"],
      [
        "/Invoice/cac:InvoiceLine[1]/cac:Price[1]/cbc:BaseQuantity[1]",
        el("cbc:BaseQuantity", "2", ' unitCode="EA"'),
        "base-quantity",
      ],
      [
        "/Invoice/cac:InvoicePeriod[1]/cbc:DescriptionCode[1]",
        el("cbc:DescriptionCode", "432"),
        "period-code",
      ],
      [
        "/CreditNote/cac:CreditNoteLine[2]/cac:Item[1]/cac:CommodityClassification[1]",
        el(
          "cac:CommodityClassification",
          '<cbc:ItemClassificationCode listID="SRV">1</cbc:ItemClassificationCode>',
        ),
        "classification",
      ],
      [
        "/Invoice/cac:InvoiceLine[1]/cac:DocumentReference",
        el(
          "cac:DocumentReference",
          "<cbc:ID>1</cbc:ID><cbc:DocumentTypeCode>130</cbc:DocumentTypeCode>",
        ),
        "line-reference",
      ],
      [
        "/Invoice/cac:PayeeParty[1]",
        el(
          "cac:PayeeParty",
          '<cac:PartyIdentification><cbc:ID schemeID="SEPA">1</cbc:ID></cac:PartyIdentification>',
        ),
        "payee",
      ],
      [
        "/Invoice/cac:TaxRepresentativeParty[1]",
        el(
          "cac:TaxRepresentativeParty",
          "<cac:PostalAddress><cac:Country><cbc:IdentificationCode>NZ</cbc:IdentificationCode></cac:Country></cac:PostalAddress>",
        ),
        "tax-representative",
      ],
      [
        "/Invoice/cac:AdditionalDocumentReference[3]",
        el(
          "cac:AdditionalDocumentReference",
          '<cbc:ID>1</cbc:ID><cac:Attachment><cbc:EmbeddedDocumentBinaryObject mimeCode="text/csv" filename="a.csv">YQ==</cbc:EmbeddedDocumentBinaryObject></cac:Attachment>',
        ),
        "document-reference",
      ],
      [
        "/Invoice/cac:InvoiceLine[1]/cac:Price[1]/cac:AllowanceCharge[1]",
        el(
          "cac:AllowanceCharge",
          '<cbc:ChargeIndicator>false</cbc:ChargeIndicator><cbc:Amount currencyID="AUD">1</cbc:Amount>',
        ),
        "price-discount",
      ],
    ];
    for (const [path, xml, kind] of cases) {
      expect([path, keptKind({ path, xml })]).toEqual([path, kind]);
      expect([path, uncheckedKind({ path, xml })]).toEqual([path, undefined]);
    }
  });

  test("any other fragment: what it carries, or nothing to refuse", () => {
    const carried = (path: string, xml: string) => uncheckedKind({ path, xml });
    // A whole allowance on the document, a GST category, a date, a code.
    expect(
      carried(
        "/Invoice/cac:AllowanceCharge[2]",
        el("cac:AllowanceCharge", '<cbc:Amount currencyID="AUD">1</cbc:Amount>'),
      ),
    ).toBe("amount");
    const gst = el(
      "cac:ClassifiedTaxCategory",
      "<cbc:ID>S</cbc:ID><cac:TaxScheme><cbc:ID>GST</cbc:ID></cac:TaxScheme>",
    );
    expect(
      carried("/Invoice/cac:InvoiceLine[1]/cac:Item[1]/cac:ClassifiedTaxCategory[2]", gst),
    ).toBe("category");
    expect(
      carried("/Invoice/cac:InvoicePeriod[1]/cbc:StartDate[2]", el("cbc:StartDate", "2026-01-01")),
    ).toBe("date");
    expect(
      carried(
        "/Invoice/cac:TaxTotal[1]/cac:TaxSubtotal[1]/cac:TaxScheme",
        el("cac:TaxScheme", "<cbc:ID>GST</cbc:ID>"),
      ),
    ).toBe("scheme");
    expect(carried("/Invoice/cac:Foo[1]/cbc:Percent", el("cbc:Percent", "10"))).toBe("percent");
    expect(carried("/Invoice/cbc:BuyerReferenceCode", el("cbc:BuyerReferenceCode", "x"))).toBe(
      "code",
    );
    // A kind's element holding something else that carries a value isn't that kind.
    const payee = el(
      "cac:PayeeParty",
      "<cac:PostalAddress><cac:Country><cbc:IdentificationCode>AU</cbc:IdentificationCode></cac:Country></cac:PostalAddress>",
    );
    expect(keptKind({ path: "/Invoice/cac:PayeeParty[1]", xml: payee })).toBeUndefined();
    expect(carried("/Invoice/cac:PayeeParty[1]", payee)).toBe("code");
    const foreign = el("cac:PayeeParty", '<x:Code xmlns:x="urn:x">1</x:Code>');
    expect(carried("/Invoice/cac:PayeeParty[1]", foreign)).toBe("code");
    // In the wrong place, a kind is any other fragment.
    expect(
      carried("/Invoice/cac:Delivery[1]/cbc:DescriptionCode", el("cbc:DescriptionCode", "432")),
    ).toBe("code");
    // A tax scheme other than GST is the kept non-GST path, checked as such.
    expect(
      carried(
        "/Invoice/cac:InvoiceLine[1]/cac:Item[1]/cac:ClassifiedTaxCategory[2]",
        gst.replace("<cbc:ID>GST</cbc:ID>", "<cbc:ID>WET</cbc:ID>"),
      ),
    ).toBeUndefined();
    expect(carried("/Invoice/cac:Foo", el("cac:Foo", "<cac:TaxScheme/>"))).toBeUndefined();
    // Nothing carried: written as kept.
    expect(carried("/Invoice/cbc:Note[2]", el("cbc:Note", "hi"))).toBeUndefined();
    expect(carried("/Invoice/cbc:Note[2]", el("cbc:Note", "hi", ' languageID="en"'))).toBe("code");
    expect(
      carried("/Invoice/cbc:Note[2]", el("cbc:Note", "hi", ' x:foo="1" xmlns:x="urn:x"')),
    ).toBeUndefined();
  });

  test("a kept attribute that is an identifier or a code carries a code", () => {
    const at =
      "/Invoice/cac:AccountingSupplierParty[1]/cac:Party[1]/cac:PartyIdentification[1]/cbc:ID[1]";
    expect(uncheckedKind({ path: `${at}/@schemeID`, xml: 'schemeID=""' })).toBe("code");
    expect(uncheckedKind({ path: `${at}/@Q{urn:x}listCode`, xml: 'Q{urn:x}listCode="1"' })).toBe(
      "code",
    );
    expect(uncheckedKind({ path: `${at}/@foo`, xml: 'foo="bar"' })).toBeUndefined();
    expect(elementMismatch({ path: `${at}/@schemeID`, xml: 'schemeID=""' })).toBe(false);
  });

  test("an element other than its path names is a mismatch, and carries nothing to name", () => {
    const subtotal = el("cac:TaxSubtotal", '<cbc:TaxAmount currencyID="AUD">1</cbc:TaxAmount>');
    for (const path of ["/Invoice/cac:TaxTotal[2]", "/CreditNote/cac:TaxTotal"]) {
      expect(elementMismatch({ path, xml: subtotal })).toBe(true);
      expect(uncheckedKind({ path, xml: subtotal })).toBeUndefined();
      expect(keptKind({ path, xml: subtotal })).toBeUndefined();
    }
    expect(
      elementMismatch({ path: "/Invoice/cac:TaxTotal[1]/cac:TaxSubtotal[3]", xml: subtotal }),
    ).toBe(false);
    // Not well-formed, or not a fragment at all: placing it warns, nothing here.
    for (const f of [
      { path: "/Invoice/cbc:Note", xml: "<cbc:Note>" },
      { path: 1, xml: "x" },
      undefined,
    ] as unknown as { path: string; xml: string }[]) {
      expect(elementMismatch(f)).toBe(false);
      expect(uncheckedKind(f)).toBeUndefined();
      expect(keptKind(f)).toBeUndefined();
    }
  });
});
