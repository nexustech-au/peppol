// The count rules toUbl evaluates on the written document (src/kept-counts.ts),
// for a kept element at the place each counts. Each rule has a case where
// the count is exceeded, refused under the rule, and one where it isn't,
// written; each outcome is pinned exactly. A kept path with no index on its
// last step is placed as at [1], so each case also gives with no last index
// exactly what its [1] form gives.
import { describe, expect, test } from "bun:test";
import type { BookkeeDocument } from "../src/document";
import { COUNTED_RULES, keptCountFindings } from "../src/kept-counts";
import { toUbl } from "../src/to-ubl";
import { parseXml } from "../src/xml/parse";
import { NS as XMLNS, type XmlElement } from "../src/xml/tree";
import { VECTORS } from "./helpers";

const NS = [
  'xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2"',
  'xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2"',
].join(" ");
const TARGETS = ["pint-aunz@1.1.3", "pint-aunz@1.1.4"] as const;
type Target = (typeof TARGETS)[number];

const vector = async (name: string) =>
  (await Bun.file(new URL(`converter/${name}.json`, VECTORS)).json()).document as BookkeeDocument;
// A payment reference, two account payment means and a BPAY one (with a CRN).
const base = await vector("payment");
const delivery = (await vector("delivery")).delivery;
const { party_name: _name, ...namelessDelivery } = delivery ?? {};
const DOCS = {
  base,
  names: {
    ...base,
    supplier: { ...base.supplier, trading_name: "Harbour" },
    buyer: { ...base.buyer, trading_name: "Cafe" },
  },
  delivery: { ...base, delivery },
  namelessDelivery: { ...base, delivery: namelessDelivery },
  note: { ...base, notes: ["Thanks"] },
  // A third address line is written as the address line.
  threeLines: {
    ...base,
    supplier: {
      ...base.supplier,
      address: { ...base.supplier?.address, lines: ["12 Wharf St", "Level 2", "Rear"] },
    },
  },
  noCrn: {
    ...base,
    payment: {
      ...base.payment,
      means: base.payment?.means?.map((m) =>
        m.bpay ? { ...m, bpay: { biller_code: "123456" } } : m,
      ),
    },
  },
  // Input-taxed (E), where an exemption reason is allowed.
  exempt: {
    ...base,
    tax_codes: [{ id: "E0", category: "GST", rate: "input_taxed", percent: "0" }],
    lines: (base.lines ?? []).map((l) => ({ ...l, tax: { code: "E0", amount: "0.00" } })),
    taxes: [{ code: "E0", base: "179.90", amount: "0.00" }],
    totals: { ...base.totals, tax: "0.00", total: "179.90", due: "179.90" },
  },
} as Record<string, BookkeeDocument>;

let marks = 0;
/** A value no other case or vector holds, to find a written fragment by. */
const mark = () => `KEPT-${++marks}`;
const leaf = (name: string) => `<${name} ${NS}>${mark()}</${name}>`;
const partyName = () => `<cac:PartyName ${NS}><cbc:Name>${mark()}</cbc:Name></cac:PartyName>`;
const card = () =>
  `<cac:CardAccount ${NS}><cbc:PrimaryAccountNumberID>${mark()}</cbc:PrimaryAccountNumberID><cbc:NetworkID>VISA</cbc:NetworkID></cac:CardAccount>`;
const mandate = (...ids: string[]) =>
  `<cac:PaymentMandate ${NS}>${(ids.length ? ids : [mark()]).map((id) => `<cbc:ID>${id}</cbc:ID>`).join("")}</cac:PaymentMandate>`;
const despatch = (...ids: string[]) =>
  `<cac:DespatchLineReference ${NS}><cbc:LineID>NA</cbc:LineID>${(ids.length ? ids : [mark()]).map((id) => `<cac:DocumentReference><cbc:ID>${id}</cbc:ID></cac:DocumentReference>`).join("")}</cac:DespatchLineReference>`;
const supplier = "/Invoice/cac:AccountingSupplierParty[1]/cac:Party[1]";
const buyer = "/Invoice/cac:AccountingCustomerParty[1]/cac:Party[1]";
const line = "/Invoice/cac:InvoiceLine[1]";
const itemReason = `${line}/cac:Item[1]/cac:ClassifiedTaxCategory[1]/cbc:TaxExemptionReason`;
const rowReason =
  "/Invoice/cac:TaxTotal[1]/cac:TaxSubtotal[1]/cac:TaxCategory[1]/cbc:TaxExemptionReason";
