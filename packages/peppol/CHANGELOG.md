# Changelog

## 0.3.0 (unreleased)

### Breaking changes

`toUbl` checks the figures it is given and refuses what PINT A-NZ would refuse. It no longer completes, repairs or estimates a figure (issues [#12](https://github.com/nexustech-au/peppol/issues/12), [#41](https://github.com/nexustech-au/peppol/issues/41) and [#42](https://github.com/nexustech-au/peppol/issues/42)).

- **Line figures in three forms.** Each line, and each document allowance or charge, gives its net and percent (A), its net and `tax.amount` (B), or its GST-inclusive `total` with `tax.amount` or the percent (C). Its net, `tax.amount` (GST) and `total` are checked: net + GST = total exactly, and a GST given, or taken as total − net, is within 0.01 of net × rate, or 0.00 in categories Z, E, G and O. New fields: `Line.total`, `Line.tax.amount` (`LineTax`), `AllowanceCharge.total` and `AllowanceCharge.tax.amount`.
- **GST rate by rate.** A rate whose items all give their GST (forms B and C), or that has none (Z, E, G, O), has a fixed GST: a printed row must equal it, and beside printed rows for other rates its row is added. Other rates are checked under PINT's rules; several with no printed rows are split only within a cent a rate, else refused (`ibg-23`, `gst_split_unknown`).
- **No more cent spreading.** The GST-exclusive nets of items given by their total and percent move by at most a cent an item to meet a printed row or total; the moves of up to 1.00 a rate are gone. Beyond a cent an item, the refusal names the rule that would fail: ibt-116 for a printed row, `ibr-co-13`, `-15` or `-14` for the totals.
- **Zero categories have one row each.** Z, E, G and O items are summed by category, whatever their rate, as PINT's z-, e-, g- and o-08 do.
- **No completions.** Each of these is now refused, naming the missing or conflicting term:
  - no lines (`ibg-25`): no line is made from the totals;
  - a line with no category, or `rate: "other"` with no code (`aligned-ibrp-050-aunz`, naming ibt-151);
  - "total includes GST" with no GST amount, unless the figures give it (`ibt-110`);
  - an amount due that isn't total − paid + rounding (`ibr-co-16`): no paid amount is inferred from a payment label or a due of 0.00, and no carried balance rewrites the due;
  - a printed country that differs from the party's ABN or NZBN (`ibt-040`, `ibt-055`, `invalid_value`), no longer overwritten;
  - a standard-rated item with no percent (`ibt-152`).
- **Refusals don't hide each other.** An unread GST label (`gst_amount_unread`) no longer hides the no-lines or no-category refusals.
- **PINT A-NZ rules now tested before writing** (each once written as UBL that fails them):
  - an allowance or charge amount that isn't its base × percent ÷ 100 within 0.02 (`aligned-ibrp-054`, `-055`);
  - a Z, E or G item with a rate that isn't 0 (`aligned-ibrp-z-05-aunz` to `-07`, and the E and G rules), and a zero-category row with one (`aligned-ibrp-051-aunz`);
  - a printed standard-rated row for a rate no item uses (`aligned-ibrp-s-08-aunz`);
  - a category O document allowance or charge beside other categories (`aligned-ibrp-o-11-aunz` to `-14`).
- **Removed warnings:** `gst_derived_inclusive`, `gst_share_differs`, `line_nets_spread`, `balance_carried`, `paid_receipt_inferred` and `W_COUNTRY`.
- **Removed exports:** `summaryOf` and `MINIMAL_ITEM_NAME`.
- **Deprecated:** `Totals.prices_include_tax`. A 0.2.x line with it and no `total` or `tax.amount` is still read as form C, with its `net` as its total. Its document allowances and charges stay GST-exclusive.

### `report.derived`

- Entries may now name `tax.amount` (an item's GST) or `total` (an item's GST-inclusive amount) in `ibt`, for item figures with no business term. Each figure worked out for an item is recorded, its net under ibt-131, ibt-092 or ibt-099.
- Changed reason texts:
  - ibt-106: "Σ GST-exclusive line nets − allowances + charges" is now "Σ line nets − allowances + charges".
  - ibt-112: "GST-exclusive total + GST" is now "The GST-exclusive total plus the GST".
  - ibt-116: "Tax breakdown: Σ line nets in the category and rate" now ends "…, less allowances and plus charges".
  - ibt-131 (GST-inclusive lines): "GST-inclusive line: net × 100 / (100 + rate), rounded half-up, cents spread to meet the GST-exclusive total" is now "The total less the GST", with the GST as "The total × r / (1 + r), rounded half away from zero".
  - New reasons: "The net plus the GST", "The total less the net" and "The total less the GST" (item figures), "The total less the GST-exclusive total" (ibt-110), and "A rate with no printed row: …" (ibt-116, ibt-117).
  - Gone, with the completions: "No lines: one line holds the GST-exclusive total", "One line for the whole invoice", "The first sentence of the notes, else a plain name", "The GST-exclusive total, less charges, plus allowances", "The printed total less the derived total: Bookkee's own rounding", "A payment label is printed: …", "A previous balance or credit is carried: …" and "paid_receipt_inferred: …".

### Fixes

- A non-decimal or over-precise `total` or `tax.amount`, or a number given instead of a string, is refused at the figure (`not_a_decimal`, `too_many_decimals`), never written or thrown on.
- A GST-inclusive item at −100% is refused at its rate (`invalid_value`) instead of throwing a division by zero.
