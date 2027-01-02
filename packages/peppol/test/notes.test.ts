/**
 * More than one note at the root (issue #71): PINT A-NZ takes one note
 * (ibt-022) at most, under ibr-sr-51 (`count(cbc:Note) <= 1`, at 1.1.3 and
 * 1.1.4, on an invoice and a credit note). toJson reads every note as given
 * and warns the rule at `/notes`; toUbl is unchanged, as it joins `notes` into
 * one note. Where the validator and the artefacts are at hand, each source is
 * validated at both targets.
 */
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HAVE_ARTEFACTS, toJson, type ValidatorResult, VECTORS } from "./helpers";

setDefaultTimeout(60_000);

const REPO = new URL("../../../", import.meta.url).pathname;
const VALIDATOR = join(REPO, "target/release/peppol-validate");
const READY = existsSync(VALIDATOR) && HAVE_ARTEFACTS;
const TARGETS = ["pint-aunz@1.1.3", "pint-aunz@1.1.4"] as const;

/** The fatal rules the validator fires on the XML at the target, every step run: empty for a pass. */
function fired(xml: string, target: string): string[] {
  const tmp = mkdtempSync(join(tmpdir(), "peppol-notes-"));
  try {
    const file = join(tmp, "case.xml");
    writeFileSync(file, xml);
    const run = Bun.spawnSync([
      VALIDATOR,
      "--artefacts",
      join(REPO, "artefacts/cache"),
      "--target",
      target,
      file,
    ]);
    const [report] = JSON.parse(run.stdout.toString()) as { result: ValidatorResult }[];
    const failed = (report?.result.steps ?? []).flatMap((s) =>
      (s.failed ?? []).filter((f) => f.flag === "fatal"),
    );
    return [...new Set(failed.map((f) => f.rule))].sort();
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

const out = (name: string) => readFileSync(new URL(`converter/out/${name}.xml`, VECTORS), "utf8");
const once = (xml: string, from: string, to: string) => {
  if (!xml.includes(from)) throw new Error(`no ${from.slice(0, 40)}`);
  return xml.replace(from, to);
};

const FIRST = "<cbc:Note>Thank you for your business</cbc:Note>";
/** An invoice with one note. */
const ONE = () => out("header-and-references");
/** The same invoice with a second note after it. */
const TWO = () => once(ONE(), FIRST, `${FIRST}\n  <cbc:Note>Second note</cbc:Note>`);
/** The same invoice with a blank second note: the validator counts it too. */
const BLANK = () => once(ONE(), FIRST, `${FIRST}\n  <cbc:Note> </cbc:Note>`);
/** A credit note with no note, and the same with two. */
const CN = () => out("nz-credit-note");
const CN_TWO = () =>
  once(
    CN(),
    "<cbc:DocumentCurrencyCode>",
    "<cbc:Note>First note</cbc:Note>\n  <cbc:Note>Second note</cbc:Note>\n  <cbc:DocumentCurrencyCode>",
  );

const warning = (count: number) => ({
  code: "W_NOTE",
  rule: "ibr-sr-51",
  detail: `[ibr-sr-51] ${count} notes (ibt-022) are in the document: PINT A-NZ takes one at most. Each note with text is read into notes as given`,
  pointer: "/notes",
});
const onNotes = (xml: string, target?: (typeof TARGETS)[number]) =>
  toJson(xml, target === undefined ? {} : { target }).report.warnings.filter(
    (w) => w.rule === "ibr-sr-51" || w.pointer === "/notes",
  );

describe("toJson on more than one note (#71)", () => {
  test("one note reads with no warning", () => {
    const read = toJson(ONE());
    expect(read.document.notes).toEqual(["Thank you for your business"]);
    expect(read.report.warnings).toEqual([]);
  });

  test("no note reads with no warning", () => {
    expect(toJson(CN()).report.warnings).toEqual([]);
  });

  test("two notes are each read as given, and ibr-sr-51 is warned at /notes, alone", () => {
    const read = toJson(TWO());
    expect(read.document.notes).toEqual(["Thank you for your business", "Second note"]);
    expect(read.report.warnings).toEqual([warning(2)]);
  });

  test("a blank second note is counted, as the validator counts it, though not read", () => {
    const read = toJson(BLANK());
    expect(read.document.notes).toEqual(["Thank you for your business"]);
    expect(read.report.warnings).toEqual([warning(2)]);
  });

  test("three notes are counted as three", () => {
    const three = once(
      TWO(),
      "<cbc:Note>Second note</cbc:Note>",
      "<cbc:Note>Second note</cbc:Note><cbc:Note>Third</cbc:Note>",
    );
    expect(toJson(three).document.notes).toEqual([
      "Thank you for your business",
      "Second note",
      "Third",
    ]);
    expect(onNotes(three)).toEqual([warning(3)]);
  });

  test("a credit note with two notes is warned the same", () => {
    const read = toJson(CN_TWO());
    expect(read.document.notes).toEqual(["First note", "Second note"]);
    expect(read.report.warnings).toEqual([warning(2)]);
  });

  test("a note on a line isn't counted: only the root's notes are", () => {
    const lineNote = once(
      ONE(),
      "<cac:InvoiceLine>\n    <cbc:ID>1</cbc:ID>",
      "<cac:InvoiceLine>\n    <cbc:ID>1</cbc:ID>\n    <cbc:Note>Line note</cbc:Note>",
    );
    const read = toJson(lineNote);
    expect(read.document.notes).toEqual(["Thank you for your business"]);
    expect(onNotes(lineNote)).toEqual([]);
  });

  test.each(TARGETS)("the warning is the same at %s", (target) => {
    expect(onNotes(TWO(), target)).toEqual([warning(2)]);
    expect(onNotes(ONE(), target)).toEqual([]);
  });
});

describe.skipIf(!READY)("the validator on more than one note (#71)", () => {
  test.each(TARGETS)("at %s, one note passes and toJson warns nothing on it", (target) => {
    expect(fired(ONE(), target)).toEqual([]);
    expect(fired(CN(), target)).toEqual([]);
    expect(onNotes(ONE(), target)).toEqual([]);
  });

  test.each(TARGETS)("at %s, two notes fail ibr-sr-51 alone, and toJson warns it", (target) => {
    for (const xml of [TWO(), CN_TWO()]) {
      expect(fired(xml, target)).toEqual(["ibr-sr-51"]);
      expect(onNotes(xml, target)).toEqual([warning(2)]);
    }
  });

  test.each(TARGETS)(
    "at %s, a blank second note fails ibr-sr-51 too, and toJson warns it",
    (target) => {
      // The blank note fails ibr-079 as well, a rule of its own.
      expect(fired(BLANK(), target)).toEqual(["ibr-079", "ibr-sr-51"]);
      expect(onNotes(BLANK(), target)).toEqual([warning(2)]);
    },
  );
});
