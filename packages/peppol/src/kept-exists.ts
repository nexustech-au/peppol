// PINT A-NZ rules that need an element to exist where another is, evaluated
// on the written document where a kept fragment is, or is under, the node
// the rule is tested at.
//
// Each is written by hand from the rule's published page (docs.peppol.eu,
// PINT A-NZ 1.1.3 invoice rules), and was observed with the validator on
// PINT A-NZ 1.1.3 and 1.1.4 (artefacts as of December 2026) in a passing
// document changed to fail it: each fires at both. At 1.1.4 an empty
// invoicing period fails ibr-079, not ibr-co-19 (at 1.1.3 ibr-co-19 alone),
// and a tax representative's tax scheme with no company identifier fails
// aligned-ibr-006-aunz, not ibr-sr-57. No rule text
// is taken from the validation artefacts, and no publisher XPath is run.

import type { Target } from "./targets";
import { NS, type XmlElement } from "./xml/tree";

/** A rule tested at each cac element of a name: the cbc children it needs, any one of them. */
interface ExistsRule {
  id: string;
  at: string;
  /** Each set: one of these present satisfies it; every set must be. */
  needs: readonly (readonly string[])[];
  what: string;
  /** At 1.1.4, not tested inside this cac element. */
  outside114?: string;
  /** At 1.1.4, not tested where the element is empty: ibr-079 fires there instead. */
  notEmpty114?: true;
}

const EXISTS_RULES: readonly ExistsRule[] = [
  {
    id: "ibr-co-19",
    at: "InvoicePeriod",
    needs: [["StartDate", "EndDate", "DescriptionCode"]],
    what: "An invoicing period (ibg-14) has no start date, end date or description code",
    notEmpty114: true,
  },
  {
    id: "ibr-sr-57",
    at: "PartyTaxScheme",
    needs: [["CompanyID"]],
    what: "A party's tax scheme has no company identifier",
    // A tax representative's is read by aligned-ibr-006-aunz there instead.
    outside114: "TaxRepresentativeParty",
  },
  {
    id: "ibr-054",
    at: "AdditionalItemProperty",
    needs: [["Name"], ["Value"]],
    what: "An item attribute (ibg-32) has no name (ibt-160) or no value (ibt-161)",
  },
];

/** The rules evaluated here, at either target, wherever a kept fragment is placed. */
export const EXISTS_RULE_IDS: ReadonlySet<string> = new Set(EXISTS_RULES.map((r) => r.id));

/** A rule's finding: the kept fragments at or under the node it fails at, by index. */
export interface ExistsFinding {
  rule: string;
  indexes: number[];
  message: string;
}

/**
 * Each rule that fails on the written document at a node a kept fragment is,
 * is in, or is under. Where no kept fragment is there, the node is the
 * library's own, checked where it is given.
 */
export function keptExistsFindings(
  root: XmlElement,
  placed: ReadonlyMap<number, { el: XmlElement }>,
  target: Target,
): ExistsFinding[] {
  const v114 = target !== "pint-aunz@1.1.3";
  const keptBy = new Map<XmlElement, number>();
  for (const [index, { el }] of placed) keptBy.set(el, index);
  const out: ExistsFinding[] = [];
  // The kept fragments in a subtree.
  const keptIn = (el: XmlElement): number[] => {
    const own = keptBy.get(el);
    const below = el.children.flatMap((c) => (c.kind === "element" ? keptIn(c) : []));
    return own === undefined ? below : [own, ...below];
  };
  const visit = (el: XmlElement, above: number | undefined, within: ReadonlySet<string>) => {
    const here = above ?? keptBy.get(el);
    if (el.ns === NS.cac)
      for (const rule of EXISTS_RULES) {
        if (el.local !== rule.at) continue;
        if (v114 && rule.outside114 !== undefined && within.has(rule.outside114)) continue;
        if (v114 && rule.notEmpty114 && !el.children.some((c) => c.kind === "element")) continue;
        const indexes = here === undefined ? keptIn(el) : [here];
        if (indexes.length === 0) continue;
        const has = (name: string) =>
          el.children.some((c) => c.kind === "element" && c.ns === NS.cbc && c.local === name);
        if (rule.needs.every((set) => set.some(has))) continue;
        out.push({
          rule: rule.id,
          // Each placed element once, in document order.
          indexes,
          message: rule.what,
        });
      }
    const inner = el.ns === NS.cac ? new Set([...within, el.local]) : within;
    for (const c of el.children) if (c.kind === "element") visit(c, here, inner);
  };
  visit(root, undefined, new Set());
  return out;
}
