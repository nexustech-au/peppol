/**
 * The GST category rules a kept allowance or charge category, or a kept
 * price discount, can make a document fail. Each is described on the
 * published PINT A-NZ rule pages (docs.peppol.eu, Billing 1.1.3, the
 * "aligned-ibrp-*-aunz" and "ibr-sr-61" pages); where a page leaves a
 * detail open, the detail here is as observed with the validator, the same
 * at 1.1.3 and 1.1.4:
 *
 * - -01: a GST category E, G, O or Z used on a line or on any allowance or
 *   charge (the document's, a line's or a price discount's) needs exactly
 *   one GST breakdown row of that category. S is counted in any tax
 *   scheme, and needs at least one S row.
 * - -06 (allowances) and -07 (charges), at any depth, GST categories only:
 *   S has a rate above zero, E, G and Z a rate of zero, O no rate. A
 *   missing rate fails S, E, G and Z.
 * - -08: a GST row's base is its lines' nets plus the document's charges
 *   less its allowances in that category, counted in any scheme and once
 *   for each allowance or charge. Line allowances and price discounts
 *   aren't counted. E, G, O and Z are exact; S is per rate, to within 1.
 * - o-13 (allowances) and o-14 (charges): beside a GST O row, no
 *   allowance or charge at any depth has a GST category other than O.
 * - ibr-sr-61: an allowance's or charge's category, in any scheme, gives
 *   at most one exemption reason.
 *
 * `skip` leaves elements out, so the rules can be read on the written
 * document with and without the kept fragments.
 */
import { decimalKey } from "./arithmetic";
import { add, compare, type Decimal, parseDecimal, subtract, sum, ZERO } from "./decimal";
import { NS, textOf, type XmlElement, xmlTrim } from "./xml/tree";

/** The elements left out: a set, or anything else that answers for one. */
type Skip = { has(el: XmlElement): boolean };

const CODES = ["E", "G", "O", "S", "Z"] as const;
const ONE: Decimal = { units: 1n, scale: 0 };

/** The rules this module reads. */
export const CATEGORY_RULES: readonly string[] = [
  ...CODES.flatMap((x) =>
    ["01", "06", "07", "08"].map((n) => `aligned-ibrp-${x.toLowerCase()}-${n}-aunz`),
  ),
  "aligned-ibrp-o-13-aunz",
  "aligned-ibrp-o-14-aunz",
  "ibr-sr-61",
];

const normalize = (value: string) => value.replace(/[ \t\r\n]+/g, " ").trim();

