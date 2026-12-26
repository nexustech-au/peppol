import type { Target } from "./targets";

/** A term the converter wrote that the source didn't state. */
export interface DerivedTerm {
  /**
   * The business term, such as "ibt-034"; or "tax.amount" for an item's
   * GST, which has none.
   */
  ibt: string;
  /** The value written, or "" when the term was left out. */
  value: string;
  /** Why. */
  reason: string;
  /** The JSON Pointer the term belongs to (toUbl). */
  pointer?: string;
  /** The UBL element path written (toUbl). */
  path?: string;
  /**
   * The given values it was made from, as JSON Pointers (toUbl): the ABN or
   * NZBN an address or legal id came from, or the rows merged into one.
   */
  from?: string[];
}

/** Something the caller should know about. */
export interface ConversionWarning {
  /** Such as "W_ARITH_TOTAL". */
  code: string;
  /** The PINT rule the warning comes from, such as "ibr-co-15", when there is one. */
  rule?: string;
  detail: string;
  pointer?: string;
  path?: string;
}

/** What a conversion did. */
export interface ConversionReport {
  direction: "ubl_to_bookkee" | "bookkee_to_ubl";
  /** The PINT A-NZ version; `null` when toJson was not told one. */
  target: Target | null;
  /** Business-term values mapped. */
  mapped: number;
  /** UBL elements and attributes kept under `ext."org.peppol".unmapped`. */
  preserved_unmapped: number;
  derived: DerivedTerm[];
  warnings: ConversionWarning[];
  /** The converter never validates; the Rust validator fills `official`. */
  validation: { engine: null; official: null };
}

/** Start an empty report. */
export function newReport(
  direction: ConversionReport["direction"],
  target: Target | null,
): ConversionReport {
  return {
    direction,
    target,
    mapped: 0,
    preserved_unmapped: 0,
    derived: [],
    warnings: [],
    validation: { engine: null, official: null },
  };
}
