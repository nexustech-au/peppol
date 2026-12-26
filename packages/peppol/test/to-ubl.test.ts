/**
 * toUbl: Bookkee JSON → UBL, send-strict.
 *
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { checkArithmetic, exactExclusiveOf } from "../src/arithmetic";
import { type Decimal, format } from "../src/decimal";
import type { BookkeeDocument, PaymentMeans } from "../src/document";
import { toJson } from "../src/to-json";
import {
  hasIncludesGstStatement,
  isIgnorableFailure,
  MINIMAL_ITEM_NAME,
  type Refusal,
  summaryOf,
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
    expect(rules(rowTax("multi-rate", 2, "0.50", "10.50", "175.50"))).toEqual([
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
    expect(rules(line)).toEqual(["ibt-152:missing_term", "ibg-23:missing_term"]);
    expect(line.refusals[0]?.pointers).toEqual(["/lines/0/tax/percent"]);
    // The same for every category that needs a rate (E, Z, G), not O.
    for (const rate of ["free", "input_taxed", "export"] as const) {
      const r = refused(
        doc("allowances-charges", (d) => {
          delete d.taxes;
          for (const l of d.lines ?? []) l.tax = { category: "GST", rate };
        }),
      );
      // The breakdown is not derived from a line with no rate either.
      expect(rules(r)).toEqual([
        "ibt-152:missing_term",
        "ibt-152:missing_term",
        "ibg-23:missing_term",
      ]);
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
      "ibg-23:missing_term",
    ]);
    expect(acs.refusals[0]?.message).toContain("(ibt-096)");
    expect(acs.refusals[1]?.message).toContain("(ibt-103)");
    for (const [rate, code] of [
      ["free", "z"],
      ["input_taxed", "e"],
      ["export", "g"],
    ] as const) {
      const r = refused(
        doc("allowances-charges", (d) => {
          delete d.taxes;
          for (const ac of d.allowances_charges ?? []) ac.tax = { category: "GST", rate };
        }),
      );
      expect(rules(r).slice(0, 2)).toEqual([
        `aligned-ibrp-${code}-06-aunz:missing_term`,
        `aligned-ibrp-${code}-07-aunz:missing_term`,
      ]);
    }
    expect(acs.refusals.map((x) => x.pointers)).toEqual([
      ["/allowances_charges/0/tax/percent"],
      ["/allowances_charges/1/tax/percent"],
      ["/taxes"],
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
      "ibg-23:missing_term",
      "ibt-109:missing_term",
      "ibt-112:missing_term",
    ]);
  });

  test("no lines, and tax breakdowns without terms", () => {
    const r = refused(
      doc("payment", (d) => {
        d.lines = [];
        d.taxes = [{ category: "GST" }];
      }),
    );
    // The line is made from the totals; the breakdown rows still need their terms.
    expect(rules(r)).toEqual([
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

  test("countries come from the ABN or NZBN, over what is printed", () => {
    const out = ok(
      doc("payment", (d) => {
        d.supplier = { ...d.supplier, address: { ...d.supplier?.address, country: "NZ" } };
        delete d.buyer?.address;
      }),
    );
    expect(out.report.warnings.map((w) => w.code)).toEqual(["W_COUNTRY"]);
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
    // set: ibg-23 at the printed GST, asking for the rows, with no knock-on
    // ibr-co-14 on rows the library didn't write.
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
      ]);
    }
    const fiveCents = refused(
      doc("payment", (d) => {
        lines(d);
        d.totals = totals("2.67", "28.77");
      }),
    );
    expect(fiveCents.refusals[0]?.message).toBe(
      "The GST 2.67 is 0.05 from the sum of the rows' taxable amount × rate, 2.62, more than rounding, a cent a rate, explains, so its split over the rates can't be derived: give the tax breakdown rows",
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
    // gst_split_unknown stands alone: no knock-on ibg-23 refusal.
    expect(rules(missingCategory)).toEqual(["aligned-ibrp-050-aunz:gst_split_unknown"]);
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

  // GST-inclusive documents (issue #12, the owner's decision): the given net, GST
  // and total are written as given and tested, never changed.
  const S10 = { category: "GST", rate: "standard", percent: "10" } as const;
  const S15 = { category: "GST", rate: "standard", percent: "15" } as const;
  const FREE = { category: "GST", rate: "free", percent: "0" } as const;
  type Tx = typeof S10 | typeof S15 | typeof FREE;
  const inclusiveLines = (unit: string, n: number, tax: Tx = S10) =>
    Array.from({ length: n }, (_, k) => ({
      description: `Item ${k + 1}`,
      quantity: "1",
      unit_price: unit,
      net: unit,
      tax,
    }));
  const inclusiveDoc = (
    lines: ReturnType<typeof inclusiveLines>,
    totals: Partial<NonNullable<BookkeeDocument["totals"]>>,
    change: (d: BookkeeDocument) => void = () => {},
  ) =>
    doc("payment", (d) => {
      d.lines = lines;
      delete d.taxes;
      d.totals = { prices_include_tax: true, ...totals };
      change(d);
    });
  const amountOf = (r: ToUblResult, element: string) =>
    new RegExp(`<cbc:${element} currencyID="AUD">([^<]+)<`).exec(r.xml)?.[1];
  const valuesOf = (r: ToUblResult, ibt: string) =>
    r.report.derived.filter((x) => x.ibt === ibt).map((x) => x.value);
  const shareWarnings = (r: ToUblResult) =>
    r.report.warnings.filter((w) => w.code === "gst_share_differs");

  test.each([
    // [printed net, GST, total, lines] → [written net, GST, total, warned] or the refusal
    ["9.14", "0.91", "10.05", ["3.35", 3], ["9.14", "0.91", "10.05", false]],
    ["9.14", "0.90", "10.05", ["3.35", 3], "ibr-co-15"],
    ["9.13", "0.91", "10.05", ["3.35", 3], "ibr-co-15"],
    ["9.15", "0.90", "10.05", ["3.35", 3], ["9.15", "0.90", "10.05", true]],
    // Far from the share: written as given and warned, unless the line nets
    // would move more than PINT's 1.00 to meet the net (ibr-co-13).
    ["5.05", "5.00", "10.05", ["3.35", 3], "ibr-co-13"],
    ["4.75", "0.50", "5.25", ["1.05", 5], ["4.75", "0.50", "5.25", true]],
    ["9.12", undefined, "10.05", ["3.35", 3], ["9.12", "0.93", "10.05", true]],
    ["9.16", undefined, "10.05", ["3.35", 3], ["9.16", "0.89", "10.05", true]],
    [undefined, undefined, "10.05", ["3.35", 3], ["9.14", "0.91", "10.05", false]],
  ] as const)(
    "GST-inclusive example: printed %s / %s / %s",
    (net, tax, total, [unit, n], expected) => {
      const out = toUbl(
        inclusiveDoc(inclusiveLines(unit, n), { net, tax, total, due: total }),
        TARGET,
      );
      if (typeof expected === "string") {
        if (out.ok) throw new Error("expected a refusal");
        const refusal = out.refusals.find((x) => x.rule === expected);
        expect(refusal?.reason).toBe("arithmetic");
        // The refusal gives both figures.
        if (expected === "ibr-co-15") {
          expect(refusal?.message).toContain("10.04");
          expect(refusal?.message).toContain("10.05");
        } else {
          expect(refusal?.message).toBe(
            "The GST-inclusive lines at 10% sum to 10.05 (9.1364 GST-exclusive); the net 5.05 needs 5.05 from them, 4.0864 away, more than PINT's 1.00",
          );
        }
        return;
      }
      if (!out.ok) throw new Error(JSON.stringify(out.refusals));
      const [wNet, wTax, wTotal, warned] = expected;
      // Written as given (or derived when missing), never changed.
      expect(amountOf(out, "TaxExclusiveAmount")).toBe(wNet);
      expect(out.xml).toContain(`<cbc:TaxAmount currencyID="AUD">${wTax}</cbc:TaxAmount>`);
      expect(amountOf(out, "TaxInclusiveAmount")).toBe(wTotal);
      expect(out.xml).not.toContain("PayableRoundingAmount");
      expect(valuesOf(out, "ibt-112")).toEqual([]);
      expect(valuesOf(out, "ibt-114")).toEqual([]);
      if (net !== undefined) expect(valuesOf(out, "ibt-109")).toEqual([]);
      if (tax !== undefined) expect(valuesOf(out, "ibt-110")).toEqual([]);
      expect(shareWarnings(out).length > 0).toBe(warned);
    },
  );

  test("GST-inclusive: derived figures, warnings, and lines", () => {
    // Derived figures are recorded, once each.
    const derived = ok(inclusiveDoc(inclusiveLines("3.35", 3), { total: "10.05" }));
    expect(valuesOf(derived, "ibt-110")).toEqual(["0.91"]);
    expect(valuesOf(derived, "ibt-109")).toEqual(["9.14"]);
    const fromNet = ok(inclusiveDoc(inclusiveLines("3.35", 3), { net: "9.12", total: "10.05" }));
    expect(valuesOf(fromNet, "ibt-110")).toEqual(["0.93"]);
    const fromGst = ok(inclusiveDoc(inclusiveLines("3.35", 3), { tax: "0.91", total: "10.05" }));
    expect(valuesOf(fromGst, "ibt-109")).toEqual(["9.14"]);
    // The warning gives both figures and points at the GST.
    const warned = ok(
      inclusiveDoc(inclusiveLines("3.35", 3), { net: "9.15", tax: "0.90", total: "10.05" }),
    );
    expect(shareWarnings(warned)).toEqual([
      expect.objectContaining({
        pointer: "/totals/tax",
        detail: expect.stringContaining("0.9136"),
      }),
    ]);
    expect(shareWarnings(warned)[0]?.detail).toContain("0.90");
    // The derived GST-exclusive line nets are rounded to sum to the printed net.
    const spread = ok(
      inclusiveDoc(inclusiveLines("3.35", 3), { net: "9.14", tax: "0.91", total: "10.05" }),
    );
    expect(valuesOf(spread, "ibt-131")).toEqual(["3.04", "3.05", "3.05"]);
    // A line with no GST keeps the net it was given.
    const mixed = ok(
      inclusiveDoc([...inclusiveLines("3.35", 3), ...inclusiveLines("5.00", 1, FREE)], {
        net: "14.14",
        tax: "0.91",
        total: "15.05",
      }),
    );
    expect(mixed.report.derived.map((x) => x.pointer)).not.toContain("/lines/3/net");
    expect(shareWarnings(mixed)).toEqual([]);
    // The GST-inclusive lines must meet a printed total exactly: 3 × 10.00
    // against 29.95 or 31.00 is a gap between given figures, refused.
    for (const total of ["29.95", "31.00"]) {
      const far = refused(inclusiveDoc(inclusiveLines("10.00", 3), { total, due: total }));
      expect(far.refusals).toEqual([
        expect.objectContaining({
          rule: "ibr-co-13",
          pointers: ["/totals/total", "/lines"],
          message: `The GST-inclusive lines, less allowances and plus charges at their GST-inclusive value, sum to 30.00; the printed total is ${total}`,
        }),
      ]);
    }
    // A spread of a cent a line that ends more than 0.02 from the exact sum
    // is warned: GST 2.76 against a share of 2.7273.
    const cents = ok(
      inclusiveDoc(inclusiveLines("10.00", 3), { tax: "2.76", total: "30.00", due: "30.00" }),
    );
    expect(amountOf(cents, "LineExtensionAmount")).toBe("27.24");
    expect(cents.report.warnings.filter((w) => w.code === "line_nets_spread")).toEqual([
      {
        code: "line_nets_spread",
        detail:
          "The GST-exclusive line nets at 10% sum to 27.2727 exactly; they are spread to 27.24 to meet the net, more than 0.02 from it",
        pointer: "/totals/net",
      },
    ]);
    // Lines with no GST keep their nets: if they can't meet the net, refused once.
    const fixed = refused(
      inclusiveDoc(inclusiveLines("10.00", 3, FREE), {
        net: "29.95",
        tax: "0.05",
        total: "30.00",
        due: "30.00",
      }),
    );
    expect(fixed.refusals.filter((x) => x.rule === "ibr-co-13").map((x) => x.message)).toEqual([
      "The line nets, with no GST and given, sum to 30.00, not 29.95",
    ]);
    // 0.06 / 11 = 0.00545 → 0.01; −10.05 → −0.91, half away from zero.
    expect(
      valuesOf(ok(inclusiveDoc(inclusiveLines("0.06", 1), { total: "0.06" })), "ibt-110"),
    ).toEqual(["0.01"]);
    const negative = ok(
      inclusiveDoc(inclusiveLines("3.35", 3), { total: "-10.05" }, (d) => {
        for (const l of d.lines ?? []) {
          l.quantity = "-1";
          l.net = "-3.35";
        }
      }),
    );
    expect(valuesOf(negative, "ibt-110")).toEqual(["-0.91"]);
    // Figures are compared as decimals: "0.9" and "9.0" are 0.90 and 9.00.
    const short = ok(
      inclusiveDoc(inclusiveLines("3.30", 3), { net: "9.0", tax: "0.9", total: "9.90" }),
    );
    expect(shareWarnings(short)).toEqual([]);
    // A printed rounding amount (cash rounding) is kept; none is ever derived.
    const cash = ok(
      inclusiveDoc(inclusiveLines("3.35", 3), {
        net: "9.14",
        tax: "0.91",
        total: "10.05",
        rounding: "-0.05",
        due: "10.00",
      }),
    );
    expect(amountOf(cash, "PayableRoundingAmount")).toBe("-0.05");
    expect(valuesOf(cash, "ibt-114")).toEqual([]);
    // No total printed: it is derived as the net plus the GST.
    const noTotal = ok(
      inclusiveDoc([...inclusiveLines("3.35", 2), ...inclusiveLines("3.34", 1)], {
        net: "9.14",
        tax: "0.90",
        due: "10.04",
      }),
    );
    expect(valuesOf(noTotal, "ibt-112")).toEqual(["10.04"]);
    expect(valuesOf(noTotal, "ibt-114")).toEqual([]);
  });

  test("GST-inclusive: the lines meet a printed total exactly, or to the rounding of a part cent", () => {
    const charges = (n: number, amount: string, total: string, allowance?: string) =>
      toUbl(
        inclusiveDoc(inclusiveLines("110.00", 1), { total, due: total }, (d) => {
          d.allowances_charges = [
            ...Array.from({ length: n }, () => ({
              kind: "charge" as const,
              reason: "Freight",
              amount,
              tax: S10,
            })),
            ...(allowance === undefined
              ? []
              : [{ kind: "allowance" as const, reason: "Discount", amount: allowance, tax: S10 }]),
          ];
          if (d.totals) {
            d.totals.charges = format({
              units: BigInt(n) * BigInt(amount.replace(".", "")),
              scale: 2,
            });
            if (allowance !== undefined) d.totals.allowances = allowance;
          }
        }),
        TARGET,
      );
    const gap = (r: ReturnType<typeof toUbl>) =>
      r.ok ? [] : r.refusals.filter((x) => x.pointers[0] === "/totals/total").map((x) => x.rule);
    // Two charges of 10.00 at 10%: exactly 132.00, so no room either way.
    expect(charges(2, "10.00", "132.00").ok).toBe(true);
    for (const total of ["132.01", "131.99"])
      expect(gap(charges(2, "10.00", total))).toEqual(["ibr-co-13"]);
    // A charge and an allowance of 10.00: exactly 110.00.
    expect(gap(charges(1, "10.00", "110.01", "10.00"))).toEqual(["ibr-co-13"]);
    // Ten charges of 1.00: exactly 121.00; 121.09 is refused, however many charges.
    expect(gap(charges(10, "1.00", "121.09"))).toEqual(["ibr-co-13"]);
    // Two charges of 3.05 (3.355 each): 116.71 exactly, so only 116.71.
    expect(charges(2, "3.05", "116.71").ok).toBe(true);
    expect(gap(charges(2, "3.05", "116.72"))).toEqual(["ibr-co-13"]);
    // One charge of 3.05: 113.355, so 113.35 or 113.36, nothing further.
    expect(charges(1, "3.05", "113.35").ok).toBe(true);
    expect(charges(1, "3.05", "113.36").ok).toBe(true);
    expect(gap(charges(1, "3.05", "113.37"))).toEqual(["ibr-co-13"]);
  });

  test("GST-inclusive: allowances and charges are part of G at their rate", () => {
    // A 10% charge (GST-exclusive, as charges are) is grossed up into G.
    const charged = ok(
      inclusiveDoc(inclusiveLines("3.35", 2), { total: "10.05", charges: "3.05" }, (d) => {
        d.allowances_charges = [{ kind: "charge", reason: "Freight", amount: "3.05", tax: S10 }];
      }),
    );
    expect(valuesOf(charged, "ibt-110")).toEqual(["0.91"]);
    // GST-free charges and allowances are outside G.
    const freeCharge = ok(
      inclusiveDoc(inclusiveLines("3.35", 3), { total: "15.05", charges: "5.00" }, (d) => {
        d.allowances_charges = [{ kind: "charge", reason: "Freight", amount: "5.00", tax: FREE }];
      }),
    );
    expect(valuesOf(freeCharge, "ibt-110")).toEqual(["0.91"]);
    const freeAllowance = ok(
      inclusiveDoc(inclusiveLines("3.35", 3), { total: "5.05", allowances: "5.00" }, (d) => {
        d.allowances_charges = [
          { kind: "allowance", reason: "Voucher", amount: "5.00", tax: FREE },
        ];
      }),
    );
    expect(valuesOf(freeAllowance, "ibt-110")).toEqual(["0.91"]);
    // Only a charge at 10%, the line GST-free: G is the charge's 3.30, GST 0.30.
    const chargeOnly = ok(
      inclusiveDoc(inclusiveLines("5.00", 1, FREE), { total: "8.30", charges: "3.00" }, (d) => {
        d.allowances_charges = [{ kind: "charge", reason: "Freight", amount: "3.00", tax: S10 }];
      }),
    );
    expect(valuesOf(chargeOnly, "ibt-110")).toEqual(["0.30"]);
    // A charge with no amount: its amount is asked for.
    const noAmount = refused(
      inclusiveDoc(inclusiveLines("3.35", 3), { total: "15.05", charges: "5.00" }, (d) => {
        d.allowances_charges = [{ kind: "charge", reason: "Freight", tax: FREE }];
      }),
    );
    expect(rules(noAmount)).toContain("ibt-099:missing_term");
  });

  test("GST-inclusive at 15% (New Zealand): the share is 3/23, the same rules", () => {
    const nz = (totals: Partial<NonNullable<BookkeeDocument["totals"]>>) =>
      toUbl(
        inclusiveDoc(inclusiveLines("11.50", 3, S15), { due: totals.total, ...totals }),
        TARGET,
      );
    // 34.50 × 3/23 = 4.50 exactly.
    const given = nz({ net: "30.00", tax: "4.50", total: "34.50" });
    if (!given.ok) throw new Error(JSON.stringify(given.refusals));
    expect(shareWarnings(given)).toEqual([]);
    expect(given.xml).not.toContain("PayableRoundingAmount");
    const derived = nz({ total: "34.50" });
    expect(derived.ok && valuesOf(derived, "ibt-110")).toEqual(["4.50"]);
    // A cent out between net + GST and the total is refused, never a rounding amount.
    const gap = nz({ net: "30.01", tax: "4.50", total: "34.50" });
    expect(gap.ok || rules(gap)).toContain("ibr-co-15:arithmetic");
    // A GST a cent from the share passes with a warning; 0.03 away is refused.
    const slip = nz({ net: "30.01", tax: "4.49", total: "34.50" });
    expect(slip.ok && shareWarnings(slip)[0]?.detail).toContain("15%");
    // 0.03 away: written as given, with the warning naming the 0.02 expected.
    const far = nz({ net: "30.03", tax: "4.47", total: "34.50" });
    if (!far.ok) throw new Error(JSON.stringify(far.refusals));
    expect(far.xml).toContain('<cbc:TaxAmount currencyID="AUD">4.47</cbc:TaxAmount>');
    expect(shareWarnings(far)).toEqual([
      {
        code: "gst_share_differs",
        detail:
          "The GST at 15% is 4.47; the GST share of the GST-inclusive value at 15% is 4.5000 (4.50 to the cent), more than the 0.02 expected: it is written as given",
        pointer: "/totals/tax",
      },
    ]);
  });

  test("GST-inclusive: derived line nets are spread within a rate, in proportion, by at most 1.00", () => {
    const netsOf = (r: ToUblResult) =>
      [...r.xml.matchAll(/<cbc:LineExtensionAmount currencyID="AUD">([^<]+)</g)]
        .map((m) => m[1])
        .slice(1);
    const quantitiesOf = (r: ToUblResult) =>
      [...r.xml.matchAll(/<cbc:InvoicedQuantity[^>]*>([^<]+)</g)].map((m) => m[1]);
    // A small line beside a large one: no net reaches zero or changes sign,
    // and no given quantity changes.
    for (const [small, n, large, net, tax, nets] of [
      ["0.11", 1, "109.89", "99.50", "10.50", ["0.10", "99.40"]],
      ["0.11", 3, "109.67", "99.20", "10.80", ["0.10", "0.10", "0.10", "98.90"]],
      ["0.22", 1, "109.78", "99.60", "10.40", ["0.20", "99.40"]],
    ] as const) {
      const out = ok(
        inclusiveDoc([...inclusiveLines(small, n), ...inclusiveLines(large, 1)], {
          net,
          tax,
          total: "110.00",
        }),
      );
      expect(netsOf(out)).toEqual([...nets]);
      expect(quantitiesOf(out).every((q) => q === "1")).toBe(true);
      expect(amountOf(out, "TaxExclusiveAmount")).toBe(net);
      expect(out.report.warnings.map((w) => w.code)).toContain("line_nets_spread");
    }
    // Two rates with printed rows: each rate meets its own row; the 15% line,
    // whose row is right, is not moved to fix the 10% row.
    const rates = ok(
      inclusiveDoc(
        [...inclusiveLines("110.00", 1), ...inclusiveLines("115.00", 1, S15)],
        { net: "199.50", tax: "25.50", total: "225.00" },
        (d) => {
          d.taxes = [
            { ...S10, base: "99.50", amount: "10.50" },
            { ...S15, base: "100.00", amount: "15.00" },
          ];
        },
      ),
    );
    expect(netsOf(rates)).toEqual(["99.50", "100.00"]);
    // A document charge at 15% is part of that row's base, not the lines'.
    const charged = ok(
      inclusiveDoc(
        [...inclusiveLines("110.00", 1), ...inclusiveLines("115.00", 1, S15)],
        { net: "209.50", tax: "27.00", total: "236.50", charges: "10.00" },
        (d) => {
          d.allowances_charges = [{ kind: "charge", reason: "Freight", amount: "10.00", tax: S15 }];
          d.taxes = [
            { ...S10, base: "99.50", amount: "10.50" },
            { ...S15, base: "110.00", amount: "16.50" },
          ];
        },
      ),
    );
    expect(netsOf(charged)).toEqual(["99.50", "100.00"]);
    // Two or more rates and no printed rows (point 12): the rows are derived
    // only when the GST is the rates' shares within rounding, a cent a rate.
    // Further than that, the split isn't the library's to guess: ibg-23 at the
    // given GST, asking for the rows.
    const splitOf = (r: ToUblResult) =>
      [...r.xml.matchAll(/<cbc:TaxAmount currencyID="AUD">([^<]+)</g)].slice(1).map((m) => m[1]);
    const twoRates = [...inclusiveLines("110.00", 1), ...inclusiveLines("230.00", 1, S15)];
    const noRows = refused(
      inclusiveDoc(twoRates, { net: "299.50", tax: "40.50", total: "340.00" }),
    );
    expect(noRows.refusals.map((x) => [x.rule, x.reason, x.pointers, x.message])).toEqual([
      [
        "ibg-23",
        "gst_split_unknown",
        ["/totals/tax"],
        "The GST 40.50 is 0.50 from the sum of the rates' GST shares, 40.00, more than rounding, a cent a rate, explains, so its split over the rates can't be derived: give the tax breakdown rows",
      ],
    ]);
    // Printing the rows gets the same figures written.
    const withRows = ok(
      inclusiveDoc(twoRates, { net: "299.50", tax: "40.50", total: "340.00" }, (d) => {
        d.taxes = [
          { ...S10, base: "99.50", amount: "10.50" },
          { ...S15, base: "200.00", amount: "30.00" },
        ];
      }),
    );
    expect(splitOf(withRows)).toEqual(["10.50", "30.00"]);
    // Shares 10.0045 (10.00) and 30.0065 (30.01): a cent up goes to the share
    // that rounded down, a cent down to the one that rounded up, a cent each
    // for two, and three is past rounding.
    const rounding = (tax: string) =>
      toUbl(
        inclusiveDoc(
          [...inclusiveLines("110.05", 1), ...inclusiveLines("230.05", 1, S15)],
          { tax, total: "340.10" },
          (d) => {
            delete d.totals?.net;
          },
        ),
        TARGET,
      );
    for (const [tax, rows] of [
      ["40.01", ["10.00", "30.01"]],
      ["40.02", ["10.01", "30.01"]],
      ["40.00", ["10.00", "30.00"]],
      ["40.03", ["10.01", "30.02"]],
      ["39.99", ["9.99", "30.00"]],
    ] as const) {
      const out = rounding(tax);
      if (!out.ok) throw new Error(JSON.stringify(out.refusals));
      expect(splitOf(out)).toEqual([...rows]);
    }
    // Equal remainders (10.00 and 30.00 exactly): the cent goes to the larger G.
    const tie = ok(
      inclusiveDoc(twoRates, { tax: "40.01", total: "340.00" }, (d) => {
        delete d.totals?.net;
      }),
    );
    expect(splitOf(tie)).toEqual(["10.00", "30.01"]);
    // And on equal G too (253.00 at each, 23.00 and 33.00 exactly), the first rate.
    const evenTie = ok(
      inclusiveDoc(
        [...inclusiveLines("253.00", 1), ...inclusiveLines("253.00", 1, S15)],
        { tax: "56.01", total: "506.00" },
        (d) => {
          delete d.totals?.net;
        },
      ),
    );
    expect(splitOf(evenTie)).toEqual(["23.01", "33.00"]);
    for (const tax of ["40.04", "39.98"]) {
      const out = rounding(tax);
      expect(out.ok ? [] : out.refusals.map((x) => [x.rule, x.pointers])).toEqual([
        ["ibg-23", ["/totals/tax"]],
      ]);
    }
    // A charge at 15% stays in that row's base.
    const chargedNoRows = ok(
      inclusiveDoc(
        [...inclusiveLines("110.00", 1), ...inclusiveLines("115.00", 1, S15)],
        { tax: "26.50", total: "236.50", charges: "10.00" },
        (d) => {
          delete d.totals?.net;
          d.allowances_charges = [{ kind: "charge", reason: "Freight", amount: "10.00", tax: S15 }];
        },
      ),
    );
    expect(amountOf(chargedNoRows, "TaxExclusiveAmount")).toBe("210.00");
    expect(splitOf(chargedNoRows)).toEqual(["10.00", "16.50"]);
    // 0.90, 1.75 and 2.70 from the shares are refused, though some split of
    // them would pass PINT: no 051 is named for a split the library didn't make.
    const lines2 = [...inclusiveLines("141.91", 1), ...inclusiveLines("263.01", 1, S15)];
    for (const totals of [
      { net: "356.81", tax: "48.11", total: "404.92" },
      { net: "355.01", tax: "49.91", total: "404.92" },
    ]) {
      const out = refused(inclusiveDoc(lines2, totals));
      expect(out.refusals.map((x) => [x.rule, x.reason, x.pointers])).toEqual([
        ["ibg-23", "gst_split_unknown", ["/totals/tax"]],
      ]);
    }
    const room = refused(
      inclusiveDoc([...inclusiveLines("110.00", 1), ...inclusiveLines("115.00", 1, S15)], {
        net: "198.25",
        tax: "26.75",
        total: "225.00",
      }),
    );
    expect(rules(room)).toEqual(["ibg-23:gst_split_unknown"]);
    // One rate, no printed row: a GST past PINT's room is refused at the given
    // figure, never at the derived row.
    const oneRate = refused(
      inclusiveDoc(inclusiveLines("110.00", 1), { net: "99.05", tax: "10.95", total: "110.00" }),
    );
    expect(oneRate.refusals.map((x) => [x.rule, x.pointers])).toEqual([
      ["aligned-ibrp-051-aunz", ["/totals/tax"]],
    ]);
    expect(oneRate.refusals[0]?.message).toBe(
      "The GST 10.95 puts the breakdown row derived from it more than PINT's 1.00 from its taxable amount × rate: the row's GST is 10.95; taxable amount × rate gives 9.91",
    );
    // With only the net and the total printed, the GST is theirs: the
    // refusal points at them, never at a /totals/tax that isn't in the input.
    const fromNet = refused(
      inclusiveDoc(inclusiveLines("110.00", 1), { net: "99.00", total: "110.00" }, (d) => {
        delete d.totals?.tax;
      }),
    );
    expect(fromNet.refusals.map((x) => [x.rule, x.pointers])).toEqual([
      ["aligned-ibrp-051-aunz", ["/totals/net", "/totals/total"]],
    ]);
    // One rate, a GST of the other sign that the nets can't meet: only the
    // rules that fire on the document as written. 1.40 / -1.11 / 0.29 passes
    // 051 (1.11 is within 1.00 of 0.14), so only ibr-co-13 is named; with
    // -1.40 / 1.69 it fails 051 too.
    const otherSign = (net: string, tax: string) =>
      rules(refused(inclusiveDoc(inclusiveLines("0.29", 1), { net, tax, total: "0.29" })));
    expect(otherSign("1.40", "-1.11")).toEqual(["ibr-co-13:arithmetic"]);
    expect(otherSign("-1.40", "1.69")).toEqual([
      "ibr-co-13:arithmetic",
      "aligned-ibrp-051-aunz:arithmetic",
    ]);
    // A cent that would take a rate's GST to the other sign from its lines
    // isn't rounding: 0.02 at 10% (share 0.00) beside 128.05 at 15% (16.70),
    // GST 16.68.
    const sign = refused(
      inclusiveDoc(
        [...inclusiveLines("0.02", 1), ...inclusiveLines("128.05", 1, S15)],
        { tax: "16.68", total: "128.07" },
        (d) => {
          delete d.totals?.net;
        },
      ),
    );
    expect(sign.refusals.map((x) => [x.rule, x.reason, x.pointers, x.message])).toEqual([
      [
        "ibg-23",
        "gst_split_unknown",
        ["/totals/tax"],
        "The GST 16.68 is 0.02 from the sum of the rates' GST shares, 16.70, and a cent a rate would take a rate's GST to the other sign from its lines, so its split over the rates can't be derived: give the tax breakdown rows",
      ],
    ]);
    // Printed rows are written as given, of either sign: a 10% row of 3.22 and
    // -1.22 beside a 15% one.
    const printedSign = ok(
      inclusiveDoc(
        [
          ...inclusiveLines("2.01", 1),
          ...inclusiveLines("1926.44", 1, S15),
          ...inclusiveLines("802.97", 1, S15),
        ],
        { net: "2376.63", tax: "354.79", total: "2731.42" },
        (d) => {
          d.taxes = [
            { ...S10, base: "3.22", amount: "-1.22" },
            { ...S15, base: "2373.40", amount: "356.01" },
          ];
        },
      ),
    );
    // The 10% nets move 0.40 toward the row, the 15% ones 1.00 (s-08 allows 1.00 to each row).
    expect(netsOf(printedSign)).toEqual(["2.23", "1675.87", "698.53"]);
    // No derived net past its GST-inclusive amount where the cents can go
    // elsewhere: at the other rate (0.02 beside 123.45 at 15%, printed rows),
    // where one cent over all the lines would take the 0.02 line to 0.03.
    const acrossRates = (a10: string, b10: string, a15: string, b15: string) =>
      ok(
        inclusiveDoc(
          [...inclusiveLines("0.02", 1), ...inclusiveLines("123.45", 1, S15)],
          { tax: "16.08", total: "123.47" },
          (d) => {
            delete d.totals?.net;
            d.taxes = [
              { ...S10, base: b10, amount: a10 },
              { ...S15, base: b15, amount: a15 },
            ];
          },
        ),
      );
    expect(netsOf(acrossRates("0.00", "0.02", "16.08", "107.37"))).toEqual(["0.02", "107.37"]);
    // When the rates' rows leave no other way, the spread over the lines stands.
    expect(netsOf(acrossRates("0.10", "-0.08", "15.98", "107.47"))).toEqual(["0.03", "107.36"]);
    // Or at its own rate.
    const withinRate = ok(
      inclusiveDoc(
        [
          ...inclusiveLines("0.02", 1),
          ...inclusiveLines("2.89", 1),
          ...inclusiveLines("0.96", 1),
          ...inclusiveLines("239.28", 1),
        ],
        { net: "221.08", tax: "22.07", total: "243.15" },
      ),
    );
    expect(netsOf(withinRate)).toEqual(["0.02", "2.64", "0.88", "217.54"]);
    // With only a net printed, the GST is the total (from the lines) less the
    // net: the refusal points at them, each once.
    const once = refused(
      inclusiveDoc(
        [...inclusiveLines("0.05", 1), ...inclusiveLines("1000.00", 1, S15)],
        {
          net: "871.42",
        },
        (d) => {
          delete d.totals?.tax;
          delete d.totals?.total;
          delete d.totals?.due;
        },
      ),
    );
    expect(once.refusals.map((x) => [x.rule, x.pointers])).toEqual([
      ["ibg-23", ["/totals/net", "/lines"]],
    ]);
    // No unforced zero: 0.01 + 109.99 as 99.99 / 10.01 / 110.00 takes the cent
    // from the large line, not the 0.01 one.
    const noZero = ok(
      inclusiveDoc([...inclusiveLines("0.01", 1), ...inclusiveLines("109.99", 1)], {
        net: "99.99",
        tax: "10.01",
        total: "110.00",
      }),
    );
    expect(netsOf(noZero)).toEqual(["0.01", "99.98"]);
    // Past PINT's 1.00 at a rate: refused, as the same figures exclusive are.
    const far = refused(
      inclusiveDoc(inclusiveLines("10.00", 3), { net: "500.00", tax: "50.00", total: "550.00" }),
    );
    expect(far.refusals[0]).toEqual(
      expect.objectContaining({
        rule: "ibr-co-13",
        reason: "arithmetic",
        message:
          "The GST-inclusive lines, less allowances and plus charges at their GST-inclusive value, sum to 30.00; the printed total is 550.00",
      }),
    );
    // 0.90 off is within; PINT's own GST test (aligned-ibrp-051-aunz) binds
    // before the 1.00 at 10%, and past 1.00 the nets can't be spread.
    const edge = ok(
      inclusiveDoc(inclusiveLines("110.00", 1), { net: "99.10", tax: "10.90", total: "110.00" }),
    );
    expect(netsOf(edge)).toEqual(["99.10"]);
    expect(
      rules(
        refused(
          inclusiveDoc(inclusiveLines("110.00", 1), {
            net: "98.99",
            tax: "11.01",
            total: "110.00",
          }),
        ),
      )[0],
    ).toBe("ibr-co-13:arithmetic");
    // 0.00 is the honest rounding of a net under a cent: one line of 0.01 as
    // 0.00 / 0.01 / 0.01, or two as 0.01 / 0.01 / 0.02, is written so.
    const one = ok(
      inclusiveDoc(inclusiveLines("0.01", 1), { net: "0.00", tax: "0.01", total: "0.01" }),
    );
    expect(netsOf(one)).toEqual(["0.00"]);
    const two = ok(
      inclusiveDoc(inclusiveLines("0.01", 2), { net: "0.01", tax: "0.01", total: "0.02" }),
    );
    expect(netsOf(two)).toEqual(["0.00", "0.01"]);
    // A zero another line at the rate can avoid is avoided: 0.02 beside 1.00,
    // spread to a net of 0.20, is 0.01 / 0.19, not 0.00 / 0.20.
    const avoided = ok(
      inclusiveDoc([...inclusiveLines("0.02", 1), ...inclusiveLines("1.00", 1)], {
        net: "0.20",
        tax: "0.82",
        total: "1.02",
      }),
    );
    expect(netsOf(avoided)).toEqual(["0.01", "0.19"]);
    // Any number of small lines: 0.01 + 0.01 + 109.98 as 99.98 / 10.02 / 110.00.
    const small = ok(
      inclusiveDoc([...inclusiveLines("0.01", 2), ...inclusiveLines("109.98", 1)], {
        net: "99.98",
        tax: "10.02",
        total: "110.00",
      }),
    );
    expect(netsOf(small)).toEqual(["0.01", "0.01", "99.96"]);
    const three = ok(
      inclusiveDoc([...inclusiveLines("0.01", 3), ...inclusiveLines("109.97", 1)], {
        net: "99.97",
        tax: "10.03",
        total: "110.00",
      }),
    );
    expect(netsOf(three)).toEqual(["0.01", "0.01", "0.01", "99.94"]);
    // In proportion too: 0.07, 1.41 and 0.01 as 0.55 / 0.94 / 1.49.
    const scaled = ok(
      inclusiveDoc(
        [...inclusiveLines("0.07", 1), ...inclusiveLines("1.41", 1), ...inclusiveLines("0.01", 1)],
        { net: "0.55", tax: "0.94", total: "1.49" },
      ),
    );
    expect(netsOf(scaled)).toEqual(["0.03", "0.51", "0.01"]);
    // With no other line to take the cent, a net of a cent or more is never
    // taken to zero: one 0.02 line against a net of 0.00 is refused.
    const zeroed = refused(
      inclusiveDoc(inclusiveLines("0.02", 1), { net: "0.00", tax: "0.02", total: "0.02" }),
    );
    expect(zeroed.refusals[0]?.message).toBe(
      "The GST-inclusive lines at 10% sum to 0.02 (0.0182 GST-exclusive); spreading them to 0.00 would take a line net to zero or past it",
    );
    // Lines that cancel out at a rate can't be spread in proportion.
    const cancel = refused(
      inclusiveDoc([...inclusiveLines("11.00", 1), ...inclusiveLines("-11.00", 1)], {
        net: "0.50",
        tax: "-0.50",
        total: "0.00",
      }),
    );
    expect(cancel.refusals[0]?.message).toContain("would take a line net to zero or past it");
  });

  test("GST-inclusive with two rates: each rate's GST is tested on its row", () => {
    // Three 10% lines of 3.35 and one 15% line of 11.50: G 10.05 and 11.50.
    const lines = [...inclusiveLines("3.35", 3), ...inclusiveLines("11.50", 1, S15)];
    const derived = ok(inclusiveDoc(lines, { total: "21.55" }));
    expect(valuesOf(derived, "ibt-110")).toEqual(["2.41"]);
    expect(valuesOf(derived, "ibt-114")).toEqual([]);
    expect(derived.xml).not.toContain("PayableRoundingAmount");
    const rows = (s10: string, s15: string) =>
      toUbl(
        inclusiveDoc(lines, { net: "19.14", tax: "2.41", total: "21.55" }, (d) => {
          d.taxes = [
            { ...S10, base: "9.14", amount: s10 },
            { ...S15, base: "10.00", amount: s15 },
          ];
        }),
        TARGET,
      );
    const good = rows("0.91", "1.50");
    if (!good.ok) throw new Error(JSON.stringify(good.refusals));
    expect(shareWarnings(good)).toEqual([]);
    // A row a cent off its share is warned at the row.
    const slip = rows("0.92", "1.49");
    expect(slip.ok && shareWarnings(slip).map((w) => w.pointer)).toEqual([
      "/taxes/0/amount",
      "/taxes/1/amount",
    ]);
    // A row far from its share is written as given and warned at the row.
    const far = rows("1.30", "1.11");
    if (!far.ok) throw new Error(JSON.stringify(far.refusals));
    expect(shareWarnings(far).map((w) => [w.pointer, w.detail.includes("0.02 expected")])).toEqual([
      ["/taxes/0/amount", true],
      ["/taxes/1/amount", true],
    ]);
    // Refused only where PINT fails: a row more than 1.00 from base × rate.
    const beyond = rows("2.00", "0.41");
    if (beyond.ok) throw new Error("expected a refusal");
    expect(beyond.refusals.map((x) => [x.rule, x.pointers[0]])).toEqual([
      ["aligned-ibrp-051-aunz", "/taxes/0/amount"],
      ["aligned-ibrp-051-aunz", "/taxes/1/amount"],
    ]);
  });

  test("GST-inclusive: a printed GST, net, row or total is kept, or refused with its rule", () => {
    const one = inclusiveLines("100.00", 1);
    // A1–A4: a GST a cent off 1/11 is written as given, with a warning, and so is its row.
    const a1 = ok(
      inclusiveDoc(one, { net: "90.90", tax: "9.10", total: "100.00" }, (d) => {
        d.taxes = [{ ...S10, base: "90.90", amount: "9.10" }];
      }),
    );
    expect(amountOf(a1, "TaxExclusiveAmount")).toBe("90.90");
    expect(a1.xml).toContain('<cbc:TaxAmount currencyID="AUD">9.10</cbc:TaxAmount>');
    expect(a1.xml).toContain('<cbc:TaxableAmount currencyID="AUD">90.90</cbc:TaxableAmount>');
    expect(a1.xml).not.toContain("9.09");
    expect(shareWarnings(a1).length).toBe(1);
    expect(a1.report.derived.map((x) => x.ibt)).not.toContain("ibt-110");
    // A GST of 0.00 on a 10% total is far from 1/11: never 9.09. PINT fails it
    // (0.00 against 100.00 × 10%), so it is refused with that rule.
    const zero = refused(inclusiveDoc(one, { net: "100.00", tax: "0.00", total: "100.00" }));
    expect(rules(zero)).toEqual(["ibr-co-13:arithmetic", "aligned-ibrp-051-aunz:arithmetic"]);
    // A2: the vector's 27.28 / 2.73 / 30.00 adds to 30.01: refused, not 27.27.
    const a2 = refused(
      inclusiveDoc(inclusiveLines("10.00", 3), { net: "27.28", tax: "2.73", total: "30.00" }),
    );
    expect(rules(a2)).toContain("ibr-co-15:arithmetic");
    // A5/A6: mixed rates whose net + GST misses the total are refused, never a rounding amount.
    const mixed = [
      ...inclusiveLines("11.00", 1),
      ...inclusiveLines("5.50", 1),
      ...inclusiveLines("5.00", 1, FREE),
    ];
    for (const rounding of [undefined, "0.00"]) {
      const a5 = refused(
        inclusiveDoc(mixed, { net: "20.00", tax: "1.50", total: "21.51", rounding }),
      );
      expect(rules(a5)).toContain("ibr-co-15:arithmetic");
    }
    // Only the total printed: the net and GST are derived to meet it, the total kept.
    const small = [...inclusiveLines("0.16", 2), ...inclusiveLines("5.00", 1, FREE)];
    const totalOnly = ok(inclusiveDoc(small, { total: "5.32" }));
    expect(amountOf(totalOnly, "TaxInclusiveAmount")).toBe("5.32");
    expect(valuesOf(totalOnly, "ibt-110")).toEqual(["0.03"]);
    expect(valuesOf(totalOnly, "ibt-112")).toEqual([]);
    expect(totalOnly.xml).not.toContain("PayableRoundingAmount");
    // With a printed rounding amount: it is written as given.
    const kept = ok(inclusiveDoc(small, { total: "5.32", rounding: "0.03", due: "5.35" }));
    expect(amountOf(kept, "PayableRoundingAmount")).toBe("0.03");
    expect(valuesOf(kept, "ibt-114")).toEqual([]);
  });

  test("GST-inclusive with no printed total: the total is derived", () => {
    const ten = inclusiveLines("10.00", 3);
    // 3 × 10.00 incl. = 3 × 9.0909 ex.: nets 27.27, total 27.27 + 2.73 = 30.00.
    const noTotal = ok(inclusiveDoc(ten, { tax: "2.73", due: "30.00" }));
    expect(valuesOf(noTotal, "ibt-112")).toEqual(["30.00"]);
    expect(valuesOf(noTotal, "ibt-114")).toEqual([]);
    const three = inclusiveLines("3.35", 3);
    const taxOnly = ok(inclusiveDoc(three, { tax: "0.91" }));
    expect(amountOf(taxOnly, "TaxInclusiveAmount")).toBe("10.05");
    const netOnly = ok(inclusiveDoc(three, { net: "9.14" }));
    expect(amountOf(netOnly, "TaxInclusiveAmount")).toBe("10.05");
    // No totals: the total is the lines' 10.05, as given, not the rounded nets' 10.07.
    const none = ok(inclusiveDoc(three, {}));
    expect(amountOf(none, "TaxInclusiveAmount")).toBe("10.05");
    expect(amountOf(none, "TaxExclusiveAmount")).toBe("9.14");
    expect(valuesOf(none, "ibt-112")).toEqual(["10.05"]);
    expect(valuesOf(none, "ibt-110")).toEqual(["0.91"]);
    // A 10% charge goes into the total with its GST: 6.70 + 3.00 × 1.1 = 10.00.
    const charged = ok(
      inclusiveDoc(inclusiveLines("3.35", 2), { charges: "3.00" }, (d) => {
        d.allowances_charges = [{ kind: "charge", reason: "Freight", amount: "3.00", tax: S10 }];
      }),
    );
    expect(valuesOf(charged, "ibt-112")).toEqual(["10.00"]);
    const rowOnly = ok(
      inclusiveDoc(three, {}, (d) => {
        d.taxes = [{ ...S10, base: "9.14", amount: "0.91" }];
      }),
    );
    expect(amountOf(rowOnly, "TaxInclusiveAmount")).toBe("10.05");
    // Net and GST printed but no total: the total is the lines' 10.05, never
    // net + GST, so 9.14 + 0.90 and 9.16 + 0.91 are refused.
    for (const [net, tax, sumOf] of [
      ["9.14", "0.90", "10.04"],
      ["9.16", "0.91", "10.07"],
    ]) {
      const out = refused(inclusiveDoc(three, { net, tax }));
      expect(rules(out)).toContain("ibr-co-15:arithmetic");
      expect(out.refusals.find((x) => x.rule === "ibr-co-15")?.message).toContain(sumOf);
      expect(out.refusals.find((x) => x.rule === "ibr-co-15")?.message).toContain("10.05");
      // The total wasn't printed: the refusal points at the lines it came from.
      expect(out.refusals.find((x) => x.rule === "ibr-co-15")?.pointers).toEqual([
        "/lines",
        "/totals/net",
        "/totals/tax",
      ]);
    }
    // A printed amount due is never rewritten: one that isn't the derived total
    // is refused (ibr-co-16); one that is, is written as given.
    const dueOff = refused(inclusiveDoc(three, { net: "9.14", tax: "0.91", due: "10.04" }));
    expect(rules(dueOff)).toEqual(["ibr-co-16:arithmetic"]);
    expect(dueOff.refusals[0]?.pointers).toEqual(["/totals/due", "/lines"]);
    expect(dueOff.refusals[0]?.message).toContain("10.04");
    expect(dueOff.refusals[0]?.message).toContain("10.05");
    const dueOk = ok(inclusiveDoc(three, { net: "9.14", tax: "0.91", due: "10.05" }));
    expect(amountOf(dueOk, "PayableAmount")).toBe("10.05");
    expect(valuesOf(dueOk, "ibt-112")).toEqual(["10.05"]);
    expect(valuesOf(dueOk, "ibt-115")).toEqual([]);
    expect(dueOk.report.warnings.map((w) => w.code)).not.toContain("balance_carried");
    for (const r of [noTotal, taxOnly, netOnly, none, rowOnly])
      expect(r.xml).not.toContain("PayableRoundingAmount");
  });

  test("GST-inclusive with two rates and no printed rows: each row is its rate's share", () => {
    const rows = (r: ToUblResult) =>
      [...r.xml.matchAll(/<cac:TaxSubtotal>[\s\S]*?<cbc:TaxAmount currencyID="AUD">([^<]+)</g)].map(
        (m) => m[1],
      );
    // 13.46 at 10% (share 1.2236) and 49.24 at 15% (6.4226); GST 7.63 printed:
    // the shares to the cent sum to 7.64, and the cent comes off the 15% row.
    const printedGst = ok(
      inclusiveDoc(
        [
          ...inclusiveLines("8.48", 1),
          ...inclusiveLines("4.98", 1),
          ...inclusiveLines("49.24", 1, S15),
        ],
        { net: "55.07", tax: "7.63", total: "62.70" },
      ),
    );
    expect(rows(printedGst)).toEqual(["1.22", "6.41"]);
    // Total only: the rows are the shares, 3.86 and 7.93, with no warning.
    const totalOnly = ok(
      inclusiveDoc(
        [
          ...["4.08", "10.11", "28.32"].flatMap((u) => inclusiveLines(u, 1)),
          ...["22.21", "1.65", "36.90"].flatMap((u) => inclusiveLines(u, 1, S15)),
        ],
        { total: "103.27" },
      ),
    );
    expect(rows(totalOnly)).toEqual(["3.86", "7.93"]);
    expect(shareWarnings(totalOnly)).toEqual([]);
  });

  test("GST-inclusive: one line of 11.00 as 9.98 / 1.02 / 11.00 is written as given", () => {
    const out = ok(
      inclusiveDoc(inclusiveLines("11.00", 1), { net: "9.98", tax: "1.02", total: "11.00" }),
    );
    expect(amountOf(out, "TaxExclusiveAmount")).toBe("9.98");
    expect(amountOf(out, "LineExtensionAmount")).toBe("9.98");
    expect(valuesOf(out, "ibt-131")).toEqual(["9.98"]);
    expect(shareWarnings(out).length).toBe(1);
    // Past 0.02 from the exact net: written as given, as PINT passes it, with
    // both warnings.
    const far = ok(
      inclusiveDoc(inclusiveLines("11.00", 1), { net: "9.97", tax: "1.03", total: "11.00" }),
    );
    expect(amountOf(far, "LineExtensionAmount")).toBe("9.97");
    expect(far.report.warnings.map((w) => w.code).sort()).toEqual([
      "gst_share_differs",
      "line_nets_spread",
    ]);
  });

  test("GST-inclusive: the GST total is the printed rows' sum before total − net", () => {
    // Rows 0.91 with a printed net 9.15: the GST is 0.91, and 9.15 + 0.91 isn't 10.05.
    const out = refused(
      inclusiveDoc(inclusiveLines("3.35", 3), { net: "9.15", total: "10.05" }, (d) => {
        d.taxes = [{ ...S10, base: "9.15", amount: "0.91" }];
      }),
    );
    expect(rules(out)).toContain("ibr-co-15:arithmetic");
    expect(rules(out)).not.toContain("ibr-co-14:arithmetic");
  });

  test("GST-inclusive: a GST taken from the printed rows is tested at the row", () => {
    const out = ok(
      inclusiveDoc(inclusiveLines("3.35", 3), { total: "10.05" }, (d) => {
        d.taxes = [{ ...S10, base: "9.15", amount: "0.90" }];
      }),
    );
    expect(shareWarnings(out).map((w) => w.pointer)).toEqual(["/taxes/0/amount"]);
  });

  test("GST-inclusive: printed breakdown rows are written as given and must sum to the GST", () => {
    const withRow = (
      row: { base?: string; amount?: string },
      totals = { net: "9.14", tax: "0.91" },
    ) =>
      toUbl(
        inclusiveDoc(inclusiveLines("3.35", 3), { total: "10.05", ...totals }, (d) => {
          d.taxes = [{ ...S10, ...row }];
        }),
        TARGET,
      );
    const given = withRow({ base: "9.14", amount: "0.91" });
    if (!given.ok) throw new Error(JSON.stringify(given.refusals));
    expect(given.xml).toContain('<cbc:TaxableAmount currencyID="AUD">9.14</cbc:TaxableAmount>');
    expect(valuesOf(given, "ibt-116")).toEqual([]);
    // Rows that don't sum to the GST exactly are refused (ibr-co-14), with both figures.
    const short = withRow({ base: "9.14", amount: "0.90" });
    if (short.ok) throw new Error("expected a refusal");
    const co14 = short.refusals.filter((x) => x.rule === "ibr-co-14");
    expect(co14.length).toBe(1);
    expect(co14[0]?.message).toContain("0.90");
    expect(co14[0]?.message).toContain("0.91");
    // With no tax total printed, the rows' sum is the GST.
    const rowOnly = withRow({ base: "9.14", amount: "0.91" }, {} as { net: string; tax: string });
    expect(rowOnly.ok && valuesOf(rowOnly, "ibt-110")).toEqual(["0.91"]);
    const rowFar = withRow({ base: "100.00", amount: "10.00" }, {} as { net: string; tax: string });
    // A row base more than 1.00 from the line nets fails PINT: refused with its rule.
    expect(rowFar.ok || rules(rowFar)).toEqual([
      "ibr-co-13:arithmetic",
      "aligned-ibrp-s-08-aunz:arithmetic",
    ]);
  });

  test("the tax total is the sum of the breakdown when absent", () => {
    const out = ok(doc("multi-rate", (d) => delete d.totals?.tax));
    expect(out.report.derived.find((x) => x.ibt === "ibt-110")?.value).toBe("10.00");
  });

  test("an exact GST-inclusive price keeps its scale", () => {
    const out = ok(doc("gst-inclusive"));
    expect(out.report.derived.filter((x) => x.ibt === "ibt-146").map((x) => x.value)).toEqual([
      "100.00",
      "4.55",
    ]);
    expect(out.xml).toContain(
      '<cbc:LineExtensionAmount currencyID="AUD">114.09</cbc:LineExtensionAmount>',
    );
  });

  test("GST-exclusive arithmetic", () => {
    const tax = { category: "GST", rate: "standard", percent: "10" } as const;
    expect(format(exactExclusiveOf({ units: 1100n, scale: 2 }, tax) as Decimal)).toBe(
      "10.0000000000",
    );
    expect(
      exactExclusiveOf({ units: 1n, scale: 0 }, { category: "GST", rate: "standard" }),
    ).toBeUndefined();
    expect(exactExclusiveOf({ units: 1n, scale: 0 }, undefined)).toBeUndefined();
    expect(
      exactExclusiveOf({ units: 5n, scale: 0 }, { category: "GST", rate: "free", percent: "0" }),
    ).toEqual({ units: 5n, scale: 0 });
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
    // O lines beside a charge at 10% (so a breakdown row that is not O) keep it too.
    const charged = ok(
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
    expect(sellerTaxScheme(charged.xml)).toContain("<cbc:ID>GST</cbc:ID>");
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

describe("minimal invoices (prose, one price, an ABN)", () => {
  const minimal = (change: (d: BookkeeDocument) => void = () => {}) =>
    doc("payment", (d) => {
      delete d.lines;
      delete d.taxes;
      delete d.notes;
      d.totals = { total: "495.00" };
      change(d);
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

  test("GST from a total stated to include it matches au-tax fromInclusive", () => {
    // au-tax: GST is total ÷ 11, half a cent rounded away from zero; exclusive = total − GST.
    expect(
      values(ok(stated(minimal((d) => (d.totals = { total: "19.99" }))), TARGET), "ibt-110"),
    ).toEqual(["1.82"]);
    for (let cents = 1; cents <= 3000; cents += 7) {
      const total = (cents / 100).toFixed(2);
      const gst = Math.floor((cents * 10 + 55) / 110); // round(cents / 11), halves up
      const out = toUbl(stated(minimal((d) => (d.totals = { total }))), TARGET);
      expect(out.ok && values(out, "ibt-110")).toEqual([(gst / 100).toFixed(2)]);
    }
  });

  test("an unmarked line's GST is tested at the printed rate, else the supplier's country rate (AU 10, NZ 15)", () => {
    const kauri = (d: BookkeeDocument) => {
      d.supplier = {
        name: "Kauri Plumbing Limited",
        endpoint: { scheme: "0088", value: "9429000000017" },
        identifiers: [{ scheme: "NZ:NZBN", value: "9429000000017" }],
        address: { country: "NZ" },
      };
      d.totals = { net: "100.00", tax: "15.00", total: "115.00" };
    };
    // NZ GST at a printed 15%.
    const nz = ok(
      minimal((d) => {
        kauri(d);
        d.taxes = [
          { category: "GST", rate: "standard", percent: "15", base: "100.00", amount: "15.00" },
        ];
      }),
    );
    expect(nz.xml).toMatch(/<cac:ClassifiedTaxCategory>\s*<cbc:ID>S<\/cbc:ID>\s*<cbc:Percent>15</);
    // No rate printed: an NZ supplier's GST is tested at NZ's 15%.
    const assumed = ok(minimal(kauri));
    expect(assumed.xml).toMatch(
      /<cac:ClassifiedTaxCategory>\s*<cbc:ID>S<\/cbc:ID>\s*<cbc:Percent>15</,
    );
    // ...and GST that isn't 15% of the net is held for review.
    expect(
      rules(
        refused(
          minimal((d) => {
            kauri(d);
            d.totals = { net: "100.00", tax: "10.00", total: "110.00" };
          }),
        ),
      ),
    ).toEqual(["ibg-25:gst_split_unknown"]);
    // A supplier from neither country (validation-only, so no ABN or NZBN) has no
    // country rate: with no rate printed its GST can't be tested.
    const elsewhere = refused(
      minimal((d) => {
        d.supplier = { name: "Singapore Pipes Pte Ltd", address: { country: "SG" } };
        d.totals = { net: "100.00", tax: "9.00", total: "109.00" };
      }),
      { ...TARGET, validationOnly: true },
    );
    expect(rules(elsewhere)).toContain("ibg-25:gst_split_unknown");
    // Two rates printed: no single rate.
    const two = refused(
      minimal((d) => {
        d.lines = [
          {
            description: "A",
            net: "50.00",
            tax: { category: "GST", rate: "standard", percent: "10" },
          },
          {
            description: "B",
            net: "50.00",
            tax: { category: "GST", rate: "standard", percent: "15" },
          },
          { description: "C", net: "0.00" },
        ];
        d.totals = { net: "100.00", tax: "12.50", total: "112.50" };
      }),
    );
    expect(rules(two)).toContain("aligned-ibrp-050-aunz:gst_split_unknown");
  });

  test('an NZ supplier\'s "includes GST" with no GST printed is O: 3/23 is never derived', () => {
    const out = ok(
      stated(
        minimal((d) => {
          d.supplier = {
            name: "Kauri Plumbing Limited",
            endpoint: { scheme: "0088", value: "9429000000017" },
            identifiers: [{ scheme: "NZ:NZBN", value: "9429000000017" }],
            address: { country: "NZ" },
          };
          d.totals = { total: "115.00" };
        }),
      ),
    );
    expect(values(out, "ibt-151")).toEqual(["O"]);
    expect(values(out, "ibt-110")).toEqual(["0.00"]);
    expect(values(out, "ibt-109")).toEqual(["115.00"]);
  });

  test("a non-Australian supplier's total stated to include GST is out of scope", () => {
    const out = ok(
      stated(
        minimal((d) => {
          d.supplier = {
            name: "Kauri Plumbing Limited",
            endpoint: { scheme: "0088", value: "9429000000017" },
            identifiers: [{ scheme: "NZ:NZBN", value: "9429000000017" }],
          };
        }),
      ),
      TARGET,
    );
    expect(values(out, "ibt-151")).toEqual(["O"]);
    expect(values(out, "ibt-110")).toEqual(["0.00"]);
    expect(out.report.warnings.map((w) => w.code)).not.toContain("gst_derived_inclusive");
    // A printed country other than AU, with no ABN, is not Australian either.
    const be = toUbl(
      stated(
        minimal((d) => {
          d.lines = [
            { description: "Work", net: "495.00", tax: { category: "GST", rate: "out_of_scope" } },
          ];
          d.supplier = {
            name: "Brussels Pipes",
            endpoint: { scheme: "9925", value: "BE0123456789" },
            address: { country: "BE" },
          };
        }),
      ),
      TARGET,
    );
    expect(be.ok && values(be, "ibt-110")).toEqual(["0.00"]);
  });

  test("a supplier with no ABN is not Australian here: O, in validation-only mode", () => {
    const noAbn = stated(
      minimal((d) => {
        d.supplier = { name: "Backyard Drains", address: { country: "AU" } };
      }),
    );
    expect(rules(refused(noAbn))[0]).toBe("ibt-034:seller_address_missing");
    const out = ok(noAbn, { ...TARGET, validationOnly: true });
    expect(values(out, "ibt-151")).toEqual(["O"]);
    expect(values(out, "ibt-110")).toEqual(["0.00"]);
  });

  test("no lines still reach the includes-GST and no-GST rules", () => {
    // With no lines, "every line has a GST amount" would hold vacuously; these rules apply instead.
    const three = ok(stated(minimal()));
    expect(values(three, "ibt-151")).toEqual(["S"]);
    // A line printed S at 10% fits the includes-GST rule; the GST is still 1/11 of the total.
    const printedS = ok(
      stated(
        minimal((d) => {
          d.lines = [
            {
              description: "Labour",
              net: "495.00",
              tax: { category: "GST", rate: "standard", percent: "10" },
            },
          ];
        }),
      ),
    );
    expect(values(printedS, "ibt-110")).toEqual(["45.00"]);
    expect(values(three, "ibt-110")).toEqual(["45.00"]);
    const four = ok({
      ...minimal(),
      evidence: { fields: { "/totals/tax": { status: "not_found", origin: "layout" } } },
    });
    expect(values(four, "ibt-151")).toEqual(["O"]);
    expect(values(four, "ibt-109")).toEqual(["495.00"]);
    // A printed GST total with not_found evidence is not "no GST on the page".
    const printed = ok({
      ...minimal((d) => (d.totals = { net: "450.00", tax: "45.00", total: "495.00" })),
      evidence: { fields: { "/totals/tax": { status: "not_found" } } },
    });
    expect(values(printed, "ibt-151")).toEqual(["S"]);
  });

  test("a GST label with no amount is gst_amount_unread, and stands alone", () => {
    const r = refused({
      ...minimal(),
      evidence: { fields: { "/totals/tax": { status: "label_only", source_text: "GST" } } },
    });
    expect(r.refusals.map((x) => `${x.rule}:${x.reason}:${x.kind}`)).toEqual([
      "ibt-110:gst_amount_unread:structural",
    ]);
  });

  test("a GST label with no amount beside lines that add up to the total is gst_amount_unread alone", () => {
    const label = { fields: { "/totals/tax": { status: "label_only", source_text: "GST" } } };
    // Lines with no category whose nets add up to the total: only gst_amount_unread,
    // not totals_incomplete as well, and no line's category is asked for.
    for (const total of ["179.90", "197.89"]) {
      const r = refused({
        ...doc("payment", (d) => {
          delete d.taxes;
          for (const l of d.lines ?? []) delete l.tax;
          d.totals = { total };
        }),
        evidence: label,
      });
      expect(rules(r)).toEqual(["ibt-110:gst_amount_unread"]);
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

  test("payments and carried balances", () => {
    const paidLabel = (label: string) => ({
      fields: { "/totals/paid": { status: "label_only", ext: { "dev.bookkee": { label } } } },
    });
    const three = (due: string) =>
      minimal((d) => (d.totals = { net: "450.00", tax: "45.00", total: "495.00", due }));
    // A payment label, but the amount would be above the total: carried.
    const over = ok({ ...three("-10.00"), evidence: paidLabel("payment") });
    expect(values(over, "ibt-115")).toEqual(["495.00"]);
    expect(over.report.warnings.map((w) => w.code)).toEqual(["balance_carried"]);
    // No label and an amount due above the total: carried, with the printed amount as a note.
    const arrears = ok(three("600.00"));
    expect(arrears.xml).toContain("Amount due as printed: 600.00");
    // No label and an amount due below the total: the supplier's own arithmetic.
    const short = refused(three("400.00"));
    expect(short.refusals.map((x) => x.kind)).toContain("invoice_invalid");
    // A label that is not label_only is no label.
    const found = refused({
      ...three("400.00"),
      evidence: { fields: { "/totals/paid": { status: "found" } } },
    });
    expect(found.refusals.map((x) => x.kind)).toContain("invoice_invalid");
    // No label and an amount due of exactly 0.00: a paid receipt.
    const receipt = ok(three("0.00"));
    expect(values(receipt, "ibt-113")).toEqual(["495.00"]);
    expect(receipt.report.warnings.map((w) => w.code)).toEqual(["paid_receipt_inferred"]);
    expect(receipt.xml).toContain('<cbc:PrepaidAmount currencyID="AUD">495.00</cbc:PrepaidAmount>');
    expect(receipt.xml).toContain('<cbc:PayableAmount currencyID="AUD">0.00</cbc:PayableAmount>');
    // A carried-balance label with 0.00 due is still carried, not a receipt.
    const carried = ok({ ...three("0.00"), evidence: paidLabel("balance_carried") });
    expect(values(carried, "ibt-113")).toEqual([]);
    expect(carried.report.warnings.map((w) => w.code)).toEqual(["balance_carried"]);
    // An amount due equal to the total, no label: no paid amount is written.
    const unpaid = ok(three("495.00"));
    expect(values(unpaid, "ibt-113")).toEqual([]);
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

  test("mixed lines with the statement are held (gst_split_unknown); none and no statement is refused", () => {
    const mixed = refused(
      stated(
        minimal((d) => {
          d.lines = [
            { description: "Labour", net: "440.00" },
            {
              description: "Bread",
              net: "55.00",
              tax: { category: "GST", rate: "free", percent: "0" },
            },
          ];
        }),
      ),
      TARGET,
    );
    // A Z line with the statement is mixed: the other line is never defaulted to S.
    expect(rules(mixed)).toEqual([
      "ibt-110:gst_split_unknown",
      "aligned-ibrp-050-aunz:gst_split_unknown",
    ]);
    expect(rules(refused(minimal()))).toEqual(["ibt-110:totals_incomplete"]);
  });

  test("the third total from the other two; a GST that is not 10% gives no category", () => {
    const tax = ok(minimal((d) => (d.totals = { net: "450.00", total: "495.00" })));
    expect(values(tax, "ibt-110")).toEqual(["45.00"]);
    const total = ok(minimal((d) => (d.totals = { net: "450.00", tax: "45.00" })));
    expect(values(total, "ibt-112")).toEqual(["495.00"]);
    const odd = refused(
      minimal((d) => (d.totals = { net: "450.00", tax: "40.00", total: "490.00" })),
    );
    // No lines and a GST that fits no rate: held for review, not a missing line.
    expect(rules(odd)).toEqual(["ibg-25:gst_split_unknown"]);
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

  test("the item name: the first sentence of the notes, else a plain name", () => {
    const out = ok(minimal((d) => (d.totals = { net: "450.00", tax: "45.00", total: "495.00" })));
    expect(values(out, "ibt-153")).toEqual([MINIMAL_ITEM_NAME]);
    expect(summaryOf("  ")).toBeUndefined();
    expect(summaryOf("Fixed the tap. Then left.")).toBe("Fixed the tap.");
    expect(summaryOf("No full stop here")).toBe("No full stop here");
    const long = `${"word ".repeat(30)}end.`;
    const cut = summaryOf(long) as string;
    expect(cut.length).toBeLessThan(100);
    expect(cut.endsWith("word…")).toBe(true);
    expect(summaryOf("x".repeat(120))).toBe(`${"x".repeat(99)}…`);
    // A document allowance: the line holds the GST-exclusive total plus the allowance.
    const withAllowance = ok(
      minimal((d) => {
        d.allowances_charges = [
          {
            kind: "allowance",
            reason: "Discount",
            amount: "50.00",
            tax: { category: "GST", rate: "standard", percent: "10" },
          },
        ];
        d.totals = { allowances: "50.00", net: "450.00", tax: "45.00", total: "495.00" };
      }),
    );
    expect(values(withAllowance, "ibt-131")).toEqual(["500.00"]);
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

  test("a GST-inclusive price is worked out per base quantity", () => {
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
        reason: "GST-inclusive price: the GST-exclusive net ÷ the quantity × the base quantity",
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
