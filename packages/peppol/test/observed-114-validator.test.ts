/**
 * The rules entered from observation at 1.1.4 (kept-fragments.ts), one at a
 * time, on a passing document changed to fail each: received UBL, read by
 * toJson and written by toUbl at each target. Where the validator and the
 * artefacts are at hand, a source that passes is written and passes; one that
 * fails is refused, under the rules the validator fires.
 */
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { toUbl } from "../src/to-ubl";
import {
  HAVE_ARTEFACTS,
  toJson,
  type ValidatorResult,
  VECTORS,
  validatorFailures,
} from "./helpers";

setDefaultTimeout(60_000);

const REPO = new URL("../../../", import.meta.url).pathname;
const VALIDATOR = join(REPO, "target/release/peppol-validate");
const READY = existsSync(VALIDATOR) && HAVE_ARTEFACTS;
const TARGETS = ["pint-aunz@1.1.3", "pint-aunz@1.1.4"] as const;

/** A validator result read: the fatal rules it fires, and whether it passes, every step run. */
function judge(result: ValidatorResult | undefined): { fired: string[]; ok: boolean } {
  const failed = (result?.steps ?? []).flatMap((s) =>
    (s.failed ?? []).filter((f) => f.flag === "fatal"),
  );
  return {
    fired: [...new Set(failed.map((f) => f.rule))].sort(),
    ok: validatorFailures(result, { fatal: true }).length === 0,
  };
}

