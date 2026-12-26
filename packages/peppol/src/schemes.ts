/**
 * Identifier schemes: Bookkee JSON names (`AU:ABN`, `NZ:NZBN`, `GLN`) and
 * the ISO 6523 ICD codes UBL uses in `schemeID`.
 */
import { isValidAbn } from "@nexustech/au-business";

const TO_ICD: Readonly<Record<string, string>> = {
  "AU:ABN": "0151",
  GLN: "0088",
  "NZ:NZBN": "0088",
  DUNS: "0060",
  GTIN: "0160",
  LEI: "0199",
};

/** Bookkee schemes written with no `schemeID`. */
const NO_SCHEME = new Set(["seller_assigned", "buyer_assigned"]);

/**
 * The ICD code for a Bookkee scheme: "AU:ABN" → "0151". An ICD code (four
 * digits) is returned as is. `""` for a scheme written with no `schemeID`
 * (no scheme, or `seller_assigned` / `buyer_assigned`), and `null` for a
 * scheme UBL has no code for (such as `AU:ACN`).
 */
export function icdFor(scheme: string | undefined): string | null {
  if (scheme === undefined || NO_SCHEME.has(scheme)) return "";
  if (/^\d{4}$/.test(scheme)) return scheme;
  return (Object.hasOwn(TO_ICD, scheme) ? TO_ICD[scheme] : undefined) ?? null;
}

/**
 * The Bookkee scheme for a UBL `schemeID`: "0151" → "AU:ABN"; "0088" →
 * "NZ:NZBN" for an NZBN's shape (13 digits, 94 first), else "GLN"; "0060" →
 * "DUNS". Other codes are kept as the ICD code. A check digit doesn't change
 * the scheme in either country: {@link identifierRule} says when one fails.
 */
export function bookkeeScheme(icd: string, value: string): string {
  switch (icd) {
    case "0151":
      return "AU:ABN";
    case "0088":
      return /^94\d{11}$/.test(xmlNormalise(value)) ? "NZ:NZBN" : "GLN";
    case "0060":
      return "DUNS";
    default:
      return icd;
  }
}

/** XPath's normalize-space(): XML whitespace (space, tab, CR, LF) trimmed and runs collapsed. */
function xmlNormalise(text: string): string {
  return text.replace(/[ \t\n\r]+/g, " ").replace(/^ | $/g, "");
}

/** The GS1 check digit test PINT runs (u:gln), over digits of any length. */
function gs1Holds(digits: string): boolean {
  const body = digits.slice(0, -1);
  let sum = 0;
  [...body].reverse().forEach((d, i) => {
    sum += Number(d) * (i % 2 === 0 ? 3 : 1);
  });
  return (10 - (sum % 10)) % 10 === Number(digits.slice(-1));
}

/**
 * The rule an identifier fails under its ICD code, as PINT A-NZ tests an
 * electronic address, party identifier or company id: `0151` an ABN of 11
 * digits (ibr-120), `0088` a GLN of digits with its GS1 check digit (ibr-068).
 * `undefined` when it passes, or for another code.
 */
export function identifierRule(icd: string, value: string): "ibr-120" | "ibr-068" | undefined {
  const v = xmlNormalise(value);
  if (icd === "0151") return /^[0-9]{11}$/.test(v) && isValidAbn(v) ? undefined : "ibr-120";
  if (icd === "0088") return /^[0-9]+$/.test(v) && gs1Holds(v) ? undefined : "ibr-068";
  return undefined;
}
