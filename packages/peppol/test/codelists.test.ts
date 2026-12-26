/**
 * Code lists and participant ids (§1.7).
 *
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import {
  CODE_LISTS,
  CREDIT_NOTE_TYPE_CODES,
  currencyMinorUnits,
  EAS,
  ICD,
  ISO3166,
  ISO4217,
  REC20,
  SELF_BILLED_TYPE_CODES,
  TAX_CATEGORY_BY_RATE,
  TAX_RATE_BY_CATEGORY,
  UNCL1001,
  UNCL4461,
  UNCL5189,
  UNCL5305,
  UNCL7161,
  unitCodeFor,
  unitLabel,
} from "../src/codelists";
import { ParticipantIdError } from "../src/errors";
import {
  isNzbnEndpoint,
  isValidEndpoint,
  parseParticipantId,
  participantId,
} from "../src/participant";
import { pintCodeLists } from "../src/pint-code-lists";
import { bookkeeScheme, icdFor } from "../src/schemes";
import { isTarget, PINT_AUNZ_1_1_4_MANDATORY, TARGETS, targetOn } from "../src/targets";
import { parseXml } from "../src/xml/parse";
import { childElements, textOf } from "../src/xml/tree";
import { ARTEFACTS } from "./helpers";

describe("code lists", () => {
  test("every list names its source and version, and has no duplicate codes", () => {
    expect(CODE_LISTS.length).toBe(9);
    for (const list of CODE_LISTS) {
      expect(list.source.length).toBeGreaterThan(10);
      expect(list.version.length).toBeGreaterThan(0);
      const codes = list.codes.map((c) => c.code);
      expect(new Set(codes).size).toBe(codes.length);
      const first = list.codes[0];
      expect(first).toBeDefined();
      expect(list.has(first?.code as string)).toBe(true);
      expect(list.label(first?.code as string)).toBe(first?.label as string);
      expect(list.has("not-a-code")).toBe(false);
      expect(list.label("not-a-code")).toBeUndefined();
    }
  });

  test("lists are frozen", () => {
    expect(Object.isFrozen(UNCL5305)).toBe(true);
    expect(Object.isFrozen(UNCL5305.codes)).toBe(true);
  });

  test("tax categories and rates map both ways", () => {
    expect(UNCL5305.codes.map((c) => c.code)).toEqual(["E", "G", "O", "S", "Z"]);
    for (const [rate, category] of Object.entries(TAX_CATEGORY_BY_RATE)) {
      expect(TAX_RATE_BY_CATEGORY[category]).toBe(rate as never);
    }
  });

  test("document types", () => {
    expect(UNCL1001.has("380")).toBe(true);
    expect(UNCL1001.label("381")).toBe("Credit note");
    expect(CREDIT_NOTE_TYPE_CODES.has("381")).toBe(true);
    expect(CREDIT_NOTE_TYPE_CODES.has("380")).toBe(false);
    expect(SELF_BILLED_TYPE_CODES.has("389")).toBe(true);
  });

  test("currencies and minor units", () => {
    expect(currencyMinorUnits("AUD")).toBe(2);
    expect(currencyMinorUnits("NZD")).toBe(2);
    expect(currencyMinorUnits("JPY")).toBe(0);
    expect(currencyMinorUnits("KWD")).toBe(3);
    expect(currencyMinorUnits("XAU")).toBeNull();
    expect(currencyMinorUnits("ZZZ")).toBeUndefined();
    expect(ISO4217.has("BGN")).toBe(false);
  });

  test("units: printed names map to Rec 20 codes", () => {
    expect(unitCodeFor("Hrs")).toBe("HUR");
    expect(unitCodeFor("hours")).toBe("HUR");
    // A printed word that is also a Rec 20 code maps as a word: only a labelled code is taken as one.
    expect(unitCodeFor("KGS")).toBe("KGM");
    expect(unitCodeFor("CTN")).toBe("XCT");
    expect(unitCodeFor("BAR")).toBeUndefined();
    expect(unitCodeFor("PAL")).toBeUndefined();
    expect(unitCodeFor("LS")).toBe("LS");
    expect(REC20.has("KGS")).toBe(true);
    // Names on Object.prototype are no units, no labels and no schemes (keys from input).
    for (const name of ["constructor", "__proto__", "toString", "hasOwnProperty"]) {
      expect(unitCodeFor(name)).toBeUndefined();
      expect(unitLabel(name)).toBe(name);
      expect(icdFor(name)).toBeNull();
    }
    expect(unitCodeFor("ea.")).toBe("EA");
    expect(unitCodeFor("boxes")).toBe("XBX");
    expect(unitCodeFor("KGM")).toBe("KGM");
    expect(unitCodeFor("widgets")).toBeUndefined();
    expect(unitLabel("HUR")).toBe("hour");
    expect(unitLabel("ZZZ")).toBe("ZZZ");
    expect(REC20.has("C62")).toBe(true);
  });

  test("allowance, charge and EAS lists hold the AU and NZ codes", () => {
    expect(UNCL5189.has("95")).toBe(true);
    expect(UNCL7161.has("FC")).toBe(true);
    expect(UNCL4461.has("30")).toBe(true);
    expect(EAS.has("0151")).toBe(true);
    expect(EAS.has("0088")).toBe(true);
  });

  test("countries (ISO 3166-1, with 1A and XI) and ICD scheme codes", () => {
    expect(ISO3166.has("AU")).toBe(true);
    expect(ISO3166.has("NZ")).toBe(true);
    expect(ISO3166.has("1A")).toBe(true);
    expect(ISO3166.has("XI")).toBe(true);
    expect(ISO3166.has("UK")).toBe(false);
    expect(ISO3166.label("NZ")).toBe("New Zealand");
    expect(ICD.has("0002")).toBe(true);
    expect(ICD.has("0160")).toBe(true);
    expect(ICD.has("0251")).toBe(true);
    for (const code of ["0001", "0092", "0103", "0181", "0182", "0252", "160", "GTIN"])
      expect(ICD.has(code)).toBe(false);
  });
});

/** The codes in a genericode file, read only to compare membership. */
function genericodeIds(path: URL): Set<string> {
  const root = parseXml(readFileSync(path));
  const out = new Set<string>();
  const simple = childElements(root).find((e) => e.local === "SimpleCodeList");
  for (const row of childElements(simple as never)) {
    for (const value of childElements(row)) {
      if (
        value.attrs.some((a) => a.local === "ColumnRef" && (a.value === "id" || a.value === "code"))
      ) {
        out.add(textOf(childElements(value)[0] as never).trim());
      }
    }
  }
  return out;
}

