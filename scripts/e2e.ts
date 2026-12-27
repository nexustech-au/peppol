// End to end: the converter's output goes through the validator.
//   bun run e2e
// Builds the package and the validator first (see package.json). Needs the
// artefacts (`bun run artefacts`). Writes to the git-ignored e2e-out/.
// 1. every converter vector: Bookkee JSON -> UBL -> validator, on 1.1.3 and 1.1.4;
//    a validation-only one also goes through `--ignore` with toUbl's own `ignorable` list;
// 2. every official example: UBL -> JSON -> UBL -> validator;
// 3. a malformed `--ignore` list is a usage error.
// For a release check, run it against the packed npm package and a crate
// built from `cargo package` outside the workspace (no [patch]).
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isIgnorableFailure, toJson, toUbl } from "@nexustech/au-einvoice";

const repo = new URL("..", import.meta.url).pathname;
const bin = process.argv[2] ?? join(repo, "target/release/peppol-validate");
const out = join(repo, "e2e-out");
mkdirSync(out, { recursive: true });
const validate = (target: string, files: string[]) => {
  const run = Bun.spawnSync([
    bin,
    "--artefacts",
    join(repo, "artefacts/cache"),
    "--target",
    target,
    ...files,
  ]);
  return JSON.parse(run.stdout.toString()) as { file: string; result: any }[];
};
interface IgnoringReport {
  file: string;
  result: {
    status: string;
    steps: { failed?: { rule: string; flag: string }[]; ignored?: unknown[] }[];
  };
}
/** Run the validator with `--ignore <list as JSON>`: the exit code and the reports. */
const validateIgnoring = (target: string, file: string, ignore: unknown) => {
  const list = `${file}.ignore.json`;
  writeFileSync(list, JSON.stringify(ignore));
  const run = Bun.spawnSync([
    bin,
    "--artefacts",
    join(repo, "artefacts/cache"),
    "--target",
    target,
    "--ignore",
    list,
    file,
  ]);
  const stdout = run.stdout.toString();
  return {
    code: run.exitCode,
    reports: (stdout === "" ? [] : JSON.parse(stdout)) as IgnoringReport[],
  };
};
const failures = (r: any) =>
  r.steps.flatMap((s: any) => s.failed ?? []).filter((f: any) => f.flag === "fatal");
let problems = 0;
const tally: Record<string, number> = {};
const note = (k: string) => (tally[k] = (tally[k] ?? 0) + 1);
let validationOnlyFile: string | undefined;

// 1. Bookkee JSON -> UBL -> validator, for every converter vector.
const dir = join(repo, "vectors/converter");
for (const name of readdirSync(dir).filter((f) => f.endsWith(".json"))) {
  const v = JSON.parse(readFileSync(join(dir, name), "utf8"));
  const res: any = toUbl(v.document, v.options ?? {});
  if (!res.ok) {
    if (v.expect?.ok === false) note("refused as expected");
    else
      problems++,
        console.log("UNEXPECTED REFUSAL", name, JSON.stringify(res.refusals).slice(0, 200));
    continue;
  }
  if (v.expect?.ok === false) problems++, console.log("EXPECTED A REFUSAL", name);
  const file = join(out, name.replace(".json", ".xml"));
  writeFileSync(file, res.xml);
  for (const target of ["pint-aunz@1.1.3", "pint-aunz@1.1.4"]) {
    const [{ result }] = validate(target, [file]);
    const left = failures(result).filter(
      (f: any) => !(res.validationOnly && isIgnorableFailure(f, res.ignorable)),
    );
    if (result.status === "pass") note("json->ubl pass");
    else if (res.validationOnly && result.status === "fail" && left.length === 0)
      note("validation-only, all ignorable");
    else
      problems++,
        console.log(
          "FAIL",
          target,
          name,
          result.status,
          left.map((f: any) => f.rule),
        );
    if (!res.validationOnly) continue;
    // The same UBL with toUbl's ignorable list passed to the validator: it
    // must pass outright, with each failure it had without the list now ignored.
    validationOnlyFile = file;
    const { code, reports } = validateIgnoring(target, file, res.ignorable);
    const withList = reports[0]?.result;
    const ignored = (withList?.steps ?? []).flatMap((s) => s.ignored ?? []);
    if (
      code === 0 &&
      withList?.status === "pass" &&
      failures(withList).length === 0 &&
      ignored.length >= failures(result).length
    )
      note("validation-only, --ignore pass");
    else {
      problems++;
      console.log(
        "FAIL --ignore",
        target,
        name,
        code,
        withList?.status,
        failures(withList ?? { steps: [] }).map((f: { rule: string }) => f.rule),
      );
    }
  }
}

// 2. Official UBL -> JSON -> UBL -> validator.
for (const target of ["pint-aunz@1.1.3", "pint-aunz@1.1.4"]) {
  const files: string[] = [];
  for (const kind of ["trn-invoice", "trn-creditnote"]) {
    const ex = join(repo, "artefacts/cache", target, kind, "example");
    for (const name of readdirSync(ex)) {
      const { document } = toJson(readFileSync(join(ex, name)), {
        target: target as any,
        id: "019400a0-0000-7000-8000-000000000001",
      });
      const res: any = toUbl(document, { target: target as any });
      if (!res.ok) {
        problems++;
        console.log("REFUSED official", target, name, JSON.stringify(res.refusals).slice(0, 200));
        continue;
      }
      const file = join(out, `${target}-${kind}-${name}`);
      writeFileSync(file, res.xml);
      files.push(file);
    }
  }
  for (const { file, result } of validate(target, files)) {
    if (result.status === "pass") note(`official round trip pass`);
    else
      problems++,
        console.log(
          "FAIL official",
          target,
          file.split("/").pop(),
          result.status,
          failures(result).map((f: any) => f.rule),
          result.steps.flatMap((s: any) => s.errors ?? []).map((e: any) => e.code),
        );
  }
}

// 3. A list that isn't a JSON list of { rule, location? } is a usage error (exit 2).
if (validationOnlyFile === undefined) {
  problems++;
  console.log("NO validation-only vector");
} else {
  for (const bad of [[{ rule: "ibr-081", locaton: "/Invoice" }], { rule: "ibr-081" }, [{}]]) {
    const { code } = validateIgnoring("pint-aunz@1.1.4", validationOnlyFile, bad);
    if (code === 2) note("malformed --ignore refused");
    else {
      problems++;
      console.log("MALFORMED --ignore not refused", JSON.stringify(bad), code);
    }
  }
}

console.log(JSON.stringify(tally), "problems:", problems);
process.exit(problems ? 1 : 0);