/** The fatal rules the validator fires on the XML at a target, and whether it passes. */
function validate(xml: string, target: string): { fired: string[]; ok: boolean } {
  const tmp = mkdtempSync(join(tmpdir(), "peppol-observed-"));
  try {
    const file = join(tmp, "case.xml");
    writeFileSync(file, xml);
    const run = Bun.spawnSync([
      VALIDATOR,
      "--artefacts",
      join(REPO, "artefacts/cache"),
      "--target",
      target,
      file,
    ]);
    const [report] = JSON.parse(run.stdout.toString()) as { result: ValidatorResult }[];
    return judge(report?.result);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

const out = (name: string) => readFileSync(new URL(`converter/out/${name}.xml`, VECTORS), "utf8");
const once = (xml: string, from: string, to: string) => {
  if (!xml.includes(from)) throw new Error(`no ${from.slice(0, 40)}`);
  return xml.replace(from, to);
};

const AC = () => out("allowances-charges");
const PAYMENT = () => out("payment");
const ITEM = "<cac:Item>";
const ENDPOINT = '<cbc:EndpointID schemeID="0151">51824753556</cbc:EndpointID>';
const pts = (scheme: string) =>
  `<cac:PartyTaxScheme><cbc:CompanyID>51824753556</cbc:CompanyID><cac:TaxScheme><cbc:ID>${scheme}</cbc:ID></cac:TaxScheme></cac:PartyTaxScheme>`;
const taxRep = (inner: string) =>
  `<cac:TaxRepresentativeParty><cac:PartyName><cbc:Name>Rep</cbc:Name></cac:PartyName><cac:PostalAddress><cbc:StreetName>1 St</cbc:StreetName><cbc:CityName>Sydney</cbc:CityName><cbc:PostalZone>2000</cbc:PostalZone><cac:AddressLine><cbc:Line>x</cbc:Line></cac:AddressLine><cac:Country><cbc:IdentificationCode>AU</cbc:IdentificationCode></cac:Country></cac:PostalAddress>${inner}</cac:TaxRepresentativeParty>`;
const withTaxCurrency = (xml: string) =>
  once(
    xml,
    "<cbc:DocumentCurrencyCode>AUD</cbc:DocumentCurrencyCode>",
    "<cbc:DocumentCurrencyCode>AUD</cbc:DocumentCurrencyCode><cbc:TaxCurrencyCode>USD</cbc:TaxCurrencyCode>",
  );
const beforeTotals = (xml: string, more: string) =>
  once(xml, "<cac:LegalMonetaryTotal>", `${more}<cac:LegalMonetaryTotal>`);
const usdTotal =
  '<cac:TaxTotal><cbc:TaxAmount currencyID="USD">1.00</cbc:TaxAmount></cac:TaxTotal>';
const despatch = (n: number) =>
  `<cac:DespatchLineReference><cbc:LineID>${n}</cbc:LineID><cac:DocumentReference><cbc:ID>D${n}</cbc:ID></cac:DocumentReference></cac:DespatchLineReference>`;
const lineRef = (n: number, code = "") =>
  `<cac:DocumentReference><cbc:ID>X${n}</cbc:ID>${code}</cac:DocumentReference>`;
const sellerId = (n: number) =>
  `<cac:PartyIdentification><cbc:ID schemeID="SEPA">A${n}</cbc:ID></cac:PartyIdentification>`;

const prepaid = (date: string) =>
  `<cac:PrepaidPayment><cbc:ID>P1</cbc:ID><cbc:PaidAmount currencyID="AUD">1.00</cbc:PaidAmount><cbc:ReceivedDate>${date}</cbc:ReceivedDate></cac:PrepaidPayment>`;

/** Each case, by the rule it is for: the source, and how toUbl names what it fails. */
const CASES: { name: string; xml: () => string; also?: Partial<Record<string, string[]>> }[] = [
  {
    name: "ibr-sr-64: a tax representative with two GST schemes",
    xml: () =>
      once(
        AC(),
        "<cac:AllowanceCharge>",
        `${taxRep(pts("GST") + pts("GST"))}<cac:AllowanceCharge>`,
      ),
  },
  {
    name: "ibr-sr-65: a second tax total in the document currency",
    xml: () =>
      beforeTotals(
        AC(),
        '<cac:TaxTotal><cbc:TaxAmount currencyID="AUD">0.00</cbc:TaxAmount></cac:TaxTotal>',
      ),
  },
  {
    name: "ibr-sr-66: two tax totals in the tax currency",
    xml: () => beforeTotals(withTaxCurrency(AC()), usdTotal + usdTotal),
  },
  {
    name: "ibr-sr-66: one tax total in the tax currency",
    xml: () => beforeTotals(withTaxCurrency(AC()), usdTotal),
  },
  {
    name: "ibr-sr-67: a line with two despatch references",
    xml: () => once(AC(), ITEM, despatch(1) + despatch(2) + ITEM),
  },
  {
    name: "ibr-sr-68: a line with two document references",
    xml: () => once(AC(), ITEM, lineRef(1) + lineRef(2) + ITEM),
  },
  {
    name: "ibr-sr-68: a line with two document references, one of type 130",
    xml: () =>
      once(
        AC(),
        ITEM,
        lineRef(1, "<cbc:DocumentTypeCode>130</cbc:DocumentTypeCode>") + lineRef(2) + ITEM,
      ),
  },
  {
    name: "ibr-sr-69: a seller with two identifiers in scheme SEPA",
    xml: () => once(AC(), ENDPOINT, ENDPOINT + sellerId(1) + sellerId(2)),
  },
  {
    name: "ibr-sr-69: a seller with one identifier in scheme SEPA",
    xml: () => once(AC(), ENDPOINT, ENDPOINT + sellerId(1)),
  },
  {
    name: "ibr-sr-70: a seller with two more tax schemes, both VAT",
    xml: () =>
      once(
        AC(),
        "      <cac:PartyTaxScheme>",
        `      ${pts("VAT")}${pts("VAT")}<cac:PartyTaxScheme>`,
      ),
    // A kept tax scheme other than GST is refused as unchecked: a finding hidden.
    also: { "pint-aunz@1.1.3": ["unmapped"], "pint-aunz@1.1.4": ["unmapped"] },
  },
  {
    name: "ibr-073: an instalment's due date with a time zone",
    xml: () =>
      once(
        PAYMENT(),
        "<cbc:Note>30 days from invoice date</cbc:Note>",
        "<cbc:Note>30 days from invoice date</cbc:Note><cbc:InstallmentDueDate>2026-12-28Z</cbc:InstallmentDueDate>",
      ),
  },
  {
    name: "ibr-073: a payment's received date with a time zone",
    xml: () => once(PAYMENT(), "<cac:TaxTotal>", `${prepaid("2026-11-28Z")}<cac:TaxTotal>`),
  },
  {
    name: "ibr-073: a payment's received date",
    xml: () => once(PAYMENT(), "<cac:TaxTotal>", `${prepaid("2026-11-28")}<cac:TaxTotal>`),
  },
];

/** A result whose schema steps pass and whose rule steps didn't finish. */
const INCOMPLETE: ValidatorResult = {
  status: "incomplete",
  steps: [
    { step: "parse", status: "pass" },
    { step: "xsd", status: "pass" },
    { step: "pint", status: "incomplete" },
    { step: "pint-aunz", status: "incomplete" },
  ],
};

describe("the validator result read", () => {
  test("rule steps that didn't finish aren't a pass", () => {
    expect(judge(INCOMPLETE)).toEqual({ fired: [], ok: false });
    expect(judge(undefined).ok).toBe(false);
  });
});

describe.skipIf(!READY)("the rules observed at 1.1.4, one at a time", () => {
  test.each(CASES.map((c) => [c.name, c] as const))("%s", (_name, { xml, also }) => {
    const source = xml();
    for (const target of TARGETS) {
      const fired = validate(source, target);
      const written = toUbl(toJson(source, { target }).document, { target });
      if (fired.ok) {
        // A source that passes is written, and passes.
        expect({ target, ok: written.ok }).toEqual({ target, ok: true });
        if (written.ok)
          expect({ target, ...validate(written.xml, target) }).toEqual({
            target,
            fired: [],
            ok: true,
          });
        continue;
      }
      const named = written.ok
        ? ["(written)"]
        : [...new Set(written.refusals.map((r) => r.rule))].sort();
      expect({ target, named }).toEqual({ target, named: also?.[target] ?? fired.fired });
    }
  });
});
