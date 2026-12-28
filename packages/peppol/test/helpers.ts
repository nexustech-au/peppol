import { existsSync, readdirSync, readFileSync } from "node:fs";
import { toJson as realToJson } from "../src/to-json";
import { parseXml } from "../src/xml/parse";
import type { XmlElement } from "../src/xml/tree";

/** The downloaded official artefacts (never committed). */
export const ARTEFACTS = new URL("../../../artefacts/cache/", import.meta.url);

/** The repo's shared test vectors. */
export const VECTORS = new URL("../../../vectors/", import.meta.url);

export interface Example {
  version: "1.1.3" | "1.1.4";
  kind: "invoice" | "creditnote";
  name: string;
  xml: string;
}

/** Every official PINT A-NZ example in the artefact cache; empty when it isn't downloaded. */
export function officialExamples(): Example[] {
  const out: Example[] = [];
  for (const version of ["1.1.3", "1.1.4"] as const) {
    for (const kind of ["invoice", "creditnote"] as const) {
      const dir = new URL(`pint-aunz@${version}/trn-${kind}/example/`, ARTEFACTS);
      if (!existsSync(dir)) continue;
      for (const name of readdirSync(dir)
        .filter((f) => f.endsWith(".xml"))
        .sort()) {
        out.push({ version, kind, name, xml: readFileSync(new URL(name, dir), "utf8") });
      }
    }
  }
  return out;
}

/** True when the artefact cache is present. */
export const HAVE_ARTEFACTS = existsSync(
  new URL("pint-aunz@1.1.4/trn-invoice/example/", ARTEFACTS),
);

function canonical(el: XmlElement): string {
  const attrs = el.attrs
    .map((a) => `${a.ns}|${a.local}=${a.value.trim()}`)
    .sort()
    .join(",");
  const kids = el.children
    .filter((c): c is XmlElement => c.kind === "element")
    .map(canonical)
    .sort();
  const text = kids.length === 0 ? textTrim(el) : "";
  return `{${el.ns}}${el.local}[${attrs}](${text})<${kids.join("")}>`;
}

function textTrim(el: XmlElement): string {
  return el.children
    .map((c) => (c.kind === "text" ? c.value : ""))
    .join("")
    .trim();
}

/**
 * A form of a UBL document for comparing by business term: element order,
 * whitespace between elements, comments and namespace prefixes ignored;
 * text and decimals compared as printed (so at their scale). A buyer
 * reference of "n/a" is a buyer reference like any other.
 */
export function businessTerms(xml: string): string {
  return canonical(parseXml(xml));
}

/** The leaf facts of a document, for readable diffs: "path = value". */
export function leafFacts(xml: string): string[] {
  const out: string[] = [];
  const walk = (el: XmlElement, path: string) => {
    const kids = el.children.filter((c): c is XmlElement => c.kind === "element");
    const attrs = el.attrs
      .map((a) => `@${a.local}=${a.value}`)
      .sort()
      .join(" ");
    if (kids.length === 0) out.push(`${path} = ${textTrim(el)} ${attrs}`.trim());
    for (const k of kids) walk(k, `${path}/${k.local}`);
  };
  walk(parseXml(xml), "");
  return out.sort();
}

/** The fixed UUIDv7 the tests' documents are given: toJson invents none. */
export const TEST_ID = "019400a0-0000-7000-8000-000000000000";

/** toJson, given {@link TEST_ID} as its id unless the call gives one. */
export const toJson: typeof realToJson = (xml, options = {}) =>
  realToJson(xml, { id: TEST_ID, ...options });

/** One file's result from the validator's JSON report. */
export interface ValidatorResult {
  status?: string;
  steps?: {
    step?: string;
    status?: string;
    failed?: { rule: string; flag?: string }[];
    errors?: { code?: string }[];
  }[];
}

/**
 * The rules a validator result fails on, and anything that kept its rules
 * from running: a parse or XSD step that didn't pass, or a PINT or PINT A-NZ
 * step that was skipped or missing (the validator skips both when the XSD
 * step fails, and gives no steps when it isn't ready). So an empty list means
 * the document went through every rule and failed none. With `fatal`, only
 * the rules failed as fatal are listed: a warning doesn't fail a document.
 */
export function validatorFailures(
  result: ValidatorResult | undefined,
  { fatal = false }: { fatal?: boolean } = {},
): string[] {
  const steps = result?.steps ?? [];
  const out: string[] = [];
  for (const name of ["parse", "xsd"]) {
    const step = steps.find((s) => s.step === name);
    if (step?.status !== "pass")
      out.push(
        `${name}: ${step?.status ?? "missing"}${(step?.errors ?? []).map((e) => ` ${e.code}`).join("")}`,
      );
  }
  for (const name of ["pint", "pint-aunz"]) {
    const step = steps.find((s) => s.step === name);
    if (step?.status !== "pass" && step?.status !== "fail")
      out.push(`${name}: ${step?.status ?? "missing"}`);
  }
  const failed = steps.flatMap((s) => s.failed ?? []).filter((f) => !fatal || f.flag === "fatal");
  return [...out, ...failed.map((f) => f.rule)];
}

/**
 * How much longer `run` takes at `factor` times the size: the best of three
 * runs at each, after one to warm up. Linear work grows about `factor` times
 * and quadratic `factor`² times, whatever the machine's speed, so a test
 * holds the ratio under a few times `factor` rather than a wall time. The
 * smaller time is floored at a millisecond, so timer noise can't inflate it.
 */
export function growth(run: (n: number) => unknown, n: number, factor = 8): number {
  run(n);
  const small = bestMs(() => run(n));
  return bestMs(() => run(n * factor)) / Math.max(small, 1);
}

/**
 * The best of three runs, in milliseconds. Beside a growth check, a limit on
 * this at the large size, well above what it takes, fails a slowdown that
 * grows linearly but costs many times more, which a ratio can't see.
 */
export function bestMs(run: () => unknown): number {
  let least = Number.POSITIVE_INFINITY;
  for (let i = 0; i < 3; i++) {
    const start = performance.now();
    run();
    least = Math.min(least, performance.now() - start);
  }
  return least;
}
