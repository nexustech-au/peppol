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

/**
 * The assertions each list is checked by: its codes are the first quoted list
 * in each one's test (or, for the media types, each code it compares
 * @mimeCode with), and every one of them must hold the same codes.
 */
export const LIST_RULES: Readonly<Record<keyof PintCodeLists, readonly string[]>> = {
  currency: ["ibr-cl-03", "ibr-cl-04", "ibr-cl-05"],
  country: ["ibr-cl-14", "ibr-cl-15"],
  allowanceReason: ["ibr-cl-19"],
  chargeReason: ["ibr-cl-20"],
  unit: ["ibr-cl-23"],
  paymentMeans: ["ibr-cl-16"],
  itemClassification: ["ibr-cl-13"],
  documentReference: ["ibr-cl-07"],
  taxPoint: ["aligned-ibrp-cl-02"],
  // ibr-cl-24 also allows application/xml; PINT A-NZ's own rule doesn't.
  mime: ["aligned-ibrp-cl-04"],
  eas: ["ibr-cl-25"],
  icd: ["ibr-cl-10", "ibr-cl-11", "ibr-cl-21", "ibr-cl-26"],
};

export const TARGETS: readonly Target[] = ["pint-aunz@1.1.3", "pint-aunz@1.1.4"];

/**
 * The codes the validator's rules use at a target: one entry for each document
 * type and rule, with the list it checks.
 */
export function artefactLists(
  target: Target,
): { list: keyof PintCodeLists; rule: string; codes: Set<string>; more: Set<string> }[] {
  return ["trn-invoice", "trn-creditnote"].flatMap((kind) => {
    // The jurisdiction's rules narrow the media types to PINT A-NZ's.
    const text = ["PINT-UBL-validation-preprocessed.sch", "PINT-jurisdiction-aligned-rules.sch"]
      .map((f) => readFileSync(join(CACHE, target, kind, "schematron", f), "utf8"))
      .join("\n");
    return (Object.entries(LIST_RULES) as [keyof PintCodeLists, readonly string[]][]).flatMap(
      ([list, rules]) =>
        rules.map((rule) => {
          const test = new RegExp(`<assert id="${rule}"[^>]*test="([^"]*)"`).exec(text)?.[1];
          // Each code list the test names: the first is the list; any other is
          // a code it also takes somewhere (SEPA, in ibr-cl-10).
          const lists = [...(test ?? "").matchAll(/contains\(\s*'([^']*)'/g)].map((m) =>
            (m[1] as string).split(/\s+/).filter((c) => c !== ""),
          );
          const codes = lists[0]?.join(" ");
          const each = [...(test ?? "").matchAll(/@mimeCode = '([^']*)'/g)].map(
            (m) => m[1] as string,
          );
          return {
            list,
            rule,
            codes: new Set(codes === undefined ? each : codes.split(/\s+/).filter((c) => c !== "")),
            more: new Set(lists.slice(1).flat()),
          };
        }),
    );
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
    for (const { list, rule, codes } of artefactLists(target)) {
      const extra = [...ours[list]].filter((c) => !codes.has(c));
      const lacking = [...codes].filter((c) => !ours[list].has(c));
      if (extra.length > 0 || lacking.length > 0)
        out.push(
          `${list} ${target} (${rule}): not in the artefacts [${extra.join(" ")}]; missing [${lacking.join(" ")}]`,
        );
    }
  }
  return [...new Set(out)];
}
