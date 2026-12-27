// Kept fragments (ext["org.peppol"].unmapped): which rules can fail on one.
//
// toJson keeps what it can't map as a path and its XML, and toUbl places each
// back where it was. A kept fragment can be written only where every rule
// that can fail on what it holds is one the library evaluates there:
//
// - the PINT A-NZ rules, as published (published-rules.ts), with those the
//   validator was seen to apply differently at a target (OBSERVED below);
// - the UBL 2.1 schema, judged on its own (schemaFailures, see xsd.ts).
//
// keptRules lists the PINT rules that can fail on a fragment at its place,
// and uncheckedRules those of them the library doesn't evaluate there: toUbl
// refuses a fragment with any, or one the schema refuses, under `unmapped`,
// and toJson warns of it.

import { COUNTED_RULES } from "./kept-counts";
import { EXISTS_RULE_IDS } from "./kept-exists";
import { valueRulesAt } from "./kept-values";
import { PUBLISHED_RULES } from "./published-rules";
import type { Target } from "./targets";
import { parseXml } from "./xml/parse";
import { childrenNamed, NS, stepName, textOf, type XmlElement, xmlTrim } from "./xml/tree";
import { attributeProblems, childProblems, parentType, schemaProblems } from "./xsd";

/** A kept fragment as toJson keeps it. */
export interface KeptFragment {
  path: string;
  xml: string;
}

/** What a kept fragment carries that the library can't vouch for unchecked. */
export type Carried = "category" | "scheme" | "percent" | "amount" | "date" | "code";

/** The kinds of kept fragment the library checks, each by where it is placed and what it is. */
export type KeptKind =
  | "tax-total"
  | "tax-currency"
  | "base-quantity"
  | "period-code"
  | "classification"
  | "line-reference"
  | "payee"
  | "tax-representative"
  | "document-reference"
  | "price-discount";

const N = "(?:\\[\\d+\\])?";

/**
 * Each kind: the path of the parent it is placed under (with the document's
 * root as R and its line as L), the element it is, and the elements it may
 * hold. One holding anything else that carries a value isn't that kind.
 */
const KEPT_KINDS: readonly {
  kind: KeptKind;
  parent: string;
  element: string;
  holds: readonly string[];
}[] = [
  {
    kind: "tax-total",
    parent: "/R",
    element: "cac:TaxTotal",
    holds: [
      "TaxAmount",
      "TaxSubtotal",
      "TaxableAmount",
      "TaxCategory",
      "ID",
      "Percent",
      "TaxScheme",
      "TaxExemptionReasonCode",
      "TaxExemptionReason",
    ],
  },
  { kind: "tax-currency", parent: "/R", element: "cbc:TaxCurrencyCode", holds: [] },
  {
    kind: "base-quantity",
    parent: `/R/cac:L${N}/cac:Price${N}`,
    element: "cbc:BaseQuantity",
    holds: [],
  },
  {
    kind: "period-code",
    parent: `/R/cac:InvoicePeriod${N}`,
    element: "cbc:DescriptionCode",
    holds: [],
  },
  {
    kind: "classification",
    parent: `/R/cac:L${N}/cac:Item${N}`,
    element: "cac:CommodityClassification",
    holds: ["ItemClassificationCode"],
  },
  {
    kind: "line-reference",
    parent: `/R/cac:L${N}`,
    element: "cac:DocumentReference",
    holds: ["ID", "DocumentTypeCode"],
  },
  {
    kind: "payee",
    parent: "/R",
    element: "cac:PayeeParty",
    holds: ["PartyIdentification", "ID", "PartyName", "Name", "PartyLegalEntity", "CompanyID"],
  },
  {
    kind: "tax-representative",
    parent: "/R",
    element: "cac:TaxRepresentativeParty",
    holds: [
      "PartyName",
      "Name",
      "PostalAddress",
      "StreetName",
      "AdditionalStreetName",
      "CityName",
      "PostalZone",
      "CountrySubentity",
      "AddressLine",
      "Line",
      "Country",
      "IdentificationCode",
      "PartyTaxScheme",
      "CompanyID",
      "TaxScheme",
      "ID",
    ],
  },
  {
    kind: "document-reference",
    parent: "/R",
    element: "cac:AdditionalDocumentReference",
    holds: [
      "ID",
      "DocumentTypeCode",
      "DocumentDescription",
      "Attachment",
      "EmbeddedDocumentBinaryObject",
      "ExternalReference",
      "URI",
    ],
  },
  {
    kind: "price-discount",
    parent: `/R/cac:L${N}/cac:Price${N}`,
    element: "cac:AllowanceCharge",
    holds: ["ChargeIndicator", "Amount", "BaseAmount"],
  },
];

