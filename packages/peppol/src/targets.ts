/** PINT A-NZ versions this package converts for. */
export type Target = "pint-aunz@1.1.3" | "pint-aunz@1.1.4";

/** Every supported target, oldest first. */
export const TARGETS: readonly Target[] = ["pint-aunz@1.1.3", "pint-aunz@1.1.4"];

/** The PINT A-NZ billing specification identifier (ibt-024). Both versions use it. */
export const CUSTOMIZATION_ID = "urn:peppol:pint:billing-1@aunz-1";

/** The business process identifier (ibt-023). */
export const PROFILE_ID = "urn:peppol:bis:billing";

/** The version written and read when no target is given: the latest. */
export const DEFAULT_TARGET: Target = "pint-aunz@1.1.4";

/** True for a supported target. */
export function isTarget(value: unknown): value is Target {
  return typeof value === "string" && (TARGETS as readonly string[]).includes(value);
}
