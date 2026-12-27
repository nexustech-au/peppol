/**
 * toUbl refuses, under the rule that fires, a value PINT A-NZ would refuse:
 * a code off the target's list, a date the UBL schema can't read, an
 * allowance or charge with no reason, a value that is only spaces, and the
 * party identifiers the rules test. "" is no value given.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { BookkeeDocument, Party, PaymentMeans } from "../src/document";
import { toJson } from "../src/to-json";
import { type Refusal, type ToUblOptions, type ToUblResult, toUbl } from "../src/to-ubl";
import { VECTORS } from "./helpers";

const T114: ToUblOptions = { target: "pint-aunz@1.1.4" };
const T113: ToUblOptions = { target: "pint-aunz@1.1.3" };

function doc(name: string, change: (d: BookkeeDocument) => void = () => {}): BookkeeDocument {
  const d = JSON.parse(readFileSync(new URL(`converter/${name}.json`, VECTORS), "utf8"))
    .document as BookkeeDocument;
  change(d);
  return d;
}
function ok(document: BookkeeDocument, options = T114): ToUblResult {
  const result = toUbl(document, options);
  if (!result.ok) throw new Error(JSON.stringify(result.refusals, null, 2));
  return result;
}
function refused(document: BookkeeDocument, options = T114): Refusal {
  const result = toUbl(document, options);
  if (result.ok) throw new Error("expected a refusal");
  return result;
}
const refusalsOf = (r: Refusal) => r.refusals.map((x) => [x.rule, x.reason, x.pointers]);
const at = (name: string, change: (d: BookkeeDocument) => void, options = T114) =>
  refusalsOf(refused(doc(name, change), options));
/** The refusals, or none when it is written. */
const outcome = (name: string, change: (d: BookkeeDocument) => void, options = T114) => {
  const result = toUbl(doc(name, change), options);
  return result.ok ? [] : refusalsOf(result);
};
// biome-ignore lint/suspicious/noExplicitAny: a test reaches into the document freely.
type Any = any;

describe("codes on PINT A-NZ's lists", () => {
  test("currency, countries, reason codes and unit codes, under the rule that fires", () => {
    expect(at("payment", (d) => (d.currency = "QQQ"))).toEqual([
      ["ibr-cl-04", "invalid_value", ["/currency"]],
      ["ibr-cl-03", "invalid_value", ["/currency"]],
    ]);
    // Off the list, and not the AU its ABN gives.
    expect(at("payment", (d) => ((d.buyer as Any).address.country = "QQ"))).toEqual([
      ["ibr-cl-14", "invalid_value", ["/buyer/address/country"]],
      ["ibt-055", "invalid_value", ["/buyer/address/country", "/buyer/tax_id/value"]],
    ]);
    expect(at("delivery", (d) => ((d.delivery as Any).location.address.country = "QQ"))).toEqual([
      ["ibr-cl-14", "invalid_value", ["/delivery/location/address/country"]],
    ]);
    expect(
      at("allowances-charges", (d) => {
        (d.allowances_charges as Any)[0].reason_code = "QQ9";
        (d.allowances_charges as Any)[1].reason_code = "QQ9";
      }),
    ).toEqual([
      ["ibr-cl-19", "invalid_value", ["/allowances_charges/0/reason_code"]],
      ["ibr-cl-20", "invalid_value", ["/allowances_charges/1/reason_code"]],
    ]);
    expect(at("payment", (d) => ((d.lines as Any)[0].unit_code = "Q99"))).toEqual([
      ["ibr-cl-23", "invalid_value", ["/lines/0/unit_code"]],
    ]);
    // The JSON form is three upper-case letters with nothing around them. With
    // spaces around it, 1.1.4 finds no tax total in it (ibr-sr-65); 1.1.3 reads
    // it, so it is refused at its term.
    for (const currency of [" AUD ", "AUD\n"])
      expect(
        refusalsOf(
          refused(
            doc("payment", (d) => (d.currency = currency)),
            T113,
          ),
        ),
      ).toEqual([["ibt-005", "invalid_value", ["/currency"]]]);
    for (const currency of [" AUD ", "AUD\n"])
      expect(at("payment", (d) => (d.currency = currency))).toEqual([
        ["ibr-sr-65", "invalid_value", ["/currency"]],
      ]);
  });

  test("payment means: PINT A-NZ's list, with Z01 to Z08", () => {
    const means = (code: string) =>
      doc("payment", (d) => {
        (d.payment?.means as PaymentMeans[])[0] = { code };
      });
    expect(ok(means("Z01")).xml).toContain("<cbc:PaymentMeansCode>Z01<");
    expect(refusalsOf(refused(means("69")))).toEqual([
      ["ibr-cl-16", "invalid_value", ["/payment/means/0/code"]],
    ]);
  });

  test("schemes: EAS for an address, ISO 6523 for an identifier, legal id and location", () => {
    expect(
      at("payment", (d) => {
        (d.buyer as Party).endpoint = { scheme: "9999", value: "X1" };
      }),
    ).toEqual([["ibr-cl-25", "invalid_value", ["/buyer/endpoint/scheme"]]]);
    expect(
      at("payment", (d) => {
        (d.supplier as Party).identifiers = [{ scheme: "9999", value: "X1" }];
      }),
    ).toEqual([["ibr-cl-10", "invalid_value", ["/supplier/identifiers/0/scheme"]]]);
    expect(
      at("payment", (d) => {
        (d.supplier as Party).identifiers = [
          { scheme: "AU:ABN", value: "51824753556" },
          { scheme: "9999", value: "X1", legal: true },
        ];
      }),
    ).toEqual([
      ["aligned-ibr-001-aunz", "invalid_value", ["/supplier/identifiers/1/scheme"]],
      ["ibr-cl-11", "invalid_value", ["/supplier/identifiers/1/scheme"]],
    ]);
    expect(
      at("delivery", (d) => {
        (d.delivery as Any).location.id.scheme = "9999";
      }),
    ).toEqual([["ibr-cl-26", "invalid_value", ["/delivery/location/id/scheme"]]]);
    // A list that grew in 1.1.4: 9960 is an address scheme there only.
    const e9960 = doc("payment", (d) => {
      (d.buyer as Party).endpoint = { scheme: "9960", value: "X1" };
    });
    expect(toUbl(e9960, T114).ok).toBe(true);
    expect(refusalsOf(refused(e9960, T113))).toEqual([
      ["ibr-cl-25", "invalid_value", ["/buyer/endpoint/scheme"]],
    ]);
  });
});

