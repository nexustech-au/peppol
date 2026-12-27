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

import { compare, parseDecimal } from "./decimal";
import { PeppolXmlError } from "./errors";
import { COUNTED_RULES } from "./kept-counts";
import { EXISTS_RULE_IDS } from "./kept-exists";
import { keptEvaluated } from "./kept-rules";
import { valueRulesAt } from "./kept-values";
import { PUBLISHED_RULES } from "./published-rules";
import { DEFAULT_TARGET, type Target } from "./targets";
import { decode, parseXml } from "./xml/parse";
import { childrenNamed, NS, stepName, textOf, type XmlElement, xmlTrim } from "./xml/tree";
import { attributeProblems, childProblems, parentType, schemaProblems } from "./xsd";

/** A kept fragment as toJson keeps it. */
export interface KeptFragment {
  path: string;
  xml: string;
}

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
const T113: readonly Target[] = ["pint-aunz@1.1.3"];
const T114: readonly Target[] = ["pint-aunz@1.1.4"];

/** A rule as published. */
const published = (id: string) => PUBLISHED_RULES.find((r) => r.id === id) as CoveredRule;

/** A rule as published, at 1.1.3 only. */
const asPublishedAt113 = (id: string): CoveredRule => ({ ...published(id), targets: T113 });

/** A rule at 1.1.4: as published, with more contexts. */
const at114With = (id: string, more: readonly (readonly string[])[]): CoveredRule => ({
  ...published(id),
  targets: T114,
  context: [...published(id).context, ...more],
});

/** A rule at 1.1.4 only, not published for 1.1.3. */
const only114 = (
  id: string,
  context: readonly (readonly string[])[],
  reads: readonly (readonly string[])[],
): CoveredRule => ({ id, targets: T114, context, reads });

const ROOTS = [
  ["/", "ubl:Invoice"],
  ["/", "cn:CreditNote"],
];
const LINES = [["cac:InvoiceLine"], ["cac:CreditNoteLine"]];

/**
 * The allowance and charge rules the validator tests a document level or
 * line allowance or charge by, but not a price discount. Each note says what
 * was changed in a passing document, what fired there at both targets, and
 * that the same change to a price discount fires nothing.
 */
const SHADOWED_AT_PRICE = [
  // No Amount: the schema fails first, at a price as at the document level.
  "ibr-031",
  // A document allowance with no reason: ibr-033. A price discount: none.
  "ibr-033",
  // No Amount: the schema fails first, at a price as at the document level.
  "ibr-036",
  // A document charge with no reason: ibr-038. A price discount: none.
  "ibr-038",
  // No Amount: the schema fails first, at a price as at the line.
  "ibr-041",
  // A line allowance with no reason: ibr-042. A price discount: none.
  "ibr-042",
  // No Amount: the schema fails first, at a price as at the line.
  "ibr-043",
  // A document charge with no reason, at 1.1.3: ibr-044 too. A price discount: none.
  "ibr-044",
  // An allowance (document or line) with a second reason: ibr-sr-30. A price discount: none.
  "ibr-sr-30",
  // A document charge with a second reason: ibr-sr-31. A price discount: none.
  "ibr-sr-31",
  // An allowance whose amount isn't its base times its percentage: aligned-ibrp-054. A price discount: none.
  "aligned-ibrp-054",
  // A charge whose amount isn't its base times its percentage: aligned-ibrp-055. A price discount: none.
  "aligned-ibrp-055",
  // An allowance with a percentage and no base: aligned-ibrp-057. A price discount: none.
  "aligned-ibrp-057",
  // A charge with a percentage and no base: aligned-ibrp-058. A price discount: none.
  "aligned-ibrp-058",
];

