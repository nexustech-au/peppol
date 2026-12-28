// Which PINT A-NZ rules can fail on a kept fragment where its path places it
// (src/kept-fragments.ts), and the count rules toUbl evaluates on the written
// document (src/kept-counts.ts).
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { keptExistsFindings } from "../src/kept-exists";
import { type CoveredRule, keptRules, reachingRules, uncheckedRules } from "../src/kept-fragments";
import { keptEvaluated } from "../src/kept-rules";
import { toUbl } from "../src/to-ubl";
import { parseXml } from "../src/xml/parse";
import type { XmlElement } from "../src/xml/tree";
import { officialExamples, toJson, VECTORS } from "./helpers";

const NS = [
  'xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2"',
  'xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2"',
].join(" ");
const T114 = "pint-aunz@1.1.4" as const;

describe("keptRules: the rules that reach a kept fragment at its place", () => {
  test("a price discount isn't reached by the allowance rules shadowed there; a line's charge is", () => {
    const rules = keptRules(
      {
        path: "/Invoice/cac:InvoiceLine[1]/cac:Price[1]/cac:AllowanceCharge[1]",
        xml: `<cac:AllowanceCharge ${NS}><cbc:ChargeIndicator>false</cbc:ChargeIndicator><cbc:Amount currencyID="AUD">1.00</cbc:Amount><cbc:BaseAmount currencyID="AUD">10.00</cbc:BaseAmount></cac:AllowanceCharge>`,
      },
      T114,
    );
    // Observed not to fire on a price discount, at either target.
    expect(rules).not.toContain("aligned-ibrp-054");
    expect(rules).not.toContain("ibr-031");
    expect(rules).toContain("ibr-083");
    // Not the document-level amount rule kept off a price's allowance (aligned-ibrp-005 reads no price discount).
    expect(rules).not.toContain("aligned-ibrp-005");
    const line = keptRules(
      {
        path: "/Invoice/cac:InvoiceLine[1]/cac:AllowanceCharge[1]",
        xml: `<cac:AllowanceCharge ${NS}><cbc:ChargeIndicator>true</cbc:ChargeIndicator><cbc:Amount currencyID="AUD">1.00</cbc:Amount></cac:AllowanceCharge>`,
      },
      T114,
    );
    expect(line).toContain("aligned-ibrp-054");
    expect(line).toContain("ibr-031");
  });

  test("the rules observed otherwise at 1.1.4 reach there, and the published ones at 1.1.3", () => {
    const rep = (path: string, xml: string, target: typeof T114 | "pint-aunz@1.1.3") =>
      keptRules({ path, xml: `${xml.replace(/^<([\w:]+)/, `<$1 ${NS}`)}` }, target);
    const scheme = rep(
      "/Invoice/cac:TaxRepresentativeParty[1]/cac:PartyTaxScheme[1]",
      "<cac:PartyTaxScheme><cac:TaxScheme><cbc:ID>GST</cbc:ID></cac:TaxScheme></cac:PartyTaxScheme>",
      T114,
    );
    expect(scheme).toContain("aligned-ibr-006-aunz");
    expect(scheme).toContain("ibr-sr-64");
    expect(scheme).not.toContain("ibr-sr-57");
    expect(scheme).not.toContain("ibr-056");
    const at113 = rep(
      "/Invoice/cac:TaxRepresentativeParty[1]/cac:PartyTaxScheme[1]",
      "<cac:PartyTaxScheme><cac:TaxScheme><cbc:ID>GST</cbc:ID></cac:TaxScheme></cac:PartyTaxScheme>",
      "pint-aunz@1.1.3",
    );
    expect(at113).toContain("ibr-sr-57");
    expect(at113).toContain("ibr-056");
    expect(at113).not.toContain("aligned-ibr-006-aunz");
    // A credit note's tax total, at 1.1.4 only.
    const cn = (target: typeof T114 | "pint-aunz@1.1.3") =>
      rep(
        "/CreditNote/cac:TaxTotal[2]",
        '<cac:TaxTotal><cbc:TaxAmount currencyID="AUD">1.00</cbc:TaxAmount></cac:TaxTotal>',
        target,
      );
    expect(cn(T114)).toEqual(expect.arrayContaining(["ibr-124", "ibr-co-14"]));
    expect(cn("pint-aunz@1.1.3")).not.toContain("ibr-124");
    // A paid amount and an instalment due date, at 1.1.4 only.
    const paid = (target: typeof T114 | "pint-aunz@1.1.3") =>
      rep(
        "/Invoice/cac:PrepaidPayment[1]",
        '<cac:PrepaidPayment><cbc:PaidAmount currencyID="AUD">1.00</cbc:PaidAmount><cbc:ReceivedDate>2026-01-01</cbc:ReceivedDate></cac:PrepaidPayment>',
        target,
      );
    expect(paid(T114)).toEqual(expect.arrayContaining(["ibr-126", "ibr-cl-03", "ibr-073"]));
    expect(paid("pint-aunz@1.1.3")).not.toContain("ibr-cl-03");
    // The counts that fire at 1.1.4 only.
    expect(
      rep(
        "/Invoice/cac:InvoiceLine[1]/cac:DespatchLineReference[2]",
        "<cac:DespatchLineReference><cbc:LineID>1</cbc:LineID></cac:DespatchLineReference>",
        T114,
      ),
    ).toContain("ibr-sr-67");
    expect(
      rep(
        "/Invoice/cac:AccountingSupplierParty[1]/cac:Party[1]/cac:PartyIdentification[2]",
        '<cac:PartyIdentification><cbc:ID schemeID="SEPA">A</cbc:ID></cac:PartyIdentification>',
        T114,
      ),
    ).toContain("ibr-sr-69");
    expect(
      rep(
        "/Invoice/cac:InvoiceLine[1]/cac:DocumentReference[2]",
        "<cac:DocumentReference><cbc:ID>X</cbc:ID></cac:DocumentReference>",
        T114,
      ),
    ).toContain("ibr-sr-68");
    expect(
      rep(
        "/Invoice/cac:TaxTotal[2]",
        '<cac:TaxTotal><cbc:TaxAmount currencyID="AUD">1.00</cbc:TaxAmount></cac:TaxTotal>',
        T114,
      ),
    ).toEqual(expect.arrayContaining(["ibr-sr-65", "ibr-sr-66"]));
    expect(
      rep(
        "/Invoice/cac:AccountingSupplierParty[1]/cac:Party[1]/cac:PartyTaxScheme[2]",
        "<cac:PartyTaxScheme><cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:PartyTaxScheme>",
        T114,
      ),
    ).toContain("ibr-sr-70");
  });

  test("a line note is reached by ibr-sr-34; a supplier trading name by ibr-099", () => {
    expect(
      keptRules({
        path: "/Invoice/cac:InvoiceLine[2]/cbc:Note[1]",
        xml: `<cbc:Note ${NS}>n</cbc:Note>`,
      }),
    ).toContain("ibr-sr-34");
    expect(
      keptRules({
        path: "/CreditNote/cac:CreditNoteLine[1]/cbc:Note[1]",
        xml: `<cbc:Note ${NS}>n</cbc:Note>`,
      }),
    ).toContain("ibr-sr-34");
    expect(
      keptRules({
        path: "/Invoice/cac:AccountingSupplierParty[1]/cac:Party[1]/cac:PartyName[1]",
        xml: `<cac:PartyName ${NS}><cbc:Name>Trading</cbc:Name></cac:PartyName>`,
      }),
    ).toContain("ibr-099");
  });

  test("a kept attribute is reached by the rules that read it", () => {
    const rules = keptRules({
      path: "/Invoice/cac:LegalMonetaryTotal[1]/cbc:PayableAmount[1]/@currencyID",
      xml: 'currencyID="AUD"',
    });
    expect(rules).toContain("ibr-126");
  });

  test("none for a fragment that isn't what its path names, or isn't well-formed", () => {
    expect(keptRules({ path: "/Invoice/cbc:Note[1]", xml: `<cbc:ID ${NS}>x</cbc:ID>` })).toEqual(
      [],
    );
    expect(keptRules({ path: "/Invoice/cbc:Note[1]", xml: "<unclosed>" })).toEqual([]);
  });

  test("every kept fragment of every vector is read without throwing, at both targets", () => {
    // The vectors keep nothing as written, so each gets a field toJson keeps
    // (AccountingCost, on the document and on each line); the official
    // examples, where downloaded, keep many.
    const cost = "<cbc:AccountingCost>4217:2323:2323</cbc:AccountingCost>";
    const withKept = (xml: string) =>
      xml
        .replace(/<cac:AccountingSupplierParty>/, `${cost}<cac:AccountingSupplierParty>`)
        .replace(
          /(<\/cbc:LineExtensionAmount>)(?=[\s\S]*?<\/cac:(Invoice|CreditNote)Line>)/g,
          `$1${cost}`,
        );
    const sources = [
      ...[
        "allowances-charges",
        "delivery",
        "header-and-references",
        "lines-and-items",
        "lines-base-quantity",
        "parties",
        "payment",
        "credit-note-two-references",
        "special-characters",
        "wallet",
      ].map((name) =>
        withKept(readFileSync(new URL(`converter/out/${name}.xml`, VECTORS), "utf8")),
      ),
      ...officialExamples().map((e) => e.xml),
    ];
    let read = 0;
    for (const xml of sources) {
      const kept = toJson(xml).document.ext?.["org.peppol"]?.unmapped ?? [];
      expect(kept.length).toBeGreaterThan(0);
      for (const fragment of kept)
        for (const target of ["pint-aunz@1.1.3", "pint-aunz@1.1.4"] as const) {
          expect(
            Array.isArray(uncheckedRules(fragment, target, keptEvaluated(fragment.path))),
          ).toBe(true);
          read++;
        }
    }
    expect(read).toBeGreaterThan(0);
  }, 60_000);

  test("a type code kept is reached by a rule reading it as self::", () => {
    expect(
      keptRules({
        path: "/Invoice/cbc:InvoiceTypeCode[1]",
        xml: `<cbc:InvoiceTypeCode ${NS}>380</cbc:InvoiceTypeCode>`,
      }),
    ).toContain("ibr-cl-01");
  });

  test("forms no published rule uses yet: a name's start, and a path on past an attribute", () => {
    const rule = (context: string[][], reads: string[][]): CoveredRule => ({
      id: "x",
      targets: [T114],
      context,
      reads,
    });
    const note = {
      path: "/Invoice/cbc:TaxPointDate[1]",
      xml: `<cbc:TaxPointDate ${NS}>2026-01-01</cbc:TaxPointDate>`,
    };
    expect(reachingRules([rule([["//", "*{starts=Tax}"]], [])], note, T114)).toEqual(["x"]);
    expect(reachingRules([rule([["//", "*{starts=Due}"]], [])], note, T114)).toEqual([]);
    // A step after an attribute selects nothing, but the path passes through the kept date.
    expect(
      reachingRules([rule([["/"]], [["/", "//", "cbc:TaxPointDate", "@a", "b"]])], note, T114),
    ).toEqual(["x"]);
    expect(
      reachingRules([rule([["/"]], [["/", "//", "cbc:DueDate", "@a", "b"]])], note, T114),
    ).toEqual([]);
    // Past a node outside the fragment: an attribute with a step after it, and a self:: step.
    expect(reachingRules([rule([["/"]], [["/", "*", "@a", "b"]])], note, T114)).toEqual([]);
    expect(reachingRules([rule([["/"]], [["/", "*", "self::ubl:Invoice"]])], note, T114)).toEqual(
      [],
    );
    // A guard: the kept element is read only where the rest goes on in it.
    const lineNote = (inner: string) => ({
      path: "/Invoice/cac:InvoiceLine[1]/cac:Item[1]",
      xml: `<cac:Item ${NS}>${inner}</cac:Item>`,
    });
    const guarded = rule([["cac:InvoiceLine"]], [["cac:Item", '?["cbc:Name"]']]);
    expect(
      reachingRules([guarded], lineNote("<cbc:Description>d</cbc:Description>"), T114),
    ).toEqual([]);
    expect(reachingRules([guarded], lineNote("<cbc:Name>n</cbc:Name>"), T114)).toEqual(["x"]);
    // A self:: step keeps the node when it names it.
    expect(
      reachingRules(
        [rule([["/"]], [["/", "//", "cbc:TaxPointDate", "self::cbc:TaxPointDate"]])],
        note,
        T114,
      ),
    ).toEqual(["x"]);
  });

  test("uncheckedRules leaves out the rules evaluated there, and the count rules", () => {
    const note = {
      path: "/Invoice/cac:InvoiceLine[1]/cbc:Note[1]",
      xml: `<cbc:Note ${NS}>n</cbc:Note>`,
    };
    expect(uncheckedRules(note, T114, new Set())).not.toContain("ibr-sr-34");
    const all = keptRules(note, T114);
    expect(uncheckedRules(note, T114, new Set(all))).toEqual([]);
  });
});

