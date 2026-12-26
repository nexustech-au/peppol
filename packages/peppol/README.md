# @nexustech/au-einvoice

PINT A-NZ (Peppol) e-invoices and credit notes for Australia and New Zealand. It turns Bookkee JSON into UBL 2.1 XML, and UBL back into Bookkee JSON.

- **`toUbl`**: writes UBL from a Bookkee document. It is strict. It refuses a document it can't write correctly, and says why.
- **`toJson`**: reads any PINT A-NZ invoice or credit note. It is tolerant. It keeps what it can't map, so nothing is lost.
- **A report every time**: what was mapped, what was derived and why, and warnings. Each derived term names its business term (ibt), or `tax.amount` or `total` for an item's GST or GST-inclusive amount, and its JSON Pointer.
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

| Term                                  | Derived from                                                                                                    |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Seller address (ibt-034)              | The supplier's ABN (`0151`), else its NZBN (`0088`).                                                            |
| Buyer address (ibt-049)               | The buyer's ABN, else `ownAbn`.                                                                                 |
| Legal ids (ibt-030, ibt-047)          | The party's ABN, else its NZBN, else (for the buyer) `ownAbn`. PINT A-NZ requires them.                         |
| Seller GST id (ibt-031)               | The ABN's 11 digits plus any 3-digit `AU:GST_BRANCH`. Left out when all is `O`, unless it's the only seller id. |
| Countries (ibt-040, ibt-055)          | The ABN (AU) or NZBN (NZ) the party is keyed by, when no country is printed. One that differs is refused.       |
| Buyer name (ibt-044)                  | The `ownName` option.                                                                                           |
| Buyer reference (ibt-010)             | `"n/a"` when there is neither a buyer reference nor a purchase order. `toJson` reads `"n/a"` as absent.         |
| Payment terms (ibt-020)               | `"n/a"` on an invoice with an amount due and no due date or terms.                                              |
| Payment means code (ibt-081)          | `30` (credit transfer) for an account with an id and no code.                                                   |
| Note (ibt-022)                        | Several notes, joined with a blank line.                                                                        |
| Line id (ibt-126)                     | The line's position.                                                                                            |
| Unit code (ibt-130)                   | The printed unit ("Hrs" is `HUR`), else `EA`.                                                                   |
| Item name (ibt-153)                   | The line description.                                                                                           |
| Quantity and price (ibt-129, ibt-146) | A line with only an amount is 1 (or -1) at that amount. A price is the net over the quantity.                   |
| Base quantity unit (ibt-150)          | The line's unit code.                                                                                           |
| Line figures                          | The net, GST or total a line's form leaves out. See [Line figures](#line-figures).                              |
| Tax breakdown (ibg-23)                | One row per category and rate from the lines, when the document has none. See below.                            |
| Sum of lines (ibt-106)                | The line nets.                                                                                                  |
| Totals (ibt-109, ibt-110, ibt-112)    | The exact sums of the lines. See below.                                                                         |
| Amount due (ibt-115)                  | Total less paid, plus rounding.                                                                                 |
| Zero rate (ibt-152)                   | `0` for a Z, E or G item with no percent.                                                                       |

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

#### Line figures

Each line, and each document allowance or charge, carries its figures:

- `net`: GST-exclusive (ibt-131; for an allowance or charge, its `amount`, ibt-092 or ibt-099)
- `tax.amount`: its GST
- `total`: GST-inclusive
- its tax category, and a `tax.percent` unless it is Z, E, G or O, which imply 0 and carry GST of 0.00. A percent is never worked out from the amounts.

An item gives one of three forms. Any other combination is refused at the item, naming the missing term.

| Form | Given                                  | The rest                                                                                      |
| ---- | -------------------------------------- | --------------------------------------------------------------------------------------------- |
| A    | `net` and the percent                  | No GST is worked out for the item: its rate's GST is accounted for at the rate's row (below). |
| B    | `net` and `tax.amount`                 | `total` = net + GST.                                                                          |
| C    | `total`, with `tax.amount` or the rate | net = total − GST. With only the rate, GST = total × r / (1 + r) (1/11 at 10%, 3/23 at 15%).  |

Net and total alone give GST = total − net. Rounding is to the cent, half away from zero. Each figure worked out is in `report.derived`, at its pointer: the net under its business term, the GST and total, which have none, as `tax.amount` and `total`.