describe("the PINT A-NZ code lists are the one source of codes", () => {
  const union = (list: keyof ReturnType<typeof pintCodeLists>) =>
    new Set(TARGETS.flatMap((t) => [...pintCodeLists(t)[list]]));
  test.each([
    ["currency", ISO4217],
    ["country", ISO3166],
    ["allowanceReason", UNCL5189],
    ["chargeReason", UNCL7161],
    ["paymentMeans", UNCL4461],
    ["unit", REC20],
    ["eas", EAS],
  ] as const)(
    "%s: has is PINT's list at either target, and every label is for a code on it",
    (key, list) => {
      const pint = union(key);
      expect([...pint].filter((code) => !list.has(code))).toEqual([]);
      expect(list.codes.filter((c) => !pint.has(c.code))).toEqual([]);
      expect(list.has("Q99")).toBe(false);
      // A complete list labels every code.
      if (list.complete) expect(list.codes.length).toBe(pint.size);
    },
  );
  test("ICD is PINT's list at either target", () => {
    expect([...ICD].sort()).toEqual([...union("icd")].sort());
  });
  test("the codes added from PINT's lists, and 69 dropped", () => {
    expect(ISO4217.label("CNH")).toBe("Renminbi (offshore)");
    expect(currencyMinorUnits("CNH")).toBe(2);
    expect(UNCL7161.label("PRV")).toBe("Price variation");
    expect(UNCL4461.has("69")).toBe(false);
    for (const code of ["98", "Z01", "Z08"]) expect(UNCL4461.label(code)).toBeDefined();
    expect(EAS.label("9960")).toBe("Taiwan Unified Business Number (UBN)");
    // As the European Commission's EAS code list (version 17) words them.
    expect(EAS.label("0221")).toBe("The registered number of the qualified invoice issuer");
    expect(EAS.label("0230")).toBe("National e-Invoicing Framework");
    expect(UNCL4461.label("Z01")).toBe("GIRO (Singapore, Malaysa)");
    expect(pintCodeLists("pint-aunz@1.1.3").eas.has("9960")).toBe(false);
  });
});

const PAIRS: [string, (typeof CODE_LISTS)[number], string[]][] = [
  ["UNCL5189.gc", UNCL5189, []],
  ["UNCL7161.gc", UNCL7161, []],
  ["UNCL4461.gc", UNCL4461, []],
  ["eas.gc", EAS, []],
  ["UNECERec20.gc", REC20, []],
  ["ISO4217.gc", ISO4217, []],
  ["ISO3166.gc", ISO3166, []],
  // 261 and 389 (self-billing) are held to detect self-billed documents on receipt.
  ["UNCL1001-inv.gc", UNCL1001, ["261", "389", "81", "83", "381", "396", "532"]],
];

