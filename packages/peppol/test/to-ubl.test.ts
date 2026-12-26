/**
 * toUbl: Bookkee JSON → UBL, send-strict.
 *
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { checkArithmetic } from "../src/arithmetic";
import type { BookkeeDocument, PaymentMeans } from "../src/document";
import { toJson } from "../src/to-json";
import {
  hasIncludesGstStatement,
  isIgnorableFailure,
  type Refusal,
  type ToUblOptions,
  type ToUblResult,
  toUbl,
} from "../src/to-ubl";
import { VECTORS } from "./helpers";

interface Vector {
  document: BookkeeDocument;
  options: ToUblOptions;
}

function vector(name: string): Vector {
  return JSON.parse(readFileSync(new URL(`converter/${name}.json`, VECTORS), "utf8"));
}

const TARGET: ToUblOptions = { target: "pint-aunz@1.1.4" };

/** A valid document from a vector, changed by `change`. */
function doc(name: string, change: (d: BookkeeDocument) => void = () => {}): BookkeeDocument {
  const d = structuredClone(vector(name).document);
  change(d);
  return d;
}

function ok(document: BookkeeDocument, options: ToUblOptions = TARGET): ToUblResult {
  const result = toUbl(document, options);
  if (!result.ok) throw new Error(JSON.stringify(result.refusals, null, 2));
  return result;
}

function refused(document: BookkeeDocument, options: ToUblOptions = TARGET): Refusal {
  const result = toUbl(document, options);
  if (result.ok) throw new Error("expected a refusal");
  return result;
}

const rules = (r: Refusal) => r.refusals.map((x) => `${x.rule}:${x.reason}`);
/** Each refusal's rule, reason and pointers. */
const refusalsOf = (r: Refusal) => r.refusals.map((x) => [x.rule, x.reason, x.pointers]);

describe("options", () => {
  test("the target defaults to the version mandatory on the conversion date", () => {
    const d = doc("payment");
    expect(ok(d, { conversionDate: "2027-03-07" }).report.target).toBe("pint-aunz@1.1.3");
    expect(ok(d, { conversionDate: "2027-03-08" }).report.target).toBe("pint-aunz@1.1.4");
    expect(ok(d, { target: "pint-aunz@1.1.3", conversionDate: "2027-12-18" }).report.target).toBe(
      "pint-aunz@1.1.3",
    );
  });

  test("toUbl reads no clock: with neither target nor date it throws", () => {
    expect(() => toUbl(doc("payment"))).toThrow(TypeError);
    expect(() => toUbl(doc("payment"), { target: "pint-aunz@2" as never })).toThrow(RangeError);
    expect(() => toUbl(doc("payment"), { ...TARGET, ownAbn: "12345678901" })).toThrow(RangeError);
  });

  test("is pure: the same input gives the same output, and the input is not changed", () => {
    const d = doc("gst-inclusive");
    const before = JSON.stringify(d);
    expect(JSON.stringify(toUbl(d, TARGET))).toBe(JSON.stringify(toUbl(d, TARGET)));
    expect(JSON.stringify(d)).toBe(before);
  });
});

describe("refusals: every reason at once, no partial output", () => {
  test("GST-exclusive totals are tested exactly, as the validator does: a cent off is refused", () => {
    // payment: lines 179.90, net 179.90, GST 17.99, total 197.89, due 197.89.
    const withTotals = (totals: Record<string, string>) =>
      doc("payment", (d) => (d.totals = { ...d.totals, ...totals }));
    const cases = [
      // A total 0.01 off net + GST.
      [
        { total: "197.90", due: "197.90" },
        "ibr-co-15",
        "/totals/total is 197.90; the formula gives 197.89",
      ],
      // A net 0.01 off the lines (total and due follow it).
      [
        { net: "179.89", total: "197.88", due: "197.88" },
        "ibr-co-13",
        "/totals/net is 179.89; the formula gives 179.90",
      ],
      [
        { net: "179.92", total: "197.91", due: "197.91" },
        "ibr-co-13",
        "/totals/net is 179.92; the formula gives 179.90",
      ],
      // An amount due 0.01 under the total.
      [{ due: "197.88" }, "ibr-co-16", "/totals/due is 197.88; the formula gives 197.89"],
    ] as const;
    for (const [totals, rule, message] of cases) {
      const r = refused(withTotals(totals));
      expect(rules(r)).toEqual([`${rule}:arithmetic`]);
      expect(r.refusals[0]?.message).toBe(message);
    }
    // A breakdown row's taxable amount: S within 1.00 (aligned-ibrp-s-08-aunz);
    // Z, E and O exact, as the validator tests them.
    const withBase = (i: number, base: string) =>
      toUbl(
        doc("multi-rate", (d) => {
          const row = d.taxes?.[i];
          if (row) row.base = base;
        }),
        TARGET,
      );
    expect(withBase(0, "100.50").ok).toBe(true);
    expect(rules(withBase(0, "101.01") as Refusal)).toEqual(["aligned-ibrp-s-08-aunz:arithmetic"]);
    expect(rules(withBase(1, "25.01") as Refusal)).toEqual(["aligned-ibrp-z-08-aunz:arithmetic"]);
    expect(rules(withBase(2, "39.99") as Refusal)).toEqual(["aligned-ibrp-e-08-aunz:arithmetic"]);
    const outOfScope = refused(
      doc("out-of-scope-only", (d) => {
        const row = d.taxes?.[0];
        if (row) row.base = "180.50";
      }),
    );
    expect(rules(outOfScope)).toEqual(["aligned-ibrp-o-08-aunz:arithmetic"]);
    // A Z, E, G or O row's GST must be zero exactly (aligned-ibrp-{z,e,g,o}-09-aunz);
    // a standard-rated row's may be up to 1.00 from base × rate (051).
    const rowTax = (name: string, i: number, amount: string, tax: string, total: string) =>
      refused(
        doc(name, (d) => {
          const row = d.taxes?.[i];
          if (row) row.amount = amount;
          d.totals = { ...d.totals, tax, total, due: total };
        }),
      );
    expect(rules(rowTax("multi-rate", 1, "0.01", "10.01", "175.01"))).toEqual([
      "aligned-ibrp-z-09-aunz:arithmetic",
    ]);
    // 0.50 rounds to 1 in XPath, so 051 fires too; 0.49 doesn't.
    expect(rules(rowTax("multi-rate", 2, "0.50", "10.50", "175.50"))).toEqual([
      "aligned-ibrp-e-09-aunz:arithmetic",
      "aligned-ibrp-051-aunz:arithmetic",
    ]);
    expect(rules(rowTax("multi-rate", 2, "0.49", "10.49", "175.49"))).toEqual([
      "aligned-ibrp-e-09-aunz:arithmetic",
    ]);
    expect(rules(rowTax("out-of-scope-only", 0, "0.01", "0.01", "180.01"))).toEqual([
      "aligned-ibrp-o-09-aunz:arithmetic",
    ]);
    expect(rowTax("multi-rate", 1, "0.01", "10.01", "175.01").refusals[0]?.message).toBe(
      "/taxes/1/amount is 0.01; the formula gives 0.00",
    );
    // A code outside PINT A-NZ's five, such as K, fails only the code list:
    // no row rule (-08, -09 or 051) is tested for it, none named for the code.
    const asK = (adjust?: (d: BookkeeDocument) => void) =>
      doc("payment", (d) => {
        const k = { category: "GST", rate: "other", code: "K", percent: "10" } as const;
        for (const line of d.lines ?? []) line.tax = { ...k };
        for (const row of d.taxes ?? []) Object.assign(row, k);
        adjust?.(d);
      });
    const k = ok(asK());
    expect(k.xml).toContain("<cbc:ID>K</cbc:ID>");
    expect(k.xml).toMatch(/<cac:TaxSubtotal>[\s\S]*>17\.99<\/cbc:TaxAmount>/);
    const kBase = toUbl(
      asK((d) => {
        const row = d.taxes?.[0];
        if (row) {
          row.base = "181.00";
          row.amount = "19.99";
        }
        if (d.totals) d.totals = { ...d.totals, tax: "19.99", total: "199.89", due: "199.89" };
      }),
      TARGET,
    );
    const kRules = kBase.ok ? [] : kBase.refusals.map((x) => x.rule);
    expect(kRules.filter((rule) => /-08-|-09-|-051-/.test(rule))).toEqual([]);
    // ibr-co-10: the lines total a cent off the line nets.
    expect(rules(refused(withTotals({ lines: "179.91" })))[0]).toBe("ibr-co-10:arithmetic");
    // The figures as printed still convert.
    expect(ok(withTotals({})).xml).toContain(">197.89</cbc:PayableAmount>");
  });

  test("documents that are not PINT billing", () => {
    expect(rules(refused(doc("payment", (d) => (d.type = "purchase_order"))))).toEqual([
      "ibt-003:unsupported",
    ]);
    expect(rules(refused(doc("payment", (d) => (d.type = "delivery_docket"))))).toEqual([
      "ibt-003:unsupported",
    ]);
    expect(
      rules(refused(doc("payment", (d) => (d.ext = { "org.peppol": { selfBilling: true } })))),
    ).toEqual(["ibt-024:unsupported"]);
    expect(rules(refused(doc("payment", (d) => (d.type = "other"))))).toEqual([
      "ibt-003:missing_term",
    ]);
  });

  test("type codes ibr-cl-01 rejects are refused: self-billed ones as unsupported", () => {
    const withCode = (typeCode: string) =>
      doc("payment", (x) => {
        x.type = "other";
        x.ext = { "org.peppol": { typeCode } };
      });
    // Self-billed invoice, credit note and debit note: received only.
    for (const code of ["389", "261", "527"]) {
      const r = refused(withCode(code));
      // The validator fires ibr-cl-01 on the code.
      expect(rules(r)).toEqual(["ibr-cl-01:unsupported"]);
      expect(r.refusals[0]?.pointers).toEqual(["/ext/org.peppol/typeCode"]);
    }
    // A self-billed document flagged as such is refused once, as ibt-024.
    const flagged = withCode("389");
    flagged.ext = { "org.peppol": { typeCode: "389", selfBilling: true } };
    expect(rules(refused(flagged))).toEqual(["ibt-024:unsupported"]);
    // Spaces around a code are trimmed, for the root as for the check.
    expect(ok(withCode(" 381 ")).xml).toContain("<cbc:CreditNoteTypeCode>381<");
    // Not a PINT A-NZ type code: an unknown code, a blank one, two codes.
    for (const code of ["999", "", "80 82"]) {
      expect(rules(refused(withCode(code)))).toEqual(["ibr-cl-01:invalid_value"]);
    }
    // Every allowed code converts, on the root it belongs to.
    for (const code of [
      "71",
      "80",
      "82",
      "84",
      "102",
      "218",
      "219",
      "331",
      "380",
      "382",
      "383",
      "386",
      "388",
      "393",
      "395",
      "480",
      "553",
      "575",
      "623",
      "780",
      "817",
      "870",
      "875",
      "876",
      "877",
    ]) {
      expect(ok(withCode(code)).xml).toContain(`<cbc:InvoiceTypeCode>${code}<`);
    }
    for (const code of ["81", "83", "381", "396", "532"]) {
      expect(ok(withCode(code)).xml).toContain(`<cbc:CreditNoteTypeCode>${code}<`);
    }
  });

  test("an 'other' document keeps its type code; a credit-note code makes a CreditNote", () => {
    const d = doc("payment", (x) => {
      x.type = "other";
      x.ext = { "org.peppol": { typeCode: "396" } };
    });
    const out = ok(d);
    expect(out.xml).toContain("<CreditNote ");
    expect(out.xml).toContain("<cbc:CreditNoteTypeCode>396</cbc:CreditNoteTypeCode>");
    expect(ok(doc("payment", (x) => (x.type = "debit_note"))).xml).toContain(
      "<cbc:InvoiceTypeCode>383<",
    );
  });

  test("missing header terms", () => {
    const r = refused(
      doc("payment", (d) => {
        delete d.number;
        delete d.issue_date;
        delete d.currency;
        delete d.supplier?.name;
        delete d.supplier?.address?.country;
        delete d.buyer?.name;
        delete d.buyer?.address?.country;
      }),
    );
    expect(rules(r)).toEqual([
      "ibt-002:missing_term",
      "ibt-005:missing_term",
      "ibt-027:missing_term",
      "ibt-044:buyer_name_missing",
    ]);
    for (const x of r.refusals) expect(x.kind).toBe("structural");
  });

  test("missing line terms", () => {
    const r = refused(
      doc("allowances-charges", (d) => {
        const line = d.lines?.[1] as NonNullable<BookkeeDocument["lines"]>[number];
        delete line.quantity;
        delete line.net;
        delete line.unit_price;
        delete line.description;
        delete line.item;
        delete line.tax?.percent;
        delete line.allowances_charges?.[0]?.amount;
      }),
    );
    expect(rules(r)).toEqual([
      "ibt-152:missing_term",
      "ibt-131:missing_term",
      "ibt-153:missing_term",
      "ibt-136:missing_term",
    ]);
  });

  test("a rated category with no rate is refused, not thrown, when the breakdown is derived", () => {
    // Standard rate on the line, no percent, no printed breakdown (ibt-152).
    const line = refused(
      doc("allowances-charges", (d) => {
        delete d.taxes;
        delete d.lines?.[0]?.tax?.percent;
      }),
    );
    // The breakdown isn't derived from it, and isn't refused as well.
    expect(rules(line)).toEqual(["ibt-152:missing_term"]);
    expect(line.refusals[0]?.pointers).toEqual(["/lines/0/tax/percent"]);
    // Z, E and G imply a rate of 0 (issue #41): it is written, and derived.
    for (const rate of ["free", "input_taxed", "export"] as const) {
      const r = ok(
        doc("allowances-charges", (d) => {
          delete d.taxes;
          for (const l of d.lines ?? []) l.tax = { category: "GST", rate };
          for (const ac of d.allowances_charges ?? []) ac.tax = { category: "GST", rate };
          d.totals = { ...d.totals, tax: "0.00", total: "160.00", due: "160.00" };
        }),
      );
      expect(
        r.report.derived.filter((x) => x.value === "0").map((x) => [x.ibt, x.pointer]),
      ).toEqual([
        ["ibt-152", "/lines/0/tax/percent"],
        ["ibt-152", "/lines/1/tax/percent"],
        ["ibt-096", "/allowances_charges/0/tax/percent"],
        ["ibt-103", "/allowances_charges/1/tax/percent"],
      ]);
      expect(r.xml).toContain("<cbc:Percent>0</cbc:Percent>");
    }
    // Category O takes no rate: the breakdown is still derived.
    const outOfScope = ok(
      doc("allowances-charges", (d) => {
        delete d.taxes;
        for (const l of d.lines ?? []) l.tax = { category: "GST", rate: "out_of_scope" };
        for (const ac of d.allowances_charges ?? [])
          ac.tax = { category: "GST", rate: "out_of_scope" };
        d.totals = { ...d.totals, tax: "0.00", total: "160.00", due: "160.00" };
      }),
    );
    expect(outOfScope.report.derived.map((x) => x.ibt)).toContain("ibg-23");
    // A document allowance (ibt-096) and charge (ibt-103) with no rate: refused
    // with the rule the validator fires, aligned-ibrp-s-06-aunz or -s-07-aunz.
    const acs = refused(
      doc("allowances-charges", (d) => {
        delete d.taxes;
        for (const ac of d.allowances_charges ?? []) delete ac.tax?.percent;
      }),
    );
    expect(rules(acs)).toEqual([
      "aligned-ibrp-s-06-aunz:missing_term",
      "aligned-ibrp-s-07-aunz:missing_term",
    ]);
    expect(acs.refusals[0]?.message).toContain("(ibt-096)");
    expect(acs.refusals[1]?.message).toContain("(ibt-103)");
    expect(acs.refusals.map((x) => x.pointers)).toEqual([
      ["/allowances_charges/0/tax/percent"],
      ["/allowances_charges/1/tax/percent"],
    ]);
    // With the breakdown printed, a document allowance or charge still needs its rate.
    const printed = refused(
      doc("allowances-charges", (d) => {
        delete d.allowances_charges?.[1]?.tax?.percent;
      }),
    );
    expect(rules(printed)).toContain("aligned-ibrp-s-07-aunz:missing_term");
    // A category no such rule covers keeps the term as the rule.
    const other = refused(
      doc("allowances-charges", (d) => {
        const ac = d.allowances_charges?.[0];
        if (ac) ac.tax = { category: "GST", rate: "other", code: "K" };
      }),
    );
    expect(rules(other)).toContain("ibt-096:missing_term");
  });

  test("missing document allowance and charge terms, and totals", () => {
    const r = refused(
      doc("allowances-charges", (d) => {
        delete d.allowances_charges?.[0]?.tax;
        delete d.allowances_charges?.[1]?.tax;
        delete d.allowances_charges?.[1]?.amount;
        d.totals = {};
        delete d.taxes;
      }),
    );
    expect(rules(r)).toEqual([
      "aligned-ibrp-032-aunz:missing_tax_category",
      "aligned-ibrp-037-aunz:missing_tax_category",
      "ibt-099:missing_term",
      "ibt-107:missing_term",
      "ibt-108:missing_term",
    ]);
  });

  test("no lines, and tax breakdowns without terms", () => {
    const r = refused(
      doc("payment", (d) => {
        d.lines = [];
        d.taxes = [{ category: "GST" }];
      }),
    );
    // No line is made from the totals; the breakdown rows still need their terms.
    expect(rules(r)).toEqual([
      "ibg-25:missing_term",
      "aligned-ibrp-047-aunz:missing_tax_category",
      "ibt-116:missing_term",
      "ibt-117:missing_term",
    ]);
  });

  test("values that aren't decimals, and characters XML can't hold", () => {
    const r = refused(
      doc("allowances-charges", (d) => {
        (d.totals as Record<string, string>).due = "1,000.00";
        (d.taxes?.[0] as unknown as Record<string, string>).percent = "ten";
        (d.lines?.[0] as Record<string, string>).quantity = "2 boxes";
        (d.allowances_charges?.[0] as unknown as Record<string, string>).percent = "10%";
        d.notes = ["bell \u0007"];
      }),
    );
    expect(rules(r)).toEqual([
      "xml-char:invalid_value",
      "decimal:not_a_decimal",
      "decimal:not_a_decimal",
      "decimal:not_a_decimal",
      "decimal:not_a_decimal",
    ]);
    expect(r.refusals[0]?.pointers).toEqual(["/notes/0"]);
  });

  test("each item figure is a decimal string with the currency's decimals, or it is refused", () => {
    const S = { category: "GST", rate: "standard", percent: "10" };
    const totals = { net: "100.00", tax: "10.00", total: "110.00", due: "110.00" };
    const oneLine = (line: object) =>
      doc("payment", (d) => {
        d.lines = [{ description: "Item", quantity: "1", ...line } as never];
        delete d.taxes;
        delete d.allowances_charges;
        d.totals = totals;
      });
    const charged = (ac: object) =>
      doc("payment", (d) => {
        d.lines = [{ description: "Item", quantity: "1", net: "100.00", tax: S } as never];
        delete d.taxes;
        d.allowances_charges = [{ kind: "charge", reason: "Freight", ...ac } as never];
        d.totals = {
          charges: "10.00",
          net: "110.00",
          tax: "11.00",
          total: "121.00",
          due: "121.00",
        };
      });
    const cases: [BookkeeDocument, string, string][] = [
      [oneLine({ total: "abc", tax: S }), "/lines/0/total", "not_a_decimal"],
      [oneLine({ net: "100.00", total: "abc", tax: S }), "/lines/0/total", "not_a_decimal"],
      [
        oneLine({ net: "100.00", tax: { ...S, amount: "abc" } }),
        "/lines/0/tax/amount",
        "not_a_decimal",
      ],
      [
        oneLine({ net: "100.00", tax: { ...S, amount: "10.001" } }),
        "/lines/0/tax/amount",
        "too_many_decimals",
      ],
      [oneLine({ net: "100.00", total: "110.005", tax: S }), "/lines/0/total", "too_many_decimals"],
      // A number, not a string: refused, never an exception.
      [oneLine({ net: "100.00", total: 110, tax: S }), "/lines/0/total", "not_a_decimal"],
      [
        oneLine({ net: "100.00", tax: { ...S, amount: 10 } }),
        "/lines/0/tax/amount",
        "not_a_decimal",
      ],
      [oneLine({ net: 100, tax: S }), "/lines/0/net", "not_a_decimal"],
      [charged({ total: "abc", tax: S }), "/allowances_charges/0/total", "not_a_decimal"],
      [
        charged({ amount: "10.00", tax: { ...S, amount: "1.005" } }),
        "/allowances_charges/0/tax/amount",
        "too_many_decimals",
      ],
      [charged({ total: 11, tax: S }), "/allowances_charges/0/total", "not_a_decimal"],
    ];
    for (const [document, pointer, reason] of cases) {
      const r = refused(document);
      expect(r.refusals.map((x) => [x.reason as string, x.pointers])).toEqual([
        [reason, [pointer]],
      ]);
    }
  });

  test("a figure that isn't a decimal hides no other refusal", () => {
    const S = { category: "GST", rate: "standard", percent: "10" } as const;
    const two = (lines: object[], totals: object) =>
      doc("payment", (d) => {
        d.lines = lines.map((l) => ({ description: "Item", quantity: "1", ...l })) as never;
        delete d.taxes;
        delete d.allowances_charges;
        d.totals = totals as never;
      });
    // The amount due is tested against the printed total all the same.
    expect(
      rules(
        refused(
          two(
            [
              { net: "100.005", tax: S },
              { net: "100.00", tax: S },
            ],
            { net: "200.00", tax: "20.00", total: "220.00", due: "5.00" },
          ),
        ),
      ),
    ).toEqual(["aligned-ibrp-005:too_many_decimals", "ibr-co-16:arithmetic"]);
    // ... but not when a figure it uses is the bad one.
    expect(
      rules(
        refused(
          two([{ net: "100.00", tax: S }], {
            net: "100.00",
            tax: "10.00",
            total: "110.00",
            paid: "x",
            due: "10.00",
          }),
        ),
      ),
    ).toEqual(["decimal:not_a_decimal"]);
    // Another line's rate, and its own checks, are still tested.
    expect(
      rules(
        refused(
          two(
            [
              { net: "100.00", tax: S, unit_price: "1.2x" },
              { net: "100.00", tax: { category: "GST", rate: "free", percent: "10" } },
              { net: "100.00", tax: { ...S, amount: "12.00" } },
            ],
            { net: "300.00", tax: "22.00", total: "322.00", due: "322.00" },
          ),
        ),
      ),
    ).toEqual([
      "decimal:not_a_decimal",
      "aligned-ibrp-z-05-aunz:invalid_value",
      "ibt-152:arithmetic",
      // The S row the GST total leaves, 22.00 for 200.00 at 10%, as with a
      // well-formed price.
      "aligned-ibrp-051-aunz:arithmetic",
      "aligned-ibrp-s-09-aunz:arithmetic",
    ]);
    // A GST label with no amount.
    expect(
      rules(
        refused({
          ...two([{ net: "100.005", tax: S }], { total: "110.00" }),
          evidence: { fields: { "/totals/tax": { status: "label_only", source_text: "GST" } } },
        }),
      ),
    ).toEqual(["aligned-ibrp-005:too_many_decimals", "ibt-110:gst_amount_unread"]);
  });

  test("amounts are never rounded: a currency with no decimals", () => {
    const r = refused(doc("payment", (d) => (d.currency = "JPY")));
    expect(r.refusals.every((x) => x.reason === "too_many_decimals")).toBe(true);
  });

  test("arithmetic refusals are the invoice's fault", () => {
    const r = refused(
      doc("allowances-charges", (d) => {
        (d.totals as Record<string, string>).lines = "150.00";
        (d.totals as Record<string, string>).allowances = "11.00";
        (d.totals as Record<string, string>).charges = "16.00";
        (d.totals as Record<string, string>).tax = "17.00";
        (d.totals as Record<string, string>).due = "100.00";
        (d.taxes?.[0] as unknown as Record<string, string>).amount = "13.00";
      }),
    );
    expect(rules(r)).toEqual([
      "ibr-co-10:arithmetic",
      "ibr-co-11:arithmetic",
      "ibr-co-12:arithmetic",
      "ibr-co-13:arithmetic",
      "ibr-co-14:arithmetic",
      "ibr-co-15:arithmetic",
      "ibr-co-16:arithmetic",
      "aligned-ibrp-051-aunz:arithmetic",
      "aligned-ibrp-s-09-aunz:arithmetic",
    ]);
    for (const x of r.refusals) expect(x.kind).toBe("invoice_invalid");
  });

  test("a category breakdown that doesn't match its lines", () => {
    const r = refused(
      doc("multi-rate", (d) => {
        (d.taxes?.[1] as unknown as Record<string, string>).base = "27.00";
        (d.totals as Record<string, string>).net = "167.00";
        (d.totals as Record<string, string>).total = "177.00";
        (d.totals as Record<string, string>).due = "177.00";
      }),
    );
    expect(rules(r)).toEqual(["ibr-co-13:arithmetic", "aligned-ibrp-z-08-aunz:arithmetic"]);
  });

  test("an electronic address with no EAS scheme", () => {
    const r = refused(
      doc("parties", (d) => {
        d.supplier = { ...d.supplier, endpoint: { scheme: "AU:ACN", value: "004085616" } };
        d.buyer = { ...d.buyer, endpoint: { value: "99000000032" } };
      }),
    );
    expect(rules(r)).toEqual(["ibr-062:invalid_value", "ibr-063:invalid_value"]);
  });
});

