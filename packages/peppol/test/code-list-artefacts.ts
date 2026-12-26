// Compares src/pint-code-lists.ts with the code lists the PINT A-NZ
// validation artefacts in artefacts/cache use, at each target, and gives only
// the differences: the list, the target and the codes one side has and the
// other lacks, never a list in full. Used by pint-code-lists.test.ts and
// scripts/check-pint-code-lists.ts.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type PintCodeLists, pintCodeLists } from "../src/pint-code-lists";
import type { Target } from "../src/targets";

const CACHE = new URL("../../../artefacts/cache/", import.meta.url).pathname;

/** The assertion each list is checked by: its codes are the first quoted list in its test. */
export const LIST_RULES: Readonly<Record<keyof PintCodeLists, string>> = {
  currency: "ibr-cl-04",
  country: "ibr-cl-14",
  allowanceReason: "ibr-cl-19",
  chargeReason: "ibr-cl-20",
  unit: "ibr-cl-23",
  paymentMeans: "ibr-cl-16",
  eas: "ibr-cl-25",
  icd: "ibr-cl-11",
};

export const TARGETS: readonly Target[] = ["pint-aunz@1.1.3", "pint-aunz@1.1.4"];

/** The codes the validator's rules use at a target, by list, from each document type's rules. */
export function artefactLists(target: Target): Record<keyof PintCodeLists, Set<string>>[] {
  return ["trn-invoice", "trn-creditnote"].map((kind) => {
    const file = join(CACHE, target, kind, "schematron/PINT-UBL-validation-preprocessed.sch");
    const text = readFileSync(file, "utf8");
    const out = {} as Record<keyof PintCodeLists, Set<string>>;
    for (const [list, rule] of Object.entries(LIST_RULES) as [keyof PintCodeLists, string][]) {
      const test = new RegExp(`<assert id="${rule}"[^>]*test="([^"]*)"`).exec(text)?.[1];
      const codes = test === undefined ? undefined : /contains\(\s*'([^']*)'/.exec(test)?.[1];
      out[list] = new Set((codes ?? "").split(/\s+/).filter((c) => c !== ""));
    }
    return out;
  });
}

export const haveArtefacts = () =>
  TARGETS.every((t) =>
    existsSync(join(CACHE, t, "trn-invoice/schematron/PINT-UBL-validation-preprocessed.sch")),
  );

/** Each difference, as a line: list, target, and the codes only one side has. */
export function differences(): string[] {
  const out: string[] = [];
  for (const target of TARGETS) {
    const ours = pintCodeLists(target);
    for (const theirs of artefactLists(target)) {
      for (const list of Object.keys(LIST_RULES) as (keyof PintCodeLists)[]) {
        const extra = [...ours[list]].filter((c) => !theirs[list].has(c));
        const lacking = [...theirs[list]].filter((c) => !ours[list].has(c));
        if (extra.length > 0 || lacking.length > 0)
          out.push(
            `${list} ${target}: not in the artefacts [${extra.join(" ")}]; missing [${lacking.join(" ")}]`,
          );
      }
    }
  }
  return [...new Set(out)];
}
