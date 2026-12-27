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
import { NS, textOf, type XmlElement } from "./xml/tree";

const own = <T>(table: Readonly<Record<string, T>>, key: string): T | undefined =>
  Object.hasOwn(table, key) ? table[key] : undefined;

/** XML whitespace collapsed away at the ends, as XML Schema does before reading these types. */
const collapse = (value: string) => value.replace(/^[ \t\n\r]+|[ \t\n\r]+$/g, "");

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

function qname(el: XmlElement): string {
  const prefix = own(PREFIX, el.ns);
  return prefix === undefined ? `Q{${el.ns}}${el.local}` : `${prefix}:${el.local}`;
}

/** A type's children by name, with their least and greatest number. */
function modelOf(type: string): Map<string, [number, number]> | undefined {
  const model = own(UBL_MODELS, type);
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
 * checks under its own term (see kept-fragments.ts), nor extension content
 * or elements in no UBL namespace.
 */
export function schemaProblems(el: XmlElement, at = qname(el)): string[] {
  if (el.ns === NS.ext) return [];
  if (el.ns === NS.cbc) return basicProblems(el, at);
  if (el.ns !== NS.cac) return [];
  const type = aggregateType(qname(el));
  const model = type === undefined ? undefined : modelOf(type);
  if (model === undefined) return [`${at}: not an element an Invoice or CreditNote holds`];
  const problems: string[] = [];
  for (const a of el.attrs) problems.push(`${at}/@${a.local}: not an attribute of ${type}`);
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

function basicProblems(el: XmlElement, at: string): string[] {
  const kind = basicKind(el.local);
  if (kind === undefined) return [`${at}: not an element an Invoice or CreditNote holds`];
  const { content, attributes } = UBL_KIND_DEFINITIONS[kind];
  const problems: string[] = [];
  if (el.children.some((c) => c.kind === "element")) problems.push(`${at}: holds an element`);
  else if (!OWN_TERM_KINDS.has(kind) && !lexicalHolds(content, textOf(el)))
    problems.push(`${at}: not a ${content}`);
  const known = new Map(attributes.map(([name, type, required]) => [name, { type, required }]));
  for (const a of el.attrs) {
    const def = a.ns === "" ? known.get(a.local) : undefined;
    const name =
      a.ns === "" ? a.local : a.ns === NS.xml ? `xml:${a.local}` : `Q{${a.ns}}${a.local}`;
    if (def === undefined) problems.push(`${at}/@${name}: not an attribute of ${kind}`);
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
 * or a value not of its type. `owner` is the element's qualified name.
 */
export function attributeProblems(owner: string, name: string, value: string): string[] {
  const at = `${owner}/@${name}`;
  // An element UBL doesn't have is never there to hold it: placing it warns.
  if (owner.startsWith("cbc:") && basicKind(owner.slice(4)) === undefined) return [];
  if (owner.startsWith("cac:") && aggregateType(owner) === undefined) return [];
  const kind = owner.startsWith("cbc:") ? basicKind(owner.slice(4)) : undefined;
  if (kind === undefined) return [`${at}: not an attribute of ${owner}`];
  const def = UBL_KIND_DEFINITIONS[kind].attributes.find(([n]) => n === name);
  if (def === undefined) return [`${at}: not an attribute of ${kind}`];
  return lexicalHolds(def[1], value) ? [] : [`${at}: not a ${def[1]}`];
}
