/**
 * Kept fragments' paths hold whatever the caller gives: a line break, a
 * line or paragraph separator, or NUL anywhere in one is read like any
 * other character, never thrown on. A path that names no place is refused,
 * or warned of as not placed, as it is with a space there.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { BookkeeDocument } from "../src/document";
import { PeppolXmlError } from "../src/errors";
import { keptPath, keptUnchecked, secondStandardRate } from "../src/kept-fragments";
import { toUbl } from "../src/to-ubl";
import { HAVE_ARTEFACTS, toJson, VECTORS } from "./helpers";

const NS =
  'xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2" ' +
  'xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2"';
const TARGET = "pint-aunz@1.1.4" as const;
const vector = JSON.parse(
  readFileSync(new URL("converter/lines-and-items.json", VECTORS), "utf8"),
) as { document: BookkeeDocument };
const BREAKS = ["\n", "\r", "\u2028", "\u2029"];

/** What toUbl does with one fragment: written, refused (by rule and reason) or warned of. */
const outcome = (path: string, xml: string): string => {
  const result = toUbl(
    { ...vector.document, ext: { "org.peppol": { unmapped: [{ path, xml }] } } },
    { target: TARGET },
  );
  return result.ok
    ? `written ${result.report.warnings
        .filter((w) => w.pointer === "/ext/org.peppol/unmapped/0")
        .map((w) => w.code)
        .join(",")}`
    : `refused ${result.refusals.map((r) => `${r.rule}/${r.reason}`).join(",")}`;
};

/** A path kept beside a fragment of each kind: an attribute, an element, one deep in a line, one in its own namespace. */
const KEPT: readonly [string, string][] = [
  ["/Invoice/cbc:ID[1]/@schemeID", 'schemeID="x"'],
  ["/Invoice/cbc:Note[1]", `<cbc:Note ${NS}>Kept</cbc:Note>`],
  [
    "/Invoice/cac:InvoiceLine[1]/cac:Item[1]/cac:AdditionalItemProperty[1]",
    `<cac:AdditionalItemProperty ${NS}><cbc:Name>A</cbc:Name><cbc:Value>B</cbc:Value></cac:AdditionalItemProperty>`,
  ],
  ["/Invoice/Q{urn:example:a/b}x[2]", '<x xmlns="urn:example:a/b">Kept</x>'],
];

/** Each path with `c` put at each place in it, from before its first character to after its last. */
const everywhere = function* (c: string) {
  for (const [path, xml] of KEPT)
    for (let k = 0; k <= path.length; k++)
      yield {
        at: `${path.slice(0, k)}${c}${path.slice(k)}`,
        spaced: `${path.slice(0, k)} ${path.slice(k)}`,
        xml,
      };
};

