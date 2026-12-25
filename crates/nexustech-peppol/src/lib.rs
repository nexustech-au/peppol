//! Validate PINT A-NZ (Peppol) UBL invoices and credit notes offline.
//!
//! The pipeline runs in order: parse, the OASIS UBL 2.1 XSD, the shared PINT
//! Schematron, then the PINT A-NZ Schematron. It never reports a run that
//! could not finish as a pass: such a run is `incomplete`, and a validator
//! without its artefacts reports `not_run`.
//!
//! The official artefacts are not part of this crate. OpenPeppol does not
//! allow the PINT rules to be redistributed, so download them first (see the
//! README) and point [`ArtefactDir`] at them; every file is checked against
//! the SHA-256 digests pinned in the crate's manifest before it is used.
//!
//! ```no_run
//! use nexustech_peppol::{ArtefactDir, Target, Validator};
//!
//! let validator = Validator::new(&ArtefactDir::new("artefacts/cache"), Target::PintAunz114);
//! let xml = std::fs::read("invoice.xml")?;
//! let result = validator.validate(&xml);
//! println!("{}", serde_json::to_string_pretty(&result)?);
//! # Ok::<(), Box<dyn std::error::Error>>(())
//! ```

mod artefacts;
mod ignore;
mod result;
mod schematron;
mod xsd;

pub use artefacts::{
    Archive, ArtefactDir, ArtefactSet, DocumentKind, MANIFEST, Manifest, SetStatus, Target, UBL_SET,
};
pub use ignore::IgnoreRule;
pub use result::{
    ArtefactDigests, FailedAssertion, Status, Step, StepName, StepStatus, Unsupported,
    ValidationResult, XsdError,
};

use artefacts::{aunz_file, pint_file};
use schematron::Rules;
use xml_adapters::XmlDoc;
use xsd::Xsd;

const UBL_INVOICE: &str = "urn:oasis:names:specification:ubl:schema:xsd:Invoice-2";
const UBL_CREDIT_NOTE: &str = "urn:oasis:names:specification:ubl:schema:xsd:CreditNote-2";

/// Limits on the documents the validator reads.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Limits {
    /// Largest document in bytes. Default 20 MiB.
    pub max_bytes: usize,
    /// Deepest element nesting. Default 64; UBL invoices need about 10.
    pub max_depth: usize,
    /// Most nodes (elements, attributes, text). Default 2,000,000.
    pub max_nodes: u32,
}

impl Default for Limits {
    fn default() -> Self {
        Limits {
            max_bytes: 20 * 1024 * 1024,
            max_depth: 64,
            max_nodes: 2_000_000,
        }
    }
}

struct RuleSet {
    pint: Rules,
    aunz: Rules,
    digests: ArtefactDigests,
}

struct Loaded {
    xsd: Xsd,
    invoice: RuleSet,
    credit_note: RuleSet,
}

/// A validator for one PINT A-NZ release. Build it once and reuse it: it
/// compiles the XSD and parses the rule files when it is made.
pub struct Validator {
    target: Target,
    limits: Limits,
    loaded: Result<Loaded, String>,
}

impl Validator {
    /// Load the artefacts for `target` from `dir`. Never fails: when the
    /// artefacts are missing or do not verify, every result is `not_run`
    /// and says why ([`Validator::ready`] tells you up front).
    pub fn new(dir: &ArtefactDir, target: Target) -> Validator {
        Validator {
            target,
            limits: Limits::default(),
            loaded: load(dir, target),
        }
    }

    /// Use other document limits.
    pub fn with_limits(mut self, limits: Limits) -> Validator {
        self.limits = limits;
        self
    }

    pub fn target(&self) -> Target {
        self.target
    }

    /// `Ok` when the artefacts loaded; otherwise why they did not.
    pub fn ready(&self) -> Result<(), &str> {
        self.loaded.as_ref().map(|_| ()).map_err(String::as_str)
    }

