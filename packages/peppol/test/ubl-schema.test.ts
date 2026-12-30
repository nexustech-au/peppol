// The UBL 2.1 tables generated from OASIS's schemas (scripts/gen-ubl-schema.ts).
import { expect, test } from "bun:test";
import { UBL_AGGREGATE_TYPES, UBL_BASIC_KINDS, UBL_MODELS } from "../src/ubl-schema";

const children = (model: string) => model.split(" ").map((e) => e.replace(/[?*+]$/, ""));

test("every aggregate an Invoice or CreditNote can hold has a type, and every type a model", () => {
  const reachable = new Set<string>();
  const stack = ["InvoiceType", "CreditNoteType"];
  while (stack.length > 0) {
    const type = stack.pop() as string;
    if (reachable.has(type)) continue;
    reachable.add(type);
    expect(Object.hasOwn(UBL_MODELS, type)).toBe(true);
    for (const child of children(UBL_MODELS[type] as string)) {
      if (child.startsWith("cac:")) {
        expect(Object.hasOwn(UBL_AGGREGATE_TYPES, child)).toBe(true);
        stack.push(UBL_AGGREGATE_TYPES[child] as string);
      } else if (child.startsWith("cbc:")) {
        expect(Object.hasOwn(UBL_BASIC_KINDS, child.slice(4))).toBe(true);
      }
    }
  }
  expect(reachable.size).toBe(110);
  expect(Object.keys(UBL_MODELS).length).toBe(110);
  // Including those declared across two lines in the schema, such as an attachment's.
  expect(UBL_AGGREGATE_TYPES["cac:Attachment"]).toBe("AttachmentType");
  expect(UBL_BASIC_KINDS.EmbeddedDocumentBinaryObject).toBe("BinaryObject");
});
