//! Runs the validator against the official artefacts in artefacts/cache.
//! They are downloaded, never committed (`bun run artefacts` at the repository
//! root); without them these tests print a notice and pass vacuously, so
//! CI must download them first. Broken documents are made at test time by
//! editing an official example, so no OpenPeppol file is copied into the repo.
//

use std::path::{Path, PathBuf};

use nexustech_peppol::{
    ArtefactDir, Status, StepName, StepStatus, Target, ValidationResult, Validator,
};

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

// A Validator is Send but not Sync (the compiled XSD is not), so each test
// thread builds its own; loading takes about 100 ms.
thread_local! {
    static V113: &'static Validator = Box::leak(Box::new(Validator::new(&ArtefactDir::new(cache()), Target::PintAunz113)));
    static V114: &'static Validator = Box::leak(Box::new(Validator::new(&ArtefactDir::new(cache()), Target::PintAunz114)));
}

fn validator(target: Target) -> &'static Validator {
    match target {
        Target::PintAunz113 => V113.with(|v| *v),
        Target::PintAunz114 => V114.with(|v| *v),
    }
}

fn examples(target: Target) -> Vec<PathBuf> {
    let mut out = Vec::new();
    for folder in ["trn-invoice", "trn-creditnote"] {
        let dir = cache().join(target.id()).join(folder).join("example");
        for entry in std::fs::read_dir(dir).expect("example folder") {
            out.push(entry.unwrap().path());
        }
    }
    out.sort();
    out
}

fn example(target: Target, name: &str) -> String {
    std::fs::read_to_string(cache().join(target.id()).join(name)).unwrap()
}

/// Replace the `n`th (from 0) occurrence of `from`.
fn replace_nth(text: &str, from: &str, to: &str, n: usize) -> String {
    let (at, _) = text
        .match_indices(from)
        .nth(n)
        .unwrap_or_else(|| panic!("{from:?} #{n} not found"));
    format!("{}{to}{}", &text[..at], &text[at + from.len()..])
}

fn rules(result: &ValidationResult) -> Vec<String> {
    result
        .steps
        .iter()
        .flat_map(|s| s.failed.iter().map(|f| f.rule.clone()))
        .collect()
}

fn xsd_codes(result: &ValidationResult) -> Vec<String> {
    result
        .steps
        .iter()
        .flat_map(|s| s.errors.iter().map(|e| e.code.clone()))
        .collect()
}

#[test]
fn every_official_example_passes() {
    if !present() {
        return;
    }
    for target in Target::ALL {
        let validator = validator(target);
        validator.ready().unwrap();
        let files = examples(target);
        assert!(files.len() >= 19, "{target}: {} examples", files.len());
        for file in files {
            let result = validator.validate(&std::fs::read(&file).unwrap());
            assert_eq!(
                result.status,
                Status::Pass,
                "{target} {}: {result:#?}",
                file.display()
            );
            assert!(!result.not_ready);
            assert_eq!(result.target, target.id());
            let steps: Vec<StepName> = result.steps.iter().map(|s| s.step).collect();
            assert_eq!(
                steps,
                [
                    StepName::Parse,
                    StepName::Xsd,
                    StepName::Pint,
                    StepName::PintAunz
                ]
            );
            let digests = result.artefacts.as_ref().unwrap();
            assert_eq!(
                digests.xsd,
                "60b80d76394a8a2add90723ecb8e0e2e9d826775de9749df37a72d60703f86ed"
            );
            assert_eq!(digests.pint.len(), 64);
        }
    }
}

const INVOICE: &str = "trn-invoice/example/AU Invoice.xml";

