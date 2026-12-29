// A kept path with no index on its last step is placed as at [1]
// (src/to-ubl.ts), so each count rule (src/kept-counts.ts) must count it
// as its [1] form is counted: the same refusals, warnings and written
// document. The document has a payment reference, two account payment
// means and a BPAY one, a delivery, a note, a line note and trading
// names, so each counted element's parent is written.
import { describe, expect, test } from "bun:test";
import type { BookkeeDocument } from "../src/document";
import { toUbl } from "../src/to-ubl";
import { VECTORS } from "./helpers";

const NS = [
  'xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2"',
  'xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2"',
].join(" ");
const TARGETS = ["pint-aunz@1.1.3", "pint-aunz@1.1.4"] as const;

const vector = async (name: string) =>
  (await Bun.file(new URL(`converter/${name}.json`, VECTORS)).json()).document as BookkeeDocument;
const payment = await vector("payment");
const document: BookkeeDocument = {
  ...payment,
  supplier: { ...payment.supplier, trading_name: "Harbour" },
  buyer: { ...payment.buyer, trading_name: "Cafe" },
  delivery: (await vector("delivery")).delivery,
  notes: ["Thanks"],
  lines: (payment.lines ?? []).map((l) => ({ ...l, note: "Line note" })),
} as BookkeeDocument;

const leaf = (name: string, value = "K-1") => `<${name} ${NS}>${value}</${name}>`;
const mandate = `<cac:PaymentMandate ${NS}><cbc:ID>M-1</cbc:ID></cac:PaymentMandate>`;
const despatch = `<cac:DespatchLineReference ${NS}><cbc:LineID>NA</cbc:LineID><cac:DocumentReference><cbc:ID>D-1</cbc:ID></cac:DocumentReference></cac:DespatchLineReference>`;
const supplier = "/Invoice/cac:AccountingSupplierParty[1]/cac:Party[1]";

/** Each count rule's counted element, by its path with no last index, and any kept parent it needs. */
const CASES: { rule: string; path: string; xml: string; parent?: { path: string; xml: string } }[] =
  [
    { rule: "ibr-099", path: `${supplier}/cac:PartyName[1]/cbc:Name`, xml: leaf("cbc:Name") },
    {
      rule: "ibr-112",
      path: "/Invoice/cac:AccountingCustomerParty[1]/cac:Party[1]/cac:PartyName[1]/cbc:Name",
      xml: leaf("cbc:Name"),
    },
    {
      rule: "ibr-101",
      path: `${supplier}/cac:PartyLegalEntity[1]/cbc:CompanyLegalForm`,
      xml: leaf("cbc:CompanyLegalForm"),
    },
    {
      rule: "ibr-sr-53",
      path: `${supplier}/cac:PostalAddress[1]/cac:AddressLine`,
      xml: `<cac:AddressLine ${NS}><cbc:Line>K</cbc:Line></cac:AddressLine>`,
    },
    {
      rule: "ibr-107",
      path: "/Invoice/cac:Delivery",
      xml: `<cac:Delivery ${NS}><cbc:ActualDeliveryDate>2026-01-02</cbc:ActualDeliveryDate></cac:Delivery>`,
    },
    {
      rule: "ibr-108",
      path: "/Invoice/cac:Delivery[1]/cac:DeliveryParty[1]/cac:PartyName",
      xml: `<cac:PartyName ${NS}><cbc:Name>K</cbc:Name></cac:PartyName>`,
    },
    { rule: "ibr-sr-51", path: "/Invoice/cbc:Note", xml: leaf("cbc:Note") },
    { rule: "ibr-sr-34", path: "/Invoice/cac:InvoiceLine[1]/cbc:Note", xml: leaf("cbc:Note") },
    {
      rule: "ibr-sr-67",
      path: "/Invoice/cac:InvoiceLine[1]/cac:DespatchLineReference",
      xml: despatch,
    },
    {
      rule: "ibr-sr-62",
      path: "/Invoice/cac:InvoiceLine[1]/cac:DespatchLineReference[1]/cac:DocumentReference",
      xml: `<cac:DocumentReference ${NS}><cbc:ID>D-2</cbc:ID></cac:DocumentReference>`,
      parent: { path: "/Invoice/cac:InvoiceLine[1]/cac:DespatchLineReference[1]", xml: despatch },
    },
    {
      rule: "ibr-sr-38",
      path: "/Invoice/cac:InvoiceLine[1]/cac:Item[1]/cac:ClassifiedTaxCategory[1]/cbc:TaxExemptionReason",
      xml: leaf("cbc:TaxExemptionReason"),
    },
    {
      rule: "ibr-sr-32",
      path: "/Invoice/cac:TaxTotal[1]/cac:TaxSubtotal[1]/cac:TaxCategory[1]/cbc:TaxExemptionReason",
      xml: leaf("cbc:TaxExemptionReason"),
    },
    ...[1, 2, 3].flatMap((k) => {
      const means = `/Invoice/cac:PaymentMeans[${k}]`;
      return [
        {
          rule: "aligned-ibrp-065",
          path: `${means}/cbc:PaymentID`,
          xml: leaf("cbc:PaymentID", "PAY-2"),
        },
        { rule: "ibr-067", path: `${means}/cac:PaymentMandate`, xml: mandate },
        {
          rule: "ibr-066",
          path: `${means}/cac:CardAccount`,
          xml: `<cac:CardAccount ${NS}><cbc:PrimaryAccountNumberID>1234</cbc:PrimaryAccountNumberID><cbc:NetworkID>VISA</cbc:NetworkID></cac:CardAccount>`,
        },
        {
          rule: "ibr-sr-28",
          path: `${means}/cac:PaymentMandate[1]/cbc:ID`,
          xml: leaf("cbc:ID", "M-2"),
          parent: { path: `${means}/cac:PaymentMandate[1]`, xml: mandate },
        },
      ];
    }),
  ];

