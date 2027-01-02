/**
 * keptChecks: the rules PINT A-NZ tests on kept fragments of the kinds the
 * library writes, read on the written document, at each target.
 */
import { describe, expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import * as keptChecksModule from "../src/kept-checks";
import { KEPT_OWN, KEPT_READS, type KeptFinding, keptChecks } from "../src/kept-checks";
import { KEPT_RULES, keptEvaluated, keptPlace } from "../src/kept-rules";
import { TARGETS } from "../src/targets";
import { toUbl } from "../src/to-ubl";
import { parseXml } from "../src/xml/parse";
import type { XmlElement } from "../src/xml/tree";
import { toJson } from "./helpers";
import { CASES, SECOND_TOTALS } from "./kept-checks-cases";

/** The element at a path such as /Invoice/cac:TaxTotal[2], and its parent. */
function at(root: XmlElement, path: string): { el: XmlElement; parent: XmlElement } {
  let parent = root;
  let el = root;
  for (const step of path.split("/").slice(2)) {
    const [, local, n] = /^\w+:(\w+)(?:\[(\d+)\])?$/.exec(step) as RegExpExecArray;
    const found = el.children.filter(
      (c): c is XmlElement => c.kind === "element" && c.local === local,
    )[Number(n ?? 1) - 1];
    if (found === undefined) throw new Error(`no ${step} in ${path}`);
    parent = el;
    el = found;
  }
  return { el, parent };
}

function rules(
  xml: string,
  kept: string[],
  target: (typeof TARGETS)[number],
  fields: string[] = [],
): string[] {
  const root = parseXml(xml);
  const placed = kept.map((path, index) => ({ index, path, ...at(root, path) }));
  // The document's own tax currency code, written beside the kept fragments.
  const written = new Map(fields.map((path) => [at(root, path).el, "/tax_currency/code"]));
  return [
    ...new Set(keptChecks(root, placed, target, written).map((f: KeptFinding) => f.rule)),
  ].sort();
}

describe("kept fragments are checked as PINT A-NZ tests them", () => {
  for (const kase of CASES)
    for (const target of TARGETS)
      test(`${kase.name} (${target})`, () => {
        const shown = [
          ...kase.expect[target].filter((r) => !kase.hidden?.includes(r)),
          ...(kase.limit?.[target] ?? []),
        ];
        expect(rules(kase.xml, kase.kept, target, kase.fields)).toEqual(shown.sort());
      });

  test("each finding points at the kept fragments it is on", () => {
    const kase = CASES.find((k) => k.name === "two payees (the schema refuses it)");
    const root = parseXml(kase?.xml ?? "");
    const placed = (kase?.kept ?? []).map((path, index) => ({ index, path, ...at(root, path) }));
    expect(keptChecks(root, placed, "pint-aunz@1.1.3").map((f) => f.pointers)).toEqual([
      ["/ext/org.peppol/unmapped/0", "/ext/org.peppol/unmapped/1"],
    ]);
  });
});

describe("the rules evaluated on a kept fragment, by where it is placed", () => {
  test("each place is the fragment's own path, at the root its line is", () => {
    expect(keptPlace("/Invoice/cac:TaxTotal[2]")).toBe("tax-total");
    expect(keptPlace("/CreditNote/cac:CreditNoteLine[1]/cac:Price[1]/cac:AllowanceCharge[1]")).toBe(
      "price-discount",
    );
    expect(keptPlace("/CreditNote/cac:InvoiceLine[1]/cac:DocumentReference[1]")).toBeUndefined();
    expect(keptPlace("/Invoice/cac:PayeeParty[1]/cac:PartyName[1]")).toBeUndefined();
  });

  test("a place's rules, and those evaluated everywhere", () => {
    expect(keptEvaluated("/Invoice/cac:PayeeParty[1]").has("ibr-017")).toBe(true);
    expect(keptEvaluated("/Invoice/cac:Note[1]").has("ibr-017")).toBe(false);
    expect(keptEvaluated("/Invoice/cac:Note[1]").has("ibr-079")).toBe(true);
  });
});

describe("a refusal of the caller's fields hides no kept finding", () => {
  const through = (name: string, wrongTotal: boolean) => {
    const kase = CASES.find((k) => k.name === name);
    const { document } = toJson(kase?.xml ?? "");
    if (wrongTotal) (document.totals as { total: string }).total = "1.00";
    const out = toUbl(document, { target: "pint-aunz@1.1.4" });
    return out.ok ? [] : [...new Set(out.refusals.map((r) => r.rule))].sort();
  };
  test("kept rules are named beside a wrong total", () => {
    expect(through("a document reference with a blank id", false)).toEqual(["ibr-052", "ibr-079"]);
    expect(through("a document reference with a blank id", true)).toEqual(
      expect.arrayContaining(["ibr-052", "ibr-079", "ibr-co-15"]),
    );
  });
  test("a kept check that reads a refused field isn't named: leaving it out mustn't add one", () => {
    const refusedAt = (name: string, edit: (d: Record<string, unknown>) => void) => {
      const kase = CASES.find((k) => k.name === name);
      const { document } = toJson(kase?.xml ?? "");
      edit(document as unknown as Record<string, unknown>);
      const out = toUbl(document, { target: "pint-aunz@1.1.4" });
      return out.ok ? [] : out.refusals.map((r) => r.rule);
    };
    // A bad currency: the discount's ibr-126 and the tax currency's rules read it.
    const badCurrency = (d: Record<string, unknown>) => {
      d.currency = "QQQ";
    };
    expect(refusedAt("a price discount", badCurrency)).not.toContain("ibr-126");
    expect(refusedAt("a tax currency and its total", badCurrency)).not.toEqual(
      expect.arrayContaining(["ibr-sr-65"]),
    );
    // A bad unit price: the discount's aligned-ibrp-004 reads it.
    const rules = refusedAt("a price discount", (d) => {
      ((d.lines as Record<string, unknown>[])[0] as Record<string, unknown>).unit_price = "abc";
    });
    expect(rules).toContain("decimal");
    expect(rules).not.toContain("aligned-ibrp-004");
    // A bad net or quantity: the price can be derived from them.
    for (const key of ["net", "quantity"]) {
      const derived = refusedAt("a price discount", (d) => {
        const line = (d.lines as Record<string, unknown>[])[0] as Record<string, unknown>;
        line[key] = "abc";
        delete line.unit_price;
      });
      expect(derived).toContain("decimal");
      expect(derived).not.toContain("aligned-ibrp-004");
    }
  });
  test("a fragment the schema refuses before writing hides every kept rule, on any fragment", () => {
    const kase = CASES.find((k) => k.name === "a document reference with a blank id");
    const xml = (kase?.xml ?? "").replace(
      "<cac:AdditionalDocumentReference>",
      '<cac:AdditionalDocumentReference><cbc:ID foo="x">REF-2</cbc:ID></cac:AdditionalDocumentReference><cac:AdditionalDocumentReference>',
    );
    const out = toUbl(toJson(xml).document, { target: "pint-aunz@1.1.4" });
    expect(out.ok ? [] : out.refusals.map((r) => r.rule)).toEqual(["unmapped"]);
  });
  test("an empty kept indicator fails the schema, so its indicator rule isn't named", () => {
    expect(through("a price discount that is neither (the schema refuses it)", false)).toEqual([
      "unmapped",
    ]);
  });
  test("a kept schema failure is named beside a wrong total, alone among the kept refusals", () => {
    const rules = through("two payees (the schema refuses it)", true);
    expect(rules).toEqual(expect.arrayContaining(["ibr-co-15", "unmapped"]));
    expect(rules.filter((r) => !r.startsWith("ibr-co"))).toEqual(["unmapped"]);
  });
});

describe("what each kept rule reads", () => {
  test("every kept rule reads only its fragment, or names the document fields it reads", () => {
    const rules = [
      ...KEPT_RULES,
      ...readFileSync(new URL("../src/kept-checks.ts", import.meta.url), "utf8").matchAll(
        /fail\(\s*"([^"]+)"/g,
      ),
    ].map((r) => (typeof r === "string" ? r : (r[1] as string)));
    const unsaid = rules.filter((r) => !KEPT_OWN.has(r) && !(r in KEPT_READS));
    expect(unsaid).toEqual([]);
    expect(Object.keys(KEPT_READS).filter((r) => KEPT_OWN.has(r))).toEqual([]);
  });
});