describe("derivations", () => {
  test("the buyer's address is the caller's own ABN when the document has none", () => {
    const d = doc("refusal-buyer-address");
    const out = ok(d, { ...TARGET, ownAbn: "99 000 000 032" });
    expect(out.xml).toContain('<cbc:EndpointID schemeID="0151">99000000032</cbc:EndpointID>');
    expect(out.xml).toContain('<cbc:CompanyID schemeID="0151">99000000032</cbc:CompanyID>');
    expect(out.report.derived.find((x) => x.ibt === "ibt-049")?.reason).toContain("own ABN");
    // A printed buyer country that differs from the option's ABN is refused
    // at the country: the option has no place in the input to point at.
    const conflict = toUbl(
      doc("refusal-buyer-address", (x) => {
        x.buyer = { ...x.buyer, address: { ...x.buyer?.address, country: "NZ" } } as never;
      }),
      { ...TARGET, ownAbn: "99 000 000 032" },
    );
    expect(conflict.ok).toBe(false);
    if (!conflict.ok) {
      expect(refusalsOf(conflict)).toEqual([
        ["ibt-055", "invalid_value", ["/buyer/address/country"]],
      ]);
      expect(conflict.refusals[0]?.message).toBe(
        "The printed country NZ differs from the ownAbn option's ABN, which is AU",
      );
    }
  });

  test("a buyer with an NZBN and no ABN gets it as legal registration, and NZ as its country", () => {
    const d = doc("payment", (x) => {
      x.buyer = {
        name: "Kauri Cafe Limited",
        identifiers: [{ scheme: "NZ:NZBN", value: "9429000000017" }],
      };
    });
    const out = ok(d, { ...TARGET, ownAbn: "99000000032" });
    expect(out.xml).toContain('<cbc:CompanyID schemeID="0088">9429000000017</cbc:CompanyID>');
    expect(out.report.derived.find((x) => x.ibt === "ibt-055")?.value).toBe("NZ");
  });

  test("countries come from the ABN or NZBN when none is printed; a conflicting one is refused", () => {
    // A printed country is a given figure: one that differs from the ABN's is
    // refused (issue #41), never overwritten.
    const conflict = refused(
      doc("payment", (d) => {
        d.supplier = { ...d.supplier, address: { ...d.supplier?.address, country: "NZ" } };
      }),
    );
    expect(refusalsOf(conflict)).toEqual([
      ["ibt-040", "invalid_value", ["/supplier/address/country", "/supplier/tax_id/value"]],
    ]);
    expect(conflict.refusals[0]?.message).toBe(
      "The printed country NZ differs from the identifier that keys the supplier, which is AU",
    );
    const out = ok(
      doc("payment", (d) => {
        delete d.supplier?.address?.country;
        delete d.buyer?.address;
      }),
    );
    expect(
      out.report.derived
        .filter((x) => x.ibt === "ibt-040" || x.ibt === "ibt-055")
        .map((x) => x.value),
    ).toEqual(["AU", "AU"]);
    // A buyer with no address gets a PostalAddress holding only its country.
    expect(out.xml).toMatch(
      /<cac:AccountingCustomerParty>[\s\S]*<cac:PostalAddress>\s*<cac:Country>/,
    );
    // With no ABN or NZBN, the printed country stands; with none at all, it is refused.
    const foreign = ok(
      doc("payment", (d) => {
        d.supplier = {
          ...d.supplier,
          tax_id: undefined,
          endpoint: { scheme: "9925", value: "BE0123456789" },
          address: { country: "BE" },
        };
      }),
    );
    expect(foreign.xml).toContain("<cbc:IdentificationCode>BE</cbc:IdentificationCode>");
    const none = refused(
      doc("payment", (d) => {
        d.buyer = { name: "Somebody", endpoint: { scheme: "9925", value: "BE0123456789" } };
      }),
    );
    expect(rules(none)).toEqual(["ibt-055:missing_term"]);
  });

  test("the buyer name from the business's own name", () => {
    const out = ok(
      doc("payment", (d) => delete d.buyer?.name),
      { ...TARGET, ownName: " Example Cafe Pty Ltd " },
    );
    expect(out.xml).toContain("<cbc:RegistrationName>Example Cafe Pty Ltd</cbc:RegistrationName>");
    expect(out.report.derived.find((x) => x.ibt === "ibt-044")?.value).toBe("Example Cafe Pty Ltd");
    expect(() => toUbl(doc("payment"), { ...TARGET, ownName: "  " })).toThrow(RangeError);
  });

  test("lines: amount-only, no price, negative price, zero quantity", () => {
    const S10 = { category: "GST", rate: "standard", percent: "10" } as const;
    const out = ok(
      doc("payment", (d) => {
        d.lines = [
          { description: "Call-out fee", net: "40.00", tax: S10 },
          { description: "Refund", net: "-15.00", tax: S10 },
          { description: "Labour", quantity: "3", net: "100.00", tax: S10 },
          {
            description: "Returned part",
            quantity: "1",
            unit_price: "-5.00",
            net: "-5.00",
            tax: S10,
          },
          { description: "Free sample", quantity: "0", net: "0.00", tax: S10 },
        ];
        d.taxes = [{ ...S10, base: "120.00", amount: "12.00" }];
        d.totals = { lines: "120.00", net: "120.00", tax: "12.00", total: "132.00", due: "132.00" };
      }),
    );
    const got = (ibt: string) =>
      out.report.derived.filter((x) => x.ibt === ibt).map((x) => `${x.pointer}=${x.value}`);
    expect(got("ibt-129")).toEqual([
      "/lines/0/quantity=1",
      "/lines/1/quantity=-1",
      "/lines/3/quantity=-1",
    ]);
    expect(got("ibt-146")).toEqual([
      "/lines/0/unit_price=40.00",
      "/lines/1/unit_price=15.00",
      "/lines/2/unit_price=33.33",
      "/lines/3/unit_price=5.00",
    ]);
    expect(out.xml).toMatch(
      /<cbc:InvoicedQuantity unitCode="EA">0<\/cbc:InvoicedQuantity>[\s\S]*?<cbc:PriceAmount currencyID="AUD">0.00</,
    );
    const bad = refused(
      doc("payment", (d) => {
        (d.lines?.[0] as NonNullable<BookkeeDocument["lines"]>[number]).quantity = "0";
        delete d.lines?.[0]?.unit_price;
      }),
    );
    expect(rules(bad)).toEqual(["ibt-129:invalid_value"]);
    const noQty = refused(doc("payment", (d) => delete d.lines?.[0]?.quantity));
    expect(rules(noQty)).toEqual(["ibt-129:missing_term"]);
  });

  test("a price needs up to 6 decimals to meet aligned-ibrp-053", () => {
    const out = ok(
      doc("payment", (d) => {
        const line = d.lines?.[0] as NonNullable<BookkeeDocument["lines"]>[number];
        line.quantity = "3000";
        delete line.unit_price;
        line.net = "179.90";
      }),
    );
    // 179.90 / 3000 = 0.059966...: 0.06 × 3000 = 180.00 is 0.10 out; 0.05997 gives 179.91.
    expect(out.report.derived.find((x) => x.ibt === "ibt-146")?.value).toBe("0.05997");
  });

  test("the tax breakdown from the lines", () => {
    const S10 = { category: "GST", rate: "standard", percent: "10" } as const;
    const S15 = { category: "GST", rate: "standard", percent: "15" } as const;
    const Z = { category: "GST", rate: "free", percent: "0" } as const;
    const O = { category: "GST", rate: "out_of_scope" } as const;
    const lines = (d: BookkeeDocument) => {
      d.lines = [
        { description: "A", quantity: "1", unit_price: "10.05", net: "10.05", tax: S10 },
        { description: "B", quantity: "1", unit_price: "10.05", net: "10.05", tax: S15 },
        { description: "C", quantity: "1", unit_price: "5.00", net: "5.00", tax: Z },
      ];
      d.allowances_charges = [{ kind: "charge", reason: "Freight", amount: "1.00", tax: S10 }];
      delete d.taxes;
    };
    const totals = (tax: string, total: string) => ({
      lines: "25.10",
      charges: "1.00",
      net: "26.10",
      tax,
      total,
      due: total,
    });
    const rowsOf = (r: ToUblResult) =>
      r.report.derived
        .filter((x) => x.ibt === "ibt-116" || x.ibt === "ibt-117")
        .map((x) => x.value);
    // S10: 11.05 × 10% = 1.105 → 1.11; S15: 10.05 × 15% = 1.5075 → 1.51; 2.62.
    // A printed 2.63 is a cent of rounding: it goes to the 15% row, whose
    // 1.5075 is nearer to rounding up (point 12: the split isn't guessed).
    const out = ok(
      doc("payment", (d) => {
        lines(d);
        d.totals = totals("2.63", "28.73");
      }),
    );
    expect(rowsOf(out)).toEqual(["11.05", "1.11", "10.05", "1.52", "5.00", "0.00"]);
    // A cent each for two; a cent down goes to the 10% row, which rounded up more.
    for (const [tax, total, s10, s15] of [
      ["2.64", "28.74", "1.12", "1.52"],
      ["2.61", "28.71", "1.10", "1.51"],
    ] as const) {
      const each = ok(
        doc("payment", (d) => {
          lines(d);
          d.totals = totals(tax, total);
        }),
      );
      expect(rowsOf(each)).toEqual(["11.05", s10, "10.05", s15, "5.00", "0.00"]);
    }
    // With no printed GST, the rows are as computed and their sum is ibt-110.
    const free = ok(
      doc("payment", (d) => {
        lines(d);
        d.totals = { lines: "25.10", charges: "1.00", net: "26.10", total: "28.72", due: "28.72" };
      }),
    );
    expect(free.report.derived.find((x) => x.ibt === "ibt-110")?.value).toBe("2.62");
    // Further than a cent a rate (5 cents, or 2.00) is no split the figures
    // set: ibg-23 at the printed GST, asking for the rows, and ibr-co-14,
    // which the rows worked from the lines fail.
    for (const [tax, total] of [
      ["2.67", "28.77"],
      ["4.62", "30.72"],
    ]) {
      const far = refused(
        doc("payment", (d) => {
          lines(d);
          d.totals = totals(tax as string, total as string);
        }),
      );
      expect(far.refusals.map((x) => [x.rule, x.reason, x.pointers])).toEqual([
        ["ibg-23", "gst_split_unknown", ["/totals/tax"]],
        ["ibr-co-14", "arithmetic", ["/totals/tax", "/lines"]],
      ]);
    }
    const fiveCents = refused(
      doc("payment", (d) => {
        lines(d);
        d.totals = totals("2.67", "28.77");
      }),
    );
    expect(fiveCents.refusals[0]?.message).toBe(
      "The GST 2.67 is 0.05 from the rates' taxable amount × rate (1.11 at 10%, 1.51 at 15%), more than rounding, a cent a rate, explains, so its split over the rates can't be derived: give the tax breakdown rows",
    );
    // Printed, the same figures are written as given.
    const printed = ok(
      doc("payment", (d) => {
        lines(d);
        d.totals = totals("2.67", "28.77");
        d.taxes = [
          { ...S10, base: "11.05", amount: "1.16" },
          { ...S15, base: "10.05", amount: "1.51" },
          { ...Z, base: "5.00", amount: "0.00" },
        ];
      }),
    );
    expect(printed.xml).toContain('<cbc:TaxAmount currencyID="AUD">1.16</cbc:TaxAmount>');
    // Equal remainders (0.50 and 3.00 exactly): a cent each for two cents.
    const later = ok(
      doc("payment", (d) => {
        d.lines = [
          { description: "A", quantity: "1", unit_price: "5.00", net: "5.00", tax: S10 },
          { description: "B", quantity: "1", unit_price: "20.00", net: "20.00", tax: S15 },
        ];
        delete d.taxes;
        d.totals = { lines: "25.00", net: "25.00", tax: "3.52", total: "28.52", due: "28.52" };
      }),
    );
    expect(later.report.derived.filter((x) => x.ibt === "ibt-117").map((x) => x.value)).toEqual([
      "0.51",
      "3.01",
    ]);
    // O: no percent; one S rate takes the printed GST.
    const outOfScope = ok(
      doc("payment", (d) => {
        d.lines = [
          { description: "A", quantity: "1", unit_price: "100.00", net: "100.00", tax: S10 },
          { description: "B", quantity: "1", unit_price: "7.00", net: "7.00", tax: O },
        ];
        delete d.taxes;
        d.totals = { lines: "107.00", net: "107.00", tax: "10.00", total: "117.00", due: "117.00" };
      }),
    );
    expect(outOfScope.xml).toMatch(/<cbc:ID>O<\/cbc:ID>\s*<cac:TaxScheme>/);
    const missingCategory = refused(
      doc("payment", (d) => {
        delete d.lines?.[0]?.tax;
        delete d.taxes;
        d.lines?.push({
          description: "Sample",
          quantity: "1",
          unit_price: "0.00",
          net: "0.00",
          tax: Z,
        });
      }),
    );
    // The category is refused alone: no knock-on ibg-23 refusal.
    expect(rules(missingCategory)).toEqual(["aligned-ibrp-050-aunz:missing_tax_category"]);
  });

  test("payment terms n/a, joined notes, derived amount due", () => {
    const out = ok(
      doc("payment", (d) => {
        delete d.due_date;
        d.payment = { means: [{ code: "30", account: { id: "12345678" } }] };
        d.notes = ["First", "Second"];
        delete d.totals?.due;
      }),
    );
    expect(out.xml).toContain("<cbc:Note>n/a</cbc:Note>");
    expect(out.xml).toContain("<cbc:Note>First\n\nSecond</cbc:Note>");
    expect(out.report.derived.map((x) => x.ibt)).toContain("ibt-115");
    expect(out.paths["/Invoice/cbc:Note[1]"]).toBe("/notes");
    // A credit note, or nothing due, needs no terms.
    const cn = ok(doc("credit-note-two-references", (d) => delete d.payment));
    expect(cn.xml).not.toContain("PaymentTerms");
    expect(() =>
      ok(
        doc("payment", (d) => {
          d.payment = { means: [{ code: "BPAY" }] };
        }),
      ),
    ).toThrow(/ibt-084/);
    expect(() =>
      ok(
        doc("payment", (d) => {
          d.payment = { means: [{ code: "XX" }] };
        }),
      ),
    ).toThrow(/ibr-cl-16/);
    // An entry with no code, no account and no BPAY details is not written.
    const bare = ok(doc("payment", (d) => (d.payment = { means: [{}] })));
    expect(bare.report.warnings.map((w) => w.code)).toContain("W_NOT_WRITTEN");
    expect(bare.xml).not.toContain("PaymentMeans");
    // A credit transfer, code given (30, 58) or derived from an account, with no
    // account identifier (ibt-084) is refused: with a code given, with the rule
    // the validator fires on it, aligned-ibrp-018; with no code, as the term.
    const noIds = [{ branch: "000000" }, { id: "", branch: "000000" }, { id: "  " }];
    const means = [
      ...noIds.map((account) => ({ account: account as { id: string } })),
      ...noIds.map((account) => ({ code: "30", account: account as { id: string } })),
      ...noIds.map((account) => ({ code: "58", account: account as { id: string } })),
      { code: "30" },
      { code: "58" },
    ];
    for (const m of means) {
      const noId = refused(doc("payment", (d) => (d.payment = { means: [m] })));
      expect(noId.refusals).toEqual([
        expect.objectContaining({
          // A missing or empty id fails aligned-ibrp-018; a blank one, 016.
          rule: !("code" in m)
            ? "ibt-084"
            : ((m as PaymentMeans).account?.id ?? "") === ""
              ? "aligned-ibrp-018"
              : "aligned-ibrp-016",
          reason: "missing_term",
          pointers: ["/payment/means/0/account/id"],
          message: expect.stringContaining("(ibt-084)"),
        }),
      ]);
    }
    // A BPAY entry needs a biller code that is not empty or blank.
    for (const [bpay, rule, pointer] of [
      [{ biller_code: "", crn: "99" }, "aligned-ibrp-016", "/payment/means/0/bpay/biller_code"],
      [{ biller_code: "  ", crn: "99" }, "aligned-ibrp-016", "/payment/means/0/bpay/biller_code"],
    ] as const) {
      const r = refused(doc("payment", (d) => (d.payment = { means: [{ code: "BPAY", bpay }] })));
      expect(r.refusals).toEqual([
        expect.objectContaining({ rule, reason: "missing_term", pointers: [pointer] }),
      ]);
    }
    // PINT does not require the CRN: a missing, empty or blank one is left out.
    for (const bpay of [
      { biller_code: "12345" },
      { biller_code: "12345", crn: "" },
      { biller_code: "12345", crn: "  " },
    ]) {
      const noCrn = ok(doc("payment", (d) => (d.payment = { means: [{ code: "BPAY", bpay }] })));
      const entry = /<cac:PaymentMeans>[\s\S]*?<\/cac:PaymentMeans>/.exec(noCrn.xml)?.[0];
      expect(entry).toContain("<cbc:ID>12345</cbc:ID>");
      expect(entry).toContain("<cbc:ID>BPAY</cbc:ID>");
      expect(entry).not.toContain("PaymentID");
    }
    // The pointer names the entry; 58 with an account id is written.
    const second = refused(
      doc("payment", (d) => {
        d.payment = {
          means: [{ code: "58", account: { id: "XX00TEST0000000001" } }, { code: "30" }],
        };
      }),
    );
    expect(second.refusals.map((x) => x.pointers)).toEqual([["/payment/means/1/account/id"]]);
    const sepa = ok(
      doc("payment", (d) => {
        d.payment = { means: [{ code: "58", account: { id: "XX00TEST0000000001" } }] };
      }),
    );
    expect(sepa.xml).toContain("<cbc:PaymentMeansCode>58</cbc:PaymentMeansCode>");
    expect(sepa.xml).toContain("<cbc:ID>XX00TEST0000000001</cbc:ID>");
    // A code that is not a credit transfer needs no account.
    const cash = ok(doc("payment", (d) => (d.payment = { means: [{ code: "10" }] })));
    expect(cash.xml).toContain("<cbc:PaymentMeansCode>10</cbc:PaymentMeansCode>");
    // With an identifier, code 30 is derived.
    const withId = ok(
      doc("payment", (d) => {
        d.payment = { means: [{ account: { id: "12345678", branch: "000000" } }] };
      }),
    );
    expect(withId.xml).toContain("<cbc:PaymentMeansCode>30</cbc:PaymentMeansCode>");
    expect(withId.report.derived.map((x) => x.ibt)).toContain("ibt-081");
  });

  // The line figures (issue #41): each line, and each document allowance or
  // charge, gives its net, GST and total in one of three forms, and toUbl
  // checks them. It works out nothing but one fixed calculation an item.
  const S10 = { category: "GST", rate: "standard", percent: "10" } as const;
  const S15 = { category: "GST", rate: "standard", percent: "15" } as const;
  const FREE = { category: "GST", rate: "free", percent: "0" } as const;
  type ItemFigures = { net?: string; total?: string; gst?: string; tax?: object };
  const linesOf = (figures: ItemFigures[]) =>
    figures.map(({ net, total, gst, tax = S10 }, k) => ({
      description: `Item ${k + 1}`,
      ...(net === undefined ? {} : { net }),
      ...(total === undefined ? {} : { total }),
      tax: gst === undefined ? tax : { ...tax, amount: gst },
    })) as BookkeeDocument["lines"];
  const figuresDoc = (
    figures: ItemFigures[],
    totals: NonNullable<BookkeeDocument["totals"]>,
    change: (d: BookkeeDocument) => void = () => {},
  ) =>
    doc("payment", (d) => {
      d.lines = linesOf(figures);
      delete d.taxes;
      d.totals = totals;
      change(d);
    });
  const amountOf = (r: ToUblResult, element: string) =>
    new RegExp(`<cbc:${element} currencyID="AUD">([^<]+)<`).exec(r.xml)?.[1];
  const valuesOf = (r: ToUblResult, ibt: string) =>
    r.report.derived.filter((x) => x.ibt === ibt).map((x) => x.value);
  const rowsOf = (r: ToUblResult) =>
    [...r.xml.matchAll(/<cac:TaxSubtotal>[\s\S]*?<\/cac:TaxSubtotal>/g)].map((m) => {
      const [, base] = /TaxableAmount[^>]*>([^<]+)</.exec(m[0]) ?? [];
      const [, amount] = /TaxAmount[^>]*>([^<]+)</.exec(m[0]) ?? [];
      return `${base}/${amount}`;
    });

  test("form A, net and rate: GST computed per line or on the subtotal both convert", () => {
    // Three lines of 0.05 at 10%: 0.03 line by line, 0.02 on the subtotal. One
    // rate, no rows: the row's GST is the GST total, under PINT's rules.
    for (const [tax, total] of [
      ["0.03", "0.18"],
      ["0.02", "0.17"],
    ] as const) {
      const out = ok(
        figuresDoc([{ net: "0.05" }, { net: "0.05" }, { net: "0.05" }], {
          net: "0.15",
          tax,
          total,
          due: total,
        }),
      );
      expect(rowsOf(out)).toEqual([`0.15/${tax}`]);
      expect(out.report.derived.find((x) => x.pointer === "/taxes/0/amount")?.reason).toBe(
        "The GST total",
      );
    }
    // A missing GST total with net and total printed is their difference;
    // with neither, taxable amount × rate (AU 10%, NZ 15%).
    const fromTotals = ok(
      figuresDoc([{ net: "0.05" }, { net: "0.05" }, { net: "0.05" }], { total: "0.17" }),
    );
    expect(valuesOf(fromTotals, "ibt-110")).toEqual(["0.02"]);
    for (const [tax, gst, total] of [
      [S10, "1.01", "11.06"],
      [S15, "1.51", "11.56"],
    ] as const) {
      const worked = ok(figuresDoc([{ net: "10.05", tax }], {}));
      expect(valuesOf(worked, "ibt-110")).toEqual([gst]);
      expect(valuesOf(worked, "ibt-112")).toEqual([total]);
    }
    // A row more than PINT's 1.00 from taxable amount × rate is refused at
    // the GST total (aligned-ibrp-051-aunz): one open rate, no rows.
    const far = refused(
      figuresDoc([{ net: "100.00" }], {
        net: "100.00",
        tax: "11.01",
        total: "111.01",
        due: "111.01",
      }),
    );
    expect(refusalsOf(far)).toEqual([
      ["aligned-ibrp-051-aunz", "arithmetic", ["/totals/tax"]],
      ["aligned-ibrp-s-09-aunz", "arithmetic", ["/totals/tax"]],
    ]);
    expect(far.refusals[0]?.message).toContain("derived from the GST total");
    // A refusal points at printed figures: a GST total worked out as the total
    // less the net points at them, one from the printed rows at the rows.
    const fromNet = refused(figuresDoc([{ net: "100.00" }], { net: "100.00", total: "111.01" }));
    expect(refusalsOf(fromNet)).toEqual([
      ["aligned-ibrp-051-aunz", "arithmetic", ["/totals/net", "/totals/total"]],
      ["aligned-ibrp-s-09-aunz", "arithmetic", ["/totals/net", "/totals/total"]],
    ]);
    const fromRows = refused(
      figuresDoc([{ net: "100.00" }], { net: "100.00", total: "111.00" }, (d) => {
        d.taxes = [{ ...S10, base: "100.00", amount: "10.00" }];
      }),
    );
    expect(refusalsOf(fromRows)).toEqual([
      ["ibr-co-15", "arithmetic", ["/totals/total", "/totals/net", "/taxes"]],
    ]);
  });

  test("form B, net and GST: the total follows, and each figure is checked", () => {
    // Two lines whose GST is given: the row is their sum, and the total the
    // net plus the GST, recorded.
    const out = ok(
      figuresDoc(
        [
          { net: "0.05", gst: "0.01" },
          { net: "0.05", gst: "0.00" },
        ],
        {},
      ),
    );
    expect(rowsOf(out)).toEqual(["0.10/0.01"]);
    expect(valuesOf(out, "ibt-110")).toEqual(["0.01"]);
    expect(valuesOf(out, "ibt-112")).toEqual(["0.11"]);
    expect(out.report.derived.filter((x) => x.ibt === "total").map((x) => x.pointer)).toEqual([
      "/lines/0/total",
      "/lines/1/total",
    ]);
    // A given total that isn't net + GST is refused at the line (ibt-131).
    const sum = refused(figuresDoc([{ net: "10.00", gst: "1.00", total: "11.01" }], {}));
    expect(refusalsOf(sum)).toEqual([
      ["ibt-131", "arithmetic", ["/lines/0/net", "/lines/0/tax/amount", "/lines/0/total"]],
    ]);
    expect(sum.refusals[0]?.message).toBe(
      "Line 1's net 10.00 + GST 1.00 is 11.00, not its total 11.01",
    );
    // Net and total give the GST, checked the same way.
    const fromTotal = ok(figuresDoc([{ net: "10.00", total: "11.00" }], {}));
    expect(valuesOf(fromTotal, "tax.amount")).toEqual(["1.00"]);
    // A given GST is within 0.01 of net × rate: display rounding only.
    ok(figuresDoc([{ net: "10.04", gst: "1.01" }], {}));
    const off = refused(figuresDoc([{ net: "10.04", gst: "1.02" }], {}));
    expect(refusalsOf(off)).toEqual([["ibt-152", "arithmetic", ["/lines/0/tax/amount"]]]);
    expect(off.refusals[0]?.message).toBe(
      "Line 1's GST is 1.02; its net 10.04 × 10% is 1.00, more than 0.01 away",
    );
    // Z, E, G and O carry 0.00.
    const free = refused(figuresDoc([{ net: "10.00", gst: "0.01", tax: FREE }], {}));
    expect(refusalsOf(free)).toEqual([["ibt-151", "arithmetic", ["/lines/0/tax/amount"]]]);
    expect(free.refusals[0]?.message).toBe("Line 1 is in category Z, with no GST; its GST is 0.01");
  });

  test("form C, total and GST or rate: the net follows", () => {
    // With the GST: net = total − GST, recorded.
    const given = ok(figuresDoc([{ total: "11.00", gst: "1.00" }], {}));
    expect(amountOf(given, "LineExtensionAmount")).toBe("10.00");
    expect(valuesOf(given, "ibt-131")).toEqual(["10.00"]);
    // With the rate: GST = total × r / (1 + r), rounded half away from zero,
    // AU 10% (1/11) and NZ 15% (3/23).
    for (const [tax, total, gst, net] of [
      [S10, "10.05", "0.91", "9.14"],
      [S15, "10.05", "1.31", "8.74"],
      [S10, "-10.05", "-0.91", "-9.14"],
    ] as const) {
      const out = ok(figuresDoc([{ total, tax }], {}));
      expect(valuesOf(out, "tax.amount")).toEqual([gst]);
      expect(valuesOf(out, "ibt-131")).toEqual([net]);
      expect(valuesOf(out, "ibt-110")).toEqual([gst]);
      expect(valuesOf(out, "ibt-112")).toEqual([total]);
    }
  });

  test("form C with only the rate: a net moves by a cent at most to meet the totals", () => {
    // Three lines of 10.05 at 10%: each 0.91 / 9.14 (exact 9.1364), 2.73 / 27.42.
    const three = [{ total: "10.05" }, { total: "10.05" }, { total: "10.05" }];
    const at = (net: string, tax: string) =>
      figuresDoc(three, { net, tax, total: "30.15", due: "30.15" });
    // Each cent goes by largest rounding remainder, then line order.
    for (const [net, tax, nets] of [
      ["27.42", "2.73", ["9.14", "9.14", "9.14"]],
      ["27.41", "2.74", ["9.13", "9.14", "9.14"]],
      ["27.39", "2.76", ["9.13", "9.13", "9.13"]],
    ] as const) {
      const out = ok(at(net, tax));
      expect(valuesOf(out, "ibt-131")).toEqual([...nets]);
      expect(rowsOf(out)).toEqual([`${net}/${tax}`]);
    }
    // A fourth cent is past what three lines can move: ibr-co-13, and the
    // printed GST isn't the lines' either, ibr-co-14: each rule that fires.
    const far = refused(at("27.38", "2.77"));
    expect(refusalsOf(far)).toEqual([
      [
        "ibr-co-13",
        "arithmetic",
        ["/totals/net", "/lines/0/total", "/lines/1/total", "/lines/2/total"],
      ],
      [
        "ibr-co-14",
        "arithmetic",
        [
          "/lines/0/total",
          "/lines/0/tax/percent",
          "/lines/1/total",
          "/lines/1/tax/percent",
          "/lines/2/total",
          "/lines/2/tax/percent",
          "/totals/tax",
        ],
      ],
    ]);
    expect(far.refusals[0]?.message).toContain(
      "sum to 27.42, each GST-inclusive amount given with only its rate taken less its GST, total × r / (1 + r) rounded; the GST-exclusive total is 27.38, 0.04 away",
    );
    // With the line total printed too, the nets fail it (ibr-co-10), and the
    // GST-exclusive total is tested against that.
    expect(
      rules(
        refused(
          figuresDoc(three, {
            lines: "27.38",
            net: "27.38",
            tax: "2.77",
            total: "30.15",
            due: "30.15",
          }),
        ),
      ),
    ).toEqual(["ibr-co-10:arithmetic", "ibr-co-14:arithmetic"]);
    // The total less the GST is met when no net is printed; the items' totals
    // less the GST with neither net nor total.
    // Each names the rule the unmoved nets would fail: net + GST = total
    // (ibr-co-15), or the GST total against the lines' GST (ibr-co-14).
    ok(figuresDoc(three, { tax: "2.74", total: "30.15" }));
    const fromTotal = refused(figuresDoc(three, { tax: "2.77", total: "30.15" }));
    expect(fromTotal.refusals[0]?.message).toContain("; the total less the GST is 27.38,");
    expect(rules(fromTotal)[0]).toBe("ibr-co-15:arithmetic");
    const fromTax = ok(figuresDoc(three, { tax: "2.74" }));
    expect(valuesOf(fromTax, "ibt-109")).toEqual(["27.41"]);
    expect(refusalsOf(refused(figuresDoc(three, { tax: "2.77" })))[0]?.[0]).toBe("ibr-co-14");
    expect(refusalsOf(refused(figuresDoc(three, { tax: "2.77" })))[0]?.[2]).toEqual([
      "/totals/tax",
      "/lines/0/total",
      "/lines/1/total",
      "/lines/2/total",
    ]);
    // A net never moves to 0.00, past its GST-inclusive amount, or to the
    // other sign: 0.01 at 10% is 0.00 / 0.01; 0.05 is 0.00 / 0.05.
    for (const [total, net, tax] of [
      ["0.01", "0.00", "0.01"],
      ["0.05", "0.06", "-0.01"],
      ["-0.01", "0.00", "-0.01"],
    ] as const) {
      const r = refused(figuresDoc([{ total }], { net, tax, total, due: total }));
      // The unmoved net leaves the printed GST off the line's too.
      expect(rules(r)).toEqual(["ibr-co-13:arithmetic", "ibr-co-14:arithmetic"]);
    }
    // Only items given with only the rate move: one given with its GST doesn't.
    const fixed = refused(
      figuresDoc([{ total: "10.05", gst: "0.91" }], {
        net: "9.13",
        tax: "0.92",
        total: "10.05",
        due: "10.05",
      }),
    );
    expect(rules(fixed)).toEqual(["ibr-co-13:arithmetic", "ibr-co-14:arithmetic"]);
  });

  test("beside printed rows, an open rate with none takes what the GST total leaves, or is refused", () => {
    const S10 = { category: "GST", rate: "standard", percent: "10" } as const;
    const S15 = { ...S10, percent: "15" } as const;
    const two = (totals: object, lines: object[] = []) =>
      doc("payment", (d) => {
        d.lines = [
          { description: "Item", quantity: "1", net: "100.00", tax: S10 },
          { description: "Item", quantity: "1", net: "200.00", tax: S15 },
          ...lines,
        ] as never;
        delete d.allowances_charges;
        d.taxes = [{ ...S10, base: "100.00", amount: "10.00" }];
        d.totals = totals as never;
      });
    const out = ok(two({ net: "300.00", tax: "40.00", total: "340.00", due: "340.00" }));
    expect(rowsOf(out)).toEqual(["100.00/10.00", "200.00/30.00"]);
    expect(out.report.derived.find((x) => x.pointer === "/taxes/1/amount")?.reason).toBe(
      "A rate with no printed row: the GST total less the printed rows and the GST of the other rates' lines",
    );
    // Beside a fixed rate with no row too: the fixed rate's GST comes off first.
    const mixed = ok(
      two({ net: "350.00", tax: "46.00", total: "396.00", due: "396.00" }, [
        {
          description: "Item",
          quantity: "1",
          net: "50.00",
          tax: { ...S10, percent: "12", amount: "6.00" },
        },
      ]),
    );
    expect(rowsOf(mixed)).toEqual(["100.00/10.00", "50.00/6.00", "200.00/30.00"]);
    // What the GST total leaves isn't the rate's: 051, at the figures it came from.
    expect(
      refusalsOf(refused(two({ net: "300.00", tax: "12.00", total: "312.00", due: "312.00" }))),
    ).toEqual([
      ["aligned-ibrp-051-aunz", "arithmetic", ["/totals/tax", "/taxes"]],
      ["aligned-ibrp-s-09-aunz", "arithmetic", ["/totals/tax", "/taxes"]],
    ]);
    // No GST total: the row is asked for.
    expect(refusalsOf(refused(two({})))).toEqual([
      ["ibg-23", "missing_term", ["/taxes", "/lines/1/tax/percent"]],
    ]);
    // Two such rates: one unknown too many; and the GST total isn't the
    // printed rows', as the would-be UBL would fail.
    expect(
      rules(
        refused(
          two({ net: "400.00", tax: "60.00", total: "460.00", due: "460.00" }, [
            { description: "Item", quantity: "1", net: "100.00", tax: { ...S10, percent: "20" } },
          ]),
        ),
      ),
    ).toEqual(["ibg-23:missing_term", "ibr-co-14:arithmetic"]);
    // A fixed rate's added row that fails 051 is refused at its items' GST.
    const fixed = refused(
      doc("payment", (d) => {
        d.lines = [
          { description: "Item", quantity: "1", net: "100.00", tax: S10 },
          ...Array.from({ length: 101 }, () => ({
            description: "Item",
            quantity: "1",
            net: "1.00",
            tax: { ...S15, amount: "0.16" },
          })),
        ] as never;
        delete d.allowances_charges;
        d.taxes = [{ ...S10, base: "100.00", amount: "10.00" }];
        d.totals = { net: "201.00", tax: "26.16", total: "227.16", due: "227.16" };
      }),
    );
    expect(fixed.refusals.map((x) => [x.rule, x.pointers.length, x.pointers[0]])).toEqual([
      ["aligned-ibrp-051-aunz", 101, "/lines/1/tax/amount"],
      ["aligned-ibrp-s-09-aunz", 101, "/lines/1/tax/amount"],
    ]);
    expect(fixed.refusals[0]?.message).toBe(
      "The tax breakdown row at 15% added from the GST of its lines: its GST is 16.16; taxable amount × rate gives 15.15",
    );
  });

  test("a tax given as null is refused, never thrown on", () => {
    const S10 = { category: "GST", rate: "standard", percent: "10" } as const;
    const one = (change: (d: BookkeeDocument) => void) =>
      doc("payment", (d) => {
        d.lines = [{ description: "Item", quantity: "1", net: "100.00", tax: S10 }] as never;
        delete d.allowances_charges;
        delete d.taxes;
        d.totals = { net: "100.00", tax: "10.00", total: "110.00", due: "110.00" };
        change(d);
      });
    expect(
      refusalsOf(refused(one((d) => ((d.lines?.[0] as { tax: unknown }).tax = null)))),
    ).toEqual([["ibt-151", "invalid_value", ["/lines/0/tax"]]]);
    for (const [kind, term] of [
      ["charge", "ibt-102"],
      ["allowance", "ibt-095"],
    ] as const) {
      const r = refused(
        one((d) => {
          d.allowances_charges = [{ kind, reason: "R", amount: "10.00", tax: null }] as never;
        }),
      );
      expect(r.refusals[0]?.rule).toBe(term);
      expect(r.refusals[0]?.pointers).toEqual(["/allowances_charges/0/tax"]);
    }
    expect(refusalsOf(refused(one((d) => (d.taxes = [null as never]))))).toEqual([
      ["ibg-23", "invalid_value", ["/taxes/0"]],
    ]);
  });

  test("a value the types require, left out, is refused as missing, never thrown on", () => {
    const at = (change: (d: Record<string, unknown>) => void) =>
      refused(doc("payment", (d) => change(d as unknown as Record<string, unknown>))).refusals.map(
        (x) => [x.rule, x.reason, x.pointers],
      );
    const party = (d: Record<string, unknown>, key: string) => d[key] as Record<string, unknown>;
    expect(at((d) => (party(d, "supplier").tax_id = { scheme: "AU:ABN" }))).toEqual([
      ["ibt-031", "missing_term", ["/supplier/tax_id/value"]],
    ]);
    expect(at((d) => (party(d, "buyer").tax_id = { scheme: "AU:ABN" }))).toEqual([
      ["ibt-048", "missing_term", ["/buyer/tax_id/value"]],
    ]);
    expect(at((d) => (party(d, "supplier").identifiers = [{ scheme: "AU:ABN" }]))).toEqual([
      ["ibt-029", "missing_term", ["/supplier/identifiers/0/value"]],
    ]);
    expect(at((d) => (d.ext = { "org.peppol": { unmapped: [{}] } }))).toEqual([
      ["type", "missing_term", ["/ext/org.peppol/unmapped/0/path"]],
      ["type", "missing_term", ["/ext/org.peppol/unmapped/0/xml"]],
    ]);
    expect(
      at((d) => (d.ext = { "org.peppol": { unmapped: [{ path: "/Invoice/cbc:Note" }] } })),
    ).toEqual([["type", "missing_term", ["/ext/org.peppol/unmapped/0/xml"]]]);
  });

  test("a document that isn't an object is refused, never thrown on", () => {
    for (const value of [null, 5, "x", [], true]) {
      const r = refused(value as never);
      expect(r.refusals.map((x) => [x.rule, x.reason, x.pointers])).toEqual([
        ["type", "invalid_value", [""]],
      ]);
    }
    // Options of null are read as none: no target, so it throws as documented.
    expect(() => toUbl(doc("payment"), null as never)).toThrow(TypeError);
    expect(refused(null as never, { target: "pint-aunz@1.1.3" }).target).toBe("pint-aunz@1.1.3");
  });

  test("a value outside the types is refused at its pointer, alone, never thrown on", () => {
    const S10 = { category: "GST", rate: "standard", percent: "10" } as const;
    const one = (change: (d: Record<string, unknown>) => void) =>
      doc("payment", (d) => {
        d.lines = [{ description: "Item", quantity: "1", net: "100.00", tax: S10 }] as never;
        delete d.allowances_charges;
        delete d.taxes;
        d.totals = { net: "100.00", tax: "10.00", total: "110.00", due: "110.00" };
        change(d as unknown as Record<string, unknown>);
      });
    const charge = (d: Record<string, unknown>, ac: object) => {
      d.allowances_charges = [{ kind: "charge", amount: "1.00", ...ac }];
      d.totals = { charges: "1.00", net: "101.00", tax: "10.10", total: "111.10", due: "111.10" };
    };
    const line = (d: Record<string, unknown>) =>
      (d.lines as Record<string, unknown>[])[0] as Record<string, unknown>;
    for (const [change, expected] of [
      [(d) => (d.lines = [null]), ["ibg-25", "/lines/0"]],
      [(d) => (d.lines = 5), ["ibg-25", "/lines"]],
      [(d) => (d.lines = "x"), ["ibg-25", "/lines"]],
      [(d) => (d.allowances_charges = [null]), ["ibg-20", "/allowances_charges/0"]],
      [(d) => charge(d, { reason: "F", tax: 5 }), ["ibt-102", "/allowances_charges/0/tax"]],
      [(d) => charge(d, { reason: 5, tax: S10 }), ["ibt-104", "/allowances_charges/0/reason"]],
      [(d) => (d.allowances_charges = "x"), ["ibg-20", "/allowances_charges"]],
      [(d) => (line(d).allowances_charges = [null]), ["ibg-27", "/lines/0/allowances_charges/0"]],
      [
        (d) => (line(d).allowances_charges = [{ kind: "allowance", amount: "1.00", tax: 5 }]),
        ["ibt-151", "/lines/0/allowances_charges/0/tax"],
      ],
      [(d) => (line(d).allowances_charges = 5), ["ibg-27", "/lines/0/allowances_charges"]],
      [(d) => (d.taxes = 5), ["ibg-23", "/taxes"]],
      [
        (d) =>
          (d.taxes = [
            { category: 5, rate: "standard", percent: "10", base: "100.00", amount: "10.00" },
          ]),
        ["ibt-118", "/taxes/0/category"],
      ],
      [(d) => (line(d).tax = 5), ["ibt-151", "/lines/0/tax"]],
      [(d) => (line(d).tax = { ...S10, category: 5 }), ["ibt-151", "/lines/0/tax/category"]],
      [(d) => (line(d).tax = { ...S10, rate: [] }), ["ibt-151", "/lines/0/tax/rate"]],
      [(d) => (line(d).description = 5), ["ibt-154", "/lines/0/description"]],
      [(d) => (line(d).item = 5), ["ibg-31", "/lines/0/item"]],
      [(d) => (line(d).item = { name: 5 }), ["ibt-153", "/lines/0/item/name"]],
      [(d) => (d.totals = 5), ["ibg-22", "/totals"]],
      [
        (d) => charge(d, { kind: "x", reason: "F", tax: S10 }),
        ["ibg-20", "/allowances_charges/0/kind"],
      ],
      [
        (d) => (line(d).allowances_charges = [{ kind: "x", amount: "1.00" }]),
        ["ibg-27", "/lines/0/allowances_charges/0/kind"],
      ],
      // Every other field: the header, parties, references, payment, notes.
      [(d) => (d.number = 5), ["ibt-001", "/number"]],
      [(d) => (d.issue_date = 5), ["ibt-002", "/issue_date"]],
      [(d) => (d.due_date = []), ["ibt-009", "/due_date"]],
      [(d) => (d.currency = 1), ["ibt-005", "/currency"]],
      [(d) => (d.notes = "x"), ["ibt-022", "/notes"]],
      [(d) => (d.notes = [5]), ["ibt-022", "/notes/0"]],
      [(d) => ((d.supplier as Record<string, unknown>).name = 5), ["ibt-027", "/supplier/name"]],
      [
        (d) => ((d.supplier as Record<string, unknown>).address = 5),
        ["ibg-05", "/supplier/address"],
      ],
      [
        (d) => ((d.supplier as Record<string, unknown>).tax_id = { value: 5 }),
        ["ibt-031", "/supplier/tax_id/value"],
      ],
      [(d) => ((d.buyer as Record<string, unknown>).name = 5), ["ibt-044", "/buyer/name"]],
      [(d) => ((d.buyer as Record<string, unknown>).address = 5), ["ibg-08", "/buyer/address"]],
      [(d) => (d.references = 5), ["type", "/references"]],
      [(d) => (d.references = { purchase_order: 5 }), ["ibt-013", "/references/purchase_order"]],
      [(d) => (d.payment = 5), ["ibg-16", "/payment"]],
      [(d) => (d.payment = { terms: 5 }), ["ibt-020", "/payment/terms"]],
      [(d) => (d.payment = { means: 5 }), ["ibg-16", "/payment/means"]],
      [(d) => (d.payment = { means: [5] }), ["ibg-16", "/payment/means/0"]],
      [
        (d) => (d.payment = { means: [{ code: "30", account: { id: 5 } }] }),
        ["ibt-084", "/payment/means/0/account/id"],
      ],
      [(d) => (line(d).id = 5), ["ibt-126", "/lines/0/id"]],
      [(d) => (line(d).unit_code = 5), ["ibt-130", "/lines/0/unit_code"]],
      [(d) => (line(d).unit = 5), ["ibt-130", "/lines/0/unit"]],
      [(d) => (line(d).tax = { ...S10, code: 5 }), ["ibt-151", "/lines/0/tax/code"]],
      // An entry left out, as an object given directly can have.
      [(d) => (d.lines as unknown[]).push(undefined), ["ibg-25", "/lines/1"]],
      [
        (d) => {
          // A hole at 0.
          const lines: unknown[] = [];
          lines[1] = (d.lines as unknown[])[0];
          d.lines = lines;
        },
        ["ibg-25", "/lines/0"],
      ],
      [(d) => (d.allowances_charges = [undefined]), ["ibg-20", "/allowances_charges/0"]],
      [
        (d) => (line(d).allowances_charges = [undefined]),
        ["ibg-27", "/lines/0/allowances_charges/0"],
      ],
      [(d) => (d.taxes = [undefined]), ["ibg-23", "/taxes/0"]],
      [(d) => (d.payment = { means: [undefined] }), ["ibg-16", "/payment/means/0"]],
      [
        (d) => ((d.supplier as Record<string, unknown>).identifiers = [undefined]),
        ["ibt-029", "/supplier/identifiers/0"],
      ],
      [(d) => (d.preceding = [undefined]), ["ibg-03", "/preceding/0"]],
      [
        (d) => (d.ext = { "org.peppol": { unmapped: [undefined] } }),
        ["type", "/ext/org.peppol/unmapped/0"],
      ],
    ] as [(d: Record<string, unknown>) => void, [string, string]][]) {
      const r = refused(one(change));
      expect(r.refusals.map((x) => [x.rule, x.reason, x.pointers])).toEqual([
        [expected[0], "invalid_value", [expected[1]]],
      ]);
    }
    // Nothing that reads the bad value is refused: a line's net check reads
    // its allowances, and a party's endpoint and country can come from its
    // tax id or identifiers.
    const priced = refused(
      one((d) => {
        Object.assign(line(d), {
          unit_price: "110.00",
          allowances_charges: [5],
        });
      }),
    );
    expect(refusalsOf(priced)).toEqual([
      ["ibg-27", "invalid_value", ["/lines/0/allowances_charges/0"]],
    ]);
    for (const [name, change, at] of [
      [
        "amount-only-lines",
        (d: Record<string, unknown>) => ((d.supplier as Record<string, unknown>).tax_id = 5),
        "/supplier/tax_id",
      ],
      [
        "nz-seller",
        (d: Record<string, unknown>) =>
          ((d.supplier as Record<string, unknown>).identifiers = [null]),
        "/supplier/identifiers/0",
      ],
    ] as [string, (d: Record<string, unknown>) => void, string][]) {
      const r = refused(
        doc(name, (d) => change(d as unknown as Record<string, unknown>)),
        vector(name).options,
      );
      expect(r.refusals.map((x) => [x.reason, x.pointers])).toEqual([["invalid_value", [at]]]);
    }
    // A figure of the wrong type in the totals is not a decimal.
    for (const key of [
      "net",
      "tax",
      "total",
      "due",
      "rounding",
      "allowances",
      "charges",
      "paid",
      "lines",
    ])
      for (const value of [100, null, true, [], {}]) {
        const r = refused(one((d) => ((d.totals as Record<string, unknown>)[key] = value)));
        expect(r.refusals.map((x) => [x.reason, x.pointers])).toEqual([
          ["not_a_decimal", [`/totals/${key}`]],
        ]);
      }
  });

  test("a figure that isn't a decimal hides only the checks that use it", () => {
    const S10 = { category: "GST", rate: "standard", percent: "10" } as const;
    const withCharge = (totals: object) =>
      doc("payment", (d) => {
        d.lines = [{ description: "Item", quantity: "1", net: "100.00", tax: S10 }] as never;
        d.allowances_charges = [{ kind: "charge", reason: "F", amount: "1.00", tax: S10 }] as never;
        delete d.taxes;
        d.totals = {
          lines: "100.00",
          charges: "1.00",
          net: "100.00",
          tax: "10.00",
          total: "110.00",
          due: "110.00",
          ...totals,
        } as never;
      });
    // The paid amount is in ibr-co-16 only: ibr-co-13 is still tested.
    expect(rules(refused(withCharge({ paid: "abc" })))).toEqual([
      "decimal:not_a_decimal",
      "ibr-co-13:arithmetic",
    ]);
    // The net is in ibr-co-13: it isn't tested.
    expect(rules(refused(withCharge({ net: "1x" })))).toEqual(["decimal:not_a_decimal"]);
    // A printed row past 051 and s-09, beside a bad paid amount.
    const row = refused(
      doc("payment", (d) => {
        d.lines = [{ description: "Item", quantity: "1", net: "100.00", tax: S10 }] as never;
        delete d.allowances_charges;
        d.taxes = [{ ...S10, base: "100.00", amount: "12.00" }];
        d.totals = { net: "100.00", tax: "12.00", total: "112.00", due: "112.00", paid: "q" };
      }),
    );
    expect(rules(row)).toEqual([
      "decimal:not_a_decimal",
      "aligned-ibrp-051-aunz:arithmetic",
      "aligned-ibrp-s-09-aunz:arithmetic",
    ]);
    const L = (net: string, tax: object, extra = {}) => ({
      description: "Item",
      quantity: "1",
      net,
      tax,
      ...extra,
    });
    const of = (change: (d: BookkeeDocument) => void) =>
      refusalsOf(
        refused(
          doc("payment", (d) => {
            delete d.allowances_charges;
            delete d.taxes;
            delete d.totals;
            change(d);
          }),
        ),
      ).map(([rule, reason]) => `${rule}:${reason}`);
    const Z = { category: "GST", rate: "free", percent: "0" } as const;
    // A line's price is its own: the sums still run.
    expect(
      of((d) => {
        d.lines = [L("100.00", S10, { unit_price: "1e2" })] as never;
        d.totals = { net: "99.00" };
      }),
    ).toEqual(["decimal:not_a_decimal", "ibr-co-13:arithmetic"]);
    // A bad GST total beside printed rows: the rows' own checks run.
    expect(
      of((d) => {
        d.lines = [L("100.00", S10)] as never;
        d.taxes = [{ ...S10, base: "100.00", amount: "12.00" }];
        d.totals = { tax: "x" };
      }),
    ).toEqual([
      "decimal:not_a_decimal",
      "aligned-ibrp-051-aunz:arithmetic",
      "aligned-ibrp-s-09-aunz:arithmetic",
    ]);
    // An allowance's base is its own: ibr-co-11 and ibr-co-13 run.
    expect(
      of((d) => {
        d.lines = [L("100.00", S10)] as never;
        d.allowances_charges = [
          { kind: "allowance", reason: "D", amount: "10.00", base: "abc", percent: "10", tax: S10 },
        ];
        d.totals = { allowances: "11.00" };
      }),
    ).toEqual(["decimal:not_a_decimal", "ibr-co-11:arithmetic", "ibr-co-13:arithmetic"]);
    // A bad Z line hides the line sums and the Z rules, not the S row's.
    expect(
      of((d) => {
        d.lines = [L("1x", Z), L("100.00", S10)] as never;
        d.taxes = [
          { ...Z, base: "5.00", amount: "0.00" },
          { ...S10, base: "100.00", amount: "12.00" },
        ];
        d.totals = { lines: "106.00" };
      }),
    ).toEqual([
      "decimal:not_a_decimal",
      "aligned-ibrp-051-aunz:arithmetic",
      "aligned-ibrp-s-09-aunz:arithmetic",
    ]);
    // Too many decimals hides the checks that read the figure, as a bad one
    // does. The sum of allowances is missing whatever the amount.
    expect(
      of((d) => {
        d.lines = [L("100.00", S10)] as never;
        d.allowances_charges = [
          {
            kind: "allowance",
            reason: "D",
            amount: "12.345",
            base: "100.00",
            percent: "10",
            tax: S10,
          },
        ];
      }),
    ).toEqual(["aligned-ibrp-005:too_many_decimals", "ibt-107:missing_term"]);
    // A value outside the types hides the checks that read it: no charges
    // to sum, and no breakdown base.
    expect(
      of((d) => {
        d.lines = [L("100.00", S10)] as never;
        (d as { allowances_charges: unknown }).allowances_charges = null;
        d.taxes = [{ ...S10, base: "110.00", amount: "11.00" }];
        d.totals = {
          charges: "10.00",
          net: "110.00",
          tax: "11.00",
          total: "121.00",
          due: "121.00",
        };
      }),
    ).toEqual(["ibg-20:invalid_value"]);
    expect(
      of((d) => {
        d.lines = [L("100.00", S10)] as never;
        d.taxes = [{ ...S10, rate: 5, base: "100.00", amount: "10.00" }] as never;
      }),
    ).toEqual(["ibt-118:invalid_value"]);
    // All the totals unreadable: no sum of them is tested.
    expect(
      of((d) => {
        d.lines = [L("100.00", S10)] as never;
        (d as { totals: unknown }).totals = 5;
        d.taxes = [{ ...S10, base: "100.00", amount: "12.00" }];
      }),
    ).toEqual([
      "ibg-22:invalid_value",
      "aligned-ibrp-051-aunz:arithmetic",
      "aligned-ibrp-s-09-aunz:arithmetic",
    ]);
    // A row outside the types, first or last: its GST isn't known, so the
    // rows' sum (ibr-co-14) isn't tested. A row in its place with GST 1.00
    // would pass it.
    for (const order of [0, 1])
      expect(
        of((d) => {
          d.lines = [L("100.00", S10), L("50.00", S10)] as never;
          const row = { ...S10, base: "150.00", amount: "14.00" };
          d.taxes = (order === 0 ? [null, row] : [row, null]) as never;
          d.totals = { net: "150.00", tax: "15.00", total: "165.00", due: "165.00" };
        }),
      ).toEqual(["ibg-23:invalid_value"]);
  });

  test("a failed move names ibr-co-10 or ibr-co-13, whichever the unmoved nets fail", () => {
    const S10 = { category: "GST", rate: "standard", percent: "10" } as const;
    const at = (totals: object) =>
      doc("payment", (d) => {
        d.lines = [{ description: "Item", quantity: "1", total: "3.35", tax: S10 }] as never;
        delete d.allowances_charges;
        delete d.taxes;
        d.totals = totals as never;
      });
    // The unmoved net 3.05 is the line total, not the GST-exclusive total.
    expect(refusalsOf(refused(at({ lines: "3.05", net: "3.03" })))).toEqual([
      ["ibr-co-13", "arithmetic", ["/totals/net", "/lines/0/total"]],
    ]);
    // It is neither the line total nor, through it, ... the line total alone.
    const lines = refused(at({ lines: "3.03", net: "3.03" }));
    expect(refusalsOf(lines)).toEqual([
      ["ibr-co-10", "arithmetic", ["/totals/lines", "/lines/0/total"]],
    ]);
    expect(lines.refusals[0]?.message).toContain("the line total is 3.03");
  });

  test("with no GST total, the total less the net, and then what remains for a rate with no row", () => {
    const S10 = { category: "GST", rate: "standard", percent: "10" } as const;
    const two = (totals: object) =>
      doc("payment", (d) => {
        d.lines = [
          { description: "Item", quantity: "1", net: "100.00", tax: S10 },
          { description: "Item", quantity: "1", net: "200.00", tax: { ...S10, percent: "15" } },
        ] as never;
        delete d.allowances_charges;
        d.taxes = [{ ...S10, base: "100.00", amount: "10.00" }];
        d.totals = totals as never;
      });
    for (const totals of [
      { net: "300.00", total: "340.00", due: "340.00" },
      { total: "340.00", due: "340.00" },
    ]) {
      const out = ok(two(totals));
      expect(rowsOf(out)).toEqual(["100.00/10.00", "200.00/30.00"]);
      expect(out.report.derived.find((x) => x.pointer === "/taxes/1/amount")?.reason).toBe(
        "A rate with no printed row: the total less the GST-exclusive total, less the printed rows and the GST of the other rates' lines",
      );
    }
    expect(rules(refused(two({})))).toEqual(["ibg-23:missing_term"]);
    // A row taken from the total less the net points at the printed figures
    // it came from, never at a GST total that wasn't printed.
    for (const [totals, from] of [
      [{ net: "300.00", total: "341.01" }, ["/totals/total", "/totals/net", "/taxes"]],
      [{ total: "341.01" }, ["/totals/total", "/lines", "/taxes"]],
    ] as [object, string[]][])
      expect(refusalsOf(refused(two(totals)))).toEqual([
        ["aligned-ibrp-051-aunz", "arithmetic", from],
        ["aligned-ibrp-s-09-aunz", "arithmetic", from],
      ]);
  });

  test("a rate on an O allowance or charge: 0 is left out, any other is refused", () => {
    const O = (percent: string) => ({ category: "GST", rate: "out_of_scope", percent }) as const;
    const withAc = (kind: "allowance" | "charge", percent: string) =>
      doc("payment", (d) => {
        d.lines = [{ description: "Item", quantity: "1", net: "100.00", tax: O("0") }] as never;
        d.allowances_charges = [{ kind, reason: "R", amount: "10.00", tax: O(percent) }] as never;
        delete d.taxes;
        d.totals =
          kind === "charge"
            ? { charges: "10.00", net: "110.00", tax: "0.00", total: "110.00", due: "110.00" }
            : { allowances: "10.00", net: "90.00", tax: "0.00", total: "90.00", due: "90.00" };
      });
    expect(rules(refused(withAc("charge", "10")))).toEqual([
      "aligned-ibrp-o-07-aunz:invalid_value",
    ]);
    expect(rules(refused(withAc("allowance", "10")))).toEqual([
      "aligned-ibrp-o-06-aunz:invalid_value",
    ]);
    const out = ok(withAc("charge", "0"));
    expect(
      out.report.derived
        .filter((x) => x.pointer?.endsWith("/tax/percent"))
        .map((x) => [x.ibt, x.value]),
    ).toEqual([
      ["ibt-152", ""],
      ["ibt-103", ""],
    ]);
  });

  test("prices_include_tax, removed in 0.3.0, is refused if given, whatever its value", () => {
    const S10 = { category: "GST", rate: "standard", percent: "10" } as const;
    for (const value of [true, false]) {
      const r = refused(
        doc("payment", (d) => {
          d.lines = [{ description: "Item", quantity: "1", total: "110.00", tax: S10 }] as never;
          delete d.allowances_charges;
          delete d.taxes;
          d.totals = {
            prices_include_tax: value,
            net: "100.00",
            tax: "10.00",
            total: "110.00",
            due: "110.00",
          } as never;
        }),
      );
      expect(refusalsOf(r)).toEqual([["ibg-22", "invalid_value", ["/totals/prices_include_tax"]]]);
    }
  });
  test("zero-rated items, a rate with no printed row, sources and the 0.01 check", () => {
    const ZERO_NO_PERCENT = { category: "GST", rate: "free" };
    const OUT = { category: "GST", rate: "out_of_scope" };
    // A Z item whose net and total differ is refused at its category.
    const zDiffer = refused(
      figuresDoc([{ net: "100.00", total: "110.00", tax: ZERO_NO_PERCENT }], {}),
    );
    expect(refusalsOf(zDiffer)).toEqual([
      ["ibt-151", "arithmetic", ["/lines/0/net", "/lines/0/total"]],
    ]);
    expect(zDiffer.refusals[0]?.message).toBe(
      "Line 1 is in category Z, with no GST; its net 100.00 and total 110.00 differ by 10.00",
    );
    // A Z item given by its total: its net and GST are recorded.
    const zTotal = ok(figuresDoc([{ total: "100.00", tax: ZERO_NO_PERCENT }], {}));
    expect(valuesOf(zTotal, "ibt-131")).toEqual(["100.00"]);
    expect(valuesOf(zTotal, "tax.amount")).toEqual(["0.00"]);
    // An O item's GST comes from its category, not a percent it doesn't have;
    // ibr-co-14 names the printed figures the GST total came from.
    const oTotal = refused(
      figuresDoc([{ total: "10.00", tax: OUT }], { net: "10.00", total: "10.02" }),
    );
    expect(refusalsOf(oTotal)).toEqual([
      [
        "ibr-co-14",
        "arithmetic",
        ["/lines/0/total", "/lines/0/tax", "/totals/net", "/totals/total"],
      ],
    ]);
    // The difference of a given net and total is held to the 0.01 check.
    const gap = refused(figuresDoc([{ net: "100.00", total: "110.90" }], {}));
    expect(refusalsOf(gap)).toEqual([
      ["ibt-152", "arithmetic", ["/lines/0/net", "/lines/0/total"]],
    ]);
    expect(gap.refusals[0]?.message).toBe(
      "Line 1's GST is 10.90, its total less its net; its net 100.00 × 10% is 10.00, more than 0.01 away",
    );
    ok(figuresDoc([{ net: "100.00", total: "110.01" }], {}));
    // A rate whose items fix its GST keeps it beside a printed row for another
    // rate: its row is added, and a GST total without it is refused.
    const twoRates = (totals: object, figures: ItemFigures[]) =>
      figuresDoc(figures, totals as never, (d) => {
        d.taxes = [{ ...S10, base: "100.00", amount: "10.00" }];
      });
    const given = [
      { net: "100.00", gst: "10.00" },
      { net: "200.00", gst: "30.00", tax: S15 },
    ];
    const added = ok(twoRates({ net: "300.00", tax: "40.00", total: "340.00" }, given));
    expect(rowsOf(added)).toEqual(["100.00/10.00", "200.00/30.00"]);
    expect(
      rules(refused(twoRates({ net: "300.00", tax: "10.00", total: "310.00" }, given))),
    ).toEqual(["ibr-co-14:arithmetic"]);
    const formC = ok(twoRates({}, [{ total: "110.00" }, { total: "230.00", tax: S15 }]));
    expect(rowsOf(formC)).toEqual(["100.00/10.00", "200.00/30.00"]);
    expect(amountOf(formC, "TaxInclusiveAmount")).toBe("340.00");
    // A GST-free line beside the printed 10% row gets its 0.00 row.
    const free = ok(
      twoRates({ net: "150.00", tax: "10.00", total: "160.00" }, [
        { net: "100.00" },
        { net: "50.00", tax: FREE },
      ]),
    );
    expect(rowsOf(free)).toEqual(["100.00/10.00", "50.00/0.00"]);
    expect(free.report.derived.find((x) => x.pointer === "/taxes/1/amount")?.reason).toBe(
      "A rate with no printed row: no GST in category Z",
    );
  });

  test("a printed country that conflicts with the buyer's ABN, and a category that can't be written", () => {
    const buyer = refused(
      doc("payment", (d) => {
        d.buyer = { ...d.buyer, address: { ...d.buyer?.address, country: "NZ" } } as never;
      }),
    );
    expect(refusalsOf(buyer)).toEqual([
      ["ibt-055", "invalid_value", ["/buyer/address/country", "/buyer/tax_id/value"]],
    ]);
    // Country codes are upper-case ISO 3166-1: "au" is not AU.
    const lower = refused(
      doc("payment", (d) => {
        d.supplier = { ...d.supplier, address: { ...d.supplier?.address, country: "au" } } as never;
      }),
    );
    expect(rules(lower)).toEqual(["ibt-040:invalid_value"]);
    const other = refused(
      doc("payment", (d) => {
        (d.lines?.[0] as { tax: object }).tax = { category: "GST", rate: "other" };
      }),
    );
    expect(refusalsOf(other)).toEqual([
      ["aligned-ibrp-050-aunz", "missing_tax_category", ["/lines/0/tax"]],
    ]);
    expect(other.refusals[0]?.message).toContain("ibt-151");
  });

  test("form C with only the rate: with printed rows, each rate's items meet its row", () => {
    // 1.00 at 10% is 0.09 / 0.91; 12.50 at 15% is 1.63 / 10.87. The rows put
    // the cent at 10%, though the 15% line's remainder is larger.
    const rowsDoc = (rows: { base: string; amount: string }[], totals: object) =>
      figuresDoc([{ total: "1.00" }, { total: "12.50", tax: S15 }], totals as never, (d) => {
        d.taxes = rows.map((row, k) => ({ ...(k === 0 ? S10 : S15), ...row }));
      });
    const out = ok(
      rowsDoc(
        [
          { base: "0.92", amount: "0.08" },
          { base: "10.87", amount: "1.63" },
        ],
        { net: "11.79", tax: "1.71", total: "13.50" },
      ),
    );
    expect(valuesOf(out, "ibt-131")).toEqual(["0.92", "10.87"]);
    // A row more than a cent a line from its lines: refused at the row.
    const far = refused(
      rowsDoc(
        [
          { base: "0.93", amount: "0.07" },
          { base: "10.86", amount: "1.64" },
        ],
        { net: "11.79", tax: "1.71", total: "13.50" },
      ),
    );
    // The row's taxable amount was the target: ibt-116 is named, and the
    // printed GST-exclusive total the unmoved nets don't meet, ibr-co-13.
    expect(refusalsOf(far)).toEqual([
      ["ibt-116", "arithmetic", ["/taxes/0/base", "/lines/0/total"]],
      ["ibr-co-13", "arithmetic", ["/totals/net", "/lines"]],
    ]);
    expect(far.refusals[0]?.message).toContain(
      "nets at the rate of tax breakdown 1, less allowances and plus charges, sum to 0.91",
    );
    // A rate with no row takes what remains of the GST-exclusive total: its
    // nets meet it, and its row is its items' GST, added after the printed one.
    const rest = ok(rowsDoc([{ base: "0.92", amount: "0.08" }], { net: "11.79", tax: "1.71" }));
    expect(rowsOf(rest)).toEqual(["0.92/0.08", "10.87/1.63"]);
    expect(
      rest.report.derived.filter((x) => x.pointer?.startsWith("/taxes/1")).map((x) => x.value),
    ).toEqual(["10.87", "1.63"]);
    const restFar = refused(
      rowsDoc([{ base: "0.92", amount: "0.08" }], { net: "11.82", tax: "1.68" }),
    );
    expect(rules(restFar)).toEqual(["ibr-co-13:arithmetic", "ibr-co-14:arithmetic"]);
    expect(restFar.refusals[0]?.message).toContain(
      "nets at the rates with no printed row, less allowances and plus charges, sum to 10.87, each GST-inclusive amount given with only its rate taken less its GST, total × r / (1 + r) rounded; the GST-exclusive total less the printed rows' taxable amounts is 10.90",
    );
  });

  test("an item gives a complete form, or is refused naming what is missing", () => {
    const none = refused(figuresDoc([{ gst: "1.00" }], {}));
    expect(refusalsOf(none)).toEqual([["ibt-131", "missing_term", ["/lines/0/net"]]]);
    // A standard-rated item needs its percent, whatever its form.
    const noRate = refused(
      figuresDoc([{ total: "11.00", tax: { category: "GST", rate: "standard" } }], {}),
    );
    expect(rules(noRate)).toEqual(["ibt-152:missing_term"]);
    // With printed rows too: a refusal, never an exception.
    for (const figures of [{ net: "10.00" }, { total: "11.00" }, { net: "10.00", gst: "1.00" }]) {
      const printedRows = refused(
        figuresDoc([{ ...figures, tax: { category: "GST", rate: "standard" } }], {}, (d) => {
          d.taxes = [{ ...S10, base: "10.00", amount: "1.00" }];
        }),
      );
      expect(rules(printedRows)).toEqual(["ibt-152:missing_term"]);
    }
  });

  test("GST rate by rate: a rate whose items give their GST is their sum", () => {
    // 10%: lines with GST (fixed); 15%: a line with only its net (open); Z: 0.00.
    const mixed = (tax: string) =>
      figuresDoc(
        [
          { net: "100.00", gst: "10.00" },
          { net: "20.00", tax: S15 },
          { net: "5.00", tax: FREE },
        ],
        { net: "125.00", tax },
      );
    // One open rate: its row is the GST total less the fixed GST, held to 051.
    const out = ok(mixed("13.01"));
    expect(rowsOf(out)).toEqual(["100.00/10.00", "20.00/3.01", "5.00/0.00"]);
    expect(out.report.derived.find((x) => x.pointer === "/taxes/1/amount")?.reason).toBe(
      "The GST total less the GST of the other rates",
    );
    expect(rules(refused(mixed("14.01")))).toEqual([
      "aligned-ibrp-051-aunz:arithmetic",
      "aligned-ibrp-s-09-aunz:arithmetic",
    ]);
    // With no GST total: the fixed GST plus taxable amount × rate.
    const missing = ok(
      figuresDoc(
        [
          { net: "100.00", gst: "10.00" },
          { net: "20.05", tax: S15 },
        ],
        {},
      ),
    );
    expect(valuesOf(missing, "ibt-110")).toEqual(["13.01"]);
    // Every rate fixed: the GST total is their sum, exactly (ibr-co-14), at the
    // items' GST and the GST total.
    const sumOff = refused(
      figuresDoc(
        [
          { net: "100.00", gst: "10.00" },
          { net: "20.00", gst: "3.00", tax: S15 },
        ],
        {
          tax: "13.01",
        },
      ),
    );
    expect(refusalsOf(sumOff)).toEqual([
      ["ibr-co-14", "arithmetic", ["/lines/0/tax/amount", "/lines/1/tax/amount", "/totals/tax"]],
    ]);
    // A printed row at a fixed rate equals its items' sum (ibt-117).
    const row = refused(
      figuresDoc([{ net: "100.00", gst: "10.00" }], { tax: "10.01" }, (d) => {
        d.taxes = [{ ...S10, base: "100.00", amount: "10.01" }];
      }),
    );
    expect(refusalsOf(row)).toEqual([
      ["ibt-117", "arithmetic", ["/taxes/0/amount", "/lines/0/tax/amount"]],
    ]);
    expect(row.refusals[0]?.message).toBe(
      "Tax breakdown 1's GST is 10.01; the GST of its lines at 10%, less allowances and plus charges, sums to 10.00",
    );
    // Hundreds of items a cent off each put a derived row past 051: refused at
    // the items' GST and the GST total.
    const many = Array.from({ length: 150 }, () => ({ net: "1.00", gst: "0.11" }));
    const drift = refused(figuresDoc(many, {}));
    expect(rules(drift)).toEqual([
      "aligned-ibrp-051-aunz:arithmetic",
      "aligned-ibrp-s-09-aunz:arithmetic",
    ]);
    expect(drift.refusals[0]?.pointers).toHaveLength(150);
    expect(drift.refusals[0]?.message).toContain("derived from the GST of its lines");
  });

  test("GST rate by rate: several open rates take a cent each at most (AU and NZ)", () => {
    // 10% and 15% with only nets: 1.11 and 1.51 (2.62); a cent each for two.
    const two = (tax: string) =>
      figuresDoc([{ net: "11.05" }, { net: "10.05", tax: S15 }], { net: "21.10", tax });
    expect(rowsOf(ok(two("2.62")))).toEqual(["11.05/1.11", "10.05/1.51"]);
    expect(rowsOf(ok(two("2.64")))).toEqual(["11.05/1.12", "10.05/1.52"]);
    const far = refused(two("2.65"));
    // The rows worked from the lines fail ibr-co-14 too.
    expect(refusalsOf(far)).toEqual([
      ["ibg-23", "gst_split_unknown", ["/totals/tax"]],
      ["ibr-co-14", "arithmetic", ["/totals/tax", "/lines"]],
    ]);
    // A zero-rated row beside one rate leaves that rate alone: no split.
    const one = ok(
      figuresDoc([{ net: "11.05" }, { net: "5.00", tax: FREE }], { net: "16.05", tax: "1.20" }),
    );
    expect(rowsOf(one)).toEqual(["11.05/1.20", "5.00/0.00"]);
  });

  test("document allowances and charges take the same forms", () => {
    const charged = (charge: object, totals: NonNullable<BookkeeDocument["totals"]> = {}) =>
      figuresDoc([{ net: "100.00", gst: "10.00" }], { charges: "10.00", ...totals }, (d) => {
        d.allowances_charges = [{ kind: "charge", reason: "Freight", ...charge }];
      });
    // B: its GST counts in the rate's sum.
    const b = ok(charged({ amount: "10.00", tax: { ...S10, amount: "1.00" } }));
    expect(rowsOf(b)).toEqual(["110.00/11.00"]);
    // C with the rate: its amount is the total less the GST, written.
    const c = ok(charged({ total: "11.00", tax: S10 }));
    expect(c.xml).toMatch(/<cbc:Amount currencyID="AUD">10\.00<\/cbc:Amount>/);
    expect(valuesOf(c, "ibt-099")).toEqual(["10.00"]);
    expect(rowsOf(c)).toEqual(["110.00/11.00"]);
    // A: no GST for it, so the rate is open: the GST total takes the row.
    const a = ok(charged({ amount: "10.00", tax: S10 }, { tax: "11.00" }));
    expect(rowsOf(a)).toEqual(["110.00/11.00"]);
    // An allowance with its GST comes off the rate's sum.
    const allowance = ok(
      figuresDoc([{ net: "100.00", gst: "10.00" }], { allowances: "10.00" }, (d) => {
        d.allowances_charges = [
          {
            kind: "allowance",
            reason: "Discount",
            amount: "10.00",
            tax: { ...S10, amount: "1.00" },
          },
        ];
      }),
    );
    expect(rowsOf(allowance)).toEqual(["90.00/9.00"]);
    // One with neither amount nor total is refused.
    const none = refused(charged({ tax: S10 }));
    expect(rules(none)).toEqual(["ibt-099:missing_term"]);
  });

  test("missing totals are exact sums; a printed amount due is never rewritten", () => {
    const out = ok(
      figuresDoc(
        [
          { total: "11.00", gst: "1.00" },
          { net: "5.00", gst: "0.50" },
        ],
        {},
      ),
    );
    expect([valuesOf(out, "ibt-109"), valuesOf(out, "ibt-110"), valuesOf(out, "ibt-112")]).toEqual([
      ["15.00"],
      ["1.50"],
      ["16.50"],
    ]);
    const due = refused(
      figuresDoc([{ total: "11.00", gst: "1.00" }], { due: "12.00" }, (d) => {
        d.evidence = {
          $module: "https://bookkee.dev/schema/evidence/v1",
          fields: {
            "/totals/paid": {
              status: "label_only",
              ext: { "dev.bookkee": { label: "balance_carried" } },
            },
          },
        } as BookkeeDocument["evidence"];
      }),
    );
    expect(rules(due)).toEqual(["ibr-co-16:arithmetic"]);
    expect(due.refusals[0]?.pointers).toEqual(["/totals/due", "/lines"]);
  });

  test("the tax total is the sum of the breakdown when absent", () => {
    const out = ok(doc("multi-rate", (d) => delete d.totals?.tax));
    expect(out.report.derived.find((x) => x.ibt === "ibt-110")?.value).toBe("10.00");
  });

  test("a price worked out from a GST-inclusive line's net keeps the net's scale", () => {
    const out = ok(doc("gst-inclusive"));
    expect(out.report.derived.filter((x) => x.ibt === "ibt-146").map((x) => x.value)).toEqual([
      "100.00",
      "4.55",
      "5.00",
    ]);
    expect(out.xml).toContain(
      '<cbc:LineExtensionAmount currencyID="AUD">114.09</cbc:LineExtensionAmount>',
    );
  });

  test("checkArithmetic checks no formula with no terms", () => {
    expect(checkArithmetic({}, [], undefined)).toEqual([]);
  });

  test("the unit code from a printed unit, else EA, and a code this package doesn't know is kept", () => {
    const out = ok(
      doc("payment", (d) => {
        const line = d.lines?.[0] as NonNullable<BookkeeDocument["lines"]>[number];
        line.unit_code = "Q99";
      }),
    );
    expect(out.xml).toContain('unitCode="Q99"');
    expect(out.report.warnings.map((w) => w.code)).toEqual(["W_UNIT_CODE"]);
  });
});

