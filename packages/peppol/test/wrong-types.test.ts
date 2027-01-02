/**
 * A wrong-typed value in any field is refused at its pointer, under its rule.
 *
 * For every field of the document (each list at its first entry, an
 * allowance and a charge both) and every value outside its type (null, a
 * number, a boolean, a string, a list, an object, each where it is wrong),
 * toUbl refuses the document with a refusal at exactly that pointer:
 * invalid_value under the field's business term (or group, or "type" for a
 * field with none), or not_a_decimal under "decimal" for a figure. The table
 * below gives each field's rule.
 *
 * A schemed value ({ scheme, value }) with its value left out is refused as
 * missing at `.../value`, under its rule, at each place the document gives one.
 *
 * The table mirrors src/to-ubl.ts's DOCUMENT_SHAPE: a guard walks both and
 * fails when a field, at any depth, is in one and not the other.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { BookkeeDocument } from "../src/document";
import {
  DOCUMENT_SHAPE,
  type Field,
  type Refusal,
  type RefusalEntry,
  type ToUblOptions,
  toUbl,
} from "../src/to-ubl";
import { VECTORS } from "./helpers";

const TARGET: ToUblOptions = { target: "pint-aunz@1.1.4" };

// biome-ignore lint/suspicious/noExplicitAny: documents are edited freely here.
type Doc = any;

// --- The document's fields ---------------------------------------------------------
// Each field's type and the rule a wrong-typed value there is refused under,
// and for a list, the entries tested (its first, or an allowance and a
// charge). Removed keys (any value refused) and `any` fields (never checked)
// are listed so the guard below sees them, but aren't fed wrong types.
type Spec =
  | { type: "string" | "decimal" | "boolean"; rule: string }
  | { type: "removed" | "any" }
  | { oneOf: readonly string[]; rule: string }
  | { list: readonly Spec[]; rule: string }
  | { fields: Readonly<Record<string, Spec>>; rule: string };
type Fields = Record<string, Spec>;

const S = (rule: string): Spec => ({ type: "string", rule });
const B = (rule: string): Spec => ({ type: "boolean", rule });
/** A figure: any wrong type is not_a_decimal, under the rule "decimal". */
const D: Spec = { type: "decimal", rule: "decimal" };
const R: Spec = { type: "removed" };
const A: Spec = { type: "any" };
const obj = (rule: string, fields: Fields): Spec => ({ fields, rule });
const list = (rule: string, ...entries: Spec[]): Spec => ({ list: entries, rule });
const oneOf = (rule: string, ...options: string[]): Spec => ({ oneOf: options, rule });

const schemed = (rule: string) => obj(rule, { scheme: S(rule), value: S(rule) });
const period = (group: string, start: string, end: string) =>
  obj(group, { start: S(start), end: S(end) });
const address = (group: string, [line, city, region, post, country]: readonly string[]): Spec =>
  obj(group, {
    lines: list(line as string, S(line as string)),
    locality: S(city as string),
    region: S(region as string),
    postcode: S(post as string),
    country: S(country as string),
  });
const party = (
  group: string,
  [name, taxId, ids, endpoint, trading]: readonly string[],
  addr: Spec,
  [contact, contactName, phone, email]: readonly string[],
) =>
  obj(group, {
    name: S(name as string),
    trading_name: S(trading as string),
    tax_id: schemed(taxId as string),
    identifiers: list(
      ids as string,
      obj(ids as string, {
        scheme: S(ids as string),
        value: S(ids as string),
        legal: B(ids as string),
      }),
    ),
    endpoint: schemed(endpoint as string),
    address: addr,
    contact: obj(contact as string, {
      name: S(contactName as string),
      phone: S(phone as string),
      email: S(email as string),
    }),
  });
const itemTax = (rule: string) =>
  obj(rule, { code: S(rule), amount: D, category: R, rate: R, percent: R });
const bookkeeping = obj("type", {
  account: S("type"),
  project: S("type"),
  cost_centre: S("type"),
  tracking: list("type", obj("type", { category: S("type"), option: S("type") })),
});
const lineAc = (group: string, reason: string, code: string): Fields => ({
  kind: oneOf(group, "allowance", "charge"),
  reason: S(reason),
  reason_code: S(code),
  amount: D,
  base: D,
  percent: D,
});
const documentAc = (reason: string, code: string, tax: string) =>
  obj("ibg-20", {
    ...lineAc("ibg-20", reason, code),
    tax: itemTax(tax),
    total: D,
    bookkeeping,
  });