const means = (k: number) => `/Invoice/cac:PaymentMeans[${k}]`;

type Kept = { path: string; xml: string };
type Refused = [rule: string, pointers: number[]][];
interface Case {
  rule: string;
  doc: keyof typeof DOCS;
  /** Kept before the case's fragment: a second of what is counted, or a parent. */
  before?: Kept[];
  /** The case's fragment, its path with no last index. */
  path: string;
  xml: string;
  /** "written", or the refusals by rule and the kept fragments each points at; by target where they differ. */
  expect: "written" | Refused | ((target: Target) => "written" | Refused);
}

const CASES: Case[] = [
  // The library writes one trading name when one is given.
  {
    rule: "ibr-099",
    doc: "base",
    path: `${supplier}/cac:PartyName`,
    xml: partyName(),
    expect: "written",
  },
  {
    rule: "ibr-099",
    doc: "names",
    path: `${supplier}/cac:PartyName`,
    xml: partyName(),
    expect: [["ibr-099", [0]]],
  },
  {
    rule: "ibr-112",
    doc: "base",
    path: `${buyer}/cac:PartyName`,
    xml: partyName(),
    expect: "written",
  },
  {
    rule: "ibr-112",
    doc: "names",
    path: `${buyer}/cac:PartyName`,
    xml: partyName(),
    expect: [["ibr-112", [0]]],
  },
  {
    rule: "ibr-101",
    doc: "base",
    path: `${supplier}/cac:PartyLegalEntity[1]/cbc:CompanyLegalForm`,
    xml: leaf("cbc:CompanyLegalForm"),
    expect: "written",
  },
  {
    // UBL allows one legal form a legal entity, so the second is in a second entity
    // (itself refused under `unmapped`: a second legal entity is checked nowhere).
    rule: "ibr-101",
    doc: "base",
    before: [
      {
        path: `${supplier}/cac:PartyLegalEntity[2]`,
        xml: `<cac:PartyLegalEntity ${NS}><cbc:RegistrationName>Other</cbc:RegistrationName><cbc:CompanyLegalForm>${mark()}</cbc:CompanyLegalForm></cac:PartyLegalEntity>`,
      },
    ],
    path: `${supplier}/cac:PartyLegalEntity[1]/cbc:CompanyLegalForm`,
    xml: leaf("cbc:CompanyLegalForm"),
    expect: [
      ["unmapped", [0]],
      ["ibr-101", [0, 1]],
    ],
  },
  {
    rule: "ibr-sr-53",
    doc: "base",
    path: `${supplier}/cac:PostalAddress[1]/cac:AddressLine`,
    xml: `<cac:AddressLine ${NS}><cbc:Line>${mark()}</cbc:Line></cac:AddressLine>`,
    expect: "written",
  },
  {
    rule: "ibr-sr-53",
    doc: "threeLines",
    path: `${supplier}/cac:PostalAddress[1]/cac:AddressLine`,
    xml: `<cac:AddressLine ${NS}><cbc:Line>${mark()}</cbc:Line></cac:AddressLine>`,
    expect: [["ibr-sr-53", [0]]],
  },
  {
    rule: "ibr-107",
    doc: "base",
    path: "/Invoice/cac:Delivery",
    xml: `<cac:Delivery ${NS}><cbc:ID>${mark()}</cbc:ID></cac:Delivery>`,
    expect: "written",
  },
  {
    rule: "ibr-107",
    doc: "delivery",
    path: "/Invoice/cac:Delivery",
    xml: `<cac:Delivery ${NS}><cbc:ID>${mark()}</cbc:ID></cac:Delivery>`,
    expect: [["ibr-107", [0]]],
  },
  {
    // With no deliver-to name, the library writes no delivery party: the kept one holds the name.
    rule: "ibr-108",
    doc: "namelessDelivery",
    path: "/Invoice/cac:Delivery[1]/cac:DeliveryParty",
    xml: `<cac:DeliveryParty ${NS}><cac:PartyName><cbc:Name>${mark()}</cbc:Name></cac:PartyName></cac:DeliveryParty>`,
    expect: "written",
  },
  {
    rule: "ibr-108",
    doc: "delivery",
    path: "/Invoice/cac:Delivery[1]/cac:DeliveryParty[1]/cac:PartyName",
    xml: partyName(),
    expect: [["ibr-108", [0]]],
  },
  {
    rule: "ibr-sr-51",
    doc: "base",
    path: "/Invoice/cbc:Note",
    xml: leaf("cbc:Note"),
    expect: "written",
  },
  {
    rule: "ibr-sr-51",
    doc: "note",
    path: "/Invoice/cbc:Note",
    xml: leaf("cbc:Note"),
    expect: [["ibr-sr-51", [0]]],
  },
  {
    rule: "ibr-sr-34",
    doc: "base",
    path: `${line}/cbc:Note`,
    xml: leaf("cbc:Note"),
    expect: "written",
  },
  {
    rule: "ibr-sr-34",
    doc: "base",
    before: [{ path: `${line}/cbc:Note[2]`, xml: leaf("cbc:Note") }],
    path: `${line}/cbc:Note`,
    xml: leaf("cbc:Note"),
    expect: [["ibr-sr-34", [0, 1]]],
  },
  {
    rule: "ibr-sr-67",
    doc: "base",
    path: `${line}/cac:DespatchLineReference`,
    xml: despatch(),
    expect: "written",
  },
  {
    // In PINT A-NZ 1.1.4 only.
    rule: "ibr-sr-67",
    doc: "base",
    before: [{ path: `${line}/cac:DespatchLineReference[2]`, xml: despatch() }],
    path: `${line}/cac:DespatchLineReference`,
    xml: despatch(),
    expect: (target) => (target === "pint-aunz@1.1.4" ? [["ibr-sr-67", [0, 1]]] : "written"),
  },
  {
    rule: "ibr-sr-38",
    doc: "exempt",
    path: itemReason,
    xml: leaf("cbc:TaxExemptionReason"),
    expect: "written",
  },
  {
    rule: "ibr-sr-38",
    doc: "exempt",
    before: [{ path: `${itemReason}[2]`, xml: leaf("cbc:TaxExemptionReason") }],
    path: itemReason,
    xml: leaf("cbc:TaxExemptionReason"),
    expect: [["ibr-sr-38", [0, 1]]],
  },
  {
    rule: "ibr-sr-32",
    doc: "exempt",
    path: rowReason,
    xml: leaf("cbc:TaxExemptionReason"),
    expect: "written",
  },
  {
    // The library writes no exemption reason: a second is kept beside the case's.
    rule: "ibr-sr-32",
    doc: "exempt",
    before: [{ path: `${rowReason}[2]`, xml: leaf("cbc:TaxExemptionReason") }],
    path: rowReason,
    xml: leaf("cbc:TaxExemptionReason"),
    expect: [["ibr-sr-32", [0, 1]]],
  },
  ...[1, 2, 3].flatMap((k): Case[] => {
    const other = k === 1 ? 2 : 1;
    return [
      // On an account means, a kept identifier is written in the reference's place.
      {
        rule: "aligned-ibrp-065",
        doc: k === 3 ? "noCrn" : "base",
        path: `${means(k)}/cbc:PaymentID`,
        xml: leaf("cbc:PaymentID"),
        expect: "written",
      },
      // BPAY's CRN is its identifier; on the others a second is kept.
      {
        rule: "aligned-ibrp-065",
        doc: "base",
        before:
          k === 3 ? [] : [{ path: `${means(k)}/cbc:PaymentID[2]`, xml: leaf("cbc:PaymentID") }],
        path: `${means(k)}/cbc:PaymentID`,
        xml: leaf("cbc:PaymentID"),
        expect: [["aligned-ibrp-065", k === 3 ? [0] : [0, 1]]],
      },
      {
        rule: "ibr-066",
        doc: "base",
        path: `${means(k)}/cac:CardAccount`,
        xml: card(),
        expect: "written",
      },
      // UBL allows one a payment means: the second is on another means.
      {
        rule: "ibr-066",
        doc: "base",
        before: [{ path: `${means(other)}/cac:CardAccount[1]`, xml: card() }],
        path: `${means(k)}/cac:CardAccount`,
        xml: card(),
        expect: [["ibr-066", [0, 1]]],
      },
      {
        rule: "ibr-067",
        doc: "base",
        path: `${means(k)}/cac:PaymentMandate`,
        xml: mandate(),
        expect: "written",
      },
      {
        rule: "ibr-067",
        doc: "base",
        before: [{ path: `${means(other)}/cac:PaymentMandate[1]`, xml: mandate() }],
        path: `${means(k)}/cac:PaymentMandate`,
        xml: mandate(),
        expect: [["ibr-067", [0, 1]]],
      },
    ];
  }),
];

