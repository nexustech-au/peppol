# @nexustech/au-einvoice

PINT A-NZ (Peppol) e-invoices and credit notes for Australia and New Zealand. It turns Bookkee JSON into UBL 2.1 XML, and UBL back into Bookkee JSON.

- **`toUbl`**: writes UBL from a Bookkee document. It is strict. It refuses a document it can't write correctly, and says why.
- **`toJson`**: reads any PINT A-NZ invoice or credit note. It is tolerant. It keeps what it can't map, so nothing is lost.
- **A report every time**: what was mapped, what was derived and why, and warnings. Each derived term names its business term (ibt) and JSON Pointer.
- **Path map**: each UBL element `toUbl` writes, mapped to the JSON Pointer it came from. Use it to show a validator's errors on your own fields.
- **Code lists**: document types, tax categories, currencies, electronic address schemes, payment means, allowance and charge reasons, and units. Each names its source and version.
- **Participant ids**: build and check `0151:<ABN>` and `0088:<NZBN>` ids, with the check digits from [`@nexustech/au-business`](https://www.npmjs.com/package/@nexustech/au-business).
- **Safe XML**: no DTDs, no external entities, and limits on size and depth.
- **Exact amounts**: amounts are decimal strings. Sums are exact. Nothing is rounded to make a document pass.
- **Pure**: no I/O, no clock, no network. The same input gives the same output.
- **Runs anywhere**: Node 20+, Bun, browsers and Cloudflare Workers.

It does not validate. To validate, run the UBL through the Rust crate [`nexustech-peppol`](../../crates/nexustech-peppol).

## Install

```sh
bun add @nexustech/au-einvoice
# or
npm install @nexustech/au-einvoice
```

It's ESM only. Its one dependency is `@nexustech/au-business`.

## Write UBL: toUbl

```ts
import { type BookkeeDocument, toUbl } from "@nexustech/au-einvoice";

const invoice: BookkeeDocument = {
  type: "invoice",
  number: "INV-1004",
  issue_date: "2026-11-28",
  due_date: "2026-12-28",
  currency: "AUD",
  supplier: {
    name: "Harbour Office Supplies Pty Ltd",
    tax_id: { scheme: "AU:ABN", value: "51824753556" },
    address: {
      lines: ["12 Wharf St"],
      locality: "Pyrmont",
      region: "NSW",
      postcode: "2009",
      country: "AU",
    },
  },
  buyer: {
    name: "Example Cafe Pty Ltd",
    tax_id: { scheme: "AU:ABN", value: "99000000032" },
    address: { country: "AU" },
  },
  references: { purchase_order: "PO-7781" },
  lines: [
    {
      description: "Printer toner",
      quantity: "2",
      unit: "each",
      unit_price: "89.95",
      net: "179.90",
      tax: { category: "GST", rate: "standard", percent: "10" },
    },
  ],
  taxes: [{ category: "GST", rate: "standard", percent: "10", base: "179.90", amount: "17.99" }],
  totals: { lines: "179.90", net: "179.90", tax: "17.99", total: "197.89", due: "197.89" },
};

const result = toUbl(invoice, { conversionDate: "2026-12-18" });
result.ok; // true
if (result.ok) {
  result.report.target; // "pint-aunz@1.1.3"
  result.xml.includes('<cbc:EndpointID schemeID="0151">51824753556</cbc:EndpointID>'); // true
}
```

Options:

| Option           | Does                                                                                                                                    |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `target`         | `"pint-aunz@1.1.3"` or `"pint-aunz@1.1.4"`.                                                                                             |
| `conversionDate` | The day of the conversion, `YYYY-MM-DD`. With no `target`, the version mandatory that day is used. `toUbl` reads no clock, so give one. |
| `ownAbn`         | Your own ABN. It becomes the buyer's electronic address when the document has no buyer ABN.                                             |
| `ownName`        | Your registered business name. It becomes the buyer name when the document prints none.                                                 |
| `id`             | Bookkee's id for the document: the invoice number when none is printed. Default: the document's `id`, else `n/a`.                       |
| `validationOnly` | See [Validation-only mode](#validation-only-mode).                                                                                      |

`toUbl` throws a `TypeError` if you give neither `target` nor `conversionDate`.

### What it derives

`toUbl` fills in only the terms PINT requires and the document can't hold. Each one is in `report.derived`, with the reason.

```ts
if (result.ok) {
  result.report.derived.map((d) => d.ibt);
  // ["ibt-034", "ibt-049", "ibt-030", "ibt-047", "ibt-126", "ibt-130", "ibt-153"]
}
```

| Term                                  | Derived from                                                                                                        |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Seller address (ibt-034)              | The supplier's ABN (`0151`), else its NZBN (`0088`).                                                                |
| Buyer address (ibt-049)               | The buyer's ABN, else `ownAbn`.                                                                                     |
| Legal ids (ibt-030, ibt-047)          | The party's ABN, else its NZBN, else (for the buyer) `ownAbn`. PINT A-NZ requires them.                             |
| Seller GST id (ibt-031)               | The ABN's 11 digits plus any 3-digit `AU:GST_BRANCH`. Left out when all is `O`, unless it's the only seller id.     |
| Countries (ibt-040, ibt-055)          | The ABN (AU) or NZBN (NZ) the party is keyed by, over a printed country, with a `W_COUNTRY` warning if they differ. |
| Buyer name (ibt-044)                  | The `ownName` option.                                                                                               |
| Buyer reference (ibt-010)             | `"n/a"` when there is neither a buyer reference nor a purchase order. `toJson` reads `"n/a"` as absent.             |
| Payment terms (ibt-020)               | `"n/a"` on an invoice with an amount due and no due date or terms.                                                  |
| Payment means code (ibt-081)          | `30` (credit transfer) for an account with an id and no code.                                                       |
| Note (ibt-022)                        | Several notes, joined with a blank line.                                                                            |
| Line id (ibt-126)                     | The line's position.                                                                                                |
| Unit code (ibt-130)                   | The printed unit ("Hrs" is `HUR`), else `EA`.                                                                       |
| Item name (ibt-153)                   | The line description.                                                                                               |
| Quantity and price (ibt-129, ibt-146) | A line with only an amount is 1 (or -1) at that amount. A price is the net over the quantity.                       |
| Base quantity unit (ibt-150)          | The line's unit code.                                                                                               |
| Tax breakdown (ibg-23)                | One row per category and rate from the line nets, when the document has none.                                       |
| Sum of lines (ibt-106)                | The line nets.                                                                                                      |
| Tax total (ibt-110)                   | The tax breakdown.                                                                                                  |
| Amount due (ibt-115)                  | Total less paid, plus rounding.                                                                                     |
| GST-exclusive amounts                 | With `totals.prices_include_tax`, each line net and price, worked out at the line's rate. See below.                |

A derived breakdown's rows are each a taxable amount × rate, rounded half-up. With a printed GST over two or more rates, the rows may differ from it only by rounding: at most a cent a rate, each cent going to a row whose amount rounded the other way (the nearest first, then the larger taxable amount), never taking a row's GST to the other sign. A GST further off has no split the figures set, and the library doesn't guess one: it is refused as `ibg-23` with `gst_split_unknown` at `/totals/tax`, asking for the breakdown rows. GST-inclusive documents follow the same rule with their shares (below).

A derived price takes the fewest decimals, from 2 to 6, for which quantity × price is within 0.02 of the net. A negative price becomes a positive price on a negative quantity.

#### Prices for a base quantity

A price can be for more than one unit: 12.00 per 100 screws. Give the line a `base_quantity` (ibt-149), and optionally its `base_unit_code` (ibt-150), which must be the line's `unit_code`:

```ts
const line = {
  description: "Timber screws",
  quantity: "250",
  unit_code: "EA",
  unit_price: "12.00",
  base_quantity: "100",
  net: "30.00",
  tax: { category: "GST", rate: "standard", percent: "10" },
};
```

`toUbl` writes it as `cac:Price/cbc:BaseQuantity`, and `toJson` reads it back. The line net is then quantity × price ÷ base quantity (here 250 × 12.00 ÷ 100 = 30.00), and a derived price is the net × the base quantity ÷ the quantity. No base quantity means 1. A base quantity of zero or below is refused (ibr-087), as is a base quantity unit that isn't the line's unit (ibr-088). A base quantity needs a quantity.

#### GST-inclusive invoices

With `totals.prices_include_tax`, each line net is the GST-exclusive amount, rounded half-up. `toUbl` writes the printed GST-exclusive total (ibt-109), GST (ibt-110) and total (ibt-112) as given and tests them; it never changes them to fit each other. A missing figure is derived and listed in `report.derived`. With no total printed, it is the sum of the GST-inclusive line amounts, less allowances and plus charges, even when a net and GST are printed (never net + GST); a document allowance or charge amount excludes GST, so it is added at its rate's GST-inclusive value. A printed amount due is then never rewritten: one that isn't that total less paid plus rounding is refused (`ibr-co-16`). With no GST printed, it is the sum of the printed breakdown rows, else the total less a printed net, else G × r / (1 + r) for each GST rate r (1/11 at 10%, 3/23 at 15%), carried to 5 places and rounded half away from zero to the cent, where G is the GST-inclusive value of the items at that rate. With no net printed, it is the total less the GST. With more than one rate and no breakdown printed, each row is its rate's G × r / (1 + r) so rounded, and the GST total may differ from the sum of those shares only by rounding: at most a cent a rate. Each cent goes to a rate whose share rounded the other way (the nearest first, then the largest G), and never takes a rate's GST to the other sign from its lines. A GST further from the shares has no split the figures set, and guessing one isn't the library's to do: the document is refused as `ibg-23` with `gst_split_unknown`, at the figures the GST came from (`/totals/tax`, or `/totals/net` and the total, or `/lines` when the total wasn't printed). The message asks for the breakdown rows; printed, they are written as given under their own rules, including rows of the other sign. Net + GST must equal the total exactly (`ibr-co-15`), and the breakdown rows must sum to the GST exactly (`ibr-co-14`). A given GST is expected within 0.02 of G × r / (1 + r): the GST total against the sum over the rates, and with more than one rate each printed row against its own. A given GST that differs from that share rounded to the cent is written as given with a `gst_share_differs` warning giving both figures, which says when it is more than the 0.02 expected, so the caller can check its rounding. It is refused only where PINT A-NZ fails it: a row's GST more than 1.00 from its taxable amount × rate (`aligned-ibrp-051-aunz`), or a row's taxable amount more than 1.00 from its line nets (`aligned-ibrp-s-08-aunz`). The library's own derived rows are not tested. The GST-inclusive lines, less allowances and plus charges at their GST-inclusive value, must equal a printed total exactly; otherwise the document is refused (`ibr-co-13`), naming both figures. When allowances or charges grossed up at their rate leave that sum short of a whole cent, the total may be the sum rounded down or up to the cent. There is no further room, however many there are. The GST-exclusive line nets, never printed on such a document, are derived to meet the net, so they only absorb the GST's distance from its share. They are moved a cent at a time over the taxed lines, in order of rounding remainder. When a cent a line isn't enough, or would take a net past its GST-inclusive amount where another rate's lines could take it, they are spread within each rate, in proportion to the exact nets, to a target for the rate: its printed row base (less its charges, plus its allowances) when the rows meet the net, else its exact nets rounded plus its part of the leftover cents. The leftover is split in proportion to G, with no rate's nets moved more than 1.00 from their exact sum or, with a printed row, more than PINT's 1.00 from its base (`aligned-ibrp-s-08-aunz`); the excess goes to the rates with room, the largest G first. A line at one rate is never moved to meet another's row. When a rate's nets end more than 0.02 from their exact sum, however they were moved, a `line_nets_spread` warning gives both figures. A net is never taken past zero or to a different sign. A line whose GST-inclusive amount isn't zero is 0.00 only when no other line at that rate can give it the cent, however many such lines there are. Otherwise the document is refused (`ibr-co-13`), naming the GST-inclusive line sum, the net and the gap: when a rate's nets would move more than PINT's 1.00, or a net of a cent or more would reach zero. Lines with no GST keep their nets, and when they alone can't meet the net it is also refused. With one rate, the row's GST is the given GST; when that is more than PINT's 1.00 from the row's taxable amount × rate, the given GST is refused (`aligned-ibrp-051-aunz`) at the figures it came from: `/totals/tax`, or `/totals/net` and `/totals/total` when no GST is printed. When the nets can't meet the net, the row is tested as it would be written, its taxable amount the net's, so 051 is named only when it fires on those figures. A row that isn't in the input is never the one refused, and a refusal of `ibr-co-13`, `ibr-co-15` or `ibr-co-16` points at the printed figures, a total that wasn't printed replaced by those it was derived from. No rounding amount (ibt-114) is ever derived; a printed one (cash rounding) is kept.

#### Payment means

A means with an account and no code is written as a credit transfer (`30`). A credit transfer, code `30` or `58` given or derived, needs the account `id` (ibt-084): without one, `toUbl` refuses with `missing_term`. The rule is `aligned-ibrp-018` when the code is given and the id is missing or empty, `aligned-ibrp-016` when it is blank (spaces only), else `ibt-084`. A `BPAY` entry (`{ code: "BPAY", bpay: { biller_code, crn } }`) is written as [A-NZ Peppol Guidance Note 02](https://github.com/A-NZ-PEPPOL/Guidance-documents/blob/master/GuidanceNote02_Payment_Means_Code.md) shows: code `30`, the CRN as the payment id, the biller code as the account and `BPAY` as the branch. An empty or blank biller code (ibt-084) is refused with `missing_term` and rule `aligned-ibrp-016`. PINT does not require the CRN (ibt-083): a missing or blank one is left out, with no payment id. `toJson` reads that shape back as a `BPAY` entry. A means with no code, account or BPAY details is left out with a `W_NOT_WRITTEN` warning.

#### Payments and carried balances

When no paid amount is printed, evidence `label_only` on `/totals/paid` says why the amount due differs from the total. With `label: "payment"` (a deposit or "less payment" line), the paid amount (ibt-113) is the total less the amount due. With `label: "balance_carried"` (a previous balance or arrears), or a payment that would be below zero or above the total, or no label and an amount due above the total, the amount due written is the invoice's own total, the printed amount due is kept as a note, and the warning `balance_carried` is raised. With no label and an amount due of exactly 0.00 on a non-zero total, the document is a paid receipt: the paid amount is the total (plus any rounding), and the warning `paid_receipt_inferred` is raised. With no label, any other amount due below the total is the supplier's own arithmetic and fails ibr-co-16.

### Minimal invoices

Some valid tax invoices are very light: a long description of the work, one price and an ABN. `toUbl` completes them so the validator can run, and records every value it made in `report.derived`.

- **Totals**: from any two of the GST-exclusive total, the GST and the total, the third is worked out exactly.
- **"Total includes GST"**: the statement is evidence on `/totals/tax` with `status: "label_only"`, `ext["dev.bookkee"].label: "includes_gst"` and the printed words in `source_text` (`hasIncludesGstStatement` reads it). When the invoice makes it and prints no GST amount, a supplier with a valid ABN has all its lines taxable at 10%, GST-inclusive, and GST is 1/11 of the total, rounded to the cent with halves up (as `@nexustech/au-tax` `fromInclusive`). The warning `gst_derived_inclusive` says so. A supplier with no ABN gets category `O`: with no ABN there is no tax invoice and no GST credit. Mixed lines (some GST-free or exempt) are refused with `gst_split_unknown`; the other lines are never defaulted to `S`. Without the statement, a total alone is refused.
- **No GST on the page**: evidence `not_found` on `/totals/tax` (looked, not on the document) and no GST total: every line without a category is `O`, GST is 0.00 and the net is the total. With no evidence at all, an absent GST total is unknown, and a total alone is refused (`totals_incomplete`).
- **A GST label with no amount**: `label_only` on `/totals/tax` without the `includes_gst` label is refused (`gst_amount_unread`), and with that reason alone: no `totals_incomplete` or line category refusal for the same missing GST.
- **Categories**: a line with no GST category gets `S` when the GST is the standard rate of the GST-exclusive total (within a cent), or `O` when GST is printed as zero with no rate. The standard rate is the one rate printed on the invoice. If none is printed, it is 10% for an Australian supplier (a valid ABN) or 15% for a New Zealand one (a valid NZBN, or NZ printed as its country). Anything else is refused (`gst_split_unknown`). A derived category is in `report.derived` (ibt-151), so a check that a GST-registered supplier showed no GST still sees that no category was printed.
- **No lines**: one line holds the GST-exclusive total: quantity 1, unit `EA`, named after the first sentence of the notes (cut at a word under 100 characters), else "Goods and services as invoiced". The notes stay as the document note.
- **No invoice number**: the `id` option, else the document's `id`, else `n/a`. Such output is for local validation only, never for sending.

```ts
const plumber = toUbl(
  {
    ...invoice,
    lines: undefined,
    taxes: undefined,
    notes: ["Cleared the blocked drain and replaced the trap. All work to AS/NZS 3500."],
    totals: { total: "495.00" },
    evidence: {
      fields: {
        "/totals/tax": {
          status: "label_only",
          source_text: "Total includes GST",
          ext: { "dev.bookkee": { label: "includes_gst" } },
        },
      },
    },
  },
  { target: "pint-aunz@1.1.4" },
);
plumber.ok && plumber.report.warnings.map((w) => w.code); // ["gst_derived_inclusive"]
```

### Refusals

When the document can't be written correctly, `toUbl` returns a refusal and no XML. It lists every problem, not just the first.

```ts
import { toUbl } from "@nexustech/au-einvoice";

const refusal = toUbl(
  { ...invoice, totals: { ...invoice.totals, total: "198.89", due: "198.89" } },
  { target: "pint-aunz@1.1.4" },
);
if (!refusal.ok) {
  refusal.code; // "PEPPOL_RULES_FAILED"
  refusal.refusals[0].rule; // "ibr-co-15"
  refusal.refusals[0].kind; // "invoice_invalid"
  refusal.refusals[0].pointers; // ["/totals/total", "/totals/net", "/totals/tax"]
}
```

Each refusal has a `rule`, a `reason`, the JSON `pointers` it's about, and a `kind`. The `rule` is the PINT A-NZ rule the UBL would fail, such as `ibr-cl-01` for a self-billed type code or `aligned-ibrp-018` for a credit transfer with no account id; the message then names the business term. Where no rule would fire, because the term can't be written at all, the `rule` is the business term.

- `invoice_invalid`: the invoice's own arithmetic is wrong. The totals formulas (ibr-co-10 to ibr-co-16) are tested exactly, as the validator tests them, so a cent off is refused; a line net may be up to 0.02 off (aligned-ibrp-053). A breakdown row's taxable amount must equal its category's line nets less allowances plus charges exactly (aligned-ibrp-z-08-aunz, and e-, g- and o-08), except a standard-rated row's, which may be up to 1.00 off (aligned-ibrp-s-08-aunz); a standard-rated row's GST may be up to 1.00 from its taxable amount × rate (aligned-ibrp-051-aunz), and a Z, E, G or O row's GST must be zero exactly (aligned-ibrp-z-09-aunz, and e-, g- and o-09). A row in any other category code has no row arithmetic tested. The supplier must fix it.
- `structural`: something is missing or can't be written. A line has no tax category, an amount has more decimals than the currency allows, or there is no ABN or NZBN for an electronic address.

| `reason`                                                             | `kind`            | When                                                                                                                                                                                                                                                                                                 |
| -------------------------------------------------------------------- | ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `arithmetic`                                                         | `invoice_invalid` | A totals formula fails, or a line net formula beyond its 0.02: the supplier's own arithmetic.                                                                                                                                                                                                        |
| `missing_term`                                                       | `structural`      | A required term is missing and can't be derived.                                                                                                                                                                                                                                                     |
| `missing_tax_category`                                               | `structural`      | A line, allowance or charge has no category, and nothing on the document gives one.                                                                                                                                                                                                                  |
| `gst_split_unknown`                                                  | `structural`      | The GST decision table gives no category: a GST amount that isn't 10% of the net, or "includes GST" with GST-free lines; or a GST over two or more rates, with no breakdown printed, more than rounding (a cent a rate) from the rows' amounts (`ibg-23`): give the breakdown rows. Held for review. |
| `totals_incomplete`                                                  | `structural`      | Only the total is known, with no "includes GST" statement and no evidence that the page shows no GST. A layout fault.                                                                                                                                                                                |
| `gst_amount_unread`                                                  | `structural`      | A GST label is on the page but no amount was read beside it. A layout fault.                                                                                                                                                                                                                         |
| `buyer_name_missing`                                                 | `structural`      | No buyer name is printed and no `ownName` is given.                                                                                                                                                                                                                                                  |
| `seller_address_missing`                                             | `structural`      | No ABN or NZBN for the seller's electronic address (ibt-034).                                                                                                                                                                                                                                        |
| `buyer_address_missing`                                              | `structural`      | No ABN for the buyer's electronic address (ibt-049), and no `ownAbn`.                                                                                                                                                                                                                                |
| `too_many_decimals`, `not_a_decimal`, `invalid_value`, `unsupported` | `structural`      | A value can't be written as it is, or the document type isn't supported.                                                                                                                                                                                                                             |

`toUbl` never rounds an amount, and gives a tax category only from the GST shown, as the GST decision table says.

### Path map

`paths` maps each UBL element written to the JSON Pointer of its value. Indexes start at 1, as in XPath.

```ts
if (result.ok) {
  result.paths["/Invoice/cbc:ID[1]"]; // "/number"
  result.paths["/Invoice/cac:InvoiceLine[1]/cbc:InvoicedQuantity[1]"]; // "/lines/0/quantity"
}
```

## Read UBL: toJson

```ts
import { toJson } from "@nexustech/au-einvoice";

if (result.ok) {
  const { document, report, files } = toJson(result.xml);
  document.number; // "INV-1004"
  document.lines?.[0]?.unit_code; // "EA"
  report.warnings; // []
  files; // []
}
```

`toJson` takes a string or UTF-8 bytes. It reads 1.1.3 and 1.1.4 the same way. Pass `target` to record it in the report, and `id` to set the document's id.

It is tolerant. It warns instead of failing:

- `W_ARITH_TOTAL`: the totals don't add up, or a breakdown row fails its rule, which the detail names: a Z, E, G or O row whose taxable amount isn't exactly its line nets (`aligned-ibrp-z-08-aunz`, and e-, g- and o-08), or whose GST isn't zero (`-09`); a standard-rated row more than 1.00 off (`aligned-ibrp-s-08-aunz`, `aligned-ibrp-051-aunz`).
- `W_ARITH_LINE`: a line net isn't quantity × price ÷ base quantity + charges − allowances, within 0.02 (aligned-ibrp-053).
- `W_GST_RATE`: a standard-rated line from an Australian seller isn't at 10%.
- `W_TAX_CATEGORY`: a tax category PINT A-NZ doesn't use. It's kept as `rate: "other"` with its `code`.
- `W_SELF_BILLING`: a self-billed document. It can be read but not written back.
- `W_PLACEHOLDER_BUYER_REFERENCE`: a buyer reference of `"n/a"`, read as absent.

Elements it can't map are kept in `ext["org.peppol"].unmapped`, each as a path and its XML. `toUbl` puts them back where they were. So UBL → JSON → UBL keeps every business term.

Embedded files are listed in `document.attachments` with their SHA-256. Their bytes are in `files`, for you to store.

## Validation-only mode

A supplier with no ABN or NZBN can't send on Peppol: there is no seller address (ibt-034). You may still want to check the rest of the invoice. With `validationOnly: true`, `toUbl` writes the UBL without the seller's address (ibt-034) and legal registration (ibt-030). It never writes a placeholder country. When the seller's country isn't known, the seller's postal address holds only what is printed, and is left out when nothing is.

`ignorable` lists the failed assertions a validator may ignore. Each has a `rule`, and may have a `location` prefix. Use `isIgnorableFailure` to test a validator's failure against it. Every other failure stands.

```ts
import { isIgnorableFailure, toUbl } from "@nexustech/au-einvoice";

const check = toUbl(
  { ...invoice, supplier: { name: "Quokka Hollow Honey", address: { country: "AU" } } },
  { target: "pint-aunz@1.1.4", validationOnly: true },
);
if (check.ok) {
  check.validationOnly; // true
  check.ignorable.map((entry) => entry.rule); // ["ibr-081", "ibr-co-26", "aligned-ibr-001-aunz", "aligned-ibr-002-aunz", "ibr-cl-14"]
  isIgnorableFailure(
    { rule: "ibr-081", location: "/Invoice/cac:AccountingSupplierParty[1]/cac:Party[1]" },
    check.ignorable,
  ); // true
  isIgnorableFailure({ rule: "ibr-co-15", location: "/Invoice" }, check.ignorable); // false
}
```

The list follows PINT A-NZ:

| Rule                                           | When                                         |
| ---------------------------------------------- | -------------------------------------------- |
| `ibr-081`                                      | Always: no seller electronic address.        |
| `ibr-co-26`                                    | Always: no seller identifier.                |
| `aligned-ibr-001-aunz`, `aligned-ibr-002-aunz` | Always: no seller ABN or NZBN.               |
| `ibr-008`, `ibr-009`                           | Only when the seller's country is not known. |
| `ibr-cl-14`                                    | Only at the seller's country code (ibt-040). |

Never send this UBL.

## Code lists

```ts
import { currencyMinorUnits, EAS, UNCL5305, unitCodeFor } from "@nexustech/au-einvoice";

UNCL5305.label("G"); // "Free export item, tax not charged"
UNCL5305.version; // "D.16B"
currencyMinorUnits("AUD"); // 2
unitCodeFor("Hrs"); // "HUR"
EAS.has("0151"); // true
```

Each list has `id`, `name`, `source`, `version`, `complete`, `codes`, `has(code)` and `label(code)`. When `complete` is false, the list holds only the codes used on Australian and New Zealand invoices. A code outside it may still be valid.

| List                      | Holds                                     | Source                          |
| ------------------------- | ----------------------------------------- | ------------------------------- |
| `UNCL1001`                | Invoice and credit note type codes        | UN/EDIFACT UNTDID 1001          |
| `UNCL5305`                | Tax categories S, Z, E, G and O           | UN/EDIFACT UNTDID 5305          |
| `ISO4217`                 | Currencies, with `currencyMinorUnits`     | ISO 4217                        |
| `EAS`                     | Electronic address schemes                | CEF EAS code list               |
| `UNCL4461`                | Payment means                             | UN/EDIFACT UNTDID 4461          |
| `UNCL5189` and `UNCL7161` | Allowance and charge reasons              | UN/EDIFACT UNTDID               |
| `REC20`                   | Units, with `unitCodeFor` and `unitLabel` | UNECE Recommendations 20 and 21 |

The lists are written from these public sources. None is copied from OpenPeppol's files.

## Participant ids

```ts
import { isValidEndpoint, parseParticipantId, participantId } from "@nexustech/au-einvoice";

participantId("0151", "ABN 51 824 753 556"); // "0151:51824753556"
parseParticipantId("iso6523-actorid-upis::0088:9429000000017"); // { scheme: "0088", value: "9429000000017" }
isValidEndpoint("0151", "12345678901"); // false
isValidEndpoint("9925", "BE0123456789"); // "unknown"
```

`participantId` and `parseParticipantId` throw a `ParticipantIdError` with a `code`: `MALFORMED`, `UNKNOWN_SCHEME` or `INVALID_VALUE`. `isValidEndpoint` checks ABNs and GLNs (NZBNs are GLNs). For other schemes it says `"unknown"`, never `true`.

## Safety

`toJson` throws a `PeppolXmlError` with a `code` when the XML can't be read:

| Code                         | When                                                                                     |
| ---------------------------- | ---------------------------------------------------------------------------------------- |
| `XML_NOT_WELL_FORMED`        | Not well-formed, not UTF-8, or an entity other than the five XML defines.                |
| `XML_DOCTYPE`                | It has a DOCTYPE. DTDs are never read, so external entities and entity bombs can't work. |
| `XML_TOO_LARGE`              | Over `maxBytes` (10 MiB) or `maxElements` (250,000).                                     |
| `XML_TOO_DEEP`               | Nested deeper than `maxDepth` (64).                                                      |
| `NOT_INVOICE_OR_CREDIT_NOTE` | The root isn't a UBL 2.1 `Invoice` or `CreditNote`.                                      |

```ts
import { PeppolXmlError, toJson } from "@nexustech/au-einvoice";

try {
  toJson('<!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]><x>&e;</x>');
} catch (error) {
  error instanceof PeppolXmlError && error.code; // "XML_DOCTYPE"
}
```

Pass `maxBytes`, `maxDepth` or `maxElements` to `toJson` to change the limits. Every value `toUbl` writes is escaped. A value with a character XML can't hold is refused.

## Line net test vectors

`vectors/line-net.json` (CC0, imported as `@nexustech/au-einvoice/vectors/line-net.json`) lets another implementation, in another language, check its line arithmetic against this one.

- **`check`**: PINT A-NZ rule aligned-ibrp-053, the same in 1.1.3 and 1.1.4. A line's net must be within 0.02 of quantity × price ÷ base quantity + line charges − line allowances. The arithmetic is exact decimal with no rounding, and the base quantity defaults to 1. Each case gives the `quantity`, `price`, optional `base_quantity`, `allowances` and `charges`, the `net`, and whether it should `pass`.
- **`price`**: the quantity and price `toUbl` writes for a GST-exclusive line. Each case gives the Bookkee `line` and what is `written`:
  - an amount-only line gets quantity 1, or −1 for a negative amount;
  - a line with no price gets the gross × the base quantity ÷ the quantity, at the fewest decimals from 2 to 6 that meet aligned-ibrp-053;
  - a negative price moves its sign to the quantity;
  - a printed price is kept.

The expected results were worked out independently with exact fractions. Two sets of tests keep the file honest:

- the Rust crate's tests run every `check` case, and every written `price` line, through the official Schematron on both releases;
- this package's tests run every `price` case through `toUbl`, and every `check` case through its line net check and `toUbl`, which refuses a failing one (aligned-ibrp-053).

## Versions

| Version         | Status                                                                                        |
| --------------- | --------------------------------------------------------------------------------------------- |
| PINT A-NZ 1.1.3 | Current.                                                                                      |
| PINT A-NZ 1.1.4 | Mandatory from 8 March 2027. For now it is published only on test-docs.peppol.eu, as a draft. |

Both versions use the same specification id (`urn:peppol:pint:billing-1@aunz-1`), so the UBL `toUbl` writes is the same for both. The target matters to the validator, which runs that version's rules. The test suite converts every official 1.1.3 and 1.1.4 example, and checks that each comes back with the same business terms.

Invoices and credit notes are supported. Self-billing, orders and despatch advice are not: `toUbl` refuses a self-billed type code (389, 261, 527) as `unsupported` (ibr-cl-01), and any other type code that PINT A-NZ does not allow on an `Invoice` or `CreditNote` as `invalid_value` (ibr-cl-01).

## Sources

- [PINT A-NZ billing 1.1.3](https://docs.peppol.eu/poac/aunz/pint-aunz/) and [1.1.4 (draft)](https://test-docs.peppol.eu/pint/pint-aunz/pint-aunz/), OpenPeppol.
- [UBL 2.1](https://docs.oasis-open.org/ubl/UBL-2.1.html), OASIS.
- [UN/EDIFACT code lists (UNTDID)](https://unece.org/trade/uncefact/unedifact), UNECE.
- [UNECE Recommendations 20 and 21](https://unece.org/trade/uncefact/cl-recommendations), units and packaging.
- [ISO 4217](https://www.six-group.com/en/products-services/financial-information/data-standards.html), currency codes.
- [Electronic Address Scheme code list](https://ec.europa.eu/digital-building-blocks/sites/display/DIGITAL/Registry+of+supporting+artefacts+to+implement+EN16931), European Commission.

OpenPeppol doesn't allow its rules and examples to be redistributed. This package holds none of them. The tests download them to check against.

## Licence

Apache-2.0.