/** The reads the rules make, with the elements in `skip` left out. */
function reader(skip: Skip) {
  const children = (el: XmlElement, ns: string, local: string) =>
    el.children.filter(
      (c): c is XmlElement =>
        c.kind === "element" && c.ns === ns && c.local === local && !skip.has(c),
    );
  const cac = (el: XmlElement, local: string) => children(el, NS.cac, local);
  const cbc = (el: XmlElement, local: string) => children(el, NS.cbc, local);
  const below = (el: XmlElement, local: string): XmlElement[] =>
    el.children.flatMap((c) =>
      c.kind !== "element" || skip.has(c)
        ? []
        : [...(c.ns === NS.cac && c.local === local ? [c] : []), ...below(c, local)],
    );
  const code = (category: XmlElement) => normalize(cbc(category, "ID").map(textOf).join(""));
  const gst = (category: XmlElement) =>
    cac(category, "TaxScheme").some((s) =>
      cbc(s, "ID").some((id) => normalize(textOf(id)).toUpperCase() === "GST"),
    );
  const decimal = (el: XmlElement | undefined) =>
    el === undefined ? undefined : (parseDecimal(xmlTrim(textOf(el))) ?? undefined);
  const rate = (category: XmlElement) => decimal(cbc(category, "Percent")[0]);
  const isCharge = (ac: XmlElement) => {
    const flag = cbc(ac, "ChargeIndicator").map((e) => xmlTrim(textOf(e)))[0];
    return flag === "true" || flag === "1";
  };
  const rows = (root: XmlElement) =>
    cac(root, "TaxTotal")
      .flatMap((t) => cac(t, "TaxSubtotal"))
      .flatMap((subtotal) =>
        cac(subtotal, "TaxCategory").map((category) => ({ subtotal, category })),
      );
  const lines = (root: XmlElement) => [...cac(root, "InvoiceLine"), ...cac(root, "CreditNoteLine")];
  const lineCategories = (line: XmlElement) =>
    cac(line, "Item").flatMap((i) => cac(i, "ClassifiedTaxCategory"));
  /** An item's -08 groups: its categories' codes, and codes and rates. */
  const keysOf = (categories: XmlElement[]) => {
    const keys = new Set<string>();
    for (const c of categories) {
      const x = code(c);
      keys.add(x);
      const r = rate(c);
      if (r !== undefined) keys.add(`${x} ${decimalKey(r)}`);
    }
    return keys;
  };
  /** A document allowance or charge as it counts in -08: an allowance less. */
  const signed = (ac: XmlElement) => {
    const amount = decimal(cbc(ac, "Amount")[0]);
    return amount === undefined || isCharge(ac) ? amount : subtract(ZERO, amount);
  };
  /** A GST row's -08 group and base, or undefined when -08 doesn't read it. */
  const rowCheck = ({ subtotal, category }: { subtotal: XmlElement; category: XmlElement }) => {
    const x = code(category);
    const base = decimal(cbc(subtotal, "TaxableAmount")[0]);
    if (!gst(category) || !(CODES as readonly string[]).includes(x) || base === undefined)
      return undefined;
    const at = x === "S" ? rate(category) : undefined;
    if (x === "S" && at === undefined) return undefined;
    return { x, base, key: at === undefined ? x : `${x} ${decimalKey(at)}` };
  };
  /** The rules one allowance or charge category fails (-06, -07, o-13, o-14, ibr-sr-61). */
  const categoryRules = (charge: boolean, category: XmlElement, oRow: boolean) => {
    const out: string[] = [];
    if (cbc(category, "TaxExemptionReason").length > 1) out.push("ibr-sr-61");
    if (!gst(category)) return out;
    const x = code(category);
    if (oRow && x !== "O") out.push(charge ? "aligned-ibrp-o-14-aunz" : "aligned-ibrp-o-13-aunz");
    if (!(CODES as readonly string[]).includes(x)) return out;
    const percent = rate(category);
    const ok =
      x === "O"
        ? cbc(category, "Percent").length === 0
        : percent !== undefined && compare(percent, ZERO) === (x === "S" ? 1 : 0);
    if (!ok) out.push(rule(x, charge ? "07" : "06"));
    return out;
  };
  const lineAmount = (line: XmlElement) => decimal(cbc(line, "LineExtensionAmount")[0]);
  return {
    cac,
    below,
    lineAmount,
    code,
    gst,
    isCharge,
    rows,
    lines,
    lineCategories,
    keysOf,
    signed,
    rowCheck,
    categoryRules,
  };
}

const rule = (x: string, n: string) => `aligned-ibrp-${x.toLowerCase()}-${n}-aunz`;

/** A -08 row's test: its base against the sum of its items, to within 1 for S. */
const rowOk = (x: string, base: Decimal, total: Decimal) =>
  x === "S"
    ? compare(add(base, ONE), total) >= 0 && compare(subtract(base, ONE), total) <= 0
    : compare(base, total) === 0;

/** The rules the document fails, with the elements in `skip` left out. */
export function categoryFailures(root: XmlElement, skip: Skip = new Set()): Set<string> {
  const read = reader(skip);
  const { cac, below, code, gst, isCharge, keysOf, signed, rowCheck, categoryRules } = read;
  const { lineAmount, lineCategories } = read;
  const failed = new Set<string>();
  const rows = read.rows(root);
  const lines = read.lines(root);
  const charges = below(root, "AllowanceCharge");
  const documentCharges = cac(root, "AllowanceCharge");
  const used = [
    ...lines.flatMap(lineCategories),
    ...charges.flatMap((ac) => cac(ac, "TaxCategory")),
  ];

  // -01
  for (const x of CODES) {
    const inUse = used.some((c) => code(c) === x && (x === "S" || gst(c)));
    const count = rows.filter(
      (r) => code(r.category) === x && (x === "S" || gst(r.category)),
    ).length;
    if (inUse && (x === "S" ? count === 0 : count !== 1)) failed.add(rule(x, "01"));
  }

  // -06, -07, o-13, o-14, ibr-sr-61
  const oRow = rows.some((r) => code(r.category) === "O" && gst(r.category));
  for (const ac of charges) {
    const charge = isCharge(ac);
    for (const category of cac(ac, "TaxCategory"))
      for (const r of categoryRules(charge, category, oRow)) failed.add(r);
  }

  // -08: each row's items, gathered once by category, and by category and
  // rate, rather than searched for at each row. An item counts once in a group
  // however many of its categories are in it; one with no amount leaves its
  // groups unsummed.
  let groups: Map<string, (Decimal | undefined)[]> | undefined;
  const gather = () => {
    groups = new Map();
    const into = (categories: XmlElement[], amount: () => Decimal | undefined) => {
      const keys = keysOf(categories);
      if (keys.size === 0) return;
      const value = amount();
      for (const k of keys) {
        const group = groups?.get(k);
        if (group === undefined) groups?.set(k, [value]);
        else group.push(value);
      }
    };
    for (const l of lines) into(lineCategories(l), () => lineAmount(l));
    for (const ac of documentCharges) into(cac(ac, "TaxCategory"), () => signed(ac));
  };
  const items = (key: string) => {
    if (groups === undefined) gather();
    const amounts = groups?.get(key) ?? [];
    return amounts.every((a) => a !== undefined) ? sum(amounts as Decimal[]) : undefined;
  };
  for (const row of rows) {
    const check = rowCheck(row);
    if (check === undefined) continue;
    const total = items(check.key);
    if (total === undefined) continue;
    if (!rowOk(check.x, check.base, total)) failed.add(rule(check.x, "08"));
  }
  return failed;
}