const XML_TIME =
  '<cbc:IssueTime xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">10:30:00</cbc:IssueTime>';

describe("a refused payment means beside the kept pass", () => {
  const payment = () =>
    JSON.parse(
      readFileSync(new URL("../../../vectors/converter/payment.json", import.meta.url), "utf8"),
    ).document as Record<string, unknown> & { payment: { means: Record<string, unknown>[] } };
  test.each([[5], [null], [true], [[]], ["x"], [undefined]])(
    "a BPAY means whose bpay is %p: refused there alone, with or without a kept fragment",
    (value) => {
      for (const withKept of [false, true]) {
        const d = payment();
        const means = d.payment.means.find((m) => m.code === "BPAY") as Record<string, unknown>;
        if (value === undefined) delete means.bpay;
        else means.bpay = value;
        if (withKept)
          d.ext = {
            "org.peppol": {
              unmapped: [{ path: "/Invoice/cbc:IssueTime[1]", xml: XML_TIME }],
            },
          };
        const out = toUbl(d as never, { target: "pint-aunz@1.1.4" });
        if (out.ok) throw new Error("expected a refusal");
        const at =
          value === undefined ? "/payment/means/2/bpay/biller_code" : "/payment/means/2/bpay";
        expect(out.refusals.map((r) => [r.rule, r.pointers])).toEqual([
          [value === undefined ? "aligned-ibrp-016" : "ibg-16", [at]],
        ]);
      }
    },
  );
});

