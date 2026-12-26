/**
 * A wrong-typed value in any field is refused at its pointer.
 *
 * For every field of the document (each list at its first entry, an
 * allowance and a charge both) and every value outside its type (null, a
 * number, a boolean, a string, a list, an object, each where it is wrong),
 * toUbl refuses the document with a refusal at exactly that pointer:
 * invalid_value, or not_a_decimal for a figure. Its rule is the one a `null`
 * at the same pointer gets, so every wrong type is refused alike.
 *
 * A schemed value ({ scheme, value }) with its value left out is refused as
 * missing at `.../value`, at each place the document gives one.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { BookkeeDocument } from "../src/document";
import { type Refusal, type RefusalEntry, type ToUblOptions, toUbl } from "../src/to-ubl";
import { VECTORS } from "./helpers";

const TARGET: ToUblOptions = { target: "pint-aunz@1.1.4" };

// biome-ignore lint/suspicious/noExplicitAny: documents are edited freely here.
type Doc = any;

// --- The document's fields ---------------------------------------------------------
// Written out from src/to-ubl.ts's DOCUMENT_SHAPE (not exported). Each field's
// type, and for a list, the entries tested (its first, or an allowance and a
// charge). Removed keys (any value refused) and `any` fields (never checked)
// are listed so the guard below sees them, but aren't fed wrong types.
type Spec =
  | "string"
  | "decimal"
  | "boolean"
  | "removed"
  | "any"
  | { oneOf: readonly string[] }
  | { list: readonly Spec[] }
  | { fields: Readonly<Record<string, Spec>> };

const S = "string" as const;
const D = "decimal" as const;
const B = "boolean" as const;
const R = "removed" as const;
const A = "any" as const;
const obj = (fields: Record<string, Spec>): Spec => ({ fields });
const list = (...entries: Spec[]): Spec => ({ list: entries });
const oneOf = (...options: string[]): Spec => ({ oneOf: options });

const schemed = obj({ scheme: S, value: S });
const period = obj({ start: S, end: S });
const address = obj({ lines: list(S), locality: S, region: S, postcode: S, country: S });
const party = obj({
  name: S,
  tax_id: schemed,
  identifiers: list(obj({ scheme: S, value: S, legal: B })),
  endpoint: schemed,
  address,
  contact: obj({ name: S, phone: S, email: S }),
});
const itemTax = obj({ code: S, amount: D, category: R, rate: R, percent: R });
const bookkeeping = obj({
  account: S,
  project: S,
  cost_centre: S,
  tracking: list(obj({ category: S, option: S })),
});
const lineAc = obj({
  kind: oneOf("allowance", "charge"),
  reason: S,
  reason_code: S,
  amount: D,
  base: D,
  percent: D,
});
const documentAc = obj({
  ...(lineAc as { fields: Record<string, Spec> }).fields,
  tax: itemTax,
  total: D,
  bookkeeping,
});

const DOCUMENT: Spec = obj({
  $schema: S,
  bookkee: S,
  id: S,
  type: S,
  currency: S,
  number: S,
  issue_date: S,
  due_date: S,
  period,
  supplier: party,
  buyer: party,
  references: obj({
    purchase_order: S,
    sales_order: S,
    buyer_reference: S,
    contract: S,
    project: S,
    despatch: S,
    receipt: S,
    tender: S,
    customer_account: S,
    others: list(obj({ label: S, value: S })),
  }),
  delivery: obj({
    date: S,
    location: obj({ id: schemed, address }),
    party_name: S,
  }),
  lines: list(
    obj({
      id: S,
      name: S,
      description: S,
      sku: S,
      buyer_item_id: S,
      barcode: schemed,
      origin_country: S,
      order_line_ref: S,
      quantity: D,
      unit: S,
      unit_code: S,
      unit_price: D,
      base_quantity: D,
      base_unit_code: S,
      // An allowance at 0, a charge at 1: each kind has its own terms.
      allowances_charges: list(lineAc, lineAc),
      tax: itemTax,
      net: D,
      total: D,
      period,
      bookkeeping,
      item: R,
    }),
  ),
  allowances_charges: list(documentAc, documentAc),
  tax_codes: list(
    obj({
      id: S,
      name: S,
      category: oneOf("GST", "other"),
      rate: oneOf("standard", "free", "input_taxed", "export", "out_of_scope"),
      percent: D,
      pint_category: oneOf("S", "Z", "E", "G", "O"),
    }),
  ),
  taxes: list(obj({ code: S, base: D, amount: D, category: R, rate: R, percent: R })),
  totals: obj({
    lines: D,
    allowances: D,
    charges: D,
    net: D,
    tax: D,
    rounding: D,
    total: D,
    paid: D,
    due: D,
    converted: A,
    prices_include_tax: R,
  }),
  payment: obj({
    terms: S,
    reference: S,
    // An account at 0, BPAY at 1, a wallet at 2.
    means: list(
      obj({ code: S, text: S, account: obj({ scheme: S, branch: S, id: S, name: S }) }),
      obj({ code: S, bpay: obj({ biller_code: S, crn: S }) }),
      obj({
        wallet: obj({
          network: S,
          chain_id: S,
          token: S,
          token_contract: S,
          address: S,
          memo: S,
        }),
      }),
    ),
  }),
  preceding: list(obj({ number: S, issue_date: S, id: S })),
  notes: list(S),
  attachments: list(obj({ role: S, media_type: S, sha256: S, name: S, render_layout: S })),
  narration: S,
  bookkeeping: R,
  evidence: A,
  ext: obj({
    "org.peppol": obj({
      customizationId: S,
      profileId: S,
      typeCode: S,
      selfBilling: B,
      unmapped: list(obj({ path: S, xml: S })),
    }),
  }),
});

type Kind = "string" | "decimal" | "boolean" | "oneOf" | "list" | "object";
interface FieldCase {
  pointer: string;
  kind: Kind;
}

/** Every field below the root, each list entry by its index. */
function fieldsOf(spec: Spec, pointer: string, out: FieldCase[]): FieldCase[] {
  if (spec === "removed" || spec === "any") return out;
  if (pointer !== "") {
    const kind: Kind =
      typeof spec === "string"
        ? spec
        : "oneOf" in spec
          ? "oneOf"
          : "list" in spec
            ? "list"
            : "object";
    out.push({ pointer, kind });
  }
  if (typeof spec === "string" || "oneOf" in spec) return out;
  if ("list" in spec)
    spec.list.forEach((e, i) => {
      fieldsOf(e, `${pointer}/${i}`, out);
    });
  else for (const [k, s] of Object.entries(spec.fields)) fieldsOf(s, `${pointer}/${k}`, out);
  return out;
}
const FIELDS = fieldsOf(DOCUMENT, "", []);

