//! Failed assertions the caller says may be ignored, such as the list
//! `toUbl` returns in validation-only mode (`ignorable`), which has the same
//! JSON shape: `[{ "rule": "ibr-081" }, { "rule": "ibr-cl-14", "location": "/Invoice/…" }]`.

use serde::{Deserialize, Serialize};

use crate::result::{FailedAssertion, Step, StepStatus};

/// A failed assertion that may be ignored: its rule and, optionally, where.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct IgnoreRule {
    /// The rule id, such as `ibr-081`.
    pub rule: String,
    /// A location prefix, as the XPath a failure names
    /// (`/Invoice/cac:AccountingSupplierParty[1]/…`). When given, only a
    /// failure whose location starts with it is ignored.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub location: Option<String>,
}

impl IgnoreRule {
    /// Ignore `rule` wherever it fails.
    pub fn new(rule: impl Into<String>) -> IgnoreRule {
        IgnoreRule {
            rule: rule.into(),
            location: None,
        }
    }

    /// Ignore `rule` only where its location starts with `location`.
    pub fn at(rule: impl Into<String>, location: impl Into<String>) -> IgnoreRule {
        IgnoreRule {
            rule: rule.into(),
            location: Some(location.into()),
        }
    }

    /// True when `failure` is this rule, at this location if one is given.
    pub fn matches(&self, failure: &FailedAssertion) -> bool {
        failure.rule == self.rule
            && self
                .location
                .as_ref()
                .is_none_or(|prefix| failure.location.starts_with(prefix.as_str()))
    }
}

/// Move the failures `ignore` covers from `failed` to `ignored`, and decide
/// the step again from what is left. A step that did not run its rules
/// (`incomplete` or `skipped`) is left as it is: nothing in it was checked.
pub(crate) fn apply(step: &mut Step, ignore: &[IgnoreRule]) {
    if ignore.is_empty() || !matches!(step.status, StepStatus::Pass | StepStatus::Fail) {
        return;
    }
    let (ignored, kept): (Vec<_>, Vec<_>) = std::mem::take(&mut step.failed)
        .into_iter()
        .partition(|failure| ignore.iter().any(|rule| rule.matches(failure)));
    step.failed = kept;
    step.ignored = ignored;
    step.status = if step.failed.iter().any(|f| f.flag != "warning") {
        StepStatus::Fail
    } else {
        StepStatus::Pass
    };
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::result::StepName;

    fn failure(rule: &str, flag: &str, location: &str) -> FailedAssertion {
        FailedAssertion {
            rule: rule.to_owned(),
            flag: flag.to_owned(),
            location: location.to_owned(),
            line: None,
            column: None,
            message: String::new(),
            test: String::new(),
        }
    }

    const SELLER: &str = "/Invoice/cac:AccountingSupplierParty[1]/cac:Party[1]";
    const BUYER: &str = "/Invoice/cac:AccountingCustomerParty[1]/cac:Party[1]";

    fn failed_step(failures: Vec<FailedAssertion>) -> Step {
        let mut step = Step::new(StepName::Pint, StepStatus::Fail);
        step.failed = failures;
        step
    }

    #[test]
    fn matches_by_rule_and_location_prefix() {
        let at_seller = failure("ibr-081", "fatal", &format!("{SELLER}/cbc:EndpointID[1]"));
        assert!(IgnoreRule::new("ibr-081").matches(&at_seller));
        assert!(IgnoreRule::at("ibr-081", SELLER).matches(&at_seller));
        assert!(!IgnoreRule::at("ibr-081", BUYER).matches(&at_seller));
        assert!(!IgnoreRule::new("ibr-082").matches(&at_seller));
        assert!(!IgnoreRule::new("ibr-08").matches(&at_seller));
    }

    #[test]
    fn a_step_passes_once_every_fatal_failure_is_ignored() {
        let mut step = failed_step(vec![
            failure("ibr-081", "fatal", SELLER),
            failure("ibr-co-26", "fatal", SELLER),
            failure("ibr-w", "warning", SELLER),
        ]);
        apply(
            &mut step,
            &[IgnoreRule::new("ibr-081"), IgnoreRule::new("ibr-co-26")],
        );
        assert_eq!(step.status, StepStatus::Pass);
        let rules =
            |list: &[FailedAssertion]| list.iter().map(|f| f.rule.clone()).collect::<Vec<_>>();
        assert_eq!(rules(&step.failed), ["ibr-w"]);
        assert_eq!(rules(&step.ignored), ["ibr-081", "ibr-co-26"]);
    }

    #[test]
    fn a_failure_the_list_does_not_cover_still_fails_the_step() {
        let mut step = failed_step(vec![
            failure("ibr-081", "fatal", SELLER),
            failure("ibr-081", "fatal", BUYER),
        ]);
        apply(&mut step, &[IgnoreRule::at("ibr-081", SELLER)]);
        assert_eq!(step.status, StepStatus::Fail);
        assert_eq!(step.failed.len(), 1);
        assert_eq!(step.failed[0].location, BUYER);
        assert_eq!(step.ignored.len(), 1);
    }

    #[test]
    fn an_empty_list_or_an_unfinished_step_is_left_alone() {
        let mut step = failed_step(vec![failure("ibr-081", "fatal", SELLER)]);
        apply(&mut step, &[]);
        assert_eq!(step.status, StepStatus::Fail);
        assert!(step.ignored.is_empty());
        for status in [StepStatus::Incomplete, StepStatus::Skipped] {
            let mut step = Step::new(StepName::Pint, status);
            step.failed = vec![failure("ibr-081", "fatal", SELLER)];
            apply(&mut step, &[IgnoreRule::new("ibr-081")]);
            assert_eq!(step.status, status);
            assert_eq!(step.failed.len(), 1);
        }
    }

    #[test]
    fn reads_the_json_to_ubl_returns() {
        let list: Vec<IgnoreRule> = serde_json::from_str(&format!(
            r#"[{{"rule":"ibr-081"}},{{"rule":"ibr-cl-14","location":"{SELLER}"}}]"#
        ))
        .unwrap();
        assert_eq!(
            list,
            [
                IgnoreRule::new("ibr-081"),
                IgnoreRule::at("ibr-cl-14", SELLER)
            ]
        );
        // A misspelt key must not silently widen the rule to every location.
        assert!(
            serde_json::from_str::<Vec<IgnoreRule>>(r#"[{"rule":"x","locaton":"/a"}]"#).is_err()
        );
    }
}