/** The order a fragment's carried values are named in: the first found wins. */
const CARRIED_ORDER: readonly Carried[] = [
  "category",
  "scheme",
  "percent",
  "amount",
  "date",
  "code",
];

/** A rule and the targets it is tested at, with where it applies and what it reads. */
export interface CoveredRule {
  id: string;
  targets: readonly Target[];
  context: readonly (readonly string[])[];
  reads: readonly (readonly string[])[];
}

const BOTH: readonly Target[] = ["pint-aunz@1.1.3", "pint-aunz@1.1.4"];

/**
 * Rules the validator applies otherwise than the published (1.1.3) pages
 * say, at a target, as observed: each written by hand from what the
 * validator fires when the element is changed in a passing document. No rule
 * text is taken from the validation artefacts.
 */
const OBSERVED: readonly CoveredRule[] = [];

/** The ids OBSERVED gives otherwise than published. */
const OVERRIDDEN = new Set<string>();
for (const o of OBSERVED) OVERRIDDEN.add(o.id);

const COVERAGE: readonly CoveredRule[] = [
  ...PUBLISHED_RULES.filter((r) => !OVERRIDDEN.has(r.id)).map((r) => ({ ...r, targets: BOTH })),
  ...OBSERVED,
];

// ---------------------------------------------------------------------------
// The part of the document a fragment's path makes known.

interface Node {
  name: string; // "cac:Party", "ubl:Invoice", "Q{uri}local"
  index: number; // Among its parent's children of that name, from 1.
  parent: Node | undefined;
  children: Node[];
  /** In the fragment (the fragment's own element or below it). */
  kept: boolean;
  /** Attribute names, for a node in the fragment; the kept one, for an attribute fragment's owner. */
  attrs: readonly string[];
}

/** The document root a path starts with: CreditNote, else Invoice. */
function rootOf(path: string): "Invoice" | "CreditNote" {
  return path.startsWith("/CreditNote") ? "CreditNote" : "Invoice";
}

const ROOT_NAME = { Invoice: "ubl:Invoice", CreditNote: "cn:CreditNote" } as const;

/** A path's steps: the element names (the root as ubl:Invoice or cn:CreditNote) and indexes, and a kept attribute's name. */
function stepsOf(path: string): { steps: { name: string; index: number }[]; attr?: string } {
  const at = path.lastIndexOf("/@");
  const elements = at === -1 ? path : path.slice(0, at);
  const steps = elements
    .split(/\/(?![^{]*\})/)
    .slice(1)
    .map((step, k) => {
      const m = /^(.*?)(?:\[(\d+)\])?$/.exec(step) as RegExpExecArray;
      const name = m[1] as string;
      return {
        name: k === 0 ? ROOT_NAME[rootOf(path)] : name,
        index: m[2] === undefined ? 1 : Number(m[2]),
      };
    });
  return at === -1 ? { steps } : { steps, attr: path.slice(at + 2).replace(/^Q\{[^}]*\}/, "") };
}