// The values outside each type.
const WRONG: Record<string, unknown> = { null: null, number: 5, boolean: true, string: "x" };
WRONG.list = [];
WRONG.object = {};
const WRONG_FOR: Record<Kind, string[]> = {
  string: ["null", "number", "boolean", "list", "object"],
  decimal: ["null", "number", "boolean", "list", "object"],
  boolean: ["null", "number", "string", "list", "object"],
  oneOf: ["null", "number", "boolean", "string", "list", "object"],
  list: ["null", "number", "boolean", "string", "object"],
  object: ["null", "number", "boolean", "string", "list"],
};

// --- The base document -------------------------------------------------------------
// The payment vector (an account and BPAY), with every other field given a
// well-typed value. Its figures needn't agree: only refusals at the pointer
// under test are read.
function vectorDocument(name: string): Doc {
  return JSON.parse(readFileSync(new URL(`converter/${name}.json`, VECTORS), "utf8")).document;
}

const fullParty = (d: Doc, abn: string) => {
  d.identifiers = [{ scheme: "0151", value: abn, legal: true }];
  d.endpoint = { scheme: "0151", value: abn };
  d.address.lines = ["1 Test St", "Level 2"];
  d.contact = { name: "Accounts", phone: "0200000000", email: "accounts@example.test" };
};

