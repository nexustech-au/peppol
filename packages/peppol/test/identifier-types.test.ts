// The identifier types: a tax id's scheme is required; a party's, a delivery
// location's, an electronic address's and a barcode's may be absent, and
// toUbl refuses an electronic address or barcode with none.
import { describe, expect, test } from "bun:test";
import type { Identifier, OptionalSchemeId, Party, PartyIdentifier } from "../src/document";

describe("identifier types", () => {
  test("a tax id needs its scheme; the others may leave it out", () => {
    // @ts-expect-error A tax id's scheme is required.
    const taxId: Identifier = { value: "51824753556" };
    const party: OptionalSchemeId = { value: "1234" };
    const identifier: PartyIdentifier = { value: "1234", legal: true };
    const supplier: Party = {
      tax_id: { scheme: "AU:ABN", value: "51824753556" },
      identifiers: [identifier],
      endpoint: { value: "51824753556" },
    };
    expect([taxId.value, party.scheme, supplier.endpoint?.scheme]).toEqual([
      "51824753556",
      undefined,
      undefined,
    ]);
  });
});