describe("the count rules, on the written document", () => {
  test("a kept line despatch reference: one is written at both targets, a second is refused at 1.1.4 under ibr-sr-67", () => {
    const xml = readFileSync(new URL("converter/out/payment.xml", VECTORS), "utf8");
    const { document } = toJson(xml);
    const ref = (n: number) => ({
      path: `/Invoice/cac:InvoiceLine[1]/cac:DespatchLineReference[${n}]`,
      xml: `<cac:DespatchLineReference xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2" xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2"><cbc:LineID>NA</cbc:LineID><cac:DocumentReference><cbc:ID>D-${n}</cbc:ID></cac:DocumentReference></cac:DespatchLineReference>`,
    });
    const keep = (...unmapped: ReturnType<typeof ref>[]) => ({
      ...document,
      ext: { "org.peppol": { ...document.ext?.["org.peppol"], unmapped } },
    });
    for (const target of ["pint-aunz@1.1.3", T114] as const) {
      expect(toUbl(keep(ref(1)), { target }).ok).toBe(true);
      const two = toUbl(keep(ref(1), ref(2)), { target });
      expect(two.ok ? [] : two.refusals.map((r) => r.rule)).toEqual(
        target === T114 ? ["ibr-sr-67"] : [],
      );
    }
  });

  test("a second invoice note kept beside the document's is refused under ibr-sr-51; alone it is written", () => {
    const xml = readFileSync(new URL("converter/out/payment.xml", VECTORS), "utf8").replace(
      "<cbc:InvoiceTypeCode>380</cbc:InvoiceTypeCode>",
      "<cbc:InvoiceTypeCode>380</cbc:InvoiceTypeCode><cbc:Note>a</cbc:Note>",
    );
    const { document } = toJson(xml);
    const kept = {
      path: "/Invoice/cbc:Note[2]",
      xml: '<cbc:Note xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">b</cbc:Note>',
    };
    const keep = (d: typeof document) => ({
      ...d,
      ext: { "org.peppol": { ...d.ext?.["org.peppol"], unmapped: [kept] } },
    });
    const { notes: _notes, ...none } = document;
    for (const target of ["pint-aunz@1.1.3", T114] as const) {
      const both = toUbl(keep(document), { target });
      expect(both.ok ? [] : both.refusals.map((r) => r.rule)).toEqual(["ibr-sr-51"]);
      expect(toUbl(keep(none), { target }).ok).toBe(true);
    }
  });

  test("a second payment identifier kept beside the reference is refused under aligned-ibrp-065", () => {
    const xml = readFileSync(new URL("converter/out/payment.xml", VECTORS), "utf8").replace(
      "<cbc:PaymentID>INV-1004</cbc:PaymentID>",
      "<cbc:PaymentID>INV-1004</cbc:PaymentID><cbc:PaymentID>EXTRA</cbc:PaymentID>",
    );
    for (const target of ["pint-aunz@1.1.3", T114] as const) {
      const out = toUbl(toJson(xml).document, { target });
      // The reference is written where it was given, so the kept one makes two.
      expect(out.ok ? [] : out.refusals.map((r) => [r.rule, r.pointers])).toEqual([
        ["aligned-ibrp-065", ["/ext/org.peppol/unmapped/0"]],
      ]);
    }
  });

  test("a second line note kept beside the line's own is refused under ibr-sr-34", () => {
    const xml = readFileSync(
      new URL("converter/out/allowances-charges.xml", VECTORS),
      "utf8",
    ).replace(
      '<cbc:InvoicedQuantity unitCode="EA">2</cbc:InvoicedQuantity>',
      '<cbc:Note>a</cbc:Note><cbc:Note>b</cbc:Note><cbc:InvoicedQuantity unitCode="EA">2</cbc:InvoicedQuantity>',
    );
    const { document } = toJson(xml);
    const out = toUbl(document, { target: T114 });
    expect(out.ok ? [] : out.refusals.map((r) => r.rule)).toContain("ibr-sr-34");
  });
});