describe("kept paths with a line break, separator or NUL in them", () => {
  test("a line break or separator anywhere in a path is read as a space there would be", () => {
    let read = 0;
    for (const c of BREAKS)
      for (const { at, spaced, xml } of everywhere(c)) {
        expect([JSON.stringify(at), outcome(at, xml)]).toEqual([
          JSON.stringify(at),
          outcome(spaced, xml),
        ]);
        read++;
      }
    expect(read).toBe(4 * KEPT.reduce((n, [path]) => n + path.length + 1, 0));
  });

  test("a line break in an attribute's parent step leaves it unplaced, as a space does: never thrown on", () => {
    for (const c of [...BREAKS, " "])
      expect(outcome(`/Invoice/cbc:ID[1]${c}/@schemeID`, 'schemeID="x"')).toBe(
        "written W_UNMAPPED_NOT_PLACED",
      );
    for (const c of BREAKS)
      expect(outcome(`/Invoice/cbc:Note[1]${c}`, `<cbc:Note ${NS}>Kept</cbc:Note>`)).toBe(
        "refused unmapped/invalid_value",
      );
  });

  test("NUL anywhere in a path is refused, as a character XML can't hold, or read as a space would be", () => {
    for (const { at, spaced, xml } of everywhere("\u0000")) {
      const got = outcome(at, xml);
      if (got === outcome(spaced, xml)) continue;
      expect(got.startsWith("refused ")).toBe(true);
      expect(got).toContain("xml-char/invalid_value");
    }
  });

  test("toJson keeps an element whose namespace holds one, and toUbl refuses it, neither throwing", () => {
    const written = toUbl(vector.document, { target: TARGET });
    if (!written.ok) throw new Error(JSON.stringify(written.refusals));
    const at = written.xml.indexOf("</cac:Item>");
    const uri = "urn:example:x";
    for (const [ref, c] of [
      ["&#10;", "\n"],
      ["&#13;", "\r"],
      ["&#x2028;", "\u2028"],
      ["&#x2029;", "\u2029"],
    ])
      for (let k = 0; k <= uri.length; k++) {
        const ns = uri.slice(0, k) + ref + uri.slice(k);
        const xml = `${written.xml.slice(0, at)}<z:e xmlns:z="${ns}">V</z:e>${written.xml.slice(at)}`;
        const read = toJson(xml, { target: TARGET });
        const kept = read.document.ext?.["org.peppol"]?.unmapped ?? [];
        expect(kept.map((f) => f.path)).toEqual([
          `/Invoice/cac:InvoiceLine[1]/cac:Item[1]/Q{${uri.slice(0, k)}${c}${uri.slice(k)}}e[1]`,
        ]);
        const again = toUbl(read.document, { target: TARGET });
        expect(again.ok ? [] : again.refusals.map((r) => r.rule)).toEqual(["unmapped"]);
      }
    // NUL is no character XML holds: the document isn't well-formed.
    const nul = `${written.xml.slice(0, at)}<z:e xmlns:z="urn:&#0;x">V</z:e>${written.xml.slice(at)}`;
    expect(() => toJson(nul, { target: TARGET })).toThrow(PeppolXmlError);
  });
});

const scheme = (id: string) => `<cac:TaxScheme><cbc:ID>${id}</cbc:ID></cac:TaxScheme>`;
const category = (id: string, percent = "10") =>
  `<cbc:ID>S</cbc:ID><cbc:Percent>${percent}</cbc:Percent>${scheme(id)}`;
const el = (name: string, inner: string) => `<${name} ${NS}>${inner}</${name}>`;
const rowOf = (id: string) =>
  `<cbc:TaxableAmount currencyID="AUD">0.00</cbc:TaxableAmount><cbc:TaxAmount currencyID="AUD">0.00</cbc:TaxAmount><cac:TaxCategory>${category(id)}</cac:TaxCategory>`;
const taxTotal = (id: string) =>
  el(
    "cac:TaxTotal",
    `<cbc:TaxAmount currencyID="AUD">0.00</cbc:TaxAmount><cac:TaxSubtotal>${rowOf(id)}</cac:TaxSubtotal>`,
  );

/** Kept at [1], each where toUbl reads its place: refused for its scheme, counted, or not placed. */
const AT_ONE: readonly [string, string][] = [
  [
    "/Invoice/cac:InvoiceLine[1]",
    el(
      "cac:InvoiceLine",
      `<cbc:ID>1</cbc:ID><cbc:InvoicedQuantity unitCode="EA">1</cbc:InvoicedQuantity><cbc:LineExtensionAmount currencyID="AUD">1.00</cbc:LineExtensionAmount><cac:Item><cbc:Name>K</cbc:Name><cac:ClassifiedTaxCategory>${category("VAT")}</cac:ClassifiedTaxCategory></cac:Item><cac:Price><cbc:PriceAmount currencyID="AUD">1.00</cbc:PriceAmount></cac:Price>`,
    ),
  ],
  [
    "/Invoice/cac:InvoiceLine[1]/cac:Item[1]/cac:ClassifiedTaxCategory[1]/cac:TaxScheme[1]",
    el("cac:TaxScheme", "<cbc:ID>VAT</cbc:ID>"),
  ],
  [
    "/Invoice/cac:InvoiceLine[1]/cac:Item[1]/cac:ClassifiedTaxCategory[1]",
    el("cac:ClassifiedTaxCategory", category("VAT")),
  ],
  ["/Invoice/cac:TaxTotal[1]", taxTotal("VAT")],
  ["/Invoice/cac:TaxTotal[1]/cac:TaxSubtotal[1]", el("cac:TaxSubtotal", rowOf("VAT"))],
  [
    "/Invoice/cac:AllowanceCharge[1]",
    el(
      "cac:AllowanceCharge",
      `<cbc:ChargeIndicator>false</cbc:ChargeIndicator><cbc:AllowanceChargeReason>R</cbc:AllowanceChargeReason><cbc:Amount currencyID="AUD">1.00</cbc:Amount><cac:TaxCategory>${category("VAT")}</cac:TaxCategory>`,
    ),
  ],
  [
    "/Invoice/cac:AllowanceCharge[1]/cac:TaxCategory[1]/cac:TaxScheme[1]",
    el("cac:TaxScheme", "<cbc:ID>VAT</cbc:ID>"),
  ],
  [
    "/Invoice/cac:AllowanceCharge[1]/cac:TaxCategory[1]",
    el("cac:TaxCategory", category("GST", "15")),
  ],
  // A line's tax total in another scheme, on a line given and on one that isn't.
  ["/Invoice/cac:InvoiceLine[1]/cac:TaxTotal[1]", taxTotal("WET")],
  ["/Invoice/cac:InvoiceLine[9]/cac:TaxTotal[1]", taxTotal("WET")],
  ["/Invoice/cbc:Note[1]", el("cbc:Note", "Kept")],
];