    /// Adjustments made to the rule files before they ran (see
    /// [`ValidationResult::notes`]).
    pub fn notes(&self) -> Vec<String> {
        match &self.loaded {
            Ok(loaded) => [&loaded.invoice, &loaded.credit_note]
                .iter()
                .flat_map(|set| set.pint.notes.iter().chain(&set.aunz.notes))
                .cloned()
                .collect(),
            Err(_) => Vec::new(),
        }
    }

    /// Validate one document.
    pub fn validate(&self, xml: &[u8]) -> ValidationResult {
        self.validate_ignoring(xml, &[])
    }

    /// Validate one document, ignoring the failed assertions `ignore` covers,
    /// such as the `ignorable` list `toUbl` returns in validation-only mode.
    /// An ignored failure is listed in its step's `ignored`, not `failed`,
    /// and does not fail the step. XSD and parse errors are never ignored.
    pub fn validate_ignoring(&self, xml: &[u8], ignore: &[IgnoreRule]) -> ValidationResult {
        let mut result = ValidationResult {
            status: Status::NotRun,
            not_ready: true,
            target: self.target.id().to_owned(),
            artefacts: None,
            steps: Vec::new(),
            reason: None,
            notes: Vec::new(),
        };
        let loaded = match &self.loaded {
            Ok(loaded) => loaded,
            Err(reason) => {
                result.reason = Some(reason.clone());
                return result;
            }
        };
        result.not_ready = false;

        // 1. Parse.
        let (kind, tree) = match parse(xml, &self.limits) {
            Ok(parsed) => parsed,
            Err(error) => {
                result.status = Status::Fail;
                result.reason = Some(error.message.clone());
                let mut step = Step::new(StepName::Parse, StepStatus::Fail);
                step.errors.push(error);
                result.steps.push(step);
                for name in [StepName::Xsd, StepName::Pint, StepName::PintAunz] {
                    result.steps.push(Step::new(name, StepStatus::Skipped));
                }
                return result;
            }
        };
        result
            .steps
            .push(Step::new(StepName::Parse, StepStatus::Pass));
        let rules = match kind {
            DocumentKind::Invoice => &loaded.invoice,
            DocumentKind::CreditNote => &loaded.credit_note,
        };
        result.artefacts = Some(rules.digests.clone());
        result.notes = rules
            .pint
            .notes
            .iter()
            .chain(&rules.aunz.notes)
            .cloned()
            .collect();

        // 2. Structure. The Schematron steps do not run on a document the XSD refuses.
        let errors = loaded.xsd.validate(kind, xml);
        let structure_ok = errors.is_empty();
        let mut step = Step::new(
            StepName::Xsd,
            if structure_ok {
                StepStatus::Pass
            } else {
                StepStatus::Fail
            },
        );
        step.errors = errors;
        result.steps.push(step);

        // 3 and 4. Business rules.
        if structure_ok {
            let document = XmlDoc::from_roxmltree(&tree);
            for (name, set) in [
                (StepName::Pint, &rules.pint),
                (StepName::PintAunz, &rules.aunz),
            ] {
                let mut step = set.run(name, &document);
                ignore::apply(&mut step, ignore);
                result.steps.push(step);
            }
        } else {
            result
                .steps
                .push(Step::new(StepName::Pint, StepStatus::Skipped));
            result
                .steps
                .push(Step::new(StepName::PintAunz, StepStatus::Skipped));
        }

        // A genuine failure outranks an unfinished step: the document is
        // invalid whatever the unfinished step would have found.
        let statuses: Vec<StepStatus> = result.steps.iter().map(|s| s.status).collect();
        result.status = if statuses.contains(&StepStatus::Fail) {
            Status::Fail
        } else if statuses.contains(&StepStatus::Incomplete) {
            // An unfinished step is the validator's limit, not the document's
            // fault: the XSD passed, so the rules should have run.
            result.not_ready = true;
            Status::Incomplete
        } else {
            Status::Pass
        };
        result
    }
}

