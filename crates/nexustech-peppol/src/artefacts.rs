//! The official artefacts: which files each target needs, and checking a
//! directory of them against the pinned SHA-256 digests in the manifest.
//!
//! The artefacts are never packaged with this crate. OpenPeppol does not allow
//! the PINT rules to be redistributed, so they are downloaded (by the caller,
//! or by `bun run artefacts` in this repository) into a directory laid out as
//! `<dir>/<set-id>/<path>`, for example
//! `<dir>/pint-aunz@1.1.4/trn-invoice/schematron/PINT-jurisdiction-aligned-rules.sch`.

use std::collections::BTreeMap;
use std::fmt;
use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

/// The manifest this crate was built with: digests only, no content.
pub const MANIFEST: &str = include_str!("../manifest.json");

/// The UBL 2.1 schema set every target uses.
pub const UBL_SET: &str = "ubl@2.1";

/// A PINT A-NZ release the validator can run.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize)]
pub enum Target {
    /// `pint-aunz@1.1.3`, in force until 2027-03-07.
    #[serde(rename = "pint-aunz@1.1.3")]
    PintAunz113,
    /// `pint-aunz@1.1.4`, mandatory from 2027-03-08.
    #[serde(rename = "pint-aunz@1.1.4")]
    PintAunz114,
}

impl Target {
    /// Every target, oldest first.
    pub const ALL: [Target; 2] = [Target::PintAunz113, Target::PintAunz114];

    /// The set id, such as `pint-aunz@1.1.4`.
    pub fn id(self) -> &'static str {
        match self {
            Target::PintAunz113 => "pint-aunz@1.1.3",
            Target::PintAunz114 => "pint-aunz@1.1.4",
        }
    }

    /// The first day this release is mandatory, as an ISO date.
    pub fn mandatory_from(self) -> &'static str {
        match self {
            Target::PintAunz113 => "2026-06-08",
            Target::PintAunz114 => "2027-03-08",
        }
    }

    /// The release mandatory on `day` (an ISO date, `YYYY-MM-DD`): the latest
    /// one whose start is on or before it, else the oldest.
    pub fn mandatory_on(day: &str) -> Target {
        Target::ALL
            .into_iter()
            .rev()
            .find(|target| target.mandatory_from() <= day)
            .unwrap_or(Target::PintAunz113)
    }
}

impl fmt::Display for Target {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.id())
    }
}

impl std::str::FromStr for Target {
    type Err = String;
    fn from_str(value: &str) -> Result<Self, Self::Err> {
        Target::ALL
            .into_iter()
            .find(|target| target.id() == value)
            .ok_or_else(|| {
                format!("unknown target {value:?}; expected pint-aunz@1.1.3 or pint-aunz@1.1.4")
            })
    }
}

/// The document a rule set is for.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum DocumentKind {
    Invoice,
    CreditNote,
}

impl DocumentKind {
    pub(crate) fn folder(self) -> &'static str {
        match self {
            DocumentKind::Invoice => "trn-invoice",
            DocumentKind::CreditNote => "trn-creditnote",
        }
    }

    pub(crate) fn xsd(self) -> &'static str {
        match self {
            DocumentKind::Invoice => "xsd/maindoc/UBL-Invoice-2.1.xsd",
            DocumentKind::CreditNote => "xsd/maindoc/UBL-CreditNote-2.1.xsd",
        }
    }
}

/// The shared PINT rule file, inside a target's set.
pub(crate) fn pint_file(kind: DocumentKind) -> String {
    format!(
        "{}/schematron/PINT-UBL-validation-preprocessed.sch",
        kind.folder()
    )
}

/// The PINT A-NZ rule file, inside a target's set.
pub(crate) fn aunz_file(kind: DocumentKind) -> String {
    format!(
        "{}/schematron/PINT-jurisdiction-aligned-rules.sch",
        kind.folder()
    )
}

/// The pinned digests of one downloaded archive.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArtefactSet {
    pub kind: String,
    pub version: String,
    /// Where the archive is downloaded from.
    pub source: String,
    /// `published`, or `draft` for a release only on test-docs.peppol.eu.
    pub status: String,
    pub archive: Archive,
    /// Path inside the set -> SHA-256.
    pub files: BTreeMap<String, String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Archive {
    pub sha256: String,
    pub bytes: u64,
}

/// The manifest: a SHA-256 for every artefact file.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Manifest {
    pub manifest_version: u32,
    pub sets: BTreeMap<String, ArtefactSet>,
    #[serde(skip)]
    digest: String,
}

impl Manifest {
    /// The manifest built into this crate.
    pub fn builtin() -> Manifest {
        Manifest::parse(MANIFEST).expect("the built-in manifest is valid")
    }

    /// Read a manifest from its JSON text.
    pub fn parse(text: &str) -> Result<Manifest, String> {
        let mut manifest: Manifest =
            serde_json::from_str(text).map_err(|e| format!("manifest: {e}"))?;
        if manifest.manifest_version != 1 {
            return Err(format!(
                "manifest version {} is not supported",
                manifest.manifest_version
            ));
        }
        manifest.digest = sha256_hex(text.as_bytes());
        Ok(manifest)
    }

    /// The SHA-256 of the manifest text.
    pub fn digest(&self) -> &str {
        &self.digest
    }
}

/// The state of one set in a directory.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum SetStatus {
    /// Every file is present with its pinned digest.
    Ready,
    /// The set is not in the manifest.
    Unknown,
    /// Files are absent.
    Missing { files: Vec<String> },
    /// Files are present with another digest. They are not used.
    Mismatch { files: Vec<String> },
}

