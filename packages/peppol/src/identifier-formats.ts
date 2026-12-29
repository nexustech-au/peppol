// The formats PINT A-NZ tests an identifier's value against, by the scheme
// it is written under: at an electronic address (EndpointID), a party
// identifier (PartyIdentification/ID) and a legal registration (CompanyID).
// 0151 (ABN) and 0088 (GLN, NZBN) are checked where toUbl reads them; these
// are the other schemes the rules test. Each check reads the value as the
// rule does: most with XML whitespace trimmed and runs of it collapsed, 0184
// as written.

import type { Target } from "./targets";

/** XML whitespace trimmed, and each run of it inside made one space (normalize-space). */
const normalize = (value: string) => value.replace(/[ \t\r\n]+/g, " ").replace(/^ | $/g, "");

/** A value an xs:double cast reads, as XPath's number() does: NaN for anything else. */
const isNumber = (value: string) =>
  /^[ \t\r\n]*(?:[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?|-?INF)[ \t\r\n]*$/.test(value);

/** A value an xs:integer cast reads (outer XML whitespace allowed). */
const isInteger = (value: string) => /^[ \t\r\n]*[+-]?\d+[ \t\r\n]*$/.test(value);

/** 0192: nine digits, a positive number, its last the mod 11 check digit (weights 2-7 from the right). */
function mod11(value: string): boolean {
  if (!/^\d{9}$/.test(value) || Number(value) <= 0) return false;
  const digits = [...value.slice(0, 8)].reverse().map(Number);
  const sum = digits.reduce((s, d, i) => s + d * ((i % 6) + 2), 0);
  return (11 - (sum % 11)) % 11 === Number(value[8]);
}

/** 0208: ten digits, the last two 97 less the first eight mod 97. 1.1.4 also needs the first to be 0 or 1. */
function mod97(value: string, target: Target): boolean {
  if (!(target === "pint-aunz@1.1.3" ? /^\d{10}$/ : /^[01]\d{9}$/).test(value)) return false;
  return Number(value.slice(8)) === 97 - (Number(value.slice(0, 8)) % 97);
}

/**
 * 0210, 9907: an Italian fiscal code. Eleven characters an integer reads, or
 * sixteen with letters and digits where the rule places them: six letters,
 * two digits, a letter, two digits, any three characters, a digit and a
 * letter. (The rule's test of the three casts to a type under a prefix its
 * schematron doesn't declare, so the validator can't finish it there; this
 * applies the rule as written.)
 */
function fiscalCode(value: string): boolean {
  if (value.length === 11) return isInteger(value);
  if (value.length !== 16) return false;
  const letters = (from: number, to: number) => /^[A-Za-z]*$/.test(value.slice(from, to));
  const integer = (from: number, to: number) => isInteger(value.slice(from, to));
  return (
    letters(0, 6) &&
    integer(6, 8) &&
    letters(8, 9) &&
    integer(9, 11) &&
    integer(14, 15) &&
    letters(15, 16)
  );
}

/** 0211, 9906: one starting IT (or it) is that and eleven digits, with a Luhn-style check digit. */
function italianVat(value: string): boolean {
  if (value.slice(0, 2) !== "IT" && value.slice(0, 2) !== "it") return true;
  const code = value.slice(2);
  if (!/^\d{11}$/.test(code)) return false;
  const DOUBLED = "0246813579";
  const sum = [...code].reduce(
    (s, c, i) => s + (i % 2 === 1 ? Number(DOUBLED[Number(c)]) : Number(c)),
    0,
  );
  return sum % 10 === 0;
}

const FORMATS: Record<string, { rule: string; ok: (value: string, target: Target) => boolean }> = {
  "0007": { rule: "ibr-127", ok: (v) => normalize(v).length === 10 && isNumber(normalize(v)) },
  "0192": { rule: "ibr-069", ok: (v) => mod11(normalize(v)) },
  "0184": { rule: "ibr-070", ok: (v) => /^DK\d{8}$/.test(v) },
  "0208": { rule: "ibr-113", ok: (v, t) => mod97(normalize(v), t) },
  "0201": { rule: "ibr-114", ok: (v) => /^[A-Za-z0-9]{6}$/.test(normalize(v)) },
  "0210": { rule: "ibr-115", ok: (v) => fiscalCode(normalize(v)) },
  "9907": { rule: "ibr-115", ok: (v) => fiscalCode(normalize(v)) },
  "0211": { rule: "ibr-116", ok: (v) => italianVat(normalize(v)) },
  "9906": { rule: "ibr-116", ok: (v) => italianVat(normalize(v)) },
};

/**
 * The rule an identifier's value fails under the scheme it is written with,
 * or undefined when the scheme has no format rule here or the value passes.
 */
export function identifierFormatRule(
  scheme: string,
  value: string,
  target: Target,
): string | undefined {
  const format = Object.hasOwn(FORMATS, scheme) ? FORMATS[scheme] : undefined;
  return format === undefined || format.ok(value, target) ? undefined : format.rule;
}
