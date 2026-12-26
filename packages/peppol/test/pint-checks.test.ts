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
    // Outer XML whitespace passes, as the rules read the code.
    expect(ok(doc("payment", (d) => (d.currency = " AUD "))).ok).toBe(true);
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
    // A leap day, and a time zone, are dates.
    expect(ok(doc("payment", (d) => (d.issue_date = "2028-02-29"))).ok).toBe(true);
    expect(ok(doc("payment", (d) => (d.issue_date = "2026-11-27+10:00"))).ok).toBe(true);
    expect(ok(doc("payment", (d) => (d.issue_date = "2000-02-29Z"))).ok).toBe(true);
    expect(at("payment", (d) => (d.issue_date = "1900-02-29"))).toEqual([
      ["ibt-002", "invalid_value", ["/issue_date"]],
    ]);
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

  test("a ChargeIndicator of 1 or 0: refused under ibr-082 at 1.1.4, written as given at 1.1.3", () => {
    // Under a line, always written: refused before writing.
    const onLine = keep("/Invoice/cac:InvoiceLine[1]/cac:AllowanceCharge", allowance("0"));
    expect(refusalsOf(refused(onLine))).toEqual([
      ["ibr-082", "invalid_value", ["/ext/org.peppol/unmapped/0"]],
    ]);
    expect(ok(onLine, T113).xml).toContain("<cbc:ChargeIndicator>0</cbc:ChargeIndicator>");
    // Under a price, written when the line has one: refused once placed. There
    // anything but false also fails ibr-083, at both targets.
    const onPrice = (flag: string) =>
      keep("/Invoice/cac:InvoiceLine[1]/cac:Price[1]/cac:AllowanceCharge", allowance(flag, false));
    const at = ["/ext/org.peppol/unmapped/0"];
    expect(refusalsOf(refused(onPrice("1")))).toEqual([
      ["ibr-082", "invalid_value", at],
      ["ibr-083", "invalid_value", at],
    ]);
    expect(refusalsOf(refused(onPrice("true"), T113))).toEqual([["ibr-083", "invalid_value", at]]);
    expect(ok(onPrice("false")).xml).toContain("<cbc:ChargeIndicator>false</cbc:ChargeIndicator>");
    // true and false, with outer spaces, pass.
    expect(
      ok(keep("/Invoice/cac:InvoiceLine[1]/cac:AllowanceCharge", allowance(" false "))).ok,
    ).toBe(true);
    // Where it isn't placed, it isn't written: nothing to refuse.
    const nowhere = ok(keep("/Invoice/cac:InvoiceLine[9]/cac:AllowanceCharge", allowance("0")));
    expect(nowhere.report.warnings.map((w) => w.code)).toContain("W_UNMAPPED_NOT_PLACED");
    expect(
      ok(keep("/Invoice/cac:InvoiceLine[1]/cac:AllowanceCharge", "<cac:AllowanceCharge>")).ok,
    ).toBe(true);
    expect(ok(keep("/Invoice/@foo", 'foo="bar"')).ok).toBe(true);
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
