# @nexustech/au-einvoice

PINT A-NZ (Peppol) e-invoices and credit notes for Australia and New Zealand. It turns Bookkee JSON into UBL 2.1 XML, and UBL back into Bookkee JSON.

- **`toUbl`**: writes UBL from a Bookkee document. It is strict. It refuses a document it can't write correctly, and says why.
- **`toJson`**: reads any PINT A-NZ invoice or credit note. It is tolerant. It keeps what it can't map, so nothing is lost.
- **A report every time**: what was mapped, what was derived and why, and warnings. Each derived term names its business term (ibt), or `tax.amount` for an item's GST, and its JSON Pointer.
- **Path map**: each UBL element `toUbl` writes, mapped to the JSON Pointer it came from. Use it to show a validator's errors on your own fields.
- **Code lists**: document types, tax categories, currencies, electronic address schemes, payment means, allowance and charge reasons, and units. Each names its source and version.
- **Participant ids**: build and check `0151:<ABN>` and `0088:<NZBN>` ids, with the check digits from [`@nexustech/au-business`](https://www.npmjs.com/package/@nexustech/au-business).
- **Safe XML**: no DTDs, no external entities, and limits on size and depth.
- **Exact amounts**: amounts, quantities, prices and percents are decimal strings in one form: an optional minus, digits with no leading zero, and an optional fraction (`10.00`, `-0.50`, `3`). Any other form (`+10`, `.5`, `10.`, `0100`, padding) is refused as `not_a_decimal`. A given figure is written as given. `toJson` reads every `xs:decimal` form from UBL and writes the same value in this form, with every decimal place kept (`+1` is `1`, `.5` is `0.5`, `10.` is `10`). Sums are exact. Nothing is rounded to make a document pass.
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
  bookkee: "0.3",
  id: "019400a0-0000-7000-8000-000000000001",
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
  tax_codes: [
    { id: "GST", name: "GST on income", category: "GST", rate: "standard", percent: "10" },
  ],
  lines: [
    {
      name: "Printer toner",
      quantity: "2",
      unit: "each",
      unit_price: "89.95",
      net: "179.90",
      tax: { code: "GST", amount: "17.99" },
    },
  ],
  totals: { net: "179.90", tax: "17.99", total: "197.89" },
};