/// (what is broken, from, to, occurrence, the rules that must fire)
const BROKEN: &[(&str, &str, &str, usize, &[&str])] = &[
    (
        "seller EndpointID ABN fails modulus 89",
        r#"<cbc:EndpointID schemeID="0151">47555222000<"#,
        r#"<cbc:EndpointID schemeID="0151">12345678901<"#,
        0,
        &["ibr-120"],
    ),
    (
        "seller legal entity ABN fails modulus 89",
        r#"<cbc:CompanyID schemeID="0151">47555222000<"#,
        r#"<cbc:CompanyID schemeID="0151">12345678901<"#,
        0,
        &["ibr-120"],
    ),
    (
        "seller EndpointID has no schemeID",
        r#"<cbc:EndpointID schemeID="0151">47555222000<"#,
        "<cbc:EndpointID>47555222000<",
        0,
        &["ibr-062"],
    ),
    (
        "TaxTotal is not the sum of the subtotals",
        r#"<cbc:TaxAmount currencyID="AUD">148.74<"#,
        r#"<cbc:TaxAmount currencyID="AUD">158.74<"#,
        0,
        &["ibr-co-14", "ibr-co-15"],
    ),
    (
        "three decimals on the amount payable",
        r#"<cbc:PayableAmount currencyID="AUD">1636.14<"#,
        r#"<cbc:PayableAmount currencyID="AUD">1636.140<"#,
        0,
        &["ibr-091", "aligned-ibrp-005"],
    ),
    (
        "amount payable is wrong",
        r#"<cbc:PayableAmount currencyID="AUD">1636.14<"#,
        r#"<cbc:PayableAmount currencyID="AUD">1636.15<"#,
        0,
        &["ibr-co-16"],
    ),
    (
        "a line has no tax category",
        "<cbc:ID>S</cbc:ID>",
        "",
        3,
        &["ibr-sr-58", "aligned-ibrp-050-aunz"],
    ),
    (
        "category S at 0%",
        "<cbc:Percent>10</cbc:Percent>",
        "<cbc:Percent>0</cbc:Percent>",
        0,
        &["aligned-ibrp-s-07-aunz"],
    ),
    (
        "CustomizationID of another jurisdiction",
        "urn:peppol:pint:billing-1@aunz-1",
        "urn:peppol:pint:billing-1@sg-1",
        0,
        &["aligned-ibrp-001-aunz"],
    ),
];

#[test]
fn each_rule_family_fails_a_broken_invoice() {
    if !present() {
        return;
    }
    for target in Target::ALL {
        let base = example(target, INVOICE);
        for (what, from, to, n, expected) in BROKEN {
            let result = validator(target).validate(replace_nth(&base, from, to, *n).as_bytes());
            assert_eq!(result.status, Status::Fail, "{target} {what}");
            assert!(!result.not_ready, "{target} {what}");
            let fired = rules(&result);
            for rule in *expected {
                assert!(
                    fired.iter().any(|r| r == rule),
                    "{target} {what}: expected {rule}, got {fired:?}"
                );
            }
            for failed in result.steps.iter().flat_map(|s| &s.failed) {
                assert_eq!(failed.flag, "fatal");
                assert!(
                    failed.location.starts_with("/Invoice"),
                    "{}",
                    failed.location
                );
                assert!(!failed.test.is_empty() && !failed.message.is_empty());
            }
        }
    }
}

/// The helper functions 1.1.3 declares `xs:boolean` but writes with
/// `xsl:value-of` (`u:gln`, `u:slack`; `u:abn` is covered above), each
/// passing and failing at both targets: (what, from, to, the rules that fire).
const HELPERS: &[(&str, &str, &str, &[&str])] = &[
    (
        "u:gln: a GLN endpoint with its check digit",
        r#"<cbc:EndpointID schemeID="0151">47555222000<"#,
        r#"<cbc:EndpointID schemeID="0088">9400000000016<"#,
        &[],
    ),
    (
        "u:gln: a GLN endpoint with a wrong check digit",
        r#"<cbc:EndpointID schemeID="0151">47555222000<"#,
        r#"<cbc:EndpointID schemeID="0088">9400000000017<"#,
        &["ibr-068"],
    ),
    (
        "u:slack: a line amount 0.02 from quantity times price",
        r#"<cbc:PriceAmount currencyID="AUD">500</cbc:PriceAmount>"#,
        r#"<cbc:PriceAmount currencyID="AUD">500.01</cbc:PriceAmount>"#,
        &[],
    ),
    (
        "u:slack: a line amount 0.03 from quantity times price",
        r#"<cbc:PriceAmount currencyID="AUD">500</cbc:PriceAmount>"#,
        r#"<cbc:PriceAmount currencyID="AUD">500.015</cbc:PriceAmount>"#,
        &["aligned-ibrp-053"],
    ),
];

#[test]
fn the_boolean_helpers_pass_and_fail_at_both_targets() {
    if !present() {
        return;
    }
    for target in Target::ALL {
        let base = example(target, INVOICE);
        for (what, from, to, expected) in HELPERS {
            let result = validator(target).validate(replace_nth(&base, from, to, 0).as_bytes());
            let status = if expected.is_empty() {
                Status::Pass
            } else {
                Status::Fail
            };
            assert_eq!(result.status, status, "{target} {what}: {result:?}");
            assert_eq!(rules(&result), *expected, "{target} {what}");
        }
    }
}