const outcome = (
  fragment: { path: string; xml: string },
  parent: { path: string; xml: string } | undefined,
  target: (typeof TARGETS)[number],
) => {
  const out = toUbl(
    { ...document, ext: { "org.peppol": { unmapped: [...(parent ? [parent] : []), fragment] } } },
    { target },
  );
  return out.ok
    ? { xml: out.xml, warnings: out.report.warnings.map((w) => [w.code, w.pointer]) }
    : { refusals: out.refusals.map((r) => [r.rule, r.reason, r.pointers]) };
};

describe("count rules on a kept path with no index on its last step", () => {
  test("every count rule's element is counted, written and warned of as its [1] form is", () => {
    expect(new Set(CASES.map((c) => c.rule)).size).toBe(16);
    for (const target of TARGETS)
      for (const { rule, path, xml, parent } of CASES)
        expect([rule, path, outcome({ path, xml }, parent, target)]).toEqual([
          rule,
          path,
          outcome({ path: `${path}[1]`, xml }, parent, target),
        ]);
  });

  test("a payment identifier kept on the second of two account payment means, with no index, is written in the reference's place", () => {
    for (const target of TARGETS) {
      const out = toUbl(
        {
          ...payment,
          ext: {
            "org.peppol": {
              unmapped: [
                {
                  path: "/Invoice/cac:PaymentMeans[2]/cbc:PaymentID",
                  xml: leaf("cbc:PaymentID", "PAY-2"),
                },
              ],
            },
          },
        },
        { target },
      );
      expect(out.ok ? [] : out.refusals.map((r) => r.rule)).toEqual([]);
      const means = out.ok
        ? (out.xml.match(/<cac:PaymentMeans>[\s\S]*?<\/cac:PaymentMeans>/g) ?? [])
        : [];
      // One identifier each: the reference on the first, the kept one on the second.
      expect(means.map((m) => m.match(/<cbc:PaymentID>[^<]*<\/cbc:PaymentID>/g))).toEqual([
        ["<cbc:PaymentID>INV-1004</cbc:PaymentID>"],
        ["<cbc:PaymentID>PAY-2</cbc:PaymentID>"],
        ["<cbc:PaymentID>1004000017</cbc:PaymentID>"],
      ]);
    }
  });
});
