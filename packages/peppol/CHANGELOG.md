# Changelog

## 0.3.0 (unreleased)

Changes since 0.2.1.

### Breaking changes

`toUbl` reads the Bookkee JSON 0.3 document, checks the figures it is given and refuses what PINT A-NZ would refuse. It no longer completes, repairs or estimates a figure (issues [#12](https://github.com/nexustech-au/peppol/issues/12), [#41](https://github.com/nexustech-au/peppol/issues/41), [#42](https://github.com/nexustech-au/peppol/issues/42) and [#43](https://github.com/nexustech-au/peppol/issues/43)).

- **The code lists hold the codes PINT A-NZ accepts.** Each exported list PINT A-NZ checks codes against takes its codes from `pint-code-lists.ts`, which is written from the publishers' lists for each target, so there is one copy of them. These are `ISO4217`, `ISO3166`, `UNCL5189`, `UNCL7161`, `UNCL4461`, `REC20` and `EAS`, and `ICD`. `has` accepts exactly the codes PINT A-NZ accepts, and `codes` gives the labels. Of these, only `REC20` is `complete: false`: it labels only some of the codes it accepts. (`UNCL1001` and `UNCL5305`, which PINT A-NZ doesn't check this way, still hold only the codes this package uses.)
  - `ISO4217` adds `CNH` (Renminbi, offshore; 2 decimals).
  - `UNCL4461` drops `69` and adds `98` and PINT's `Z01` to `Z08`.
  - `UNCL7161` adds `PRV` (price variation), and is complete.
  - `EAS` adds `0154`, `0158`, `0177`, `0218`, `0221`, `0230`, `0235`, `0240`, `0242`, `0244`, `0245`, `0246`, `0248` and `9960` (1.1.4), and is complete. `participantId` and `parseParticipantId` accept these schemes.
  - `REC20.has` accepts every unit code PINT A-NZ lists, not only the labelled common ones; `unitLabel` gives the code itself for one with no label, as before. `unitCodeFor` is unchanged: printed text maps to a labelled code or by its aliases, never to another listed code, so `KGS` is still `KGM`.
  - `has` accepts a code either target lists; `participantId` and `parseParticipantId` take no target. `toUbl` checks each code against the target's own list. The warning `W_UNIT_CODE` (a listed unit code with no label here) is removed: such a code is written as given, with no warning.
- **The document is version 0.3.** `bookkee` must be `"0.3"`, and is read first: a document with none, or another, is refused under the rule `bookkee` (`missing_term`, `unsupported`, or `invalid_value` when it isn't a string), and nothing else in it is read, whatever its shape. `toJson` writes 0.3.
- **Removed keys are refused, not ignored** (`invalid_value`, at the key): the document-level `bookkeeping` (rule `type`), `lines[].item` (`ibg-31`), an item's or row's own `category`, `rate` or `percent` (its tax category term), and `totals.prices_include_tax` (`ibg-22`). So are the removed options `ownAbn`, `ownName` and `id` (rule `options`, with no pointer, one refusal each). Unknown options are ignored.
- **Blank strings.** A blank or spaces-only number, issue or due date, party name, buyer reference, purchase order, line name or payment terms is read as left out, and refused where it is needed. A blank tax code, row code or code id is refused at it (`missing_term`).
- **Rules named as they fire.** A refusal's `rule` is the PINT rule the UBL would fail, with the business term in the message: no buyer name `ibr-007`; no buyer reference and no purchase order `aligned-ibrp-003`; no line name `ibr-025`; no ABN or NZBN for the buyer's address `ibr-080`, or the seller's `ibr-081`; an amount due with no due date or terms `aligned-ibrp-061`; an electronic address with no value `ibr-080`, `ibr-081`; a line, document allowance or charge with no code, or a blank one, `aligned-ibrp-050-aunz`, `-032-aunz`, `-037-aunz`; an ABN or NZBN address or identifier that isn't valid, or isn't its digits, `ibr-120`, `ibr-068`; no seller name `ibr-006`; no document type `ibr-004`; no seller or buyer country `ibr-009`, `ibr-010`; no GST-exclusive total or total `ibr-013`, `ibr-014`. Where the UBL would fail its schema first, the term is named: no number `ibt-001`; an item with no net `ibt-131`, `ibt-092` or `ibt-099`; a line allowance or charge with no amount `ibt-136` or `ibt-141`; no total and no amount due `ibt-112`. A printed row whose base or GST is off its items' sums is named under `-08`, 051 or `-09` where they fire, else `ibt-116` or `ibt-117`.
- **Tax codes.** `tax_codes` is required. Each code has a unique `id`, an optional `name`, a `category` (`GST` or `other`), a `rate` and `percent` for GST, and a `pint_category` and `percent` for `other`. A line's or allowance's or charge's `tax` is `{ code, amount? }`, and a tax breakdown row `{ code, base, amount }`: neither carries a category, rate or percent of its own. These are refused at their pointer: a code with no category, a GST code with no rate, an `other` code with no `pint_category` or a GST code with one, and a duplicate id (rule `tax_codes`); a `pint_category` other than S, Z, E, G or O (`aligned-ibrp-cl-01-aunz`, or `tax_codes` for a code nothing uses; outer XML whitespace around a valid one is written as given); a reference to an id not in `tax_codes` (the item's tax category term, or ibt-118 for a row). `toJson` writes one code for each distinct category and percent.
- **Item figures: two of three.** Each line, and each document allowance or charge, gives at least two of its net, its GST (`tax.amount`) and its GST-inclusive `total`, and the third is net + GST = total. All three given must agree exactly. One alone is refused (`missing_term`) at each figure it leaves out: under `tax.amount` when only the net is given, else the net's term (`ibt-131`, `ibt-092`, `ibt-099`). An item's GST must be within 0.01 of its net × its code's percent, rounded, of its net's sign or 0.00 (0.00 on a net of 0.00), and 0.00 in Z, E, G and O. The GST is never worked out from a percent, and no net is moved. New fields: `Line.total`, `Line.tax.amount`, `AllowanceCharge.total` and `AllowanceCharge.tax.amount`.
- **Every rate's GST is fixed.** A rate's taxable amount and GST are the exact sums of its items. A rate's printed breakdown rows, together, are checked against them (`arithmetic`), so two rows that each repeat a rate's sums are refused; two standard-rated rows for one code are also refused as `ibt-118` (`invalid_value`). Two codes of one rate, each with its own row, are written as one row, their sum, each first checked against its own code's items, and recorded in `report.derived` with every merged row's pointer in `from`; `toJson` reads one code a rate. A standard-rated code with no percent used by an item with no printed row is also refused under `aligned-ibrp-048-aunz`, which the row added for it would fail. A rate in use with no printed row gets one, added after the printed rows, with its code, taxable amount and GST in `report.derived`. The GST total must equal the rows' sum exactly (`ibr-co-14`).
- **Totals: `net`, `tax` and `total` are required** (`ibt-109`, `ibt-110`, `ibt-112`, `missing_term`). `lines`, `allowances` and `charges` may be left out; each is then the exact sum.
- **Base quantity.** A line's `base_quantity` is `{ value, unit?, unit_code? }`: `value` (ibt-149), above zero; `unit_code` (ibt-150), the line's when absent; and `unit`, the printed label, not written. The 0.2 decimal string and `base_unit_code` are removed: a string is refused (`ibg-30`, `invalid_value`), and so is `base_unit_code` (`ibt-150`), at their pointers. `toJson` writes the object. A unit code other than the line's is refused (`ibr-088`) at `/lines/N/base_quantity/unit_code`, and a value at zero or below (`ibr-087`) at `/lines/N/base_quantity/value`. A base quantity `toJson` kept because it isn't a decimal above zero is refused, not written back: under ibr-087 at zero or below, or `ibt-149` when it isn't a decimal (the schema fails first). A base quantity that can't be read leaves its line's price and net unchecked. A valid one kept is counted in them, as the validator counts it, and its unit must be the quantity's (ibr-088); a second one is refused under `ibt-149`.
- **Line items.** A line has a `name` (ibt-153, required, refused at `/lines/N/name`) beside its `description` (ibt-154), and may give `sku` (ibt-155), `buyer_item_id` (ibt-156), `barcode` (ibt-157) and `origin_country` (ibt-159). The name is no longer taken from the description.
- **Bookkeeping.** A line, or an allowance or charge, may carry `bookkeeping` (`account`, `project`, `cost_centre`, `tracking`), which isn't written. The document-level `bookkeeping` is gone; `narration` replaces it, and isn't written either.
- **Prices are derived only where exact.** A line with a quantity and no price gets the net ÷ the quantity (× the base quantity) only where that division is exact in at most 6 decimals, written with the fewest from 2. Where it isn't, as with 10.00 ÷ 3, the line is refused as missing its price (`ibt-146`, `missing_term`) at `/lines/N/unit_price`. A line with neither is still 1 at its net.
- **Removed: the `ownAbn` option.** The buyer's electronic address comes from the buyer's ABN, else the NZBN in its identifiers (`0088`), as the seller's does, and its legal registration from either. A `tax_id` with the scheme `NZ:NZBN` is refused (`ibt-031`, `ibt-048`): the tax id is the GST registration. An ABN or NZBN given as an address or identifier is written as given; one that isn't its digits (outer XML whitespace aside, which PINT trims), or isn't valid, is refused (`ibr-120`, `ibr-068`). An address or legal id built from an ABN or NZBN is its digits, recorded in `report.derived` with its source in the new `from` field. A buyer with neither is refused (`ibr-080`, `buyer_address_missing`).
- **Removed: the `ownName` option.** A document with no buyer name is refused (`ibr-007`, `buyer_name_missing`).
- **Removed: the `id` option.** A document with no number is refused (`ibt-001`, `missing_term`): no number is filled in.
- **Refused, where 0.2.1 filled them in:**
  - no buyer reference and no purchase order reference (`aligned-ibrp-003`, `missing_term`). Give `"n/a"` as the buyer reference where there is none: it is written, and `toJson` reads it back as given;
  - on an invoice, an amount due with no due date and no payment terms (`aligned-ibrp-061`, `missing_term`). 0.2.1 wrote the terms as `"n/a"`.
- **Removed: evidence and labels.** `toUbl` reads no evidence or label to decide a figure. `hasIncludesGstStatement` and the refusal reasons `totals_incomplete`, `gst_amount_unread` and `gst_split_unknown` are gone.
- **Wallets.** A payment means may give a `text` and a `wallet` (`network`, `chain_id`, `token`, `token_contract`, `address`, `memo`). A wallet is written as code `ZZZ`, with the text `"<token> on <network>"`, the address as the account id, and the memo as the payment id when there is no `payment.reference`. A wallet with no network, token or address is refused (`ibt-082`, `ibt-084`, `missing_term`), as is one beside a code other than `ZZZ`, an account or BPAY details (`invalid_value`). Each wallet field given and not written (the chain id and token contract; the network and token beside a `text`; the memo beside a `payment.reference`) is warned `W_NOT_WRITTEN`; a blank text or reference counts as none. `toJson` reads a `ZZZ` means back as given.
- **Tax codes are checked whether used or not.** An unused standard-rated code with no percent, or at 0 or below, or an unused Z, E, G or O code at a rate other than 0, is refused under `tax_codes` at its percent.
- **Item ids.** A line's `barcode` with no scheme is refused (`ibr-064`), as is one whose scheme isn't an ISO 6523 ICD code (`ibr-cl-21`), and an `origin_country` that isn't an ISO 3166-1 code (`ibr-cl-15`). New: the `ISO3166` list and the `ICD` set.
- **One row for each zero category.** Z, E, G and O items are summed by category, whatever their rate, as PINT's z-, e-, g- and o-08 rules do.
- **The totals are tested exactly**, as the validator tests `ibr-co-10`, `-13`, `-14`, `-15` and `-16`. Before, 0.02 was allowed, so a total a cent off was written and failed.
- **No completions.** Each of these is now refused, naming the missing or conflicting term:
  - no lines (`ibg-25`): no line is made from the totals;
  - a line with no tax code (`aligned-ibrp-050-aunz`, naming ibt-151);
  - an amount due that isn't total − paid + rounding (`ibr-co-16`): no paid amount is inferred from a payment label or a due of 0.00, and no carried balance changes the due;
  - a printed country that differs from the country of the party's ABN or NZBN (`ibt-040`, `ibt-055`, `invalid_value`). It is no longer overwritten. The country is compared as given, so a lower-case code is refused too.
- **Refused instead of thrown on:**
  - a standard-rated line with no percent (`aligned-ibrp-s-05-aunz`, naming ibt-152);
  - a standard-rated document allowance or charge with no rate (`aligned-ibrp-s-06-aunz`, `-07`), naming ibt-096 or ibt-103. In Z, E and G it is written with a rate of 0, as before;
  - a value outside the types anywhere in the document, refused at its pointer with `invalid_value`, under the business term it belongs to, or `type` for a field with none (such as `references` as a whole):
    - `null`, or a value of the wrong type, in place of any object, list, string or boolean: the header fields, the parties and their addresses, references, delivery, lines and their items, allowances and charges, tax breakdown rows, totals, payment means, preceding invoices, notes, attachments and `ext.org.peppol`;
    - an entry left out (`undefined`, or a hole in an array, which an object given directly can have) of the lines, a line's or the document's allowances and charges, the tax breakdown rows, payment means, party identifiers, preceding invoices or unmapped fragments, read as an empty one; a document that isn't an object (`type`, at the pointer `""`); and a tax id's `value`, or an unmapped fragment's `path` or `xml`, left out (`missing_term`);
    - an allowance or charge `kind` other than `"allowance"` or `"charge"` (`ibg-20`, `ibg-21`, `ibg-27`, `ibg-28`). Before, an unknown kind on a line was written and failed `aligned-ibrp-053`;
    - a list entry of the wrong type is read as an empty one, so the other entries keep their pointers;
    - nothing else is refused for it alone: a check that reads it isn't run, and every other refusal is one the document gets with a good value in its place, with the same rule, reason and pointers;
  - a `total` or `tax.amount` that isn't a decimal, or has too many decimals, or any figure given as a number, `null`, a boolean, a list or an object instead of a string, at the figure (`not_a_decimal`, `too_many_decimals`).
- **Refusals don't hide each other.** Every independent check runs, and where several rules would fire, each is named. A figure that isn't a decimal or has too many decimals, or a value outside the types, hides only the checks that read it. A bad figure on one item leaves the sums and rows that don't include it tested: a bad unit price leaves `ibr-co-13`, a bad Z line leaves the S rows' rules, and a bad `paid` leaves `ibr-co-13` and the breakdown rules. A row's own checks read that row and its rate's items; the category checks (`-01`, and `aligned-ibrp-o-11-aunz` to `-14`) read only categories.
- **PINT A-NZ rules now tested before writing.** Each of these was once written as UBL that failed it:
  - an allowance or charge amount that isn't its base × percent ÷ 100 within 0.02 (`aligned-ibrp-054`, `-055`), or one with a base and no percent, or a percent and no base (`-057`, `-058`);
  - a standard-rated item at a rate of 0 or less (`aligned-ibrp-s-05-aunz` to `-07`);
  - a Z, E or G item with a rate that isn't 0 (`aligned-ibrp-z-05-aunz` to `-07`, and the E and G rules);
  - a Z, E or G row with a rate that isn't 0 (`ibt-119`), as on a Z, E or G item: these categories mean a rate of 0. 0.2.1 refused most such documents, and wrote the rest as UBL that failed the item rules (`-05`). PINT itself passes a row with a small rate;
  - a tax breakdown row whose GST fails `aligned-ibrp-051-aunz` as the validator runs it, with the rate rounded to a whole number, and a standard-rated row whose GST isn't within 1.00 of its taxable amount × rate (`aligned-ibrp-s-09-aunz`). At a rate below 0.5% the two can't both be met above a taxable amount of about 250.00;
  - an S row with no S item, or a Z, E, G or O category with more than one row (`aligned-ibrp-s-01-aunz`, `-z-01-aunz`, and the E, G and O rules);
  - a printed standard-rated row for a rate that no item uses (`aligned-ibrp-s-08-aunz`);
  - a category O item or row beside anything in another category, including O lines beside lines in another category (`aligned-ibrp-o-11-aunz` to `-14`), counting the breakdown as written, with the rows of a tax total kept at the root, and two O rows (`aligned-ibrp-o-01-aunz`). A kept tax total is read where it is placed: under the parent its path names, whatever its last step says. A second tax total with a breakdown, kept as received, is refused under `aligned-ibrp-021`, whatever its categories;
  - a self-billed type code (`ibr-cl-01`, `unsupported`), or a type code outside `ibr-cl-01`'s list (`invalid_value`), at `/ext/org.peppol/typeCode`;
  - a credit transfer (code 30 or 58) with no account id (`aligned-ibrp-018`, or `-016` when the id is blank), naming ibt-084;
  - a BPAY entry with a blank biller code (`aligned-ibrp-016`), naming ibt-084.
  - a party's electronic address with no `value` (`missing_term`, ibt-034 or ibt-049), which 0.2.1 wrote and which failed `ibr-081`.
  - a code that isn't on the list PINT A-NZ checks it against at the target: the currency (`ibr-cl-04`, `-03`), a country (`ibr-cl-14`), an allowance or charge reason code (`ibr-cl-19`, `-20`), a unit code (`ibr-cl-23`), an electronic address scheme (`ibr-cl-25`), and an identifier, legal registration or delivery location scheme (`ibr-cl-10`, `-11`, `-26`). The lists are in `src/pint-code-lists.ts`, from the publishers' lists, with each one's source and version; 1.1.4 adds the address scheme 9960 and the identifier schemes 0249, 0250 and 0251. A code with outer XML whitespace passes, as the rules read it;
  - a date the UBL schema can't read, such as `2026-02-30`, `27/12/2026` or year `0000`, at its business term, and one it reads that isn't exactly `YYYY-MM-DD` (spaces around it, a time zone, a five-digit year) under `ibr-073`;
  - a period that ends before it starts (`ibr-029`, a line's `ibr-030`), and a line's period outside the document's (`ibr-085`, `ibr-086`);
  - at 1.1.4, a currency with spaces around it, which is written as given (`ibr-sr-65`);
  - a value in the wrong format for its scheme, at an electronic address, identifier or legal registration: `0007` (`ibr-127`), `0192` (`ibr-069`), `0184` (`ibr-070`), `0208` (`ibr-113`), `0201` (`ibr-114`), `0210` and `9907` (`ibr-115`), `0211` and `9906` (`ibr-116`);
  - an allowance or charge with no reason and no reason code: `ibr-033` (document allowance), `ibr-038` (document charge, with `ibr-044` at 1.1.3), `ibr-042` (line allowance), `ibr-044` (line charge);
  - a value that is only spaces, where it would be written as an empty element (`ibr-079`), at its pointer;
  - an ABN or GLN given under its code, `0151` or `0088`, as an address or identifier, that isn't valid or isn't its digits (`ibr-120`, `ibr-068`), as the `AU:ABN`, `NZ:NZBN` and `GLN` forms are;
  - a party in AU whose legal registration isn't its ABN (scheme 0151), or in NZ whose isn't its NZBN (0088): `aligned-ibr-001-aunz` and `-002` for the seller, `-004` and `-005` for the buyer, including a buyer given an electronic address and no ABN;
  - a buyer that would have more than one identifier, its customer account counted (`ibr-sr-16`);
  - a delivery address with no country (`ibr-057`, naming ibt-080);
  - a kept fragment that isn't one of the kinds the library checks and carries a tax category or scheme, a percent, an amount or other figure, a date, a code or an indicator, under `unmapped`, placed or not: the library can't vouch for a value it doesn't check. A kept GST category outside a tax total at the root is one, so a second category on a line's item, or one on a line allowance, is refused as such, where it was refused under the O rules. So is a kept element other than the one its path names, which would be written in the wrong place;
  - a kept price discount whose ChargeIndicator is `1` or `0`, when writing for 1.1.4 (`ibr-082`), and one whose indicator isn't `false` (`ibr-083`), each at the kept fragment;
  - a payment means with nothing to write (no code, account, BPAY or wallet details), at `/payment/means/N`, and a payment reference with no payment means, at `/payment/means` (`missing_term`, ibt-081). 0.2.1 left both out with a `W_NOT_WRITTEN` warning;
  - a negative unit price (`ibr-027`): a given one at `/lines/N/unit_price`, and one worked out from the net and a given quantity at the net and the quantity. 0.2.1 moved the sign to the quantity; a given quantity is now never rewritten;
  - an `AU:GST_BRANCH` identifier (`invalid_value`, under ibt-031 or ibt-048): the branch belongs in `tax_id.value`, as the ABN and the branch together (14 digits).
- **Refused, though 0.2.1 wrote UBL that passed:**
  - a party identifier, an item's standard id or a delivery location id with no `value` (`missing_term`, under its business term). 0.2.1 wrote it without one;
  - an entry left out (`undefined`, or a hole) of the notes, an address's lines, the attachments or the other references (`invalid_value`). 0.2.1 skipped it;
  - a rate other than 0 on a category O item (`invalid_value`, under ibt-152, ibt-096 or ibt-103) or row (`ibt-119`). 0.2.1 left the rate out. A rate of 0 is still left out, and recorded in `report.derived`;
  - a payment account given with no id and no payment means code (`ibt-084`). 0.2.1 wrote no payment means for it.
- **Removed warnings:** `gst_derived_inclusive`, `balance_carried`, `paid_receipt_inferred` and `W_COUNTRY`. Each of these cases is now refused, as listed above.
- **Removed: `Totals.prices_include_tax` and the GST-inclusive reading of `net`.** In 0.2.1 a document with `prices_include_tax` had each line's GST-inclusive amount in `net`, and its unit price was GST-inclusive. That reading is gone, with the field, which 0.3 refuses (`ibg-22`, `invalid_value`). Give a GST-inclusive line its `total` and its GST; its unit price, if given, is GST-exclusive.

### Now converted

Each of these was refused by 0.2.1:

- A Z, E or G line or row whose code has no percent (0.2.1: `ibt-152`). It is written with a rate of 0, recorded in `report.derived`.
- A line with a quantity of 0, a net of 0 and no price: its price is 0.00, recorded in `report.derived`.
- A BPAY entry with no CRN. PINT doesn't require one, so it is left out of the UBL.
- A line with a price and no quantity (0.2.1: `ibr-022`). Its quantity is 1, or −1 for a negative net, recorded in `report.derived`, and `aligned-ibrp-053` judges the price. An amount-only line with a base quantity gets its price per the base quantity.
- A payment means code that PINT A-NZ lists and UNCL 4461 doesn't, `98` and `Z01` to `Z08`. Code `69`, which UNCL 4461 lists and PINT A-NZ doesn't, is refused (`ibr-cl-16`).
- A value given as `""` where it may be left out: it is read as left out.

### Also written differently

- Each party's GST identifier (ibt-031, ibt-048) is its `tax_id.value` as given: an ABN, or an ABN and its GST branch as 14 digits. 0.2.1 removed spaces and appended an `AU:GST_BRANCH` identifier.
- When every line and tax breakdown row is O, the seller's GST `PartyTaxScheme` is left out, with a `W_NOT_WRITTEN` warning for `/supplier/tax_id`. It is kept when it is the seller's only identifier, so the UBL meets `ibr-co-26`.
- The type code given for an `other` document is trimmed before the root is chosen.

### Added

- The XML reader `toJson` uses is exported: `parseXml`, with the same limits and safety checks, returns a namespace-resolved tree, which `childElements`, `textOf` and `attr` walk. Given anything but a string or bytes, it throws a `PeppolXmlError` (`XML_NOT_WELL_FORMED`). `UBL_NAMESPACES` holds the UBL namespace URIs, and the tree's types (`XmlElement`, `XmlNode`, `XmlText`, `XmlAttribute`) are exported too.
- `toJson` reads bytes as UTF-8: bytes whose XML declaration names another encoding are refused with `XML_NOT_WELL_FORMED`. A string is read as given, whatever its declaration says.
- A validation-only result's `ignorable` list can be handed to the Rust validator as it is: `validate_ignoring`, or `peppol-validate --ignore <file>` with the list saved as JSON.

### `toJson`

- **An unknown `target` throws a `RangeError`**, as `toUbl` does, instead of being echoed in the report.
- `W_ARITH_TOTAL` warnings come from the same arithmetic checks as `toUbl`, so they name the rules the validator fires:
  - Z, E, G and O rows are checked by category (`-08`);
  - `aligned-ibrp-s-08-aunz` fires for a row whose rate no item uses, and passes a row within 1.00 of its rate's document charges less allowances, as PINT's credit-note branch of the rule does;
  - `aligned-ibrp-051-aunz` is tested on Z, E and G rows too, never on O rows, and with the rate rounded to a whole number;
  - `aligned-ibrp-s-09-aunz` is tested on standard-rated rows, beside 051;
  - an S row with no rate gets no `-08` entry.

- It writes a 0.3 document: `tax_codes` with one code for each distinct category and percent as printed (`S10`, `S12.5`, `Z`, `E`, `G`, `O`; a second code that would take the same id, such as S at `"10.00"` beside S at `"10"`, gets `-2`), each item's `tax: { code, amount }`, and each row's `{ code, base, amount }`. `name` is ibt-153 and `description` ibt-154; the seller's, buyer's and standard item ids are `sku`, `buyer_item_id` and `barcode`, and the origin country `origin_country`.
- Each item's GST (`tax.amount`), which UBL doesn't carry, is written and recorded in `report.derived`: net × percent rounded to the cent, with a cent moved on one item at a time, at most one an item and never to a GST of the opposite sign to its net, until a standard rate's items sum to its breakdown GST. When they can't, its items get no GST and `W_LINE_GST` is warned at the row.
- A `ZZZ` payment means is read as given, with its text from the code's name. A buyer reference of `"n/a"` is read as given (the `W_PLACEHOLDER_BUYER_REFERENCE` warning is gone).
- A seller identifier printed with no `schemeID` (or a blank one) is read as `{ value }`, with no scheme and no warning; a blank `schemeID` is kept and written back as given. A buyer's is the seller-assigned id, as before.
- A party's GST id (ibt-031, ibt-048) is kept as received, for the seller as for the buyer: `ABN 51 100 000 170` is no longer read as its 11 digits. An ABN with a GST branch number (14 digits, spaced or not, the first 11 a valid ABN) is kept whole as an `AU:ABN` id, no longer split into the ABN and an `AU:GST_BRANCH` identifier.
- The tax breakdown and GST total are read only from a tax total in the document currency. A tax breakdown in another currency's tax total is kept as received and warned, with a new warning `W_CURRENCY` (aligned-ibrp-021).
- An amount read in a currency other than the document's is warned `W_CURRENCY` under ibr-126, with its UBL path. Its value is read, and its `currencyID` kept as received, as before.
- **Every `xs:decimal` form.** An amount, quantity or percent may be in any form `xs:decimal` allows, such as `+1`, `.5`, `10.` or `0100`, and is written as given; only one that isn't an `xs:decimal` (`1e3`, `1,000`, a space inside) is refused, as `not_a_decimal`. `toJson` copies an amount as printed, outer XML whitespace aside, and no longer rewrites one in plain form: the warning `W_AMOUNT_FORM` is gone.
- `toJson` trims a code (a type, currency, country, payment means, document type or reason code, or a tax scheme) and a decimal of only XML whitespace (space, tab, CR, LF), as the schema does. Another character, such as a no-break space, is kept as given, so a value that fails PINT A-NZ in the UBL still fails once it is written back.
- `toJson` warns `W_UNMAPPED_REFUSED`, under the rule `unmapped`, for a kept fragment that carries a category, tax scheme, percent, figure, date or code and isn't one of the kinds the library checks: `toUbl` refuses it, rather than writing a figure unchecked. No official PINT A-NZ example's kept fragment is one.
- `toJson` warns `W_TAX_CATEGORY` under `aligned-ibrp-cl-01-aunz` for a kept tax category PINT A-NZ doesn't use (such as `AE`, a blank id, or `S` with a no-break space), at its fragment's pointer: `toUbl` refuses it there.
- `toJson` warns `W_CURRENCY` under ibr-126 at every position the rule tests, a kept amount included (a price discount's, and at 1.1.4 `PaidAmount` and `PerUnitAmount`), and once for a padded document currency code. A new warning, `W_AMOUNT_TRIMMED`, names the raw-text rules a padded amount fails (aligned-ibrp-005, ibr-091, ibr-121 to ibr-125), at the target given, or at either. An electronic address, party identifier or company id is trimmed of XML whitespace only.
- An identifier reads alike in both countries: a `0088` value with an NZBN's shape (13 digits, 94 first) is `NZ:NZBN` whatever its check digit, as a `0151` one is `AU:ABN`; another `0088` value is `GLN`. One that fails its check where PINT tests it (an electronic address, party identifier or company id) is warned with a new warning `W_IDENTIFIER`, under ibr-120 (ABN) or ibr-068 (GLN).
- A ChargeIndicator is read as an xs:boolean: `1` and `0` are a charge and an allowance, warned under ibr-082 (PINT A-NZ 1.1.4 takes only `true` or `false`). Any other value, or none, is no longer read as an allowance: the allowance or charge is kept whole, as received, out of the totals, with `W_CHARGE_INDICATOR`.
- `W_ARITH_TOTAL` names any gap, with no tolerance note: the validator tests the totals exactly.
- A line's, document allowance's or charge's, or breakdown row's tax scheme that isn't GST is kept as received in `unmapped`, never read as GST, and warned `W_TAX_NOT_GST` at its `tax` (or row), naming the rule the validator fires: aligned-ibrp-050-aunz, -037-aunz, -032-aunz or -047-aunz. GST is read in any case and with outer XML whitespace aside, as the validator reads it; a blank scheme, or one with no ID, isn't GST. `toUbl` refuses such a kept scheme wherever it would be written (`tax_not_gst`, a new refusal reason), as it does a kept tax subtotal that isn't GST, at the kept fragment and the item's `tax` or the row. Of an item's tax categories, the one in GST is read; another beside it on a document allowance or charge, or a category on a line's own allowance or charge, passes PINT, and is kept and written back. A line with a second category is warned `W_TAX_CATEGORY`, and `toUbl` refuses the kept one under `aligned-ibrp-059`. A category is read with outer XML whitespace aside only: `S` and a no-break space is kept as an `other` code and refused under cl-01. A kept category whose ID isn't S, Z, E, G or O is refused under cl-01 whatever its scheme. A category kept on a document allowance or charge, or in a whole one kept, that is a row's category is warned `W_TAX_CATEGORY` by `toJson` and refused by `toUbl` under `unmapped`: PINT's row rules (-08) count the allowance or charge in that row too, whatever its scheme, which the library doesn't sum. `toUbl` also refuses, under `unmapped`, a kept fragment that is another element than its path names, or an allowance or charge whose ChargeIndicator isn't an xs:boolean.

### `report.derived`

- Entries may now name `tax.amount` (an item's GST) in `ibt`, for an item figure with no business term. Each figure worked out for an item is recorded, with its net under ibt-131, ibt-092 or ibt-099.
- Changed reason texts:
  - ibt-106: "Σ GST-exclusive line nets − allowances + charges" is now "Σ line nets".
  - ibt-131, for GST-inclusive lines: "GST-inclusive line: net × 100 / (100 + rate), rounded half-up, cents spread to meet the GST-exclusive total" is now "The total less the GST".
- New reasons:
  - for item figures: "The total less the GST" (the net) and "The total less the net" (`tax.amount`);
  - ibt-107 and ibt-108: "Σ document allowances" and "Σ document charges";
  - ibt-152, ibt-096 and ibt-103: "Category Z: a rate of 0", and the same for E and G;
  - ibt-152, ibt-096, ibt-103 and ibt-119, with the value "": "Category O: a rate of 0 is left out, as PINT A-NZ gives O no rate";
  - ibt-116, ibt-117 and ibt-118: "A rate with no printed row: …", for a row added for a rate in use;
  - ibt-081, ibt-082 and ibt-083: "A digital wallet", "A digital wallet: its token and network" and "A digital wallet's memo, with no payment reference".
- Gone, with the completions:
  - "No lines: one line holds the GST-exclusive total";
  - "One line for the whole invoice";
  - "The first sentence of the notes, else a plain name";
  - "The GST-exclusive total, less charges, plus allowances";
  - "The printed total less the derived total: Bookkee's own rounding";
  - "The total is stated to include GST and no GST is printed: GST is 1/11 of the total";
  - "GST-inclusive price: the GST-exclusive net ÷ the quantity" (ibt-146), with the GST-inclusive reading;
  - "A payment label is printed: …";
  - "A previous balance or credit is carried: …";
  - "paid_receipt_inferred: …";
  - ibt-109, ibt-110 and ibt-112, which are now given, never derived;
  - ibt-001 (the `id` option), ibt-044 (`ownName`), ibt-010 and ibt-020 (`"n/a"`), and ibt-153 (the item name from the description).
