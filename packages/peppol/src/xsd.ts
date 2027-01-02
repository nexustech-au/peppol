// What the UBL 2.1 schema allows in a kept fragment, judged without the rest
// of the document: the children each aggregate may hold and how often, the
// attributes each basic element takes, and the lexical form of each value.
// The tables are generated from OASIS's schemas (see ubl-schema.ts).

import { isTime } from "./kept-checks";
import {
  type BasicKind,
  UBL_AGGREGATE_TYPES,
  UBL_BASIC_KINDS,
  UBL_KIND_DEFINITIONS,
  UBL_MODELS,
} from "./ubl-schema";
import { NS, textOf, type XmlElement, xmlTrim } from "./xml/tree";

const own = <T>(table: Readonly<Record<string, T>>, key: string): T | undefined =>
  Object.hasOwn(table, key) ? table[key] : undefined;

/** XML whitespace collapsed away at the ends, as XML Schema does before reading these types. */
const collapse = xmlTrim;

/** An attribute's name as a kept path names it: name, xml:name or Q{uri}name. */
function attributeName(a: { ns: string; local: string }): string {
  return a.ns === "" ? a.local : a.ns === NS.xml ? `xml:${a.local}` : `Q{${a.ns}}${a.local}`;
}

/**
 * What the schema refuses in an attribute in the XML Schema instance
 * namespace, which XML Schema allows on any element: undefined for a
 * schemaLocation of namespace and location pairs, or a
 * noNamespaceSchemaLocation, which are hints a validator may ignore, and for
 * an xsi:type, which the schema allows (toUbl refuses it as a limit of its
 * own: see keptLimits). No UBL element is nillable, so xsi:nil always fails.
 */
function xsiProblem(local: string, value: string): string | undefined {
  if (local === "noNamespaceSchemaLocation" || local === "type") return undefined;
  if (local === "schemaLocation") return schemaLocationProblem(value);
  if (local === "nil") return "no UBL element is nillable";
  return "not an attribute XML Schema defines";
}

/** What is wrong with an xsi:schemaLocation: undefined for pairs of a namespace and a location. */
function schemaLocationProblem(value: string): string | undefined {
  const tokens = value.split(/[ \t\n\r]+/).filter((t) => t !== "");
  return tokens.length % 2 === 0 ? undefined : "not pairs of a namespace and a location";
}

/** The problem with an attribute in the XML Schema instance namespace, as a path and what is wrong; none for one in another. */
function xsiProblems(
  attrs: readonly { ns: string; local: string; value: string }[],
  at: string,
): string[] {
  return attrs.flatMap((a) => {
    if (a.ns !== NS.xsi) return [];
    const problem = xsiProblem(a.local, a.value);
    return problem === undefined ? [] : [`${at}/@${attributeName(a)}: ${problem}`];
  });
}

const DAYS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const ZONE = "(?:Z|[+-](?:(?:0\\d|1[0-3]):[0-5]\\d|14:00))";
const DATE = "(-?(?:[1-9]\\d{3,}|0(?!000)\\d{3}))-(0[1-9]|1[0-2])-(0[1-9]|[12]\\d|3[01])";
const TIME = "(?:(?:[01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d(?:\\.\\d+)?|24:00:00(?:\\.0+)?)";

function dateHolds(match: RegExpExecArray | null): boolean {
  if (match === null) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (day <= (DAYS[month - 1] as number) - (month === 2 ? 1 : 0)) return true;
  // 29 February: a leap year only.
  return month === 2 && day === 29 && year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

const LEXICAL: Readonly<Record<string, (value: string) => boolean>> = {
  decimal: (v) => /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(collapse(v)),
  boolean: (v) => /^(?:true|false|1|0)$/.test(collapse(v)),
  date: (v) => dateHolds(new RegExp(`^${DATE}${ZONE}?$`).exec(collapse(v))),
  // As the library reads a kept time elsewhere (kept-checks.ts).
  time: isTime,
  dateTime: (v) => dateHolds(new RegExp(`^${DATE}T${TIME}${ZONE}?$`).exec(collapse(v))),
  base64Binary: (v) =>
    /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/][AQgw]==|[A-Za-z0-9+/]{2}[AEIMQUYcgkosw048]=)?$/.test(
      v.replace(/[ \t\n\r]/g, ""),
    ),
  language: (v) => /^[a-zA-Z]{1,8}(?:-[a-zA-Z0-9]{1,8})*$/.test(collapse(v)),
};

