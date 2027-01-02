/**
 * Two kept ext:UBLExtensions at the root (issue #65): the UBL 2.1 schema
 * allows one (`ext:UBLExtensions?` in InvoiceType and CreditNoteType), so a
 * second fails the validator's schema step. toUbl counted a kept element
 * beside its siblings only in the cac and cbc namespaces, and wrote both; it
 * now counts one in the extension namespace too, and refuses each under
 * `unmapped` with the schema's reason, as it does two kept issue times. One
 * is still written. Where the validator and the artefacts are at hand, each
 * source and output is validated at both targets.
 */
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { toUbl } from "../src/to-ubl";
import {
  HAVE_ARTEFACTS,
  toJson,
  type ValidatorResult,
  VECTORS,
  validatorFailures,
} from "./helpers";

setDefaultTimeout(60_000);

const REPO = new URL("../../../", import.meta.url).pathname;
const VALIDATOR = join(REPO, "target/release/peppol-validate");
const READY = existsSync(VALIDATOR) && HAVE_ARTEFACTS;
const TARGETS = ["pint-aunz@1.1.3", "pint-aunz@1.1.4"] as const;

/** What keeps the XML from passing every step at the target: empty for a pass. */
function failures(xml: string, target: string): string[] {
  const tmp = mkdtempSync(join(tmpdir(), "peppol-ext-"));
  try {
    const file = join(tmp, "case.xml");
    writeFileSync(file, xml);
    const run = Bun.spawnSync([
      VALIDATOR,
      "--artefacts",
      join(REPO, "artefacts/cache"),
      "--target",
      target,
      file,
    ]);
    const [report] = JSON.parse(run.stdout.toString()) as { result: ValidatorResult }[];
    return validatorFailures(report?.result, { fatal: true });
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

const out = (name: string) => readFileSync(new URL(`converter/out/${name}.xml`, VECTORS), "utf8");
const once = (xml: string, from: string, to: string) => {
  if (!xml.includes(from)) throw new Error(`no ${from.slice(0, 40)}`);
  return xml.replace(from, to);
};

const EXT = "urn:oasis:names:specification:ubl:schema:xsd:CommonExtensionComponents-2";
const CUSTOMIZATION = "<cbc:CustomizationID>";

/**
 * An extension wrapper holding one synthetic memo, its extension elements
 * under this prefix bound to the extension namespace ("" for the default
 * namespace).
 */
const wrapper = (memo: string, prefix = "ext") => {
  const q = (local: string) => (prefix === "" ? local : `${prefix}:${local}`);
  const bind = prefix === "" ? `xmlns="${EXT}"` : `xmlns:${prefix}="${EXT}"`;
  return (
    `<${q("UBLExtensions")} ${bind}><${q("UBLExtension")}><${q("ExtensionContent")}>` +
    `<x:Memo xmlns:x="urn:example:memo">${memo}</x:Memo>` +
    `</${q("ExtensionContent")}></${q("UBLExtension")}></${q("UBLExtensions")}>`
  );
};

/** The extension namespace as ext:, as the default namespace, and under another prefix. */
const PREFIXES = ["ext", "", "e"] as const;

/** The wrapper as toJson keeps it. */
const kept = (memo: string) =>
  `<ext:UBLExtensions xmlns:ext="${EXT}" xmlns:ns1="urn:example:memo"><ext:UBLExtension><ext:ExtensionContent>` +
  `<ns1:Memo>${memo}</ns1:Memo></ext:ExtensionContent></ext:UBLExtension></ext:UBLExtensions>`;

/** An invoice and a credit note, each with these wrappers at the start of its root. */
const SOURCES = (wrappers: string) =>
  [
    ["Invoice", once(out("payment"), CUSTOMIZATION, `${wrappers}${CUSTOMIZATION}`)],
    [
      "CreditNote",
      once(out("credit-note-two-references"), CUSTOMIZATION, `${wrappers}${CUSTOMIZATION}`),
    ],
  ] as const;

/** Two wrappers, in an invoice and a credit note, under each spelling of the namespace. */
const TWO = PREFIXES.flatMap((prefix) =>
  SOURCES(wrapper("Synthetic memo A", prefix) + wrapper("Synthetic memo B", prefix)),
);
const ONE = SOURCES(wrapper("Synthetic memo A"));

describe("kept ext:UBLExtensions at the root (#65)", () => {
  test("two are refused under unmapped, each at its fragment, with the schema's reason; toJson keeps both, with no warning", () => {
    // Each spelling is in the sources as written: ext:, the default namespace, and e:.
    expect(
      TWO.map(([root, xml]) => [root, /<(?:(\w+):)?UBLExtensions xmlns(?::\w+)?="/.exec(xml)?.[1]]),
    ).toEqual([
      ["Invoice", "ext"],
      ["CreditNote", "ext"],
      ["Invoice", undefined],
      ["CreditNote", undefined],
      ["Invoice", "e"],
      ["CreditNote", "e"],
    ]);
    for (const [root, xml] of TWO) {
      for (const target of TARGETS) {
        const read = toJson(xml, { target });
        expect(read.document.ext?.["org.peppol"]?.unmapped).toEqual([
          { path: `/${root}/ext:UBLExtensions[1]`, xml: kept("Synthetic memo A") },
          { path: `/${root}/ext:UBLExtensions[2]`, xml: kept("Synthetic memo B") },
        ]);
        // Each fragment alone is one the schema allows; the count needs the written document.
        expect(read.report.warnings).toEqual([]);
        const written = toUbl(read.document, { target });
        expect(
          written.ok
            ? []
            : written.refusals.map((r) => [r.rule, r.reason, r.kind, r.pointers, r.message]),
        ).toEqual(
          [1, 2].map((n) => [
            "unmapped",
            "invalid_value",
            "structural",
            [`/ext/org.peppol/unmapped/${n - 1}`],
            `The kept fragment at /${root}/ext:UBLExtensions[${n}] isn't what the UBL 2.1 schema allows where it is written: ext:UBLExtensions: at most 1 in ${root}Type`,
          ]),
        );
      }
    }
  });

  test("one is written as kept, and stable on a second pass", () => {
    for (const [root, xml] of ONE) {
      for (const target of TARGETS) {
        const read = toJson(xml, { target });
        expect(read.document.ext?.["org.peppol"]?.unmapped).toEqual([
          { path: `/${root}/ext:UBLExtensions[1]`, xml: kept("Synthetic memo A") },
        ]);
        expect(read.report.warnings).toEqual([]);
        const written = toUbl(read.document, { target });
        if (!written.ok) throw new Error(JSON.stringify(written.refusals));
        expect(written.xml.split("<ext:UBLExtensions>").length).toBe(2);
        expect(written.xml).toContain("<ns1:Memo>Synthetic memo A</ns1:Memo>");
        const again = toUbl(toJson(written.xml, { target }).document, { target });
        expect(again.ok ? again.xml : again.refusals).toBe(written.xml);
      }
    }
  });
});

describe.skipIf(!READY)("the validator on kept root ext:UBLExtensions (#65)", () => {
  test("two fail the schema step at both targets", () => {
    for (const [, xml] of TWO) {
      for (const target of TARGETS) {
        // The schema step fails, so no schematron runs.
        expect(failures(xml, target)).toEqual([
          "xsd: fail cvc-complex-type.2.4",
          "pint: skipped",
          "pint-aunz: skipped",
        ]);
      }
    }
  });

  test("one passes at both targets, source and output", () => {
    for (const [, xml] of ONE) {
      for (const target of TARGETS) {
        expect(failures(xml, target)).toEqual([]);
        const written = toUbl(toJson(xml, { target }).document, { target });
        if (!written.ok) throw new Error(JSON.stringify(written.refusals));
        expect(failures(written.xml, target)).toEqual([]);
      }
    }
  });
});
