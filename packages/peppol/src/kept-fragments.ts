// Kept fragments (ext["org.peppol"].unmapped) that the library can vouch for.
//
// toJson keeps what it can't map as a path and its XML, and toUbl places each
// back where it was. The library writes a kept fragment only if it is one of
// the kinds it checks against the rules that fire on it (see KEPT_KINDS).
// Any other one that carries a figure, a tax category or scheme, a percent, a
// date or a code is refused under `unmapped`: toJson warns of it, and toUbl
// refuses it. A fragment with none of these (a name, a note, an accounting
// cost) is written back as kept.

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

/** The document root a path starts with: CreditNote, else Invoice. */
function rootOf(path: string): "Invoice" | "CreditNote" {
  return path.startsWith("/CreditNote") ? "CreditNote" : "Invoice";
}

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