describe("what toUbl writes", () => {
  const sellerTaxScheme = (xml: string) =>
    /<cac:AccountingSupplierParty>[\s\S]*?<\/cac:AccountingSupplierParty>/
      .exec(xml)?.[0]
      .match(/<cac:PartyTaxScheme>[\s\S]*?<\/cac:PartyTaxScheme>/)?.[0];
  const outOfScope = (change: (d: BookkeeDocument) => void = () => {}) =>
    doc("payment", (d) => {
      const O = { category: "GST", rate: "out_of_scope" } as const;
      for (const l of d.lines ?? []) l.tax = O;
      d.taxes = [{ ...O, base: "179.90", amount: "0.00" }];
      d.totals = { lines: "179.90", net: "179.90", tax: "0.00", total: "179.90", due: "179.90" };
      change(d);
    });

  test("the seller's GST identifier is the ABN's 11 digits, with the GST branch when given", () => {
    const spaced = (branch?: string) =>
      ok(
        doc("payment", (d) => {
          d.supplier = {
            ...d.supplier,
            tax_id: { scheme: "AU:ABN", value: "51 100 000 170" },
            identifiers: branch === undefined ? [] : [{ scheme: "AU:GST_BRANCH", value: branch }],
          };
        }),
      );
    expect(sellerTaxScheme(spaced().xml)).toContain("<cbc:CompanyID>51100000170</cbc:CompanyID>");
    expect(sellerTaxScheme(spaced("001").xml)).toContain(
      "<cbc:CompanyID>51100000170001</cbc:CompanyID>",
    );
    expect(sellerTaxScheme(spaced(" 002 ").xml)).toContain(
      "<cbc:CompanyID>51100000170002</cbc:CompanyID>",
    );
    // The buyer's ABN is written as its 11 digits too.
    const buyer = ok(
      doc("payment", (d) => {
        d.buyer = { ...d.buyer, tax_id: { scheme: "AU:ABN", value: "99 000 000 032" } };
      }),
    );
    expect(buyer.xml).toContain("<cbc:CompanyID>99000000032</cbc:CompanyID>");
    expect(buyer.xml).not.toContain("99 000 000 032");
    // A branch that is not 3 digits is not appended.
    expect(sellerTaxScheme(spaced("12").xml)).toContain(
      "<cbc:CompanyID>51100000170</cbc:CompanyID>",
    );
  });

  test("a seller whose every line and breakdown row is O gets no GST tax scheme", () => {
    const out = ok(
      outOfScope((d) => {
        d.supplier = { ...d.supplier, tax_id: { scheme: "AU:ABN", value: "51100000170" } };
      }),
    );
    expect(sellerTaxScheme(out.xml)).toBeUndefined();
    // The ABN still gives the endpoint and the legal entity identifier.
    expect(out.xml).toContain('<cbc:EndpointID schemeID="0151">51100000170</cbc:EndpointID>');
    expect(out.xml).toContain('<cbc:CompanyID schemeID="0151">51100000170</cbc:CompanyID>');
    expect(out.report.warnings).toContainEqual(
      expect.objectContaining({ code: "W_NOT_WRITTEN", pointer: "/supplier/tax_id" }),
    );
    // The buyer keeps its own.
    expect(out.xml).toContain("<cbc:CompanyID>99000000032</cbc:CompanyID>");
    // With no tax id there is nothing to leave out, and no warning.
    const none = ok(
      outOfScope((d) => {
        d.supplier = {
          ...d.supplier,
          tax_id: undefined,
          identifiers: [{ scheme: "AU:ABN", value: "51100000170" }],
        };
      }),
    );
    expect(sellerTaxScheme(none.xml)).toBeUndefined();
    expect(none.report.warnings.map((w) => w.pointer)).not.toContain("/supplier/tax_id");
    // A seller whose tax id would be its only identifier keeps it, so ibr-co-26
    // holds (ibt-029, ibt-030 or ibt-031): an overseas seller with a foreign tax id.
    const overseas = (identifiers: NonNullable<BookkeeDocument["supplier"]>["identifiers"]) =>
      ok(
        outOfScope((d) => {
          d.supplier = {
            name: "Example Overseas Supplier Ltd",
            address: { country: "GB" },
            endpoint: { scheme: "0088", value: "5060012349998" },
            tax_id: { scheme: "TAX", value: "GB123456789" },
            identifiers,
          };
        }),
      );
    const only = overseas([]);
    expect(sellerTaxScheme(only.xml)).toContain("<cbc:CompanyID>GB123456789</cbc:CompanyID>");
    expect(only.report.warnings.map((w) => w.pointer)).not.toContain("/supplier/tax_id");
    // With a seller identifier (ibt-029) as well, it is left out.
    const identified = overseas([{ scheme: "GLN", value: "5060012349998" }]);
    expect(sellerTaxScheme(identified.xml)).toBeUndefined();
    expect(identified.xml).toContain('<cbc:ID schemeID="0088">5060012349998</cbc:ID>');
    expect(identified.report.warnings).toContainEqual(
      expect.objectContaining({ code: "W_NOT_WRITTEN", pointer: "/supplier/tax_id" }),
    );
    // One line in GST scope keeps the scheme.
    const mixed = ok(
      doc("payment", (d) => {
        const line = d.lines?.[0] as NonNullable<BookkeeDocument["lines"]>[number];
        d.lines = [line, { ...line, tax: { category: "GST", rate: "out_of_scope" } }];
        d.taxes = [
          ...(d.taxes ?? []),
          { category: "GST", rate: "out_of_scope", base: "179.90", amount: "0.00" },
        ];
        d.totals = { lines: "359.80", net: "359.80", tax: "17.99", total: "377.79", due: "377.79" };
      }),
    );
    expect(sellerTaxScheme(mixed.xml)).toContain("<cbc:ID>GST</cbc:ID>");
    // O lines beside a charge at 10% fail PINT's O rules (o-11, o-14): refused.
    const charged = refused(
      outOfScope((d) => {
        d.allowances_charges = [
          {
            kind: "charge",
            reason: "Freight",
            amount: "10.00",
            tax: { category: "GST", rate: "standard", percent: "10" },
          },
        ];
        delete d.taxes;
        d.totals = {
          lines: "179.90",
          charges: "10.00",
          net: "189.90",
          tax: "1.00",
          total: "190.90",
          due: "190.90",
        };
      }),
    );
    expect(refusalsOf(charged)).toEqual([
      ["aligned-ibrp-o-11-aunz", "invalid_value", ["/lines/0/tax", "/allowances_charges/0/tax"]],
      ["aligned-ibrp-o-14-aunz", "invalid_value", ["/lines/0/tax", "/allowances_charges/0/tax"]],
    ]);
  });

  test("a credit note writes its project as a type-50 document reference and its due date in payment means", () => {
    const d = doc("credit-note-two-references", (x) => {
      x.references = { ...x.references, project: "PRJ-9" };
      x.due_date = "2027-01-12";
      x.payment = { means: [{ code: "30", account: { id: "12345678" } }] };
    });
    const out = ok(d);
    expect(out.xml).toContain("<cbc:DocumentTypeCode>50</cbc:DocumentTypeCode>");
    expect(out.xml).toContain("<cbc:PaymentDueDate>2027-01-12</cbc:PaymentDueDate>");
    expect(out.xml).not.toContain("<cbc:DueDate>");
    expect(out.xml).not.toContain("ProjectReference");
    expect(toJson(out.xml).document.references?.project).toBe("PRJ-9");
  });

  test("a credit note paid by BPAY carries its due date; a preceding reference needs a number", () => {
    const out = ok(
      doc("credit-note-two-references", (d) => {
        d.due_date = "2027-01-12";
        d.payment = {
          means: [
            { bpay: { biller_code: "123456", crn: "2001000019" } },
            { account: { id: "12345678" } },
          ],
        };
        d.preceding = [{ issue_date: "2026-11-28" }, { number: "INV-1001" }];
      }),
    );
    // BPAY, as A-NZ Guidance Note 02: code 30, the CRN, the biller code at branch BPAY.
    expect(out.xml).toMatch(
      /<cbc:PaymentMeansCode>30<\/cbc:PaymentMeansCode>\s*<cbc:PaymentDueDate>2027-01-12<\/cbc:PaymentDueDate>\s*<cbc:PaymentID>2001000019<\/cbc:PaymentID>\s*<cac:PayeeFinancialAccount>\s*<cbc:ID>123456<\/cbc:ID>\s*<cac:FinancialInstitutionBranch>\s*<cbc:ID>BPAY</,
    );
    expect(out.xml.match(/<cac:BillingReference>/g)?.length).toBe(1);
  });

  test("a credit note without preceding invoices is written, with a warning", () => {
    const out = ok(doc("credit-note-two-references", (d) => delete d.preceding));
    expect(out.report.warnings.map((w) => w.code)).toEqual(["W_NO_PRECEDING"]);
  });

  test("terms with no UBL place are reported, not invented", () => {
    const out = ok(
      doc("credit-note-two-references", (d) => {
        d.references = { sales_order: "SO-1", others: [{ type: "job", value: "J-1" }] } as never;
        d.attachments = [{ role: "source", media_type: "application/pdf", sha256: "0".repeat(64) }];
        d.payment = { reference: "CN-2001" };
        d.due_date = "2027-01-12";
        d.supplier = {
          ...d.supplier,
          identifiers: [
            { scheme: "AU:ACN", value: "004085616" },
            { scheme: "AU:ACN", value: "004085616", legal: true },
            { scheme: "AU:ABN", value: "51824753556", legal: true },
          ],
          address: { lines: ["1", "2", "3", "4"], country: "AU" },
        };
        d.delivery = { location: { id: { scheme: "AU:ACN", value: "x" } } };
      }),
    );
    expect(out.report.warnings.map((w) => w.detail)).toEqual([
      "Legal identifier scheme AU:ACN has no ISO 6523 code",
      "A sales order reference needs a purchase order reference in UBL",
      "Other references have no PINT term",
      "Attachments are references by hash; their bytes are not in the document",
      "A payment reference needs a payment means in UBL",
      "A credit note's due date is written in its payment means; there are none",
      "Identifier scheme AU:ACN has no ISO 6523 code",
      "Only the first legal identifier is written (ibr-100)",
      "More than three address lines: the rest are joined into the address line",
      "Location scheme AU:ACN has no ISO 6523 code",
    ]);
    expect(out.xml).toContain("<cbc:Line>3, 4</cbc:Line>");
  });

  test("a customer account is written as a buyer identifier once", () => {
    const out = ok(doc("parties"));
    expect(out.xml.match(/CUST-0042/g)?.length).toBe(1);
    const extra = ok(
      doc(
        "header-and-references",
        (d) => (d.references = { ...d.references, customer_account: "C-9" }),
      ),
    );
    expect(extra.xml).toContain("<cbc:ID>C-9</cbc:ID>");
  });

  test("validation-only mode only applies to a supplier with no ABN or NZBN", () => {
    const out = ok(doc("payment"), { ...TARGET, validationOnly: true });
    expect(out.validationOnly).toBe(true);
    expect(out.ignorable).toEqual([]);
    expect(out.xml).toContain('<cbc:EndpointID schemeID="0151">51824753556</cbc:EndpointID>');
  });

  test("validation-only mode leaves out ibt-034 and ibt-030, and writes no placeholder country", () => {
    const honey = doc("validation-only-no-country");
    const out = ok(honey, { ...TARGET, validationOnly: true });
    const supplier = out.xml.slice(
      out.xml.indexOf("<cac:AccountingSupplierParty>"),
      out.xml.indexOf("</cac:AccountingSupplierParty>"),
    );
    expect(supplier).toContain("<cbc:StreetName>4 Hive Lane</cbc:StreetName>");
    expect(supplier).not.toContain("EndpointID");
    expect(supplier).not.toContain("cac:Country");
    expect(supplier).not.toContain("<cbc:CompanyID");
    expect(out.ignorable.map((i) => i.rule)).toEqual([
      "ibr-081",
      "ibr-co-26",
      "aligned-ibr-001-aunz",
      "aligned-ibr-002-aunz",
      "ibr-008",
      "ibr-009",
      "ibr-cl-14",
    ]);

    // Nothing printed for the seller's address: no PostalAddress at all.
    const bare = ok(
      doc("validation-only-no-country", (d) => {
        d.supplier = {
          name: "Quokka Hollow Honey",
          identifiers: [{ scheme: "AU:ACN", value: "004085616", legal: true }],
        };
      }),
      { ...TARGET, validationOnly: true },
    );
    const bareSupplier = bare.xml.slice(
      bare.xml.indexOf("<cac:AccountingSupplierParty>"),
      bare.xml.indexOf("</cac:AccountingSupplierParty>"),
    );
    expect(bareSupplier).not.toContain("PostalAddress");
    expect(bareSupplier).not.toContain("<cbc:CompanyID");

    // A credit note's ibr-cl-14 location starts at its own root.
    const cn = ok(
      doc("validation-only-no-country", (d) => {
        d.type = "credit_note";
        delete d.due_date;
      }),
      { ...TARGET, validationOnly: true },
    );
    expect(
      cn.ignorable.at(-1)?.location?.startsWith("/CreditNote/cac:AccountingSupplierParty[1]/"),
    ).toBe(true);
  });

  test("without validation-only mode a missing seller country is refused", () => {
    const r = refused(doc("validation-only-no-country"));
    expect(rules(r)).toEqual(["ibt-034:seller_address_missing", "ibt-040:missing_term"]);
  });

  test("isIgnorableFailure matches the rule, and the location prefix when there is one", () => {
    const ignorable = [
      { rule: "ibr-081" },
      {
        rule: "ibr-cl-14",
        location:
          "/Invoice/cac:AccountingSupplierParty[1]/cac:Party[1]/cac:PostalAddress[1]/cac:Country[1]/cbc:IdentificationCode[1]",
      },
    ];
    expect(
      isIgnorableFailure(
        { rule: "ibr-081", location: "/Invoice/cac:AccountingSupplierParty[1]/cac:Party[1]" },
        ignorable,
      ),
    ).toBe(true);
    expect(
      isIgnorableFailure(
        {
          rule: "ibr-cl-14",
          location:
            "/Invoice/cac:AccountingSupplierParty[1]/cac:Party[1]/cac:PostalAddress[1]/cac:Country[1]/cbc:IdentificationCode[1]",
        },
        ignorable,
      ),
    ).toBe(true);
    expect(
      isIgnorableFailure(
        {
          rule: "ibr-cl-14",
          location:
            "/Invoice/cac:AccountingCustomerParty[1]/cac:Party[1]/cac:PostalAddress[1]/cac:Country[1]/cbc:IdentificationCode[1]",
        },
        ignorable,
      ),
    ).toBe(false);
    expect(isIgnorableFailure({ rule: "ibr-062", location: "/Invoice" }, ignorable)).toBe(false);
    expect(isIgnorableFailure({ rule: "ibr-081", location: "/Invoice" }, [])).toBe(false);
  });

  test("unmapped fragments that no longer fit are reported, not forced in", () => {
    const d = doc("payment", (x) => {
      x.ext = {
        "org.peppol": {
          unmapped: [
            {
              path: "/Invoice/cac:Delivery[1]/cbc:ActualDeliveryDate[1]",
              xml: '<cbc:ActualDeliveryDate xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">2026-11-27</cbc:ActualDeliveryDate>',
            },
            { path: "/Invoice/cbc:Nope[1]/@a", xml: 'a="1"' },
            { path: "/Invoice/cbc:ID[1]/@a", xml: "not an attribute" },
            { path: "/Invoice/cbc:ID[1]/@a", xml: 'a="&bad;"' },
            { path: "/Invoice/cbc:Note[1]", xml: "<unclosed>" },
            { path: "/Invoice/cbc:ID[1]/@Q{urn:x}b", xml: 'Q{urn:x}b="2"' },
            { path: "/Invoice/cbc:ID[1]/@xml:lang", xml: 'xml:lang="en"' },
            { path: "/Invoice/cbc:ID[1]/@c", xml: 'c="&lt;3"' },
          ],
        },
      };
    });
    const out = ok(d);
    expect(out.report.warnings.map((w) => [w.code, w.pointer])).toEqual([
      ["W_UNMAPPED_NOT_PLACED", "/ext/org.peppol/unmapped/0"],
      ["W_UNMAPPED_NOT_PLACED", "/ext/org.peppol/unmapped/1"],
      ["W_UNMAPPED_NOT_PLACED", "/ext/org.peppol/unmapped/2"],
      ["W_UNMAPPED_NOT_PLACED", "/ext/org.peppol/unmapped/3"],
      ["W_UNMAPPED_NOT_PLACED", "/ext/org.peppol/unmapped/4"],
    ]);
    expect(out.xml).toContain('<cbc:ID ns1:b="2" xml:lang="en" c="&lt;3">INV-1004</cbc:ID>');
    expect(out.report.preserved_unmapped).toBe(8);
  });

  test("unknown elements go after the known ones, in their order", () => {
    const d = doc("payment", (x) => {
      x.ext = {
        "org.peppol": {
          unmapped: [
            { path: "/Invoice/Q{urn:x}Z[1]", xml: '<Z xmlns="urn:x"/>' },
            {
              path: "/Invoice/cac:AccountingSupplierParty[1]/cac:Party[1]/Q{urn:x}A[1]",
              xml: '<A xmlns="urn:x">1</A>',
            },
          ],
        },
      };
    });
    const out = ok(d);
    expect(out.xml.trimEnd().endsWith("<ns1:Z/>\n</Invoice>")).toBe(true);
    expect(out.xml).toMatch(/<\/cac:PartyLegalEntity>\s*<ns1:A>1<\/ns1:A>\s*<\/cac:Party>/);
  });
});

