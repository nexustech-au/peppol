/**
 * toJson is tolerant: on well-formed XML it reads what it can and warns,
 * and throws nothing but a PeppolXmlError. Swept over every converter
 * vector's UBL with each line's children, its item's and price's, and each
 * tax breakdown row's, stripped or emptied one at a time, and each line
 * emptied whole.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { PeppolXmlError } from "../src/errors";
import { TARGETS } from "../src/targets";
import { parseXml } from "../src/xml/parse";
import { NS, type XmlElement } from "../src/xml/tree";
import { writeXml } from "../src/xml/write";
import { toJson, VECTORS } from "./helpers";

const OUT = new URL("converter/out/", VECTORS);

const elements = (el: XmlElement): XmlElement[] =>
  el.children.filter((c): c is XmlElement => c.kind === "element");
const named = (el: XmlElement, ns: string, local: string) =>
  elements(el).filter((c) => c.ns === ns && c.local === local);

/** The elements whose children are stripped or emptied: each line, its item and price, and each tax row. */
function parents(root: XmlElement): XmlElement[] {
  const lines = [...named(root, NS.cac, "InvoiceLine"), ...named(root, NS.cac, "CreditNoteLine")];
  const below = lines.flatMap((line) => [
    ...named(line, NS.cac, "Item"),
    ...named(line, NS.cac, "Price"),
  ]);
  const rows = named(root, NS.cac, "TaxTotal").flatMap((tt) => named(tt, NS.cac, "TaxSubtotal"));
  return [...lines, ...below, ...rows];
}

/** Each variant of the document: a child of one parent stripped or emptied, or a line emptied whole. */
function* variants(xml: string): Generator<[string, string]> {
  const count = parents(parseXml(xml)).length;
  for (let p = 0; p < count; p++) {
    const children = elements(parents(parseXml(xml))[p] as XmlElement).length;
    for (let c = 0; c < children; c++) {
      for (const how of ["stripped", "emptied"] as const) {
        const root = parseXml(xml);
        const parent = parents(root)[p] as XmlElement;
        const child = elements(parent)[c] as XmlElement;
        if (how === "stripped") parent.children = parent.children.filter((n) => n !== child);
        else child.children = [];
        yield [`${parent.local} ${p}: ${child.local} ${how}`, writeXml(root, { indent: null })];
      }
    }
    const root = parseXml(xml);
    const parent = parents(root)[p] as XmlElement;
    if (parent.local.endsWith("Line")) {
      parent.children = [];
      yield [`${parent.local} ${p} emptied`, writeXml(root, { indent: null })];
    }
  }
}

describe("toJson throws nothing but a PeppolXmlError", () => {
  for (const file of readdirSync(OUT).filter((f) => f.endsWith(".xml"))) {
    test(file, () => {
      const xml = readFileSync(new URL(file, OUT), "utf8");
      const thrown: string[] = [];
      let n = 0;
      for (const [what, variant] of variants(xml)) {
        for (const target of TARGETS) {
          n++;
          try {
            toJson(variant, { target });
          } catch (error) {
            if (!(error instanceof PeppolXmlError)) thrown.push(`${what} at ${target}: ${error}`);
          }
        }
      }
      expect(n).toBeGreaterThan(0);
      expect(thrown).toEqual([]);
    });
  }
});