function qname(el: XmlElement, rootNs: string): string {
  const step = stepName(el, rootNs);
  return step === el.local && el.ns === rootNs ? el.local : step;
}

/** The known part of the document: the chain of the fragment's ancestors, and the fragment's own tree. */
function knownTree(
  fragment: KeptFragment,
  el: XmlElement | undefined,
): { root: Node; kept: Node[] } | undefined {
  const { steps, attr } = stepsOf(fragment.path);
  if (steps.length === 0) return undefined;
  const rootNs = rootOf(fragment.path) === "CreditNote" ? NS.creditNote : NS.invoice;
  let parent: Node | undefined;
  let root: Node | undefined;
  const kept: Node[] = [];
  const chainLength = el === undefined ? steps.length : steps.length - 1;
  for (const [k, step] of steps.slice(0, chainLength).entries()) {
    const node: Node = {
      ...step,
      parent,
      children: [],
      kept: false,
      attrs: attr !== undefined && k === chainLength - 1 ? [attr] : [],
    };
    parent?.children.push(node);
    parent = node;
    root ??= node;
  }
  if (el !== undefined) {
    const add = (e: XmlElement, index: number, under: Node | undefined): Node => {
      const node: Node = {
        name: qname(e, rootNs),
        index,
        parent: under,
        children: [],
        kept: true,
        attrs: e.attrs.filter((a) => a.ns === "").map((a) => a.local),
      };
      under?.children.push(node);
      kept.push(node);
      const seen = new Map<string, number>();
      for (const c of e.children) {
        if (c.kind !== "element") continue;
        const name = qname(c, rootNs);
        const n = (seen.get(name) ?? 0) + 1;
        seen.set(name, n);
        add(c, n, node);
      }
      return node;
    };
    const last = steps.at(-1) as { name: string; index: number };
    const top = add(el, last.index, parent);
    root ??= top;
  }
  return root === undefined ? undefined : { root, kept };
}

function ancestors(node: Node): Node[] {
  const out: Node[] = [];
  for (let n = node.parent; n !== undefined; n = n.parent) out.push(n);
  return out;
}

function descendantsOrSelf(node: Node, out: Node[] = []): Node[] {
  out.push(node);
  for (const c of node.children) descendantsOrSelf(c, out);
  return out;
}

/**
 * True when a name test holds for a node: "cac:Party", "*", "cac:TaxTotal[1]",
 * or one with tests of the name itself, "*{ends=Amount,!ends=PriceAmount,ns=cbc}".
 */
function nameHolds(test: string, node: Node): boolean {
  const m = /^(.*?)(?:\{([^}]*)\})?(?:\[(\d+)\])?$/.exec(test) as RegExpExecArray;
  const name = m[1] as string;
  if (m[3] !== undefined && Number(m[3]) !== node.index) return false;
  if (name !== "*" && name !== node.name) return false;
  const local = node.name.slice(node.name.indexOf(":") + 1);
  for (const filter of m[2]?.split(",") ?? []) {
    const not = filter.startsWith("!");
    const [kind, value] = (not ? filter.slice(1) : filter).split("=") as [string, string];
    const holds =
      kind === "ends"
        ? local.endsWith(value)
        : kind === "starts"
          ? local.startsWith(value)
          : kind === "inside"
            ? isInside(node, value.split("/") as [string, string])
            : node.name.startsWith(`${value}:`);
    if (holds === not) return false;
  }
  return true;
}

/** True when one of the node's ancestors is `outer`, with `inner` below it on the way to the node. */
function isInside(node: Node, [outer, inner]: [string, string]): boolean {
  const up = ancestors(node);
  return up.some((a, k) => k > 0 && a.name === outer && up[k - 1]?.name === inner);
}

/**
 * True when a context pattern can match the node: a step is a name test or
 * "//" (any ancestors between); "/" first anchors it at the document, and
 * without it the pattern is matched anywhere. Predicates other than a
 * position aren't known here, so are taken to hold.
 */
