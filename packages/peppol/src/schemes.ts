/**
 * Identifier schemes: Bookkee JSON names (`AU:ABN`, `NZ:NZBN`, `GLN`) and
 * the ISO 6523 ICD codes UBL uses in `schemeID`.
 */
import { isValidNzbn } from "@nexustech/au-business";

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
  return TO_ICD[scheme] ?? null;
}

/**
 * The Bookkee scheme for a UBL `schemeID`: "0151" → "AU:ABN"; "0088" →
 * "NZ:NZBN" for a valid NZBN, else "GLN"; "0060" → "DUNS". Other codes are
 * kept as the ICD code.
 */
export function bookkeeScheme(icd: string, value: string): string {
  switch (icd) {
    case "0151":
      return "AU:ABN";
    case "0088":
      return isValidNzbn(value) ? "NZ:NZBN" : "GLN";
    case "0060":
      return "DUNS";
    default:
      return icd;
  }
}