describe("the existence rules, on the written document", () => {
  const source = readFileSync(new URL("converter/out/allowances-charges.xml", VECTORS), "utf8");
  const refusedRules = (xml: string) => {
    const out = toUbl(toJson(xml).document, { target: T114 });
    return out.ok ? [] : out.refusals.map((r) => [r.rule, r.pointers]);
  };
  test("a kept item attribute with no value fails ibr-054; with one it is written", () => {
    const at = (inner: string) =>
      source.replace(
        "</cac:ClassifiedTaxCategory>\n    </cac:Item>",
        `</cac:ClassifiedTaxCategory><cac:AdditionalItemProperty>${inner}</cac:AdditionalItemProperty>\n    </cac:Item>`,
      );
    expect(refusedRules(at("<cbc:Name>Colour</cbc:Name>"))).toContainEqual([
      "ibr-054",
      ["/ext/org.peppol/unmapped/0"],
    ]);
    expect(refusedRules(at("<cbc:Name>Colour</cbc:Name><cbc:Value>Red</cbc:Value>"))).toEqual([]);
  });

  test("a kept tax scheme with no company identifier fails ibr-sr-57", () => {
    const xml = source.replace(
      "</cac:PartyTaxScheme>\n      <cac:PartyLegalEntity>",
      "</cac:PartyTaxScheme><cac:PartyTaxScheme><cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:PartyTaxScheme>\n      <cac:PartyLegalEntity>",
    );
    expect(refusedRules(xml).map(([rule]) => rule)).toContain("ibr-sr-57");
  });

  test("an empty invoicing period is ibr-co-19's at 1.1.3, and not at 1.1.4 (ibr-079 fires)", () => {
    const root = parseXml(
      `<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2" ${NS}><cac:InvoicePeriod/></Invoice>`,
    );
    const period = root.children.find((c) => c.kind === "element") as XmlElement;
    const kept = new Map([[0, { el: period }]]);
    expect(keptExistsFindings(root, kept, T114)).toEqual([]);
    expect(keptExistsFindings(root, kept, "pint-aunz@1.1.3").map((f) => f.rule)).toEqual([
      "ibr-co-19",
    ]);
  });

  test("at 1.1.4 a tax representative's scheme with no company identifier isn't ibr-sr-57's", () => {
    const root = parseXml(
      `<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2" ${NS}><cac:TaxRepresentativeParty><cac:PartyTaxScheme><cac:TaxScheme><cbc:ID>GST</cbc:ID></cac:TaxScheme></cac:PartyTaxScheme></cac:TaxRepresentativeParty></Invoice>`,
    );
    const party = root.children.find((c) => c.kind === "element") as XmlElement;
    const kept = new Map([[0, { el: party }]]);
    expect(keptExistsFindings(root, kept, T114)).toEqual([]);
    expect(keptExistsFindings(root, kept, "pint-aunz@1.1.3").map((f) => f.rule)).toEqual([
      "ibr-sr-57",
    ]);
  });

  test("an invoicing period kept with only a description fails ibr-co-19; with a code it passes", () => {
    const found = keptExistsFindings(
      parseXml(
        `<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2" ${NS}><cac:InvoicePeriod><cbc:Description>x</cbc:Description></cac:InvoicePeriod></Invoice>`,
      ),
      new Map(),
      T114,
    );
    // Where nothing is kept, the library's own period is checked where it is given.
    expect(found).toEqual([]);
    const root = parseXml(
      `<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2" ${NS}><cac:InvoicePeriod><cbc:Description>x</cbc:Description></cac:InvoicePeriod></Invoice>`,
    );
    const period = root.children.find((c) => c.kind === "element") as XmlElement;
    expect(
      keptExistsFindings(root, new Map([[3, { el: period }]]), T114).map((f) => [
        f.rule,
        f.indexes,
      ]),
    ).toEqual([["ibr-co-19", [3]]]);
    // Kept below the period: the description in a period otherwise empty.
    const description = period.children.find((c) => c.kind === "element") as XmlElement;
    expect(
      keptExistsFindings(root, new Map([[1, { el: description }]]), T114).map((f) => f.indexes),
    ).toEqual([[1]]);
    // With a description code, it passes.
    const coded = parseXml(
      `<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2" ${NS}><cac:InvoicePeriod><cbc:DescriptionCode>3</cbc:DescriptionCode></cac:InvoicePeriod></Invoice>`,
    );
    const codedPeriod = coded.children.find((c) => c.kind === "element") as XmlElement;
    expect(keptExistsFindings(coded, new Map([[0, { el: codedPeriod }]]), T114)).toEqual([]);
  });
});

