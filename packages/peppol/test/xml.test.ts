/**
 * The safe XML reader and the writer: no DTDs, only the five entities and
 * character references, and size limits.
 *
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { PeppolXmlError } from "../src/errors";
import { parseXml } from "../src/xml/parse";
import {
  attr,
  childElements,
  element,
  NS,
  parseStepName,
  stepName,
  textOf,
  xmlTrim,
} from "../src/xml/tree";
import { canonicalXml, escapeAttribute, escapeText, isXmlSafe, writeXml } from "../src/xml/write";
import { toJson, VECTORS } from "./helpers";

function code(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    if (error instanceof PeppolXmlError) return error.code;
    throw error;
  }
  return "none";
}

describe("parseXml reads well-formed XML", () => {
  test("namespaces, prefixes, attributes and text", () => {
    const root = parseXml(
      `<?xml version="1.0" encoding="UTF-8"?>\n<!-- c --><Invoice xmlns="${NS.invoice}" xmlns:cbc="${NS.cbc}"><?pi data?><cbc:ID a='1' b = "x&amp;y&#65;&#x42;&lt;&gt;&quot;&apos;">A&amp;B<![CDATA[<raw>&]]>C</cbc:ID><cbc:Note/></Invoice>`,
    );
    expect(root.ns).toBe(NS.invoice);
    expect(root.local).toBe("Invoice");
    const [id, note] = childElements(root);
    expect(id?.ns).toBe(NS.cbc);
    expect(textOf(id as never)).toBe("A&B<raw>&C");
    expect(attr(id as never, "b")).toBe("x&yAB<>\"'");
    expect(attr(id as never, "a")).toBe("1");
    expect(attr(id as never, "missing")).toBeUndefined();
    expect(note?.children).toEqual([]);
    expect(textOf(parseXml("<a><![CDATA[<x>]]>y</a>"))).toBe("<x>y");
  });

  test("bytes in UTF-8, a byte order mark, and CRLF line ends", () => {
    const bytes = new TextEncoder().encode(
      '<?xml version="1.0" encoding="utf-8"?><a>café\r\nx\ry</a>',
    );
    expect(textOf(parseXml(bytes))).toBe("café\nx\ny");
    expect(parseXml("﻿<a/>").local).toBe("a");
  });

  test("attribute whitespace is normalised, xml:lang resolves, unprefixed attributes have no namespace", () => {
    const root = parseXml('<a xmlns="urn:x" xml:lang="en" v="1\t2\n3"/>');
    expect(attr(root, "v")).toBe("1 2 3");
    expect(attr(root, "lang", NS.xml)).toBe("en");
  });

  test("a default namespace can be reset", () => {
    const root = parseXml('<a xmlns="urn:x"><b xmlns=""/></a>');
    expect(childElements(root)[0]?.ns).toBe("");
  });
});

describe("parseXml refuses hostile and broken input", () => {
  test("a DOCTYPE is refused before anything in it is read", () => {
    expect(
      code(() => parseXml('<!DOCTYPE a [<!ENTITY x SYSTEM "file:///etc/passwd">]><a>&x;</a>')),
    ).toBe("XML_DOCTYPE");
  });

  test("billion laughs is refused at the DOCTYPE", () => {
    const lol = `<?xml version="1.0"?><!DOCTYPE lolz [<!ENTITY lol "lol">${Array.from({ length: 9 }, (_, i) => `<!ENTITY lol${i + 1} "${`&lol${i === 0 ? "" : i};`.repeat(10)}">`).join("")}]><lolz>&lol9;</lolz>`;
    expect(code(() => parseXml(lol))).toBe("XML_DOCTYPE");
  });

  test("an undefined entity (as from an external DTD) is refused", () => {
    expect(code(() => parseXml("<a>&ext;</a>"))).toBe("XML_NOT_WELL_FORMED");
    expect(code(() => parseXml('<a v="&ext;"/>'))).toBe("XML_NOT_WELL_FORMED");
  });

  test("oversized input is refused before parsing", () => {
    const big = `<a>${"x".repeat(50 * 1024 * 1024)}</a>`;
    const started = performance.now();
    expect(code(() => parseXml(big))).toBe("XML_TOO_LARGE");
    expect(code(() => parseXml(new TextEncoder().encode("<a>xxxxxxxx</a>"), { maxBytes: 8 }))).toBe(
      "XML_TOO_LARGE",
    );
    expect(code(() => parseXml("<a>éééé</a>", { maxBytes: 10 }))).toBe("XML_TOO_LARGE");
    expect(code(() => parseXml("<a>\u{1F600}</a>", { maxBytes: 11 }))).toBe("none");
    expect(performance.now() - started).toBeLessThan(2000);
  });

  test("too many elements is refused", () => {
    expect(code(() => parseXml(`<a>${"<b/>".repeat(20)}</a>`, { maxElements: 10 }))).toBe(
      "XML_TOO_LARGE",
    );
  });

  test("deep nesting is refused", () => {
    const deep = `${"<a>".repeat(100_000)}${"</a>".repeat(100_000)}`;
    expect(code(() => parseXml(deep))).toBe("XML_TOO_DEEP");
    expect(code(() => parseXml("<a><a><a/></a></a>", { maxDepth: 2 }))).toBe("XML_TOO_DEEP");
  });

  test.each([
    ["mismatched tags", "<a></b>"],
    ["unclosed element", "<a><b></b>"],
    ["two roots", "<a/><b/>"],
    ["no root", "<!-- only a comment -->"],
    ["text outside the root", "<a/>text"],
    ["NUL by reference", "<a>&#0;</a>"],
    ["bad hex reference", "<a>&#xZZ;</a>"],
    ["bare ampersand", "<a>&</a>"],
    ["a control character", "<a>\u0001</a>"],
    ["]]> in text", "<a>]]></a>"],
    ["unclosed comment", "<a><!-- x</a>"],
    ["-- in a comment", "<a><!-- x -- y --></a>"],
    ["CDATA outside the root", "<![CDATA[x]]><a/>"],
    ["unclosed CDATA", "<a><![CDATA[x</a>"],
    ["an ENTITY declaration", '<!ENTITY x "y"><a/>'],
    ["unclosed PI", "<a><?pi </a>"],
    ["PI with no target", "<a><? ?></a>"],
    ["late XML declaration", '<a/><?xml version="1.0"?>'],
    ["missing end tag name", "<a></ >"],
    ["bad end tag", "<a></a x>"],
    ["missing element name", "< a/>"],
    ["unclosed start tag", "<a"],
    ["bad empty tag", "<a/ >"],
    ["attributes not separated", '<a x="1"y="2"/>'],
    ["bad attribute name", '<a ="1"/>'],
    ["attribute without value", "<a x/>"],
    ["unquoted attribute", "<a x=1/>"],
    ["unclosed attribute", '<a x="1/>'],
    ["< in an attribute", '<a x="<"/>'],
    ["duplicate attribute", '<a x="1" x="2"/>'],
    ["duplicate attribute by namespace", '<a xmlns:p="urn:p" xmlns:q="urn:p" p:x="1" q:x="2"/>'],
    ["undeclaring a prefix", '<a xmlns:p=""/>'],
    ["rebinding xml", '<a xmlns:xml="urn:x"/>'],
    ["binding xmlns", '<a xmlns:xmlns="urn:x"/>'],
    [
      "binding another prefix to the xml namespace",
      '<a xmlns:p="http://www.w3.org/XML/1998/namespace"/>',
    ],
    ["unbound element prefix", "<p:a/>"],
    ["unbound attribute prefix", '<a p:x="1"/>'],
  ])("%s", (_name, xml) => {
    expect(code(() => parseXml(xml))).toBe("XML_NOT_WELL_FORMED");
  });

  test("xml bound to its own namespace is accepted, on the root and inside, and written with no declaration", () => {
    const XML = "http://www.w3.org/XML/1998/namespace";
    const root = parseXml(
      `<a xmlns="urn:x" xmlns:xml="${XML}" xml:lang="en"><b xmlns:xml="${XML}" xml:lang="fr"/></a>`,
    );
    expect(root.attrs).toEqual([{ ns: XML, local: "lang", value: "en" }]);
    expect(writeXml(root, { indent: null, declaration: false })).toBe(
      '<ns1:a xmlns:ns1="urn:x" xml:lang="en"><ns1:b xml:lang="fr"/></ns1:a>',
    );
  });

  test("bytes that aren't UTF-8, or declare another encoding, are refused", () => {
    expect(
      code(() => parseXml(new Uint8Array([0x3c, 0x61, 0x3e, 0xff, 0x3c, 0x2f, 0x61, 0x3e]))),
    ).toBe("XML_NOT_WELL_FORMED");
    const latin = new TextEncoder().encode('<?xml version="1.0" encoding="ISO-8859-1"?><a/>');
    expect(code(() => parseXml(latin))).toBe("XML_NOT_WELL_FORMED");
  });
});

describe("writeXml", () => {
  test("escapes text and attributes, and the result reads back the same", () => {
    const tricky = `<&>"' ]]> \t\r\n tab`;
    const root = element(NS.invoice, "Invoice", [
      element(
        NS.cbc,
        "Note",
        [{ kind: "text", value: tricky }],
        [{ ns: "", local: "v", value: tricky }],
      ),
    ]);
    const xml = writeXml(root);
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<Invoice xmlns="')).toBe(true);
    const back = parseXml(xml);
    const note = childElements(back)[0] as never;
    expect(textOf(note)).toBe(tricky);
    expect(attr(note, "v")).toBe(tricky);
  });

  test("escape helpers", () => {
    expect(escapeText("a<b>&c\r")).toBe("a&lt;b&gt;&amp;c&#13;");
    expect(escapeAttribute('"<&\t\n\r')).toBe("&quot;&lt;&amp;&#9;&#10;&#13;");
    expect(isXmlSafe("ok")).toBe(true);
    expect(isXmlSafe("\u0000")).toBe(false);
    expect(isXmlSafe("￿")).toBe(false);
    expect(() => escapeText("\u0007")).toThrow(TypeError);
  });

  test("prefixes: UBL prefixes, generated prefixes, xml:, and a no-namespace child", () => {
    const root = element(NS.invoice, "Invoice", [
      element(
        "urn:other",
        "X",
        [],
        [
          { ns: NS.xml, local: "lang", value: "en" },
          { ns: "urn:attr", local: "a", value: "1" },
        ],
      ),
      element("", "Plain"),
      element(NS.ext, "UBLExtensions"),
    ]);
    const xml = writeXml(root, { indent: null, declaration: false });
    expect(xml).toContain("<ns1:Invoice");
    expect(xml).toContain('xml:lang="en"');
    expect(xml).toContain("<Plain/>");
    expect(xml).toContain("<ext:UBLExtensions/>");
    const back = parseXml(xml);
    expect(childElements(back).map((c) => c.ns)).toEqual(["urn:other", "", NS.ext]);
  });

  test("mixed content is not indented; whitespace between elements is dropped", () => {
    const root = parseXml("<a>\n  <b>x<c/>y</b>\n</a>");
    expect(writeXml(root, { declaration: false })).toBe("<a>\n  <b>x<c/>y</b>\n</a>\n");
  });

  test("canonicalXml sorts attributes and declares namespaces on the fragment", () => {
    const el = element(
      NS.cbc,
      "ID",
      [{ kind: "text", value: "1" }],
      [
        { ns: "", local: "z", value: "2" },
        { ns: "", local: "a", value: "1" },
      ],
    );
    expect(canonicalXml(el)).toBe(`<cbc:ID xmlns:cbc="${NS.cbc}" a="1" z="2">1</cbc:ID>`);
  });
});

describe("path steps", () => {
  test("stepName and parseStepName are inverses", () => {
    for (const [ns, local] of [
      [NS.cac, "Party"],
      [NS.invoice, "Invoice"],
      ["urn:x", "Y"],
    ] as const) {
      const step = stepName(element(ns, local), NS.invoice);
      expect(parseStepName(step, NS.invoice)).toEqual({ ns, local });
    }
    expect(parseStepName("zz:Q", NS.invoice)).toEqual({ ns: "", local: "Q" });
  });
});

describe("xmlTrim", () => {
  test("trims outer XML whitespace in linear time, a long run inside the value included", () => {
    expect(xmlTrim(" \t\r\nA \u00a0B\n\r\t ")).toBe("A \u00a0B");
    expect(xmlTrim(" \t\r\n")).toBe("");
    const value = `A${" ".repeat(100_000)}UD`;
    let start = performance.now();
    expect(xmlTrim(` ${value}\n`)).toBe(value);
    expect(performance.now() - start).toBeLessThan(100);
    // The same value through toJson, as a received invoice's currency code.
    const xml = readFileSync(
      new URL("converter/out/allowances-charges.xml", VECTORS),
      "utf8",
    ).replace("<cbc:DocumentCurrencyCode>AUD<", `<cbc:DocumentCurrencyCode>${value}<`);
    expect(xml).toContain(value);
    start = performance.now();
    toJson(xml);
    expect(performance.now() - start).toBeLessThan(1000);
  });
});

describe("a limit that isn't a positive safe integer is a RangeError, never no limit", () => {
  const XML = "<a><b/></a>";
  test("each bad value, for each limit, in parseXml and toJson", () => {
    const bad: unknown[] = [
      0,
      -1,
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.MAX_SAFE_INTEGER + 1,
      "100",
      "",
      null,
      true,
      1n,
      {},
      [],
      { toString: 1, valueOf: 1 },
      { valueOf: () => 100 },
    ];
    for (const key of ["maxBytes", "maxDepth", "maxElements"] as const)
      for (const value of bad) {
        expect(() => parseXml(XML, { [key]: value } as never)).toThrow(RangeError);
        expect(() => toJson(XML, { [key]: value } as never)).toThrow(RangeError);
      }
  });

  test("a limit left out keeps its default, and a positive safe integer is used", () => {
    expect(parseXml(XML, { maxBytes: undefined }).local).toBe("a");
    expect(parseXml(XML, { maxDepth: 2, maxElements: 2, maxBytes: XML.length }).local).toBe("a");
    expect(() => parseXml(XML, { maxDepth: 1 })).toThrow("XML is nested deeper than 1");
  });
});
