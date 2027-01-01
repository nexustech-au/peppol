/**
 * Bytes are read as the Rust validator reads them (crates/nexustech-peppol):
 * as UTF-8, whatever encoding the XML declaration names. What it parses,
 * toJson reads, with the same characters; what it refuses as not UTF-8,
 * toJson refuses as not well-formed. Each document read is written again by
 * toUbl, and the validator passes that too.
 *
 * Runs when `target/release/peppol-validate` has been built
 * (`cargo build --release` at the repo root) and the artefacts are cached.
 */
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PeppolXmlError } from "../src/index";
import { toUbl } from "../src/to-ubl";
import { HAVE_ARTEFACTS, toJson, VECTORS, validatorFailures } from "./helpers";

setDefaultTimeout(60_000);

const REPO = new URL("../../../", import.meta.url).pathname;
const VALIDATOR = join(REPO, "target/release/peppol-validate");
const READY = existsSync(VALIDATOR) && HAVE_ARTEFACTS;
const TARGETS = ["pint-aunz@1.1.3", "pint-aunz@1.1.4"] as const;

const UTF8_DECLARATION = '<?xml version="1.0" encoding="UTF-8"?>';
const SOURCE = readFileSync(new URL("converter/out/header-and-references.xml", VECTORS), "utf8");
const NOTE = "<cbc:Note>Thank you for your business</cbc:Note>";
const DATE = "<cbc:IssueDate>2026-11-28</cbc:IssueDate>";

/** The source's text after its declaration, with `from` swapped for `to` once. */
function body(from = "", to = ""): string {
  if (!SOURCE.startsWith(UTF8_DECLARATION)) throw new Error("the source's declaration moved");
  if (from !== "" && !SOURCE.includes(from)) throw new Error(`no ${from}`);
  return SOURCE.slice(UTF8_DECLARATION.length).replace(from, to);
}
const declaration = (encoding: string) => `<?xml version="1.0" encoding="${encoding}"?>`;
const utf8 = (text: string) => new TextEncoder().encode(text);
const latin1 = (text: string) => Uint8Array.from(text, (c) => c.charCodeAt(0));
function utf16le(text: string): Uint8Array {
  const out = new Uint8Array(2 + text.length * 2);
  out.set([0xff, 0xfe]);
  for (let i = 0; i < text.length; i++) {
    out[2 + 2 * i] = text.charCodeAt(i) & 0xff;
    out[3 + 2 * i] = text.charCodeAt(i) >> 8;
  }
  return out;
}

interface Step {
  step?: string;
  status?: string;
  failed?: { rule: string; flag?: string }[];
  errors?: { code?: string; message?: string }[];
}

/** The validator's result for these bytes at a target. */
function validate(bytes: Uint8Array | string, target: string): { status?: string; steps?: Step[] } {
  const tmp = mkdtempSync(join(tmpdir(), "peppol-encoding-"));
  try {
    const file = join(tmp, "case.xml");
    writeFileSync(file, bytes);
    const run = Bun.spawnSync([
      VALIDATOR,
      "--artefacts",
      join(REPO, "artefacts/cache"),
      "--target",
      target,
      file,
    ]);
    const [report] = JSON.parse(run.stdout.toString()) as { result: { steps?: Step[] } }[];
    if (report === undefined) throw new Error(run.stderr.toString());
    return report.result;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** The code toJson throws for these bytes, or undefined when it reads them. */
function refusal(bytes: Uint8Array, target: (typeof TARGETS)[number]): string | undefined {
  try {
    toJson(bytes, { target });
  } catch (error) {
    if (error instanceof PeppolXmlError) return error.code;
    throw error;
  }
  return undefined;
}

const READ: { name: string; bytes: Uint8Array; note: string }[] = [
  ...["ISO-8859-1", "windows-1252", "US-ASCII", "UTF-16", "foo"].map((encoding) => ({
    name: `ASCII bytes declaring ${encoding}`,
    bytes: utf8(declaration(encoding) + body()),
    note: "Thank you for your business",
  })),
  {
    name: "UTF-8 bytes with an é declaring ISO-8859-1",
    bytes: utf8(declaration("ISO-8859-1") + body(NOTE, "<cbc:Note>Café note</cbc:Note>")),
    note: "Café note",
  },
  {
    name: "UTF-8 bytes with a byte order mark declaring ISO-8859-1",
    bytes: utf8(
      `\ufeff${declaration("ISO-8859-1")}${body(NOTE, "<cbc:Note>Café note</cbc:Note>")}`,
    ),
    note: "Café note",
  },
];

const REFUSED: { name: string; bytes: Uint8Array }[] = [
  {
    name: "ISO-8859-1 bytes with an é declaring ISO-8859-1",
    bytes: latin1(declaration("ISO-8859-1") + body(NOTE, "<cbc:Note>Café note</cbc:Note>")),
  },
  {
    name: "UTF-16 bytes with a byte order mark declaring UTF-16",
    bytes: utf16le(declaration("UTF-16") + body()),
  },
];

describe.skipIf(!READY)("bytes are read as the validator reads them, whatever they declare", () => {
  for (const target of TARGETS) {
    for (const { name, bytes, note } of READ) {
      test(`${target}: ${name} pass the validator, are read, and are written back passing`, () => {
        expect(validatorFailures(validate(bytes, target), { fatal: true })).toEqual([]);
        const { document } = toJson(bytes, { target });
        expect(document.notes).toEqual([note]);
        const written = toUbl(document, { target });
        if (!written.ok) throw new Error(JSON.stringify(written.refusals));
        expect(written.xml).toContain(`<cbc:Note>${note}</cbc:Note>`);
        expect(validatorFailures(validate(written.xml, target), { fatal: true })).toEqual([]);
      });
    }

    for (const { name, bytes } of REFUSED) {
      test(`${target}: ${name} are refused, as the validator refuses them`, () => {
        const parse = validate(bytes, target).steps?.find((s) => s.step === "parse");
        expect(parse?.status).toBe("fail");
        expect(parse?.errors?.map((e) => e.code)).toEqual(["not_well_formed"]);
        expect(parse?.errors?.[0]?.message).toStartWith("the document is not UTF-8");
        expect(refusal(bytes, target)).toBe("XML_NOT_WELL_FORMED");
      });
    }

    test(`${target}: an é in UTF-8 bytes declaring ISO-8859-1 is one é to both`, () => {
      // The validator echoes a date it can't read, so it shows the characters it read.
      const bytes = utf8(
        declaration("ISO-8859-1") + body(DATE, "<cbc:IssueDate>2026-11-2é</cbc:IssueDate>"),
      );
      const xsd = validate(bytes, target).steps?.find((s) => s.step === "xsd");
      expect(xsd?.errors?.map((e) => e.message)).toEqual([
        "Invalid date value '2026-11-2é': Invalid day",
      ]);
      expect(toJson(bytes, { target }).document.issue_date).toBe("2026-11-2é");
    });
  }
});
