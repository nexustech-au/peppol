/**
 * The `ignorable` list toUbl returns in validation-only mode, handed to the
 * Rust validator with `--ignore`: each validation-only output then passes
 * outright, with no filtering afterwards, and an ordinary output is unchanged.
 *
 * Runs when `peppol-validate` has been built (`cargo build --release`; the
 * binary is looked for under $CARGO_TARGET_DIR, else the repo's target/) and
 * the artefacts are cached.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BookkeeDocument } from "../src/document";
import { type ToUblOptions, type ToUblResult, toUbl } from "../src/to-ubl";
import { HAVE_ARTEFACTS, VECTORS } from "./helpers";

const REPO = new URL("../../../", import.meta.url).pathname;
const VALIDATOR = join(
  process.env.CARGO_TARGET_DIR ?? join(REPO, "target"),
  "release/peppol-validate",
);
const READY = existsSync(VALIDATOR) && HAVE_ARTEFACTS;

if (!READY) {
  console.warn(
    "Validator --ignore check skipped: build it with `cargo build --release`, and run `bun run artefacts`.",
  );
}

interface Report {
  file: string;
  result: {
    status: string;
    steps: { step: string; status: string; failed?: { flag: string }[]; ignored?: unknown[] }[];
  };
}

function outputs(): { name: string; result: ToUblResult & { ok: true } }[] {
  const dir = new URL("converter/", VECTORS);
  const out: { name: string; result: ToUblResult & { ok: true } }[] = [];
  for (const file of readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort()) {
    const v = JSON.parse(readFileSync(new URL(file, dir), "utf8")) as {
      name: string;
      document: BookkeeDocument;
      options: ToUblOptions;
    };
    const result = toUbl(v.document, v.options);
    if (result.ok) out.push({ name: v.name, result });
  }
  return out;
}

function validate(target: string, xml: string, ignore?: unknown): { code: number; report: Report } {
  const tmp = mkdtempSync(join(tmpdir(), "peppol-ignore-"));
  try {
    const file = join(tmp, "doc.xml");
    writeFileSync(file, xml);
    const args = [VALIDATOR, "--artefacts", join(REPO, "artefacts/cache"), "--target", target];
    if (ignore !== undefined) {
      const list = join(tmp, "ignore.json");
      writeFileSync(list, JSON.stringify(ignore));
      args.push("--ignore", list);
    }
    const run = Bun.spawnSync([...args, file]);
    const stdout = run.stdout.toString();
    const reports = (stdout === "" ? [] : JSON.parse(stdout)) as Report[];
    return { code: run.exitCode, report: reports[0] as Report };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

const fatal = (report: Report) =>
  report.result.steps.flatMap((s) => (s.failed ?? []).filter((f) => f.flag !== "warning"));
const ignoredCount = (report: Report) =>
  report.result.steps.reduce((n, s) => n + (s.ignored?.length ?? 0), 0);

describe.skipIf(!READY)("peppol-validate --ignore takes toUbl's ignorable list", () => {
  const all = outputs();
  const validationOnly = all.filter((o) => o.result.validationOnly);
  const ordinary = all.filter((o) => !o.result.validationOnly);

  test("the vectors include validation-only and ordinary outputs", () => {
    expect(validationOnly.length).toBeGreaterThan(0);
    expect(ordinary.length).toBeGreaterThan(0);
  });

  for (const target of ["pint-aunz@1.1.3", "pint-aunz@1.1.4"]) {
    test(`${target}: a validation-only output passes with its own list`, () => {
      const problems: string[] = [];
      for (const { name, result } of validationOnly) {
        const without = validate(target, result.xml);
        const withList = validate(target, result.xml, result.ignorable);
        if (withList.code !== 0 || withList.report.result.status !== "pass")
          problems.push(`${name}: ${JSON.stringify(withList.report.result.steps)}`);
        // Whatever failed without the list is now listed as ignored instead.
        if (ignoredCount(withList.report) < fatal(without.report).length)
          problems.push(`${name}: ignored fewer failures than failed`);
        if (fatal(withList.report).length !== 0) problems.push(`${name}: still has fatal failures`);
      }
      expect(problems).toEqual([]);
    });

    test(`${target}: an ordinary output is unchanged by an empty list`, () => {
      for (const { result } of ordinary.slice(0, 3)) {
        const { code, report } = validate(target, result.xml, []);
        expect(code).toBe(0);
        expect(report.result.status).toBe("pass");
        expect(ignoredCount(report)).toBe(0);
      }
    });
  }

  test("a validation-only output still fails when the list is not given", () => {
    const failing = validationOnly.filter(
      ({ result }) => validate("pint-aunz@1.1.4", result.xml).report.result.status === "fail",
    );
    expect(failing.length).toBeGreaterThan(0);
  });

  test("a list that isn't the expected shape is a usage error", () => {
    const sample = (validationOnly[0] as (typeof validationOnly)[number]).result.xml;
    expect(validate("pint-aunz@1.1.4", sample, [{ rule: "ibr-081", locaton: "/x" }]).code).toBe(2);
    expect(validate("pint-aunz@1.1.4", sample, { rule: "ibr-081" }).code).toBe(2);
  });
});
