/**
 * Kept attributes in a namespace (issue #50): a received document's
 * xsi:schemaLocation or xsi:noNamespaceSchemaLocation, which XML Schema
 * allows on any element, is kept by toJson and written back by toUbl, with
 * an xsi namespace declared on the root; xml:lang, which UBL 2.1 declares
 * nowhere, is written back only inside extension content, where the schema
 * allows any attribute, never with an xmlns:xml declaration. What the
 * schema refuses is refused, as the validator's schema step fails it. Where
 * the validator and the artefacts are at hand, each source and output is
 * validated at both targets.
 */
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PeppolXmlError } from "../src/errors";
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

/** What keeps the XML from passing every step at the target: empty for a pass. */
function failures(xml: string, target: string): string[] {
  const tmp = mkdtempSync(join(tmpdir(), "peppol-xsi-"));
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
    return validatorFailures(report?.result, { fatal: true });
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

const out = (name: string) => readFileSync(new URL(`converter/out/${name}.xml`, VECTORS), "utf8");
const once = (xml: string, from: string, to: string) => {
  if (!xml.includes(from)) throw new Error(`no ${from.slice(0, 40)}`);
  return xml.replace(from, to);
};

const XSI = "http://www.w3.org/2001/XMLSchema-instance";
const DECLARE = `xmlns:xsi="${XSI}"`;
const INVOICE_ROOT = '<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2"';
const CREDIT_ROOT = '<CreditNote xmlns="urn:oasis:names:specification:ubl:schema:xsd:CreditNote-2"';
const LOCATION = "urn:oasis:names:specification:ubl:schema:xsd:Invoice-2 UBL-Invoice-2.1.xsd";
const CN_LOCATION =
  "urn:oasis:names:specification:ubl:schema:xsd:CreditNote-2 UBL-CreditNote-2.1.xsd";
const EXT = "urn:oasis:names:specification:ubl:schema:xsd:CommonExtensionComponents-2";
const CUSTOMIZATION = "<cbc:CustomizationID>";

/** An invoice with xsi:schemaLocation on its root. */
const rootLocation = () =>
  once(out("payment"), INVOICE_ROOT, `${INVOICE_ROOT} ${DECLARE} xsi:schemaLocation="${LOCATION}"`);

/** An invoice with extension content carrying xml:lang and an xsi:schemaLocation. */
const extension = () =>
  once(
    out("payment"),
    CUSTOMIZATION,
    `<ext:UBLExtensions xmlns:ext="${EXT}"><ext:UBLExtension><ext:ExtensionContent>` +
      `<x:Memo xmlns:x="urn:example:memo" xml:lang="en" ${DECLARE} xsi:schemaLocation="urn:example:memo memo.xsd">Synthetic memo</x:Memo>` +
      `</ext:ExtensionContent></ext:UBLExtension></ext:UBLExtensions>${CUSTOMIZATION}`,
  );

/** A credit note with xsi:schemaLocation on its root and xsi:noNamespaceSchemaLocation on an item's description. */
const creditNote = () =>
  once(
    once(
      out("credit-note-two-references"),
      CREDIT_ROOT,
      `${CREDIT_ROOT} ${DECLARE} xsi:schemaLocation="${CN_LOCATION}"`,
    ),
    "<cbc:Description>Returned paper, 1 box</cbc:Description>",
    `<cbc:Description xmlns:xsi="${XSI}" xsi:noNamespaceSchemaLocation="item.xsd">Returned paper, 1 box</cbc:Description>`,
  );

/** An invoice with a payee, which toJson keeps whole, carrying xsi attributes on an aggregate and a basic element. */
const payee = () =>
  once(
    out("payment"),
    "<cac:PaymentMeans>",
    `<cac:PayeeParty ${DECLARE} xsi:schemaLocation="urn:example:payee payee.xsd"><cac:PartyName>` +
      '<cbc:Name xsi:noNamespaceSchemaLocation="name.xsd">Synthetic Payee Pty Ltd</cbc:Name>' +
      "</cac:PartyName></cac:PayeeParty><cac:PaymentMeans>",
  );

/** toJson then toUbl at the target: the kept fragments, the warnings, and the XML written. */
function roundTrip(xml: string, target: (typeof TARGETS)[number]) {
  const read = toJson(xml, { target });
  const written = toUbl(read.document, { target });
  if (!written.ok) throw new Error(JSON.stringify(written.refusals));
  return {
    kept: read.document.ext?.["org.peppol"]?.unmapped,
    warnings: read.report.warnings.map((w) => w.code),
    xml: written.xml,
  };
}

/** The opening tag of the written document's root. */
const rootTag = (xml: string) => /<(?:Invoice|CreditNote)\b[^>]*>/.exec(xml)?.[0];

describe("a kept xsi: or xml: attribute (#50)", () => {
  test("xsi:schemaLocation on an invoice's root is kept, written with xsi declared on the root, and stable on a second pass", () => {
    for (const target of TARGETS) {
      const first = roundTrip(rootLocation(), target);
      expect(first.kept).toEqual([
        {
          path: `/Invoice/@Q{${XSI}}schemaLocation`,
          xml: `Q{${XSI}}schemaLocation="${LOCATION}"`,
        },
      ]);
      expect(first.warnings).toEqual([]);
      expect(rootTag(first.xml)).toBe(
        '<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2" ' +
          'xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2" ' +
          'xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2" ' +
          `${DECLARE} xsi:schemaLocation="${LOCATION}">`,
      );
      expect(first.xml.split("xmlns:xsi=").length).toBe(2);
      expect(roundTrip(first.xml, target).xml).toBe(first.xml);
    }
  });

  test("xml:lang and xsi:schemaLocation in extension content are written as received, with no xmlns:xml", () => {
    for (const target of TARGETS) {
      const first = roundTrip(extension(), target);
      expect(first.kept).toEqual([
        {
          path: "/Invoice/ext:UBLExtensions[1]",
          xml:
            `<ext:UBLExtensions xmlns:ext="${EXT}" xmlns:ns1="urn:example:memo" ${DECLARE}>` +
            '<ext:UBLExtension><ext:ExtensionContent><ns1:Memo xsi:schemaLocation="urn:example:memo memo.xsd" xml:lang="en">Synthetic memo</ns1:Memo></ext:ExtensionContent></ext:UBLExtension></ext:UBLExtensions>',
        },
      ]);
      expect(first.warnings).toEqual([]);
      expect(first.xml).toContain(
        '<ns1:Memo xsi:schemaLocation="urn:example:memo memo.xsd" xml:lang="en">Synthetic memo</ns1:Memo>',
      );
      expect(first.xml).not.toContain("xmlns:xml");
      expect(first.xml.split("xmlns:xsi=").length).toBe(2);
      expect(roundTrip(first.xml, target).xml).toBe(first.xml);
    }
  });

  test("a credit note's root xsi:schemaLocation, and an xsi:noNamespaceSchemaLocation on an item's description, are written back", () => {
    for (const target of TARGETS) {
      const first = roundTrip(creditNote(), target);
      expect(first.kept).toEqual([
        {
          path: `/CreditNote/@Q{${XSI}}schemaLocation`,
          xml: `Q{${XSI}}schemaLocation="${CN_LOCATION}"`,
        },
        {
          path: `/CreditNote/cac:CreditNoteLine[1]/cac:Item[1]/cbc:Description[1]/@Q{${XSI}}noNamespaceSchemaLocation`,
          xml: `Q{${XSI}}noNamespaceSchemaLocation="item.xsd"`,
        },
      ]);
      expect(first.warnings).toEqual([]);
      expect(rootTag(first.xml)).toContain(`${DECLARE} xsi:schemaLocation="${CN_LOCATION}">`);
      expect(first.xml).toContain(
        '<cbc:Description xsi:noNamespaceSchemaLocation="item.xsd">Returned paper, 1 box</cbc:Description>',
      );
      expect(first.xml.split("xmlns:xsi=").length).toBe(2);
      expect(roundTrip(first.xml, target).xml).toBe(first.xml);
    }
  });

  test("a kept payee with xsi attributes on its aggregate and a basic element is written with xsi declared on the root", () => {
    for (const target of TARGETS) {
      const first = roundTrip(payee(), target);
      expect(first.kept).toEqual([
        {
          path: "/Invoice/cac:PayeeParty[1]",
          xml:
            '<cac:PayeeParty xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2" ' +
            `xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2" ${DECLARE} ` +
            'xsi:schemaLocation="urn:example:payee payee.xsd"><cac:PartyName>' +
            '<cbc:Name xsi:noNamespaceSchemaLocation="name.xsd">Synthetic Payee Pty Ltd</cbc:Name>' +
            "</cac:PartyName></cac:PayeeParty>",
        },
      ]);
      expect(first.warnings).toEqual([]);
      expect(rootTag(first.xml)).toContain(DECLARE);
      expect(first.xml).toContain(
        '<cac:PayeeParty xsi:schemaLocation="urn:example:payee payee.xsd">',
      );
      expect(first.xml).toContain(
        '<cbc:Name xsi:noNamespaceSchemaLocation="name.xsd">Synthetic Payee Pty Ltd</cbc:Name>',
      );
      expect(first.xml.split("xmlns:xsi=").length).toBe(2);
      expect(roundTrip(first.xml, target).xml).toBe(first.xml);
    }
  });

  test("an attribute whose namespace holds a } is read; one whose namespace holds /@ isn't one toUbl writes", () => {
    const note = "<cbc:Note>30 days from invoice date</cbc:Note>";
    const onNote = (ns: string) =>
      once(
        out("payment"),
        note,
        `<cbc:Note xmlns:f="${ns}" f:a="1">30 days from invoice date</cbc:Note>`,
      );
    const noteAt = "/Invoice/cac:PaymentTerms[1]/cbc:Note[1]";
    const brace = toJson(onNote("urn:example:a}b"));
    expect(brace.report.warnings.map((w) => w.detail)).toEqual([
      `The kept fragment at ${noteAt}/@Q{urn:example:a}b}a isn't what the UBL 2.1 schema allows (cbc:Note/@Q{urn:example:a}b}a: not an attribute of Text): it is kept as received, and toUbl refuses it`,
    ]);
    const at = toJson(onNote("urn:example:a/@b"));
    expect(at.report.warnings.map((w) => [w.code, w.rule, w.pointer, w.detail])).toEqual([
      [
        "W_UNMAPPED_REFUSED",
        "unmapped",
        "/ext/org.peppol/unmapped/0",
        `The kept fragment at ${noteAt}/@Q{urn:example:a/@b}a isn't one toUbl writes there: it is kept as received, and toUbl refuses it`,
      ],
    ]);
    const written = toUbl(at.document, { target: "pint-aunz@1.1.4" });
    expect(written.ok ? [] : written.refusals.map((r) => [r.rule, r.pointers])).toEqual([
      ["unmapped", ["/ext/org.peppol/unmapped/0"]],
    ]);
  });

  test("what the UBL 2.1 schema refuses stays refused, under unmapped, with the schema's reason", () => {
    const note = "<cbc:Note>30 days from invoice date</cbc:Note>";
    const onNote = (attrs: string) =>
      once(out("payment"), note, `<cbc:Note ${attrs}>30 days from invoice date</cbc:Note>`);
    const noteAt = "/Invoice/cac:PaymentTerms[1]/cbc:Note[1]";
    const cases: [string, string, string][] = [
      [
        onNote('xml:lang="en"'),
        `${noteAt}/@xml:lang`,
        "cbc:Note/@xml:lang: not an attribute of Text",
      ],
      [
        onNote(`${DECLARE} xsi:nil="false"`),
        `${noteAt}/@Q{${XSI}}nil`,
        `cbc:Note/@Q{${XSI}}nil: no UBL element is nillable`,
      ],
      [
        onNote(`${DECLARE} xsi:schemaLocation="urn:a"`),
        `${noteAt}/@Q{${XSI}}schemaLocation`,
        `cbc:Note/@Q{${XSI}}schemaLocation: not pairs of a namespace and a location`,
      ],
      [
        onNote(`${DECLARE} xsi:other="1"`),
        `${noteAt}/@Q{${XSI}}other`,
        `cbc:Note/@Q{${XSI}}other: not an attribute XML Schema defines`,
      ],
      [
        onNote('xmlns:f="urn:example:f" f:a="1"'),
        `${noteAt}/@Q{urn:example:f}a`,
        "cbc:Note/@Q{urn:example:f}a: not an attribute of Text",
      ],
      [onNote('é="1"'), `${noteAt}/@é`, "cbc:Note/@é: not an attribute of Text"],
      [
        once(out("payment"), INVOICE_ROOT, `${INVOICE_ROOT} xml:lang="en"`),
        "/Invoice/@xml:lang",
        "Invoice/@xml:lang: not an attribute of Invoice",
      ],
    ];
    for (const [xml, path, problem] of cases) {
      for (const target of TARGETS) {
        const read = toJson(xml, { target });
        expect(read.document.ext?.["org.peppol"]?.unmapped?.map((u) => u.path)).toEqual([path]);
        const written = toUbl(read.document, { target });
        expect(
          written.ok ? [] : written.refusals.map((r) => [r.rule, r.reason, r.pointers, r.message]),
        ).toEqual([
          [
            "unmapped",
            "invalid_value",
            ["/ext/org.peppol/unmapped/0"],
            `The kept fragment at ${path} isn't what the UBL 2.1 schema allows: ${problem}`,
          ],
        ]);
      }
    }
  });
});

/** An invoice with extension content: attributes on UBLExtensions and on ExtensionContent, and its content. */
const extWith = (outer: string, content: string, inner: string) =>
  once(
    out("payment"),
    CUSTOMIZATION,
    `<ext:UBLExtensions xmlns:ext="${EXT}"${outer === "" ? "" : ` ${outer}`}><ext:UBLExtension>` +
      `<ext:ExtensionContent${content === "" ? "" : ` ${content}`}>${inner}</ext:ExtensionContent>` +
      `</ext:UBLExtension></ext:UBLExtensions>${CUSTOMIZATION}`,
  );
/** An invoice with one UBLExtension, as given. */
const extension1 = (inner: string) =>
  once(
    out("payment"),
    CUSTOMIZATION,
    `<ext:UBLExtensions xmlns:ext="${EXT}">${inner}</ext:UBLExtensions>${CUSTOMIZATION}`,
  );
const memo = (attrs: string, inner = "Synthetic memo") =>
  `<x:Memo xmlns:x="urn:example:x"${attrs === "" ? "" : ` ${attrs}`}>${inner}</x:Memo>`;
const MEMO = memo("");
const TYPED_MEMO = memo(
  `${DECLARE} xmlns:xs="http://www.w3.org/2001/XMLSchema" xsi:type="xs:string"`,
);
const typedRoot = () =>
  once(out("payment"), INVOICE_ROOT, `${INVOICE_ROOT} ${DECLARE} xsi:type="InvoiceType"`);
/** An invoice whose xsi namespace has a prefix other than xsi. */
const prefixS = () =>
  once(
    out("payment"),
    INVOICE_ROOT,
    `${INVOICE_ROOT} xmlns:s="${XSI}" s:schemaLocation="urn:example:s s.xsd"`,
  );
/** Root schemaLocations, as received and as written. */
const LOCATIONS: [string, string][] = [
  ['xsi:schemaLocation=""', 'xsi:schemaLocation=""'],
  ['xsi:schemaLocation=" "', 'xsi:schemaLocation=" "'],
  [
    'xsi:schemaLocation="urn:a&#9;a.xsd&#10;urn:b b.xsd"',
    'xsi:schemaLocation="urn:a&#9;a.xsd&#10;urn:b b.xsd"',
  ],
];
const locatedRoot = (attr: string) =>
  once(out("payment"), INVOICE_ROOT, `${INVOICE_ROOT} ${DECLARE} ${attr}`);

const Q = `Q{${XSI}}`;
const CONTENT = "ext:UBLExtensions/ext:UBLExtension/ext:ExtensionContent";
/** Extension content the schema refuses, and the problem toUbl gives. */
const EXT_REFUSED: [string, string][] = [
  [
    `${CONTENT}/Q{urn:example:x}Memo/@${Q}schemaLocation: not pairs of a namespace and a location`,
    extWith("", "", memo(`${DECLARE} xsi:schemaLocation="urn:a"`)),
  ],
  [
    `${CONTENT}/Q{urn:example:x}Memo/Q{urn:example:x}Part/@${Q}schemaLocation: not pairs of a namespace and a location`,
    extWith("", "", memo("", `<x:Part ${DECLARE} xsi:schemaLocation="a b c">p</x:Part>`)),
  ],
  [
    `ext:UBLExtensions/@${Q}schemaLocation: not pairs of a namespace and a location`,
    extWith(`${DECLARE} xsi:schemaLocation="urn:a"`, "", MEMO),
  ],
  [
    `ext:UBLExtensions/@${Q}nil: no UBL element is nillable`,
    extWith(`${DECLARE} xsi:nil="true"`, "", MEMO),
  ],
  [
    `ext:UBLExtensions/@${Q}bogus: not an attribute XML Schema defines`,
    extWith(`${DECLARE} xsi:bogus="1"`, "", MEMO),
  ],
  [
    "ext:UBLExtensions/@xml:lang: not an attribute of UBLExtensionsType",
    extWith('xml:lang="en"', "", MEMO),
  ],
  [
    "ext:UBLExtensions/@Q{urn:example:f}a: not an attribute of UBLExtensionsType",
    extWith('xmlns:f="urn:example:f" f:a="1"', "", MEMO),
  ],
  [
    `${CONTENT}/@${Q}nil: no UBL element is nillable`,
    extWith("", `${DECLARE} xsi:nil="true"`, MEMO),
  ],
  [
    `ext:UBLExtensions/ext:UBLExtension/@${Q}nil: no UBL element is nillable`,
    extension1(
      `<ext:UBLExtension ${DECLARE} xsi:nil="true"><ext:ExtensionContent>${MEMO}</ext:ExtensionContent></ext:UBLExtension>`,
    ),
  ],
  [
    "ext:UBLExtensions/ext:UBLExtension/ext:ExtensionAgencyID/@zz: not an attribute of Identifier",
    extension1(
      `<ext:UBLExtension><ext:ExtensionAgencyID zz="1">A</ext:ExtensionAgencyID><ext:ExtensionContent>${MEMO}</ext:ExtensionContent></ext:UBLExtension>`,
    ),
  ],
  [
    "ext:UBLExtensions/ext:UBLExtension/cbc:ID: out of schema order",
    extension1(
      `<ext:UBLExtension><ext:ExtensionURI>urn:example:u</ext:ExtensionURI><cbc:ID>1</cbc:ID><ext:ExtensionContent>${MEMO}</ext:ExtensionContent></ext:UBLExtension>`,
    ),
  ],
  ["ext:UBLExtensions/ext:UBLExtension: required", extension1("")],
  [
    `${CONTENT}/Q{urn:example:x}Memo/cbc:Note/@zz: not an attribute of Text`,
    extWith("", "", memo("", '<cbc:Note zz="1">n</cbc:Note>')),
  ],
  [
    `${CONTENT}/cbc:Note/@${Q}nil: no UBL element is nillable`,
    extWith("", "", `<cbc:Note ${DECLARE} xsi:nil="true">n</cbc:Note>`),
  ],
  [
    `${CONTENT}/ext:UBLExtensions: in the extension namespace`,
    extWith(
      "",
      "",
      `<ext:UBLExtensions><ext:UBLExtension><ext:ExtensionContent>${MEMO}</ext:ExtensionContent></ext:UBLExtension></ext:UBLExtensions>`,
    ),
  ],
  [`${CONTENT}: holds 2 elements, not one`, extWith("", "", MEMO + MEMO)],
  [`${CONTENT}: holds text`, extWith("", "", `Loose text${MEMO}`)],
  // Under the lax wildcard, an extension element the schema declares is judged too.
  [
    `${CONTENT}/Q{urn:example:x}Memo/ext:ExtensionURI/@zz: not an attribute of Identifier`,
    extWith("", "", memo("", '<ext:ExtensionURI zz="1">urn:example:u</ext:ExtensionURI>')),
  ],
  [
    `${CONTENT}/Q{urn:example:x}Memo/ext:ExtensionContent: holds 0 elements, not one`,
    extWith("", "", memo("", "<ext:ExtensionContent/>")),
  ],
  // The wildcard is ##other: an apex in no namespace is refused, as one in the extension namespace is.
  [`${CONTENT}/Q{}Memo: in no namespace`, extWith("", "", '<Memo xmlns="">m</Memo>')],
  [
    "ext:UBLExtensions/ext:UBLExtension/ext:ExtensionAgencyID: out of schema order",
    extension1(
      "<ext:UBLExtension><ext:ExtensionAgencyName>Synthetic Agency</ext:ExtensionAgencyName>" +
        `<ext:ExtensionAgencyID>A</ext:ExtensionAgencyID><ext:ExtensionContent>${MEMO}</ext:ExtensionContent></ext:UBLExtension>`,
    ),
  ],
];
/** An empty UBLExtensions, UBLExtension and ExtensionContent, and the schema's reason. */
const EMPTY_WRAPPERS: [string, string][] = [
  ["ext:UBLExtensions/ext:UBLExtension: required", extension1("")],
  [
    "ext:UBLExtensions/ext:UBLExtension/ext:ExtensionContent: required",
    extension1("<ext:UBLExtension/>"),
  ],
  [`${CONTENT}: holds 0 elements, not one`, extWith("", "", "")],
];
/** Skip content: xsi:nil on an element no schema declares. */
const NIL_MEMO = extWith("", "", memo(`${DECLARE} xsi:nil="true"`));
/** Extension content the schema takes, which toUbl writes. */
const EXT_WRITTEN = [
  // An element in no namespace below the apex is lax content like any other.
  extWith("", "", memo("", '<Part xmlns="">p</Part>')),
  // The xml prefix bound to its own namespace, on the root and inside the content.
  once(
    extWith("", "", memo(`xmlns:xml="http://www.w3.org/XML/1998/namespace" xml:lang="en"`)),
    INVOICE_ROOT,
    `${INVOICE_ROOT} xmlns:xml="http://www.w3.org/XML/1998/namespace"`,
  ),
  extension1(
    "<ext:UBLExtension><ext:ExtensionAgencyID>A</ext:ExtensionAgencyID><ext:ExtensionAgencyName>Synthetic Agency</ext:ExtensionAgencyName>" +
      `<ext:ExtensionContent>${MEMO}</ext:ExtensionContent></ext:UBLExtension>`,
  ),
  extWith(
    "",
    "",
    memo(
      "",
      `<ext:UBLExtensions><ext:UBLExtension><ext:ExtensionContent>${MEMO}</ext:ExtensionContent></ext:UBLExtension></ext:UBLExtensions>`,
    ),
  ),
  extWith(`${DECLARE} xsi:schemaLocation="urn:a a.xsd"`, "", MEMO),
  extension1(
    `<ext:UBLExtension ${DECLARE} xsi:schemaLocation="urn:a a.xsd"><ext:ExtensionContent>${MEMO}</ext:ExtensionContent></ext:UBLExtension>`,
  ),
  NIL_MEMO,
  extWith("", "", memo(`${DECLARE} xsi:bogus="1"`)),
  extWith("", "", memo(`${DECLARE} xsi:noNamespaceSchemaLocation="memo.xsd"`)),
  extWith("", "", memo("", "<cbc:Note>n</cbc:Note>")),
  extWith("", "", '<cbc:NoSuchElement zz="1">n</cbc:NoSuchElement>'),
  extension1(
    "<ext:UBLExtension><cbc:ID>1</cbc:ID><cbc:Name>Synthetic</cbc:Name><ext:ExtensionAgencyID>A</ext:ExtensionAgencyID>" +
      `<ext:ExtensionURI>urn:example:u</ext:ExtensionURI><ext:ExtensionReasonCode listID="l">c</ext:ExtensionReasonCode><ext:ExtensionContent>${MEMO}</ext:ExtensionContent></ext:UBLExtension>` +
      `<ext:UBLExtension><ext:ExtensionContent>${MEMO}</ext:ExtensionContent></ext:UBLExtension>`,
  ),
];
/** Documents binding a reserved namespace, and parseXml's message. */
const RESERVED: [string, string][] = [
  [
    extWith("", "", memo('xmlns:p="http://www.w3.org/2000/xmlns/" p:foo="1"')),
    "Namespace prefix p is reserved",
  ],
  [
    extWith("", "", '<p:Memo xmlns:p="http://www.w3.org/2000/xmlns/">m</p:Memo>'),
    "Namespace prefix p is reserved",
  ],
  [
    extWith("", "", '<Memo xmlns="http://www.w3.org/XML/1998/namespace">m</Memo>'),
    "Namespace http://www.w3.org/XML/1998/namespace is reserved",
  ],
  [
    extWith("", "", '<Memo xmlns="http://www.w3.org/2000/xmlns/">m</Memo>'),
    "Namespace http://www.w3.org/2000/xmlns/ is reserved",
  ],
];

/** toUbl's refusals of a document at the target, each as rule, reason, pointers and message. */
function refusals(document: Parameters<typeof toUbl>[0], target: (typeof TARGETS)[number]) {
  const written = toUbl(document, { target });
  return written.ok ? [] : written.refusals.map((r) => [r.rule, r.reason, r.pointers, r.message]);
}

describe("extension content, xsi:type and reserved namespaces (#50)", () => {
  test("extension content the schema refuses is refused under unmapped, with the schema's reason", () => {
    for (const [problem, xml] of EXT_REFUSED) {
      for (const target of TARGETS) {
        const read = toJson(xml, { target });
        expect(read.document.ext?.["org.peppol"]?.unmapped?.map((u) => u.path)).toEqual([
          "/Invoice/ext:UBLExtensions[1]",
        ]);
        expect([problem, refusals(read.document, target)]).toEqual([
          problem,
          [
            [
              "unmapped",
              "invalid_value",
              ["/ext/org.peppol/unmapped/0"],
              `The kept fragment at /Invoice/ext:UBLExtensions[1] isn't what the UBL 2.1 schema allows: ${problem}`,
            ],
          ],
        ]);
      }
    }
  });

  test("an empty extension wrapper is refused under unmapped with the schema's reason, and toJson warns it", () => {
    for (const [problem, xml] of EMPTY_WRAPPERS) {
      for (const target of TARGETS) {
        const read = toJson(xml, { target });
        expect(read.report.warnings.map((w) => [w.code, w.rule, w.pointer, w.detail])).toEqual([
          [
            "W_UNMAPPED_REFUSED",
            "unmapped",
            "/ext/org.peppol/unmapped/0",
            `The kept fragment at /Invoice/ext:UBLExtensions[1] isn't what the UBL 2.1 schema allows (${problem}): it is kept as received, and toUbl refuses it`,
          ],
        ]);
        expect(refusals(read.document, target)).toEqual([
          [
            "unmapped",
            "invalid_value",
            ["/ext/org.peppol/unmapped/0"],
            `The kept fragment at /Invoice/ext:UBLExtensions[1] isn't what the UBL 2.1 schema allows: ${problem}`,
          ],
        ]);
      }
    }
  });

  test("extension content the schema takes is written, and stable on a second pass", () => {
    for (const xml of EXT_WRITTEN) {
      for (const target of TARGETS) {
        const first = roundTrip(xml, target);
        expect(first.warnings).toEqual([]);
        expect(roundTrip(first.xml, target).xml).toBe(first.xml);
      }
    }
    // Skip content keeps what it is given: an unknown xsi name, and xsi:nil, on an element no schema declares.
    expect(roundTrip(NIL_MEMO, "pint-aunz@1.1.4").xml).toContain(
      '<ns1:Memo xsi:nil="true">Synthetic memo</ns1:Memo>',
    );
  });

  test("an xsi:type is refused as a limit of the library, at the root and in extension content", () => {
    const cases: [string, string, string][] = [
      [typedRoot(), `/Invoice/@${Q}type`, `/Invoice/@${Q}type`],
      [
        extWith("", "", TYPED_MEMO),
        "/Invoice/ext:UBLExtensions[1]",
        `/Invoice/ext:UBLExtensions[1]/ext:UBLExtension[1]/ext:ExtensionContent[1]/Q{urn:example:x}Memo[1]/@${Q}type`,
      ],
    ];
    for (const [xml, path, where] of cases) {
      for (const target of TARGETS) {
        const read = toJson(xml, { target });
        expect(read.report.warnings.map((w) => [w.code, w.rule, w.pointer, w.detail])).toEqual([
          [
            "W_UNMAPPED_REFUSED",
            "unmapped",
            "/ext/org.peppol/unmapped/0",
            `The kept fragment at ${path} may be valid UBL, but toUbl can't write an xsi:type (${where}): the prefixes its value is read against aren't kept. It is kept as received, and toUbl refuses it`,
          ],
        ]);
        expect(refusals(read.document, target)).toEqual([
          [
            "unmapped",
            "invalid_value",
            ["/ext/org.peppol/unmapped/0"],
            `The kept fragment at ${path} may be valid UBL, but toUbl can't write an xsi:type (${where}): the prefixes its value is read against aren't kept`,
          ],
        ]);
      }
    }
  });

  test("a prefix or default namespace bound to a reserved namespace isn't well-formed", () => {
    for (const [xml, message] of RESERVED) {
      let thrown: unknown;
      try {
        toJson(xml);
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(PeppolXmlError);
      expect([(thrown as PeppolXmlError).code, (thrown as PeppolXmlError).message]).toEqual([
        "XML_NOT_WELL_FORMED",
        message,
      ]);
    }
  });

  test("a hand-built fragment with a reserved namespace is never written", () => {
    const base = toJson(out("payment")).document;
    const keep = (fragments: { path: string; xml: string }[]) => ({
      ...base,
      ext: { ...base.ext, "org.peppol": { ...base.ext?.["org.peppol"], unmapped: fragments } },
    });
    // An element: it isn't well-formed, so it isn't placed, and nothing of it is written.
    const element = toUbl(
      keep([
        {
          path: "/Invoice/ext:UBLExtensions[1]",
          xml: `<ext:UBLExtensions xmlns:ext="${EXT}" xmlns:p="http://www.w3.org/2000/xmlns/"><ext:UBLExtension><ext:ExtensionContent><p:Memo>m</p:Memo></ext:ExtensionContent></ext:UBLExtension></ext:UBLExtensions>`,
        },
      ]),
      { target: "pint-aunz@1.1.4" },
    );
    if (!element.ok) throw new Error(JSON.stringify(element.refusals));
    expect(element.report.warnings.map((w) => [w.code, w.pointer])).toEqual([
      ["W_UNMAPPED_NOT_PLACED", "/ext/org.peppol/unmapped/0"],
    ]);
    expect(element.xml).not.toContain("2000/xmlns");
    expect(element.xml).not.toContain("UBLExtensions");
    // An attribute in the xmlns namespace, or in the xml one on a UBL element: refused.
    for (const [path, xml, message] of [
      [
        "/Invoice/cbc:ID[1]/@Q{http://www.w3.org/2000/xmlns/}p",
        'Q{http://www.w3.org/2000/xmlns/}p="urn:x"',
        "The kept fragment at /Invoice/cbc:ID[1]/@Q{http://www.w3.org/2000/xmlns/}p isn't one well-formed attribute, named as its path names",
      ],
      [
        "/Invoice/cbc:ID[1]/@Q{http://www.w3.org/XML/1998/namespace}lang",
        'Q{http://www.w3.org/XML/1998/namespace}lang="en"',
        "The kept fragment at /Invoice/cbc:ID[1]/@Q{http://www.w3.org/XML/1998/namespace}lang isn't what the UBL 2.1 schema allows: cbc:ID/@xml:lang: not an attribute of Identifier",
      ],
    ] as const) {
      expect(refusals(keep([{ path, xml }]), "pint-aunz@1.1.4")).toEqual([
        ["unmapped", "invalid_value", ["/ext/org.peppol/unmapped/0"], message],
      ]);
    }
  });

  test("a kept attribute whose path names it with a prefix of its own is refused, not written as another", () => {
    const base = toJson(out("payment")).document;
    const path = "/Invoice/cac:PaymentTerms[1]/cbc:Note[1]/@foo:languageID";
    const document = {
      ...base,
      ext: {
        ...base.ext,
        "org.peppol": {
          ...base.ext?.["org.peppol"],
          unmapped: [{ path, xml: 'foo:languageID="en"' }],
        },
      },
    };
    for (const target of TARGETS)
      expect(refusals(document, target)).toEqual([
        [
          "unmapped",
          "invalid_value",
          ["/ext/org.peppol/unmapped/0"],
          `The kept fragment at ${path} isn't one well-formed attribute, named as its path names`,
        ],
      ]);
  });
});

describe("other xsi forms (#50)", () => {
  test("an xsi namespace received with another prefix is written as xsi:, stable", () => {
    for (const target of TARGETS) {
      const first = roundTrip(prefixS(), target);
      expect(first.kept).toEqual([
        { path: `/Invoice/@${Q}schemaLocation`, xml: `${Q}schemaLocation="urn:example:s s.xsd"` },
      ]);
      expect(rootTag(first.xml)).toEndWith(`${DECLARE} xsi:schemaLocation="urn:example:s s.xsd">`);
      expect(first.xml).not.toContain("xmlns:s=");
      expect(roundTrip(first.xml, target).xml).toBe(first.xml);
    }
  });

  test("an empty, a blank, and a tab- and newline-separated schemaLocation are written as received, stable", () => {
    for (const [received, written] of LOCATIONS) {
      for (const target of TARGETS) {
        const first = roundTrip(locatedRoot(received), target);
        expect(first.warnings).toEqual([]);
        expect(rootTag(first.xml)).toEndWith(`${DECLARE} ${written}>`);
        expect(roundTrip(first.xml, target).xml).toBe(first.xml);
      }
    }
  });

  test("a fragment kept by 0.3.0, its xsi prefix ns2, writes as the xsi: form does", () => {
    const read = toJson(extension()).document;
    const kept = read.ext?.["org.peppol"]?.unmapped?.[0];
    if (kept === undefined) throw new Error("nothing kept");
    const old = {
      path: kept.path,
      xml:
        `<ext:UBLExtensions xmlns:ext="${EXT}" xmlns:ns1="urn:example:memo" xmlns:ns2="${XSI}">` +
        '<ext:UBLExtension><ext:ExtensionContent><ns1:Memo ns2:schemaLocation="urn:example:memo memo.xsd" xml:lang="en">Synthetic memo</ns1:Memo></ext:ExtensionContent></ext:UBLExtension></ext:UBLExtensions>',
    };
    expect(old.xml).not.toBe(kept.xml);
    const withOld = {
      ...read,
      ext: { ...read.ext, "org.peppol": { ...read.ext?.["org.peppol"], unmapped: [old] } },
    };
    for (const target of TARGETS) {
      const a = toUbl(read, { target });
      const b = toUbl(withOld, { target });
      if (!a.ok || !b.ok) throw new Error("refused");
      expect(b.xml).toBe(a.xml);
    }
  });

  test("no xmlns:xsi is written when no xsi attribute is kept", () => {
    for (const target of TARGETS)
      expect(roundTrip(out("payment"), target).xml).not.toContain("xmlns:xsi");
  });
});

describe.skipIf(!READY)("the validator on kept xsi: and xml: attributes (#50)", () => {
  test("each source written passes at both targets, as the written output does", () => {
    for (const source of [rootLocation(), extension(), creditNote(), payee()]) {
      for (const target of TARGETS) {
        expect(failures(source, target)).toEqual([]);
        expect(failures(roundTrip(source, target).xml, target)).toEqual([]);
      }
    }
  });

  test("each source refused fails the schema step", () => {
    const note = "<cbc:Note>30 days from invoice date</cbc:Note>";
    const onNote = (attrs: string) =>
      once(out("payment"), note, `<cbc:Note ${attrs}>30 days from invoice date</cbc:Note>`);
    for (const source of [
      onNote('xml:lang="en"'),
      onNote(`${DECLARE} xsi:nil="false"`),
      onNote(`${DECLARE} xsi:schemaLocation="urn:a"`),
      onNote(`${DECLARE} xsi:other="1"`),
      onNote('xmlns:f="urn:example:f" f:a="1"'),
      onNote('é="1"'),
    ]) {
      for (const target of TARGETS) {
        expect(failures(source, target)[0]).toStartWith("xsd: fail");
      }
    }
  });

  test("the other schemaLocations and prefixes written pass, source and output, at both targets", () => {
    for (const source of [prefixS(), ...LOCATIONS.map(([attr]) => locatedRoot(attr))]) {
      for (const target of TARGETS) {
        expect(failures(source, target)).toEqual([]);
        expect(failures(roundTrip(source, target).xml, target)).toEqual([]);
      }
    }
  });

  test("an xsi:type toUbl refuses passes as received, at the root and in extension content", () => {
    for (const source of [typedRoot(), extWith("", "", TYPED_MEMO)]) {
      for (const target of TARGETS) expect(failures(source, target)).toEqual([]);
    }
  });

  test("extension content: each source refused fails the schema step, each written passes, source and output", () => {
    for (const [, source] of [...EXT_REFUSED, ...EMPTY_WRAPPERS]) {
      for (const target of TARGETS) expect(failures(source, target)[0]).toStartWith("xsd: fail");
    }
    for (const source of EXT_WRITTEN) {
      for (const target of TARGETS) {
        expect(failures(source, target)).toEqual([]);
        expect(failures(roundTrip(source, target).xml, target)).toEqual([]);
      }
    }
  });

  test("a reserved namespace bound fails the validator's parse step", () => {
    for (const [source] of RESERVED) {
      for (const target of TARGETS) expect(failures(source, target)[0]).toStartWith("parse: fail");
    }
  });
});
