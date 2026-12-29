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

let marks = 0;
/** A value no other case or vector holds, to find a written fragment by. */
const mark = () => `KEPT-${++marks}`;
const leaf = (name: string, value = mark()) => `<${name} ${NS}>${value}</${name}>`;
const mandate = (id = mark()) =>
  `<cac:PaymentMandate ${NS}><cbc:ID>${id}</cbc:ID></cac:PaymentMandate>`;
const despatch = (id = mark()) =>
  `<cac:DespatchLineReference ${NS}><cbc:LineID>NA</cbc:LineID><cac:DocumentReference><cbc:ID>${id}</cbc:ID></cac:DocumentReference></cac:DespatchLineReference>`;
const partyName = () => `<cac:PartyName ${NS}><cbc:Name>${mark()}</cbc:Name></cac:PartyName>`;
const supplier = "/Invoice/cac:AccountingSupplierParty[1]/cac:Party[1]";
const reason =
  "/Invoice/cac:TaxTotal[1]/cac:TaxSubtotal[1]/cac:TaxCategory[1]/cbc:TaxExemptionReason";

interface Case {
  rule: string;
  path: string;
  xml: string;
  /** Kept before the case's fragment: a parent it needs, or a second of what is counted. */
  before?: { path: string; xml: string };
  /** Where the count isn't reached, the outcome the [1] form has. */
  unreached?: unknown;
}

/** Each count rule's counted element, by its path with no last index. */
const CASES: Case[] = [
  // The library writes one trading name; a kept name beside it makes two.
  { rule: "ibr-099", path: `${supplier}/cac:PartyName`, xml: partyName() },
  {
    rule: "ibr-112",
    path: "/Invoice/cac:AccountingCustomerParty[1]/cac:Party[1]/cac:PartyName",
    xml: partyName(),
  },
  {
    rule: "ibr-101",
    path: `${supplier}/cac:PartyLegalEntity[1]/cbc:CompanyLegalForm`,
    xml: leaf("cbc:CompanyLegalForm"),
  },
  {
    rule: "ibr-sr-53",
    path: `${supplier}/cac:PostalAddress[1]/cac:AddressLine`,
    xml: `<cac:AddressLine ${NS}><cbc:Line>${mark()}</cbc:Line></cac:AddressLine>`,
  },
  {
    rule: "ibr-107",
    path: "/Invoice/cac:Delivery",
    xml: `<cac:Delivery ${NS}><cbc:ID>${mark()}</cbc:ID></cac:Delivery>`,
  },
  {
    rule: "ibr-108",
    path: "/Invoice/cac:Delivery[1]/cac:DeliveryParty[1]/cac:PartyName",
    xml: partyName(),
  },
  { rule: "ibr-sr-51", path: "/Invoice/cbc:Note", xml: leaf("cbc:Note") },
  { rule: "ibr-sr-34", path: "/Invoice/cac:InvoiceLine[1]/cbc:Note", xml: leaf("cbc:Note") },
  {
    rule: "ibr-sr-67",
    path: "/Invoice/cac:InvoiceLine[1]/cac:DespatchLineReference",
    xml: despatch(),
  },
  {
    // A reference kept in a kept despatch line reference can fail rules the library doesn't evaluate there.
    rule: "ibr-sr-62",
    path: "/Invoice/cac:InvoiceLine[1]/cac:DespatchLineReference[1]/cac:DocumentReference",
    xml: `<cac:DocumentReference ${NS}><cbc:ID>${mark()}</cbc:ID></cac:DocumentReference>`,
    before: { path: "/Invoice/cac:InvoiceLine[1]/cac:DespatchLineReference[1]", xml: despatch() },
    unreached: { refusals: [["unmapped", "invalid_value", ["/ext/org.peppol/unmapped/1"]]] },
  },
  {
    rule: "ibr-sr-38",
    path: "/Invoice/cac:InvoiceLine[1]/cac:Item[1]/cac:ClassifiedTaxCategory[1]/cbc:TaxExemptionReason",
    xml: leaf("cbc:TaxExemptionReason"),
  },
  {
    // The library writes no exemption reason: a second is kept beside the case's.
    rule: "ibr-sr-32",
    path: reason,
    xml: leaf("cbc:TaxExemptionReason"),
    before: { path: `${reason}[2]`, xml: leaf("cbc:TaxExemptionReason") },
  },
  ...[1, 2, 3].flatMap((k): Case[] => {
    const means = `/Invoice/cac:PaymentMeans[${k}]`;
    return [
      { rule: "aligned-ibrp-065", path: `${means}/cbc:PaymentID`, xml: leaf("cbc:PaymentID") },
      { rule: "ibr-067", path: `${means}/cac:PaymentMandate`, xml: mandate() },
      {
        rule: "ibr-066",
        path: `${means}/cac:CardAccount`,
        xml: `<cac:CardAccount ${NS}><cbc:PrimaryAccountNumberID>${mark()}</cbc:PrimaryAccountNumberID><cbc:NetworkID>VISA</cbc:NetworkID></cac:CardAccount>`,
      },
      {
        // An identifier kept in a kept mandate isn't placed: the library writes no mandate to place it in.
        rule: "ibr-sr-28",
        path: `${means}/cac:PaymentMandate[1]/cbc:ID`,
        xml: leaf("cbc:ID"),
        before: { path: `${means}/cac:PaymentMandate[1]`, xml: mandate() },
        unreached: { warnings: [["W_UNMAPPED_NOT_PLACED", "/ext/org.peppol/unmapped/1"]] },
      },
    ];
  }),
];