describe("the tax total's own amount: ibr-124 beside aligned-ibrp-005", () => {
  // Observed: an invoice's tax amount past the decimals fires both at both targets
  // (1.1.3: past 2; 1.1.4: past the currency's); a credit note's, ibr-124 at 1.1.4 only.
  const tax = (name: string, more: string, currency?: string) => {
    const xml = readFileSync(new URL(`converter/out/${name}.xml`, VECTORS), "utf8");
    const at = /(<cac:TaxTotal>\s*<cbc:TaxAmount currencyID="AUD">)([0-9.]+)</.exec(
      xml,
    ) as RegExpExecArray;
    const changed = `${xml.slice(0, at.index + (at[1] as string).length)}${at[2]}${more}${xml.slice(at.index + at[0].length - 1)}`;
    return toJson(
      currency === undefined
        ? changed
        : changed.replaceAll('"AUD"', `"${currency}"`).replace(">AUD<", `>${currency}<`),
    ).document;
  };
  const named = (d: ReturnType<typeof tax>, target: "pint-aunz@1.1.3" | "pint-aunz@1.1.4") => {
    const out = toUbl(d, { target });
    return out.ok
      ? []
      : out.refusals.filter((r) => r.pointers.includes("/totals/tax")).map((r) => r.rule);
  };
  test("an invoice's at both targets; a credit note's at 1.1.4 only", () => {
    for (const target of ["pint-aunz@1.1.3", T114] as const) {
      expect(named(tax("payment", "0"), target)).toEqual(["aligned-ibrp-005", "ibr-124"]);
      expect(named(tax("credit-note-two-references", "0"), target)).toEqual(
        target === T114 ? ["aligned-ibrp-005", "ibr-124"] : ["aligned-ibrp-005"],
      );
    }
  });
  test("past the currency's decimals at 1.1.4: three in BHD is none, four is both", () => {
    expect(named(tax("payment", "0", "BHD"), T114)).toEqual([]);
    expect(named(tax("payment", "00", "BHD"), T114)).toEqual(["aligned-ibrp-005", "ibr-124"]);
    expect(named(tax("payment", "0", "BHD"), "pint-aunz@1.1.3")).toEqual([
      "aligned-ibrp-005",
      "ibr-124",
    ]);
  });
});

describe("the seller's identifiers in scheme SEPA", () => {
  // Observed: two fire ibr-sr-69 at 1.1.4 only; one fires nothing.
  const withIds = (n: number) => {
    const v = JSON.parse(
      readFileSync(new URL("converter/allowances-charges.json", VECTORS), "utf8"),
    );
    const d = v.document;
    d.supplier.identifiers = [
      ...(d.supplier.identifiers ?? []),
      ...Array.from({ length: n }, (_, i) => ({ scheme: "SEPA", value: `A${i + 1}` })),
    ];
    return d;
  };
  test("two are refused under ibr-sr-69 at 1.1.4, and written at 1.1.3; one is written at both", () => {
    const two = toUbl(withIds(2), { target: T114 });
    expect(two.ok ? [] : two.refusals.map((r) => r.rule)).toEqual(["ibr-sr-69"]);
    expect(toUbl(withIds(2), { target: "pint-aunz@1.1.3" }).ok).toBe(true);
    expect(toUbl(withIds(1), { target: T114 }).ok).toBe(true);
  });
});