describe("kept paths with no index on their last step", () => {
  test("keptPath reads a last element step with no index as [1], and leaves the rest as given", () => {
    expect(keptPath("/Invoice/cac:TaxTotal")).toBe("/Invoice/cac:TaxTotal[1]");
    expect(keptPath("/Invoice/cac:TaxTotal[2]")).toBe("/Invoice/cac:TaxTotal[2]");
    expect(keptPath("/Invoice/cbc:ID/@schemeID")).toBe("/Invoice/cbc:ID/@schemeID");
    expect(keptPath("/Invoice/cac:InvoiceLine/cbc:Note")).toBe(
      "/Invoice/cac:InvoiceLine/cbc:Note[1]",
    );
  });

  test("each is checked, refused or left unplaced exactly as its [1] form is", () => {
    for (const [path, xml] of AT_ONE) {
      const bare = path.slice(0, -"[1]".length);
      expect([bare, outcome(bare, xml)]).toEqual([bare, outcome(path, xml)]);
      expect(keptUnchecked({ path: bare, xml }, TARGET)).toEqual(
        keptUnchecked({ path, xml }, TARGET),
      );
    }
    // Neither reads as kept unchecked a tax total in another scheme on a line not given.
    expect(outcome("/Invoice/cac:InvoiceLine[9]/cac:TaxTotal", taxTotal("WET"))).toBe(
      "written W_UNMAPPED_NOT_PLACED",
    );
  });

  test("a second category on a document allowance with no index is the one at [2] only when it says so", () => {
    const second = {
      path: "/Invoice/cac:AllowanceCharge[1]/cac:TaxCategory",
      xml: el("cac:TaxCategory", category("GST", "15")),
    };
    expect(secondStandardRate(second, () => "10")).toBe(
      secondStandardRate({ ...second, path: `${second.path}[1]` }, () => "10"),
    );
    expect(secondStandardRate({ ...second, path: `${second.path}[2]` }, () => "10")).toBe(0);
  });

  test.if(HAVE_ARTEFACTS)(
    "every official example's kept fragment at [1] leaves the same rules unchecked with no index",
    () => {
      let read = 0;
      for (const target of ["pint-aunz@1.1.3", "pint-aunz@1.1.4"] as const)
        for (const kind of ["trn-invoice", "trn-creditnote"]) {
          const dir = join(
            new URL("../../../", import.meta.url).pathname,
            "artefacts/cache",
            target,
            kind,
            "example",
          );
          for (const name of readdirSync(dir))
            for (const f of toJson(readFileSync(join(dir, name)), { target }).document.ext?.[
              "org.peppol"
            ]?.unmapped ?? []) {
              if (!f.path.endsWith("[1]")) continue;
              read++;
              expect(keptUnchecked({ ...f, path: f.path.slice(0, -3) }, target)).toEqual(
                keptUnchecked(f, target),
              );
            }
        }
      expect(read).toBeGreaterThan(100);
    },
  );
});
