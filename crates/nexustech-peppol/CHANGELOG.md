# Changelog

## 0.2.0 (unreleased)

Changes since 0.1.0.

### Breaking changes

- **The `value-of-workaround` feature is gone, and so are the notes.** The crate requires `schematron-engine` 0.5.1, which reads `xsl:value-of` in a function declared `xs:boolean` as XSLT 2.0 does, so PINT A-NZ 1.1.3's `u:abn`, `u:gln` and `u:slack` run as published. The rule files are no longer changed before they run. `Validator::notes` and `ValidationResult::notes` (`notes` in the JSON), which listed those changes, are removed. The crate has no features.

### Added

- **Ignoring failures.** `Validator::validate_ignoring` takes a list of `IgnoreRule`, such as the `ignorable` list `toUbl` from `@nexustech/au-einvoice` returns in validation-only mode, and `peppol-validate --ignore JSON-FILE` takes the same list from a file. An ignored failure moves from its step's `failed` to its `ignored`, and doesn't fail the step. XSD and parse errors are never ignored. An entry with any key other than `rule` and `location` is refused.
- **Rule file paths.** A result's `artefacts` gives `pintPath` and `aunzPath`: where the two rule files that ran are, relative to the artefact directory.

### Changed

- **Released engine.** The minimum versions are `schematron-engine` 0.5.1, `xpath-eval` 0.4.1 and `xml-adapters` 0.2.1, which carry the `xsl:value-of` fix ([casoon/barrierlab#365](https://github.com/casoon/barrierlab/pull/365)). The workspace no longer patches them from a git submodule, so a clone builds with no submodule init.
