/**
 * Kept fragments: the rules' reach is read in time that grows with the
 * fragment and its path, not faster.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { BookkeeDocument } from "../src/document";
import { type CoveredRule, reachingRules } from "../src/kept-fragments";
import { toUbl } from "../src/to-ubl";
import { parseXml } from "../src/xml/parse";
import { bestMs, growth, toJson, VECTORS } from "./helpers";

const NS =
  'xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2" ' +
  'xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2"';
const el = (name: string, inner: string) => `<${name} ${NS}>${inner}</${name}>`;
const TARGET = "pint-aunz@1.1.4" as const;
const vector = JSON.parse(
  readFileSync(new URL("converter/lines-and-items.json", VECTORS), "utf8"),
) as { document: BookkeeDocument };
const withKept = (unmapped: { path: string; xml: string }[]): BookkeeDocument => ({
  ...vector.document,
  ext: { "org.peppol": { unmapped } },
});

const scheme = (id: string) => `<cac:TaxScheme><cbc:ID>${id}</cbc:ID></cac:TaxScheme>`;
const category = (id: string) => `<cbc:ID>S</cbc:ID><cbc:Percent>10</cbc:Percent>${scheme(id)}`;
/** A whole third line of 5000.00, in the item category's scheme, with anything more after its net. */
const line = (id: string, more = "") =>
  el(
    "cac:InvoiceLine",
    `<cbc:ID>3</cbc:ID><cbc:InvoicedQuantity unitCode="EA">1</cbc:InvoicedQuantity><cbc:LineExtensionAmount currencyID="AUD">5000.00</cbc:LineExtensionAmount>${more}<cac:Item><cbc:Name>Kept</cbc:Name><cac:ClassifiedTaxCategory>${category(id)}</cac:ClassifiedTaxCategory></cac:Item><cac:Price><cbc:PriceAmount currencyID="AUD">5000.00</cbc:PriceAmount></cac:Price>`,
  );

describe("kept fragments: reads through any descendants", () => {
  const rule = (id: string, read: readonly string[]): CoveredRule => ({
    id,
    targets: [TARGET],
    context: [["ubl:Invoice"]],
    reads: [read],
  });
  const kept = { path: "/Invoice/cac:InvoiceLine[3]", xml: line("GST") };

  test("a read through // reaches a name below any of several elements, or any element below one", () => {
    expect(
      reachingRules(
        [
          rule("below several", ["cac:InvoiceLine", "*", "//", "cbc:PriceAmount"]),
          rule("any below", ["cac:InvoiceLine", "cac:Price", "//", "*{ends=Amount}"]),
          rule("nothing", ["cac:Delivery", "//", "cbc:PriceAmount"]),
          rule("nothing any", ["cac:Delivery", "//", "*"]),
        ],
        kept,
        TARGET,
      ),
    ).toEqual(["below several", "any below"]);
  });

  test("a context pattern of more than 30 steps is a RangeError", () => {
    const long: CoveredRule = { ...rule("long", ["cbc:ID"]), context: [Array(31).fill("*")] };
    expect(() => reachingRules([long], kept, TARGET)).toThrow(RangeError);
  });
});

describe("kept fragments: the rules' reach in time that grows with the input", () => {
  test("a path eight times as deep takes well under 32 times as long, not 64", () => {
    const note = el("cbc:Note", "Kept");
    const deep = new Map(
      [100, 800].map((n) => [
        n,
        withKept([{ path: `/Invoice${"/x".repeat(n)}/cbc:Note[1]`, xml: note }]),
      ]),
    );
    const result = toUbl(deep.get(800) as BookkeeDocument, { target: TARGET });
    expect(result.ok && result.report.warnings.map((w) => w.code)).toEqual([
      "W_UNMAPPED_NOT_PLACED",
    ]);
    // Matching each pattern up every node's ancestors took 64 times: 0.27 s, then 17 s.
    expect(
      growth((n) => toUbl(deep.get(n) as BookkeeDocument, { target: TARGET }), 100),
    ).toBeLessThan(32);
  }, 120_000);

  test("a received element of 16,000 children is read in time near its parse, and eight times 2,000 in under 32 times", () => {
    const written = toUbl(vector.document, { target: TARGET });
    if (!written.ok) throw new Error(JSON.stringify(written.refusals));
    const at = written.xml.indexOf("</cac:Item>");
    const wide = new Map(
      [2000, 16000].map((n) => {
        const groups = "<cac:ItemPropertyGroup><cbc:ID>G</cbc:ID></cac:ItemPropertyGroup>".repeat(
          n,
        );
        return [
          n,
          `${written.xml.slice(0, at)}<cac:AdditionalItemProperty><cbc:Name>N</cbc:Name><cbc:Value>V</cbc:Value>${groups}</cac:AdditionalItemProperty>${written.xml.slice(at)}`,
        ];
      }),
    );
    const big = wide.get(16000) as string;
    expect(big.length).toBeGreaterThan(1_000_000);
    expect(toJson(big).document.ext?.["org.peppol"]?.unmapped).toHaveLength(1);
    expect(growth((n) => toJson(wide.get(n) as string), 2000)).toBeLessThan(32);
    // Reading the rules' reach once a node, not once a node, rule and step: about
    // 20 times the parse, where it took 560 (12 s), which grows linearly too.
    expect(bestMs(() => toJson(big)) / bestMs(() => parseXml(big))).toBeLessThan(150);
  }, 120_000);
});
