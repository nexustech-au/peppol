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
import { add, compare, type Decimal, parseDecimal, subtract, sum, ZERO } from "./decimal";
import { NS, textOf, type XmlElement, xmlTrim } from "./xml/tree";

type Skip = ReadonlySet<XmlElement>;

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

/** The rules the document fails, with the elements in `skip` left out. */
export function categoryFailures(root: XmlElement, skip: Skip = new Set()): Set<string> {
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
  const rule = (x: string, n: string) => `aligned-ibrp-${x.toLowerCase()}-${n}-aunz`;

  const failed = new Set<string>();
  const rows = cac(root, "TaxTotal")
    .flatMap((t) => cac(t, "TaxSubtotal"))
    .flatMap((subtotal) =>
      cac(subtotal, "TaxCategory").map((category) => ({ subtotal, category })),
    );
  const lines = [...cac(root, "InvoiceLine"), ...cac(root, "CreditNoteLine")];
  const lineCategories = (line: XmlElement) =>
    cac(line, "Item").flatMap((i) => cac(i, "ClassifiedTaxCategory"));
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
    for (const category of cac(ac, "TaxCategory")) {
      if (cbc(category, "TaxExemptionReason").length > 1) failed.add("ibr-sr-61");
      if (!gst(category)) continue;
      const x = code(category);
      if (oRow && x !== "O")
        failed.add(charge ? "aligned-ibrp-o-14-aunz" : "aligned-ibrp-o-13-aunz");
      if (!(CODES as readonly string[]).includes(x)) continue;
      const percent = rate(category);
      const ok =
        x === "O"
          ? cbc(category, "Percent").length === 0
          : percent !== undefined && compare(percent, ZERO) === (x === "S" ? 1 : 0);
      if (!ok) failed.add(rule(x, charge ? "07" : "06"));
    }
  }

  // -08
  const inCategory = (categories: XmlElement[], x: string, at?: Decimal) =>
    categories.some(
      (c) =>
        code(c) === x &&
        (at === undefined || (rate(c) !== undefined && compare(rate(c) as Decimal, at) === 0)),
    );
  const items = (x: string, at?: Decimal) => {
    const amounts = [
      ...lines
        .filter((l) => inCategory(lineCategories(l), x, at))
        .map((l) => decimal(cbc(l, "LineExtensionAmount")[0])),
      ...documentCharges
        .filter((ac) => inCategory(cac(ac, "TaxCategory"), x, at))
        .map((ac) => {
          const amount = decimal(cbc(ac, "Amount")[0]);
          return amount === undefined || isCharge(ac) ? amount : subtract(ZERO, amount);
        }),
    ];
    return amounts.every((a) => a !== undefined) ? sum(amounts as Decimal[]) : undefined;
  };
  for (const { subtotal, category } of rows) {
    const x = code(category);
    const base = decimal(cbc(subtotal, "TaxableAmount")[0]);
    if (!gst(category) || !(CODES as readonly string[]).includes(x) || base === undefined) continue;
    const at = x === "S" ? rate(category) : undefined;
    if (x === "S" && at === undefined) continue;
    const total = items(x, at);
    if (total === undefined) continue;
    const ok =
      x === "S"
        ? compare(add(base, ONE), total) >= 0 && compare(subtract(base, ONE), total) <= 0
        : compare(base, total) === 0;
    if (!ok) failed.add(rule(x, "08"));
  }
  return failed;
}
