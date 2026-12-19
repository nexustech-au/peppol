/**
 * Peppol participant ids and `EndpointID` schemes, built on
 * `@nexustech/au-business` for the check digits.
 */
import { isValidAbn, isValidGln, isValidNzbn, normaliseAbn } from "@nexustech/au-business";
import { EAS } from "./codelists";
import { ParticipantIdError } from "./errors";

/** The scheme for Australian Business Numbers. */
export const SCHEME_ABN = "0151";
/** The scheme for GS1 Global Location Numbers, which NZBNs are. */
export const SCHEME_GLN = "0088";

/** A participant id split into its scheme and value. */
export interface ParticipantId {
  scheme: string;
  value: string;
}

const DOCTYPE_PREFIX = /^iso6523-actorid-upis::/i;

function digitsOnly(value: string): string {
  return value.replace(/[\s.-]/g, "");
}

/** Normalise a value for a scheme: the ABN's 11 digits, the GLN's 13; others trimmed. */
function normalise(scheme: string, value: string): string {
  if (scheme === SCHEME_ABN) return normaliseAbn(value) ?? value.trim();
  if (scheme === SCHEME_GLN) return digitsOnly(value);
  return value.trim();
}

/**
 * Check a value against its scheme's rules.
 *
 * - `0151`: a valid ABN, written as its 11 digits.
 * - `0088`: a valid GLN, written as its 13 digits. NZBNs are GLNs under
 *   prefix 94, so they pass.
 * - Any other scheme: `"unknown"`. This package can't check it, so it never
 *   says `true`.
 */
export function isValidEndpoint(scheme: string, value: string): boolean | "unknown" {
  if (scheme === SCHEME_ABN) return /^\d{11}$/.test(value) && isValidAbn(value);
  if (scheme === SCHEME_GLN) return /^\d{13}$/.test(value) && isValidGln(value);
  return "unknown";
}

/** True when the value is an NZBN (a GLN under GS1 New Zealand's prefix 94). */
export function isNzbnEndpoint(value: string): boolean {
  return /^\d{13}$/.test(value) && isValidNzbn(value);
}

/**
 * Build a participant id such as `"0151:51824753556"`. The value is
 * normalised first (spaces and an "ABN" label are removed). Throws
 * {@link ParticipantIdError} when the scheme isn't an EAS code or the value
 * fails the scheme's check.
 */
export function participantId(scheme: string, value: string): string {
  if (!/^\d{4}$/.test(scheme) || !EAS.has(scheme)) {
    throw new ParticipantIdError("UNKNOWN_SCHEME", `${scheme} is not an EAS scheme code`);
  }
  const normalised = normalise(scheme, value);
  if (normalised === "" || isValidEndpoint(scheme, normalised) === false) {
    throw new ParticipantIdError("INVALID_VALUE", `${value} is not a valid ${scheme} value`);
  }
  return `${scheme}:${normalised}`;
}

/**
 * Split a participant id, such as `"0151:51824753556"` or
 * `"iso6523-actorid-upis::0151:51824753556"`, into scheme and value. Throws
 * {@link ParticipantIdError} when it isn't one, or the value fails its check.
 */
export function parseParticipantId(id: string): ParticipantId {
  const text = id.trim().replace(DOCTYPE_PREFIX, "");
  const match = /^(\d{4}):(.+)$/.exec(text);
  if (match === null) throw new ParticipantIdError("MALFORMED", `${id} is not scheme:value`);
  const [, scheme = "", value = ""] = match;
  const canonical = participantId(scheme, value);
  return { scheme, value: canonical.slice(scheme.length + 1) };
}