const result = toUbl(invoice);
result.ok; // true
if (result.ok) {
  result.report.target; // "pint-aunz@1.1.4"
  result.xml.includes('<cbc:EndpointID schemeID="0151">51824753556</cbc:EndpointID>'); // true
}
```

Options:

| Option           | Does                                                                                    |
| ---------------- | --------------------------------------------------------------------------------------- |
| `target`         | `"pint-aunz@1.1.4"` (the default, `DEFAULT_TARGET`: the latest) or `"pint-aunz@1.1.3"`. |
| `validationOnly` | See [Validation-only mode](#validation-only-mode).                                      |

With no `target`, `toUbl` writes 1.1.4, and `toJson` reads as at 1.1.4. 1.1.3 is supported when asked for. `toUbl` and `toJson` both throw a `RangeError` for a `target` that isn't one of `TARGETS`. The options `ownAbn`, `ownName` and `id` were removed in 0.3: each one given is refused under the rule `options` (`invalid_value`, with no pointer), one refusal for each. An option `toUbl` doesn't know is ignored: the types catch a misspelt one. The document gives every term itself.

### The document

A Bookkee document is version `"0.3"` (`bookkee`). The version is read first. A document with none is refused under the rule `bookkee` as `missing_term`, one with another as `unsupported` (or `invalid_value` when it isn't a string), and nothing else in it is read, whatever its shape.

- **`tax_codes`** (required) lists each tax the document uses, once. Each code has a unique `id`, an optional `name` (the ledger's, not written), a `category` of `"GST"` or `"other"`, and:
  - for `GST`, a `rate` (`standard`, `free`, `input_taxed`, `export` or `out_of_scope`) and, for `standard`, a `percent`. Z, E and G have a percent of 0, given or not; O has none.
  - for `other`, the PINT `pint_category` and its `percent`.
- **Each line, and each document allowance or charge,** names its code in `tax: { code, amount? }`, where `amount` is its GST. A breakdown row is `{ code, base, amount }`.
- **Each line** has a `name` (ibt-153; with none, it is refused under `ibr-025`), and may have a `description` (ibt-154), `sku` (the seller's id, ibt-155), `buyer_item_id` (ibt-156), `barcode` (ibt-157, `{ scheme, value }`) and `origin_country` (ibt-159).
- **`period`**, the invoicing period (ibg-14), has a `start` and an `end` (ibt-073, ibt-074), and may have a `tax_point_code` (ibt-008, written as the period's DescriptionCode): when GST falls due, `"3"` (the issue date), `"35"` (the delivery date) or `"432"` (the date paid to). A period may have the code alone, or the code and its dates (`ibr-co-19`). Another code is refused at it under `aligned-ibrp-cl-02`, and a tax point date (ibt-007) kept beside it is refused at its fragment under `aligned-ibrp-006`. `toJson` reads a received code as given, outer XML whitespace aside, as it does a payment means or unit code. A line's `period` has dates only: a `tax_point_code` on it is not read, and a description code received on a line's period is kept as received (in `unmapped`), written back in place and checked against the same list (`aligned-ibrp-cl-02`).
- **`tax_currency`**, the tax accounting currency, is `{ code, amount }`: the currency the tax is accounted in (ibt-006, `cbc:TaxCurrencyCode`), when that isn't the invoice's `currency`, and the document's tax total in it (ibt-111), a decimal string. A tax is accounted in the currency of the country that levies it, so a USD invoice with AU GST gives `{ "code": "AUD", "amount": "15.00" }` beside its USD figures. Nothing is converted: the library never works the amount out from an exchange rate, and the caller gives it. `toUbl` writes the code after the document currency and, after the GST tax total, a tax total in it that holds the amount alone (`<cac:TaxTotal><cbc:TaxAmount currencyID="AUD">15.00</cbc:TaxAmount></cac:TaxTotal>`), both as given. It refuses only what PINT A-NZ refuses there, at `/tax_currency/code` or `/tax_currency/amount`: a code that isn't an ISO 4217 code (`ibr-cl-05`, and `ibr-cl-03` for the amount's `currencyID`), or that is the document's currency (`ibr-077`; at 1.1.4 `ibr-sr-65` and `ibr-sr-66` too, as both tax totals are then in it); a code with no amount (`ibr-053`, `aligned-ibrp-022` and `ibr-084`), or an amount with no code (`aligned-ibrp-022`); an amount with more decimals than its currency has (`aligned-ibrp-005` and `ibr-124`: two at 1.1.3, the currency's own at 1.1.4, and `ibr-124` not on a credit note at 1.1.3), or of the other sign from `totals.tax` (`ibr-084`; zero has either); and a code with spaces around it (`ibr-084`, which reads the code trimmed and the amount's `currencyID` as printed). A code in another currency than the seller country's is written, and warned (`W_TAX_CURRENCY`, below), never refused. `toJson` reads the root's tax currency code as a code, outer XML whitespace aside, and its tax total's amount as printed: the first tax total at the root, other than the GST one read into `totals.tax`, that holds only its `cbc:TaxAmount`, with a `currencyID` of exactly that code, or of the code as printed (a padded `currencyID` beside a padded code passes `ibr-053`, and is read; `ibr-084`, which compares them trimmed and as printed, is warned `W_CURRENCY`). Any other tax total is kept as received (in `unmapped`), and `toUbl` checks it beside these.
- **`totals`** gives `net`, `tax` and `total` (ibt-109, ibt-110, ibt-112): each is required, and refused when missing under `ibr-013`, `ibt-110` and `ibr-014` (`ibt-112` when `due` is missing too, as the UBL would fail its schema first). `lines`, `allowances`, `charges`, `paid`, `rounding` and `due` may be left out.
- **`bookkeeping`** on a line, or on an allowance or charge, holds the ledger's `account`, `project`, `cost_centre` and `tracking` (`[{ category, option }]`). It is not written. A document-level `narration` is not written either.

A string the document needs (the number, issue and due dates, a party's name, the buyer reference or purchase order, a line's name, the payment terms) that is blank, or only spaces, is read as left out, and refused where it is needed. A blank tax code, row code or code id is refused at it as `missing_term`.

A key 0.3 removed is refused at its pointer as `invalid_value`, never ignored: the document-level `bookkeeping` (rule `type`), `lines[].item` (`ibg-31`), an item's or row's own `category`, `rate` or `percent` (its tax category term), `totals.prices_include_tax` (`ibg-22`; give a GST-inclusive item its `total` and GST), and `ext."org.peppol".typeCode` (`ibt-003`; give `type_code`).

A code with no category, a GST code with no rate, an `other` code with no `pint_category` or a GST code with one, and a second code with the same id are refused under the rule `tax_codes` at the code. A `pint_category` that isn't S, Z, E, G or O is refused under `aligned-ibrp-cl-01-aunz` at it, or under `tax_codes` when no item or row uses the code, as it is then never written. The JSON form is the code with nothing around it: a padded one, `" S"`, is refused under `tax_codes` at it, as a padded country or currency is, though PINT would pass it; a blank one is missing. `toJson` reads a received one with its outer XML whitespace (space, tab, CR, LF) trimmed, as the validator reads it. Every code is checked, used or not: an unused standard-rated code with no percent, or at 0 or below, and an unused Z, E, G or O code at a rate other than 0, are refused under `tax_codes` at its percent. A used code's rate is checked at its items and rows, under the rule that fires. A reference to an id that isn't in `tax_codes` is refused at the reference, under the item's tax category term (ibt-151 lines, ibt-095 allowances, ibt-102 charges, ibt-118 rows). An item with no tax at all is refused as `missing_tax_category` (`aligned-ibrp-050-aunz` lines, `-032` allowances, `-037` charges). Each of these leaves the items and rows that use the code with no tax: nothing else is refused for them.

A line's `barcode` gives its scheme as an ISO 6523 ICD code, such as `0160` for a GTIN (`ibr-064` when it has none, `ibr-cl-21` when it isn't one), and its `origin_country` is an ISO 3166-1 code (`ibr-cl-15`).

A code is checked against the list PINT A-NZ checks it against at the target, and one that isn't on it is refused at its pointer under the rule that fires: the currency (`ibr-cl-04`, `-03`), a country (`ibr-cl-14`), an allowance or charge reason code (`ibr-cl-19`, `-20`), a unit code (`ibr-cl-23`), a payment means code (`ibr-cl-16`: UNCL 4461 as EN 16931 restricts it, with `Z01` to `Z08`), the period's tax point date code (`aligned-ibrp-cl-02`: UNCL 2005 as PINT A-NZ restricts it, `3`, `35` and `432`), an electronic address scheme (`ibr-cl-25`), an identifier, legal registration or delivery location scheme (`ibr-cl-10`, `-11`, `-26`; a scheme with no ISO 6523 code is refused there too, never left out; `SEPA`, which PINT A-NZ lists for the seller's identifier, is written there as given, and refused for the buyer's and for a legal registration), and, in a kept element, an item classification's list (`ibr-cl-13`, UNCL 7143), a document reference's scheme, a line's despatch reference's included (`ibr-cl-07`, UNCL 1153) and an attached document's media type (`aligned-ibrp-cl-04`, `ibr-cl-24`). The lists are in `src/pint-code-lists.ts`, each with its publisher's source and version; `bun scripts/check-pint-code-lists.ts` prints any difference from the artefacts' lists. An amount has at most the decimals PINT A-NZ allows its currency at the target, and is never rounded (`aligned-ibrp-005`): two in every currency at 1.1.3; at 1.1.4 three in BHD, IQD, JOD, KWD, LYD, OMR and TND, four in CLF and UYW, and two in any other, JPY included. A date the UBL schema can't read (no such day, year `0000`, another form) is refused at its business term, and one it reads that isn't exactly `YYYY-MM-DD` (spaces or a line break around it, a time zone, a year of other than four digits) under `ibr-073`. A despatch reference kept on a line is refused beside the document's own despatch advice reference (`ibr-092`). A period ends on or after its start (`ibr-029`, a line's `ibr-030`), and a line's lies within the document's (`ibr-085`, `ibr-086`). A currency is three upper-case letters, and a country (an address's, a delivery location's or a line's `origin_country`) two, or `1A` (Kosovo, on PINT A-NZ's list), with nothing around them. One that isn't is refused under the rule that fires where one does: off the list, `ibr-cl-04` and `-03`, `ibr-cl-14` or `ibr-cl-15`; a currency with spaces around it at 1.1.4, `ibr-sr-65`, as 1.1.4 then finds no tax total in it. Otherwise it is refused at its term (`ibt-005`, `ibt-040`, `ibt-055`, `ibt-080`, `ibt-159`): a currency with spaces around it at 1.1.3, and a padded country. An allowance or charge needs a reason or a reason code (`ibr-033`, `ibr-038`, `ibr-042`, `ibr-044`). A value that is only spaces, where it would be written, is an empty element (`ibr-079`), and `""` is no value given. Beside other refusals it is refused as it is alone, unless they decide it: it is hidden where it is a value refused under its own rule (a blank currency is `ibr-cl-04` and `-03` only), where a bad value hides other checks there too, where the part holding it isn't written (a sales order with no usable purchase order; an account name or branch in a means with no code and a blank account id, which isn't written, or under BPAY), and where a refused value decides how it is written (a payment means' code, wallet or BPAY details; the buyer or its identifiers, for the customer account). A refusal of a sum or a list, such as `ibr-co-10` at `/lines`, hides none of the blanks in it. An ABN or GLN under its code (`0151`, `0088`) is checked as the `AU:ABN` and `GLN` forms are (`ibr-120`, `ibr-068`; under `0088`, PINT takes any GS1 number of digits with its check digit, of any length), and so is a value under each other scheme PINT A-NZ tests the format of, at an electronic address, identifier or legal registration: `0007` (`ibr-127`), `0192` (`ibr-069`), `0184` (`ibr-070`), `0208` (`ibr-113`, whose first digit 1.1.4 also needs to be 0 or 1), `0201` (`ibr-114`), `0210` and `9907` (`ibr-115`: eleven digits, or sixteen with letters and digits where an Italian fiscal code has them), `0211` and `9906` (`ibr-116`). The checks are in `src/identifier-formats.ts`. A party in AU has its ABN as its legal registration, and one in NZ its NZBN (`aligned-ibr-001-aunz`, `-002`, `-004`, `-005`). A party has one legal registration identifier: two are refused at both, under `ibr-100` (the seller) or `ibr-103` (the buyer) at 1.1.4. At 1.1.3 two legal entities pass the validator, but `toUbl` writes one legal entity, which holds one identifier: that is its own limit, so it refuses the two at their term (`ibt-030`, `ibt-047`) rather than drop one. The buyer has one identifier at most, its customer account counted (`ibr-sr-16`), and a delivery address gives its country (`ibr-057`).

### What it derives

`toUbl` fills in only the terms PINT requires and the document doesn't give. Each one is in `report.derived`, with the reason.

```ts
if (result.ok) {
  result.report.derived.map((d) => d.ibt);
  // ["ibt-118", "ibt-116", "ibt-117", "ibt-106", "ibt-115", "ibt-034", "ibt-049", "ibt-030", "ibt-047", "ibt-126", "ibt-130"]
}
```

| Term                                  | Derived from                                                                                                                                                                  |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Seller address (ibt-034)              | The supplier's ABN (`0151`), else its NZBN (`0088`) from its identifiers, as its digits.                                                                                      |
| Buyer address (ibt-049)               | The buyer's ABN (`0151`), else its NZBN (`0088`) from its identifiers, as its digits.                                                                                         |
| Legal ids (ibt-030, ibt-047)          | The party's ABN, else its NZBN. PINT A-NZ requires them.                                                                                                                      |
| Seller GST id (ibt-031)               | `tax_id.value` as given: the ABN, or the ABN and GST branch as 14 digits. Left out when all is `O`, unless it's the only seller id. An `AU:GST_BRANCH` identifier is refused. |
| Payment means (ibt-081 to ibt-083)    | `30` (credit transfer) for an account with an id and no code, or for BPAY; `ZZZ` for a wallet.                                                                                |
| Note (ibt-022)                        | Several notes, joined with a blank line.                                                                                                                                      |
| Line id (ibt-126)                     | The line's position.                                                                                                                                                          |
| Unit code (ibt-130)                   | The printed unit ("Hrs" is `HUR`), else `EA`.                                                                                                                                 |
| Quantity and price (ibt-129, ibt-146) | A line with neither is 1 (or −1) at its net. A price is the net ÷ the quantity, only where that is exact.                                                                     |
| Base quantity unit (ibt-150)          | The line's unit code.                                                                                                                                                         |
| Line figures                          | The net or GST an item leaves out. See [Line figures](#line-figures).                                                                                                         |
| Tax breakdown (ibt-116 to ibt-118)    | A row for each rate in use that has none printed: the exact sum of its items' nets, and that × its rate, rounded.                                                             |
| Sums (ibt-106, ibt-107, ibt-108)      | The line nets, the document allowances and the document charges.                                                                                                              |
| Amount due (ibt-115)                  | Total less paid, plus rounding.                                                                                                                                               |
| Zero rate (ibt-152, ibt-096, ibt-103) | `0` for a Z, E or G item whose code has no percent. An O item's rate of 0 is left out.                                                                                        |

The document's number (ibt-001), buyer name (ibt-044), buyer reference (ibt-010) and payment terms are never filled in. Each is refused under the PINT rule that fires without it:

- **No number**: `ibt-001` (`missing_term`): the UBL would fail its schema before any rule.
- **No buyer name**: `ibr-007` (`buyer_name_missing`).
- **No buyer reference and no purchase order**: `aligned-ibrp-003` (`missing_term`). Give `"n/a"` as the buyer reference where there is none: it is written, and `toJson` reads it back as given.
- **An amount due with no due date and no payment terms**: `aligned-ibrp-061` (`missing_term`), on an invoice.
- **No ABN or NZBN for the buyer's electronic address**: `ibr-080` (`buyer_address_missing`).

The other terms a document must give are refused, when missing, under the rule that fires: the seller's name (`ibr-006`), the document type (`ibr-004`), an ABN or NZBN for the seller's address (`ibr-081`, `seller_address_missing`), the seller's and buyer's countries (`ibr-009`, `ibr-010`). An electronic address given with no value is refused under `ibr-080` or `ibr-081`, and a line, document allowance or charge with no tax code, or a blank one, under `aligned-ibrp-050-aunz`, `-032-aunz` or `-037-aunz`. Where the UBL would fail its schema before any rule, the business term is named instead: an item with no net is refused under `ibt-131`, `ibt-092` or `ibt-099`, a line allowance or charge with no amount under `ibt-136` or `ibt-141`, and no number under `ibt-001`.

An ABN or NZBN given as a party's electronic address, identifier or legal identifier is written as given: one that isn't its digits (11 or 13, with no spaces, hyphens or prefix inside; spaces, tabs or line breaks before or after are written as given, as PINT trims them; a no-break or other space is not), or isn't a valid ABN or NZBN, is refused at it under `ibr-120` (an ABN) or `ibr-068` (an NZBN, written as a GLN), and is never normalised. Only an address or legal id the library builds from a party's ABN or NZBN is normalised to its digits. A party's `tax_id` is its GST registration (`AU:ABN` or `NZ:GST`): one with the scheme `NZ:NZBN` is refused (`ibt-031`, `ibt-048`, `invalid_value`), as an NZBN belongs in `identifiers`. Each address or legal id built from an ABN or NZBN carries its source pointer in `from`, and so does a row merged from several.

#### Prices

A given unit price is GST-exclusive, and is checked as given. With none, the price is the net ÷ the quantity (× the base quantity) when that division is exact in at most 6 decimals, written with the fewest from 2: 10.00 ÷ 4 is 2.50, and 1.00 ÷ 8 is 0.125. Where it isn't exact, as with 10.00 ÷ 3, the line is refused as missing its price (`ibt-146`, `missing_term`) at `/lines/N/unit_price`: give the price. A line with no quantity is quantity 1, or −1 for a negative net: with no price, its price is the net (per the base quantity, when one is given); with a price, the price is as given and `aligned-ibrp-053` judges the line. A line with a quantity of 0, a net of 0 and no price has a price of 0.00. Each derived quantity and price is in `report.derived`. A negative price is refused under `ibr-027` (`invalid_value`): a given one at `/lines/N/unit_price`, and one worked out from the net and a given quantity at the net and the quantity. A given quantity is never rewritten: a negative line takes a negative quantity.

A price can be for more than one unit: 12.00 per 100 screws. Give the line a `base_quantity`: its `value` (ibt-149), and optionally its `unit_code` (ibt-150), which must be the line's `unit_code`, and its printed `unit`, which isn't written. With no `unit_code`, it is the line's:

```ts
const line = {
  name: "Timber screws",
  quantity: "250",
  unit_code: "EA",
  unit_price: "12.00",
  base_quantity: { value: "100", unit_code: "EA" },
  net: "30.00",
  tax: { code: "GST", amount: "3.00" },
};
```

`toUbl` writes it as `cac:Price/cbc:BaseQuantity`, and `toJson` reads it back, with `unit` as the code's label, as for the line. The line net is then quantity × price ÷ base quantity (here 250 × 12.00 ÷ 100 = 30.00). No base quantity means 1. A base quantity of zero or below is refused (ibr-087), as is a base quantity unit code that isn't the line's (ibr-088). A base quantity needs a quantity. A base quantity `toJson` kept as received because it isn't a decimal above zero is refused rather than written back: under ibr-087 at zero or below, or `ibt-149` when it isn't a decimal, which the schema refuses first. That line's price and net aren't checked then, nor beside a base quantity at zero or below, and no price is worked out from it. A valid one kept is counted in them, as the validator counts it, and its unit must be the quantity's (ibr-088); a second one, beside the line's own or another kept, is refused under `ibt-149`.

#### Line figures

Each line, and each document allowance or charge, carries its figures:

- `net`: GST-exclusive (ibt-131; for an allowance or charge, its `amount`, ibt-092 or ibt-099)
- `tax.amount`: its GST
- `total`: GST-inclusive

Each item gives its code, its net or its total, and its GST when it has one to give. The forms are:

- net and GST, or total and GST: the third is net + GST = total;
- net and code: its GST is net × the code's percent;
- total and code: its GST is total × percent ÷ (100 + percent), and its net total − GST;
- net and total: its GST is total − net.

A GST worked out from the percent is rounded half away from zero to the currency's decimals at the target (2 for AUD and NZD); it is 0.00 for a Z, E, G or O code. An item with neither its net nor its total (its GST alone, or no figure) is refused as `missing_term` under the net's term (`ibt-131` for a line, `ibt-092` for an allowance, `ibt-099` for a charge), pointing at both, as the UBL would fail its schema first. A line allowance or charge with no amount is refused under its term, `ibt-136` or `ibt-141`. When all three are given, they must agree exactly (`arithmetic`, under the net's term). A figure worked out is in `report.derived`, at its pointer, with the pointers it comes from in `from` (a percent as its tax code's): the net under its business term, the GST as `tax.amount`. The total is never written, so it is never derived.

`toUbl` writes every given figure as given and checks it. A given figure is never rounded or moved:

- **Each item's GST** is within one unit of the GST's decimals of its net × its code's percent, rounded half away from zero to those decimals. The GST's decimals are the most any GST figure is given with (an item's, a row's or the GST total; with none, what the target allows), raised to the currency's ISO 4217 minor unit (or 2, where it has more) and lowered to what the target allows. That is 0.01 in AUD and NZD however given, 0.01 in BHD at 1.1.4 given with two decimals and 0.001 given with three, and 1 in JPY given in whole yen: never more than a cent an item, unless the currency has fewer decimals. A mix of decimals never widens the allowance. The GST has its net's sign or is 0.00 (and is 0.00 on a net of 0.00), and is 0.00 for a Z, E, G or O code. Otherwise it is refused at the item, naming its rate (ibt-152) or category (ibt-151).
- **Sums**: the line nets, less allowances and plus charges, equal the GST-exclusive total exactly (`ibr-co-13`); `ibr-co-10` to `ibr-co-16` are all exact. A missing sum of lines, allowances or charges is the exact sum; the net, GST and total are given.
- **Rows**: a row is its tax code's. Its taxable amount is the exact sum of the code's items' nets, less allowances and plus charges, and its GST within a minor unit an item of the sum of their GST. A rate whose rows are one code's is checked against its items, refused as `arithmetic` at the rows and their items: under PINT's row rule where it fires (`-08` for a base; 051 and `-09` for GST), else as `ibt-116` (base) or `ibt-117` (GST). So two rows for one rate that each repeat its sums are refused, and two standard-rated rows for one code are also refused as `ibt-118` (`invalid_value`). Two codes of one rate (a ledger's expense and capital codes at 10%, say) each have their own row, printed or added, and are written as one row, as UBL has one a category and rate: each printed row is first checked against its own code's items (`ibt-116`, `ibt-117`), and the row written is their sum, recorded in `report.derived` with every merged row's pointer in `from`. Where a printed row isn't its own code's sums, it is refused there alone: what reads it (the GST total less the printed rows, PINT's row rules on the row written, and `ibr-co-14`) follows from it, and isn't checked beside it. So S10 printed as 100.00 / 10.00 beside S10B with no row, and a GST total of 15.00, is written as one row of 150.00 / 15.00; a row printed as 150.00 / 15.00 for S10 alone is refused at it (`ibt-116`, `ibt-117`), as 150.00 isn't S10's nets. Rows for distinct codes of a zero category no item uses aren't merged: they are refused under the category's `-01` rule. `toJson` then reads one code for the rate: the figures round-trip, the ledger's split doesn't. PINT's `aligned-ibrp-s-08-aunz` also passes a standard-rated row within 1.00 of its rate's document charges less allowances, so it is named only where it fails both. A code in use with no printed row gets one, after the printed rows, recorded in `report.derived`: its taxable amount is the sum of its items' nets, and its GST that × its rate, rounded half away from zero to the currency's decimals. When one tax code with a rate above 0 has no printed row, that row's GST is the GST total less the other rows' instead (printed, or 0.00 for the zero categories; recorded with `/totals/tax` and the printed rows in `from`), when it is within a minor unit an item (the code's lines, allowances and charges) of base × rate; otherwise it is refused under `ibt-117` at the GST total, the printed rows' GST and the code's items. PINT's 051 and `-09` still hold that row within 1.00 of base × rate. Two such codes, even at one rate, each have base × rate. An added row's items' GST, where it differs from the row's by more than a minor unit an item, is refused under `ibt-117` at the items. A Z, E or G row whose code has no percent is written at 0, as its items are (`aligned-ibrp-048-aunz` needs a row's rate). The GST total is the rows' sum exactly (`ibr-co-14`), so beside an added row it is that row's GST, not its items' sum. Z, E, G and O have one row a category, as PINT sums them.
- **A printed amount due** is never rewritten: one that isn't the total less paid, plus rounding, is refused (`ibr-co-16`), whatever is printed beside it: a deposit, a carried balance, or a due of 0.00 on a receipt. No paid amount is worked out from them. No rounding amount (ibt-114) is ever derived; a printed one (cash rounding) is kept.

- **PINT A-NZ's own rules** for what `toUbl` writes:
  - an allowance or charge amount is its base × percent ÷ 100 within 0.02, when both are given (`aligned-ibrp-054`, allowances; `aligned-ibrp-055`, charges), and the base and percent are given both or neither (`-057`, `-058`);
  - a standard-rated item has a rate above 0 (`aligned-ibrp-s-05-aunz` for lines, `-06` for allowances, `-07` for charges), and a Z, E or G item a rate of 0 (`aligned-ibrp-z-05-aunz` to `-07`, and the E and G rules);
  - each row's GST meets `aligned-ibrp-051-aunz` as the validator runs it: with the rate rounded to a whole number (halves up), a rate of 0 needs a GST that rounds to 0, and any other is within 1.00 of the taxable amount × rate. A standard-rated row's GST is also within 1.00 of its taxable amount × rate (`aligned-ibrp-s-09-aunz`), with no exception for a rate under 0.5%;
  - an S row has S items (`aligned-ibrp-s-01-aunz`), and Z, E, G and O have one printed row each (`aligned-ibrp-z-01-aunz`, and the E, G and O rules);
  - a category O code has no rate: a rate of 0 is left out and recorded in `report.derived`; any other is refused as `invalid_value` under its rate's term (ibt-152 lines, ibt-096 allowances, ibt-103 charges, ibt-119 rows), since an O rate is never written and no PINT rule can fire;
  - a printed standard-rated row has a line, allowance or charge at its rate (`aligned-ibrp-s-08-aunz`);
  - a category O item or row can't be beside anything in another category (`aligned-ibrp-o-11-aunz` to `-o-14-aunz`): wherever an O row is written (for an O item, a printed O row or one in a tax total kept at the root), a row in another category gets `o-11`, and a line, allowance or charge in another category `o-12`, `-13` or `-14`. The breakdown counted is the one written: the printed rows, the rows added for items, and the rows of a whole `TaxTotal` kept at the root. Wherever O is in use, the written breakdown has exactly one O row (`aligned-ibrp-o-01-aunz`). A GST category kept anywhere else isn't a kind of kept fragment the library checks, and is refused under `unmapped` (see below). A tax total kept at the other root isn't written, and doesn't count. The output has its own tax total with a breakdown, so one kept at the root with a breakdown would be a second, and is refused under `aligned-ibrp-021`, whatever its categories. Nothing is moved to another category: that is for the caller to decide;

The currency isn't checked against the supplier's country.

A value outside the types, anywhere in the document, is refused at its pointer with `invalid_value`: `toUbl` never throws on any JSON value. (A function, a symbol, an object with no prototype or a cyclic object isn't JSON, and isn't covered. A value that contains itself, anywhere in the document, is refused under `type` at the pointer where the cycle closes, with nothing else read; one object given at two places, such as one address for two parties, is no cycle, and is read at each.) The rule is the business term the field belongs to, or `type` for a field with none (such as `references` as a whole). It covers `null`, or a value of the wrong type, in place of any object, list, string or boolean, and an allowance or charge `kind` other than `"allowance"` or `"charge"`. A figure given as anything but a string is `not_a_decimal`. A list entry of the wrong type, or one left out, is read as an empty one, so the others keep their pointers. An identifier's `value`, or an unmapped fragment's `path` or `xml`, that is left out is refused as `missing_term` at its pointer. An entry left out of a list (`undefined`, or a hole, which only an object given directly can have) is refused as `invalid_value`. A document that isn't an object is refused under `type` at the pointer `""`.

Nothing else is refused for a bad value alone. A value outside the types, a figure that isn't a decimal or has too many decimals, or a tax code that can't be used hides the checks that read it, and adds none: every other refusal is one the document would get with a good value in its place, with the same rule, reason and pointers. A bad figure on one item leaves the sums and the rows that don't include it tested, and a check that reads only categories, such as `aligned-ibrp-o-11-aunz`, still runs beside a bad figure. No check of an item's figures or tax reads a line's text, ids, country of origin, unit code or `ext`, or an allowance's or charge's reason: a bad tax or figure hides none of their refusals, and a bad one of them hides none of the item's.

A refusal points at the printed figures it came from: a figure that wasn't printed is replaced by those it was worked out from. A refusal about a tax code's category, rate or percent points at the code, in `tax_codes`.

#### Payment means

A means with an account and no code is written as a credit transfer (`30`). A credit transfer, code `30` or `58` given or derived, needs the account `id` (ibt-084): without one, `toUbl` refuses with `missing_term`. The rule is `aligned-ibrp-018` when the code is given and the id is missing or empty, `aligned-ibrp-016` when it is blank (spaces only), else `ibt-084`. A `BPAY` entry (`{ code: "BPAY", bpay: { biller_code, crn } }`) is written as [A-NZ Peppol Guidance Note 02](https://github.com/A-NZ-PEPPOL/Guidance-documents/blob/master/GuidanceNote02_Payment_Means_Code.md) shows: code `30`, the CRN as the payment id, the biller code as the account and `BPAY` as the branch. An empty or blank biller code (ibt-084) is refused with `missing_term` and rule `aligned-ibrp-016`. PINT does not require the CRN (ibt-083): a missing or blank one is left out, with no payment id. When every means written is BPAY, a `payment.reference` has no place, and is warned `W_NOT_WRITTEN` at `/payment/reference`. `toJson` reads that shape back as a `BPAY` entry. A means with nothing to write, no code, account, BPAY or wallet details, is refused at `/payment/means/N` as missing its code (ibt-081, `missing_term`). A payment reference (ibt-083) is written in a payment means: with no means given, it is refused at `/payment/means` the same way. A means' `text` is written as the payment means code's name.

A `wallet` (`{ network, chain_id?, token, token_contract?, address, memo? }`) is a digital wallet to pay into. It is written as code `ZZZ` (mutually defined), with the text `"<token> on <network>"` (ibt-082), the address as the account id (ibt-084), and the memo as the payment id (ibt-083) when the document has no `payment.reference`. The chain id and token contract have no place in PINT A-NZ and are not written; nor are the network and token when the means gives a `text`, nor the memo when there is a `payment.reference`. Each one given and not written is warned `W_NOT_WRITTEN` at its pointer. A blank `text` or `payment.reference` counts as none. A wallet with no network or token (`ibt-082`) or no address (`ibt-084`) is refused as `missing_term`; one given with a code other than `ZZZ`, or beside an account or BPAY details, is refused as `invalid_value`. `toJson` reads a `ZZZ` means back as given: its code, text, account and payment id.

```ts
const crypto = toUbl(
  {
    ...invoice,
    payment: {
      means: [
        {
          wallet: {
            network: "Ethereum",
            token: "USDC",
            address: "0x00000000000000000000000000000000000000a1",
          },
        },
      ],
    },
  },
  { target: "pint-aunz@1.1.4" },
);
crypto.ok &&
  crypto.xml.includes('<cbc:PaymentMeansCode name="USDC on Ethereum">ZZZ</cbc:PaymentMeansCode>'); // true
