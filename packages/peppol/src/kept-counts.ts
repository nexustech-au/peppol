// The PINT A-NZ rules that cap how often an element occurs, evaluated on the
// written document where a kept fragment adds to the count.
//
// Each row is written by hand from the rule's published page (docs.peppol.eu,
// PINT A-NZ 1.1.3 invoice rules): the context the rule is tested at, the
// path it counts from there, and the most it allows. Each was observed with
// the validator on PINT A-NZ 1.1.3 and 1.1.4 (artefacts as of December 2026),
// by repeating what it counts in a passing document: each fires the same at
// both. Where one element holds them all, the UBL 2.1 schema allows one
// already for ibr-101, ibr-066, ibr-067, ibr-sr-28 and ibr-sr-62, and fails
// first (see xsd.ts); spread over two payment means, ibr-066 and ibr-067
// fire alone. No rule text is taken from the validation artefacts, and no
// publisher XPath is run: the count is the library's own walk over the
// written tree.

import type { Target } from "./targets";
import { NS, type XmlElement } from "./xml/tree";

/** A count rule: at each element its context names, at most `max` of `count`. */
interface CountRule {
  id: string;
  /** "/" for the document root; else the element names that end its chain, any one ("L" a line). */
  context: readonly (readonly string[])[];
  /** The path counted from the context, its names qualified ("L" a line). */
  count: readonly string[];
  max: number;
  /** What is counted, in a refusal's message. */
  what: string;
  /** The one target the rule is in, when it isn't in both. */
  only?: Target;
}

const ROOT = [["/"]] as const;

const COUNT_RULES: readonly CountRule[] = [
  {
    id: "ibr-099",
    context: ROOT,
    count: ["cac:AccountingSupplierParty", "cac:Party", "cac:PartyName", "cbc:Name"],
    max: 1,
    what: "seller trading name (ibt-028)",
  },
  {
    id: "ibr-112",
    context: ROOT,
    count: ["cac:AccountingCustomerParty", "cac:Party", "cac:PartyName", "cbc:Name"],
    max: 1,
    what: "buyer trading name (ibt-045)",
  },
  {
    id: "ibr-101",
    context: ROOT,
    count: [
      "cac:AccountingSupplierParty",
      "cac:Party",
      "cac:PartyLegalEntity",
      "cbc:CompanyLegalForm",
    ],
    max: 1,
    what: "seller additional legal information (ibt-033)",
  },
  {
    id: "ibr-067",
    context: ROOT,
    count: ["cac:PaymentMeans", "cac:PaymentMandate"],
    max: 1,
    what: "payment mandate (ibg-19)",
  },
  {
    id: "ibr-066",
    context: ROOT,
    count: ["cac:PaymentMeans", "cac:CardAccount"],
    max: 1,
    what: "payment card account (ibg-18)",
  },
  { id: "ibr-107", context: ROOT, count: ["cac:Delivery"], max: 1, what: "delivery (ibg-13)" },
  { id: "ibr-sr-51", context: ROOT, count: ["cbc:Note"], max: 1, what: "invoice note (ibt-022)" },
  { id: "ibr-sr-34", context: [["L"]], count: ["cbc:Note"], max: 1, what: "line note (ibt-127)" },
  {
    id: "ibr-sr-67",
    context: [["L"]],
    count: ["cac:DespatchLineReference"],
    max: 1,
    what: "line despatch reference",
    only: "pint-aunz@1.1.4",
  },
  {
    id: "ibr-sr-38",
    context: [["L"]],
    count: ["cac:Item", "cac:ClassifiedTaxCategory", "cbc:TaxExemptionReason"],
    max: 1,
    what: "item tax exemption reason (ibt-185)",
  },
  {
    id: "ibr-sr-28",
    context: [["cac:PaymentMeans"]],
    count: ["cac:PaymentMandate", "cbc:ID"],
    max: 1,
    what: "mandate reference (ibt-089)",
  },
  {
    id: "aligned-ibrp-065",
    context: [["cac:PaymentMeans"]],
    count: ["cbc:PaymentID"],
    max: 1,
    what: "payment reference (ibt-083)",
  },
  {
    id: "ibr-108",
    context: [["cac:Delivery"]],
    count: ["cac:DeliveryParty", "cac:PartyName", "cbc:Name"],
    max: 1,
    what: "deliver-to party name (ibt-070)",
  },
  {
    id: "ibr-sr-62",
    context: [["L", "cac:DespatchLineReference"]],
    count: ["cac:DocumentReference"],
    max: 1,
    what: "despatch advice line reference (ibt-184)",
  },
  {
    id: "ibr-sr-53",
    context: [["cac:AccountingSupplierParty", "cac:Party", "cac:PostalAddress"]],
    count: ["cac:AddressLine", "cbc:Line"],
    max: 1,
    what: "seller address line (ibt-162)",
  },
  {
    id: "ibr-sr-32",
    context: [["cac:TaxSubtotal"]],
    count: ["cac:TaxCategory", "cbc:TaxExemptionReason"],
    max: 1,
    what: "tax exemption reason (ibt-120)",
  },
];