const ac = (kind: "allowance" | "charge") => ({
  kind,
  reason: "Reason",
  reason_code: kind === "allowance" ? "95" : "FC",
  amount: "1.00",
  base: "10.00",
  percent: "10",
});
const BOOKKEEPING = {
  account: "200",
  project: "P1",
  cost_centre: "C1",
  tracking: [{ category: "Region", option: "North" }],
};

function base(): Doc {
  const d = vectorDocument("payment");
  d.id = "doc-1";
  d.period = { start: "2026-11-01", end: "2026-11-30" };
  fullParty(d.supplier, "51824753556");
  fullParty(d.buyer, "99000000032");
  d.references = {
    purchase_order: "PO-1",
    sales_order: "SO-1",
    buyer_reference: "BR-1",
    contract: "C-1",
    project: "PR-1",
    despatch: "D-1",
    receipt: "R-1",
    tender: "T-1",
    customer_account: "CA-1",
    others: [{ label: "Job", value: "J-1" }],
  };
  d.delivery = {
    date: "2026-11-27",
    location: {
      id: { scheme: "0088", value: "9300000000007" },
      address: {
        lines: ["2 Dock Rd"],
        locality: "Pyrmont",
        region: "NSW",
        postcode: "2009",
        country: "AU",
      },
    },
    party_name: "Receiving",
  };
  Object.assign(d.lines[0], {
    sku: "SKU-1",
    buyer_item_id: "B-1",
    barcode: { scheme: "0160", value: "9300000000007" },
    origin_country: "AU",
    order_line_ref: "1",
    base_quantity: "1",
    base_unit_code: "EA",
    allowances_charges: [ac("allowance"), ac("charge")],
    total: "197.89",
    period: { start: "2026-11-01", end: "2026-11-30" },
    bookkeeping: BOOKKEEPING,
  });
  d.allowances_charges = [ac("allowance"), ac("charge")].map((x) => ({
    ...x,
    tax: { code: "S10", amount: "0.10" },
    total: "1.10",
    bookkeeping: BOOKKEEPING,
  }));
  // A code of category other first: only it may give a PINT category.
  d.tax_codes.unshift({ id: "OS", name: "Other", category: "other", pint_category: "O" });
  d.tax_codes[1].name = "GST";
  d.payment.means = [
    { ...d.payment.means[0], text: "Bank transfer" },
    d.payment.means[2],
    {
      wallet: {
        network: "ethereum",
        chain_id: "1",
        token: "USDC",
        token_contract: "0x0000000000000000000000000000000000000001",
        address: "0x0000000000000000000000000000000000000002",
        memo: "INV-1004",
      },
    },
  ];
  d.preceding = [{ number: "INV-1000", issue_date: "2026-10-28", id: "doc-0" }];
  d.notes = ["A note"];
  d.attachments = [
    {
      role: "source",
      media_type: "application/pdf",
      sha256: "0".repeat(64),
      name: "invoice.pdf",
      render_layout: "a4",
    },
  ];
  d.narration = "Office supplies";
  d.ext = {
    "org.peppol": {
      customizationId: "urn:example:customization",
      profileId: "urn:example:profile",
      typeCode: "380",
      selfBilling: false,
      unmapped: [{ path: "/Invoice/cbc:Note[1]", xml: "<cbc:Note>x</cbc:Note>" }],
    },
  };
  // No object shared between documents: each test edits its own.
  return structuredClone(d);
}

/** The document with `value` at `pointer` (every parent given in the base). */
function withValue(pointer: string, value: unknown): Doc {
  const d = base();
  const keys = pointer.slice(1).split("/");
  const last = keys.pop() as string;
  let at = d;
  for (const k of keys) {
    if (at[k] === undefined) throw new Error(`The base document has nothing at ${k} of ${pointer}`);
    at = at[k];
  }
  at[last] = value;
  return d;
}

