/** Why {@link PeppolXmlError} was thrown. */
export type PeppolXmlErrorCode =
  /** The input is not well-formed XML, or not UTF-8. */
  | "XML_NOT_WELL_FORMED"
  /** The input has a DOCTYPE (a DTD). DTDs are never processed. */
  | "XML_DOCTYPE"
  /** The input is larger than the size limit, or has more elements than the element limit. */
  | "XML_TOO_LARGE"
  /** Elements are nested deeper than the depth limit. */
  | "XML_TOO_DEEP"
  /** The root element is not a UBL 2.1 `Invoice` or `CreditNote`. */
  | "NOT_INVOICE_OR_CREDIT_NOTE"
  /** The document currency is not in the `currencies` option of {@link toJson}. */
  | "CURRENCY_NOT_ACCEPTED";

/**
 * Thrown by {@link toJson} (and the XML parser) when the input can't be read
 * as a UBL invoice or credit note, or is in a currency the `currencies`
 * option doesn't accept. `code` says why.
 */
export class PeppolXmlError extends Error {
  override name = "PeppolXmlError";
  readonly code: PeppolXmlErrorCode;

  constructor(code: PeppolXmlErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

/** Why {@link ParticipantIdError} was thrown. */
export type ParticipantIdErrorCode =
  /** The text is not `scheme:value`. */
  | "MALFORMED"
  /** The scheme is not a 4-digit EAS code. */
  | "UNKNOWN_SCHEME"
  /** The value fails its scheme's check (for example the ABN check digits). */
  | "INVALID_VALUE";

/** Thrown by {@link participantId} and {@link parseParticipantId}. */
export class ParticipantIdError extends Error {
  override name = "ParticipantIdError";
  readonly code: ParticipantIdErrorCode;

  constructor(code: ParticipantIdErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}
