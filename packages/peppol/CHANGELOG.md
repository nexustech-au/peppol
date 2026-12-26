# Changelog

## 0.3.0 (unreleased)

Changes since 0.2.1.

### Breaking changes

`toUbl` checks the figures it is given and refuses what PINT A-NZ would refuse. It no longer completes, repairs or estimates a figure (issues [#12](https://github.com/nexustech-au/peppol/issues/12), [#41](https://github.com/nexustech-au/peppol/issues/41) and [#42](https://github.com/nexustech-au/peppol/issues/42)).

- **Line figures in three forms.** Each line, and each document allowance or charge, gives one of these:
  - A: its net and percent;
  - B: its net and `tax.amount`;
  - C: its GST-inclusive `total`, with `tax.amount` or the percent.

  Its net, `tax.amount` (GST) and `total` are checked. Net + GST must equal the total exactly. A GST that is given, or taken as total − net, must be within 0.01 of net × rate, and 0.00 in categories Z, E, G and O. New fields: `Line.total`, `Line.tax.amount` (`LineTax`), `AllowanceCharge.total` and `AllowanceCharge.tax.amount`.
- **GST worked out rate by rate.** A rate has a fixed GST when all its items give their GST (forms B and C), or when it carries no GST (Z, E, G and O).
  - A printed tax breakdown row for that rate must equal it.
  - If rows are printed for other rates but not this one, its row is added and recorded in `report.derived`.
  - A printed GST total that leaves the added row out is refused (`ibr-co-14`).
- **Rates that give only their nets** are checked under PINT's rules.
  - One such rate with no printed row, beside printed rows, takes what remains of the GST total: the printed one, else the total less the GST-exclusive total. With neither a GST total nor a total, or with more than one such rate, the row is asked for (`ibg-23`, `missing_term`), beside each rule the written UBL would fail (`ibr-co-14`, `aligned-ibrp-s-01-aunz`).
  - Several such rates with no printed rows at all are split only when each is within a cent; otherwise they are refused (`ibg-23`, `gst_split_unknown`), with `ibr-co-14`, which the rows worked from the lines fail.
- **Line nets move by at most a cent.** An item given by its total and percent may have its GST-exclusive net moved by at most a cent to meet a printed row or total. Moves of up to 1.00 a rate are gone. A move that can't be made is refused under every rule it would fail:
  - `ibt-116` for a printed row;
  - `ibr-co-10` or `ibr-co-13` for a printed line total or GST-exclusive total;
  - `ibr-co-15` for total − GST;
  - `ibr-co-14` for the GST total.
- **One row for each zero category.** Z, E, G and O items are summed by category, whatever their rate, as PINT's z-, e-, g- and o-08 rules do.
- **The totals are tested exactly**, as the validator tests `ibr-co-10`, `-13`, `-14`, `-15` and `-16`. Before, 0.02 was allowed, so a total a cent off was written and failed. A missing GST total is the total less the GST-exclusive total, which is either printed or the exact sum of the items.
- **No completions.** Each of these is now refused, naming the missing or conflicting term:
  - no lines (`ibg-25`): no line is made from the totals;
  - a line with no category, or `rate: "other"` with no code (`aligned-ibrp-050-aunz`, naming ibt-151);
  - "total includes GST" with no GST amount, unless the figures give it (`ibt-110`): the GST is no longer 1/11 of the total;
  - an amount due that isn't total − paid + rounding (`ibr-co-16`): no paid amount is inferred from a payment label or a due of 0.00, and no carried balance changes the due;
  - a printed country that differs from the country of the party's ABN or NZBN (`ibt-040`, `ibt-055`, `invalid_value`). It is no longer overwritten. The country is compared as given, so a lower-case code is refused too.
- **Refused instead of thrown on:**
  - a standard-rated line with no percent (`ibt-152`);
  - a standard-rated document allowance or charge with no rate (`aligned-ibrp-s-06-aunz`, `-07`), naming ibt-096 or ibt-103. In Z, E and G it is written with a rate of 0, as before;
  - a value outside the types anywhere in the document, refused at its pointer with `invalid_value`, under the business term it belongs to, or `type` for a field with none (such as `references` as a whole):
    - `null`, or a value of the wrong type, in place of any object, list, string or boolean: the header fields, the parties and their addresses, references, delivery, lines and their items, allowances and charges, tax breakdown rows, totals, payment means, preceding invoices, notes, attachments and `ext.org.peppol`;
    - an entry left out (`undefined`, or a hole in an array, which an object given directly can have) of the lines, a line's or the document's allowances and charges, the tax breakdown rows, payment means, party identifiers, preceding invoices or unmapped fragments, read as an empty one; a document that isn't an object (`type`, at the pointer `""`); and a tax id's `value`, or an unmapped fragment's `path` or `xml`, left out (`missing_term`);
    - an allowance or charge `kind` other than `"allowance"` or `"charge"` (`ibg-20`, `ibg-21`, `ibg-27`, `ibg-28`). Before, an unknown kind on a line was written and failed `aligned-ibrp-053`;
    - a list entry of the wrong type is read as an empty one, so the other entries keep their pointers. A tax breakdown row read as empty has no GST that is known, so on its own it doesn't fail the rows' sum (`ibr-co-14`); the other rows' own checks are made;
    - nothing else is refused for it alone: a check that reads it isn't run. The exception is a document with a rate in use that has no printed row, or an item that gives its total without its net: there a bad value can still add a refusal, such as `ibr-co-14` or `-01`, that doesn't fire once the value is good. [#43](https://github.com/nexustech-au/peppol/issues/43) rewrites that code;
  - a GST-inclusive item at −100%, at its rate (`invalid_value`). Before, it threw a division by zero;
  - a `total` or `tax.amount` that isn't a decimal, or has too many decimals, or any figure given as a number, `null`, a boolean, a list or an object instead of a string, at the figure (`not_a_decimal`, `too_many_decimals`).
- **Refusals don't hide each other.** Every independent check runs, and where several rules would fire, each is named. An unread GST label (`gst_amount_unread`) no longer hides the other refusals. A figure that isn't a decimal or has too many decimals, or a value outside the types, hides only the checks that read it. A bad figure on one item leaves the sums and rows that don't include it tested: a bad unit price leaves `ibr-co-13`, a bad Z line leaves the S rows' rules, and a bad `paid` leaves `ibr-co-13` and the breakdown rules. A row's own checks read that row, and its rate's items only when its taxable amount isn't printed; the category checks (`-01`, and `aligned-ibrp-o-11-aunz` to `-14`) read only categories.
- **PINT A-NZ rules now tested before writing.** Each of these was once written as UBL that failed it:
  - an allowance or charge amount that isn't its base × percent ÷ 100 within 0.02 (`aligned-ibrp-054`, `-055`), or one with a base and no percent, or a percent and no base (`-057`, `-058`);
  - a standard-rated item at a rate of 0 or less (`aligned-ibrp-s-05-aunz` to `-07`);
  - a Z, E or G item with a rate that isn't 0 (`aligned-ibrp-z-05-aunz` to `-07`, and the E and G rules);
  - a Z, E or G row with a rate that isn't 0 (`ibt-119`), as on a Z, E or G item: these categories mean a rate of 0. 0.2.1 refused most such documents, and wrote the rest as UBL that failed the item rules (`-05`). PINT itself passes a row with a small rate;
  - a tax breakdown row whose GST fails `aligned-ibrp-051-aunz` as the validator runs it, with the rate rounded to a whole number, and a standard-rated row whose GST isn't within 1.00 of its taxable amount × rate (`aligned-ibrp-s-09-aunz`). At a rate below 0.5% the two can't both be met above a taxable amount of about 250.00;
  - an item in a category with no row in a printed breakdown, an S row with no S item, or a Z, E, G or O category with more than one row (`aligned-ibrp-s-01-aunz`, `-z-01-aunz`, and the E, G and O rules);
  - a printed row with no rate, except in category O (`aligned-ibrp-048-aunz`);
  - a printed standard-rated row for a rate that no item uses (`aligned-ibrp-s-08-aunz`);
  - a category O item or printed row beside items in other categories: an O document allowance or charge, an O row that no item uses, or O lines beside a document allowance or charge, or a printed row no item uses, in another category (`aligned-ibrp-o-11-aunz` to `-14`);
  - a self-billed type code (`ibr-cl-01`, `unsupported`), or a type code outside `ibr-cl-01`'s list (`invalid_value`), at `/ext/org.peppol/typeCode`;
  - a credit transfer (code 30 or 58) with no account id (`aligned-ibrp-018`, or `-016` when the id is blank), naming ibt-084;
  - a BPAY entry with a blank biller code (`aligned-ibrp-016`), naming ibt-084.
  - a party's electronic address with no `value` (`missing_term`, ibt-034 or ibt-049), which 0.2.1 wrote and which failed `ibr-081`.
- **Refused, though 0.2.1 wrote UBL that passed:**
  - a party identifier, an item's standard id or a delivery location id with no `value` (`missing_term`, under its business term). 0.2.1 wrote it without one;
  - an entry left out (`undefined`, or a hole) of the notes, an address's lines, the attachments or the other references (`invalid_value`). 0.2.1 skipped it;
  - a rate other than 0 on a category O item (`aligned-ibrp-o-05-aunz` to `-07`) or row (`ibt-119`). 0.2.1 left the rate out. A rate of 0 is still left out, and recorded in `report.derived`;
  - a payment account given with no id and no payment means code (`ibt-084`). 0.2.1 wrote no payment means for it.
- **Removed warnings:** `gst_derived_inclusive`, `balance_carried`, `paid_receipt_inferred` and `W_COUNTRY`. Each of these cases is now refused, as listed above.
- **Removed: `Totals.prices_include_tax` and the GST-inclusive reading of `net`.** In 0.2.1 a document with `prices_include_tax` had each line's GST-inclusive amount in `net`, and its unit price was GST-inclusive. That reading is gone, with the field. A document that gives `prices_include_tax`, whatever its value, is refused at `/totals/prices_include_tax` (`ibg-22`, `invalid_value`). Give a GST-inclusive line its `total` (form C); its unit price, if given, is GST-exclusive.

### Now converted

Each of these was refused by 0.2.1:

- Lines with no `totals` (0.2.1: `ibt-112`). The totals are the exact sums of the lines.
- A Z, E or G line with no percent (0.2.1: `ibt-152`). It is written with a rate of 0, recorded in `report.derived`.
- "Total includes GST" with lines that give their nets and percents (form A) and only a total printed (0.2.1: `ibr-co-13`, `aligned-ibrp-051-aunz`). The GST is the total less the GST-exclusive total, and its row is held to `aligned-ibrp-051-aunz` and `-s-09-aunz`; it is never 1/11 or 3/23 of the total.
- A BPAY entry with no CRN. PINT doesn't require one, so it is left out of the UBL.

### Also written differently

- The seller's GST identifier (ibt-031) is written as the ABN's 11 digits, with any spaces removed, plus a 3-digit AU:GST_BRANCH when one is given.
- When every line and tax breakdown row is O, the seller's GST `PartyTaxScheme` is left out, with a `W_NOT_WRITTEN` warning for `/supplier/tax_id`. It is kept when it is the seller's only identifier, so the UBL meets `ibr-co-26`.
- The type code given for an `other` document is trimmed before the root is chosen.

### `toJson`

- `W_ARITH_TOTAL` warnings come from the same arithmetic checks as `toUbl`, so they name the rules the validator fires:
  - Z, E, G and O rows are checked by category (`-08`);
  - `aligned-ibrp-s-08-aunz` fires for a row whose rate no item uses;
  - `aligned-ibrp-051-aunz` is tested on Z, E and G rows too, never on O rows, and with the rate rounded to a whole number;
  - `aligned-ibrp-s-09-aunz` is tested on standard-rated rows, beside 051;
  - an S row with no rate gets no `-08` entry.

  The documents `toJson` returns are unchanged.

### `report.derived`

- Entries may now name `tax.amount` (an item's GST) or `total` (an item's GST-inclusive amount) in `ibt`, for item figures with no business term. Each figure worked out for an item is recorded, with its net under ibt-131, ibt-092 or ibt-099.
- Changed reason texts:
  - ibt-106: "Σ GST-exclusive line nets − allowances + charges" is now "Σ line nets − allowances + charges".
  - ibt-112: "GST-exclusive total + GST" is now "The GST-exclusive total plus the GST".
  - ibt-116: "Tax breakdown: Σ line nets in the category and rate" now ends "…, less allowances and plus charges".
  - ibt-131, for GST-inclusive lines: "GST-inclusive line: net × 100 / (100 + rate), rounded half-up, cents spread to meet the GST-exclusive total" is now "The total less the GST". The GST itself is recorded as "The total × r / (1 + r), rounded half away from zero".
- New reasons:
  - for item figures: "The net plus the GST", "The total less the net" and "The total less the GST";
  - ibt-152, ibt-096 and ibt-103: "Category Z: a rate of 0", and the same for E and G;
  - ibt-152, ibt-096, ibt-103 and ibt-119, with the value "": "Category O: a rate of 0 is left out, as PINT A-NZ gives O no rate";
  - ibt-110: "Σ the GST of the lines, less allowances and plus charges", and "The GST of the lines, … at each rate whose lines give only their net";
  - ibt-116 and ibt-117: "A rate with no printed row: …", including, for a rate whose lines give only their nets, "the GST total less the printed rows and the GST of the other rates' lines" and "the total less the GST-exclusive total, less the printed rows and the GST of the other rates' lines".
- Gone, with the completions:
  - "No lines: one line holds the GST-exclusive total";
  - "One line for the whole invoice";
  - "The first sentence of the notes, else a plain name";
  - "The GST-exclusive total, less charges, plus allowances";
  - "The printed total less the derived total: Bookkee's own rounding";
  - "The total is stated to include GST and no GST is printed: GST is 1/11 of the total";
  - "GST-inclusive price: the GST-exclusive net ÷ the quantity" (ibt-146), with the GST-inclusive reading;
  - "Σ line nets (GST-exclusive)" (ibt-106), with the GST-inclusive reading;
  - "A payment label is printed: …";
  - "A previous balance or credit is carried: …";
  - "paid_receipt_inferred: …".
