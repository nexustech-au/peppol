# Peppol tools

Open-source tools for PINT A-NZ (Peppol) e-invoices and credit notes in Australia and New Zealand.

| Package                                                   | What it does                                                                                              |
| --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| [`@nexustech/au-einvoice`](packages/peppol) (npm)         | Converts Bookkee JSON to UBL 2.1 XML and back. Also has the code lists and Peppol participant ID helpers. |
| [`nexustech-peppol`](crates/nexustech-peppol) (crates.io) | Validates UBL offline: the UBL 2.1 XSD, then the shared PINT and PINT A-NZ Schematron.                    |

The converter does not validate. To validate, run its output through the Rust validator.

## The official artefacts

OpenPeppol does not allow the PINT rules to be redistributed, so this repository holds only their SHA-256 digests, in [`artefacts/manifest.json`](artefacts/manifest.json). To download and check them into `artefacts/cache/` (which git ignores), run:

```sh
bun install
bun run artefacts
```

When a new release comes out, pin it with `bun scripts/pin-artefacts.ts`. Review the manifest diff, and copy the manifest to `crates/nexustech-peppol/manifest.json`.

## Develop

```sh
bun run check && bun test
cargo test && cargo clippy --all-targets
```

Run tests from the repository root: coverage there leaves out the test helpers.

The round-trip tests compare each converter vector's UBL, byte for byte, with the file stored in `vectors/converter/out/`, and fail on a difference or a missing file. After a change to the output that you mean, rewrite them with `UPDATE_VECTORS=1 bun test packages/peppol/test/roundtrip.test.ts`, and review the diff.

## Release

Publish a GitHub release whose tag names the package and its version. The `Publish` workflow runs every check, then publishes only that package through trusted publishing:

| Tag                           | Publishes                                                              |
| ----------------------------- | ---------------------------------------------------------------------- |
| `au-einvoice-v<version>`      | `@nexustech/au-einvoice` to npm, staged until a maintainer approves it |
| `nexustech-peppol-v<version>` | `nexustech-peppol` to crates.io                                        |

The tag's version must match `packages/peppol/package.json` or `crates/nexustech-peppol/Cargo.toml`.

npm refuses a README that names the e-invoicing network, so the npm package ships `packages/peppol/README.npm.md` in place of the full README.

## Licence

Apache-2.0.