/** True when a value has the lexical form of the XML Schema type (any string for the string types). */
export function lexicalHolds(type: string, value: string): boolean {
  const check = own(LEXICAL, type);
  return check === undefined || check(value);
}

/** Kinds whose content the library checks under a term of its own, not as the schema. */
const OWN_TERM_KINDS: ReadonlySet<BasicKind> = new Set(["BinaryObject"]);

/** The basic data type of a cbc element, by its local name. */
export function basicKind(local: string): BasicKind | undefined {
  return own(UBL_BASIC_KINDS, local);
}

const PREFIX: Readonly<Record<string, string>> = {
  [NS.cac]: "cac",
  [NS.cbc]: "cbc",
  [NS.ext]: "ext",
};

/** An element's qualified name as the models name it: cac:, cbc: or ext:, else Q{uri}local. */
export function qname(el: XmlElement): string {
  const prefix = own(PREFIX, el.ns);
  return prefix === undefined ? `Q{${el.ns}}${el.local}` : `${prefix}:${el.local}`;
}

/** The extension wrappers' types, by local name; ExtensionContent is judged on its own. */
const EXT_TYPES: Readonly<Record<string, string>> = {
  UBLExtensions: "UBLExtensionsType",
  UBLExtension: "UBLExtensionType",
};

/** The extension wrappers' children, as UBL-CommonExtensionComponents-2.1.xsd has them. */
const EXT_MODELS: Readonly<Record<string, string>> = {
  UBLExtensionsType: "ext:UBLExtension+",
  UBLExtensionType:
    "cbc:ID? cbc:Name? ext:ExtensionAgencyID? ext:ExtensionAgencyName? ext:ExtensionVersionID? ext:ExtensionAgencyURI? ext:ExtensionURI? ext:ExtensionReasonCode? ext:ExtensionReason? ext:ExtensionContent",
};

/** The basic data type of each basic extension element (each extends the udt type). */
const EXT_LEAF_KINDS: Readonly<Record<string, BasicKind>> = {
  ExtensionAgencyID: "Identifier",
  ExtensionAgencyName: "Text",
  ExtensionVersionID: "Identifier",
  ExtensionAgencyURI: "Identifier",
  ExtensionURI: "Identifier",
  ExtensionReasonCode: "Code",
  ExtensionReason: "Text",
};

/** True for an element the UBL schemas declare, which a lax wildcard validates. */
function isDeclared(el: XmlElement): boolean {
  if (el.ns === NS.cbc) return basicKind(el.local) !== undefined;
  if (el.ns === NS.cac) return aggregateType(qname(el)) !== undefined;
  return (
    el.ns === NS.ext &&
    (own(EXT_TYPES, el.local) !== undefined ||
      own(EXT_LEAF_KINDS, el.local) !== undefined ||
      el.local === "ExtensionContent")
  );
}

/**
 * What the schema refuses in an ExtensionContent: an attribute (it takes
 * none but xsi's), text, or other than one element, in a namespace other
 * than the extension one and than no namespace; and in that element's
 * subtree, as the schema's
 * lax wildcard reads it, a UBL element the schema refuses, or an
 * xsi:schemaLocation that isn't pairs. Anything else there is left unjudged,
 * as the validator leaves an element it has no declaration for. (Elements
 * of the signature schemas it imports are not judged.)
 */
function extensionContentProblems(el: XmlElement, at: string): string[] {
  const problems = undeclaredAttributes(el, at, "ExtensionContentType");
  for (const c of el.children) {
    if (c.kind === "text" && collapse(c.value) !== "") problems.push(`${at}: holds text`);
  }
  const apexes = el.children.filter((c): c is XmlElement => c.kind === "element");
  if (apexes.length !== 1) problems.push(`${at}: holds ${apexes.length} elements, not one`);
  for (const apex of apexes) {
    const path = `${at}/${qname(apex)}`;
    // The wildcard is ##other: neither the extension namespace nor no namespace.
    if (apex.ns === NS.ext) problems.push(`${path}: in the extension namespace`);
    else if (apex.ns === "") problems.push(`${path}: in no namespace`);
    else problems.push(...laxProblems(apex, path));
  }
  return problems;
}

