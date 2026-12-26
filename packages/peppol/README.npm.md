# @nexustech/au-einvoice

PINT A-NZ e-invoices and credit notes for Australia and New Zealand. It turns Bookkee JSON into UBL 2.1 XML, and UBL back into Bookkee JSON.

- **`toUbl`**: writes UBL from a Bookkee document. It is strict. It refuses a document it can't write correctly, and says why.
- **`toJson`**: reads any PINT A-NZ invoice or credit note. It is tolerant. It keeps what it can't map, so nothing is lost.
- **A report every time**: what was mapped, what was derived and why, and warnings. Each derived term names its business term (ibt), or `tax.amount` or `total` for an item's GST or GST-inclusive amount, and its JSON Pointer.
- **Path map**: each UBL element `toUbl` writes, mapped to the JSON Pointer it came from.
- **Code lists**: document types, tax categories, currencies, electronic address schemes, payment means, allowance and charge reasons, and units.
- **Participant ids**: build and check `0151:<ABN>` and `0088:<NZBN>` ids, with the check digits from [`@nexustech/au-business`](https://www.npmjs.com/package/@nexustech/au-business).
- **Safe XML**: no DTDs, no external entities, and limits on size and depth.
- **Exact amounts**: amounts are decimal strings. Sums are exact. Nothing is rounded to make a document pass.
- **Pure**: no I/O, no clock, no network. Runs on Node 20+, Bun, browsers and Cloudflare Workers.

It does not validate. A Rust validator for its output is in the same repository.

## Install

```sh
bun add @nexustech/au-einvoice
# or
npm install @nexustech/au-einvoice
```

It's ESM only. Its one dependency is `@nexustech/au-business`.

## Documentation

The full documentation, with examples, every option, refusal and warning, and the test vectors, is the package README in the repository linked on this page.

## Licence

Apache-2.0.