`toUbl` writes every given figure as given and checks it:

- **Each item with a GST**: net + GST = total exactly. A given GST, or one that is the difference of a given net and total, must be within 0.01 of net × rate rounded (display rounding only), and 0.00 in Z, E, G and O; it is refused at the item otherwise, naming its rate (ibt-152) or category (ibt-151). Only a GST worked out from the percent alone, or moved by a cent, is exempt.
- **Sums**: the line nets, less allowances and plus charges, equal the GST-exclusive total exactly (`ibr-co-13`); `ibr-co-10` to `ibr-co-16` are all exact.
- **GST, rate by rate**: a rate's GST is fixed when every item at it gives or works out its GST (forms B and C), or its category has none; otherwise (any form A item) it is open.
  - A fixed rate's GST is the sum of its items' GST, less allowances and plus charges. A printed row's GST must equal it (ibt-117), and with no row printed for it the row is that sum, added after any printed rows; the GST total must equal the rows' sum exactly (`ibr-co-14`), at the items' GST, so a printed GST total that leaves an added row out is refused. Z, E, G and O have one row a category, as PINT sums them.
  - An open rate's printed row is written as given, under PINT's own rules (`aligned-ibrp-051-aunz`, `-s-08-aunz`, and the zero categories' `-08` and `-09`). Beside printed rows, one open rate with none takes what the GST total leaves after the other rows: the printed GST total, else the total less the GST-exclusive total. With neither a GST total nor a total, or more than one such rate, the document is refused as `ibg-23` (`missing_term`), asking for the row, beside each rule the would-be UBL fails (`ibr-co-14`, `aligned-ibrp-s-01-aunz`). With no rows printed and one open rate, its row's GST is the GST total less the fixed GST. With several, each is its taxable amount × rate rounded, and the GST total less the fixed GST must match their sum within a cent a rate. The cents go by largest rounding remainder, then the larger taxable amount, then order, never taking a row's GST to the other sign. Further off, the document is refused as `ibg-23` with `gst_split_unknown` at `/totals/tax`, asking for the breakdown rows, and as `ibr-co-14`, which the rows worked from the lines fail.
  - A derived row more than PINT's 1.00 from its taxable amount × rate (`aligned-ibrp-051-aunz`), such as hundreds of items each a cent off, is refused at the items' GST and the GST total.
- **Form C given with only the rate**: the worked-out nets may move by a cent an item at most to meet the GST-exclusive total, else the total less the GST, else the items' totals less the GST. The cents go by largest rounding remainder, then line order, and the item's GST moves the other way. A net never moves to 0.00, to the other sign, or past the item's GST-inclusive amount, and a moved item isn't held to the 0.01 above, which is for a given GST. Further off, the document is refused under each rule the unmoved nets would fail: ibt-116 for a printed row; `ibr-co-10` when a printed line total isn't the line nets, and `ibr-co-13` when the GST-exclusive total isn't the line total less allowances plus charges; `ibr-co-15` for the total less the GST, `ibr-co-14` for the GST total. A cent is never placed where it would change a rate's GST sign. Nothing else moves.
- **Missing totals** are the exact sums: the GST-exclusive total is the line nets less allowances plus charges, else the total less the GST. The GST total is the printed rows' sum, else the total less the GST-exclusive total (printed, or the exact sum of the items), else the lines' GST when every rate is fixed, else the fixed GST plus each open rate's taxable amount × rate. The total is the net plus the GST. A printed amount due is never rewritten when the total was worked out: one that differs is refused (`ibr-co-16`). No rounding amount (ibt-114) is ever derived; a printed one (cash rounding) is kept.

- **PINT A-NZ's own rules** for what `toUbl` writes:
  - an allowance or charge amount is its base × percent ÷ 100 within 0.02, when both are given (`aligned-ibrp-054`, allowances; `aligned-ibrp-055`, charges), and the base and percent are given both or neither (`-057`, `-058`);
  - a standard-rated item has a rate above 0 (`aligned-ibrp-s-05-aunz` for lines, `-06` for allowances, `-07` for charges), and a Z, E or G item a rate of 0 (`aligned-ibrp-z-05-aunz` to `-07`, and the E and G rules);
  - each printed row has a rate, except in category O, whose rate is never written (`aligned-ibrp-048-aunz`);
  - each row's GST meets `aligned-ibrp-051-aunz` as the validator runs it: with the rate rounded to a whole number (halves up), a rate of 0 needs a GST that rounds to 0, and any other is within 1.00 of the taxable amount × rate. A standard-rated row's GST is also within 1.00 of its taxable amount × rate (`aligned-ibrp-s-09-aunz`), with no exception for a rate under 0.5%;
  - each category with items has its rows in a printed breakdown: at least one for S, exactly one for Z, E, G and O; and an S row has S items (`aligned-ibrp-s-01-aunz`, `-z-01-aunz`, and the E, G and O rules);
  - a category O item or row has no rate: a rate of 0 is left out and recorded in `report.derived`; any other is refused (`aligned-ibrp-o-05-aunz` lines, `-06` allowances, `-07` charges; `ibt-119` rows);
  - a Z, E or G row has a rate of 0, as its items do: any other is refused (`ibt-119`). PINT passes a small one written, but the category means a rate of 0;
  - a printed standard-rated row has a line, allowance or charge at its rate (`aligned-ibrp-s-08-aunz`);
  - a category O item or row can't be beside items in another category (`aligned-ibrp-o-11-aunz` to `-o-14-aunz`): an O document allowance or charge, an O row no item uses, or O lines beside a document allowance or charge, or a printed row no item uses, in another category. O lines beside other lines are [#32](https://github.com/nexustech-au/peppol/issues/32);
  - a GST-inclusive item at −100% has no net, and is refused at its rate.

A value outside the types, anywhere in the document, is refused at its pointer with `invalid_value`: `toUbl` never throws on any JSON value. (A function, a symbol, an object with no prototype or a cyclic object isn't JSON, and isn't covered.) The rule is the business term the field belongs to, or `type` for a field with none (such as `references` as a whole). It covers `null`, or a value of the wrong type, in place of any object, list, string or boolean, and an allowance or charge `kind` other than `"allowance"` or `"charge"`. A figure given as anything but a string is `not_a_decimal`. A list entry of the wrong type, or one left out, is read as an empty one, so the others keep their pointers. A tax breakdown row read as empty has no GST that is known, so on its own it doesn't fail the rows' sum (`ibr-co-14`); the other rows' own checks are made. An identifier's `value`, or an unmapped fragment's `path` or `xml`, that is left out is refused as `missing_term` at its pointer. An entry left out of a list (`undefined`, or a hole, which only an object given directly can have) is refused as `invalid_value`. A document that isn't an object is refused under `type` at the pointer `""`. Nothing else is refused for a bad value alone: a value outside the types, or a figure that isn't a decimal or has too many decimals, hides only the checks that read it. A bad figure on one item leaves the sums and the rows that don't include it tested, and a check that reads only categories, such as `aligned-ibrp-o-11-aunz`, still runs beside a bad figure. One exception remains: in a document with a rate in use that has no printed row, or an item that gives its total without its net, a bad value can still add a refusal, such as `ibr-co-14` or `-01`, that doesn't fire once the value is good ([#43](https://github.com/nexustech-au/peppol/issues/43) rewrites that code).

A refusal points at the printed figures it came from: a total that wasn't printed is replaced by those it was worked out from.

A given unit price is GST-exclusive, and is checked as given; with none, it is the line's net ÷ its quantity. `totals.prices_include_tax` was removed in 0.3.0 and is refused if given (`invalid_value`): give a GST-inclusive line its `total`.

#### Payment means

A means with an account and no code is written as a credit transfer (`30`). A credit transfer, code `30` or `58` given or derived, needs the account `id` (ibt-084): without one, `toUbl` refuses with `missing_term`. The rule is `aligned-ibrp-018` when the code is given and the id is missing or empty, `aligned-ibrp-016` when it is blank (spaces only), else `ibt-084`. A `BPAY` entry (`{ code: "BPAY", bpay: { biller_code, crn } }`) is written as [A-NZ Peppol Guidance Note 02](https://github.com/A-NZ-PEPPOL/Guidance-documents/blob/master/GuidanceNote02_Payment_Means_Code.md) shows: code `30`, the CRN as the payment id, the biller code as the account and `BPAY` as the branch. An empty or blank biller code (ibt-084) is refused with `missing_term` and rule `aligned-ibrp-016`. PINT does not require the CRN (ibt-083): a missing or blank one is left out, with no payment id. `toJson` reads that shape back as a `BPAY` entry. A means with no code, account or BPAY details is left out with a `W_NOT_WRITTEN` warning.

#### Amounts paid and due

A printed paid amount (ibt-113) and amount due (ibt-115) are given figures: written as given, never inferred or rewritten. A missing amount due is the total less paid, plus rounding. An amount due that isn't is refused (`ibr-co-16`), whatever evidence or label is printed beside it: a deposit, a carried balance, or a due of 0.00 on a receipt. No paid amount is worked out from them.

### Light invoices

Some valid tax invoices are very light: a long description of the work, one price and an ABN. `toUbl` doesn't complete them: the software that reads the invoice, or a person, supplies the figures. Each gap is refused, naming the missing term. `toUbl` reads no evidence or label to decide a figure; evidence only explains a refusal.

- **No lines**: refused (`ibg-25`). No line is made from the totals.
- **No category**: a line with none, or with `rate: "other"` and no PINT code, is refused (`aligned-ibrp-050-aunz`, naming ibt-151). None is inferred from the GST shown, from a page that shows no GST, or from the supplier's country.
- **"Total includes GST"**: the statement is evidence on `/totals/tax` with `status: "label_only"`, `ext["dev.bookkee"].label: "includes_gst"` and the printed words in `source_text` (`hasIncludesGstStatement` reads it). With the statement and no GST amount printed, the GST total is refused (`ibt-110`), unless the printed rows, a printed GST-exclusive total and total, or lines that fix every rate's GST give it.
- **A GST label with no amount**: `label_only` on `/totals/tax` without the `includes_gst` label is refused (`gst_amount_unread`), with no `totals_incomplete` for the same missing GST. Other refusals, such as no lines or a line with no category, are still made: one refusal never hides another.
- **No GST printed**: when lines that have a GST rate add up to the total, the GST is unknown, not none, and is refused (`totals_incomplete`).
- **Countries**: a printed country that differs from the one the party's ABN or NZBN implies is refused (`ibt-040`, `ibt-055`), not overwritten.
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
!plumber.ok && plumber.refusals.map((r) => r.rule); // ["ibg-25", "ibt-110"]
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

Each refusal has a `rule`, a `reason`, the JSON `pointers` it's about, and a `kind`. The `rule` is the PINT A-NZ rule the UBL would fail, such as `ibr-cl-01` for a self-billed type code or `aligned-ibrp-018` for a credit transfer with no account id; the message then names the business term. Where no rule would fire, because the term can't be written at all, the `rule` is the business term. Three rules are neither a PINT rule nor a business term: `type`, for a value outside the types in a field with no business term, or a document that isn't an object (`invalid_value`), and for an unmapped fragment's `path` or `xml` left out (`missing_term`); `decimal`, for a figure that isn't a decimal string (`not_a_decimal`); and `xml-char`, for a string with a character XML can't hold (`invalid_value`).

- `invoice_invalid`: the invoice's own arithmetic is wrong. The totals formulas (ibr-co-10 to ibr-co-16) are tested exactly, as the validator tests them, so a cent off is refused; a line net may be up to 0.02 off (aligned-ibrp-053). A breakdown row's taxable amount must equal its category's line nets less allowances plus charges exactly (aligned-ibrp-z-08-aunz, and e-, g- and o-08), except a standard-rated row's, which may be up to 1.00 off (aligned-ibrp-s-08-aunz); a standard-rated row's GST may be up to 1.00 from its taxable amount × rate (aligned-ibrp-051-aunz), and a Z, E, G or O row's GST must be zero exactly (aligned-ibrp-z-09-aunz, and e-, g- and o-09). A row in any other category code has no row arithmetic tested. The supplier must fix it.
- `structural`: something is missing or can't be written. A line has no tax category, an amount has more decimals than the currency allows, or there is no ABN or NZBN for an electronic address.

| `reason`                                                             | `kind`            | When                                                                                                                                                                                     |
| -------------------------------------------------------------------- | ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `arithmetic`                                                         | `invoice_invalid` | A totals formula fails, or a line net formula beyond its 0.02: the supplier's own arithmetic.                                                                                            |
| `missing_term`                                                       | `structural`      | A required term is missing and can't be derived.                                                                                                                                         |
| `missing_tax_category`                                               | `structural`      | A line, allowance or charge has no category, or none PINT A-NZ can write.                                                                                                                |
| `gst_split_unknown`                                                  | `structural`      | A GST over two or more rates whose lines give only their nets, with no breakdown printed, more than rounding (a cent a rate) from the rows' amounts (`ibg-23`): give the breakdown rows. |
| `totals_incomplete`                                                  | `structural`      | Lines with a GST rate add up to the total and no GST is printed: the GST is unknown, not none. A layout fault.                                                                           |
| `gst_amount_unread`                                                  | `structural`      | A GST label is on the page but no amount was read beside it. A layout fault.                                                                                                             |
| `buyer_name_missing`                                                 | `structural`      | No buyer name is printed and no `ownName` is given.                                                                                                                                      |
| `seller_address_missing`                                             | `structural`      | No ABN or NZBN for the seller's electronic address (ibt-034).                                                                                                                            |
| `buyer_address_missing`                                              | `structural`      | No ABN for the buyer's electronic address (ibt-049), and no `ownAbn`.                                                                                                                    |
| `too_many_decimals`, `not_a_decimal`, `invalid_value`, `unsupported` | `structural`      | A value can't be written as it is, or the document type isn't supported.                                                                                                                 |

`toUbl` never rounds a given amount, and never gives a tax category.

### Path map

`paths` maps each UBL element written to the JSON Pointer of its value. Indexes start at 1, as in XPath.

```ts
if (result.ok) {
  result.paths["/Invoice/cbc:ID[1]"]; // "/number"
  result.paths["/Invoice/cac:InvoiceLine[1]/cbc:InvoicedQuantity[1]"]; // "/lines/0/quantity"
}
```

`toUbl`'s warnings, in `report.warnings` on a written document and in `warnings` on a refusal:

- `W_NOT_WRITTEN`: a field with no place in PINT A-NZ, or one left out for a reason the detail gives, such as the seller's GST registration on an all-O document.
- `W_NO_PRECEDING`: a credit note with no preceding invoice reference (BG-3).
- `W_ADDRESS_LINES`: more than three address lines; the rest are joined into the address line.
- `W_UNIT_CODE`: a unit code this package doesn't know, written as given.
- `W_UNMAPPED_NOT_PLACED`: an element or attribute kept from `toJson` that has no place in the output, or isn't well-formed.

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

- `W_ARITH_TOTAL`: the totals don't add up, or a breakdown row fails its rule, which the detail names, with the same checks as `toUbl`: a Z, E, G or O row whose taxable amount isn't exactly its category's line nets (`aligned-ibrp-z-08-aunz`, and e-, g- and o-08), or whose GST isn't zero (`-09`); a standard-rated row more than 1.00 from its line nets, or whose rate no item uses (`aligned-ibrp-s-08-aunz`); a row with a rate whose GST fails `aligned-ibrp-051-aunz` as the validator runs it, and a standard-rated row whose GST isn't within 1.00 of its taxable amount × rate (`aligned-ibrp-s-09-aunz`).
- `W_ARITH_LINE`: a line net isn't quantity × price ÷ base quantity + charges − allowances, within 0.02 (aligned-ibrp-053).
- `W_GST_RATE`: a standard-rated line from an Australian seller isn't at 10%.
- `W_TAX_CATEGORY`: a tax category PINT A-NZ doesn't use. It's kept as `rate: "other"` with its `code`.
- `W_SELF_BILLING`: a self-billed document. It can be read but not written back.
- `W_PLACEHOLDER_BUYER_REFERENCE`: a buyer reference of `"n/a"`, read as absent.
- `W_CUSTOMIZATION`: a CustomizationID that isn't PINT A-NZ billing.
- `W_CHARGE_INDICATOR`: a ChargeIndicator that isn't `true` or `false`, read as an allowance.
- `W_PAYMENT_ID_VARIES`: payment means that quote different payment references; the first is mapped.
- `W_ATTACHMENT_NOT_BASE64`: an embedded attachment that isn't valid base64, kept as printed.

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