const keptAt = (i: number) => `/ext/org.peppol/unmapped/${i}`;

/** The two count rules no written document reaches (see below), at the outcomes toUbl has. */
const UNREACHED: (Omit<Case, "expect"> & { expect: unknown })[] = [
  {
    rule: "ibr-sr-28",
    doc: "base",
    before: [{ path: `${means(2)}/cac:PaymentMandate[1]`, xml: mandate() }],
    path: `${means(2)}/cac:PaymentMandate[1]/cbc:ID`,
    xml: leaf("cbc:ID"),
    expect: { warnings: [["W_UNMAPPED_NOT_PLACED", keptAt(1)]] },
  },
  {
    rule: "ibr-sr-28",
    doc: "base",
    path: `${means(2)}/cac:PaymentMandate`,
    xml: mandate(mark(), mark()),
    expect: { refusals: [["unmapped", [keptAt(0)]]] },
  },
  {
    rule: "ibr-sr-62",
    doc: "base",
    before: [{ path: `${line}/cac:DespatchLineReference[1]`, xml: despatch() }],
    path: `${line}/cac:DespatchLineReference[1]/cac:DocumentReference`,
    xml: `<cac:DocumentReference ${NS}><cbc:ID>${mark()}</cbc:ID></cac:DocumentReference>`,
    expect: { refusals: [["unmapped", [keptAt(1)]]] },
  },
  {
    rule: "ibr-sr-62",
    doc: "base",
    path: `${line}/cac:DespatchLineReference`,
    xml: despatch(mark(), mark()),
    expect: { refusals: [["unmapped", [keptAt(0)]]] },
  },
];