describe("dates the UBL schema reads", () => {
  test("a date that doesn't exist, or isn't YYYY-MM-DD, is refused at its term", () => {
    for (const bad of ["2026-02-30", "27/12/2026", "2026-13-01", "2025-02-29"])
      expect(at("payment", (d) => (d.issue_date = bad))).toEqual([
        ["ibt-002", "invalid_value", ["/issue_date"]],
      ]);
    expect(at("delivery", (d) => ((d.delivery as Any).date = "2026-11-31"))).toEqual([
      ["ibt-072", "invalid_value", ["/delivery/date"]],
    ]);
    expect(
      at("header-and-references", (d) => {
        (d.period as Any).end = "2026-04-31";
      }),
    ).toEqual([["ibt-074", "invalid_value", ["/period/end"]]]);
    expect(
      at("credit-note-two-references", (d) => {
        (d.preceding as Any)[1].issue_date = "2026-1-1";
      }),
    ).toEqual([["ibt-026", "invalid_value", ["/preceding/1/issue_date"]]]);
    expect(
      at("lines-and-items", (d) => {
        (d.lines as Any)[0].period = { start: "2026-06-31" };
      }),
    ).toEqual([["ibt-134", "invalid_value", ["/lines/0/period/start"]]]);
    // A leap day is a date; 1900's isn't, and year 0000 isn't one the schema reads.
    expect(ok(doc("payment", (d) => (d.issue_date = "2028-02-29"))).ok).toBe(true);
    for (const bad of ["1900-02-29", "0000-11-28", "-0000-11-28"])
      expect(at("payment", (d) => (d.issue_date = bad))).toEqual([
        ["ibt-002", "invalid_value", ["/issue_date"]],
      ]);
    // One the schema reads that isn't its ten characters fails ibr-073: spaces
    // or a newline around it, a time zone, or a year of other than four digits.
    for (const date of [
      " 2026-12-01 ",
      "2026-12-01\n",
      "2026-11-27+10:00",
      "2000-02-29Z",
      "12026-11-28",
      "-2026-11-28",
    ]) {
      expect(at("payment", (d) => (d.issue_date = date))).toEqual([
        ["ibr-073", "invalid_value", ["/issue_date"]],
      ]);
      expect(at("lines-and-items", (d) => ((d.lines as Any)[0].period = { end: date }))).toEqual([
        ["ibr-073", "invalid_value", ["/lines/0/period/end"]],
      ]);
    }
  });
});

