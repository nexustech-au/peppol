import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { keptValueFindings, VALUE_RULE_IDS, valueRulesAt } from "../src/kept-values";
import type { Target } from "../src/targets";
import { toUbl } from "../src/to-ubl";
import { parseXml } from "../src/xml/parse";
import type { XmlElement } from "../src/xml/tree";
import { toJson } from "./helpers";

const T113 = "pint-aunz@1.1.3" as const;
const T114 = "pint-aunz@1.1.4" as const;
const ROOT =
  'xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2" xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2" xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2"';

/** A document with a kept fragment at the first element whose local name is `kept`. */
function findings(body: string, kept: string, path = "/Invoice/cac:X[1]", target: Target = T114) {
  const root = parseXml(
    `<Invoice ${ROOT}><cbc:DocumentCurrencyCode>AUD</cbc:DocumentCurrencyCode>${body}</Invoice>`,
  );
  const find = (el: XmlElement): XmlElement | undefined =>
    el.local === kept
      ? el
      : el.children.reduce<XmlElement | undefined>(
          (hit, c) => hit ?? (c.kind === "element" ? find(c) : undefined),
          undefined,
        );
  const el = find(root) as XmlElement;
  return keptValueFindings(root, new Map([[0, { el }]]), [{ path }], target).map((f) => f.rule);
}

const terms = (amount: string) =>
  `<cac:PaymentTerms><cbc:Note>n</cbc:Note><cac:Amt>${amount}</cac:Amt></cac:PaymentTerms>`;

