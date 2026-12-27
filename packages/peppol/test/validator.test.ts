/**
 * The converter vectors' UBL against the Rust validator (crates/nexustech-peppol):
 * every ordinary output passes, and a validation-only output fails only
 * assertions its `ignorable` list covers.
 *
 * Runs when `target/release/peppol-validate` has been built
 * (`cargo build --release` at the repo root) and the artefacts are cached.
 *
 */
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BookkeeDocument } from "../src/document";
import { isIgnorableFailure, type ToUblOptions, type ToUblResult, toUbl } from "../src/to-ubl";
import { HAVE_ARTEFACTS, VECTORS, validatorFailures } from "./helpers";

// The validator runs on every vector at each target.
setDefaultTimeout(120_000);

const REPO = new URL("../../../", import.meta.url).pathname;
const VALIDATOR = join(REPO, "target/release/peppol-validate");
const READY = existsSync(VALIDATOR) && HAVE_ARTEFACTS;

if (!READY) {
  console.warn(
    "Validator check skipped: build it with `cargo build --release` at the repo root, and run `bun run artefacts`.",
  );
}

interface Failure {
  rule: string;
  location: string;
}

interface Report {
  file: string;
  result: { status: string; steps?: { step: string; status: string; failed?: Failure[] }[] };
}

describe.skipIf(!READY)("the Rust validator accepts the converter's UBL", () => {
  const dir = new URL("converter/", VECTORS);
  const outputs: { name: string; result: ToUblResult }[] = [];
  for (const file of readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort()) {
    const v = JSON.parse(readFileSync(new URL(file, dir), "utf8")) as {
      name: string;
      document: BookkeeDocument;
      options: ToUblOptions;
    };
    const result = toUbl(v.document, v.options);
    if (result.ok) outputs.push({ name: v.name, result });
  }

  for (const target of ["pint-aunz@1.1.3", "pint-aunz@1.1.4"]) {
    test(target, () => {
      const tmp = mkdtempSync(join(tmpdir(), "peppol-validate-"));
      try {
        const files = outputs.map(({ name, result }) => {
          const path = join(tmp, `${name}.xml`);
          writeFileSync(path, result.xml);
          return path;
        });
        const run = Bun.spawnSync([VALIDATOR, "--target", target, ...files], { cwd: REPO });
        const reports = JSON.parse(run.stdout.toString()) as Report[];
        expect(reports.length).toBe(outputs.length);
        const problems: string[] = [];
        reports.forEach((report, i) => {
          const { name, result } = outputs[i] as (typeof outputs)[number];
          const steps = report.result.steps ?? [];
          // Each file must have been checked through to the PINT A-NZ rules.
          if (!steps.some((s) => s.step === "pint-aunz"))
            problems.push(`${name}: not validated (${report.result.status})`);
          if (!result.validationOnly) {
            if (report.result.status !== "pass") problems.push(`${name}: ${JSON.stringify(steps)}`);
            return;
          }
          for (const step of steps) {
            if (step.status === "pass") continue;
            const failed = step.failed ?? [];
            if (failed.length === 0) problems.push(`${name}: step ${step.step} failed`);
            for (const f of failed) {
              if (!isIgnorableFailure(f, result.ignorable))
                problems.push(`${name}: ${f.rule} at ${f.location}`);
            }
          }
        });
        expect(problems).toEqual([]);
      } finally {
        rmSync(tmp, { recursive: true, force: true });
      }
    });
  }
});

describe.skipIf(!READY)("a kept attribute the library doesn't map", () => {
  test("is written escaped, and the validator passes it at each target", () => {
    const v = JSON.parse(readFileSync(new URL("converter/multi-rate.json", VECTORS), "utf8")) as {
      document: BookkeeDocument;
    };
    const path = "/Invoice/cbc:ID[1]/@schemeName";
    v.document.ext = {
      "org.peppol": { unmapped: [{ path, xml: "schemeName='a&amp;b&lt;c&quot;d'" }] },
    };
    const tmp = mkdtempSync(join(tmpdir(), "peppol-validate-"));
    try {
      for (const target of ["pint-aunz@1.1.3", "pint-aunz@1.1.4"] as const) {
        const result = toUbl(v.document, { target });
        if (!result.ok) throw new Error(JSON.stringify(result.refusals));
        expect(result.xml).toContain('<cbc:ID schemeName="a&amp;b&lt;c&quot;d">');
        const file = join(tmp, `${target}.xml`);
        writeFileSync(file, result.xml);
        const run = Bun.spawnSync([VALIDATOR, "--target", target, file], { cwd: REPO });
        const [report] = JSON.parse(run.stdout.toString()) as Report[];
        expect({ target, failures: validatorFailures(report?.result) }).toEqual({
          target,
          failures: [],
        });
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