describe("an allowance or charge gives a reason", () => {
  const noReason = (name: string, path: (d: Any) => Any) =>
    doc(name, (d) => {
      const ac = path(d);
      delete ac.reason;
      delete ac.reason_code;
    });
  test("the rules that fire, at each target", () => {
    const allowance = noReason("allowances-charges", (d) => d.allowances_charges[0]);
    const charge = noReason("allowances-charges", (d) => d.allowances_charges[1]);
    const lineAc = noReason(
      "allowances-charges",
      (d) => d.lines.find((l: Any) => l.allowances_charges).allowances_charges[0],
    );
    expect(refusalsOf(refused(allowance))).toEqual([
      ["ibr-033", "missing_term", ["/allowances_charges/0/reason"]],
    ]);
    expect(refusalsOf(refused(charge))).toEqual([
      ["ibr-038", "missing_term", ["/allowances_charges/1/reason"]],
    ]);
    expect(refusalsOf(refused(charge, T113)).map((r) => r[0])).toEqual(["ibr-038", "ibr-044"]);
    expect(refusalsOf(refused(lineAc)).map((r) => r[0])).toEqual(["ibr-042"]);
    const lineCharge = doc("allowances-charges", (d) => {
      const line = (d.lines as Any).find((l: Any) => l.allowances_charges);
      line.allowances_charges[0] = { kind: "charge", amount: "5.00" };
      line.net = (Number(line.net) + 10).toFixed(2);
    });
    expect(
      toUbl(lineCharge, T114).ok
        ? []
        : (refused(lineCharge) as Refusal).refusals.map((r) => r.rule),
    ).toContain("ibr-044");
  });
});

describe("blank values", () => {
  test("a value that is only spaces, written, is refused under ibr-079", () => {
    expect(
      at("payment", (d) => {
        (d.supplier as Any).address.locality = "   ";
      }),
    ).toEqual([["ibr-079", "invalid_value", ["/supplier/address/locality"]]]);
  });
  test('"" is no value given', () => {
    const out = ok(
      doc("payment", (d) => {
        (d.supplier as Any).address.locality = "";
      }),
    );
    expect(out.xml).not.toContain("<cbc:CityName></cbc:CityName>");
  });
});