const DOCUMENT: Spec = obj("type", {
  bookkee: S("bookkee"),
  id: S("bookkee"),
  type: oneOf("ibt-003", "invoice", "credit_note", "debit_note", "other"),
  type_code: S("ibt-003"),
  currency: S("ibt-005"),
  tax_currency: obj("ibt-006", { code: S("ibt-006"), amount: D }),
  number: S("ibt-001"),
  issue_date: S("ibt-002"),
  due_date: S("ibt-009"),
  period: obj("ibg-14", { start: S("ibt-073"), end: S("ibt-074"), tax_point_code: S("ibt-008") }),
  supplier: party(
    "ibg-04",
    ["ibt-027", "ibt-031", "ibt-029", "ibt-034", "ibt-028"],
    address("ibg-05", ["ibt-035", "ibt-037", "ibt-039", "ibt-038", "ibt-040"]),
    ["ibg-06", "ibt-041", "ibt-042", "ibt-043"],
  ),
  buyer: party(
    "ibg-07",
    ["ibt-044", "ibt-048", "ibt-046", "ibt-049", "ibt-045"],
    address("ibg-08", ["ibt-050", "ibt-052", "ibt-054", "ibt-053", "ibt-055"]),
    ["ibg-09", "ibt-056", "ibt-057", "ibt-058"],
  ),
  references: obj("type", {
    purchase_order: S("ibt-013"),
    sales_order: S("ibt-014"),
    buyer_reference: S("ibt-010"),
    contract: S("ibt-012"),
    project: S("ibt-011"),
    despatch: S("ibt-016"),
    receipt: S("ibt-015"),
    tender: S("ibt-017"),
    customer_account: S("ibt-046"),
    others: list("type", obj("type", {})),
  }),
  delivery: obj("ibg-13", {
    date: S("ibt-072"),
    location: obj("ibg-13", {
      id: schemed("ibt-071"),
      address: address("ibg-15", ["ibt-075", "ibt-077", "ibt-079", "ibt-078", "ibt-080"]),
    }),
    party_name: S("ibt-070"),
  }),
  lines: list(
    "ibg-25",
    obj("ibg-25", {
      id: S("ibt-126"),
      ext: obj("type", {}),
      name: S("ibt-153"),
      description: S("ibt-154"),
      sku: S("ibt-155"),
      buyer_item_id: S("ibt-156"),
      barcode: schemed("ibt-157"),
      origin_country: S("ibt-159"),
      order_line_ref: S("ibt-132"),
      quantity: D,
      unit: S("ibt-130"),
      unit_code: S("ibt-130"),
      unit_price: D,
      base_quantity: obj("ibg-30", { value: D, unit: S("ibt-150"), unit_code: S("ibt-150") }),
      base_unit_code: R,
      // An allowance at 0, a charge at 1: each kind has its own terms.
      allowances_charges: list(
        "ibg-27",
        obj("ibg-27", lineAc("ibg-27", "ibt-139", "ibt-140")),
        obj("ibg-27", lineAc("ibg-27", "ibt-144", "ibt-145")),
      ),
      tax: itemTax("ibt-151"),
      net: D,
      total: D,
      period: period("ibg-26", "ibt-134", "ibt-135"),
      bookkeeping,
      item: R,
    }),
  ),
  // A wrong-typed tax code is refused under its term (ibt-095, ibt-102): a
  // missing or blank one under the PINT rule (032, 037).
  allowances_charges: list(
    "ibg-20",
    documentAc("ibt-097", "ibt-098", "ibt-095"),
    documentAc("ibt-104", "ibt-105", "ibt-102"),
  ),
  tax_codes: list(
    "tax_codes",
    obj("tax_codes", {
      id: S("tax_codes"),
      name: S("tax_codes"),
      category: oneOf("tax_codes", "GST", "other"),
      rate: oneOf("tax_codes", "standard", "free", "input_taxed", "export", "out_of_scope"),
      percent: D,
      pint_category: S("tax_codes"),
    }),
  ),
  taxes: list(
    "ibg-23",
    obj("ibg-23", { code: S("ibt-118"), base: D, amount: D, category: R, rate: R, percent: R }),
  ),
  totals: obj("ibg-22", {
    lines: D,
    allowances: D,
    charges: D,
    net: D,
    tax: D,
    rounding: D,
    total: D,
    paid: D,
    due: D,
    prices_include_tax: R,
  }),
  payment: obj("ibg-16", {
    terms: S("ibt-020"),
    reference: S("ibt-083"),
    // An account at 0, BPAY at 1, a wallet at 2.
    means: list(
      "ibg-16",
      obj("ibg-16", {
        code: S("ibt-081"),
        text: S("ibt-082"),
        account: obj("ibg-17", {
          scheme: S("ibt-084"),
          branch: S("ibt-086"),
          id: S("ibt-084"),
          name: S("ibt-085"),
        }),
      }),
      obj("ibg-16", {
        code: S("ibt-081"),
        bpay: obj("ibg-16", { biller_code: S("ibt-084"), crn: S("ibt-083") }),
      }),
      obj("ibg-16", {
        wallet: obj("ibg-16", {
          network: S("ibt-082"),
          chain_id: S("ibt-082"),
          token: S("ibt-082"),
          token_contract: S("ibt-082"),
          address: S("ibt-084"),
          memo: S("ibt-083"),
        }),
      }),
    ),
  }),
  preceding: list(
    "ibg-03",
    obj("ibg-03", { number: S("ibt-025"), issue_date: S("ibt-026"), id: S("ibt-025") }),
  ),
  notes: list("ibt-022", S("ibt-022")),
  attachments: list(
    "ibg-24",
    obj("ibg-24", {
      role: S("ibg-24"),
      media_type: S("ibg-24"),
      sha256: S("ibg-24"),
      name: S("ibg-24"),
      render_layout: S("ibg-24"),
    }),
  ),
  narration: S("type"),
  bookkeeping: R,
  evidence: A,
  ext: obj("type", {
    "org.peppol": obj("type", {
      customizationId: S("ibt-024"),
      profileId: S("ibt-023"),
      typeCode: R,
      selfBilling: B("ibt-003"),
      unmapped: list("type", obj("type", { path: S("type"), xml: S("type") })),
    }),
  }),
});

