// The line-net vectors (vectors/line-net.json): toUbl writes the quantity and
// price each `price` case expects, and the `check` cases (aligned-ibrp-053)
// pass or fail the converter's line-net check as they do the official
// Schematron (crates/nexustech-peppol/tests/official.rs).
import { describe, expect, test } from "bun:test";
import base from "../../../vectors/converter/minimal-r-line-nets-sum.json";
import pkg from "../package.json";
import { lineNetHolds } from "../src/arithmetic";
import { parseDecimal } from "../src/decimal";
import { type BookkeeDocument, toUbl } from "../src/index";
import vectorFile from "../vectors/line-net.json";

interface PriceCase {
  name: string;
  line: {
    quantity?: string;
    price?: string;
    base_quantity?: string;
    net: string;
    allowances?: string[];
    charges?: string[];
  };
  written: { quantity: string; price: string };
}

/** A line toUbl refuses under `term`: as missing its price, unless `reason` and `pointers` say otherwise. */
interface RefusedCase {
  name: string;
  line: PriceCase["line"];
  term: string;
  reason?: string;
  pointers?: string[];
}

interface CheckCase {
  name: string;
  quantity: string;
  price: string;
  base_quantity?: string;
  allowances?: string[];
  charges?: string[];
  net: string;
  pass: boolean;
}

const cents = (s: string) => Math.round(Number(s) * 100);
const money = (c: number) => (c < 0 ? "-" : "") + (Math.abs(c) / 100).toFixed(2);

function documentFor(c: PriceCase["line"]): BookkeeDocument {
  const doc = structuredClone(base.document) as unknown as BookkeeDocument;
  const lineAcs = [
    ...(c.allowances ?? []).map((amount) => ({
      kind: "allowance" as const,
      amount,
      reason: "Discount",
    })),
    ...(c.charges ?? []).map((amount) => ({ kind: "charge" as const, amount, reason: "Freight" })),
  ];
  const net = cents(c.net);
  const tax = Math.sign(net) * Math.round(Math.abs(net) / 10);
  doc.lines = [
    {
      name: "Vector line",
      net: c.net,
      tax: { code: "S10", amount: money(tax) },
      ...(c.quantity === undefined ? {} : { quantity: c.quantity }),
      ...(c.price === undefined ? {} : { unit_price: c.price }),
      ...(c.base_quantity === undefined ? {} : { base_quantity: { value: c.base_quantity } }),
      ...(lineAcs.length === 0 ? {} : { allowances_charges: lineAcs }),
    },
  ];
  doc.totals = { net: money(net), tax: money(tax), total: money(net + tax) };
  doc.taxes = [{ code: "S10", base: money(net), amount: money(tax) }];
  return doc;
}

describe("line-net vectors (vectors/line-net.json)", () => {
  test("the file is versioned, licensed and shipped", () => {
    expect(vectorFile.version).toBe(2);
    expect(vectorFile.license).toBe("CC0-1.0");
    expect(pkg.files).toContain("vectors");
    expect(pkg.exports).toHaveProperty(["./vectors/line-net.json"]);
    expect(vectorFile.check.some((c) => c.pass)).toBe(true);
    expect(vectorFile.check.some((c) => !c.pass)).toBe(true);
    expect(vectorFile.refused.length).toBeGreaterThan(0);
  });

  test.each((vectorFile.price as PriceCase[]).map((v) => [v.name, v] as const))("%s", (_n, v) => {
    const result = toUbl(documentFor(v.line), base.options as { target: "pint-aunz@1.1.4" });
    if (!result.ok) throw new Error(JSON.stringify(result.refusals));
    const line = result.xml.match(/<cac:InvoiceLine>[\s\S]*?<\/cac:InvoiceLine>/)?.[0] ?? "";
    expect(line.match(/<cbc:InvoicedQuantity[^>]*>([^<]+)</)?.[1]).toBe(v.written.quantity);
    expect(line.match(/<cbc:PriceAmount[^>]*>([^<]+)</)?.[1]).toBe(v.written.price);
    expect(line.match(/<cbc:BaseQuantity[^>]*>([^<]+)</)?.[1]).toBe(v.line.base_quantity);
  });

  test.each((vectorFile.refused as RefusedCase[]).map((v) => [v.name, v] as const))(
    "%s",
    (_n, v) => {
      const result = toUbl(documentFor(v.line), base.options as { target: "pint-aunz@1.1.4" });
      expect(result.ok ? [] : result.refusals.map((r) => [r.rule, r.reason, r.pointers])).toEqual([
        [v.term, v.reason ?? "missing_term", v.pointers ?? ["/lines/0/unit_price"]],
      ]);
    },
  );

  test.each(vectorFile.check.map((v) => [`check: ${v.name}`, v as CheckCase] as const))(
    "%s",
    (_n, v) => {
      const d = (s: string) => parseDecimal(s) as NonNullable<ReturnType<typeof parseDecimal>>;
      const allowances = [
        ...(v.allowances ?? []).map((amount) => ({ kind: "allowance" as const, amount })),
        ...(v.charges ?? []).map((amount) => ({ kind: "charge" as const, amount })),
      ];
      const terms = {
        net: d(v.net),
        quantity: d(v.quantity),
        price: d(v.price),
        baseQuantity: v.base_quantity === undefined ? undefined : d(v.base_quantity),
        allowances,
      };
      expect(lineNetHolds(terms)).toBe(v.pass);
      // toUbl keeps a printed price, so it refuses exactly the failing cases.
      const result = toUbl(
        documentFor({ ...v, price: v.price }),
        base.options as { target: "pint-aunz@1.1.4" },
      );
      const lineRefusals = result.ok
        ? []
        : result.refusals.filter((r) => r.rule === "aligned-ibrp-053");
      expect(lineRefusals.length === 0).toBe(v.pass);
    },
  );
});
