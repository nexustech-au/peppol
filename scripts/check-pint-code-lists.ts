// Checks packages/peppol/src/pint-code-lists.ts against the code lists the PINT
// A-NZ validation artefacts in artefacts/cache use, at each target, and prints
// only the differences: the list, the target and the codes one side has and
// the other lacks. It never prints a list in full, and writes nothing.
// Exits 1 when a list differs. Run `bun run artefacts` first.
import { differences, haveArtefacts } from "../packages/peppol/test/code-list-artefacts";

if (!haveArtefacts()) {
  console.error("No artefacts: run `bun run artefacts` first.");
  process.exit(2);
}
const found = differences();
for (const line of found) console.log(line);
console.log(
  found.length === 0 ? "pint-code-lists.ts matches the artefacts" : `${found.length} differences`,
);
process.exit(found.length === 0 ? 0 : 1);
