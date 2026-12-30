/**
 * Generates src/ubl-schema.ts: what the OASIS UBL 2.1 schemas allow in the
 * parts of an Invoice or CreditNote, so a kept fragment can be checked against
 * the schema before it is written.
 *
 * - each aggregate type reachable from Invoice and CreditNote: its children,
 *   in order, with how often each may occur;
 * - each aggregate element's type, and each basic element's data type;
 * - each data type's content (decimal, date, ...) and the attributes it takes.
 *
 * Reads the OASIS UBL 2.1 schemas from artefacts/cache/ubl@2.1/xsd (fetch them
 * with `bun run artefacts` from the repo root; they are OASIS's release files,
 * https://docs.oasis-open.org/ubl/os-UBL-2.1/UBL-2.1.zip). Only names,
 * occurrence counts and type names are taken; no schema text is copied.
 *
 *   bun packages/peppol/scripts/gen-ubl-schema.ts
 */
const root = new URL("../../../artefacts/cache/ubl@2.1/xsd/", import.meta.url);
const read = (file: string) => Bun.file(new URL(file, root)).text();
const strip = (xsd: string) => xsd.replace(/<xsd:annotation>[\s\S]*?<\/xsd:annotation>/g, "");
const cac = strip(await read("common/UBL-CommonAggregateComponents-2.1.xsd"));
const cbc = strip(await read("common/UBL-CommonBasicComponents-2.1.xsd"));
const udt = strip(await read("common/UBL-UnqualifiedDataTypes-2.1.xsd"));
const cct = strip(await read("common/CCTS_CCT_SchemaModule-2.1.xsd"));
const invoice = strip(await read("maindoc/UBL-Invoice-2.1.xsd"));
const creditNote = strip(await read("maindoc/UBL-CreditNote-2.1.xsd"));

const complexTypes = (xsd: string) =>
  [...xsd.matchAll(/<xsd:complexType name="(\w+)">([\s\S]*?)<\/xsd:complexType>/g)].map(
    (m) => [m[1] as string, m[2] as string] as const,
  );

/** A type's children as "name", "name?", "name*" or "name+". */
function model(body: string): string[] {
  return [...body.matchAll(/<xsd:element ref="([\w:]+)"([^>]*?)\/?>/g)].map((r) => {
    const attrs = r[2] as string;
    const min = /minOccurs="(\d+)"/.exec(attrs)?.[1] ?? "1";
    const max = /maxOccurs="(\w+)"/.exec(attrs)?.[1] ?? "1";
    if (!["0", "1"].includes(min) || !["1", "unbounded"].includes(max)) {
      throw new Error(`unexpected occurrence ${min}..${max} for ${r[1]}`);
    }
    const mark = { "0,1": "?", "0,unbounded": "*", "1,1": "", "1,unbounded": "+" }[`${min},${max}`];
    return `${r[1]}${mark}`;
  });
}

const models = new Map(complexTypes(cac).map(([name, body]) => [name, model(body)]));
models.set(
  "InvoiceType",
  model(complexTypes(invoice).find(([n]) => n === "InvoiceType")?.[1] ?? ""),
);
models.set(
  "CreditNoteType",
  model(complexTypes(creditNote).find(([n]) => n === "CreditNoteType")?.[1] ?? ""),
);

const aggregateType = new Map<string, string>();
for (const m of cac.matchAll(/<xsd:element name="(\w+)"\s+type="(\w+)"\s*\/>/g)) {
  aggregateType.set(`cac:${m[1]}`, m[2] as string);
}

// The aggregate types an Invoice or CreditNote can hold.
const reachable = new Set<string>();
const stack = ["InvoiceType", "CreditNoteType"];
while (stack.length > 0) {
  const type = stack.pop() as string;
  if (reachable.has(type)) continue;
  reachable.add(type);
  for (const child of models.get(type) ?? []) {
    const t = aggregateType.get(child.replace(/[?*+]$/, ""));
    if (t !== undefined) stack.push(t);
  }
}