describe("light invoices (prose, one price, an ABN)", () => {
  const S10 = { category: "GST", rate: "standard", percent: "10" } as const;
  // One line at 10% and a total: the rest is filled in by `change`.
  const minimal = (change: (d: BookkeeDocument) => void = () => {}) =>
    doc("payment", (d) => {
      d.lines = [{ description: "Labour and materials", net: "450.00", tax: S10 }];
      delete d.taxes;
      delete d.notes;
      d.totals = { total: "495.00" };
      change(d);
    });
  // No lines at all.
  const bare = (totals: NonNullable<BookkeeDocument["totals"]>) =>
    minimal((d) => {
      delete d.lines;
      d.totals = totals;
    });
  const values = (r: ToUblResult, ibt: string) =>
    r.report.derived.filter((x) => x.ibt === ibt).map((x) => x.value);
  // The "includes GST" statement, as layout evidence.
  const stated = (d: BookkeeDocument): BookkeeDocument => ({
    ...d,
    evidence: {
      $module: "https://bookkee.dev/schema/evidence/v1",
      fields: {
        "/totals/tax": {
          status: "label_only",
          source_text: "Total includes GST",
          origin: "layout",
          ext: { "dev.bookkee": { label: "includes_gst" } },
        },
      },
    },
  });
  const noGstShown = (d: BookkeeDocument): BookkeeDocument => ({
    ...d,
    evidence: { fields: { "/totals/tax": { status: "not_found" } } },
  });

  test("nothing the invoice doesn't state is filled in: each gap is refused (issue #41)", () => {
    // No lines: no line is made from the totals.
    expect(rules(refused(bare({ net: "450.00", tax: "45.00", total: "495.00" })))).toEqual([
      "ibg-25:missing_term",
    ]);
    // The total stated to include GST, with no GST amount: the GST isn't worked out.
    expect(rules(refused(stated(bare({ total: "495.00" }))))).toEqual([
      "ibg-25:missing_term",
      "ibt-110:missing_term",
    ]);
    // ...unless the figures give it: the total less the line nets,
    expect(values(ok(stated(minimal())), "ibt-110")).toEqual(["45.00"]);
    // or a GST-inclusive line with its rate.
    const inclusive = ok(
      stated(minimal((d) => (d.lines = [{ description: "Labour", total: "495.00", tax: S10 }]))),
    );
    expect(values(inclusive, "ibt-110")).toEqual(["45.00"]);
    // A line with no category gets none: not S from the GST, not O from a
    // page that shows no GST, not S beside a GST-free line.
    const unmarked = (d: BookkeeDocument) => {
      const line = d.lines?.[0];
      if (line) delete line.tax;
    };
    for (const document of [
      minimal((d) => {
        unmarked(d);
        d.totals = { net: "450.00", tax: "45.00", total: "495.00" };
      }),
      noGstShown(minimal(unmarked)),
      stated(
        minimal((d) => {
          unmarked(d);
          d.lines?.push({
            description: "Bread",
            net: "55.00",
            tax: { category: "GST", rate: "free", percent: "0" },
          });
        }),
      ),
    ]) {
      const r = refused(document);
      expect(rules(r)[0]).toBe("aligned-ibrp-050-aunz:missing_tax_category");
      expect(r.refusals[0]?.pointers).toEqual(["/lines/0/tax"]);
    }
  });

  test("lines that add up to the total with no GST printed: GST unknown, not none", () => {
    expect(rules(refused(minimal((d) => (d.totals = { total: "450.00" }))))).toEqual([
      "ibt-110:totals_incomplete",
    ]);
    // Out of scope lines have no GST: 0.00 is their sum.
    const outOfScope = ok(
      minimal((d) => {
        d.lines = [
          { description: "Labour", net: "450.00", tax: { category: "GST", rate: "out_of_scope" } },
        ];
        d.totals = { total: "450.00" };
      }),
    );
    expect(values(outOfScope, "ibt-110")).toEqual(["0.00"]);
  });

  test("a GST label with no amount is gst_amount_unread", () => {
    const r = refused({
      ...minimal(),
      evidence: { fields: { "/totals/tax": { status: "label_only", source_text: "GST" } } },
    });
    expect(r.refusals.map((x) => `${x.rule}:${x.reason}:${x.kind}`)).toEqual([
      "ibt-110:gst_amount_unread:structural",
    ]);
  });

  test("a GST label with no amount beside lines with no category: each is refused", () => {
    const label = { fields: { "/totals/tax": { status: "label_only", source_text: "GST" } } };
    // Lines with no category whose nets add up to the total: gst_amount_unread,
    // not totals_incomplete as well, and each line's category is refused too:
    // one refusal never hides another.
    for (const total of ["179.90", "197.89"]) {
      const r = refused({
        ...doc("payment", (d) => {
          delete d.taxes;
          for (const l of d.lines ?? []) delete l.tax;
          d.totals = { total };
        }),
        evidence: label,
      });
      expect(rules(r)).toEqual([
        "aligned-ibrp-050-aunz:missing_tax_category",
        "ibt-110:gst_amount_unread",
      ]);
    }
    // Standard-rate lines: no totals_incomplete either.
    const standard = refused({
      ...doc("payment", (d) => {
        delete d.taxes;
        d.totals = { total: "197.89" };
      }),
      evidence: label,
    });
    expect(rules(standard)).toEqual(["ibt-110:gst_amount_unread"]);
  });

  test("a printed amount due is checked as given: no paid amount or carried balance is inferred", () => {
    const paidLabel = (label: string) => ({
      fields: { "/totals/paid": { status: "label_only", ext: { "dev.bookkee": { label } } } },
    });
    const three = (due: string, paid?: string) =>
      minimal(
        (d) =>
          (d.totals = {
            net: "450.00",
            tax: "45.00",
            total: "495.00",
            due,
            ...(paid === undefined ? {} : { paid }),
          }),
      );
    // A payment or carried-balance label, a due of 0.00, or one above the
    // total: no label decides a figure (issue #41), and the due is refused.
    for (const document of [
      { ...three("295.00"), evidence: paidLabel("payment") },
      { ...three("615.00"), evidence: paidLabel("balance_carried") },
      three("600.00"),
      three("0.00"),
    ]) {
      const r = refused(document);
      expect(refusalsOf(r)).toEqual([
        ["ibr-co-16", "arithmetic", ["/totals/due", "/totals/total"]],
      ]);
      expect(r.warnings).toEqual([]);
    }
    // A printed paid amount is written as given.
    const paid = ok(three("295.00", "200.00"));
    expect(values(paid, "ibt-113")).toEqual([]);
    expect(paid.xml).toContain('<cbc:PrepaidAmount currencyID="AUD">200.00</cbc:PrepaidAmount>');
    // An amount due equal to the total: no paid amount is written.
    const unpaid = ok(three("495.00"));
    expect(unpaid.xml).not.toContain("PrepaidAmount");
  });

  test("only label_only evidence labelled includes_gst is the statement", () => {
    const evidence = (status: string, label: string) => ({
      fields: { "/totals/tax": { status, ext: { "dev.bookkee": { label } } } },
    });
    const base = minimal();
    expect(hasIncludesGstStatement(stated(base))).toBe(true);
    expect(hasIncludesGstStatement(base)).toBe(false);
    expect(hasIncludesGstStatement({ ...base, evidence: evidence("found", "includes_gst") })).toBe(
      false,
    );
    expect(hasIncludesGstStatement({ ...base, evidence: evidence("label_only", "payment") })).toBe(
      false,
    );
    expect(hasIncludesGstStatement({ ...base, evidence: {} })).toBe(false);
  });

  test("the third total from the other two", () => {
    const tax = ok(minimal((d) => (d.totals = { net: "450.00", total: "495.00" })));
    expect(values(tax, "ibt-110")).toEqual(["45.00"]);
    const total = ok(minimal((d) => (d.totals = { net: "450.00", tax: "45.00" })));
    expect(values(total, "ibt-112")).toEqual(["495.00"]);
    // A GST more than PINT's 1.00 from the line's net × rate: refused at the GST.
    const odd = refused(
      minimal((d) => (d.totals = { net: "450.00", tax: "40.00", total: "490.00" })),
    );
    expect(refusalsOf(odd)).toEqual([
      ["aligned-ibrp-051-aunz", "arithmetic", ["/totals/tax"]],
      ["aligned-ibrp-s-09-aunz", "arithmetic", ["/totals/tax"]],
    ]);
  });

  test("the invoice number from the caller's id, the document id, else n/a", () => {
    const three = (d: BookkeeDocument) => {
      delete d.number;
      d.totals = { net: "450.00", tax: "45.00", total: "495.00" };
    };
    expect(values(ok(minimal(three), { ...TARGET, id: "doc-1" }), "ibt-001")).toEqual(["doc-1"]);
    expect(
      values(
        ok(
          minimal((d) => {
            three(d);
            d.id = "doc-2";
          }),
        ),
        "ibt-001",
      ),
    ).toEqual(["doc-2"]);
    const none = ok(minimal(three));
    expect(none.xml).toContain("<cbc:ID>n/a</cbc:ID>");
    expect(() => toUbl(minimal(three), { ...TARGET, id: " " })).toThrow(RangeError);
  });
});