const run = (c: Case, path: string, target: (typeof TARGETS)[number]) =>
  toUbl(
    {
      ...document,
      ext: { "org.peppol": { unmapped: [...(c.before ? [c.before] : []), { path, xml: c.xml }] } },
    },
    { target },
  );
const outcome = (c: Case, path: string, target: (typeof TARGETS)[number]) => {
  const out = run(c, path, target);
  return out.ok
    ? { xml: out.xml, warnings: out.report.warnings.map((w) => [w.code, w.pointer]) }
    : { refusals: out.refusals.map((r) => [r.rule, r.reason, r.pointers]) };
};

describe("count rules on a kept path with no index on its last step", () => {
  test("every count rule's element is counted, written and warned of as its [1] form is", () => {
    expect(new Set(CASES.map((c) => c.rule)).size).toBe(16);
    for (const target of TARGETS)
      for (const c of CASES)
        expect([c.rule, c.path, outcome(c, c.path, target)]).toEqual([
          c.rule,
          c.path,
          outcome(c, `${c.path}[1]`, target),
        ]);
  });

  test("each [1] form is placed and counted: written where its count holds, else refused under its rule", () => {
    for (const target of TARGETS)
      for (const c of CASES) {
        const out = run(c, `${c.path}[1]`, target);
        const pointer = `/ext/org.peppol/unmapped/${c.before ? 1 : 0}`;
        if (c.unreached !== undefined) {
          const got = out.ok
            ? {
                warnings: out.report.warnings
                  .filter((w) => w.pointer?.startsWith("/ext"))
                  .map((w) => [w.code, w.pointer]),
              }
            : { refusals: out.refusals.map((r) => [r.rule, r.reason, r.pointers]) };
          expect<unknown[]>([c.rule, c.path, got]).toEqual([c.rule, c.path, c.unreached]);
          continue;
        }
        const value = /KEPT-\d+/.exec(c.xml)?.[0] ?? "";
        const reached = out.ok
          ? out.xml.includes(`>${value}<`) &&
            !out.report.warnings.some(
              (w) => w.code === "W_UNMAPPED_NOT_PLACED" && w.pointer === pointer,
            )
          : out.refusals.some((r) => r.rule === c.rule && r.pointers.includes(pointer));
        expect([target, c.rule, c.path, reached]).toEqual([target, c.rule, c.path, true]);
      }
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