const OBSERVED: readonly CoveredRule[] = [
  ...SHADOWED_AT_PRICE.map((id) => ({
    ...published(id),
    targets: BOTH,
    // Each published context is an allowance or charge anywhere.
    context: published(id).context.map((pattern) => [
      ...pattern.slice(0, -1),
      `${pattern[pattern.length - 1]}{!under=cac:Price}`,
    ]),
  })),
  // A payment's received date, or an instalment's due date, with a time zone (2026-11-28Z): ibr-073 at 1.1.4 only.
  asPublishedAt113("ibr-073"),
  at114With("ibr-073", [["cbc:ReceivedDate"], ["cbc:InstallmentDueDate"]]),
  // A payment's paid amount, or a line's per-unit tax amount, in USD: ibr-126 at 1.1.4 only.
  asPublishedAt113("ibr-126"),
  at114With("ibr-126", [["cbc:PaidAmount"], ["cbc:PerUnitAmount"]]),
  // A paid amount, or a per-unit tax amount, in ZZZ: ibr-cl-03 at 1.1.4 only.
  asPublishedAt113("ibr-cl-03"),
  at114With("ibr-cl-03", [["cbc:PaidAmount"], ["cbc:PerUnitAmount"]]),
  // A credit note's tax amount of 5.000: ibr-124 at 1.1.4 only (aligned-ibrp-005 at both).
  asPublishedAt113("ibr-124"),
  at114With("ibr-124", [["/", "cn:CreditNote", "cac:TaxTotal"]]),
  // A credit note's tax amount of 6.00 against its 5.00 of rows: ibr-co-14 at 1.1.4 only.
  asPublishedAt113("ibr-co-14"),
  at114With("ibr-co-14", [["/", "cn:CreditNote", "cac:TaxTotal"]]),
  // A tax representative's GST scheme with no company id: ibr-sr-57 at 1.1.3, not at 1.1.4.
  asPublishedAt113("ibr-sr-57"),
  {
    ...published("ibr-sr-57"),
    targets: T114,
    context: [["//", "cac:PartyTaxScheme{!within=cac:TaxRepresentativeParty}"]],
  },
  // The same tax representative: ibr-056 at 1.1.3 only.
  asPublishedAt113("ibr-056"),
  // The same tax representative: aligned-ibr-006-aunz at 1.1.4 only.
  only114(
    "aligned-ibr-006-aunz",
    [["cac:TaxRepresentativeParty"]],
    [["cac:PartyTaxScheme", "cbc:CompanyID"]],
  ),
  // A tax representative with two GST schemes: ibr-sr-64 at 1.1.4 only.
  only114("ibr-sr-64", [["cac:TaxRepresentativeParty"]], [["cac:PartyTaxScheme"]]),
  // A second tax total in the document currency, or none in it ("aud"): ibr-sr-65 at 1.1.4 only.
  only114("ibr-sr-65", ROOTS, [
    ["cac:TaxTotal"],
    ["cac:TaxTotal", "cbc:TaxAmount", "@currencyID"],
    ["/", "*", "cbc:DocumentCurrencyCode"],
  ]),
  // Two tax totals in the tax currency: ibr-sr-66 at 1.1.4 only (one: none).
  only114("ibr-sr-66", ROOTS, [
    ["cac:TaxTotal"],
    ["cac:TaxTotal", "cbc:TaxAmount", "@currencyID"],
    ["/", "*", "cbc:TaxCurrencyCode"],
  ]),
  // A line with two despatch references: ibr-sr-67 at 1.1.4 only.
  only114("ibr-sr-67", LINES, [["cac:DespatchLineReference"]]),
  // A line with two document references: ibr-sr-68 at 1.1.4 only (none when one has type code 130).
  only114("ibr-sr-68", LINES, [
    ["cac:DocumentReference"],
    ["cac:DocumentReference", "cbc:DocumentTypeCode"],
  ]),
  // A seller with two identifiers in scheme SEPA: ibr-sr-69 at 1.1.4 only.
  only114(
    "ibr-sr-69",
    [["cac:AccountingSupplierParty", "cac:Party"]],
    [
      ["cac:PartyIdentification", "cbc:ID"],
      ["cac:PartyIdentification", "cbc:ID", "@schemeID"],
    ],
  ),
  // A seller with two more tax schemes, both VAT: ibr-sr-70 at 1.1.4 only.
  only114(
    "ibr-sr-70",
    [["cac:AccountingSupplierParty", "cac:Party"]],
    [["cac:PartyTaxScheme"], ["cac:PartyTaxScheme", "cac:TaxScheme", "cbc:ID"]],
  ),
];