#[test]
fn a_failed_assertion_names_its_location() {
    if !present() {
        return;
    }
    let base = example(Target::PintAunz114, INVOICE);
    let broken = replace_nth(
        &base,
        r#"schemeID="0151">47555222000<"#,
        r#"schemeID="0151">12345678901<"#,
        0,
    );
    let result = validator(Target::PintAunz114).validate(broken.as_bytes());
    let failed = &result.steps[2].failed[0];
    assert_eq!(failed.rule, "ibr-120");
    assert_eq!(
        failed.location,
        "/Invoice/cac:AccountingSupplierParty[1]/cac:Party[1]/cbc:EndpointID[1]"
    );
    assert!(failed.line.is_some() && failed.column.is_some());
}

#[test]
fn the_xsd_runs_first_and_stops_the_rules() {
    if !present() {
        return;
    }
    let base = example(Target::PintAunz114, INVOICE);
    let cases: &[(&str, String, &str)] = &[
        (
            "unknown element",
            replace_nth(
                &base,
                "<cbc:IssueDate>",
                "<cbc:Bogus>x</cbc:Bogus><cbc:IssueDate>",
                0,
            ),
            "cvc-elt.1",
        ),
        (
            "bad date",
            replace_nth(&base, ">2019-07-29<", ">2026-13-45<", 0),
            "cvc-datatype-valid",
        ),
        (
            "elements out of order",
            replace_nth(
                &replace_nth(&base, "<cbc:IssueDate>2019-07-29</cbc:IssueDate>", "", 0),
                "<cbc:InvoiceTypeCode>380</cbc:InvoiceTypeCode>",
                "<cbc:InvoiceTypeCode>380</cbc:InvoiceTypeCode><cbc:IssueDate>2019-07-29</cbc:IssueDate>",
                0,
            ),
            "cvc-complex-type.2.4",
        ),
    ];
    for (what, xml, code) in cases {
        let result = validator(Target::PintAunz114).validate(xml.as_bytes());
        assert_eq!(result.status, Status::Fail, "{what}");
        assert!(
            xsd_codes(&result).iter().any(|c| c == code),
            "{what}: {:?}",
            xsd_codes(&result)
        );
        assert_eq!(result.steps[1].status, StepStatus::Fail);
        assert_eq!(result.steps[2].status, StepStatus::Skipped);
        assert_eq!(result.steps[3].status, StepStatus::Skipped);
    }
}

#[test]
fn credit_notes_use_the_credit_note_schema_and_rules() {
    if !present() {
        return;
    }
    let file = examples(Target::PintAunz114)
        .into_iter()
        .find(|p| p.to_string_lossy().contains("trn-creditnote"))
        .unwrap();
    let base = std::fs::read_to_string(file).unwrap();
    let result = validator(Target::PintAunz114).validate(base.as_bytes());
    assert_eq!(result.status, Status::Pass);
    assert!(result.artefacts.unwrap().aunz.len() == 64);
    let broken = replace_nth(
        &base,
        "urn:peppol:pint:billing-1@aunz-1",
        "urn:peppol:pint:billing-1@sg-1",
        0,
    );
    let result = validator(Target::PintAunz114).validate(broken.as_bytes());
    assert!(rules(&result).contains(&"aligned-ibrp-001-aunz".to_owned()));
}

#[test]
fn a_tampered_artefact_is_refused_and_nothing_is_claimed() {
    if !present() {
        return;
    }
    let dir = Path::new(env!("CARGO_TARGET_TMPDIR")).join("tampered");
    let _ = std::fs::remove_dir_all(&dir);
    for set in ["pint-aunz@1.1.4", "ubl@2.1"] {
        copy_dir(&cache().join(set), &dir.join(set));
    }
    let rules =
        dir.join("pint-aunz@1.1.4/trn-invoice/schematron/PINT-jurisdiction-aligned-rules.sch");
    let text = std::fs::read_to_string(&rules).unwrap();
    std::fs::write(&rules, text.replacen("fatal", "warning", 1)).unwrap();

    let validator = Validator::new(&ArtefactDir::new(&dir), Target::PintAunz114);
    let reason = validator.ready().unwrap_err();
    assert!(
        reason.contains("differ from the pinned digests"),
        "{reason}"
    );
    let result = validator.validate(example(Target::PintAunz114, INVOICE).as_bytes());
    assert_eq!(result.status, Status::NotRun);
    assert!(result.not_ready);
    assert!(result.steps.is_empty());
    std::fs::remove_dir_all(&dir).unwrap();
}