describe("party identifiers", () => {
  test("a raw 0151 or 0088 value is checked as an ABN or GLN, written as given", () => {
    const endpoint = (scheme: string, value: string) =>
      at("payment", (d) => {
        (d.buyer as Party).endpoint = { scheme, value };
      });
    expect(endpoint("0151", "99 000 000 032")).toEqual([
      ["ibr-120", "invalid_value", ["/buyer/endpoint/value"]],
    ]);
    expect(endpoint("0151", "99000000033")).toEqual([
      ["ibr-120", "invalid_value", ["/buyer/endpoint/value"]],
    ]);
    expect(endpoint("0088", "9300000000003")).toEqual([
      ["ibr-068", "invalid_value", ["/buyer/endpoint/value"]],
    ]);
    const spacedGln = refused(
      doc("payment", (d) => {
        (d.buyer as Party).endpoint = { scheme: "GLN", value: "930 000 000 0002" };
      }),
    );
    expect(spacedGln.refusals[0]?.message).toBe(
      "930 000 000 0002 (ibt-049) is written as given: give the GLN as its 13 digits, 9300000000002",
    );
    expect(endpoint("0088", "93000")).toEqual([
      ["ibr-068", "invalid_value", ["/buyer/endpoint/value"]],
    ]);
    // PINT tests a GS1 number of any length by its check digit: a GTIN-8 passes.
    const gtin8 = ok(
      doc("payment", (d) => {
        (d.buyer as Party).endpoint = { scheme: "0088", value: "96385074" };
      }),
    );
    expect(gtin8.xml).toContain('<cbc:EndpointID schemeID="0088">96385074</cbc:EndpointID>');
    // Any length, at any position: written when the check digit holds, else ibr-068.
    for (const [value, good] of [
      ["96385074", true],
      ["96385075", false],
      ["036000291452", true],
      ["10614141000415", true],
      ["10614141000416", false],
    ] as const) {
      const seller = outcome("payment", (d) => {
        (d.supplier as Party).identifiers = [{ scheme: "0088", value }];
      });
      expect(seller).toEqual(
        good ? [] : [["ibr-068", "invalid_value", ["/supplier/identifiers/0/value"]]],
      );
    }
  });

  test("an AU party's legal registration is its ABN, an NZ party's its NZBN", () => {
    // An NZ buyer whose legal id is a DUNS number: aligned-ibr-005-aunz.
    expect(
      at("payment", (d) => {
        d.buyer = {
          name: "Totara Supplies Limited",
          endpoint: { scheme: "0088", value: "9429041234563" },
          identifiers: [{ scheme: "DUNS", value: "123456789", legal: true }],
          address: { country: "NZ" },
        };
      }),
    ).toEqual([["aligned-ibr-005-aunz", "invalid_value", ["/buyer/identifiers/0/scheme"]]]);
    // An NZ seller with no legal registration: aligned-ibr-002-aunz.
    expect(
      at("nz-seller", (d) => {
        const s = d.supplier as Party;
        s.endpoint = { scheme: "0088", value: "9429041234563" };
        s.identifiers = [];
        delete s.tax_id;
      }),
    ).toEqual([["aligned-ibr-002-aunz", "missing_term", ["/supplier/identifiers"]]]);
  });

  test("the buyer has one identifier at most (ibr-sr-16)", () => {
    expect(
      at("payment", (d) => {
        (d.buyer as Party).identifiers = [
          { scheme: "GLN", value: "9300000000002" },
          { scheme: "seller_assigned", value: "C-1" },
        ];
      }),
    ).toEqual([["ibr-sr-16", "invalid_value", ["/buyer/identifiers/0", "/buyer/identifiers/1"]]]);
    expect(
      at("payment", (d) => {
        (d.buyer as Party).identifiers = [{ scheme: "GLN", value: "9300000000002" }];
        d.references = { ...d.references, customer_account: "C-1" };
      }),
    ).toEqual([
      ["ibr-sr-16", "invalid_value", ["/buyer/identifiers/0", "/references/customer_account"]],
    ]);
    // The customer account given as the seller-assigned identifier is one.
    expect(
      ok(
        doc("payment", (d) => {
          (d.buyer as Party).identifiers = [{ scheme: "seller_assigned", value: "C-1" }];
          d.references = { ...d.references, customer_account: "C-1" };
        }),
      ).ok,
    ).toBe(true);
  });

  test("a delivery address gives its country (ibr-057)", () => {
    expect(
      at("delivery", (d) => {
        delete (d.delivery as Any).location.address.country;
      }),
    ).toEqual([["ibr-057", "missing_term", ["/delivery/location/address/country"]]]);
    expect(
      ok(
        doc("delivery", (d) => {
          (d.delivery as Any).location.address = { lines: [] };
        }),
      ).ok,
    ).toBe(true);
  });
});

describe("quantities and prices", () => {
  test("an amount-only line with a base quantity whose price isn't exact is refused (ibt-146)", () => {
    expect(
      at("payment", (d) => {
        const line = (d.lines as Any)[0];
        delete line.quantity;
        delete line.unit_price;
        line.base_quantity = { value: "0.0000001" };
      }),
    ).toEqual([["ibt-146", "missing_term", ["/lines/0/unit_price"]]]);
  });
  test("a negative price worked out from a line's total and GST points at them", () => {
    expect(
      at("gst-inclusive", (d) => {
        const line = (d.lines as Any)[0];
        line.quantity = "2";
        delete line.unit_price;
        line.total = `-${line.total}`;
        line.tax.amount = `-${line.tax.amount}`;
      }).find((r) => r[0] === "ibr-027"),
    ).toEqual([
      "ibr-027",
      "invalid_value",
      ["/lines/0/total", "/lines/0/tax/amount", "/lines/0/quantity"],
    ]);
  });
});