```

#### Amounts paid and due

A printed paid amount (ibt-113) and amount due (ibt-115) are given figures: written as given, never inferred or rewritten. A missing amount due is the total less paid, plus rounding.

### Light invoices

Some valid tax invoices are very light: a long description of the work, one price and an ABN. `toUbl` doesn't complete them: the software that reads the invoice, or a person, supplies the figures. Each gap is refused, naming the missing term.

- **No lines**: refused (`ibg-25`). No line is made from the totals.
- **No tax code**: a line with none is refused (`aligned-ibrp-050-aunz`, naming ibt-151). None is inferred from the GST shown, from a page that shows no GST, or from the supplier's country.
- **One figure**: a line that gives its total and its code has its GST worked out from the code's percent, and its net as total − GST (see [Line figures](#line-figures)). A line that gives only its GST is refused (`ibt-131`).
- **Missing totals**: the GST-exclusive total, GST total and total are required (`ibr-013`, `ibt-110`, `ibr-014`; `ibt-112` with no amount due either).
- **Countries**: a party's address and country are never taken from its ABN or NZBN. With no seller address the document is refused under `ibr-008`, with no seller country `ibr-009`, with no buyer address `ibr-010` and with no buyer country `ibr-011`. A printed country that differs from the one the party's ABN or NZBN implies is refused (`ibt-040`, `ibt-055`), not overwritten.

```ts
const plumber = toUbl(
  {
    ...invoice,
    lines: [{ name: "Cleared the blocked drain", total: "495.00", tax: { code: "GST" } }],
    totals: { total: "495.00" },
  },
  { target: "pint-aunz@1.1.4" },
);
!plumber.ok && plumber.refusals.map((r) => r.rule); // ["ibr-013", "ibt-110"]
```

### Refusals

When the document can't be written correctly, `toUbl` returns a refusal and no XML. It lists every problem, not just the first.

```ts
import { toUbl } from "@nexustech/au-einvoice";