const run = (c: Case, path: string, target: Target) =>
  toUbl(
    {
      ...(DOCS[c.doc] as BookkeeDocument),
      ext: { "org.peppol": { unmapped: [...(c.before ?? []), { path, xml: c.xml }] } },
    },
    { target },
  );
const outcome = (c: Case, path: string, target: Target) => {
  const out = run(c, path, target);
  return out.ok
    ? { xml: out.xml, warnings: out.report.warnings.map((w) => [w.code, w.pointer]) }
    : { refusals: out.refusals.map((r) => [r.rule, r.reason, r.pointers]) };
};
const label = (c: Case, target: Target) => `${target} ${c.rule} ${c.doc} ${c.path}`;

describe("count rules on a kept element at the place each counts", () => {
  test("every count rule has a case over its count and one within it", () => {
    for (const rule of new Set(CASES.map((c) => c.rule))) {
      const kinds = CASES.filter((c) => c.rule === rule).map((c) => typeof c.expect);
      expect([rule, kinds.includes("string"), kinds.some((k) => k !== "string")]).toEqual([
        rule,
        true,
        true,
      ]);
    }
    // With ibr-sr-28 and ibr-sr-62, below: every count rule, so a new one without a case fails.
    expect(new Set([...CASES, ...UNREACHED].map((c) => c.rule))).toEqual(new Set(COUNTED_RULES));
  });

  test("each [1] form is refused exactly under its rule over the count, and written within it", () => {
    for (const target of TARGETS)
      for (const c of CASES) {
        const want = typeof c.expect === "function" ? c.expect(target) : c.expect;
        const out = run(c, `${c.path}[1]`, target);
        if (want === "written") {
          const value = /KEPT-\d+/.exec(c.xml)?.[0] ?? "";
          expect([
            label(c, target),
            out.ok && out.xml.includes(`>${value}<`),
            out.ok
              ? out.report.warnings.filter((w) => w.pointer?.startsWith("/ext"))
              : out.refusals,
          ]).toEqual([label(c, target), true, []]);
        } else
          expect([
            label(c, target),
            out.ok ? [] : out.refusals.map((r) => [r.rule, r.pointers]),
          ]).toEqual([label(c, target), want.map(([rule, at]) => [rule, at.map(keptAt)])]);
      }
  });

  test("each gives with no index on its last step exactly what its [1] form gives", () => {
    for (const target of TARGETS)
      for (const c of CASES)
        expect([label(c, target), outcome(c, c.path, target)]).toEqual([
          label(c, target),
          outcome(c, `${c.path}[1]`, target),
        ]);
  });

  test("a payment identifier kept on the second of two account payment means, with no index, is written in the reference's place", () => {
    for (const target of TARGETS) {
      const out = toUbl(
        {
          ...base,
          ext: {
            "org.peppol": {
              unmapped: [
                {
                  path: "/Invoice/cac:PaymentMeans[2]/cbc:PaymentID",
                  xml: `<cbc:PaymentID ${NS}>PAY-2</cbc:PaymentID>`,
                },
              ],
            },
          },
        },
        { target },
      );
      expect(out.ok ? [] : out.refusals.map((r) => r.rule)).toEqual([]);
      const written = out.ok
        ? (out.xml.match(/<cac:PaymentMeans>[\s\S]*?<\/cac:PaymentMeans>/g) ?? [])
        : [];
      // One identifier each: the reference on the first, the kept one on the second.
      expect(written.map((m) => m.match(/<cbc:PaymentID>[^<]*<\/cbc:PaymentID>/g))).toEqual([
        ["<cbc:PaymentID>INV-1004</cbc:PaymentID>"],
        ["<cbc:PaymentID>PAY-2</cbc:PaymentID>"],
        ["<cbc:PaymentID>1004000017</cbc:PaymentID>"],
      ]);
    }
  });
});