function patternMatches(pattern: readonly string[], node: Node): boolean {
  const steps =
    pattern[0] === "/" ? pattern.slice(1) : pattern[0] === "//" ? pattern : ["//", ...pattern];
  const chain = [...ancestors(node).reverse(), node];
  const match = (p: number, c: number): boolean => {
    if (p === steps.length) return c === chain.length;
    const step = steps[p] as string;
    if (step === "//") {
      for (let k = c; k <= chain.length; k++) if (match(p + 1, k)) return true;
      return false;
    }
    if (c === chain.length) return false;
    if (step.startsWith("@")) return false;
    return nameHolds(step, chain[c] as Node) && match(p + 1, c + 1);
  };
  return match(0, 0);
}

const DOCUMENT = (root: Node): Node => ({
  name: "#document",
  index: 1,
  parent: undefined,
  children: [root],
  kept: false,
  attrs: [],
});

/**
 * What a path selects from `from` in the known tree: the nodes it ends at,
 * and for one ending in an attribute, whether that attribute is on a node of
 * the fragment (`keptAttribute`) or anywhere known (`attribute`). A node
 * outside the fragment may have children not known here: a guard step ("?"
 * and the rest of a path) is taken to hold there.
 */
function select(
  path: readonly string[],
  from: Node,
  root: Node,
): { nodes: Set<Node>; attribute: boolean; keptAttribute: boolean } {
  let states = new Set<Node>([from]);
  for (const [k, step] of path.entries()) {
    const next = new Set<Node>();
    if (step === "/") {
      next.add(DOCUMENT(root));
    } else if (step === "//") {
      for (const s of states) for (const d of descendantsOrSelf(s)) next.add(d);
    } else if (step === "..") {
      for (const s of states) if (s.parent !== undefined) next.add(s.parent);
    } else if (step.startsWith("?")) {
      const rest = JSON.parse(step.slice(1)) as string[];
      for (const s of states) if (!s.kept || goesOn(select(rest, s, root))) next.add(s);
    } else if (step.startsWith("@")) {
      const name = step.slice(1);
      const has = (s: Node) => s.attrs.some((a) => name === "*" || a === name);
      const on = [...states].filter(has);
      if (k !== path.length - 1)
        return { nodes: new Set(), attribute: false, keptAttribute: false };
      return {
        nodes: new Set(),
        attribute: on.length > 0,
        keptAttribute: on.some((s) => s.kept || isAttributeOwner(s)),
      };
    } else if (step.startsWith("self::")) {
      for (const s of states) if (nameHolds(step.slice(6), s)) next.add(s);
    } else if (step.includes("::")) {
      const test = step.slice(step.indexOf("::") + 2);
      for (const s of states) for (const a of ancestors(s)) if (nameHolds(test, a)) next.add(a);
    } else {
      for (const s of states) for (const c of s.children) if (nameHolds(step, c)) next.add(c);
    }
    states = next;
    if (states.size === 0) break;
  }
  return { nodes: states, attribute: false, keptAttribute: false };
}

function goesOn(found: { nodes: Set<Node>; attribute: boolean }): boolean {
  return found.nodes.size > 0 || found.attribute;
}

/** True for the owner of an attribute fragment: its kept attribute is the fragment. */
function isAttributeOwner(node: Node): boolean {
  return !node.kept && node.attrs.length > 0;
}

/** True when the path, read from `from`, can reach a node or attribute of the fragment. */
function reachesKept(path: readonly string[], from: Node, root: Node): boolean {
  const found = select(path, from, root);
  return found.keptAttribute || [...found.nodes].some((n) => n.kept);
}