const refusal = toUbl(
  { ...invoice, totals: { ...invoice.totals, total: "198.89" } },
  { target: "pint-aunz@1.1.4" },
);
if (!refusal.ok) {
  refusal.code; // "PEPPOL_RULES_FAILED"
  refusal.refusals[0].rule; // "ibr-co-15"
  refusal.refusals[0].kind; // "invoice_invalid"
  refusal.refusals[0].pointers; // ["/totals/total", "/totals/net", "/totals/tax"]
}
```

Each refusal has a `rule`, a `reason`, the JSON `pointers` it's about, and a `kind`. The `rule` is the PINT A-NZ rule the UBL would fail, such as `ibr-cl-01` for a self-billed type code or `aligned-ibrp-018` for a credit transfer with no account id; the message then names the business term. Where no rule would fire, because the term can't be written at all, the `rule` is the business term. Eight rules are neither a PINT rule nor a business term: `type`, for a value outside the types in a field with no business term, or a document that isn't an object (`invalid_value`), and for an unmapped fragment's `path` or `xml` left out (`missing_term`); `decimal`, for a figure that isn't a decimal string (`not_a_decimal`); `xml-char`, for a string with a character XML can't hold (`invalid_value`); `bookkee`, for the document's version, and for its `id` left out or blank (`missing_term`) or not a UUIDv7 (`invalid_value`): the id is the UUIDv7 Bookkee chose for the record, never made up here, and is not written to the UBL; `tax_codes`, for a fault in the codes list itself: a list left out or of the wrong type, a code with no or a blank id, a duplicate id, a code with no category, a GST code with no rate, an `other` code with no `pint_category` or a GST code with one, and an unused code's percent (a standard-rated code with none, or at 0 or below; a Z, E, G or O code at another rate); `tax.amount`, for an item that gives only its net; `options`, for an option 0.3 removed; and `unmapped`, for a kept fragment that can't be written as it is: one whose element isn't what its path names, an allowance or charge in it whose ChargeIndicator isn't true, false, 1 or 0, or a kept tax category that the document's category row would count (`invalid_value`).

- `invoice_invalid`: the invoice's own arithmetic is wrong. The totals formulas (ibr-co-10 to ibr-co-16) are tested exactly, as the validator tests them, so a cent off is refused; a line net may be up to 0.02 off (aligned-ibrp-053). A code's printed row must equal its items' nets exactly, and its GST within a minor unit an item (the -08 rules, 051 and the -09 rules where they fire, else ibt-116 and ibt-117). A Z, E, G or O row's GST must be zero exactly (aligned-ibrp-z-09-aunz, and e-, g- and o-09). The supplier must fix it.
- `structural`: something is missing or can't be written. A line has no tax code, an amount has more decimals than the currency allows, or there is no ABN or NZBN for an electronic address.

| `reason`                                                             | `kind`            | When                                                                                                                                                                                             |
| -------------------------------------------------------------------- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `arithmetic`                                                         | `invoice_invalid` | A totals formula fails, or a line net formula beyond its 0.02: the supplier's own arithmetic.                                                                                                    |
| `missing_term`                                                       | `structural`      | A required term is missing and can't be derived.                                                                                                                                                 |
| `missing_tax_category`                                               | `structural`      | A line, allowance or charge has no tax code.                                                                                                                                                     |
| `buyer_name_missing`                                                 | `structural`      | No buyer name is printed.                                                                                                                                                                        |
| `tax_not_gst`                                                        | `structural`      | A kept tax scheme or subtotal that would be written isn't GST (`aligned-ibrp-047-aunz`, or the item's rule). A kept subtotal is also refused under `-048-aunz`, and `-051-aunz` when it has tax. |
| `seller_address_missing`                                             | `structural`      | No ABN or NZBN for the seller's electronic address (ibt-034).                                                                                                                                    |
| `buyer_address_missing`                                              | `structural`      | No ABN or NZBN for the buyer's electronic address (ibt-049).                                                                                                                                     |
| `too_many_decimals`, `not_a_decimal`, `invalid_value`, `unsupported` | `structural`      | A value can't be written as it is, or the document type or version isn't supported.                                                                                                              |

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
- `W_TAX_CURRENCY`: the tax currency isn't the seller country's GST currency, AUD for an Australian seller and NZD for a New Zealand one ("The tax currency is NZD: an Australian seller's GST is accounted in AUD", at `/tax_currency/code`), or, with no tax currency, the invoice's currency isn't it ("The invoice is in USD with no tax currency: an Australian seller's GST is accounted in AUD, so give its tax total in AUD in tax_currency", at `/currency`). PINT A-NZ allows either, so nothing is refused for it. A seller in another country, or with none, isn't warned, and nor is an invoice in its seller country's currency with no tax currency, nor one that carries no GST: every category its lines, document allowances and charges, and breakdown rows use is `O` (out of scope), whatever its currency. It has no `rule`: it is the library's own. `toJson` warns it too, with the same detail.
- `W_UNMAPPED_NOT_PLACED`: an element or attribute kept from `toJson` that has no place in the output, or an element that isn't well-formed (a kept attribute that isn't well-formed is refused).

## Read UBL: toJson

```ts
import { toJson } from "@nexustech/au-einvoice";

