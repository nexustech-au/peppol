// A name on Object.prototype, coming from the input, is never found in a
// table: each lookup keyed by input sees only the table's own keys.
import { describe, expect, test } from "bun:test";
import { categoryCode } from "../src/arithmetic";
import { PeppolXmlError } from "../src/errors";
import { identifierFormatRule } from "../src/identifier-formats";
import { pintCodeLists } from "../src/pint-code-lists";
import type { Target } from "../src/targets";
import { toJson } from "../src/to-json";
import { parseXml } from "../src/xml/parse";

const NAMES = [
  "constructor",
  "__proto__",
  "toString",
  "valueOf",
  "hasOwnProperty",
  "isPrototypeOf",
  "propertyIsEnumerable",
  "toLocaleString",
];

function xmlError(run: () => unknown): string {
  try {
    run();
  } catch (e) {
    if (e instanceof PeppolXmlError) return e.code;
    throw e;
  }
  return "no error";
}

describe("names on Object.prototype", () => {
  test("as an entity, in text or an attribute, is undefined like any other", () => {
    expect(xmlError(() => parseXml("<a>&Zzqx;</a>"))).toBe("XML_NOT_WELL_FORMED");
    for (const name of NAMES) {
      expect(xmlError(() => parseXml(`<a>&${name};</a>`))).toBe("XML_NOT_WELL_FORMED");
      expect(xmlError(() => parseXml(`<a b="&${name};"/>`))).toBe("XML_NOT_WELL_FORMED");
    }
  });

  test("as an identifier scheme, has no format rule", () => {
    for (const name of NAMES)
      expect(identifierFormatRule(name, "1", "pint-aunz@1.1.4")).toBeUndefined();
  });

  test("as a tax rate, has no category", () => {
    for (const name of NAMES) expect(categoryCode({ rate: name } as never)).toBeUndefined();
  });

  test("as a target, has no code lists", () => {
    for (const name of NAMES) expect(() => pintCodeLists(name as Target)).toThrow(RangeError);
  });
});

test("toJson throws a RangeError for an unknown target, as toUbl does", () => {
  for (const target of ["pint-aunz@9", "constructor", ""]) {
    expect(() => toJson("<Invoice/>", { target: target as Target })).toThrow(RangeError);
  }
});
