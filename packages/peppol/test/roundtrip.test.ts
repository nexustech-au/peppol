/**
 * Round trips: UBL → JSON → UBL equal by
 * business term for every official example; JSON → UBL → JSON equal but
 * for derived terms; and the shared converter vectors.
 *
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import type { BookkeeDocument } from "../src/document";
import { type ToUblOptions, toUbl } from "../src/to-ubl";
import { parseXml } from "../src/xml/parse";
import { NS, stepName, type XmlElement } from "../src/xml/tree";
import {
  businessTerms,
  HAVE_ARTEFACTS,
  leafFacts,
  officialExamples,
  toJson,
  VECTORS,
} from "./helpers";

const examples = officialExamples();

if (!HAVE_ARTEFACTS) {
  console.warn(
    "Official PINT A-NZ examples not found: run `bun run artefacts` to download them. The official round trips are skipped.",
  );
}

describe.skipIf(!HAVE_ARTEFACTS)("every official example round-trips UBL → JSON → UBL", () => {
  test("leafFacts, for a failing round trip's diff, gives each leaf's path, text and attributes, sorted", () => {
    expect(leafFacts('<a><c x="1"> 2 </c><b>t</b><d><e/></d></a>')).toEqual([
      "/b = t",
      "/c = 2 @x=1",
      "/d/e =",
    ]);
  });

  test("all 38 examples are present (17 invoices and 2 credit notes per version)", () => {
    expect(examples.length).toBe(38);
  });

  test.each(examples.map((e) => [`${e.version} ${e.kind} ${e.name}`, e] as const))(
    "%s",
    (_name, example) => {
      const { document, report } = toJson(example.xml, { target: `pint-aunz@${example.version}` });
      expect(report.target).toBe(`pint-aunz@${example.version}`);
      const out = toUbl(document, { target: `pint-aunz@${example.version}` });
      if (!out.ok) throw new Error(JSON.stringify(out.refusals, null, 2));
      // Nothing is derived from an official example: every term came from the source.
      expect(out.report.derived).toEqual([]);
      if (businessTerms(out.xml) !== businessTerms(example.xml)) {
        // A percent is a value: one printed as 10 and 10.00 is one tax code,
        // written with one text, and toJson records it.
        const value = (fact: string) =>
          fact.replace(/(\/Percent = )(\S+)/, (_, at: string, p: string) => `${at}${Number(p)}`);
        const a = new Set(leafFacts(example.xml).map(value));
        const b = new Set(leafFacts(out.xml).map(value));
        expect({
          lost: [...a].filter((x) => !b.has(x)),
          added: [...b].filter((x) => !a.has(x)),
        }).toEqual({ lost: [], added: [] });
      }
      expect(report.mapped + report.preserved_unmapped).toBeGreaterThan(0);
    },
  );

  test("an example printing one percent two ways: one code, recorded, and it round-trips", () => {
    const example = examples.find(
      (e) => e.name === "PINT_AUNZ_invoice.xml" && e.version === "1.1.4",
    );
    if (example === undefined) throw new Error("PINT_AUNZ_invoice.xml not found");
    const { document, report } = toJson(example.xml);
    expect(document.tax_codes?.filter((c) => c.id.startsWith("S")).map((c) => c.percent)).toEqual([
      "10",
    ]);
    expect(report.derived.filter((d) => d.pointer === "/tax_codes/0/percent")).toEqual([
      {
        ibt: "ibt-119",
        value: "10",
        reason:
          "The percent is printed as 10.00 and 10, one rate: one tax code, with the tax breakdown's text",
        pointer: "/tax_codes/0/percent",
      },
    ]);
  });
});

interface Vector {
  name: string;
  description: string;
  covers: string[];
  options: ToUblOptions;
  document: BookkeeDocument;
  expect: {
    ok: boolean;
    derived?: string[];
    warnings?: string[];
    validationOnly?: boolean;
    ignorable?: { rule: string; location?: string }[];
    refusals?: { rule: string; reason: string; kind: string }[];
  };
}

const VECTOR_DIR = new URL("converter/", VECTORS);
const vectors: Vector[] = readdirSync(VECTOR_DIR)
  .filter((f) => f.endsWith(".json"))
  .sort()
  .map((f) => JSON.parse(readFileSync(new URL(f, VECTOR_DIR), "utf8")) as Vector);

function leaves(
  value: unknown,
  pointer = "",
  out = new Map<string, unknown>(),
): Map<string, unknown> {
  if (value !== null && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) leaves(v, `${pointer}/${k}`, out);
  } else if (value !== undefined) out.set(pointer, value);
  return out;
}

function resolve(doc: unknown, pointer: string): unknown {
  let at: unknown = doc;
  for (const part of pointer.split("/").slice(1)) {
    if (at === null || typeof at !== "object") return undefined;
    at = (at as Record<string, unknown>)[part.replaceAll("~1", "/").replaceAll("~0", "~")];
  }
  return at;
}

function elementPaths(root: XmlElement): Set<string> {
  const out = new Set<string>();
  const walk = (el: XmlElement, path: string) => {
    out.add(path);
    const counts = new Map<string, number>();
    for (const c of el.children) {
      if (c.kind !== "element") continue;
      const step = stepName(c, root.ns);
      const n = (counts.get(step) ?? 0) + 1;
      counts.set(step, n);
      walk(c, `${path}/${step}[${n}]`);
    }
  };
  walk(root, `/${root.local}`);
  return out;
}

/**
 * JSON fields UBL can't carry back: the printed unit label, and a line's
 * GST-inclusive total and GST, as toJson writes each line as its net and rate.
 */