describe("base quantity (ibt-149, ibt-150)", () => {
  type L = NonNullable<BookkeeDocument["lines"]>[number];
  const line0 = (d: BookkeeDocument) => d.lines?.[0] as L;
  const price = (xml: string) => xml.match(/<cac:Price>[\s\S]*?<\/cac:Price>/)?.[0] ?? "";

  test("a price per 100 is written with its base quantity, in the line's unit", () => {
    const out = ok(
      doc("payment", (d) => {
        line0(d).unit_price = "8995";
        line0(d).base_quantity = "100";
      }),
    );
    expect(price(out.xml)).toContain('<cbc:BaseQuantity unitCode="EA">100</cbc:BaseQuantity>');
    expect(out.report.derived.filter((x) => x.ibt === "ibt-150")).toEqual([
      expect.objectContaining({ value: "EA", pointer: "/lines/0/base_unit_code" }),
    ]);
    const given = ok(
      doc("payment", (d) => {
        line0(d).unit_price = "8995";
        line0(d).base_quantity = "100";
        line0(d).base_unit_code = "EA";
      }),
    );
    expect(given.report.derived.some((x) => x.ibt === "ibt-150")).toBe(false);
    const back = toJson(given.xml).document.lines?.[0];
    expect([back?.unit_price, back?.base_quantity, back?.base_unit_code]).toEqual([
      "8995",
      "100",
      "EA",
    ]);
  });

  test("no base quantity writes none", () => {
    expect(price(ok(doc("payment")).xml)).not.toContain("BaseQuantity");
  });

  test("a base quantity of zero or below is refused (ibr-087)", () => {
    for (const base of ["0", "-1", "0.000"]) {
      const bad = refused(
        doc("payment", (d) => {
          line0(d).base_quantity = base;
        }),
      );
      expect(rules(bad)).toEqual(["ibr-087:invalid_value"]);
      expect(bad.refusals[0]?.pointers).toEqual(["/lines/0/base_quantity"]);
    }
  });

  test("a base quantity unit other than the quantity unit is refused (ibr-088)", () => {
    const bad = refused(
      doc("payment", (d) => {
        line0(d).base_quantity = "1";
        line0(d).base_unit_code = "HUR";
      }),
    );
    expect(rules(bad)).toEqual(["ibr-088:invalid_value"]);
    // The unit code compared is the one written: mapped from the unit, else EA.
    const mapped = refused(
      doc("payment", (d) => {
        delete line0(d).unit_code;
        line0(d).unit = "hrs";
        line0(d).base_quantity = "1";
        line0(d).base_unit_code = "EA";
      }),
    );
    expect(rules(mapped)).toEqual(["ibr-088:invalid_value"]);
    expect(mapped.refusals[0]?.message).toContain("its quantity unit is HUR");
  });

  test("a base quantity needs a quantity", () => {
    const bad = refused(
      doc("payment", (d) => {
        delete line0(d).quantity;
        delete line0(d).unit_price;
        line0(d).base_quantity = "100";
      }),
    );
    expect(rules(bad)).toEqual(["ibt-129:missing_term"]);
  });

  test("a base quantity that isn't a decimal is refused", () => {
    const bad = refused(
      doc("payment", (d) => {
        line0(d).base_quantity = "ten";
      }),
    );
    expect(rules(bad)).toEqual(["decimal:not_a_decimal"]);
    expect(bad.refusals[0]?.pointers).toEqual(["/lines/0/base_quantity"]);
  });

  test("the line net is quantity × price ÷ base quantity (aligned-ibrp-053)", () => {
    // 2 × 89.95 is 179.90; a price per 100 left out of the base quantity is 100 times too much.
    const per100 = refused(
      doc("payment", (d) => {
        line0(d).unit_price = "8995";
      }),
    );
    expect(rules(per100)).toEqual(["aligned-ibrp-053:arithmetic"]);
    expect(per100.refusals[0]?.message).toBe(
      "Line 1's net is 179.90; quantity × price + charges − allowances gives 17990.00",
    );
    const off = refused(
      doc("payment", (d) => {
        line0(d).unit_price = "9000";
        line0(d).base_quantity = "100";
      }),
    );
    expect(off.refusals[0]?.message).toBe(
      "Line 1's net is 179.90; quantity × price ÷ base quantity + charges − allowances gives 180.00",
    );
    expect(rules(off)).toEqual(["aligned-ibrp-053:arithmetic"]);
  });

  test("a GST-inclusive line's price is worked out per base quantity", () => {
    const out = ok(
      doc("gst-inclusive", (d) => {
        (d.lines?.[1] as L).base_quantity = "2";
      }),
    );
    expect(
      out.report.derived.find((x) => x.ibt === "ibt-146" && x.pointer === "/lines/1/unit_price"),
    ).toEqual(
      expect.objectContaining({
        value: "9.09",
        reason: "No price: the net ÷ the quantity × the base quantity",
      }),
    );
  });

  test("a credit note line carries the base quantity too", () => {
    const out = ok(
      doc("credit-note-two-references", (d) => {
        line0(d).unit_price = "600.00"; // 50.00 a box is 600.00 a dozen
        line0(d).base_quantity = "12";
      }),
    );
    expect(out.xml).toMatch(
      /<cac:CreditNoteLine>[\s\S]*<cbc:BaseQuantity unitCode="XBX">12<\/cbc:BaseQuantity>/,
    );
  });
});