/** The rules counted here, at the target each is in: evaluated wherever a kept fragment is placed. */
export const COUNTED_RULES: ReadonlySet<string> = new Set(COUNT_RULES.map((r) => r.id));

function qname(el: XmlElement, line: string): string {
  if (el.ns === NS.cac && el.local === line) return "L";
  return el.ns === NS.cac ? `cac:${el.local}` : el.ns === NS.cbc ? `cbc:${el.local}` : "";
}

/** A rule's finding: the kept fragments the over-count holds, by index. */
export interface CountFinding {
  rule: string;
  indexes: number[];
  message: string;
}

/**
 * Each count rule that a kept fragment makes fail on the written document:
 * more of what it counts, at one of its contexts, than it allows, with at
 * least one of them kept (in a placed fragment or below one). The library's
 * own fields are checked where they are given, so a count of those alone
 * isn't one.
 */
export function keptCountFindings(
  root: XmlElement,
  placed: ReadonlyMap<number, { el: XmlElement }>,
  target: Target,
): CountFinding[] {
  const line = `${root.local}Line`;
  const keptBy = new Map<XmlElement, number>();
  for (const [index, { el }] of placed) keptBy.set(el, index);
  const out: CountFinding[] = [];
  // Each element with its chain of names from below the root.
  const visit = (el: XmlElement, chain: string[], kept: number | undefined) => {
    for (const rule of COUNT_RULES) {
      if (rule.only !== undefined && rule.only !== target) continue;
      const at = rule.context.some((c) =>
        c[0] === "/"
          ? chain.length === 0
          : chain.length >= c.length && c.every((n, i) => chain[chain.length - c.length + i] === n),
      );
      if (!at) continue;
      // What the rule counts from here, and the kept fragment each is in.
      let found: { el: XmlElement; kept: number | undefined }[] = [{ el, kept }];
      for (const step of rule.count)
        found = found.flatMap((f) =>
          f.el.children.flatMap((c) =>
            c.kind === "element" && qname(c, line) === step
              ? [{ el: c, kept: f.kept ?? keptBy.get(c) }]
              : [],
          ),
        );
      const indexes = [...new Set(found.flatMap((f) => (f.kept === undefined ? [] : [f.kept])))];
      if (found.length > rule.max && indexes.length > 0)
        out.push({
          rule: rule.id,
          indexes: indexes.sort((a, b) => a - b),
          message: `The ${rule.what} occurs ${found.length} times, a kept fragment among them; PINT A-NZ allows ${rule.max}`,
        });
    }
    for (const c of el.children)
      if (c.kind === "element") visit(c, [...chain, qname(c, line)], kept ?? keptBy.get(c));
  };
  visit(root, [], undefined);
  return out;
}
