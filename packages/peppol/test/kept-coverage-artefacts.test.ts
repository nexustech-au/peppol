/**
 * Every fatal PINT A-NZ rule, at each target, must be one whose reach on a
 * kept fragment is known: published or observed (kept-fragments.ts). A rule a
 * later release adds, and nothing reaches, would otherwise let a kept
 * fragment that fails it be written unchecked. Where the artefacts are
 * fetched, this reads rule ids alone from them, at each target.
 */

import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { coveredRuleIds } from "../src/kept-fragments";
import type { Target } from "../src/targets";

const CACHE = new URL("../../../artefacts/cache/", import.meta.url).pathname;
const TARGETS: readonly Target[] = ["pint-aunz@1.1.3", "pint-aunz@1.1.4"];
const KINDS = ["trn-invoice", "trn-creditnote"];
const FILES = ["PINT-UBL-validation-preprocessed.sch", "PINT-jurisdiction-aligned-rules.sch"];

const files = (target: Target) =>
  KINDS.flatMap((kind) => FILES.map((f) => join(CACHE, target, kind, "schematron", f)));
const HAVE = TARGETS.every((t) => files(t).every((f) => existsSync(f)));

/** The ids of the fatal assertions at a target, for either document type. */
function fatalIds(target: Target): string[] {
  const ids = new Set<string>();
  for (const file of files(target))
    for (const m of readFileSync(file, "utf8").matchAll(/<assert\b([^>]*)>/g)) {
      const attrs = m[1] as string;
      const id = /\bid="([^"]+)"/.exec(attrs)?.[1];
      if (id !== undefined && /\bflag="fatal"/.test(attrs)) ids.add(id);
    }
  return [...ids].sort();
}

describe("the rules a kept fragment is tested by", () => {
  for (const target of TARGETS)
    test.if(HAVE)(`each fatal rule's reach is known, and no other's, at ${target}`, () => {
      const fatal = fatalIds(target);
      const covered = coveredRuleIds(target);
      expect(fatal.length).toBeGreaterThan(200);
      expect({ target, unknown: fatal.filter((id) => !covered.has(id)) }).toEqual({
        target,
        unknown: [],
      });
      expect({ target, gone: [...covered].filter((id) => !fatal.includes(id)).sort() }).toEqual({
        target,
        gone: [],
      });
    });
});
