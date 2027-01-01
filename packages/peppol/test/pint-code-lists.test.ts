/**
 * The code lists in pint-code-lists.ts are written from the publishers'
 * lists. Where the PINT A-NZ artefacts are fetched, each must be exactly the
 * list the validator uses at each target.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { pintCodeLists } from "../src/pint-code-lists";
import { artefactLists, differences, haveArtefacts, TARGETS } from "./code-list-artefacts";
import { ARTEFACTS } from "./helpers";

describe("PINT A-NZ code lists", () => {
  test.if(haveArtefacts())("each list is the one the validator uses, at each target", () => {
    expect(differences()).toEqual([]);
  });

  test.if(haveArtefacts())(
    "ibr-cl-10 also takes SEPA, which toUbl writes as the seller's identifier",
    () => {
      for (const target of TARGETS) {
        const more = artefactLists(target)
          .filter((e) => e.list === "icd")
          .map((e) => [e.rule, [...e.more]]);
        expect([...new Map(more as [string, string[]][])]).toEqual([
          ["ibr-cl-10", ["SEPA"]],
          ["ibr-cl-11", []],
          ["ibr-cl-21", []],
          ["ibr-cl-26", []],
        ]);
        // Not on the ICD list itself, so a buyer's or a legal registration's fails.
        expect(pintCodeLists(target).icd.has("SEPA")).toBe(false);
      }
    },
  );

  test.if(haveArtefacts())(
    "the tax point date codes are aligned-ibrp-cl-02's and UNCL2005.gc's, at each target",
    () => {
      for (const target of TARGETS) {
        const ours = [...pintCodeLists(target).taxPoint].sort();
        expect(ours).toEqual(["3", "35", "432"]);
        // aligned-ibrp-cl-02 in both document types' rules.
        expect(
          artefactLists(target)
            .filter((e) => e.list === "taxPoint")
            .map((e) => [e.rule, [...e.codes].sort()]),
        ).toEqual([
          ["aligned-ibrp-cl-02", ours],
          ["aligned-ibrp-cl-02", ours],
        ]);
        // The genericode list the artefacts ship.
        for (const kind of ["trn-invoice", "trn-creditnote"]) {
          const gc = readFileSync(
            new URL(`pint-aunz@${target.slice(10)}/${kind}/codelist/UNCL2005.gc`, ARTEFACTS),
            "utf8",
          );
          const ids = [
            ...gc.matchAll(
              /<gc:Value ColumnRef="id">\s*<gc:SimpleValue>([^<]*)<\/gc:SimpleValue>/g,
            ),
          ].map((m) => m[1]);
          expect(ids.sort()).toEqual(ours);
        }
      }
    },
  );

  test("the lists that changed in 1.1.4", () => {
    const [a, b] = [pintCodeLists("pint-aunz@1.1.3"), pintCodeLists("pint-aunz@1.1.4")];
    expect([...b.eas].filter((c) => !a.eas.has(c))).toEqual(["9960"]);
    expect([...b.icd].filter((c) => !a.icd.has(c))).toEqual(["0249", "0250", "0251"]);
    expect(b.unit).toBe(a.unit);
    expect(b.taxPoint).toBe(a.taxPoint);
    // One currency list at both targets.
    expect(b.currency).toBe(a.currency);
    expect(a.currency.has("AUD") && a.country.has("NZ") && a.paymentMeans.has("Z01")).toBe(true);
  });
});