/** The ids OBSERVED gives otherwise than published. */
const OVERRIDDEN = new Set<string>();
for (const o of OBSERVED) OVERRIDDEN.add(o.id);

const COVERAGE: readonly CoveredRule[] = [
  ...PUBLISHED_RULES.filter((r) => !OVERRIDDEN.has(r.id)).map((r) => ({ ...r, targets: BOTH })),
  ...OBSERVED,
];

/**
 * The highest position a rule's pattern tests, plus one: a node's index is
 * only compared with a pattern's position or with 1, so every index from
 * this one up reaches the same rules (see shapeOf). A test that reads
 * anything else of a node (such as how many siblings it has, for last())
 * must have shapeOf hold that too, or the memo would give one shape's
 * rules to another.
 */
const INDEX_CAP =
  1 +
  Math.max(
    1,
    ...COVERAGE.flatMap((r) => [...r.context, ...r.reads])
      .flat()
      .flatMap((step) => [...step.matchAll(/\[(\d+)\]/g)].map((m) => Number(m[1]))),
  );

/**
 * The rules that reach each shape of known tree, at each target, worked out
 * once for a document: toJson and toUbl make one each, so a document of many
 * kept fragments of one shape, such as thousands of AdditionalItemProperty,
 * reads each rule's reach once rather than once a fragment.
 */
export type ReachMemo = Map<string, readonly string[]>;

/** The ids of the rules whose reach is known at a target: published, or observed there. */
export function coveredRuleIds(target: Target): ReadonlySet<string> {
  return new Set(COVERAGE.filter((r) => r.targets.includes(target)).map((r) => r.id));
}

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
 * or one with tests of the name itself, "*{ends=Amount,!ends=PriceAmount,ns=cbc}",
 * its parent ("{!under=cac:Price}") or any ancestor ("{!within=cac:X}").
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
            : kind === "under"
              ? node.parent?.name === value
              : kind === "within"
                ? ancestors(node).some((a) => a.name === value)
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

/**
 * True when the path, read from `from`, can reach a node or attribute of the
 * fragment; or, where it reaches nothing at all, passes through one on the
 * way at the first element of its name: a test that something exists below
 * it then fails for what the fragment leaves out. Where the path reaches
 * something outside the fragment, or the kept element follows another of
 * its name, what it finds is there whatever the fragment holds.
 */