if (result.ok) {
  const { document, report, files } = toJson(result.xml, {
    id: "019400a0-0000-7000-8000-000000000002",
  });
  document.number; // "INV-1004"
  document.lines?.[0]?.unit_code; // "EA"
  document.tax_codes; // [{ id: "S10", category: "GST", rate: "standard", percent: "10" }]
  document.lines?.[0]?.tax; // { code: "S10", amount: "17.99" }
  report.warnings; // []
  files; // []
}
```

`toJson` takes a string or UTF-8 bytes. It reads 1.1.3 and 1.1.4 the same way. It records the target in the report, and warns under that version's rules where 1.1.3 and 1.1.4 differ (`W_CURRENCY`, `W_AMOUNT_TRIMMED`, `W_ARITH_TOTAL`, `W_LINE_GST`): 1.1.4 unless `target` names 1.1.3. Pass `id`, the UUIDv7 Bookkee chose for the record, to set the document's id: an id that isn't a UUIDv7 is a `RangeError`. `toJson` invents no id, so with none the document has none, and `toUbl` refuses it at `/id` until one is given. `isUuidv7` tests one. Any document currency is read, as stated.

Bytes are read as UTF-8, whatever encoding the XML declaration names, as the validator reads them: ASCII declared as `ISO-8859-1` is read, and so is UTF-8 with an `é` declared as `ISO-8859-1`, as an `é`. Bytes that aren't valid UTF-8, such as an `é` stored as ISO-8859-1 or a UTF-16 file, are refused with `XML_NOT_WELL_FORMED`. A string has no bytes, so its declared encoding doesn't apply: it is read as given, whatever the declaration says.

It writes a 0.3 document:

- **Tax codes**: one code for each distinct category and percent the UBL uses, a percent printed two ways (`"10"` and `"10.00"`) being one: `S10` for S at 10%, `S12.5`, and `Z`, `E`, `G` and `O`. Its percent is written as its tax breakdown row prints it, else as its first item does; where it is printed more than one way, that is recorded in `report.derived` at the code's percent (`ibt-119`, or `ibt-152` with no row). A percent left out makes a code of its own. A code whose id is taken already gets `-2`, `-3` and so on.
- **Line GST**: UBL doesn't carry an item's GST, so `toJson` writes each item's `tax.amount`, and its `total`, the net plus that GST, when it has none. A Z, E, G or O item's GST is 0.00. For a standard rate, each item's GST is its own net × its code's percent, rounded half away from zero to the decimals `toUbl` checks it at: the most its breakdown and total GST are given with (with none, what the target allows), raised to the currency's ISO 4217 minor unit (or 2, where it has more) and lowered to what the target allows. It is never moved to meet the breakdown: each figure is what `toUbl` checks the item against, and the row is the supplier's, given. Each item's GST and total are recorded in `report.derived`. Where a code's row is more than one unit of those decimals an item off its items' GST (0.01 in AUD, 0.001 in BHD at 1.1.4 given with three decimals, 1 in JPY given in whole yen, as `toUbl` allows) (an allowance counts against it, a charge for it), which `toUbl` refuses, `W_LINE_GST` is warned at the row. A supplier that rounds once on the total, over many lines, can be that far off: the caller fixes those figures. A code with no percent, or an item with no net, gets no GST, with `W_LINE_GST` at its row or code.
- **Payment means**: a `ZZZ` means is read as given: its code, its text (the code's name), its account and its payment id. It isn't read back as a wallet.

It is tolerant. It warns instead of failing, and throws only a `PeppolXmlError` for XML it can't read (and a `RangeError` for an option that isn't valid). A line or GST tax row with nothing it reads is kept as an empty one, never dropped, so the pointers after it keep their place. A warning that comes from a PINT rule names it in `rule`, such as `ibr-co-15`, so you can filter on that rather than on the text.

- `W_ARITH_TOTAL`: the totals don't add up (any gap is reported: the validator tests them exactly), or a breakdown row fails its rule, which the detail names, with the same checks as `toUbl`: a Z, E, G or O row whose taxable amount isn't exactly its category's line nets (`aligned-ibrp-z-08-aunz`, and e-, g- and o-08), or whose GST isn't zero (`-09`); a standard-rated row more than 1.00 from its line nets, or whose rate no item uses (`aligned-ibrp-s-08-aunz`); a row with a rate whose GST fails `aligned-ibrp-051-aunz` as the validator runs it, and a standard-rated row whose GST isn't within 1.00 of its taxable amount × rate (`aligned-ibrp-s-09-aunz`). The document total is checked against the tax total `ibr-co-15` reads, which needn't be the one mapped: at 1.1.4 the first in the document currency, and at 1.1.3 the first tax total, which fails the rule when it is in another currency. A tax total of another tax, such as WET, is never in the document total.
- `W_ARITH_LINE`: a line net isn't quantity × price ÷ base quantity + charges − allowances, within 0.02 (aligned-ibrp-053).
- `W_GST_RATE`: a standard-rated code isn't at the seller's country's standard rate: 10% for an Australian seller, 15% for a New Zealand one. A seller in another country, or with none, isn't warned.
- `W_TAX_CURRENCY`: the tax currency read isn't the seller country's GST currency, or there is none and the document currency isn't it, as `toUbl` warns it (above).
- `W_UNMAPPED_REFUSED`: a kept fragment (in `unmapped`) that the UBL 2.1 schema refuses on its own, or that carries a tax category, a tax scheme, a percent, an amount or other figure, a date or a code, and isn't one of the kinds the library checks against the rules that fire on it. It's kept as received, at its fragment's pointer, under the rule `unmapped`: `toUbl` refuses it there, since the library can't vouch for a figure it doesn't check. How many of one stand beside its siblings isn't judged here, as that needs the written document: two kept issue times, or two root `ext:UBLExtensions`, are kept with no warning, and `toUbl` refuses each under `unmapped`. The kinds checked are a tax total in another currency and its subtotals, a second or blank tax currency code, a base quantity, a line's price discount, item classifications, line document references, a second description code in the invoicing period or one in a line's period, the payee and the tax representative, additional document references, and a category in a scheme other than GST. A document allowance or charge can carry a second tax category, which passes the schema and the validator, but the JSON holds one: `toJson` reads the first, and keeps the second in `unmapped`, which `toUbl` writes back in place. Where the second is a standard rate in GST at another percent (`S`), and reading the first fails the tax checks, such as the breakdown's sums, `toUbl` refuses it at the fragment and the allowance's or charge's code under `ibt-095` (`ibt-102` for a charge) instead of under those checks, saying so: "Document allowance 1 has two tax categories, and reading the first, S 20%, fails the tax checks: the JSON holds one category an allowance, so it is refused". That is the library's own limit, since writing it by the other category would be the library's choice. Where reading the first holds, it is written with both.
- `W_TAX_CATEGORY`: a GST category a line, allowance or charge uses with no breakdown row for it in any tax total (`aligned-ibrp-s-01-aunz`, and e-, g-, o- and z-01), or a tax category PINT A-NZ doesn't use. A kept one (in `unmapped`, such as a second category in another scheme) is warned at its fragment's pointer under `aligned-ibrp-cl-01-aunz`, the rule `toUbl` refuses it under. It's kept as a code with `category: "other"` and its `pint_category`, read with outer XML whitespace (space, tab, CR, LF) aside only, so `S` and a no-break space isn't `S`. Also a line with more than one tax category (aligned-ibrp-059): the GST one is read, the others are kept as received, and `toUbl` refuses them. And a document allowance or charge with another category, kept as received, that is a row's category: PINT's row rules count it in that row too, which `toJson` doesn't sum, so its own sum of that row (-08) isn't warned. `toUbl` reads the row rules on the written document with it counted, and refuses it under the rule only where the row then fails.
- `W_TAX_NOT_GST`: a tax subtotal that isn't GST, such as WET or LCT, or one whose category isn't S, Z, E, G or O. It's kept whole, as received, in `unmapped`, out of `taxes`, wherever it is: beside a GST breakdown, in a tax total of its own, or as the only breakdown, when `taxes` holds no row. A row in another scheme is never read as GST. A GST subtotal in a category PINT A-NZ doesn't use is kept the same way beside a GST breakdown; with none printed, it is read into `taxes`, warned, and its code is refused (`aligned-ibrp-cl-01-aunz`). With only rows in another scheme in the GST tax total, the breakdown was printed, so `toUbl` adds no GST row: it writes them as received and names what PINT fires there, under `aligned-ibrp-047-aunz`, `-048` and `-051` at each, `ibr-co-14` over every row, and a category's `-01` rule (`aligned-ibrp-s-01-aunz` and the rest) at its items where no row, in any scheme, is in it. The GST tax total is read wherever it sits among those in the document currency. `totals.tax` is copied as printed. When it is the GST rows plus these other taxes, that's not an ibr-co-14 gap. When the document total also includes a tax total of their own, that's not an ibr-co-15 gap. A line's, document allowance's or charge's tax scheme that isn't GST is warned too (aligned-ibrp-050-aunz, -037-aunz, -032-aunz), at its `tax`, and so is a breakdown row's: the scheme is kept as received in `unmapped`, never read as GST, and `toUbl` refuses it (`tax_not_gst`). The item keeps its category and percent, and still counts in its row's base, as PINT's row rules count it whatever its scheme. GST is read as the validator reads it, in any case and with outer XML whitespace (space, tab, CR, LF) aside; a blank scheme, or one with no ID, isn't GST, and a subtotal with one is kept out of `taxes` like another tax. Of an item's categories, the one in GST is read. Another beside it on a document allowance or charge is kept with no warning and written back, and so is a category on a line's own allowance or charge. `toUbl` reads PINT's category rules on each such kept category, on a kept price discount, and on a whole document allowance or charge kept: the category in use needs its row (`-01`), an allowance's or charge's GST category its rate (`-06`, `-07`), a row's base counts a document allowance or charge in any scheme (`-08`), no other GST category stands beside an O row (`aligned-ibrp-o-13-aunz`, `-14`), and a category has one exemption reason at most (`ibr-sr-61`). Each one that fails is refused at the fragment under its rule; one that fails only with two kept together is refused at each of them. A row in another scheme also fails the GST rate rule (`aligned-ibrp-048-aunz`) and, unless its tax amount is zero, the GST amount rule (`aligned-ibrp-051-aunz`); each is warned. Its figures aren't checked against the GST rows' sums (`-08`, `-09`), which read GST rows only, and the tax total beside it is the sum of every row in it, its own included (`ibr-co-14`).
- `W_CURRENCY`: a tax total in another currency (the tax accounting currency) with a tax breakdown, which PINT A-NZ doesn't allow (aligned-ibrp-021). It's kept as received: the tax currency code is still read into `tax_currency.code`, with no `amount`, and only the document currency's tax total is read into `totals.tax`. Also an amount in a currency other than the document's, wherever ibr-126 tests it (a kept amount too, such as a price discount's; `PaidAmount` and `PerUnitAmount` at 1.1.4, the default): its `currencyID` is kept as received. A document currency code padded with whitespace is warned once, under ibr-126: PINT A-NZ compares it as printed with every amount's `currencyID`.
- `W_AMOUNT_TRIMMED`: an amount padded with whitespace that PINT A-NZ reads as part of it: aligned-ibrp-005, which counts the characters after the point (a price aside), and on a monetary total or the tax total's amount ibr-091 or ibr-121 to ibr-125, which at 1.1.4 refuse any whitespace. It's read trimmed; the detail names every rule the source fails, at the target given, or at either.
- `W_IDENTIFIER`: an electronic address, party identifier or company id whose `schemeID` is `0151` and that isn't an ABN of 11 digits with its check digit (ibr-120), or `0088` and isn't digits with a GS1 check digit (ibr-068). It's read as given, under the code's scheme: `0151` is `AU:ABN`, and `0088` is `NZ:NZBN` when it has an NZBN's shape (13 digits, 94 first), else `GLN`, whatever its check digit. An identifier is trimmed of XML whitespace only (space, tab, CR, LF), so one padded with another character, such as a no-break space, is read and warned as given.
- `W_NOTE`: more than one note (ibt-022) at the root, which PINT A-NZ refuses (ibr-sr-51, at 1.1.3 and 1.1.4). Every note element is counted, a blank one too, as the validator counts them. Each note with text is still read into `notes` as given, at `/notes`; `toUbl` joins them into one note.
- `W_LINE_GST`: an item's GST can't be worked out, or a code's row is more than one minor unit an item off its items' GST. See above.
- `W_SELF_BILLING`: a self-billed document. It can be read but not written back.
- `W_CUSTOMIZATION`: a CustomizationID that isn't PINT A-NZ billing.
- `W_CHARGE_INDICATOR`: a ChargeIndicator that isn't `true` or `false`. `1` and `0` are read as `true` and `false`, warned under ibr-082, which PINT A-NZ 1.1.4 runs. Any other value, or none, isn't read: the allowance or charge is kept whole, as received, out of the totals.
- `W_PAYMENT_ID_VARIES`: payment means that quote different payment references; the first is mapped.
- `W_ATTACHMENT_NOT_BASE64`: an embedded attachment that isn't valid base64, kept as printed.
- `W_BASE_QUANTITY`: a base quantity in a unit other than the quantity's (ibr-088), or one that isn't a decimal above zero (ibr-087). The second is kept as received in `unmapped`.

A party's GST id is kept as received (`"ABN 51 100 000 170"` stays as it is), for the seller and the buyer. An ABN with a GST branch number (14 digits, spaced or not, the first 11 a valid ABN) is kept whole, as an `AU:ABN` id.

Elements it can't map are kept in `ext["org.peppol"].unmapped`, each as a path and its XML. `toUbl` puts them back where they were. So UBL → JSON → UBL keeps every business term. `toUbl` writes a kept fragment only if it is one of the kinds the library checks (`src/kept-fragments.ts`): a tax total at the root (other than the tax currency's, which is `tax_currency`), a second or blank tax currency code, a line's base quantity, a second description code in the invoicing period or one in a line's period, a line item's commodity classification, a line's document reference, the payee and tax representative parties, an additional document reference, a line's price discount, and a fragment in a tax scheme other than GST. Any other kept fragment that carries a tax category, a tax scheme, a percent, an amount or other figure, a date, a code or an indicator is refused under the rule `unmapped` (`invalid_value`), placed or not, because the library can't vouch for a value it doesn't check; one that carries none of these (a name, a note, an accounting cost) is written back as kept. So is an element other than the one its path names, which would be written in the wrong place. Among the kept non-GST fragments, an allowance or charge with a ChargeIndicator that isn't `true`, `false`, `1` or `0`, which the schema refuses, is refused under `unmapped`, and so is a tax category kept on a document allowance or charge, or in a whole one kept, that is a row's category: PINT's row rules (-08) count the allowance or charge in that row too, whatever its scheme, which the library doesn't sum, so it refuses this rather than write a row it can't check; a category that is the item's own again (and, for S, at its percent) adds nothing, and is written back. A kept category whose ID isn't S, Z, E, G or O is refused under `aligned-ibrp-cl-01-aunz`, whatever its scheme. A kept price discount whose ChargeIndicator is `1` or `0` is refused under `ibr-082` when writing for 1.1.4, which tests it as `true` or `false`, and one whose indicator isn't `false` under `ibr-083`, at both targets.

`toUbl` checks a kept element where it is placed against the rules PINT A-NZ tests on it there, read on the document as written, and refuses one that fails under the rule that fires, at its kept fragment. `src/kept-rules.ts` lists the rules evaluated at each place, and `src/kept-checks.ts` evaluates them, as the validator does at each target:

- a tax total at the root: its amounts' currency codes and decimals (`ibr-cl-03`, `aligned-ibrp-005`, `ibr-124`, with each currency's own decimals at 1.1.4 and two at 1.1.3), and, read beside the tax currency `tax_currency` writes, one tax total with no breakdown exactly when there is a tax currency (`aligned-ibrp-022`), a total in the tax currency (`ibr-053`), with the same sign as the document's (`ibr-084`), and one total in each currency at 1.1.4 (`ibr-sr-65`, `ibr-sr-66`). A refusal of one of these that the tax currency's own figures share is at their `tax_currency` pointers too, and they are read so whenever a tax total is kept, placed or not (one on a line that isn't there, say), so a kept total never hides the tax currency's own refusals;
- a tax currency code at the root: `toJson` reads the first into `tax_currency.code`, and keeps one only when it is a second, which the schema refuses (under `unmapped`, "A kept tax currency code is a second one: the UBL schema allows one", one refusal for them all), or blank, which is refused under `ibr-cl-05` ("The kept tax currency, \"\", isn't an ISO 4217 code") and, at 1.1.4, `ibr-079`, beside the tax total rules above, as the validator fires them. A code on the list given as a kept fragment belongs in `tax_currency`, and is refused under `unmapped` saying so;
- a second description code in the invoicing period (the first is `period.tax_point_code`): 3, 35 or 432 (`aligned-ibrp-cl-02`), one of them (`ibr-sr-49`), and not beside a tax point date (`aligned-ibrp-006`); and a line period's description code beside its dates: 3, 35 or 432 (`aligned-ibrp-cl-02`; the other two read the document's period only);
- a line item's commodity classification: a list (`ibr-065`) on UNCL 7143 (`ibr-cl-13`);
- a line's document reference: one of type 130 (`aligned-ibrp-060`, `ibr-089`), one of another type at 1.1.4 (`ibr-sr-68`), and its scheme (`ibr-cl-07`);
- an additional document reference: an id (`ibr-052`), of type 130 (or 50 on a credit note), or with neither a type nor a scheme (`aligned-ibrp-sr-43`), one description (`ibr-sr-33`), none and no attachment on type 130 (`ibr-071`, `ibr-072`), one of type 130 and one of type 50 (`ibr-078`, `ibr-090`), and an attachment's media type and file name (`ibr-075`; an attachment that isn't base64 fails the schema, below);
- the payee: a name, and a party other than the seller (`ibr-017`), one name, identifier other than SEPA and legal registration (`ibr-sr-19`, `ibr-105`, `ibr-106`), and its identifiers' schemes and formats;
- the tax representative: a name (`ibr-018`, one of them at 1.1.4, `ibr-sr-22`), an address (`ibr-019`) with a country (`ibr-020`, `ibr-cl-14`) and one address line (`ibr-sr-55`), a tax identifier (`ibr-056` at 1.1.3, `aligned-ibr-006-aunz` at 1.1.4; one of them, in one tax scheme, at 1.1.4: `ibr-sr-23`, `ibr-sr-64`), and its identifiers' formats;
- a line's price discount: in the document's currency (`ibr-126`), its base less its amount the line's price (`aligned-ibrp-004`), a base of zero or more (`ibr-028`), and one of them (`ibr-111`).

The kept fragments are checked whatever else is refused: a refusal of the document's own fields hides none of theirs. What the schema refuses in a kept fragment is refused under `unmapped`, and alone among the kept refusals: the validator runs no schematron on a document the schema fails, so the rules beside it aren't named. Each kept fragment is judged against the UBL 2.1 schema (`src/xsd.ts`): an element its parent can't hold (a project reference on a credit note), a child it can't hold, too few or too many of one, children out of schema order, an attribute not declared there or a required one left out, a value not of its type (a time as `hh:mm:ss`; a date with no year 0000). Where it is written, too many of it beside its siblings, with what the library writes from the document's fields, is refused too (a second order reference beside the one written, say, or a second `ext:UBLExtensions` at the root). A kept fragment is written as it is inside, never reordered. A kept attribute is written only if it is exactly one well-formed attribute with the name its path gives, read the same way for the checks and for writing; anything else is refused under `unmapped`, and a value referring to a character XML can't hold under `xml-char`.

A kept attribute in a namespace is named in its path, and in its XML, as `@xml:name` in the xml namespace and `@Q{uri}name` in any other: a root `xsi:schemaLocation` is kept as `/Invoice/@Q{http://www.w3.org/2001/XMLSchema-instance}schemaLocation`, its XML `Q{http://www.w3.org/2001/XMLSchema-instance}schemaLocation="…"`. An `xsi:schemaLocation` of namespace and location pairs, and an `xsi:noNamespaceSchemaLocation`, are written as received, on any element, with `xmlns:xsi` declared once on the root, whatever prefix the received document gave it; no `xmlns:xsi` is written when none is kept. `xml:` is never declared. The schema declares no other foreign attribute on a UBL element, so what stays refused under `unmapped`, with the schema's reason, is: an `xml:lang` or any other namespaced attribute on a UBL element, or on the root or an extension wrapper (`ext:UBLExtensions`, `ext:UBLExtension`, `ext:ExtensionContent`); `xsi:nil`, as no UBL element is nillable; an `xsi:schemaLocation` that isn't pairs; and any other `xsi:` name. A path naming an attribute any other way, such as `@foo:languageID` with a prefix of its own, isn't one `toUbl` writes, and is refused under `unmapped` too. Extension content is checked only in part. What is checked: the `ext:` wrappers and elements (their attributes, children and order), that `ext:ExtensionContent` holds one element (its apex) in a namespace other than no namespace or the extension one, a cbc or cac element in the library's tables, wherever it is inside, and an `xsi:schemaLocation` that isn't pairs or an `xsi:type` anywhere. Everything else there is written as received without a check, though the schema reads the content laxly and the validator judges what it has a declaration for: a cbc or cac element missing from the library's tables, signature content (the sig, sac, sbc, ds and xades namespaces), and an element in the Invoice-2 or CreditNote-2 namespace ([#64](https://github.com/nexustech-au/peppol/issues/64)). An `xml:lang`, an `xsi:nil` or an unknown `xsi:` name on an element no schema declares is written as received, as the validator takes it. An `xsi:type` anywhere is refused too, as a limit of the library (see Versions). A document that binds a prefix, or the default namespace, to the xmlns namespace, or the default namespace to the xml one, isn't well-formed: `toJson` throws `XML_NOT_WELL_FORMED`.

The PINT A-NZ rules that cap how often an element occurs (`ibr-099`, `ibr-101`, `ibr-112`, `ibr-066`, `ibr-067`, `ibr-107`, `ibr-108`, `ibr-sr-28`, `ibr-sr-32`, `ibr-sr-34`, `ibr-sr-38`, `ibr-sr-53`, `ibr-sr-62` and `aligned-ibrp-065`) are counted on the written document (`src/kept-counts.ts`), and one a kept fragment makes fail is refused under its rule at that fragment: a second line note kept beside the line's own fails `ibr-sr-34`. So, from `src/kept-exists.ts`, is a rule that needs an element beside a kept one: an invoicing period with no start date, end date or description code (`ibr-co-19`), a party tax scheme with no company identifier (`ibr-sr-57`), and an item attribute with no name or value (`ibr-054`). And, from `src/kept-values.ts`, each amount and date in a kept fragment is read for its form: an amount's decimals (`aligned-ibrp-005`: two at 1.1.3, the currency's minor unit at 1.1.4), its currency code (`ibr-cl-03`) and that it is the document's currency (`ibr-126`), a date's ten characters `YYYY-MM-DD` with no spaces or time zone (`ibr-073`), and a tax point date beside an invoicing period description code (`aligned-ibrp-006`). At 1.1.4 a paid amount and a per-unit tax amount are read for their currency too, and a payment's received date and an instalment's due date for their form; and a tax representative's tax scheme isn't `ibr-sr-57`'s there. That also includes a second payee, tax representative or tax currency code, an attachment that isn't base64 or has no media type, an empty amount, quantity, number, indicator or date, and a kept time (such as the issue time, which `toJson` always keeps) that isn't one as the schema reads it: `hh:mm:ss`, with optional fractions of a second and time zone, and `24:00:00`. A valid one is written as given. A kept tax exemption reason or reason code on a standard or zero-rated GST breakdown row is refused under `aligned-ibrp-s-10-aunz` or `aligned-ibrp-z-10-aunz`. Any kept element with an empty element in it is refused under `ibr-079`, except where the validator doesn't test it there: 1.1.3 doesn't for an identifier under a scheme with a format rule, an attached document, a line's document reference type, or a line item's classification code or standard identifier, or the tax currency code; and at 1.1.4 an empty identifier fails `ibr-079` alone, not its scheme's format rule.

Embedded files are listed in `document.attachments` with their SHA-256. Their bytes are in `files`, for you to store.

### Reading the XML yourself

`parseXml` is the reader `toJson` uses, with the same limits and safety checks. It returns a namespace-resolved tree, so you can compare a document before and after a round trip without an XML parser of your own. `childElements`, `textOf` and `attr` walk the tree, and `UBL_NAMESPACES` holds the UBL namespace URIs. It takes a string or UTF-8 bytes: anything else, such as `null` or a number, throws a `PeppolXmlError` with `XML_NOT_WELL_FORMED`.

```ts
import { childElements, parseXml, textOf, UBL_NAMESPACES } from "@nexustech/au-einvoice";

if (result.ok) {
  const root = parseXml(result.xml);
  root.local; // "Invoice"
  const id = childElements(root).find((el) => el.ns === UBL_NAMESPACES.cbc && el.local === "ID");
  id && textOf(id); // "INV-1004"
}
```

## Validation-only mode

A supplier with no ABN or NZBN can't send on Peppol: there is no seller address (ibt-034). You may still want to check the rest of the invoice. With `validationOnly: true`, `toUbl` writes the UBL without the seller's address (ibt-034) and legal registration (ibt-030). It never writes a placeholder country. When the seller's country isn't known, the seller's postal address holds only what is printed, and is left out when nothing is.

`ignorable` lists the failed assertions a validator may ignore. Each has a `rule`, and may have a `location` prefix. Use `isIgnorableFailure` to test a validator's failure against it. Or hand the list to the Rust validator, [`nexustech-peppol`](https://crates.io/crates/nexustech-peppol), as it is: `validate_ignoring`, or `peppol-validate --ignore <file>` with the list saved as JSON. Every other failure stands.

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

Each list has `id`, `name`, `source`, `version`, `complete`, `codes`, `has(code)` and `label(code)`. For a list PINT A-NZ checks codes against (`ISO4217`, `ISO3166`, `UNCL5189`, `UNCL7161`, `UNCL4461`, `REC20` and `EAS`), `has` accepts exactly the codes PINT A-NZ accepts at either target, 1.1.3 or 1.1.4: a code only 1.1.4 lists, such as the address scheme `9960`, is accepted. `toUbl` refuses a code under the target's own list. `codes` gives the labels; when `complete` is false (`REC20`, which labels 38 common units of the 2,162 PINT A-NZ lists), `has` accepts codes that have no label, and `unitLabel` gives such a code as itself. `unitCodeFor` maps printed text to a code by the labelled codes and its aliases only, so a printed word such as `KGS` reads as kilograms (`KGM`), not as the code `KGS`.

| List                      | Holds                                     | Source                                                                                                                                                                                         |
| ------------------------- | ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `UNCL1001`                | Invoice and credit note type codes        | UN/EDIFACT UNTDID 1001                                                                                                                                                                         |
| `UNCL5305`                | Tax categories S, Z, E, G and O           | UN/EDIFACT UNTDID 5305                                                                                                                                                                         |
| `ISO4217`                 | Currencies, with `currencyMinorUnits`     | ISO 4217                                                                                                                                                                                       |
| `EAS`                     | Electronic address schemes                | European Commission, Electronic Address Scheme code list                                                                                                                                       |
| `UNCL4461`                | Payment means                             | UN/EDIFACT UNTDID 4461, with Z01 to Z08 from the PINT A-NZ specification's UNCL4461 code list page (Billing v1.1.3, https://docs.peppol.eu/poac/aunz/pint-aunz/trn-invoice/codelist/UNCL4461/) |
| `UNCL5189` and `UNCL7161` | Allowance and charge reasons              | UN/EDIFACT UNTDID                                                                                                                                                                              |
| `REC20`                   | Units, with `unitCodeFor` and `unitLabel` | UNECE Recommendations 20 and 21                                                                                                                                                                |
| `ISO3166`                 | Countries (ISO 3166-1 alpha-2, 1A, XI)    | ISO 3166                                                                                                                                                                                       |

`ICD` is the set of ISO 6523 ICD codes PINT A-NZ accepts for a scheme (ibr-cl-10, -11, -21 and -26) at either target, such as `0160` for a GTIN.

The labels are written from the sources in the table. The codes are the ones PINT A-NZ accepts at each target, kept once in `pint-code-lists.ts`, which is written from the European Commission's EN 16931 code lists (values v17b, and v18 for 1.1.4's ICD list) and the PINT A-NZ specification's code list pages (eas and UNCL4461), each list citing its own. None is copied from OpenPeppol's validation artefacts, and a test checks each list against the lists the validator's rules use.

## Participant ids

```ts
import { isValidEndpoint, parseParticipantId, participantId } from "@nexustech/au-einvoice";

participantId("0151", "ABN 51 824 753 556"); // "0151:51824753556"
parseParticipantId("iso6523-actorid-upis::0088:9429000000017"); // { scheme: "0088", value: "9429000000017" }
isValidEndpoint("0151", "12345678901"); // false
isValidEndpoint("9925", "BE0123456789"); // "unknown"
```

`participantId` and `parseParticipantId` take no target: a scheme is known when either PINT A-NZ version lists it (`EAS.has`). They throw a `ParticipantIdError` with a `code`: `MALFORMED`, `UNKNOWN_SCHEME` or `INVALID_VALUE`. `isValidEndpoint` checks ABNs and GLNs (NZBNs are GLNs). For other schemes it says `"unknown"`, never `true`.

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

Pass `maxBytes`, `maxDepth` or `maxElements` to `toJson` (or `parseXml`) to change the limits. Each is a positive whole number (a safe integer); one left out keeps its default. Any other value, such as `0`, `-1`, `1.5`, `NaN`, `"100"`, `null`, `1n` or an object, is a `RangeError`: a limit is never switched off. Every value `toUbl` writes is escaped. A value with a character XML can't hold is refused.

## Line net test vectors

`vectors/line-net.json` (CC0, imported as `@nexustech/au-einvoice/vectors/line-net.json`) lets another implementation, in another language, check its line arithmetic against this one.

- **`refused`**: what `toUbl` refuses, under `term`: a line with no price whose net ÷ quantity isn't exact, as missing its price (ibt-146), and a negative price, given or worked out from a given quantity (ibr-027, with its `reason` and `pointers`).
- **`check`**: PINT A-NZ rule aligned-ibrp-053, the same in 1.1.3 and 1.1.4. A line's net must be within 0.02 of quantity × price ÷ base quantity + line charges − line allowances. The arithmetic is exact decimal with no rounding, and the base quantity defaults to 1. Each case gives the `quantity`, `price`, optional `base_quantity`, `allowances` and `charges`, the `net`, and whether it should `pass`.
- **`price`**: the quantity and price `toUbl` writes for a GST-exclusive line. Each case gives the Bookkee `line` and what is `written`:
  - an amount-only line gets quantity 1, or −1 for a negative amount;
  - a line with no price gets the gross × the base quantity ÷ the quantity, when that is exact in at most 6 decimals, at the fewest decimals from 2;
  - a line with a price and no quantity gets quantity 1, or −1 for a negative net;
  - a printed price is kept.

The expected results were worked out independently with exact fractions. Two sets of tests keep the file honest:

- the Rust crate's tests run every `check` case, and every written `price` line, through the official Schematron on both releases;
- this package's tests run every `price` and `refused` case through `toUbl`, and every `check` case through its line net check and `toUbl`, which refuses a failing one (aligned-ibrp-053).

## Versions

| Version         | Status                                                                                                     |
| --------------- | ---------------------------------------------------------------------------------------------------------- |
| PINT A-NZ 1.1.3 | Current. Written and read when `target` names it.                                                          |
| PINT A-NZ 1.1.4 | The default. Mandatory from 8 March 2027. For now it is published only on test-docs.peppol.eu, as a draft. |

Both versions use the same specification id (`urn:peppol:pint:billing-1@aunz-1`), so the UBL `toUbl` writes is the same for both. The target matters to the validator, which runs that version's rules. The test suite converts every official 1.1.3 and 1.1.4 example, and checks that each comes back with the same business terms.

`toUbl` refuses only what the target's validator fails, with these limits of its own at 1.1.3, where it refuses what 1.1.3's validator passes:

- `ibr-co-14` on a credit note. 1.1.3's rule names the credit note's tax total `Taxtotal`, so its check never runs there. The library applies PINT A-NZ's rule anyway: a credit note whose tax total isn't its breakdown's sum, given or kept, is refused under `ibr-co-14` at both targets, and `toJson` warns it. At 1.1.3 the message says the library applies it.
- Two legal registration identifiers for one party, refused at 1.1.3 under `ibt-030` (seller) or `ibt-047` (buyer), and at 1.1.4 under `ibr-100` or `ibr-103`.

And one at both targets: a kept `xsi:type`, on any element or in extension content, is refused under `unmapped`, and `toJson` warns it. It may be valid UBL (`xsi:type="InvoiceType"` on the root passes), but its value is a type name read against the received document's prefixes, which aren't kept, so written it could name another type, or none.

Invoices and credit notes are supported. `type` is `invoice` (380), `credit_note` (381), `debit_note` (383) or `other`, whose UNCL1001 code is the top-level `type_code`; any other `type` is refused at `/type` (`ibt-003`). `type` `other` with no `type_code` is refused under `ibr-004`, and a `type_code` with any other type under `ibt-003`, at `/type_code`, as it applies only to `other`. Self-billing, orders and despatch advice are not supported: `toUbl` refuses a self-billed type code (389, 261, 527) as `unsupported` (ibr-cl-01), and any other type code that PINT A-NZ does not allow on an `Invoice` or `CreditNote` as `invalid_value` (ibr-cl-01).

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