/// A directory of downloaded artefacts, checked against a manifest.
#[derive(Debug, Clone)]
pub struct ArtefactDir {
    root: PathBuf,
    manifest: Manifest,
}

impl ArtefactDir {
    /// A directory checked against the built-in manifest.
    pub fn new(root: impl Into<PathBuf>) -> ArtefactDir {
        ArtefactDir {
            root: root.into(),
            manifest: Manifest::builtin(),
        }
    }

    /// A directory checked against another manifest (for tests and new releases).
    pub fn with_manifest(root: impl Into<PathBuf>, manifest: Manifest) -> ArtefactDir {
        ArtefactDir {
            root: root.into(),
            manifest,
        }
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    pub fn manifest(&self) -> &Manifest {
        &self.manifest
    }

    /// Check every file of a set. Reads and hashes them all.
    pub fn status(&self, set_id: &str) -> SetStatus {
        let Some(set) = self.manifest.sets.get(set_id) else {
            return SetStatus::Unknown;
        };
        let (mut missing, mut mismatch) = (Vec::new(), Vec::new());
        for (path, digest) in &set.files {
            match fs::read(self.root.join(set_id).join(path)) {
                Err(_) => missing.push(path.clone()),
                Ok(bytes) if sha256_hex(&bytes) != *digest => mismatch.push(path.clone()),
                Ok(_) => {}
            }
        }
        if !mismatch.is_empty() {
            SetStatus::Mismatch { files: mismatch }
        } else if !missing.is_empty() {
            SetStatus::Missing { files: missing }
        } else {
            SetStatus::Ready
        }
    }

    /// The state of every set in the manifest.
    pub fn status_all(&self) -> BTreeMap<String, SetStatus> {
        self.manifest
            .sets
            .keys()
            .map(|id| (id.clone(), self.status(id)))
            .collect()
    }

    /// Read one file of a set, refusing it unless its digest is the pinned one.
    pub fn read_verified(&self, set_id: &str, path: &str) -> Result<Vec<u8>, String> {
        let set = self
            .manifest
            .sets
            .get(set_id)
            .ok_or_else(|| format!("{set_id} is not in the manifest"))?;
        let digest = set
            .files
            .get(path)
            .ok_or_else(|| format!("{set_id}/{path} is not in the manifest"))?;
        let bytes = fs::read(self.root.join(set_id).join(path))
            .map_err(|e| format!("{set_id}/{path} could not be read: {e}"))?;
        if sha256_hex(&bytes) != *digest {
            return Err(format!(
                "{set_id}/{path} does not have its pinned digest; it was not used"
            ));
        }
        Ok(bytes)
    }

    /// The digest the manifest pins for a file.
    pub(crate) fn pinned(&self, set_id: &str, path: &str) -> Option<&str> {
        self.manifest
            .sets
            .get(set_id)?
            .files
            .get(path)
            .map(String::as_str)
    }

    pub(crate) fn archive_digest(&self, set_id: &str) -> Option<&str> {
        self.manifest
            .sets
            .get(set_id)
            .map(|set| set.archive.sha256.as_str())
    }
}

pub(crate) fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut out = String::with_capacity(64);
    for byte in digest {
        use std::fmt::Write;
        let _ = write!(out, "{byte:02x}");
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mandatory_versions_by_day() {
        assert_eq!(Target::mandatory_on("2026-12-18"), Target::PintAunz113);
        assert_eq!(Target::mandatory_on("2027-03-07"), Target::PintAunz113);
        assert_eq!(Target::mandatory_on("2027-03-08"), Target::PintAunz114);
        assert_eq!(Target::mandatory_on("2020-01-15"), Target::PintAunz113);
    }

    #[test]
    fn targets_parse_and_print() {
        for target in Target::ALL {
            assert_eq!(target.id().parse::<Target>(), Ok(target));
            assert_eq!(target.to_string(), target.id());
        }
        assert!("pint-aunz@9".parse::<Target>().is_err());
    }

    #[test]
    fn builtin_manifest_pins_every_file_the_validator_reads() {
        let manifest = Manifest::builtin();
        assert_eq!(manifest.digest().len(), 64);
        for target in Target::ALL {
            let set = &manifest.sets[target.id()];
            for kind in [DocumentKind::Invoice, DocumentKind::CreditNote] {
                assert!(
                    set.files.contains_key(&pint_file(kind)),
                    "{target} {kind:?}"
                );
                assert!(
                    set.files.contains_key(&aunz_file(kind)),
                    "{target} {kind:?}"
                );
            }
        }
        let ubl = &manifest.sets[UBL_SET];
        for kind in [DocumentKind::Invoice, DocumentKind::CreditNote] {
            assert!(ubl.files.contains_key(kind.xsd()));
        }
    }

    #[test]
    fn builtin_manifest_matches_the_repository_copy() {
        let repo = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../artefacts/manifest.json");
        if let Ok(text) = fs::read_to_string(repo) {
            assert_eq!(
                text, MANIFEST,
                "copy artefacts/manifest.json to crates/nexustech-peppol/manifest.json"
            );
        }
    }

    #[test]
    fn a_missing_directory_is_missing_not_ready() {
        let dir = ArtefactDir::new("/nonexistent/peppol-artefacts");
        assert!(matches!(
            dir.status("pint-aunz@1.1.4"),
            SetStatus::Missing { .. }
        ));
        assert_eq!(dir.status("pint-aunz@0.0.0"), SetStatus::Unknown);
        assert!(
            dir.read_verified("pint-aunz@1.1.4", &pint_file(DocumentKind::Invoice))
                .is_err()
        );
    }

    #[test]
    fn hex_digest() {
        assert_eq!(
            sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }
}
