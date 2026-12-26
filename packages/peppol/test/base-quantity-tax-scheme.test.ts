/**
 * The base quantity as `{value, unit, unit_code}` on both sides, and toUbl's
 * refusal of a kept base quantity PINT can't hold (ibr-087).
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { BookkeeDocument, Line } from "../src/document";
import { toJson } from "../src/to-json";
import { type Refusal, type ToUblResult, toUbl } from "../src/to-ubl";
import { VECTORS } from "./helpers";

const TARGET = { target: "pint-aunz@1.1.4" } as const;

function document(name: string): BookkeeDocument {
  return structuredClone(
    JSON.parse(readFileSync(new URL(`converter/${name}.json`, VECTORS), "utf8")).document,
  );
}

const INVOICE = (toUbl(document("payment"), TARGET) as ToUblResult).xml;

function edit(xml: string, from: string | RegExp, to: string): string {
  const out = xml.replace(from, to);
  if (out === xml) throw new Error(`edit: ${String(from)} not found`);
  return out;
}

function refused(doc: BookkeeDocument): Refusal {
  const out = toUbl(doc, TARGET);
  if (out.ok) throw new Error("expected a refusal");
  return out;
}

const withBase = (base: string, unit = "EA") =>
  edit(
    edit(INVOICE, ">89.95</cbc:PriceAmount>", ">8995</cbc:PriceAmount>"),
    "</cbc:PriceAmount>",
    `</cbc:PriceAmount><cbc:BaseQuantity unitCode="${unit}">${base}</cbc:BaseQuantity>`,
  );

const BASE_100 = '<cbc:BaseQuantity unitCode="EA">100</cbc:BaseQuantity>';

describe("base quantity as {value, unit, unit_code}", () => {
  test("toJson writes it as an object and toUbl writes it back", () => {
    const { document: doc, report } = toJson(withBase("100"));
    expect(doc.lines?.[0]?.base_quantity).toEqual({ value: "100", unit: "each", unit_code: "EA" });
    expect(report.warnings).toEqual([]);
    const back = toUbl(doc, TARGET) as ToUblResult;
    expect(back.ok).toBe(true);
    expect(back.xml).toContain(BASE_100);
    expect(back.paths).toMatchObject({
      "/Invoice/cac:InvoiceLine[1]/cac:Price[1]/cbc:BaseQuantity[1]":
        "/lines/0/base_quantity/value",
    });
  });

  test("with no unit code, toUbl writes the line's and says it derived it", () => {
    const doc = toJson(withBase("100")).document;
    (doc.lines?.[0] as Line).base_quantity = { value: "100" };
    const out = toUbl(doc, TARGET) as ToUblResult;
    expect(out.xml).toContain(BASE_100);
    expect(out.report.derived).toContainEqual(
      expect.objectContaining({
        ibt: "ibt-150",
        value: "EA",
        pointer: "/lines/0/base_quantity/unit_code",
      }),
    );
  });

  test("the printed unit isn't written", () => {
    const doc = toJson(withBase("100")).document;
    (doc.lines?.[0] as Line).base_quantity = { value: "100", unit: "per hundred", unit_code: "EA" };
    const xml = (toUbl(doc, TARGET) as ToUblResult).xml;
    expect(xml).toContain(BASE_100);
    expect(xml).not.toContain("per hundred");
  });

  test("a unit code other than the line's: toJson warns at it, toUbl refuses (ibr-088)", () => {
    const { document: doc, report } = toJson(withBase("100", "KGM"));
    expect(report.warnings).toEqual([
      {
        code: "W_BASE_QUANTITY",
        rule: "ibr-088",
        detail: "[ibr-088] The base quantity's unit KGM is not the quantity's unit EA",
        pointer: "/lines/0/base_quantity/unit_code",
      },
    ]);
    expect(refused(doc).refusals).toContainEqual(
      expect.objectContaining({
        rule: "ibr-088",
        reason: "invalid_value",
        pointers: ["/lines/0/base_quantity/unit_code", "/lines/0/unit_code"],
      }),
    );
  });

  test("the 0.2 forms are refused: a decimal string, and base_unit_code", () => {
    const line = (change: (l: Record<string, unknown>) => void) => {
      const doc = toJson(withBase("100")).document;
      change(doc.lines?.[0] as unknown as Record<string, unknown>);
      return refused(doc).refusals.map((r) => [r.rule, r.reason, r.pointers]);
    };
    expect(line((l) => (l.base_quantity = "100"))).toEqual([
      ["ibg-30", "invalid_value", ["/lines/0/base_quantity"]],
    ]);
    expect(line((l) => (l.base_unit_code = "EA"))).toEqual([
      ["ibt-150", "invalid_value", ["/lines/0/base_unit_code"]],
    ]);
    // An object with no value is refused once, as missing.
    expect(line((l) => (l.base_quantity = { unit_code: "EA" }))).toEqual([
      ["ibt-149", "missing_term", ["/lines/0/base_quantity/value"]],
    ]);
  });

  test("a kept base quantity that fails ibr-087 is refused on the way back", () => {
    for (const base of ["0", "-1", "lots"]) {
      const { document: doc } = toJson(withBase(base));
      expect(doc.lines?.[0]).not.toHaveProperty("base_quantity");
      expect(refused(doc).refusals).toContainEqual({
        rule: "ibr-087",
        reason: "invalid_value",
        kind: "structural",
        pointers: ["/lines/0", "/ext/org.peppol/unmapped/0"],
        message: `Line 1's kept base quantity (ibt-149) is "${base}"; it must be a decimal above zero`,
      });
    }
    // On a credit note line too.
    const creditXml = (toUbl(document("credit-note-two-references"), TARGET) as ToUblResult).xml;
    const credit = toJson(
      edit(
        creditXml,
        "</cbc:PriceAmount>",
        '</cbc:PriceAmount><cbc:BaseQuantity unitCode="EA">0</cbc:BaseQuantity>',
      ),
    ).document;
    expect(credit.ext?.["org.peppol"]?.unmapped?.[0]?.path).toBe(
      "/CreditNote/cac:CreditNoteLine[1]/cac:Price[1]/cbc:BaseQuantity[1]",
    );
    expect(refused(credit).refusals).toContainEqual(
      expect.objectContaining({
        rule: "ibr-087",
        pointers: ["/lines/0", "/ext/org.peppol/unmapped/0"],
      }),
    );
  });

  test("a kept fragment that isn't a base quantity, or holds a valid one, isn't refused for it", () => {
    const doc = toJson(withBase("100")).document;
    doc.ext = {
      "org.peppol": {
        unmapped: [
          {
            path: "/Invoice/cac:InvoiceLine[1]/cac:Price[1]/cbc:BaseQuantity[1]",
            xml: '<cbc:BaseQuantity xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2" unitCode="EA">100</cbc:BaseQuantity>',
          },
          { path: "/Invoice/cbc:Note[9]", xml: "not xml <" },
        ],
      },
    };
    const line = doc.lines?.[0] as Line;
    line.base_quantity = undefined;
    line.unit_price = "89.95";
    const out = toUbl(doc, TARGET);
    if (!out.ok) throw new Error(JSON.stringify(out.refusals));
    expect(out.report.warnings.map((w) => w.code)).toEqual(["W_UNMAPPED_NOT_PLACED"]);
  });
});
