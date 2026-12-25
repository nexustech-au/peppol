# nexustech-peppol

Validate PINT A-NZ (Peppol) e-invoices and credit notes offline, in Rust. A document passes only when it passes all four steps, in order:

1. **Parse.** The root must be a UBL 2.1 `Invoice` or `CreditNote`. A DOCTYPE is refused, and so are documents over the size, depth or node limits.
2. **Structure.** The OASIS UBL 2.1 XSD, through [`xsd-schema`](https://crates.io/crates/xsd-schema).
3. **Shared PINT rules.** `PINT-UBL-validation-preprocessed.sch`, through [`schematron-engine`](https://crates.io/crates/schematron-engine).
4. **PINT A-NZ rules.** `PINT-jurisdiction-aligned-rules.sch`, the same way.

If the XSD fails, the rules do not run. A run the engine could not finish is reported as `incomplete`, never as a pass. A validator without its artefacts reports `not_run` and claims nothing.

## The artefacts are downloaded, not included

OpenPeppol holds the copyright in the PINT rules and does not allow them to be redistributed. So this crate contains none of them. Its `manifest.json` holds only the SHA-256 digest of every file it reads. Download the official archives yourself, or in a clone of this repository run:

```sh
bun run artefacts   # into artefacts/cache/, every file checked
```

The directory layout is `<dir>/<set-id>/<path>`, as listed in `manifest.json`:

| Set               | Source                                                               | Status                                               |
| ----------------- | -------------------------------------------------------------------- | ---------------------------------------------------- |
| `pint-aunz@1.1.3` | `https://docs.peppol.eu/poac/aunz/pint-aunz/resources.zip`           | Published. In force until 7 March 2027.              |
| `pint-aunz@1.1.4` | `https://test-docs.peppol.eu/pint/pint-aunz/pint-aunz/resources.zip` | Draft on the test site. Mandatory from 8 March 2027. |
| `ubl@2.1`         | `https://docs.oasis-open.org/ubl/os-UBL-2.1/UBL-2.1.zip`             | OASIS standard.                                      |

A file whose digest differs from the manifest is never used. If any file of a set is missing or different, the validator reports `not_run` with the reason.

## Use

```rust,no_run
use nexustech_peppol::{ArtefactDir, Status, Target, Validator};

// Build once and reuse: this compiles the XSD and parses the rules (about 100 ms).
let validator = Validator::new(&ArtefactDir::new("artefacts/cache"), Target::PintAunz114);
validator.ready().expect("artefacts present");

let result = validator.validate(&std::fs::read("invoice.xml")?);
match result.status {
    Status::Pass => println!("valid {}", result.target),
    Status::Fail => {
        for step in &result.steps {
            for failed in &step.failed {
                println!("{} at {}: {}", failed.rule, failed.location, failed.message);
            }
        }
    }
    Status::Incomplete | Status::NotRun => println!("not checked: {:?}", result.reason),
}
# Ok::<(), Box<dyn std::error::Error>>(())
```

`Target::mandatory_on("2027-03-08")` gives the release in force on a day.

A `Validator` is `Send` but not `Sync`, because the compiled XSD is not. Use one per thread.

## The result

`ValidationResult` serialises to JSON with camelCase keys:

```json
{
  "status": "fail",
  "notReady": false,
  "target": "pint-aunz@1.1.4",
  "artefacts": {
    "manifest": "d08e…",
    "xsd": "60b8…",
    "pint": "…",
    "aunz": "…",
    "pintPath": "pint-aunz@1.1.4/trn-invoice/schematron/PINT-UBL-validation-preprocessed.sch",
    "aunzPath": "pint-aunz@1.1.4/trn-invoice/schematron/PINT-jurisdiction-aligned-rules.sch"
  },
  "steps": [
    { "step": "parse", "status": "pass" },
    { "step": "xsd", "status": "pass" },
    {
      "step": "pint",
      "status": "fail",
      "failed": [
        {
          "rule": "ibr-120",
          "flag": "fatal",
          "location": "/Invoice/cac:AccountingSupplierParty[1]/cac:Party[1]/cbc:EndpointID[1]",
          "line": 41,
          "column": 13,
          "message": "[ibr-120]-…",
          "test": "…"
        }
      ]
    },
    { "step": "pint-aunz", "status": "pass" }
  ]
}
```

- `status` is `pass`, `fail`, `incomplete` or `not_run`.
- `notReady` is true when the validator, not the document, is the reason. That is `not_run`, or `incomplete`. A caller choosing between layouts should stop trying, not count a failure.
- Each step is `pass`, `fail`, `incomplete` or `skipped`. Parse and XSD steps list `errors` (`code`, `message`, `path`). Rule steps list `failed` assertions, with the rule ID, flag, location, message and test. A `warning` flag alone does not fail a step.
- `artefacts` gives the digests of what ran. `pintPath` and `aunzPath` are where the two rule files are, relative to the artefact directory. They are the invoice files or the credit note files, whichever the document is.
- An `incomplete` step names what stopped it in `unsupported`.
- `notes` lists any change made to the rule files before they ran (see below).

## Ignoring failures

In validation-only mode, `toUbl` from `@nexustech/au-einvoice` returns an `ignorable` list: failed assertions that are expected because it left the seller's identifiers out, such as a missing seller electronic address. Pass that list to `validate_ignoring` instead of filtering the result yourself:

```rust,no_run
use nexustech_peppol::{ArtefactDir, IgnoreRule, Target, Validator};

let validator = Validator::new(&ArtefactDir::new("artefacts/cache"), Target::PintAunz114);
let ignore: Vec<IgnoreRule> = serde_json::from_str(r#"[{ "rule": "ibr-081" }]"#)?;
let result = validator.validate_ignoring(&std::fs::read("invoice.xml")?, &ignore);
# Ok::<(), Box<dyn std::error::Error>>(())
```

Each entry names a `rule`, and optionally a `location` prefix. A failure is ignored when its rule matches and, if a location is given, its location starts with that prefix. An ignored failure moves from the step's `failed` to its `ignored`, and doesn't fail the step. XSD and parse errors are never ignored. An entry with any key other than `rule` and `location` is refused, so a misspelt `location` can't widen a rule to every location.

## The `value-of-workaround` feature

PINT A-NZ 1.1.3 writes three of its helper functions (`u:abn`, `u:gln`, `u:slack`) with `xsl:value-of` in a function declared `xs:boolean`. XSLT 2.0 converts that result to a boolean. `schematron-engine` 0.5.0 does not, so every 1.1.3 document fails with `XPTY0004`. The fix has been offered upstream.

With this feature (on by default), `xsl:value-of` in those functions is read as `xsl:sequence`, which gives the same boolean. Each change is listed in the result's `notes`. 1.1.4 already uses `xsl:sequence`. Turn the feature off once `schematron-engine` releases the fix.

## Command line

```sh
cargo run --release --bin peppol-validate -- --target pint-aunz@1.1.4 invoice.xml
cargo run --release --bin peppol-validate -- --status
cargo run --release --bin peppol-validate -- --ignore ignorable.json invoice.xml
```

`--ignore` names a JSON file holding a list of failures to ignore, in the shape described above. It applies to every file. It prints JSON. It exits 0 when every file passes, 1 when any fails, 2 for a usage error, and 3 when the validator is not ready.

## Licence

Apache-2.0. The PINT A-NZ artefacts are © OpenPEPPOL AISBL and the UBL 2.1 schemas are © OASIS Open. Neither is included.
