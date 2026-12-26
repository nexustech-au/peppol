/**
 * The code lists in pint-code-lists.ts are written from the publishers'
 * lists. Where the PINT A-NZ artefacts are fetched, each must be exactly the
 * list the validator uses at each target.
 */
import { describe, expect, test } from "bun:test";
import { pintCodeLists } from "../src/pint-code-lists";
import { differences, haveArtefacts } from "./code-list-artefacts";

describe("PINT A-NZ code lists", () => {
  test.if(haveArtefacts())("each list is the one the validator uses, at each target", () => {
    expect(differences()).toEqual([]);
  });

  test("the lists that changed in 1.1.4", () => {
    const [a, b] = [pintCodeLists("pint-aunz@1.1.3"), pintCodeLists("pint-aunz@1.1.4")];
    expect([...b.eas].filter((c) => !a.eas.has(c))).toEqual(["9960"]);
    expect([...b.icd].filter((c) => !a.icd.has(c))).toEqual(["0249", "0250", "0251"]);
    expect(b.unit).toBe(a.unit);
    expect(a.currency.has("AUD") && a.country.has("NZ") && a.paymentMeans.has("Z01")).toBe(true);
  });
});