/** What the schema refuses in an element under a lax wildcard: see extensionContentProblems. */
function laxProblems(el: XmlElement, at: string): string[] {
  if (isDeclared(el)) return schemaProblems(el, at);
  const problems: string[] = [];
  for (const a of el.attrs) {
    if (a.ns !== NS.xsi || a.local !== "schemaLocation") continue;
    const problem = schemaLocationProblem(a.value);
    if (problem !== undefined) problems.push(`${at}/@${attributeName(a)}: ${problem}`);
  }
  for (const c of el.children)
    if (c.kind === "element") problems.push(...laxProblems(c, `${at}/${qname(c)}`));
  return problems;
}

/** The problems with the attributes of an element that takes none but xsi's. */
function undeclaredAttributes(el: XmlElement, at: string, type: string): string[] {
  const problems = xsiProblems(el.attrs, at);
  for (const a of el.attrs)
    if (a.ns !== NS.xsi) problems.push(`${at}/@${attributeName(a)}: not an attribute of ${type}`);
  return problems;
}

/** A type's children by name, with their least and greatest number. */
function modelOf(type: string): Map<string, [number, number]> | undefined {
  const model = own(UBL_MODELS, type) ?? own(EXT_MODELS, type);
  if (model === undefined) return undefined;
  const out = new Map<string, [number, number]>();
  for (const entry of model.split(" ")) {
    const mark = entry.at(-1);
    const name = /[?*+]$/.test(entry) ? entry.slice(0, -1) : entry;
    out.set(name, [
      mark === "?" || mark === "*" ? 0 : 1,
      mark === "*" || mark === "+" ? Infinity : 1,
    ]);
  }
  return out;
}

/**
 * The type a kept fragment's parent has, from the steps of its path (each a
 * qualified name, the root first): undefined where the schema takes any
 * content there (inside an extension), or the path leaves UBL.
 */
export function parentType(steps: readonly string[]): string | undefined {
  const [root, ...rest] = steps;
  let type: string | undefined =
    root === "Invoice" ? "InvoiceType" : root === "CreditNote" ? "CreditNoteType" : undefined;
  for (const step of rest) {
    if (type === undefined || !step.startsWith("cac:")) return undefined;
    type = aggregateType(step);
  }
  return type;
}

/** What the schema refuses in an element of this name under a parent of this type. */
export function childProblems(type: string, name: string): string[] {
  return (modelOf(type) as Map<string, [number, number]>).has(name)
    ? []
    : [`${name}: not a child of ${type}`];
}

/**
 * What the schema refuses in a written element's count beside its siblings:
 * more of `name` under a parent of `type` than its model allows, or nothing
 * where the type isn't one of UBL's or doesn't hold the name.
 */
export function countProblems(type: string, name: string, count: number): string[] {
  const max = modelOf(type)?.get(name)?.[1];
  return max !== undefined && count > max ? [`${name}: at most ${max} in ${type}`] : [];
}

/** The type of a written element, for counting its children: a root's, or an aggregate's. */
export function elementType(el: XmlElement, isRoot: boolean): string | undefined {
  return isRoot
    ? `${el.local}Type`
    : el.ns === NS.cac
      ? aggregateType(`cac:${el.local}`)
      : undefined;
}

/** The aggregate type of a cac element, by its qualified name ("cac:Party"). */
export function aggregateType(name: string): string | undefined {
  return own(UBL_AGGREGATE_TYPES, name);
}

/**
 * What the schema refuses in an element and its subtree, judged alone: each
 * problem as its path below the element and what is wrong: a child it can't
 * hold, too few or too many of one, children out of schema order, an
 * attribute it doesn't take, a value not of its type. How often the element
 * itself occurs beside its siblings needs the document, so isn't judged.
 * Neither is the content of a time or a binary object, which the library
 * checks under its own term (see kept-fragments.ts), nor elements in no UBL
 * namespace. Extension content is judged as the schema's lax wildcard judges
 * it (see extensionContentProblems).
 */