// Each basic element's data type, by the udt type its own type extends.
const cbcTypeKind = new Map<string, string>();
for (const [name, body] of complexTypes(cbc)) {
  const base = /base="udt:(\w+)Type"/.exec(body)?.[1];
  if (base !== undefined) cbcTypeKind.set(name, base);
}
const usedBasic = new Set<string>();
for (const type of reachable) {
  for (const child of models.get(type) ?? []) {
    if (child.startsWith("cbc:")) usedBasic.add(child.replace(/[?*+]$/, "").slice(4));
  }
}
const basicKind = new Map<string, string>();
for (const m of cbc.matchAll(/<xsd:element name="(\w+)"\s+type="(\w+)"\s*\/>/g)) {
  const kind = cbcTypeKind.get(m[2] as string);
  if (usedBasic.has(m[1] as string) && kind !== undefined) basicKind.set(m[1] as string, kind);
}

// Each data type's content and attributes: udt narrows a CCT type, or is an xsd one.
const cctTypes = new Map(complexTypes(cct));
const attributesOf = (body: string) =>
  [...body.matchAll(/<xsd:attribute name="(\w+)" type="xsd:(\w+)" use="(\w+)"/g)].map(
    (a) => [a[1] as string, a[2] as string, a[3] === "required"] as const,
  );
const kinds = new Map<string, { content: string; attributes: [string, string, boolean][] }>();
for (const [name, body] of complexTypes(udt)) {
  const kind = name.replace(/Type$/, "");
  if (![...basicKind.values()].includes(kind)) continue;
  const base = /base="([\w:-]+)"/.exec(body)?.[1] as string;
  if (base.startsWith("xsd:")) {
    kinds.set(kind, { content: base.slice(4), attributes: [] });
    continue;
  }
  const parent = cctTypes.get(base.replace("ccts-cct:", "")) as string;
  const content = /base="xsd:(\w+)"/.exec(parent)?.[1] as string;
  const required = new Set(
    [...body.matchAll(/<xsd:attribute name="(\w+)"[^>]*use="required"/g)].map((a) => a[1]),
  );
  kinds.set(kind, {
    content,
    attributes: attributesOf(parent).map(([n, t, r]) => [n, t, r || required.has(n)]),
  });
}

const q = JSON.stringify;
const lines = [
  "// Generated by scripts/gen-ubl-schema.ts from the OASIS UBL 2.1 schemas. Do not edit.",
  "// Names, occurrence counts and type names only.",
  "",
  "/** A basic element's data type, as UBL's unqualified data types name it. */",
  `export type BasicKind = ${[...kinds.keys()].map((k) => q(k)).join(" | ")};`,
  "",
  "/**",
  " * Each aggregate type's children, in schema order: a name alone occurs once,",
  ' * with "?" at most once, with "*" any number of times, with "+" at least once.',
  " */",
  "export const UBL_MODELS: Readonly<Record<string, string>> = {",
  ...[...reachable].sort().map((t) => `  ${t}: ${q((models.get(t) ?? []).join(" "))},`),
  "};",
  "",
  "/** The type of each aggregate element an Invoice or CreditNote can hold. */",
  "export const UBL_AGGREGATE_TYPES: Readonly<Record<string, string>> = {",
  ...[...aggregateType]
    .filter(([, t]) => reachable.has(t))
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([e, t]) => `  ${q(e)}: ${q(t)},`),
  "};",
  "",
  "/** The data type of each basic (cbc) element those types hold, by local name. */",
  "export const UBL_BASIC_KINDS: Readonly<Record<string, BasicKind>> = {",
  ...[...basicKind].sort(([a], [b]) => (a < b ? -1 : 1)).map(([e, k]) => `  ${e}: ${q(k)},`),
  "};",
  "",
  "/**",
  " * Each data type's content, as an XML Schema type, and the attributes it",
  " * takes: name, XML Schema type, and whether it is required.",
  " */",
  "export const UBL_KIND_DEFINITIONS: Readonly<",
  "  Record<BasicKind, { content: string; attributes: readonly (readonly [string, string, boolean])[] }>",
  "> = {",
  ...[...kinds].map(
    ([k, d]) => `  ${k}: { content: ${q(d.content)}, attributes: ${q(d.attributes)} },`,
  ),
  "};",
  "",
];
await Bun.write(new URL("../src/ubl-schema.ts", import.meta.url), lines.join("\n"));
console.log(
  `${reachable.size} aggregate types, ${basicKind.size} basic elements, ${kinds.size} data types`,
);