const NOT_IN_UBL = [
  /^\/ext\//,
  /^\/evidence\//,
  /^\/lines\/\d+\/unit$/,
  /^\/lines\/\d+\/base_quantity\/unit$/,
  /^\/lines\/\d+\/(total|tax\/amount)$/,
];

/**
 * A wallet's fields, which UBL has no place for: toJson reads its ZZZ means
 * back as given, an account id and a text, and its memo as the payment id.
 */
const WALLET_WRITTEN = /^\/payment\/(means\/\d+\/(wallet\/.*|account\/id|text)|reference)$/;

/** Set, UPDATE_VECTORS=1 rewrites each vector's stored UBL in place of comparing it. */
const UPDATE_VECTORS = process.env.UPDATE_VECTORS === "1";

describe("converter vectors (vectors/converter)", () => {
  // Skipped while UPDATE_VECTORS=1 writes the files, as a new vector's isn't there yet.
  test.skipIf(UPDATE_VECTORS)(
    "vectors/converter/out holds the UBL of exactly the vectors that pass",
    () => {
      const stored = readdirSync(new URL("converter/out/", VECTORS))
        .filter((f) => f.endsWith(".xml"))
        .map((f) => f.slice(0, -".xml".length))
        .sort();
      expect(stored).toEqual(
        vectors
          .filter((v) => v.expect.ok)
          .map((v) => v.name)
          .sort(),
      );
    },
  );

  test("there is a vector for each mapping group, each kind of refusal, and the named cases", () => {
    const names = vectors.map((v) => v.name);
    for (const name of [
      "header-and-references",
      "parties",
      "delivery",
      "payment",
      "allowances-charges",
      "lines-and-items",
      "credit-note-two-references",
      "negative-invoice",
      "multi-rate",
      "out-of-scope-only",
      "rounding",
      "gst-inclusive",
      "nz-seller",
      "nz-buyer",
      "nz-to-nz-15-lines",
      "nz-gst-inclusive",
      "nz-credit-note",
      "nz-zero-exempt",
      "nz-out-of-scope-only",
      "nz-bank-account",
      "tax-currency-au-usd",
      "nz-tax-currency-usd",
      "refusal-nz-no-nzbn",
      "special-characters",
      "refusal-invoice-invalid",
      "refusal-structural",
    ]) {
      expect(names).toContain(name);
    }
  });

  test.each(vectors.map((v) => [v.name, v] as const))("%s", (_name, vector) => {
    const result = toUbl(vector.document, vector.options);
    expect(result.ok).toBe(vector.expect.ok);
    if (!result.ok) {
      const got: { rule: string; reason: string; kind: string }[] = result.refusals.map((r) => ({
        rule: r.rule,
        reason: r.reason,
        kind: r.kind,
      }));
      expect(got).toEqual(vector.expect.refusals ?? []);
      for (const r of result.refusals) expect(r.pointers.length).toBeGreaterThan(0);
      return;
    }
    expect(result.report.derived.map((d) => d.ibt).sort()).toEqual(
      [...(vector.expect.derived ?? [])].sort(),
    );
    expect(result.report.warnings.map((w) => w.code)).toEqual(vector.expect.warnings ?? []);
    expect(result.validationOnly).toBe(vector.expect.validationOnly ?? false);
    expect(result.ignorable).toEqual(vector.expect.ignorable ?? []);

    // The output is the vector's published UBL (fictitious data only), byte for
    // byte. With UPDATE_VECTORS=1 it is written there instead.
    const stored = new URL(`converter/out/${vector.name}.xml`, VECTORS);
    if (UPDATE_VECTORS) writeFileSync(stored, result.xml);
    else if (!existsSync(stored))
      throw new Error(
        `vectors/converter/out/${vector.name}.xml is missing: run the tests with UPDATE_VECTORS=1 to write it`,
      );
    else expect(result.xml).toBe(readFileSync(stored, "utf8"));

    // Every EndpointID has a schemeID.
    const root = parseXml(result.xml);
    const endpoints = [...result.xml.matchAll(/<cbc:EndpointID([^>]*)>/g)];
    for (const [, attrs] of endpoints) expect(attrs).toMatch(/schemeID="\d{4}"/);
    // No empty elements (ibr-079).
    expect(result.xml).not.toMatch(/<[^>]+\/>/);

    // paths: each UBL path exists, and each pointer reaches the document (or a derived term).
    const existing = elementPaths(root);
    const derived = result.report.derived.map((d) => d.pointer as string);
    // Terms the report says were not written may be missing after the round trip.
    const notWritten = result.report.warnings
      .filter((w) => w.code === "W_NOT_WRITTEN" && w.pointer !== undefined)
      .map((w) => w.pointer as string);
    for (const [path, pointer] of Object.entries(result.paths)) {
      expect(existing.has(path)).toBe(true);
      const reached =
        resolve(vector.document, pointer) !== undefined ||
        derived.some((p) => pointer.startsWith(p) || p.startsWith(`${pointer}/`));
      expect({ path, pointer, reached }).toEqual({ path, pointer, reached: true });
    }

    // JSON → UBL → JSON is equal but for derived terms, toUbl's or toJson's
    // (an item's total, the net plus its GST, say).
    const read = toJson(result.xml, { id: vector.document.id });
    const back = read.document;
    const readDerived = read.report.derived.flatMap((d) =>
      d.pointer === undefined ? [] : [d.pointer],
    );
    const before = leaves(vector.document);
    const after = leaves(back);
    const hasWallet = (vector.document.payment?.means ?? []).some((m) => m.wallet !== undefined);
    const allowed = (pointer: string) =>
      NOT_IN_UBL.some((re) => re.test(pointer)) ||
      (hasWallet && WALLET_WRITTEN.test(pointer)) ||
      notWritten.some((p) => pointer.startsWith(`${p}/`)) ||
      derived.some((p) => pointer === p || pointer.startsWith(`${p}/`));
    const differences: string[] = [];
    for (const [k, v] of before)
      if (after.get(k) !== v && !allowed(k)) differences.push(`${k}: ${v} → ${after.get(k)}`);
    // toJson's own derived terms may be added, never changed.
    for (const [k, v] of after)
      if (!before.has(k) && !allowed(k) && !readDerived.includes(k))
        differences.push(`+${k}: ${v}`);
    expect(differences).toEqual([]);

    // Converting the output again gives the same UBL (stable).
    const again = toUbl(back, vector.options);
    expect(again.ok && businessTerms(again.xml)).toBe(businessTerms(result.xml));
  });
});

test("the root namespace follows the document type", () => {
  const cn = vectors.find((v) => v.name === "credit-note-two-references") as Vector;
  const out = toUbl(cn.document, cn.options);
  expect(out.ok && parseXml(out.xml).ns).toBe(NS.creditNote);
});