function refused(document: Doc): Refusal {
  const result = toUbl(document as BookkeeDocument, TARGET);
  if (result.ok) throw new Error("expected a refusal");
  return result;
}

const at = (r: Refusal, pointer: string): RefusalEntry[] =>
  r.refusals.filter((x) => x.pointers.length === 1 && x.pointers[0] === pointer);

// --- Tests -------------------------------------------------------------------------

test("the table covers every top-level key of BookkeeDocument", () => {
  const source = readFileSync(new URL("../src/document.ts", import.meta.url), "utf8");
  const body = /export interface BookkeeDocument \{([\s\S]*?)\n\}/.exec(source)?.[1] ?? "";
  const keys = [...body.matchAll(/^ {2}("?[\w$.]+"?)\??:/gm)].map((m) =>
    (m[1] as string).replaceAll('"', ""),
  );
  expect(keys.length).toBeGreaterThan(20);
  const table = Object.keys((DOCUMENT as { fields: Record<string, Spec> }).fields);
  expect(keys.filter((k) => !table.includes(k))).toEqual([]);
});

test("the base document gives every field a well-typed value", () => {
  const result = toUbl(base() as BookkeeDocument, TARGET);
  const bad = result.ok
    ? []
    : result.refusals.filter(
        (r) =>
          (r.reason === "invalid_value" || r.reason === "not_a_decimal") &&
          r.pointers.some((p) => FIELDS.some((f) => f.pointer === p)),
      );
  expect(bad).toEqual([]);
  for (const { pointer } of FIELDS) {
    // Every field is in the base: withValue throws if a parent is missing.
    expect(() => withValue(pointer, null)).not.toThrow();
  }
});

const CASES = FIELDS.flatMap(({ pointer, kind }) =>
  WRONG_FOR[kind].map((type) => ({ pointer, kind, type })),
);

test("the table has every field and wrong type", () => {
  // Update with the table: a field left out of it shows here.
  expect({ fields: FIELDS.length, cases: CASES.length }).toEqual({ fields: 248, cases: 1247 });
});

describe("a wrong-typed value is refused at its pointer", () => {
  const nullRules = new Map<string, string | undefined>();
  const nullRule = (pointer: string) => {
    if (!nullRules.has(pointer)) {
      const result = toUbl(withValue(pointer, null) as BookkeeDocument, TARGET);
      nullRules.set(pointer, result.ok ? undefined : at(result, pointer)[0]?.rule);
    }
    return nullRules.get(pointer);
  };

  test.each(CASES)("$pointer ($kind) given a $type", ({ pointer, kind, type }) => {
    const r = refused(withValue(pointer, WRONG[type]));
    const here = at(r, pointer);
    const reason = kind === "decimal" ? "not_a_decimal" : "invalid_value";
    expect(here.map((x) => x.reason)).toEqual([reason]);
    const rule = nullRule(pointer);
    expect(typeof rule).toBe("string");
    expect(here[0]?.rule).toBe(rule as string);
  });
});

describe("a schemed value with its value left out is missing at .../value", () => {
  const PLACES = [
    "/supplier/tax_id",
    "/supplier/endpoint",
    "/supplier/identifiers/0",
    "/buyer/tax_id",
    "/buyer/endpoint",
    "/buyer/identifiers/0",
    "/delivery/location/id",
    "/lines/0/barcode",
  ];
  for (const place of PLACES) {
    test(place, () => {
      const d = base();
      const keys = place.slice(1).split("/");
      let ref = d;
      for (const k of keys) ref = ref[k];
      expect(typeof ref.value).toBe("string");
      delete ref.value;
      const here = at(refused(d), `${place}/value`);
      expect(here.map((x) => x.reason)).toEqual(["missing_term"]);
    });
  }
});