/** True when the rule can be tested where it reads, or at, the fragment. */
function ruleReaches(rule: CoveredRule, root: Node, kept: Node[]): boolean {
  const known = descendantsOrSelf(root);
  for (const pattern of rule.context) {
    // Tested at a node of the fragment.
    if (kept.some((n) => patternMatches(pattern, n))) return true;
    for (const read of rule.reads) {
      // Read from the document's root, wherever it is tested.
      if (read[0] === "/") {
        if (reachesKept(read, root, root)) return true;
        continue;
      }
      // Tested at a known node outside the fragment, reading into it.
      for (const n of known) {
        if (!n.kept && patternMatches(pattern, n) && reachesKept(read, n, root)) return true;
      }
      // Tested at a node not known here, which a path starting with ".." reads up from.
      const up = read.findIndex((s) => s !== "..");
      if (up > 0) {
        for (const n of known) {
          if (n.kept) continue;
          const below = pattern.slice(0, pattern.length - up);
          const tail = pattern.slice(pattern.length - up);
          if (tail.includes("//") || below.length === 0) continue;
          if (patternMatches(below, n) && reachesKept(read.slice(up), n, root)) return true;
        }
      }
    }
  }
  return false;
}

// ---------------------------------------------------------------------------

/** The fragment's element, or undefined for an attribute or one that isn't well-formed. */
function elementOf(fragment: KeptFragment): XmlElement | undefined {
  if (typeof fragment?.path !== "string" || typeof fragment.xml !== "string") return undefined;
  if (fragment.path.includes("/@")) return undefined;
  try {
    return parseXml(fragment.xml);
  } catch {
    return undefined; // Placing it warns.
  }
}

/** The path's last step, without its index: the element it names. */
function lastStep(path: string): string {
  return pathSteps(path).at(-1) ?? "";
}

/**
 * True when a kept fragment isn't what its path names: an element other
 * than the one its last step names, such as a TaxSubtotal kept at
 * /Invoice/cac:TaxTotal[2], which would be written under the wrong parent;
 * or an attribute other than the one its path names. False for a fragment
 * that isn't a well-formed element or one attribute (placing it warns).
 */
export function elementMismatch(fragment: KeptFragment): boolean {
  if (typeof fragment?.path !== "string" || typeof fragment.xml !== "string") return false;
  const at = fragment.path.lastIndexOf("/@");
  if (at !== -1) {
    // An attribute is written from its xml: that must be the attribute the path names.
    const attribute = attributeOf(fragment.xml);
    return attribute !== undefined && attribute.name !== fragment.path.slice(at + 2);
  }
  const el = elementOf(fragment);
  if (el === undefined) return false;
  const rootNs = rootOf(fragment.path) === "CreditNote" ? NS.creditNote : NS.invoice;
  return stepName(el, rootNs) !== lastStep(fragment.path);
}

/** Every value an element's subtree carries, by kind. */
function carriedIn(el: XmlElement, out = new Set<Carried>()): Set<Carried> {
  const { local } = el;
  if (local === "TaxCategory" || local === "ClassifiedTaxCategory") out.add("category");
  if (local === "TaxScheme") out.add("scheme");
  if (local === "Percent") out.add("percent");
  if (/(?:Amount|Quantity|Numeric)$/.test(local)) out.add("amount");
  if (local.endsWith("Date")) out.add("date");
  if (local.endsWith("Code") || local.endsWith("Indicator")) out.add("code");
  for (const a of el.attrs) {
    if (a.ns !== "") continue;
    if (a.local === "currencyID") out.add("amount");
    else if (/(?:ID|Code)$/.test(a.local)) out.add("code");
  }
  for (const c of el.children) if (c.kind === "element") carriedIn(c, out);
  return out;
}

/** The first carried value in CARRIED_ORDER, or undefined for none. */
function firstCarried(found: Set<Carried>): Carried | undefined {
  return CARRIED_ORDER.find((c) => found.has(c));
}