fn load(dir: &ArtefactDir, target: Target) -> Result<Loaded, String> {
    let missing = |set: &str| match dir.status(set) {
        SetStatus::Ready => None,
        SetStatus::Unknown => Some(format!("{set} is not in the manifest")),
        SetStatus::Missing { files } => Some(format!(
            "{set} is not downloaded ({} of its files are missing from {}); run `bun run artefacts` or see the README",
            files.len(),
            dir.root().display()
        )),
        SetStatus::Mismatch { files } => Some(format!(
            "{set} has files that differ from the pinned digests ({}); they were not used",
            files.join(", ")
        )),
    };
    if let Some(reason) = missing(target.id()).or_else(|| missing(UBL_SET)) {
        return Err(reason);
    }
    let rule_set = |kind: DocumentKind| -> Result<RuleSet, String> {
        let read = |path: &str| -> Result<String, String> {
            let bytes = dir.read_verified(target.id(), path)?;
            String::from_utf8(bytes).map_err(|_| format!("{path} is not UTF-8"))
        };
        let (pint_path, aunz_path) = (pint_file(kind), aunz_file(kind));
        let pinned = |path: &str| dir.pinned(target.id(), path).unwrap_or_default().to_owned();
        let in_dir = |path: &str| format!("{}/{path}", target.id());
        Ok(RuleSet {
            pint: Rules::load(&read(&pint_path)?, &in_dir(&pint_path))?,
            aunz: Rules::load(&read(&aunz_path)?, &in_dir(&aunz_path))?,
            digests: ArtefactDigests {
                manifest: dir.manifest().digest().to_owned(),
                xsd: dir.archive_digest(UBL_SET).unwrap_or_default().to_owned(),
                pint: pinned(&pint_path),
                aunz: pinned(&aunz_path),
                pint_path: in_dir(&pint_path),
                aunz_path: in_dir(&aunz_path),
            },
        })
    };
    Ok(Loaded {
        xsd: Xsd::load(dir)?,
        invoice: rule_set(DocumentKind::Invoice)?,
        credit_note: rule_set(DocumentKind::CreditNote)?,
    })
}

fn parse_error(code: &str, message: String) -> XsdError {
    XsdError {
        code: code.to_owned(),
        message,
        path: None,
        line: None,
        column: None,
    }
}

