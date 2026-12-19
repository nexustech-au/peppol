// The line-net vectors (vectors/line-net.json): toUbl writes the quantity and
// price each `price` case expects. The `check` cases (aligned-ibrp-053) are run
// against the official Schematron in crates/nexustech-peppol/tests/official.rs.
import { describe, expect, test } from "bun:test";
import base from "../../../vectors/converter/minimal-r-line-nets-sum.json";
import pkg from "../package.json";
import { type BookkeeDocument, toUbl } from "../src/index";
import vectorFile from "../vectors/line-net.json";

interface PriceCase {
  name: string;
  line: {
    quantity?: string;
    price?: string;
    net: string;
    allowances?: string[];
    charges?: string[];
  };
  written: { quantity: string; price: string };
}

const cents = (s: string) => Math.round(Number(s) * 100);
const money = (c: number) => (c < 0 ? "-" : "") + (Math.abs(c) / 100).toFixed(2);

function documentFor(c: PriceCase["line"]): BookkeeDocument {
  const doc = structuredClone(base.document) as unknown as BookkeeDocument;
  const S = { category: "GST", rate: "standard", percent: "10" } as const;
  const lineAcs = [
    ...(c.allowances ?? []).map((amount) => ({
      kind: "allowance" as const,
      amount,
      reason: "Discount",
    })),
    ...(c.charges ?? []).map((amount) => ({ kind: "charge" as const, amount, reason: "Freight" })),
  ];
  doc.lines = [
    {
      description: "Vector line",
      net: c.net,
      tax: S,
      ...(c.quantity === undefined ? {} : { quantity: c.quantity }),
      ...(c.price === undefined ? {} : { unit_price: c.price }),
      ...(lineAcs.length === 0 ? {} : { allowances_charges: lineAcs }),
    },
  ];
  const net = cents(c.net);
  const tax = Math.sign(net) * Math.round(Math.abs(net) / 10);
  doc.totals = { net: money(net), tax: money(tax), total: money(net + tax) };
  doc.taxes = [
    { category: "GST", rate: "standard", percent: "10", base: money(net), amount: money(tax) },
  ];
  return doc;
}

describe("line-net vectors (vectors/line-net.json)", () => {
  test("the file is versioned, licensed and shipped", () => {
    expect(vectorFile.version).toBe(1);
    expect(vectorFile.license).toBe("CC0-1.0");
    expect(pkg.files).toContain("vectors");
    expect(pkg.exports).toHaveProperty(["./vectors/line-net.json"]);
    expect(vectorFile.check.some((c) => c.pass)).toBe(true);
    expect(vectorFile.check.some((c) => !c.pass)).toBe(true);
  });

  test.each((vectorFile.price as PriceCase[]).map((v) => [v.name, v] as const))("%s", (_n, v) => {
    const result = toUbl(documentFor(v.line), base.options as { target: "pint-aunz@1.1.4" });
    if (!result.ok) throw new Error(JSON.stringify(result.refusals));
    const line = result.xml.match(/<cac:InvoiceLine>[\s\S]*?<\/cac:InvoiceLine>/)?.[0] ?? "";
    expect(line.match(/<cbc:InvoicedQuantity[^>]*>([^<]+)</)?.[1]).toBe(v.written.quantity);
    expect(line.match(/<cbc:PriceAmount[^>]*>([^<]+)</)?.[1]).toBe(v.written.price);
  });
});