describe("kept fragments the rules test", () => {
  const NS_DECL =
    'xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2" ' +
    'xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2"';
  const keep = (path: string, xml: string) =>
    doc("payment", (d) => {
      d.ext = { "org.peppol": { unmapped: [{ path, xml }] } };
    });
  const allowance = (flag: string, reason = true) =>
    `<cac:AllowanceCharge ${NS_DECL}><cbc:ChargeIndicator>${flag}</cbc:ChargeIndicator>` +
    (reason ? "<cbc:AllowanceChargeReason>Discount</cbc:AllowanceChargeReason>" : "") +
    '<cbc:Amount currencyID="AUD">0.00</cbc:Amount></cac:AllowanceCharge>';

  test("a price discount's ChargeIndicator: 1 or 0 refused under ibr-082 at 1.1.4, anything but false under ibr-083", () => {
    // Under a price, written when the line has one: read once placed. PINT
    // takes only false there (ibr-083), and 1.1.4 only true or false (ibr-082).
    const onPrice = (flag: string) =>
      keep("/Invoice/cac:InvoiceLine[1]/cac:Price[1]/cac:AllowanceCharge", allowance(flag, false));
    const at = ["/ext/org.peppol/unmapped/0"];
    expect(refusalsOf(refused(onPrice("1")))).toEqual([
      ["ibr-082", "invalid_value", at],
      ["ibr-083", "invalid_value", at],
    ]);
    expect(refusalsOf(refused(onPrice("0")))).toEqual([
      ["ibr-082", "invalid_value", at],
      ["ibr-083", "invalid_value", at],
    ]);
    expect(refusalsOf(refused(onPrice("0"), T113))).toEqual([["ibr-083", "invalid_value", at]]);
    expect(refusalsOf(refused(onPrice("true"), T113))).toEqual([["ibr-083", "invalid_value", at]]);
    // false, with outer spaces too, passes.
    for (const flag of ["false", " false "])
      expect(ok(onPrice(flag)).xml).toContain(`<cbc:ChargeIndicator>${flag}</cbc:ChargeIndicator>`);
    // A whole allowance or charge kept anywhere else isn't a kind checked: refused as such.
    for (const options of [T113, T114])
      expect(
        refusalsOf(
          refused(keep("/Invoice/cac:InvoiceLine[1]/cac:AllowanceCharge", allowance("0")), options),
        ),
      ).toEqual([["unmapped", "invalid_value", at]]);
    // An attribute the schema doesn't declare on the root fails it: refused under unmapped.
    expect(refusalsOf(refused(keep("/Invoice/@foo", 'foo="bar"')))).toEqual([
      ["unmapped", "invalid_value", ["/ext/org.peppol/unmapped/0"]],
    ]);
  });

  test("a tax total in another currency with a breakdown, read by toJson: aligned-ibrp-021", () => {
    const xml = ok(doc("payment")).xml;
    const total = /<cac:TaxTotal>[\s\S]*?<\/cac:TaxTotal>/.exec(xml)?.[0] as string;
    const usd = total.replaceAll('currencyID="AUD"', 'currencyID="USD"');
    const withCurrency = (x: string) =>
      x.replace(
        "</cbc:DocumentCurrencyCode>",
        "</cbc:DocumentCurrencyCode><cbc:TaxCurrencyCode>USD</cbc:TaxCurrencyCode>",
      );
    for (const received of [
      withCurrency(xml.replace(total, total + usd)),
      withCurrency(xml.replace(total, usd + total)),
      xml.replace(total, usd + total),
    ])
      expect(
        refusalsOf(refused(toJson(received).document)).filter(
          ([rule]) => rule === "aligned-ibrp-021",
        ),
      ).toHaveLength(1);
  });
});

describe("periods", () => {
  test("a period ends on or after its start, and a line's lies within the document's", () => {
    expect(at("payment", (d) => (d.period = { start: "2026-12-31", end: "2026-12-01" }))).toEqual([
      ["ibr-029", "invalid_value", ["/period/start", "/period/end"]],
    ]);
    expect(
      at(
        "payment",
        (d) => ((d.lines as Any)[0].period = { start: "2026-12-31", end: "2026-12-01" }),
      ),
    ).toEqual([["ibr-030", "invalid_value", ["/lines/0/period/start", "/lines/0/period/end"]]]);
    const within = (line: Any) =>
      outcome("payment", (d) => {
        d.period = { start: "2026-12-01", end: "2026-12-31" };
        (d.lines as Any)[0].period = line;
      });
    expect(within({ start: "2026-11-30" })).toEqual([
      ["ibr-085", "invalid_value", ["/lines/0/period/start", "/period/start"]],
    ]);
    expect(within({ end: "2027-01-01" })).toEqual([
      ["ibr-086", "invalid_value", ["/lines/0/period/end", "/period/end"]],
    ]);
    // A one-day period, a line's the same as the document's, and a line's
    // with no document period to lie within, pass.
    expect(within({ start: "2026-12-01", end: "2026-12-31" })).toEqual([]);
    expect(
      outcome("payment", (d) => (d.period = { start: "2026-12-01", end: "2026-12-01" })),
    ).toEqual([]);
    expect(
      outcome("payment", (d) => {
        d.period = { end: "2026-12-31" };
        (d.lines as Any)[0].period = { start: "2027-02-01" };
      }),
    ).toEqual([]);
    // A date already refused isn't compared.
    expect(at("payment", (d) => (d.period = { start: "2026-12-31", end: "2026-02-30" }))).toEqual([
      ["ibt-074", "invalid_value", ["/period/end"]],
    ]);
  });
});