describe("the amount rules on any kept amount", () => {
  test("too many decimals fail aligned-ibrp-005; a trailing space is one", () => {
    expect(findings(terms('<cbc:Amount currencyID="AUD">1.005</cbc:Amount>'), "Amount")).toEqual([
      "aligned-ibrp-005",
    ]);
    expect(findings(terms('<cbc:Amount currencyID="AUD">1.00 </cbc:Amount>'), "Amount")).toEqual([
      "aligned-ibrp-005",
    ]);
    expect(findings(terms('<cbc:Amount currencyID="AUD">1.00</cbc:Amount>'), "Amount")).toEqual([]);
    expect(findings(terms('<cbc:Amount currencyID="AUD">1</cbc:Amount>'), "Amount")).toEqual([]);
  });

  test("at 1.1.4 the currency's minor unit counts; at 1.1.3 two places", () => {
    const bhd =
      '<cac:WithholdingTaxTotal><cbc:TaxAmount currencyID="BHD">1.005</cbc:TaxAmount></cac:WithholdingTaxTotal>';
    expect(findings(bhd, "WithholdingTaxTotal")).toEqual([]);
    expect(findings(bhd, "WithholdingTaxTotal", undefined, T113)).toEqual(["aligned-ibrp-005"]);
    // Two for any other, JPY included, as the validator reads it.
    const jpy =
      '<cac:WithholdingTaxTotal><cbc:TaxAmount currencyID="JPY">1.005</cbc:TaxAmount></cac:WithholdingTaxTotal>';
    expect(findings(jpy, "WithholdingTaxTotal")).toEqual(["aligned-ibrp-005"]);
  });

  test("a price amount, and an amount in a price discount, aren't read for decimals", () => {
    expect(
      findings(
        '<cac:Price><cbc:PriceAmount currencyID="AUD">1.12345</cbc:PriceAmount></cac:Price>',
        "PriceAmount",
      ),
    ).toEqual([]);
    expect(
      findings(
        '<cac:Price><cac:AllowanceCharge><cbc:Amount currencyID="AUD">1.12345</cbc:Amount></cac:AllowanceCharge></cac:Price>',
        "Amount",
      ),
    ).toEqual([]);
  });

  test("a currency off the list fails ibr-cl-03, and one not the document's ibr-126", () => {
    expect(findings(terms('<cbc:Amount currencyID="ZZZ">1.00</cbc:Amount>'), "Amount")).toEqual([
      "ibr-cl-03",
      "ibr-126",
    ]);
    expect(findings(terms('<cbc:Amount currencyID="aud">1.00</cbc:Amount>'), "Amount")).toEqual([
      "ibr-cl-03",
      "ibr-126",
    ]);
    expect(findings(terms('<cbc:Amount currencyID="USD">1.00</cbc:Amount>'), "Amount")).toEqual([
      "ibr-126",
    ]);
    // ibr-cl-03 reads the code with spaces normalised; ibr-126 as it is.
    expect(findings(terms('<cbc:Amount currencyID=" AUD">1.00</cbc:Amount>'), "Amount")).toEqual([
      "ibr-126",
    ]);
    expect(findings(terms('<cbc:Amount currencyID="A UD">1.00</cbc:Amount>'), "Amount")).toEqual([
      "ibr-cl-03",
      "ibr-126",
    ]);
  });

  test("a tax amount isn't read for the document's currency, but a subtotal's is in a document-currency total", () => {
    expect(
      findings(
        '<cac:WithholdingTaxTotal><cbc:TaxAmount currencyID="USD">1.00</cbc:TaxAmount></cac:WithholdingTaxTotal>',
        "WithholdingTaxTotal",
      ),
    ).toEqual([]);
    const line = (sub: string) =>
      `<cac:InvoiceLine><cac:TaxTotal><cbc:TaxAmount currencyID="AUD">1.00</cbc:TaxAmount>${sub}</cac:TaxTotal></cac:InvoiceLine>`;
    expect(
      findings(
        line(
          '<cac:TaxSubtotal><cbc:TaxableAmount currencyID="USD">10.00</cbc:TaxableAmount><cbc:TaxAmount currencyID="USD">1.00</cbc:TaxAmount></cac:TaxSubtotal>',
        ),
        "TaxTotal",
      ),
    ).toEqual(["ibr-126"]);
    expect(
      findings(
        '<cac:InvoiceLine><cac:TaxTotal><cbc:TaxAmount currencyID="USD">1.00</cbc:TaxAmount><cac:TaxSubtotal><cbc:TaxableAmount currencyID="USD">10.00</cbc:TaxableAmount></cac:TaxSubtotal></cac:TaxTotal></cac:InvoiceLine>',
        "TaxTotal",
      ),
    ).toEqual([]);
    // A subtotal amount outside a tax total, and a total with no tax amount.
    expect(
      findings(
        '<cac:Y><cac:TaxSubtotal><cbc:TaxableAmount currencyID="USD">1</cbc:TaxableAmount></cac:TaxSubtotal></cac:Y>',
        "Y",
      ),
    ).toEqual([]);
    expect(
      findings(
        '<cac:TaxSubtotal><cbc:TaxableAmount currencyID="USD">1</cbc:TaxableAmount></cac:TaxSubtotal>',
        "TaxSubtotal",
      ),
    ).toEqual([]);
  });

  test("in an item price extension, any currency is the document's for ibr-126", () => {
    expect(
      findings(
        '<cac:ItemPriceExtension><cbc:Amount currencyID="USD">1.00</cbc:Amount></cac:ItemPriceExtension>',
        "ItemPriceExtension",
      ),
    ).toEqual([]);
  });

  test("an amount with no currency, or in another namespace, is read only for decimals", () => {
    expect(findings(terms("<cbc:Amount>1.00</cbc:Amount>"), "Amount")).toEqual([]);
    expect(
      findings(terms('<x:Amount xmlns:x="urn:x" currencyID="ZZZ">1.005</x:Amount>'), "Amount"),
    ).toEqual(["aligned-ibrp-005"]);
    // Its string value is all the text in it.
    expect(
      findings(
        terms('<cbc:Amount currencyID="AUD">1.0<x:b xmlns:x="urn:x">05</x:b><!--c--></cbc:Amount>'),
        "Amount",
      ),
    ).toEqual(["aligned-ibrp-005"]);
  });

  test("a kept tax total and a kept price discount are read where they are placed", () => {
    expect(valueRulesAt("/Invoice/cac:TaxTotal[1]")).toEqual(
      new Set([
        "ibr-126",
        "ibr-073",
        "aligned-ibrp-006",
        "ibr-cl-23",
        "ibr-119",
        "ibr-cl-19",
        "ibr-cl-20",
      ]),
    );
    expect(
      valueRulesAt("/Invoice/cac:InvoiceLine[1]/cac:Price[1]/cac:AllowanceCharge[1]").has(
        "ibr-126",
      ),
    ).toBe(false);
    expect(valueRulesAt("/Invoice/cac:PrepaidPayment[1]")).toBe(VALUE_RULE_IDS);
    expect(
      findings(
        '<cac:TaxTotal><cbc:TaxAmount currencyID="AUD">1.005</cbc:TaxAmount><cac:TaxSubtotal><cbc:TaxableAmount currencyID="ZZZ">1.005</cbc:TaxableAmount></cac:TaxSubtotal></cac:TaxTotal>',
        "TaxTotal",
        "/Invoice/cac:TaxTotal[1]",
      ),
    ).toEqual(["ibr-126"]);
  });
});