fn copy_dir(from: &Path, to: &Path) {
    std::fs::create_dir_all(to).unwrap();
    for entry in std::fs::read_dir(from).unwrap() {
        let entry = entry.unwrap();
        let target = to.join(entry.file_name());
        if entry.file_type().unwrap().is_dir() {
            copy_dir(&entry.path(), &target);
        } else {
            std::fs::copy(entry.path(), target).unwrap();
        }
    }
}

/// One invoice line built from a line-net vector (packages/peppol/vectors/line-net.json).
fn vector_line(case: &serde_json::Value) -> String {
    let s = |key: &str| case[key].as_str().map(str::to_owned);
    let list = |key: &str| -> Vec<String> {
        case[key]
            .as_array()
            .map(|a| a.iter().map(|v| v.as_str().unwrap().to_owned()).collect())
            .unwrap_or_default()
    };
    let mut acs = String::new();
    for (charge, amounts) in [(false, list("allowances")), (true, list("charges"))] {
        for amount in amounts {
            acs.push_str(&format!(
                "<cac:AllowanceCharge><cbc:ChargeIndicator>{charge}</cbc:ChargeIndicator>\
                 <cbc:AllowanceChargeReason>Vector</cbc:AllowanceChargeReason>\
                 <cbc:Amount currencyID=\"AUD\">{amount}</cbc:Amount></cac:AllowanceCharge>"
            ));
        }
    }
    let base = s("base_quantity")
        .map(|b| format!("<cbc:BaseQuantity unitCode=\"EA\">{b}</cbc:BaseQuantity>"))
        .unwrap_or_default();
    format!(
        "<cac:InvoiceLine><cbc:ID>1</cbc:ID>\
         <cbc:InvoicedQuantity unitCode=\"EA\">{}</cbc:InvoicedQuantity>\
         <cbc:LineExtensionAmount currencyID=\"AUD\">{}</cbc:LineExtensionAmount>{acs}\
         <cac:Item><cbc:Name>Vector</cbc:Name><cac:ClassifiedTaxCategory><cbc:ID>Z</cbc:ID>\
         <cbc:Percent>0</cbc:Percent><cac:TaxScheme><cbc:ID>GST</cbc:ID></cac:TaxScheme>\
         </cac:ClassifiedTaxCategory></cac:Item>\
         <cac:Price><cbc:PriceAmount currencyID=\"AUD\">{}</cbc:PriceAmount>{base}</cac:Price></cac:InvoiceLine>",
        s("quantity").unwrap(),
        s("net").unwrap(),
        s("price").unwrap(),
    )
}

/// The line-net vectors agree with the official aligned-ibrp-053 on both
/// releases: each case replaces the first line of an official invoice, and only
/// whether aligned-ibrp-053 fires on that line is checked (the totals rules
/// fire too, since the line no longer matches them).
#[test]
fn line_net_vectors_agree_with_aligned_ibrp_053() {
    if !present() {
        return;
    }
    let path =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../packages/peppol/vectors/line-net.json");
    let file: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    let mut written = Vec::new();
    for case in file["price"].as_array().unwrap() {
        let mut line = case["line"].clone();
        line["quantity"] = case["written"]["quantity"].clone();
        line["price"] = case["written"]["price"].clone();
        line["pass"] = serde_json::Value::Bool(true);
        line["name"] = case["name"].clone();
        written.push(line);
    }
    let cases: Vec<&serde_json::Value> = file["check"]
        .as_array()
        .unwrap()
        .iter()
        .chain(written.iter())
        .collect();
    assert!(cases.len() > 30);
    for target in Target::ALL {
        let base = example(target, INVOICE);
        let start = base.find("<cac:InvoiceLine>").unwrap();
        let end =
            base[start..].find("</cac:InvoiceLine>").unwrap() + start + "</cac:InvoiceLine>".len();
        for case in &cases {
            let xml = format!("{}{}{}", &base[..start], vector_line(case), &base[end..]);
            let result = validator(target).validate(xml.as_bytes());
            assert!(
                xsd_codes(&result).is_empty(),
                "{target} {}: {:?}",
                case["name"],
                xsd_codes(&result)
            );
            let fired = result.steps.iter().flat_map(|s| &s.failed).any(|f| {
                f.rule == "aligned-ibrp-053"
                    && f.location.starts_with("/Invoice/cac:InvoiceLine[1]")
            });
            assert_eq!(
                !fired,
                case["pass"].as_bool().unwrap(),
                "{target} {}",
                case["name"]
            );
        }
    }
}