type Kind = "string" | "decimal" | "boolean" | "oneOf" | "list" | "object";
interface FieldCase {
  pointer: string;
  kind: Kind;
  rule: string;
}

/** Every field below the root, each list entry by its index. */
function fieldsOf(spec: Spec, pointer: string, out: FieldCase[]): FieldCase[] {
  if ("type" in spec && (spec.type === "removed" || spec.type === "any")) return out;
  if (pointer !== "") {
    const kind: Kind =
      "type" in spec
        ? (spec.type as Kind)
        : "oneOf" in spec
          ? "oneOf"
          : "list" in spec
            ? "list"
            : "object";
    out.push({ pointer, kind, rule: (spec as { rule: string }).rule });
  }
  if ("list" in spec)
    spec.list.forEach((e, i) => {
      fieldsOf(e, `${pointer}/${i}`, out);
    });
  else if ("fields" in spec)
    for (const [k, s] of Object.entries(spec.fields)) fieldsOf(s, `${pointer}/${k}`, out);
  return out;
}
const FIELDS = fieldsOf(DOCUMENT, "", []);

// --- The guard: the table against src's DOCUMENT_SHAPE ----------------------------
// Each path (a list's entries as `*`, every entry's fields merged) and its
// type, so a field added, removed or retyped at any depth shows.
function specPaths(spec: Spec, path: string, out: Map<string, string>): Map<string, string> {
  if ("type" in spec) out.set(path, spec.type);
  else if ("oneOf" in spec) out.set(path, `oneOf:${spec.oneOf.join("|")}`);
  else if ("list" in spec) {
    out.set(path, "list");
    for (const e of spec.list) specPaths(e, `${path}/*`, out);
  } else {
    out.set(path, "object");
    for (const [k, s] of Object.entries(spec.fields)) specPaths(s, `${path}/${k}`, out);
  }
  return out;
}
function shapePaths(field: Field, path: string, out: Map<string, string>): Map<string, string> {
  const { shape } = field;
  if (typeof shape === "string") out.set(path, shape);
  else if ("oneOf" in shape) out.set(path, `oneOf:${shape.oneOf.join("|")}`);
  else if ("list" in shape) {
    out.set(path, "list");
    // An entry's shape by its kind: an allowance's and a charge's both.
    const entries =
      typeof shape.list === "function"
        ? [shape.list({ kind: "allowance" }), shape.list({ kind: "charge" })]
        : [shape.list];
    for (const e of entries) shapePaths(e, `${path}/*`, out);
  } else {
    out.set(path, "object");
    for (const [k, f] of Object.entries(shape.fields)) shapePaths(f, `${path}/${k}`, out);
  }
  return out;
}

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
  d.id = "019400a0-0000-7000-8000-000000000000";
  d.period = { start: "2026-11-01", end: "2026-11-30" };
  d.tax_currency = { code: "USD", amount: "1.00" };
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
    base_quantity: { value: "1", unit: "each", unit_code: "EA" },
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