function reachesKept(path: readonly string[], from: Node, root: Node): boolean {
  const whole = select(path, from, root);
  if (whole.keptAttribute || [...whole.nodes].some((n) => n.kept)) return true;
  if (goesOn(whole)) return false;
  // A guard ("?") picks which elements the path reads: the prefixes read are those past it.
  const guard = path.findLastIndex((s) => s.startsWith("?"));
  for (let k = guard + 2; k < path.length; k++) {
    // Each prefix that ends at a named element.
    if (["/", "//", ".."].includes(path[k - 1] as string) || /^[?@]/.test(path[k - 1] as string))
      continue;
    // A kept element after one of its name: the path finds what it reads in the first.
    if ([...select(path.slice(0, k), from, root).nodes].some((n) => n.kept && n.index === 1))
      return true;
  }
  return false;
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
 * or, at a path ending in an attribute, anything but that one attribute,
 * well-formed (see keptAttribute). False for an element that isn't
 * well-formed (placing it warns).
 */
export function elementMismatch(fragment: KeptFragment): boolean {
  if (typeof fragment?.path !== "string" || typeof fragment.xml !== "string") return false;
  const at = fragment.path.lastIndexOf("/@");
  if (at !== -1) {
    // An attribute is written as keptAttribute reads it: anything else is no attribute to write.
    return keptAttribute(fragment) === undefined;
  }
  const el = elementOf(fragment);
  if (el === undefined) return false;
  const rootNs = rootOf(fragment.path) === "CreditNote" ? NS.creditNote : NS.invoice;
  return stepName(el, rootNs) !== lastStep(fragment.path);
}

/** True when the subtree holds a TaxScheme whose ID isn't GST: the kept non-GST path (#15). */
function holdsOtherScheme(el: XmlElement): boolean {
  if (el.ns === NS.cac && el.local === "TaxScheme") {
    const [id] = childrenNamed(el, NS.cbc, "ID");
    if (id === undefined || xmlTrim(textOf(id)).toUpperCase() !== "GST") return true;
  }
  return el.children.some((c) => c.kind === "element" && holdsOtherScheme(c));
}

/**
 * The rules that can fail on a kept fragment at its place, at the target
 * (default {@link DEFAULT_TARGET}), that the library doesn't evaluate there: toUbl
 * refuses a fragment with any under `unmapped`, and toJson warns of it.
 * None for one holding a tax scheme other than GST, which toUbl refuses as
 * such (keptNotGst), and none for one keptRules reads no rule on (an
 * element that isn't what its path names, or one that isn't well-formed:
 * placing it says so).
 */
export function keptUnchecked(
  fragment: KeptFragment,
  target: Target = DEFAULT_TARGET,
  memo?: ReachMemo,
): string[] {
  if (typeof fragment?.path !== "string" || typeof fragment.xml !== "string") return [];
  const el = elementOf(fragment);
  if (el !== undefined && holdsOtherScheme(el)) return [];
  return uncheckedRules(fragment, target, keptEvaluated(fragment.path), memo);
}

/**
 * A kept attribute fragment's name and value, read once for the checks and
 * for writing it: undefined unless the path ends in an attribute and its xml
 * is exactly one well-formed attribute, its name an NCName with no prefix and
 * the one the path names; "xml-char" for one whose value refers to a
 * character XML doesn't allow, such as &#0; or &#x110000;.
 */
export function keptAttribute(
  fragment: KeptFragment,
): { name: string; value: string } | "xml-char" | undefined {
  if (typeof fragment?.path !== "string" || typeof fragment.xml !== "string") return undefined;
  const at = fragment.path.lastIndexOf("/@");
  if (at === -1) return undefined;
  const m = /^[ \t\n\r]*([^\s=]+)[ \t\n\r]*=[ \t\n\r]*(?:"([^"]*)"|'([^']*)')[ \t\n\r]*$/.exec(
    fragment.xml,
  );
  if (m === null) return undefined;
  const name = m[1] as string;
  if (!/^[A-Za-z_][A-Za-z0-9._-]*$/.test(name) || name !== fragment.path.slice(at + 2)) {
    return undefined;
  }
  const raw = (m[2] ?? m[3]) as string;
  // A < or a reference other than the five predefined or a character one isn't well-formed.
  if (/<|&(?!(?:lt|gt|amp|quot|apos|#[0-9]+|#x[0-9A-Fa-f]+);)/.test(raw)) return undefined;
  try {
    return { name, value: decode(raw) };
  } catch (error) {
    if (!(error instanceof PeppolXmlError)) throw error;
    return "xml-char"; // Only a character reference is left to fail.
  }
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
    const attribute = keptAttribute(fragment);
    if (typeof attribute !== "object") return [];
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
 * at the target (default {@link DEFAULT_TARGET}): the PINT A-NZ rules tested
 * at a node of it or reading one. In a fixed order. Empty for a fragment that isn't what its path names, or isn't
 * well-formed (see elementMismatch).
 */
export function keptRules(
  fragment: KeptFragment,
  target: Target = DEFAULT_TARGET,
  memo?: ReachMemo,
): string[] {
  return reachingRules(COVERAGE, fragment, target, memo);
}

/**
 * Of these rules, those that reach a kept fragment at its place (see
 * keptRules). A memo, if given, must only ever be used with the same rules.
 */
export function reachingRules(
  rules: readonly CoveredRule[],
  fragment: KeptFragment,
  target: Target,
  memo?: ReachMemo,
): string[] {
  if (elementMismatch(fragment)) return [];
  const el = elementOf(fragment);
  if (el === undefined && !fragment.path.includes("/@")) return [];
  const tree = knownTree(fragment, el);
  if (tree === undefined) return [];
  const key = memo === undefined ? "" : JSON.stringify([target, shapeOf(tree.root)]);
  const known = memo?.get(key);
  if (known !== undefined) return [...known];
  const out: string[] = [];
  for (const rule of rules) {
    if (rule.targets.includes(target) && ruleReaches(rule, tree.root, tree.kept)) out.push(rule.id);
  }
  memo?.set(key, out);
  return [...out];
}

/**
 * All a known tree holds that a rule's reach depends on: each node's name,
 * index (those from INDEX_CAP up as one), whether it is kept, its attribute
 * names and its children. Not the text: no reach reads a value.
 */
type Shape = [string, number, boolean, readonly string[], Shape[]];
function shapeOf(node: Node): Shape {
  return [
    node.name,
    Math.min(node.index, INDEX_CAP),
    node.kept,
    node.attrs,
    node.children.map(shapeOf),
  ];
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
  target: Target,
  evaluated: ReadonlySet<string>,
  memo?: ReachMemo,
): string[] {
  return keptRules(fragment, target, memo).filter(
    (id) =>
      !evaluated.has(id) &&
      !COUNTED_RULES.has(id) &&
      !EXISTS_RULE_IDS.has(id) &&
      !valueRulesAt(fragment.path).has(id),
  );
}

/**
 * The document allowance or charge (its index, from 0) that a kept fragment
 * gives a second standard rate in GST, at a percent other than its own
 * code's (`percentOf`), or `undefined`. UBL and PINT A-NZ accept one; the
 * JSON holds one category an allowance or charge, read by its first, so
 * toUbl refuses it where that reading fails a check (see toUbl). Any other
 * second category is written in place and judged by PINT A-NZ's rules there.
 */
export function secondStandardRate(
  fragment: KeptFragment,
  percentOf: (index: number) => string | undefined,
): number | undefined {
  const m =
    /^\/(?:Invoice|CreditNote)\/cac:AllowanceCharge\[(\d+)\]\/cac:TaxCategory\[(\d+)\]$/.exec(
      fragment.path,
    );
  if (m === null || Number(m[2]) < 2) return undefined;
  let el: XmlElement;
  try {
    el = parseXml(fragment.xml);
  } catch {
    return undefined;
  }
  const index = Number(m[1]) - 1;
  const [id] = childrenNamed(el, NS.cbc, "ID");
  const [scheme] = childrenNamed(el, NS.cac, "TaxScheme");
  const [schemeId] = scheme === undefined ? [] : childrenNamed(scheme, NS.cbc, "ID");
  const [percentEl] = childrenNamed(el, NS.cbc, "Percent");
  const percent = percentEl === undefined ? null : parseDecimal(xmlTrim(textOf(percentEl)));
  const own = percentOf(index);
  const ownPercent = own === undefined ? null : parseDecimal(own);
  if (
    el.ns !== NS.cac ||
    el.local !== "TaxCategory" ||
    id === undefined ||
    xmlTrim(textOf(id)) !== "S" ||
    schemeId === undefined ||
    xmlTrim(textOf(schemeId)).toUpperCase() !== "GST" ||
    percent === null ||
    percent.units <= 0n ||
    ownPercent === null ||
    compare(percent, ownPercent) === 0
  )
    return undefined;
  return index;
}