// ibr-sr-28 (a mandate's reference) and ibr-sr-62 (a despatch line
// reference's document reference) count what UBL 2.1 allows once in its
// parent, a parent itself allowed once a payment means or line reference,
// and the library writes neither parent. Two kept are refused under the
// schema (`unmapped`) before the count, and a kept element in a kept parent
// isn't placed or is refused there, so toUbl can't reach either count: each
// is pinned at those outcomes, and its row is evaluated on a tree that holds
// two.
describe("the two count rules no written document reaches", () => {
  test("toUbl refuses or leaves unplaced each, the same with no last index", () => {
    for (const target of TARGETS)
      for (const c of UNREACHED) {
        const at = (path: string) => {
          const out = run(c as Case, path, target);
          return out.ok
            ? {
                warnings: out.report.warnings
                  .filter((w) => w.pointer?.startsWith("/ext"))
                  .map((w) => [w.code, w.pointer]),
              }
            : { refusals: out.refusals.map((r) => [r.rule, r.pointers]) };
        };
        expect<unknown[]>([label(c as Case, target), at(`${c.path}[1]`)]).toEqual([
          label(c as Case, target),
          c.expect,
        ]);
        expect(outcome(c as Case, c.path, target)).toEqual(
          outcome(c as Case, `${c.path}[1]`, target),
        );
      }
  });

  const findings = (xml: string, kept: (root: XmlElement) => XmlElement, target: Target) => {
    const root = parseXml(xml);
    return keptCountFindings(root, new Map([[0, { el: kept(root) }]]), target).map((f) => [
      f.rule,
      f.indexes,
    ]);
  };
  const child = (el: XmlElement, local: string) =>
    el.children.find(
      (c): c is XmlElement => c.kind === "element" && c.local === local && c.ns === XMLNS.cac,
    ) as XmlElement;
  const INVOICE = 'xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2"';

  test("each row counts two kept where a tree holds them", () => {
    for (const target of TARGETS) {
      expect(
        findings(
          `<Invoice ${INVOICE} ${NS}><cac:PaymentMeans><cbc:PaymentMeansCode>49</cbc:PaymentMeansCode><cac:PaymentMandate><cbc:ID>A</cbc:ID><cbc:ID>B</cbc:ID></cac:PaymentMandate></cac:PaymentMeans></Invoice>`,
          (root) => child(child(root, "PaymentMeans"), "PaymentMandate"),
          target,
        ),
      ).toEqual([["ibr-sr-28", [0]]]);
      expect(
        findings(
          `<Invoice ${INVOICE} ${NS}><cac:InvoiceLine><cac:DespatchLineReference><cbc:LineID>NA</cbc:LineID><cac:DocumentReference><cbc:ID>A</cbc:ID></cac:DocumentReference><cac:DocumentReference><cbc:ID>B</cbc:ID></cac:DocumentReference></cac:DespatchLineReference></cac:InvoiceLine></Invoice>`,
          (root) => child(child(root, "InvoiceLine"), "DespatchLineReference"),
          target,
        ),
      ).toEqual([["ibr-sr-62", [0]]]);
    }
  });
});