export function schemaProblems(el: XmlElement, at = qname(el)): string[] {
  if (el.ns === NS.cbc) return basicProblems(el, at);
  if (el.ns === NS.ext) {
    const leaf = own(EXT_LEAF_KINDS, el.local);
    if (leaf !== undefined) return basicProblems(el, at, leaf);
    if (el.local === "ExtensionContent") return extensionContentProblems(el, at);
  } else if (el.ns !== NS.cac) return [];
  const type = el.ns === NS.ext ? own(EXT_TYPES, el.local) : aggregateType(qname(el));
  const model = type === undefined ? undefined : modelOf(type);
  if (type === undefined || model === undefined)
    return [`${at}: not an element an Invoice or CreditNote holds`];
  const problems = undeclaredAttributes(el, at, type);
  for (const c of el.children) {
    if (c.kind === "text" && collapse(c.value) !== "") problems.push(`${at}: holds text`);
  }
  const counts = new Map<string, number>();
  const rank = [...model.keys()];
  let last = -1;
  for (const c of el.children) {
    if (c.kind !== "element") continue;
    const name = qname(c);
    const position = rank.indexOf(name);
    if (position !== -1 && position < last) problems.push(`${at}/${name}: out of schema order`);
    if (position !== -1) last = Math.max(last, position);
    counts.set(name, (counts.get(name) ?? 0) + 1);
    if (!model.has(name)) problems.push(`${at}/${name}: not a child of ${type}`);
    else problems.push(...schemaProblems(c, `${at}/${name}`));
  }
  for (const [name, [min, max]] of model) {
    const n = counts.get(name) ?? 0;
    if (n < min) problems.push(`${at}/${name}: required`);
    if (n > max) problems.push(`${at}/${name}: at most ${max}`);
  }
  return problems;
}

function basicProblems(el: XmlElement, at: string, kind = basicKind(el.local)): string[] {
  if (kind === undefined) return [`${at}: not an element an Invoice or CreditNote holds`];
  const { content, attributes } = UBL_KIND_DEFINITIONS[kind];
  const problems: string[] = [];
  if (el.children.some((c) => c.kind === "element")) problems.push(`${at}: holds an element`);
  else if (!OWN_TERM_KINDS.has(kind) && !lexicalHolds(content, textOf(el)))
    problems.push(`${at}: not a ${content}`);
  const known = new Map(attributes.map(([name, type, required]) => [name, { type, required }]));
  problems.push(...xsiProblems(el.attrs, at));
  for (const a of el.attrs) {
    if (a.ns === NS.xsi) continue;
    const def = a.ns === "" ? known.get(a.local) : undefined;
    if (def === undefined) problems.push(`${at}/@${attributeName(a)}: not an attribute of ${kind}`);
    else if (!lexicalHolds(def.type, a.value))
      problems.push(`${at}/@${a.local}: not a ${def.type}`);
  }
  for (const [name, def] of known) {
    if (def.required && !el.attrs.some((a) => a.ns === "" && a.local === name)) {
      problems.push(`${at}/@${name}: required`);
    }
  }
  return problems;
}

/**
 * What the schema refuses in a kept attribute: one the element doesn't take,
 * or a value not of its type. `owner` is the element's qualified name. One
 * in the XML Schema instance namespace is judged as any element takes it.
 */
export function attributeProblems(
  owner: string,
  attribute: { ns: string; local: string; value: string },
): string[] {
  const { ns, local, value } = attribute;
  const at = `${owner}/@${attributeName(attribute)}`;
  // An element UBL doesn't have is never there to hold it: placing it warns.
  if (owner.startsWith("cbc:") && basicKind(owner.slice(4)) === undefined) return [];
  if (owner.startsWith("cac:") && aggregateType(owner) === undefined) return [];
  if (ns === NS.xsi) return xsiProblems([attribute], owner);
  const kind = owner.startsWith("cbc:") ? basicKind(owner.slice(4)) : undefined;
  if (kind === undefined) return [`${at}: not an attribute of ${owner}`];
  const def =
    ns === "" ? UBL_KIND_DEFINITIONS[kind].attributes.find(([n]) => n === local) : undefined;
  if (def === undefined) return [`${at}: not an attribute of ${kind}`];
  return lexicalHolds(def[1], value) ? [] : [`${at}: not a ${def[1]}`];
}