/** True when the subtree holds a TaxScheme whose ID isn't GST: the kept non-GST path (#15). */
function holdsOtherScheme(el: XmlElement): boolean {
  if (el.ns === NS.cac && el.local === "TaxScheme") {
    const [id] = childrenNamed(el, NS.cbc, "ID");
    if (id === undefined || xmlTrim(textOf(id)).toUpperCase() !== "GST") return true;
  }
  return el.children.some((c) => c.kind === "element" && holdsOtherScheme(c));
}

/** The kind a kept element is, by the parent its path names and what it is, or undefined. */
export function keptKind(fragment: KeptFragment): KeptKind | undefined {
  const el = elementOf(fragment);
  if (el === undefined || elementMismatch(fragment)) return undefined;
  const root = rootOf(fragment.path);
  const rootNs = root === "CreditNote" ? NS.creditNote : NS.invoice;
  const parent = fragment.path.slice(0, fragment.path.lastIndexOf("/"));
  for (const k of KEPT_KINDS) {
    const pattern = new RegExp(
      `^${k.parent.replace("/R", `/${root}`).replaceAll("cac:L", `cac:${root}Line`)}$`,
    );
    if (stepName(el, rootNs) !== k.element || !pattern.test(parent)) continue;
    const held = new Set(k.holds);
    const stray = (node: XmlElement): boolean =>
      node.children.some(
        (c) =>
          c.kind === "element" &&
          (((c.ns !== NS.cbc && c.ns !== NS.cac) || !held.has(c.local)) && carriedIn(c).size > 0
            ? true
            : stray(c)),
      );
    if (!stray(el)) return k.kind;
  }
  return undefined;
}

/**
 * What a kept fragment carries when it isn't a kind the library checks: a
 * tax category, a tax scheme, a percent, an amount (or another figure), a
 * date or a code (an indicator counted as one), the first of these it holds. Undefined when it is one of
 * those kinds (or holds a tax scheme other than GST, which toUbl checks as
 * such), when it carries none of them, when its element isn't what its path
 * names (see elementMismatch), and when it isn't well-formed. A kept
 * attribute that is an identifier or a code (its name ending in ID or Code,
 * such as schemeID, currencyID or unitCode) carries a code.
 */
export function uncheckedKind(fragment: KeptFragment): Carried | undefined {
  if (typeof fragment?.path !== "string" || typeof fragment.xml !== "string") return undefined;
  const at = fragment.path.lastIndexOf("/@");
  if (at !== -1) {
    const name = fragment.path.slice(at + 2).replace(/^Q\{[^}]*\}/, "");
    return /(?:ID|Code)$/.test(name) ? "code" : undefined;
  }
  const el = elementOf(fragment);
  if (el === undefined || elementMismatch(fragment)) return undefined;
  if (holdsOtherScheme(el) || keptKind(fragment) !== undefined) return undefined;
  return firstCarried(carriedIn(el));
}