describe("identifier formats", () => {
  const withId = (scheme: string, value: string, options = T114) =>
    outcome(
      "payment",
      (d) => {
        d.buyer = { ...(d.buyer as Any), identifiers: [{ scheme, value }] };
      },
      options,
    );
  const atEndpoint = (scheme: string, value: string) =>
    outcome("payment", (d) => {
      d.buyer = { ...(d.buyer as Any), endpoint: { scheme, value } };
    });
  test("each scheme's value in its format, or refused under the rule that fires", () => {
    const cases: [string, string, string, string][] = [
      ["0007", "1234567890", "123456789", "ibr-127"],
      ["0192", "123456785", "123456789", "ibr-069"],
      ["0184", "DK12345678", " DK12345678", "ibr-070"],
      ["0208", "0123456749", "0123456748", "ibr-113"],
      ["0201", "ABC123", "ABC12!", "ibr-114"],
      ["0210", "RSSMRA85T10A562S", "1234567890a", "ibr-115"],
      ["0211", "IT12345678903", "IT12345678901", "ibr-116"],
    ];
    for (const [scheme, good, bad, rule] of cases) {
      expect([scheme, withId(scheme, good)]).toEqual([scheme, []]);
      expect([scheme, withId(scheme, bad)]).toEqual([
        scheme,
        [[rule, "invalid_value", ["/buyer/identifiers/0/value"]]],
      ]);
    }
    expect(atEndpoint("0007", "x")).toEqual([
      ["ibr-127", "invalid_value", ["/buyer/endpoint/value"]],
    ]);
    // 9906 and 9907, the Italian addresses, are tested as 0211 and 0210 are;
    // neither is on PINT A-NZ's EAS list.
    expect(atEndpoint("9907", "x")).toEqual([
      ["ibr-115", "invalid_value", ["/buyer/endpoint/value"]],
      ["ibr-cl-25", "invalid_value", ["/buyer/endpoint/scheme"]],
    ]);
    expect(atEndpoint("9906", "IT12345678901")).toEqual([
      ["ibr-116", "invalid_value", ["/buyer/endpoint/value"]],
      ["ibr-cl-25", "invalid_value", ["/buyer/endpoint/scheme"]],
    ]);
    // 0208 at 1.1.4 also needs its first digit to be 0 or 1.
    expect(withId("0208", "2123456749")).toEqual([
      ["ibr-113", "invalid_value", ["/buyer/identifiers/0/value"]],
    ]);
    expect(withId("0208", "2123456791", T113)).toEqual([]);
    expect(withId("0208", "2123456791")).toEqual([
      ["ibr-113", "invalid_value", ["/buyer/identifiers/0/value"]],
    ]);
    // Others: 0211 checks only one that starts IT; a fiscal code of eleven is an integer.
    expect(withId("0211", "DE123")).toEqual([]);
    expect(withId("0210", "12345678901")).toEqual([]);
    // A fiscal code of sixteen has letters and digits where the rule places them.
    expect(withId("0210", "rssmra85t10a562s")).toEqual([]);
    for (const code of [
      "1SSMRA85T10A562S",
      "RSSMRAX5T10A562S",
      "RSSMRA8501XA562S",
      "RSSMRA85T10A56XS",
      "RSSMRA85T10A5621",
    ])
      expect(withId("0210", code)).toEqual([
        ["ibr-115", "invalid_value", ["/buyer/identifiers/0/value"]],
      ]);
    expect(withId("0007", " 1234567890 ")).toEqual([]);
  });
});