describe("a kept pass that can't run", () => {
  test("refuses the kept fragments, beside the caller's refusals, rather than losing them", () => {
    const d = JSON.parse(
      readFileSync(new URL("../../../vectors/converter/payment.json", import.meta.url), "utf8"),
    ).document as Record<string, unknown>;
    d.currency = 5;
    d.ext = { "org.peppol": { unmapped: [{ path: "/Invoice/cbc:IssueTime[1]", xml: XML_TIME }] } };
    const spy = spyOn(keptChecksModule, "keptChecks").mockImplementation(() => {
      throw new Error("no");
    });
    try {
      const out = toUbl(d as never, { target: "pint-aunz@1.1.4" });
      if (out.ok) throw new Error("expected a refusal");
      expect(out.refusals.at(-1)).toMatchObject({
        rule: "unmapped",
        pointers: ["/ext/org.peppol/unmapped/0"],
      });
      expect(out.refusals.length).toBeGreaterThan(1);
    } finally {
      spy.mockRestore();
    }
  });
});

describe("a reason kept inside a mapped allowance's tax category", () => {
  // Observed at both targets: one reason on the S category passes, two fail ibr-sr-61.
  const received = (reasons: string[]) => {
    const vector = JSON.parse(
      readFileSync(
        new URL("../../../vectors/converter/allowances-charges.json", import.meta.url),
        "utf8",
      ),
    );
    const xml = (toUbl(vector.document, { target: "pint-aunz@1.1.4" }) as { xml: string }).xml
      .replace(/>\s+</g, "><")
      .replace(
        /(<cac:AllowanceCharge><cbc:ChargeIndicator>(?:(?!<\/cac:AllowanceCharge>).)*?<cac:TaxCategory><cbc:ID>S<\/cbc:ID><cbc:Percent>[^<]*<\/cbc:Percent>)/,
        `$1${reasons.map((r) => `<cbc:TaxExemptionReason>${r}</cbc:TaxExemptionReason>`).join("")}`,
      );
    return toJson(xml).document;
  };
  for (const target of TARGETS)
    test(`one is written, two are refused under ibr-sr-61 (${target})`, () => {
      expect(toUbl(received(["A"]), { target }).ok).toBe(true);
      const two = toUbl(received(["A", "B"]), { target });
      expect(two.ok ? [] : two.refusals.map((r) => r.rule)).toEqual(["ibr-sr-61"]);
    });
});

describe("a kept second tax total", () => {
  test.each(SECOND_TOTALS.map((t) => [t.name, t] as const))(
    "%s: refused as the validator fires on it, s-08 aside",
    (name, { xml, fired }) => {
      const { document } = toJson(xml);
      for (const target of TARGETS) {
        const out = toUbl(document, { target });
        const rules = out.ok ? [] : [...new Set(out.refusals.map((r) => r.rule))];
        // One with a breakdown leaves the category rows unchecked: refused under
        // `unmapped`, which takes aligned-ibrp-021's place (and s-08's).
        const breakdown = name !== "with no breakdown";
        const expected = fired.filter((r) => r !== "aligned-ibrp-s-08-aunz");
        expect(rules.sort()).toEqual(
          (breakdown
            ? [...expected.filter((r) => r !== "aligned-ibrp-021"), "unmapped"]
            : expected
          ).sort(),
        );
      }
    },
  );
});