/** A kept attribute's name and value, as its xml gives them, or undefined. */
function attributeOf(xml: string): { name: string; value: string } | undefined {
  const m = /^[ \t\n\r]*([^\s=]+)[ \t\n\r]*=[ \t\n\r]*(?:"([^"]*)"|'([^']*)')[ \t\n\r]*$/.exec(xml);
  if (m === null) return undefined;
  const raw = (m[2] ?? m[3]) as string;
  // A value with a < or a reference other than the five predefined or a
  // character one isn't well-formed: placing it warns.
  if (/<|&(?!(?:lt|gt|amp|quot|apos|#[0-9]+|#x[0-9A-Fa-f]+);)/.test(raw)) return undefined;
  return { name: m[1] as string, value: decodeEntities(raw) };
}

const PREDEFINED: Readonly<Record<string, string>> = {
  lt: "<",
  gt: ">",
  amp: "&",
  quot: '"',
  apos: "'",
};
function decodeEntities(raw: string): string {
  return raw.replace(/&(#x[0-9A-Fa-f]+|#[0-9]+|[a-z]+);/g, (_, ref: string) =>
    ref.startsWith("#x")
      ? String.fromCodePoint(Number.parseInt(ref.slice(2), 16))
      : ref.startsWith("#")
        ? String.fromCodePoint(Number(ref.slice(1)))
        : (PREDEFINED[ref] as string),
  );
}

/**
 * What the UBL 2.1 schema refuses in a kept fragment, judged alone (see
 * xsd.ts): a child its element can't hold, too few or too many of one,
 * children out of schema order, an attribute it doesn't take, a value not of
 * its type. Each as a path and what is wrong. The content of a time
 * (xs:time) or a binary object (ibt-125) isn't judged here. Empty for a
 * fragment that isn't what its path names, or isn't well-formed.
 */
export function schemaFailures(fragment: KeptFragment): string[] {
  if (elementMismatch(fragment)) return [];
  if (typeof fragment?.path !== "string" || typeof fragment.xml !== "string") return [];
  const at = fragment.path.lastIndexOf("/@");
  if (at !== -1) {
    const attribute = attributeOf(fragment.xml);
    if (attribute === undefined) return [];
    return attributeProblems(lastStep(fragment.path.slice(0, at)), attribute.name, attribute.value);
  }
  const el = elementOf(fragment);
  if (el === undefined) return [];
  const steps = pathSteps(fragment.path);
  const type = parentType(steps.slice(0, -1));
  const name = steps.at(-1) as string;
  return [...(type === undefined ? [] : childProblems(type, name)), ...schemaProblems(el)];
}

/** A path's steps, each a qualified name with no index; a Q{…} name may hold a /. */
function pathSteps(path: string): string[] {
  return (path.match(/Q\{[^}]*\}[^/]*|[^/]+/g) ?? []).map((s) => s.replace(/\[\d+\]$/, ""));
}

/** The indexes of the kept fragments the UBL 2.1 schema refuses (see schemaFailures). */
export function keptSchemaFailures(fragments: readonly KeptFragment[]): number[] {
  return fragments.flatMap((f, i) => (schemaFailures(f).length > 0 ? [i] : []));
}

/**
 * The rules that can fail on what a kept fragment holds, placed at its path,
 * at the target: the PINT A-NZ rules tested at a node of it or reading one.
 * With no target, the rules of either. In a fixed
 * order. Empty for a fragment that isn't what its path names, or isn't
 * well-formed (see elementMismatch).
 */
export function keptRules(fragment: KeptFragment, target?: Target): string[] {
  return reachingRules(COVERAGE, fragment, target);
}

/** Of these rules, those that reach a kept fragment at its place (see keptRules). */
export function reachingRules(
  rules: readonly CoveredRule[],
  fragment: KeptFragment,
  target?: Target,
): string[] {
  if (elementMismatch(fragment)) return [];
  const el = elementOf(fragment);
  if (el === undefined && !fragment.path.includes("/@")) return [];
  const tree = knownTree(fragment, el);
  if (tree === undefined) return [];
  const out: string[] = [];
  for (const rule of rules) {
    const at = target === undefined || rule.targets.includes(target);
    if (at && ruleReaches(rule, tree.root, tree.kept)) out.push(rule.id);
  }
  return out;
}

/**
 * The rules of keptRules that the library doesn't evaluate at the
 * fragment's place, given the set it does (from kept-rules.ts) and the
 * count and existence rules it evaluates on the written document
 * (kept-counts.ts, kept-exists.ts). toUbl
 * refuses a fragment with any under `unmapped`, and toJson warns of it.
 */
export function uncheckedRules(
  fragment: KeptFragment,
  target: Target | undefined,
  evaluated: ReadonlySet<string>,
): string[] {
  return keptRules(fragment, target).filter(
    (id) =>
      !evaluated.has(id) &&
      !COUNTED_RULES.has(id) &&
      !EXISTS_RULE_IDS.has(id) &&
      !valueRulesAt(fragment.path).has(id),
  );
}