/** A tally that counts each value once for each time it's added. */
class Tally {
  readonly counts = new Map<string, number>();
  add(key: string, by: number) {
    this.counts.set(key, (this.counts.get(key) ?? 0) + by);
  }
  has(key: string) {
    return (this.counts.get(key) ?? 0) > 0;
  }
}

/**
 * The rules the document fails with all of `kept` left out but one, for each
 * one of them: as `categoryFailures(root, kept without el)` gives them, though
 * not in its order. The document without them all is read once; each one's
 * own allowance or charge is then read with and without it, and the rest of
 * the document is not read again.
 */
export function categoryFailuresLeavingIn(
  root: XmlElement,
  kept: readonly XmlElement[],
): (el: XmlElement) => Set<string> {
  const all = new Set(kept);
  const r = reader(all);
  const parents = new Map<XmlElement, XmlElement>();
  const walk = (el: XmlElement) => {
    for (const c of el.children)
      if (c.kind === "element") {
        parents.set(c, el);
        walk(c);
      }
  };
  walk(root);
  /** Inside one of `kept`, so read whether or not another of them is. */
  const hidden = (el: XmlElement) => {
    for (let at = parents.get(el); at !== undefined; at = parents.get(at))
      if (all.has(at)) return true;
    return false;
  };
  const isAc = (el: XmlElement) => el.ns === NS.cac && el.local === "AllowanceCharge";

  // The document without them all: its rows, the categories used, the
  // allowance and charge category rules failed, and each -08 group's sum.
  const rows = r.rows(root);
  const rowCount = new Map<string, number>();
  for (const x of CODES)
    rowCount.set(
      x,
      rows.filter((row) => r.code(row.category) === x && (x === "S" || r.gst(row.category))).length,
    );
  const oRow = rows.some((row) => r.code(row.category) === "O" && r.gst(row.category));
  const used = new Tally();
  const ruled = new Tally();
  /** An allowance or charge's own part: its categories, and those of any inside it. */
  const part = (ac: XmlElement, read: ReturnType<typeof reader>, sign: number) => {
    for (const a of [ac, ...read.below(ac, "AllowanceCharge")]) {
      const charge = read.isCharge(a);
      for (const category of read.cac(a, "TaxCategory")) {
        const x = read.code(category);
        if ((CODES as readonly string[]).includes(x) && (x === "S" || read.gst(category)))
          used.add(x, sign);
        for (const failed of read.categoryRules(charge, category, oRow)) ruled.add(failed, sign);
      }
    }
  };
  for (const line of r.lines(root))
    for (const c of r.lineCategories(line)) {
      const x = r.code(c);
      if ((CODES as readonly string[]).includes(x) && (x === "S" || r.gst(c))) used.add(x, 1);
    }
  for (const ac of r.below(root, "AllowanceCharge")) {
    const charge = r.isCharge(ac);
    for (const category of r.cac(ac, "TaxCategory")) {
      const x = r.code(category);
      if ((CODES as readonly string[]).includes(x) && (x === "S" || r.gst(category)))
        used.add(x, 1);
      for (const failed of r.categoryRules(charge, category, oRow)) ruled.add(failed, 1);
    }
  }
  type Group = { sum: Decimal; missing: number };
  const groups = new Map<string, Group>();
  const count = (keys: Set<string>, value: Decimal | undefined, sign: 1 | -1) => {
    for (const k of keys) {
      const g = groups.get(k) ?? { sum: ZERO, missing: 0 };
      if (value === undefined) g.missing += sign;
      else g.sum = sign === 1 ? add(g.sum, value) : subtract(g.sum, value);
      groups.set(k, g);
    }
  };
  for (const line of r.lines(root)) {
    const keys = r.keysOf(r.lineCategories(line));
    if (keys.size > 0) count(keys, r.lineAmount(line), 1);
  }
  for (const ac of r.cac(root, "AllowanceCharge")) {
    const keys = r.keysOf(r.cac(ac, "TaxCategory"));
    if (keys.size > 0) count(keys, r.signed(ac), 1);
  }
  // The rows of each group: a group fails when any of its rows does, which
  // its least and greatest bases tell.
  type Rows = { x: string; least: Decimal; most: Decimal };
  const rowsOf = new Map<string, Rows>();
  for (const row of rows) {
    const check = r.rowCheck(row);
    if (check === undefined) continue;
    const at = rowsOf.get(check.key);
    if (at === undefined)
      rowsOf.set(check.key, { x: check.x, least: check.base, most: check.base });
    else {
      if (compare(check.base, at.least) < 0) at.least = check.base;
      if (compare(check.base, at.most) > 0) at.most = check.base;
    }
  }
  const groupFails = (key: string) => {
    const at = rowsOf.get(key);
    if (at === undefined) return false;
    const g = groups.get(key);
    if (g !== undefined && g.missing > 0) return false;
    const total = g?.sum ?? ZERO;
    return !rowOk(at.x, at.least, total) || !rowOk(at.x, at.most, total);
  };
  const failing = new Tally();
  for (const key of rowsOf.keys()) if (groupFails(key)) failing.add(rowsOf.get(key)?.x ?? "", 1);

  const failures = () => {
    const out = new Set<string>();
    for (const x of CODES) {
      const n = rowCount.get(x) ?? 0;
      if (used.has(x) && (x === "S" ? n === 0 : n !== 1)) out.add(rule(x, "01"));
    }
    for (const [failed, n] of ruled.counts) if (n > 0) out.add(failed);
    for (const [x, n] of failing.counts) if (n > 0) out.add(rule(x, "08"));
    return out;
  };
  const without = failures();

  return (el) => {
    if (!all.has(el) || hidden(el)) return new Set(without);
    let ac: XmlElement | undefined = el;
    while (ac !== undefined && !isAc(ac)) ac = parents.get(ac);
    // All of them but this one, without a copy of them made for each.
    const others: Skip = { has: (x) => x !== el && all.has(x) };
    // Not in an allowance or charge: read the document again.
    if (ac === undefined) return categoryFailures(root, others);
    const read = reader(others);
    // Take the allowance or charge's part as it is without them all, and put
    // it back as it is with this one. (Neither it nor anything above it is
    // left out, but for this one itself.)
    const isDocument = parents.get(ac) === root;
    const before = ac === el ? undefined : r;
    const keysBefore =
      isDocument && before ? before.keysOf(before.cac(ac, "TaxCategory")) : new Set<string>();
    const keysAfter = isDocument ? read.keysOf(read.cac(ac, "TaxCategory")) : new Set<string>();
    const touched = [...new Set([...keysBefore, ...keysAfter])].filter((k) => rowsOf.has(k));
    const was = touched.map(groupFails);
    if (before) part(ac, before, -1);
    part(ac, read, 1);
    if (keysBefore.size > 0) count(keysBefore, (before as typeof r).signed(ac), -1);
    if (keysAfter.size > 0) count(keysAfter, read.signed(ac), 1);
    touched.forEach((k, i) => {
      const now = groupFails(k);
      if (now !== was[i]) failing.add(rowsOf.get(k)?.x ?? "", now ? 1 : -1);
    });
    const out = failures();
    // And back again.
    touched.forEach((k, i) => {
      const now = groupFails(k);
      if (now !== was[i]) failing.add(rowsOf.get(k)?.x ?? "", now ? -1 : 1);
    });
    if (keysAfter.size > 0) count(keysAfter, read.signed(ac), -1);
    if (keysBefore.size > 0) count(keysBefore, (before as typeof r).signed(ac), 1);
    part(ac, read, -1);
    if (before) part(ac, before, 1);
    return out;
  };
}