describe("a kept reason code, on the list its indicator names", () => {
  // Observed on a price discount at both targets: the code is read trimmed; false
  // or 0 (trimmed) names the allowance list (ibr-cl-19), true or 1 the charge list
  // (ibr-cl-20). ZZZ is on the charge list only.
  const discount = (indicator: string, code: string) =>
    findings(
      `<cac:Price><cbc:PriceAmount currencyID="AUD">10</cbc:PriceAmount><cac:AllowanceCharge><cbc:ChargeIndicator>${indicator}</cbc:ChargeIndicator><cbc:AllowanceChargeReasonCode>${code}</cbc:AllowanceChargeReasonCode></cac:AllowanceCharge></cac:Price>`,
      "AllowanceChargeReasonCode",
      "/Invoice/cac:InvoiceLine[1]/cac:Price[1]/cac:AllowanceCharge[1]/cbc:AllowanceChargeReasonCode[1]",
    );
  test.each([
    ["false", "95", []],
    [" false ", " 95 ", []],
    ["0", "95", []],
    ["false", "ZZZ", ["ibr-cl-19"]],
    ["0", "ZZZ", ["ibr-cl-19"]],
    ["false", "95x", ["ibr-cl-19"]],
    ["false", "9 5", ["ibr-cl-19"]],
    ["true", "95", ["ibr-cl-20"]],
    ["1", "95", ["ibr-cl-20"]],
    ["true", "ZZZ", []],
    // Not a boolean: the schema refuses it first.
    ["yes", "ZZZ", []],
  ] as const)("indicator %p, code %p: %p", (indicator, code, rules) => {
    expect(discount(indicator, code)).toEqual([...rules]);
  });
  test("a reason code not under an allowance or charge isn't read", () => {
    expect(
      findings(
        "<cac:X><cbc:AllowanceChargeReasonCode>ZZZ</cbc:AllowanceChargeReasonCode></cac:X>",
        "X",
      ),
    ).toEqual([]);
  });
});

describe("what 1.1.4 reads as well", () => {
  test("a paid amount and a per-unit tax amount are read for their currency at 1.1.4 only", () => {
    const paid =
      '<cac:PrepaidPayment><cbc:ID>1</cbc:ID><cbc:PaidAmount currencyID="ZZZ">1.00</cbc:PaidAmount></cac:PrepaidPayment>';
    expect(findings(paid, "PrepaidPayment")).toEqual(["ibr-cl-03", "ibr-126"]);
    expect(findings(paid, "PrepaidPayment", undefined, T113)).toEqual([]);
    const perUnit =
      '<cac:TaxSubtotal><cbc:PerUnitAmount currencyID="USD">1.00</cbc:PerUnitAmount></cac:TaxSubtotal>';
    expect(findings(perUnit, "TaxSubtotal")).toEqual(["ibr-126"]);
    expect(findings(perUnit, "TaxSubtotal", undefined, T113)).toEqual([]);
  });

  test("a received date and an instalment due date are read for their form at 1.1.4 only", () => {
    const received =
      "<cac:PrepaidPayment><cbc:ReceivedDate>2026-11-28Z</cbc:ReceivedDate></cac:PrepaidPayment>";
    expect(findings(received, "PrepaidPayment")).toEqual(["ibr-073"]);
    expect(findings(received, "PrepaidPayment", undefined, T113)).toEqual([]);
    const due =
      "<cac:PaymentTerms><cbc:InstallmentDueDate> 2026-12-28</cbc:InstallmentDueDate></cac:PaymentTerms>";
    expect(findings(due, "PaymentTerms")).toEqual(["ibr-073"]);
    expect(findings(due, "PaymentTerms", undefined, T113)).toEqual([]);
  });
});

describe("a quantity's unit code", () => {
  test("off the list fails ibr-cl-23, read with spaces normalised; none given passes", () => {
    const bq = (attrs: string) =>
      findings(
        `<cac:Price><cbc:BaseQuantity${attrs}>1</cbc:BaseQuantity></cac:Price>`,
        "BaseQuantity",
      );
    expect(bq(' unitCode="ZZZ"')).toEqual(["ibr-cl-23"]);
    expect(bq(' unitCode="ea"')).toEqual(["ibr-cl-23"]);
    expect(bq(' unitCode="E A"')).toEqual(["ibr-cl-23"]);
    expect(bq(' unitCode=" EA "')).toEqual([]);
    expect(bq(' unitCode="EA"')).toEqual([]);
    expect(bq("")).toEqual([]);
    // Another quantity isn't read for it.
    expect(
      findings(
        '<cac:Delivery><cbc:Quantity unitCode="ZZZ">1</cbc:Quantity></cac:Delivery>',
        "Delivery",
      ),
    ).toEqual([]);
  });
});

describe("a time", () => {
  test("one xs:time doesn't read fails ibr-119 (the schema fails it first through toUbl)", () => {
    expect(findings("<cbc:IssueTime>25:00:00</cbc:IssueTime>", "IssueTime")).toEqual(["ibr-119"]);
    expect(findings("<cbc:IssueTime>10:30:00</cbc:IssueTime>", "IssueTime")).toEqual([]);
  });
});

