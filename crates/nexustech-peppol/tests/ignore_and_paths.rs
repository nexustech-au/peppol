//! The ignore list and the rule file paths, against the official artefacts in
//! artefacts/cache (`bun run artefacts` at the repository root). Without them
//! these tests print a notice and pass vacuously, as in official.rs.

use std::path::{Path, PathBuf};

use nexustech_peppol::{ArtefactDir, IgnoreRule, Status, StepStatus, Target, Validator};
use sha2::{Digest, Sha256};

fn cache() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../artefacts/cache")
}

fn present() -> bool {
    let ok = Target::ALL.iter().all(|t| cache().join(t.id()).is_dir())
        && cache().join("ubl@2.1").is_dir();
    if !ok {
        eprintln!(
            "artefacts/cache is empty: run `bun run artefacts` at the repository root to run these tests"
        );
    }
    ok
}

const SELLER_ENDPOINT: &str =
    "/Invoice/cac:AccountingSupplierParty[1]/cac:Party[1]/cbc:EndpointID[1]";

/// The official AU invoice with the seller's endpoint ABN broken, so that
/// ibr-120 fails at the seller's EndpointID and nowhere else.
fn broken(target: Target) -> Vec<u8> {
    let path = cache()
        .join(target.id())
        .join("trn-invoice/example/AU Invoice.xml");
    let text = std::fs::read_to_string(path).unwrap();
    let from = r#"<cbc:EndpointID schemeID="0151">47555222000<"#;
    assert!(text.contains(from));
    text.replacen(from, r#"<cbc:EndpointID schemeID="0151">12345678901<"#, 1)
        .into_bytes()
}

fn failed_rules(result: &nexustech_peppol::ValidationResult) -> Vec<(String, String)> {
    result
        .steps
        .iter()
        .flat_map(|s| s.failed.iter().filter(|f| f.flag != "warning"))
        .map(|f| (f.rule.clone(), f.location.clone()))
        .collect()
}

#[test]
fn ignored_failures_do_not_fail_the_document() {
    if !present() {
        return;
    }
    for target in Target::ALL {
        let validator = Validator::new(&ArtefactDir::new(cache()), target);
        let xml = broken(target);

        let plain = validator.validate(&xml);
        assert_eq!(plain.status, Status::Fail, "{target}");
        let failures = failed_rules(&plain);
        assert!(!failures.is_empty());
        assert!(
            failures
                .iter()
                .all(|(rule, at)| rule == "ibr-120" && at.starts_with(SELLER_ENDPOINT)),
            "{target}: {failures:?}"
        );
        assert!(plain.steps.iter().all(|s| s.ignored.is_empty()));
        // An empty list changes nothing.
        assert_eq!(
            failed_rules(&validator.validate_ignoring(&xml, &[])),
            failures
        );

        for ignore in [
            vec![IgnoreRule::new("ibr-120")],
            vec![IgnoreRule::at("ibr-120", SELLER_ENDPOINT)],
            vec![IgnoreRule::new("ibr-081"), IgnoreRule::new("ibr-120")],
        ] {
            let result = validator.validate_ignoring(&xml, &ignore);
            assert_eq!(
                result.status,
                Status::Pass,
                "{target} {ignore:?}: {result:#?}"
            );
            assert!(failed_rules(&result).is_empty());
            let ignored: Vec<&str> = result
                .steps
                .iter()
                .flat_map(|s| s.ignored.iter().map(|f| f.rule.as_str()))
                .collect();
            assert_eq!(ignored.len(), failures.len());
            assert!(ignored.iter().all(|r| *r == "ibr-120"));
        }

        // A rule at another location, or another rule, ignores nothing.
        for ignore in [
            vec![IgnoreRule::at(
                "ibr-120",
                "/Invoice/cac:AccountingCustomerParty[1]",
            )],
            vec![IgnoreRule::new("ibr-081")],
        ] {
            let result = validator.validate_ignoring(&xml, &ignore);
            assert_eq!(result.status, Status::Fail, "{target} {ignore:?}");
            assert_eq!(failed_rules(&result), failures);
            assert!(result.steps.iter().all(|s| s.ignored.is_empty()));
        }

        // The ignored list is in the JSON, under its step.
        let json =
            serde_json::to_value(validator.validate_ignoring(&xml, &[IgnoreRule::new("ibr-120")]))
                .unwrap();
        let steps = json["steps"].as_array().unwrap();
        assert!(steps.iter().any(|s| s["ignored"][0]["rule"] == "ibr-120"));
        assert!(steps.iter().all(|s| s["status"] != "fail"));
    }
}

#[test]
fn an_ignore_list_never_hides_a_structure_error() {
    if !present() {
        return;
    }
    let validator = Validator::new(&ArtefactDir::new(cache()), Target::PintAunz114);
    let text = String::from_utf8(broken(Target::PintAunz114)).unwrap();
    let xml = text.replacen("<cbc:IssueDate>", "<cbc:Unknown/><cbc:IssueDate>", 1);
    let result = validator.validate_ignoring(xml.as_bytes(), &[IgnoreRule::new("ibr-120")]);
    assert_eq!(result.status, Status::Fail);
    let xsd = result
        .steps
        .iter()
        .find(|s| s.status == StepStatus::Fail)
        .unwrap();
    assert!(!xsd.errors.is_empty());
}

#[test]
fn a_result_names_the_rule_files_its_digests_are_of() {
    if !present() {
        return;
    }
    for target in Target::ALL {
        let validator = Validator::new(&ArtefactDir::new(cache()), target);
        for (example, folder) in [
            ("trn-invoice/example/AU Invoice.xml", "trn-invoice"),
            (
                "trn-creditnote/example/AU Credit note.xml",
                "trn-creditnote",
            ),
        ] {
            let xml = std::fs::read(cache().join(target.id()).join(example)).unwrap();
            let result = validator.validate(&xml);
            let a = result.artefacts.as_ref().unwrap();
            assert_eq!(
                a.pint_path,
                format!(
                    "{}/{folder}/schematron/PINT-UBL-validation-preprocessed.sch",
                    target.id()
                )
            );
            assert_eq!(
                a.aunz_path,
                format!(
                    "{}/{folder}/schematron/PINT-jurisdiction-aligned-rules.sch",
                    target.id()
                )
            );
            // Each path, read from the artefact directory, has the digest named beside it.
            for (path, digest) in [(&a.pint_path, &a.pint), (&a.aunz_path, &a.aunz)] {
                let bytes = std::fs::read(cache().join(path)).unwrap();
                assert_eq!(&hex(&Sha256::digest(&bytes)), digest, "{path}");
            }
            let json = serde_json::to_value(&result).unwrap();
            assert_eq!(json["artefacts"]["pintPath"], a.pint_path.as_str());
            assert_eq!(json["artefacts"]["aunzPath"], a.aunz_path.as_str());
        }
    }
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}
