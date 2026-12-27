import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { BookkeeDocument } from "../src/document";
import { isUuidv7 } from "../src/index";
import { toJson } from "../src/to-json";
import { toUbl } from "../src/to-ubl";
import { VECTORS } from "./helpers";

const TARGET = { target: "pint-aunz@1.1.4" } as const;
const ID = "019400a0-0000-7000-8000-000000000001";
const vector = (): BookkeeDocument =>
  JSON.parse(readFileSync(new URL("converter/payment.json", VECTORS), "utf8")).document;

describe("the document id: a UUIDv7, given, never made up", () => {
  test("isUuidv7: 8-4-4-4-12 hex in either case, version 7, variant 10xx", () => {
    for (const ok of [
      ID,
      "019400A0-0000-7FFF-BFFF-FFFFFFFFFFFF",
      "00000000-0000-7000-9000-000000000000",
    ])
      expect([ok, isUuidv7(ok)]).toEqual([ok, true]);
    for (const bad of [
      "",
      "doc-1",
      "019400a0-0000-4000-8000-000000000001", // version 4
      "019400a0-0000-7000-c000-000000000001", // variant 110x
      "019400a0-0000-7000-7000-000000000001", // variant 0xxx
      "019400a000007000800000000000001", // no hyphens
      ` ${ID}`,
      `${ID}\n`,
      "019400g0-0000-7000-8000-000000000001",
      `{${ID}}`,
    ])
      expect([bad, isUuidv7(bad)]).toEqual([bad, false]);
  });

  test("toUbl refuses a document with no id, a blank one, or one that isn't a UUIDv7, under bookkee at /id", () => {
    const refusalsWith = (id: unknown) => {
      const d = vector() as unknown as Record<string, unknown>;
      if (id === undefined) delete d.id;
      else d.id = id;
      const out = toUbl(d as unknown as BookkeeDocument, TARGET);
      return out.ok ? [] : out.refusals.map((r) => [r.rule, r.reason, r.pointers]);
    };
    expect(refusalsWith(ID)).toEqual([]);
    expect(refusalsWith(undefined)).toEqual([["bookkee", "missing_term", ["/id"]]]);
    expect(refusalsWith("")).toEqual([["bookkee", "missing_term", ["/id"]]]);
    expect(refusalsWith("  ")).toEqual([["bookkee", "missing_term", ["/id"]]]);
    expect(refusalsWith("doc-1")).toEqual([["bookkee", "invalid_value", ["/id"]]]);
    expect(refusalsWith(` ${ID}`)).toEqual([["bookkee", "invalid_value", ["/id"]]]);
    expect(refusalsWith(7)).toEqual([["bookkee", "invalid_value", ["/id"]]]);
  });

  test("toJson writes the id given, has none with none, and throws a RangeError for one that isn't a UUIDv7", () => {
    const xml = (() => {
      const out = toUbl(vector(), TARGET);
      if (!out.ok) throw new Error("the vector is refused");
      return out.xml;
    })();
    expect(toJson(xml, { id: ID }).document.id).toBe(ID);
    const none = toJson(xml).document;
    expect("id" in none && none.id !== undefined).toBe(false);
    const refused = toUbl(none, TARGET);
    expect(refused.ok ? [] : refused.refusals.map((r) => [r.rule, r.pointers])).toEqual([
      ["bookkee", ["/id"]],
    ]);
    expect(() => toJson(xml, { id: "doc-1" })).toThrow(RangeError);
    expect(() => toJson(xml, { id: 7 as unknown as string })).toThrow(RangeError);
    expect(() => toJson(xml, { id: "" })).toThrow(RangeError);
  });
});

describe("an option toJson can't read is a RangeError, never another throw", () => {
  test("a target or id whose own methods can't be called", () => {
    const xml = (() => {
      const out = toUbl(vector(), TARGET);
      if (!out.ok) throw new Error("the vector is refused");
      return out.xml;
    })();
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    for (const target of [{ toString: 1 }, Object.create(null), 1n])
      expect(() => toJson(xml, { target: target as never })).toThrow(RangeError);
    for (const id of [{ toString: 1 }, 1n, cyclic])
      expect(() => toJson(xml, { id: id as never })).toThrow(RangeError);
    expect(() => toJson(xml, { target: { toString: 1 } as never })).toThrow(
      "Unknown target an object",
    );
  });
});