describe("the date rules", () => {
  test("a date with a time zone or spaces fails ibr-073", () => {
    expect(findings("<cbc:TaxPointDate>2026-11-28Z</cbc:TaxPointDate>", "TaxPointDate")).toEqual([
      "ibr-073",
    ]);
    expect(findings("<cbc:TaxPointDate> 2026-11-28</cbc:TaxPointDate>", "TaxPointDate")).toEqual([
      "ibr-073",
    ]);
    expect(findings("<cbc:TaxPointDate>2026-11-28</cbc:TaxPointDate>", "TaxPointDate")).toEqual([]);
    expect(
      findings(
        "<cac:OrderReference><cbc:ID>1</cbc:ID><cbc:IssueDate>2026-11-28+10:00</cbc:IssueDate></cac:OrderReference>",
        "IssueDate",
      ),
    ).toEqual(["ibr-073"]);
    // Only cbc dates are read.
    expect(findings('<x:IssueDate xmlns:x="urn:x">soon</x:IssueDate>', "IssueDate")).toEqual([]);
  });

  test("a kept tax point date beside a period description code fails aligned-ibrp-006", () => {
    const both =
      "<cbc:TaxPointDate>2026-11-28</cbc:TaxPointDate><cac:InvoicePeriod><cbc:DescriptionCode>3</cbc:DescriptionCode></cac:InvoicePeriod>";
    expect(findings(both, "TaxPointDate")).toEqual(["aligned-ibrp-006"]);
    // A kept period holding the code, or the code kept alone.
    expect(findings(both, "InvoicePeriod")).toEqual(["aligned-ibrp-006"]);
    expect(findings(both, "DescriptionCode")).toEqual(["aligned-ibrp-006"]);
    expect(findings("<cbc:TaxPointDate>2026-11-28</cbc:TaxPointDate>", "TaxPointDate")).toEqual([]);
    // Neither kept: the library's own, checked where they are given.
    expect(findings(`${both}<cac:Z/>`, "Z")).toEqual([]);
  });
});

describe("through toUbl", () => {
  test("a kept prepaid payment with three decimals is refused under aligned-ibrp-005", () => {
    const source = readFileSync(
      new URL("../../../vectors/converter/out/payment.xml", import.meta.url),
      "utf8",
    );
    const xml = source.replace(
      "<cac:TaxTotal>",
      '<cac:PrepaidPayment><cbc:PaidAmount currencyID="AUD">1.005</cbc:PaidAmount></cac:PrepaidPayment><cac:TaxTotal>',
    );
    const out = toUbl(toJson(xml).document, { target: T114 });
    expect(out.ok ? [] : out.refusals.map((r) => r.rule)).toContain("aligned-ibrp-005");
  });

  test("aligned-ibrp-006 found by the period code's check and here is one refusal, at both", () => {
    const source = readFileSync(
      new URL("../../../vectors/converter/out/allowances-charges.xml", import.meta.url),
      "utf8",
    );
    const xml = source
      .replace(
        "<cbc:InvoiceTypeCode>380</cbc:InvoiceTypeCode>",
        "<cbc:InvoiceTypeCode>380</cbc:InvoiceTypeCode><cbc:TaxPointDate>2026-11-28</cbc:TaxPointDate>",
      )
      .replace(
        "<cac:OrderReference>",
        "<cac:InvoicePeriod><cbc:StartDate>2026-11-01</cbc:StartDate><cbc:DescriptionCode>3</cbc:DescriptionCode><cbc:DescriptionCode>35</cbc:DescriptionCode></cac:InvoicePeriod><cac:OrderReference>",
      );
    // The first code is read into period.tax_point_code; the tax point date and
    // the second code are kept, so the period code's check and this one both fire.
    for (const target of ["pint-aunz@1.1.3", "pint-aunz@1.1.4"] as const) {
      const { document } = toJson(xml, { target });
      expect(document.period).toEqual({ start: "2026-11-01", tax_point_code: "3" });
      expect(document.ext?.["org.peppol"]?.unmapped?.map((f) => f.path)).toEqual([
        "/Invoice/cbc:TaxPointDate[1]",
        "/Invoice/cac:InvoicePeriod[1]/cbc:DescriptionCode[2]",
      ]);
      const out = toUbl(document, { target });
      expect(
        out.ok ? [] : out.refusals.map((r) => [r.rule, r.reason, [...r.pointers].sort()]),
      ).toEqual([
        [
          "aligned-ibrp-006",
          "invalid_value",
          ["/ext/org.peppol/unmapped/0", "/ext/org.peppol/unmapped/1"],
        ],
        ["ibr-sr-49", "invalid_value", ["/ext/org.peppol/unmapped/1"]],
      ]);
    }
  });
});
