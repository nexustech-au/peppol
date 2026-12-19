//! The structure step: the OASIS UBL 2.1 XSD.
//!
//! The schema compiler reads only files already checked against the manifest:
//! they are served from memory under the `ubl21:` scheme, so an `xs:import`
//! can reach neither the file system nor the network.

use std::collections::HashMap;

use xsd_schema::validation::{
    CollectingValidationSink, SchemaValidator, ValidationFlags, drive_quick_xml_bytes,
};
use xsd_schema::{SchemaError, SchemaLoader, SchemaResult, SchemaSet, SchemaSetBuilder};

use crate::artefacts::{ArtefactDir, DocumentKind, UBL_SET};
use crate::result::XsdError;

const SCHEME: &str = "ubl21:///";

/// Verified schema documents, by path inside the UBL set.
#[derive(Debug)]
struct MemoryLoader(HashMap<String, String>);

impl SchemaLoader for MemoryLoader {
    fn load(&self, location: &str) -> SchemaResult<String> {
        location
            .strip_prefix(SCHEME)
            .and_then(|path| self.0.get(path))
            .cloned()
            .ok_or_else(|| {
                SchemaError::resolution(format!("{location} is not a pinned UBL 2.1 schema"))
            })
    }

    fn can_load(&self, location: &str) -> bool {
        location.starts_with(SCHEME)
    }
}

/// The compiled UBL 2.1 Invoice and CreditNote schemas.
pub(crate) struct Xsd {
    invoice: SchemaSet,
    credit_note: SchemaSet,
}

impl Xsd {
    pub(crate) fn load(dir: &ArtefactDir) -> Result<Xsd, String> {
        let set = dir
            .manifest()
            .sets
            .get(UBL_SET)
            .ok_or_else(|| format!("{UBL_SET} is not in the manifest"))?;
        let mut files = HashMap::new();
        for path in set.files.keys() {
            let bytes = dir.read_verified(UBL_SET, path)?;
            let text =
                String::from_utf8(bytes).map_err(|_| format!("{UBL_SET}/{path} is not UTF-8"))?;
            files.insert(path.clone(), text);
        }
        let compile = |kind: DocumentKind| -> Result<SchemaSet, String> {
            let builder = SchemaSetBuilder::with_loader(Box::new(MemoryLoader(files.clone())));
            let location = format!("{SCHEME}{}", kind.xsd());
            let compiled = builder
                .add("", &location)
                .and_then(|b| b.compile())
                .map_err(|e| format!("{}: {e}", kind.xsd()))?;
            if let Some(failure) = compiled.directive_failures().first() {
                return Err(format!("{}: {failure:?}", kind.xsd()));
            }
            Ok(compiled.into_schema_set())
        };
        Ok(Xsd {
            invoice: compile(DocumentKind::Invoice)?,
            credit_note: compile(DocumentKind::CreditNote)?,
        })
    }

    /// Validate a document already parsed and checked (no DOCTYPE, size and
    /// depth within limits). Returns the errors; empty means valid.
    pub(crate) fn validate(&self, kind: DocumentKind, xml: &[u8]) -> Vec<XsdError> {
        let set = match kind {
            DocumentKind::Invoice => &self.invoice,
            DocumentKind::CreditNote => &self.credit_note,
        };
        let flags = ValidationFlags::default() & !ValidationFlags::BUILD_PSVI_TYPED_VALUES;
        let validator = SchemaValidator::new(set, flags);
        let (mut errors, mut warnings) = (Vec::new(), Vec::new());
        let mut runtime = validator.start_run(CollectingValidationSink {
            errors: &mut errors,
            warnings: &mut warnings,
        });
        let driven = drive_quick_xml_bytes(xml, &mut runtime, set);
        drop(runtime);
        let mut out: Vec<XsdError> = errors
            .iter()
            .map(|error| {
                let location = error.location.as_ref();
                XsdError {
                    code: error.constraint.to_owned(),
                    message: error.message.clone(),
                    path: error.element_path().map(str::to_owned),
                    line: location.map(|l| l.line as u32),
                    column: location.map(|l| l.column as u32),
                }
            })
            .collect();
        if let Err(error) = driven {
            out.push(XsdError {
                code: "not_well_formed".to_owned(),
                message: error.to_string(),
                path: None,
                line: None,
                column: None,
            });
        }
        out
    }
}
