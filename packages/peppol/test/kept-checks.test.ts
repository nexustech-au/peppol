/**
 * keptChecks: the rules PINT A-NZ tests on kept fragments of the kinds the
 * library writes, read on the written document, at each target.
 */
import { describe, expect, test } from "bun:test";
import { type KeptFinding, keptChecks } from "../src/kept-checks";
import { keptEvaluated, keptPlace } from "../src/kept-rules";
import { TARGETS } from "../src/targets";
import { parseXml } from "../src/xml/parse";
import type { XmlElement } from "../src/xml/tree";
import { CASES } from "./kept-checks-cases";

/** The element at a path such as /Invoice/cac:TaxTotal[2], and its parent. */
function at(root: XmlElement, path: string): { el: XmlElement; parent: XmlElement } {
  let parent = root;
  let el = root;
  for (const step of path.split("/").slice(2)) {
    const [, local, n] = /^\w+:(\w+)(?:\[(\d+)\])?$/.exec(step) as RegExpExecArray;
    const found = el.children.filter(
      (c): c is XmlElement => c.kind === "element" && c.local === local,
    )[Number(n ?? 1) - 1];
    if (found === undefined) throw new Error(`no ${step} in ${path}`);
    parent = el;
    el = found;
  }
  return { el, parent };
}

function rules(xml: string, kept: string[], target: (typeof TARGETS)[number]): string[] {
  const root = parseXml(xml);
  const placed = kept.map((path, index) => ({ index, path, ...at(root, path) }));
  return [...new Set(keptChecks(root, placed, target).map((f: KeptFinding) => f.rule))].sort();
}

describe("kept fragments are checked as PINT A-NZ tests them", () => {
  for (const kase of CASES)
    for (const target of TARGETS)
      test(`${kase.name} (${target})`, () => {
        expect(rules(kase.xml, kase.kept, target)).toEqual([...kase.expect[target]].sort());
      });

  test("each finding points at the kept fragments it is on", () => {
    const kase = CASES.find((k) => k.name === "two payees (the schema refuses it)");
    const root = parseXml(kase?.xml ?? "");
    const placed = (kase?.kept ?? []).map((path, index) => ({ index, path, ...at(root, path) }));
    expect(keptChecks(root, placed, "pint-aunz@1.1.3").map((f) => f.pointers)).toEqual([
      ["/ext/org.peppol/unmapped/0", "/ext/org.peppol/unmapped/1"],
    ]);
  });
});

describe("the rules evaluated on a kept fragment, by where it is placed", () => {
  test("each place is the fragment's own path, at the root its line is", () => {
    expect(keptPlace("/Invoice/cac:TaxTotal[2]")).toBe("tax-total");
    expect(keptPlace("/CreditNote/cac:CreditNoteLine[1]/cac:Price[1]/cac:AllowanceCharge[1]")).toBe(
      "price-discount",
    );
    expect(keptPlace("/CreditNote/cac:InvoiceLine[1]/cac:DocumentReference[1]")).toBeUndefined();
    expect(keptPlace("/Invoice/cac:PayeeParty[1]/cac:PartyName[1]")).toBeUndefined();
  });

  test("a place's rules, and those evaluated everywhere", () => {
    expect(keptEvaluated("/Invoice/cac:PayeeParty[1]").has("ibr-017")).toBe(true);
    expect(keptEvaluated("/Invoice/cac:Note[1]").has("ibr-017")).toBe(false);
    expect(keptEvaluated("/Invoice/cac:Note[1]").has("ibr-079")).toBe(true);
  });
});
