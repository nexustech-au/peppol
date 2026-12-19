/** PINT A-NZ versions this package converts for. */
export type Target = "pint-aunz@1.1.3" | "pint-aunz@1.1.4";

/** Every supported target, oldest first. */
export const TARGETS: readonly Target[] = ["pint-aunz@1.1.3", "pint-aunz@1.1.4"];

/** The PINT A-NZ billing specification identifier (ibt-024). Both versions use it. */
export const CUSTOMIZATION_ID = "urn:peppol:pint:billing-1@aunz-1";

/** The business process identifier (ibt-023). */
export const PROFILE_ID = "urn:peppol:bis:billing";

/** The day PINT A-NZ 1.1.4 becomes mandatory. */
export const PINT_AUNZ_1_1_4_MANDATORY = "2027-03-08";

/** True for a supported target. */
export function isTarget(value: unknown): value is Target {
  return typeof value === "string" && (TARGETS as readonly string[]).includes(value);
}

/**
 * The version mandatory on a date (YYYY-MM-DD): 1.1.4 from 2027-03-08,
 * 1.1.3 before. Reads no clock: pass the date.
 */
export function targetOn(date: string): Target {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new RangeError(`${date} is not YYYY-MM-DD`);
  return date >= PINT_AUNZ_1_1_4_MANDATORY ? "pint-aunz@1.1.4" : "pint-aunz@1.1.3";
}