/// Read the document safely: size limit, no DOCTYPE (so no entities beyond
/// the predefined five), node and depth limits, and a UBL Invoice or
/// CreditNote root.
fn parse<'a>(
    xml: &'a [u8],
    limits: &Limits,
) -> Result<(DocumentKind, roxmltree::Document<'a>), XsdError> {
    if xml.len() > limits.max_bytes {
        return Err(parse_error(
            "too_large",
            format!(
                "the document is {} bytes; the limit is {}",
                xml.len(),
                limits.max_bytes
            ),
        ));
    }
    let text = std::str::from_utf8(xml)
        .map_err(|e| parse_error("not_well_formed", format!("the document is not UTF-8: {e}")))?;
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let options = roxmltree::ParsingOptions {
        allow_dtd: false,
        nodes_limit: limits.max_nodes,
        ..Default::default()
    };
    let tree = roxmltree::Document::parse_with_options(text, options).map_err(|e| match e {
        roxmltree::Error::DtdDetected => parse_error(
            "doctype",
            "the document has a DOCTYPE, which e-invoices never need; it was not read".to_owned(),
        ),
        roxmltree::Error::NodesLimitReached => parse_error(
            "too_large",
            format!("the document has more than {} nodes", limits.max_nodes),
        ),
        other => {
            let at = other.pos();
            XsdError {
                code: "not_well_formed".to_owned(),
                message: other.to_string(),
                path: None,
                line: Some(at.row),
                column: Some(at.col),
            }
        }
    })?;
    if let Some(deep) = tree
        .descendants()
        .find(|n| n.is_element() && n.ancestors().count() > limits.max_depth + 1)
    {
        let at = tree.text_pos_at(deep.range().start);
        return Err(XsdError {
            code: "too_deep".to_owned(),
            message: format!("elements are nested more than {} deep", limits.max_depth),
            path: None,
            line: Some(at.row),
            column: Some(at.col),
        });
    }
    let root = tree.root_element().tag_name();
    let kind = match (root.namespace(), root.name()) {
        (Some(UBL_INVOICE), "Invoice") => DocumentKind::Invoice,
        (Some(UBL_CREDIT_NOTE), "CreditNote") => DocumentKind::CreditNote,
        (namespace, name) => {
            return Err(parse_error(
                "wrong_root",
                format!(
                    "the root element is {{{}}}{name}; expected a UBL 2.1 Invoice or CreditNote",
                    namespace.unwrap_or("")
                ),
            ));
        }
    };
    Ok((kind, tree))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn code(xml: &str) -> String {
        match parse(xml.as_bytes(), &Limits::default()) {
            Ok(_) => "ok".to_owned(),
            Err(e) => e.code,
        }
    }

    #[test]
    fn parse_refuses_hostile_and_wrong_documents() {
        let invoice = format!(r#"<Invoice xmlns="{UBL_INVOICE}"/>"#);
        assert_eq!(code(&invoice), "ok");
        assert_eq!(code(&format!("\u{feff}{invoice}")), "ok");
        assert_eq!(
            code(&format!(r#"<CreditNote xmlns="{UBL_CREDIT_NOTE}"/>"#)),
            "ok"
        );
        assert_eq!(
            code(&format!(
                r#"<!DOCTYPE x [<!ENTITY a "aaaa">]><Invoice xmlns="{UBL_INVOICE}">&a;</Invoice>"#
            )),
            "doctype"
        );
        assert_eq!(
            code(&format!(
                r#"<!DOCTYPE x SYSTEM "file:///etc/passwd"><Invoice xmlns="{UBL_INVOICE}"/>"#
            )),
            "doctype"
        );
        assert_eq!(code("<Invoice/>"), "wrong_root");
        assert_eq!(
            code(&format!(r#"<Order xmlns="{UBL_INVOICE}"/>"#)),
            "wrong_root"
        );
        assert_eq!(code("<Invoice"), "not_well_formed");
        let deep = format!(
            r#"<Invoice xmlns="{UBL_INVOICE}">{}{}</Invoice>"#,
            "<a>".repeat(80),
            "</a>".repeat(80)
        );
        assert_eq!(code(&deep), "too_deep");
        let limits = Limits {
            max_bytes: 10,
            ..Limits::default()
        };
        assert_eq!(
            parse(invoice.as_bytes(), &limits).err().unwrap().code,
            "too_large"
        );
        let limits = Limits {
            max_nodes: 3,
            ..Limits::default()
        };
        let many = format!(r#"<Invoice xmlns="{UBL_INVOICE}"><a/><a/><a/><a/></Invoice>"#);
        assert_eq!(
            parse(many.as_bytes(), &limits).err().unwrap().code,
            "too_large"
        );
        assert_eq!(
            parse(&[0xff, 0xfe, 0x3c], &Limits::default())
                .err()
                .unwrap()
                .code,
            "not_well_formed"
        );
    }

    #[test]
    fn without_artefacts_nothing_is_claimed() {
        let validator = Validator::new(
            &ArtefactDir::new("/nonexistent/peppol"),
            Target::PintAunz114,
        );
        assert!(validator.ready().is_err());
        let result = validator.validate(format!(r#"<Invoice xmlns="{UBL_INVOICE}"/>"#).as_bytes());
        assert_eq!(result.status, Status::NotRun);
        assert!(result.not_ready);
        assert!(result.steps.is_empty());
        assert!(result.artefacts.is_none());
        assert!(result.reason.unwrap().contains("not downloaded"));
        assert!(validator.notes().is_empty());
    }
}
