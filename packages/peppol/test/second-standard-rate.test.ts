/**
 * A second standard rate in GST kept on a document allowance or charge: the
 * one kind of second category toUbl refuses as its own limit.
 */
import { describe, expect, test } from "bun:test";
import { secondStandardRate } from "../src/kept-fragments";

const category = (id: string, percent: string | undefined, scheme = "GST") =>
  `<cac:TaxCategory xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2" xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2"><cbc:ID>${id}</cbc:ID>${percent === undefined ? "" : `<cbc:Percent>${percent}</cbc:Percent>`}<cac:TaxScheme><cbc:ID>${scheme}</cbc:ID></cac:TaxScheme></cac:TaxCategory>`;
const at = (n: number, k: number, root = "Invoice") =>
  `/${root}/cac:AllowanceCharge[${n}]/cac:TaxCategory[${k}]`;
const ten = () => "10";

describe("secondStandardRate", () => {
  test("an S category in GST at another percent, second or later: its allowance's index", () => {
    expect(secondStandardRate({ path: at(1, 2), xml: category("S", "20") }, ten)).toBe(0);
    expect(
      secondStandardRate({ path: at(3, 3, "CreditNote"), xml: category("S", " 15 ") }, ten),
    ).toBe(2);
    // The scheme as PINT A-NZ reads it: any case.
    expect(secondStandardRate({ path: at(1, 2), xml: category("S", "20", "gst") }, ten)).toBe(0);
  });

  test("anything else is undefined: written in place, judged by PINT A-NZ's rules", () => {
    const none = [
      // Its first category, a line's, or not a category.
      { path: at(1, 1), xml: category("S", "20") },
      {
        path: "/Invoice/cac:InvoiceLine[1]/cac:AllowanceCharge[1]/cac:TaxCategory[2]",
        xml: category("S", "20"),
      },
      { path: at(1, 2), xml: "<cac:TaxCategory" },
      {
        path: at(1, 2),
        xml: '<cbc:Note xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">S</cbc:Note>',
      },
      // Another category, scheme, or percent: none, 0, not a decimal, its own.
      { path: at(1, 2), xml: category("Z", "20") },
      { path: at(1, 2), xml: category("S", "20", "VAT") },
      { path: at(1, 2), xml: category("S", undefined) },
      { path: at(1, 2), xml: category("S", "0") },
      { path: at(1, 2), xml: category("S", "x") },
      { path: at(1, 2), xml: category("S", "10.00") },
    ];
    for (const fragment of none) expect(secondStandardRate(fragment, ten)).toBeUndefined();
    // Its own code's percent unknown: no second rate to compare.
    expect(
      secondStandardRate({ path: at(1, 2), xml: category("S", "20") }, () => undefined),
    ).toBeUndefined();
    expect(
      secondStandardRate({ path: at(1, 2), xml: category("S", "20") }, () => "x"),
    ).toBeUndefined();
  });
});