test("the table has every field of src's DOCUMENT_SHAPE, at every depth, and no other", () => {
  const table = specPaths(DOCUMENT, "", new Map());
  const src = shapePaths(DOCUMENT_SHAPE, "", new Map());
  expect(src.size).toBeGreaterThan(200);
  const differ = (a: Map<string, string>, b: Map<string, string>) =>
    [...a].filter(([p, t]) => b.get(p) !== t).map(([p, t]) => `${p} ${t}`);
  expect({ onlyInSrc: differ(src, table), onlyInTable: differ(table, src) }).toEqual({
    onlyInSrc: [],
    onlyInTable: [],
  });
});

test("src's DOCUMENT_SHAPE has every top-level key of BookkeeDocument", () => {
  const source = readFileSync(new URL("../src/document.ts", import.meta.url), "utf8");
  const body = /export interface BookkeeDocument \{([\s\S]*?)\n\}/.exec(source)?.[1] ?? "";
  const keys = [...body.matchAll(/^ {2}("?[\w$.]+"?)\??:/gm)].map((m) =>
    (m[1] as string).replaceAll('"', ""),
  );
  expect(keys.length).toBeGreaterThan(20);
  const shape = DOCUMENT_SHAPE.shape as { fields: Record<string, Field> };
  expect(keys.filter((k) => !(k in shape.fields))).toEqual([]);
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

const CASES = FIELDS.flatMap(({ pointer, kind, rule }) =>
  WRONG_FOR[kind].map((type) => ({ pointer, kind, rule, type })),
);

test("the table has every field and wrong type", () => {
  // Update with the table: a field left out of it shows here.
  expect({ fields: FIELDS.length, cases: CASES.length }).toEqual({ fields: 254, cases: 1277 });
});

describe("a wrong-typed value is refused at its pointer, under its rule", () => {
  test.each(CASES)("$pointer ($kind) given a $type: $rule", ({ pointer, kind, rule, type }) => {
    const r = refused(withValue(pointer, WRONG[type]));
    const here = at(r, pointer);
    const reason = kind === "decimal" ? "not_a_decimal" : "invalid_value";
    expect(here.map((x) => [x.rule, x.reason])).toEqual([[rule, reason]]);
  });
});

describe("a schemed value with its value left out is missing at .../value", () => {
  // Each place, its rule, and the term its message names. An electronic
  // address with no value is no address: ibr-080, ibr-081 fire.
  const PLACES: [string, string, string][] = [
    ["/supplier/tax_id", "ibt-031", "ibt-031"],
    ["/supplier/endpoint", "ibr-081", "ibt-034"],
    ["/supplier/identifiers/0", "ibt-029", "ibt-029"],
    ["/buyer/tax_id", "ibt-048", "ibt-048"],
    ["/buyer/endpoint", "ibr-080", "ibt-049"],
    ["/buyer/identifiers/0", "ibt-046", "ibt-046"],
    ["/delivery/location/id", "ibt-071", "ibt-071"],
    ["/lines/0/barcode", "ibt-157", "ibt-157"],
  ];
  for (const [place, rule, term] of PLACES) {
    test(`${place}: ${rule}`, () => {
      const d = base();
      const keys = place.slice(1).split("/");
      let ref = d;
      for (const k of keys) ref = ref[k];
      expect(typeof ref.value).toBe("string");
      delete ref.value;
      const here = at(refused(d), `${place}/value`);
      expect(here.map((x) => [x.rule, x.reason])).toEqual([[rule, "missing_term"]]);
      expect(here[0]?.message).toBe(
        `The value at ${place}/value, which the document types require, (${term}) is missing and can't be derived`,
      );
    });
  }
});
