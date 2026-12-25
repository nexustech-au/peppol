//! The validation result: what every caller reads. Serialises to the JSON
//! shape in Bookkee's library requirements (§1.5), with camelCase keys.

use serde::Serialize;

/// The overall outcome.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Status {
    /// Every step ran and no fatal assertion failed.
    Pass,
    /// The document broke one or more rules, or could not be read.
    Fail,
    /// A step could not finish, for example an XPath construct the engine
    /// does not implement. Never a pass.
    Incomplete,
    /// The artefacts are missing or did not verify. The result claims nothing.
    NotRun,
}

/// The outcome of one step.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum StepStatus {
    Pass,
    Fail,
    Incomplete,
    /// Not run because an earlier step failed.
    Skipped,
}

/// The steps, in the order they run.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub enum StepName {
    #[serde(rename = "parse")]
    Parse,
    #[serde(rename = "xsd")]
    Xsd,
    /// The shared PINT Schematron (`PINT-UBL-validation-preprocessed.sch`).
    #[serde(rename = "pint")]
    Pint,
    /// The PINT A-NZ jurisdiction Schematron (`PINT-jurisdiction-aligned-rules.sch`).
    #[serde(rename = "pint-aunz")]
    PintAunz,
}

/// The result of one validation.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ValidationResult {
    pub status: Status,
    /// True when the cause lies with the validator, not the document:
    /// `not_run`, or `incomplete` because of an engine limit. Bookkee maps it
    /// to `validator_not_ready`. False for a genuine `fail`.
    pub not_ready: bool,
    /// The rule set, such as `pint-aunz@1.1.4`.
    pub target: String,
    /// The digests of what ran. `None` when nothing could be loaded.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub artefacts: Option<ArtefactDigests>,
    pub steps: Vec<Step>,
    /// Why the result is `not_run` or the parse failed, in plain words.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    /// Adjustments made to the rule files before they ran, such as the
    /// `xsl:value-of` workaround. Empty when the files ran as published.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub notes: Vec<String>,
}

impl ValidationResult {
    /// True only for `pass`.
    pub fn is_pass(&self) -> bool {
        self.status == Status::Pass
    }
}

/// SHA-256 digests (hex) of the artefacts a result ran against, and the
/// paths of the two rule files.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArtefactDigests {
    /// The manifest the artefacts were checked against.
    pub manifest: String,
    /// The UBL 2.1 schema archive.
    pub xsd: String,
    /// The shared PINT Schematron file.
    pub pint: String,
    /// The PINT A-NZ Schematron file.
    pub aunz: String,
    /// Where the shared PINT Schematron file is, relative to the artefact
    /// directory: `<set-id>/<path>`, such as
    /// `pint-aunz@1.1.4/trn-invoice/schematron/PINT-UBL-validation-preprocessed.sch`.
    pub pint_path: String,
    /// Where the PINT A-NZ Schematron file is, relative to the artefact
    /// directory, such as
    /// `pint-aunz@1.1.4/trn-invoice/schematron/PINT-jurisdiction-aligned-rules.sch`.
    pub aunz_path: String,
}

/// One step's outcome.
#[derive(Debug, Clone, Serialize)]
pub struct Step {
    pub step: StepName,
    pub status: StepStatus,
    /// XSD errors (the `xsd` step) or the parse error (the `parse` step).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub errors: Vec<XsdError>,
    /// Failed assertions (Schematron steps). Warning-flag failures are listed
    /// too, but only fatal ones fail the step.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub failed: Vec<FailedAssertion>,
    /// Failed assertions the caller said to ignore (see
    /// [`Validator::validate_ignoring`](crate::Validator::validate_ignoring)).
    /// They do not count towards the step's status.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub ignored: Vec<FailedAssertion>,
    /// What stopped an `incomplete` step.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unsupported: Option<Unsupported>,
}

impl Step {
    pub(crate) fn new(step: StepName, status: StepStatus) -> Self {
        Step {
            step,
            status,
            errors: Vec::new(),
            failed: Vec::new(),
            ignored: Vec::new(),
            unsupported: None,
        }
    }
}

/// An XSD error, or a parse error in the `parse` step.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct XsdError {
    /// The XSD constraint code, such as `cvc-complex-type.2.4`, or for the
    /// parse step one of `not_well_formed`, `doctype`, `too_large`,
    /// `too_deep`, `wrong_root`.
    pub code: String,
    pub message: String,
    /// The element path, such as `/Invoice/IssueDate`, when known.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub column: Option<u32>,
}

/// A Schematron assertion that failed (or a report that fired).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct FailedAssertion {
    /// The rule ID, such as `ibr-co-15` or `aligned-ibrp-001-aunz`.
    pub rule: String,
    /// `fatal` or `warning`, from the rule file.
    pub flag: String,
    /// The XPath of the node the rule fired on, such as `/Invoice/cac:TaxTotal[1]`.
    pub location: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub column: Option<u32>,
    pub message: String,
    /// The assertion's XPath test.
    pub test: String,
}

/// Why a Schematron step could not finish.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Unsupported {
    /// The engine's message: the construct or function it could not run, or
    /// the error it stopped on.
    pub construct: String,
    /// True when the engine said the construct is not implemented. False for
    /// another evaluation error, which is still reported as incomplete.
    pub engine_limit: bool,
}