describe.skipIf(!existsSync(new URL("pint-aunz@1.1.4/trn-invoice/codelist/", ARTEFACTS)))(
  "code lists agree with the official PINT A-NZ lists (membership only)",
  () => {
    for (const version of ["1.1.3", "1.1.4"]) {
      test.each(PAIRS)(`${version}: %s`, (file, list, allowed) => {
        const official = genericodeIds(
          new URL(`pint-aunz@${version}/trn-invoice/codelist/${file}`, ARTEFACTS),
        );
        // 1.1.3's genericode lists lack XXX, which its rules accept, and 9960,
        // which 1.1.4 adds to the electronic address schemes.
        const newer = version === "1.1.3" ? ["XXX", "9960"] : [];
        const extra = list.codes
          .map((c) => c.code)
          .filter((c) => !official.has(c) && !allowed.includes(c) && !newer.includes(c));
        expect(extra).toEqual([]);
      });
      // The ICD codes are the official list exactly; 1.1.3's is older, without
      // 0249 to 0251. Every official country is held too.
      test(`${version}: ICD.gc and ISO3166.gc, both ways`, () => {
        const at = (file: string) =>
          genericodeIds(new URL(`pint-aunz@${version}/trn-invoice/codelist/${file}`, ARTEFACTS));
        const icd = at("ICD.gc");
        const newer = version === "1.1.3" ? ["0249", "0250", "0251"] : [];
        expect([...ICD].filter((c) => !icd.has(c) && !newer.includes(c))).toEqual([]);
        expect([...icd].filter((c) => !ICD.has(c))).toEqual([]);
        expect([...at("ISO3166.gc")].filter((c) => !ISO3166.has(c))).toEqual([]);
      });
    }
  },
);

describe("participant ids", () => {
  test("isValidEndpoint checks ABNs and GLNs, and says unknown for other schemes", () => {
    expect(isValidEndpoint("0151", "51824753556")).toBe(true);
    expect(isValidEndpoint("0151", "12345678901")).toBe(false);
    expect(isValidEndpoint("0151", "51 824 753 556")).toBe(false);
    expect(isValidEndpoint("0088", "9429000000017")).toBe(true);
    expect(isValidEndpoint("0088", "9429000000018")).toBe(false);
    expect(isValidEndpoint("9925", "BE0123456789")).toBe("unknown");
  });

  test("isNzbnEndpoint", () => {
    expect(isNzbnEndpoint("9429000000017")).toBe(true);
    expect(isNzbnEndpoint("9300000000002")).toBe(false);
  });

  test("participantId normalises, and refuses bad schemes and values", () => {
    expect(participantId("0151", "ABN 51 824 753 556")).toBe("0151:51824753556");
    expect(participantId("0088", "9429-0000-00017")).toBe("0088:9429000000017");
    expect(participantId("9925", " BE0123456789 ")).toBe("9925:BE0123456789");
    const err = (fn: () => unknown) => {
      try {
        fn();
      } catch (e) {
        return e instanceof ParticipantIdError ? e.code : "other";
      }
      return "none";
    };
    expect(err(() => participantId("ABN", "51824753556"))).toBe("UNKNOWN_SCHEME");
    expect(err(() => participantId("1234", "51824753556"))).toBe("UNKNOWN_SCHEME");
    expect(err(() => participantId("0151", "12345678901"))).toBe("INVALID_VALUE");
    expect(err(() => participantId("9925", "  "))).toBe("INVALID_VALUE");
    expect(err(() => parseParticipantId("51824753556"))).toBe("MALFORMED");
  });

  test("parseParticipantId accepts the iso6523-actorid-upis prefix", () => {
    expect(parseParticipantId("iso6523-actorid-upis::0151:51824753556")).toEqual({
      scheme: "0151",
      value: "51824753556",
    });
    expect(parseParticipantId("0088:9429000000017")).toEqual({
      scheme: "0088",
      value: "9429000000017",
    });
  });
});

describe("schemes and targets", () => {
  test("icdFor and bookkeeScheme", () => {
    expect(icdFor("AU:ABN")).toBe("0151");
    expect(icdFor("NZ:NZBN")).toBe("0088");
    expect(icdFor("0204")).toBe("0204");
    expect(icdFor(undefined)).toBe("");
    expect(icdFor("seller_assigned")).toBe("");
    expect(icdFor("AU:ACN")).toBeNull();
    expect(bookkeeScheme("0151", "x")).toBe("AU:ABN");
    expect(bookkeeScheme("0088", "9429000000017")).toBe("NZ:NZBN");
    expect(bookkeeScheme("0088", "9300000000002")).toBe("GLN");
    expect(bookkeeScheme("0060", "x")).toBe("DUNS");
    expect(bookkeeScheme("0160", "x")).toBe("0160");
  });

  test("the default target follows the mandatory date, and reads no clock", () => {
    expect(TARGETS).toEqual(["pint-aunz@1.1.3", "pint-aunz@1.1.4"]);
    expect(PINT_AUNZ_1_1_4_MANDATORY).toBe("2027-03-08");
    expect(targetOn("2027-03-07")).toBe("pint-aunz@1.1.3");
    expect(targetOn("2027-03-08")).toBe("pint-aunz@1.1.4");
    expect(() => targetOn("8 March 2027")).toThrow(RangeError);
    expect(isTarget("pint-aunz@1.1.4")).toBe(true);
    expect(isTarget("pint-aunz@1.0")).toBe(false);
    expect(isTarget(4)).toBe(false);
  });
});
