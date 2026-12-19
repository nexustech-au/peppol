//! The Schematron steps: load a PINT rule file once, run it many times.

use std::collections::HashMap;

use schematron_engine::{Schema, SchematronEvalError};
use xml_adapters::{XmlDoc, XmlNode};
use xpath_eval::{Node, NodeKind};

use crate::result::{FailedAssertion, Step, StepName, StepStatus, Unsupported};

/// A parsed rule file, with each check's flag and test kept by id.
pub(crate) struct Rules {
    schema: Schema,
    checks: HashMap<String, Check>,
    /// Adjustments made before parsing, for the result's notes.
    pub(crate) notes: Vec<String>,
}

struct Check {
    flag: String,
    test: String,
}

impl Rules {
    /// Parse a rule file. `label` names it in errors and notes.
    pub(crate) fn load(text: &str, label: &str) -> Result<Rules, String> {
        let (text, notes) = prepare(text, label);
        let schema = schematron_engine::parse(&text).map_err(|e| format!("{label}: {e}"))?;
        if let Some(function) = schema.functions.iter().find(|f| f.unsupported.is_some()) {
            return Err(format!(
                "{label}: the engine cannot run the function {}: {:?}",
                function.name, function.unsupported
            ));
        }
        Ok(Rules {
            schema,
            checks: checks(&text)?,
            notes,
        })
    }

    /// Run the rules against a parsed document.
    pub(crate) fn run(&self, step: StepName, document: &XmlDoc) -> Step {
        match schematron_engine::evaluate(&self.schema, document) {
            Ok(reports) => {
                let failed: Vec<FailedAssertion> = reports
                    .iter()
                    .map(|report| {
                        let id = report.check_id.clone().unwrap_or_default();
                        let check = self.checks.get(&id);
                        let position = report.node.position();
                        FailedAssertion {
                            rule: id,
                            flag: check.map_or_else(|| "fatal".to_owned(), |c| c.flag.clone()),
                            location: xpath_of(report.node),
                            line: position.map(|p| p.line),
                            column: position.map(|p| p.column),
                            message: report.message.trim().to_owned(),
                            test: check.map(|c| c.test.clone()).unwrap_or_default(),
                        }
                    })
                    .collect();
                // Only fatal assertions fail a document; warnings are listed with the pass.
                let fatal = failed.iter().any(|f| f.flag != "warning");
                let mut out = Step::new(
                    step,
                    if fatal {
                        StepStatus::Fail
                    } else {
                        StepStatus::Pass
                    },
                );
                out.failed = failed;
                out
            }
            Err(error) => {
                let mut out = Step::new(step, StepStatus::Incomplete);
                out.unsupported = Some(Unsupported {
                    engine_limit: error.is_unsupported(),
                    construct: describe(&error),
                });
                out
            }
        }
    }
}

fn describe(error: &SchematronEvalError) -> String {
    match error {
        SchematronEvalError::Query { message, .. } => message.clone(),
        other => other.to_string(),
    }
}

/// Every assert and report with an id: its flag (default `fatal`) and test.
fn checks(text: &str) -> Result<HashMap<String, Check>, String> {
    let document = roxmltree::Document::parse(text).map_err(|e| format!("rule file: {e}"))?;
    Ok(document
        .descendants()
        .filter(|node| {
            node.tag_name().namespace() == Some("http://purl.oclc.org/dsdl/schematron")
                && matches!(node.tag_name().name(), "assert" | "report")
        })
        .filter_map(|node| {
            let id = node.attribute("id")?;
            let check = Check {
                flag: node.attribute("flag").unwrap_or("fatal").to_owned(),
                test: node.attribute("test").unwrap_or_default().to_owned(),
            };
            Some((id.to_owned(), check))
        })
        .collect())
}

/// Adjust a rule file before parsing. With the `value-of-workaround` feature,
/// `xsl:value-of` in a function declared `as="xs:boolean"` becomes
/// `xsl:sequence`. In XSLT 2.0 the two give the same boolean there (the text
/// node `xsl:value-of` makes is cast to the declared type), but
/// schematron-engine 0.5.0 does not cast it. PINT A-NZ 1.1.3 writes `u:abn`,
/// `u:gln` and `u:slack` this way; 1.1.4 already uses `xsl:sequence`.
#[cfg(feature = "value-of-workaround")]
fn prepare(text: &str, label: &str) -> (String, Vec<String>) {
    const OPEN: &str = "<xsl:function";
    const CLOSE: &str = "</xsl:function>";
    let mut out = String::with_capacity(text.len());
    let mut notes = Vec::new();
    let mut rest = text;
    while let Some(start) = rest.find(OPEN) {
        let Some(length) = rest[start..].find(CLOSE).map(|end| end + CLOSE.len()) else {
            break;
        };
        out.push_str(&rest[..start]);
        let function = &rest[start..start + length];
        let tag_end = function.find('>').unwrap_or(function.len());
        let boolean = function[..tag_end].contains(r#"as="xs:boolean""#);
        if boolean && function.contains("<xsl:value-of ") {
            let name = function[..tag_end]
                .split(r#"name=""#)
                .nth(1)
                .and_then(|s| s.split('"').next())
                .unwrap_or("?");
            notes.push(format!(
                "{label}: {name} returns with xsl:value-of; it was read as xsl:sequence, which gives the same boolean in XSLT 2.0"
            ));
            out.push_str(
                &function
                    .replace("<xsl:value-of ", "<xsl:sequence ")
                    .replace("</xsl:value-of>", "</xsl:sequence>"),
            );
        } else {
            out.push_str(function);
        }
        rest = &rest[start + length..];
    }
    out.push_str(rest);
    (out, notes)
}

#[cfg(not(feature = "value-of-workaround"))]
fn prepare(text: &str, _label: &str) -> (String, Vec<String>) {
    (text.to_owned(), Vec::new())
}

/// Conventional prefixes for UBL namespaces, for readable locations.
fn prefix(namespace: &str) -> Option<&'static str> {
    Some(match namespace {
        "urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2" => "cbc",
        "urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2" => "cac",
        "urn:oasis:names:specification:ubl:schema:xsd:CommonExtensionComponents-2" => "ext",
        "urn:oasis:names:specification:ubl:schema:xsd:Invoice-2"
        | "urn:oasis:names:specification:ubl:schema:xsd:CreditNote-2" => "",
        _ => return None,
    })
}

/// An XPath to the node, such as `/Invoice/cac:TaxTotal[1]/cbc:TaxAmount[1]`.
/// The root element has no index; other elements always do.
pub(crate) fn xpath_of(node: XmlNode<'_>) -> String {
    let mut parts = Vec::new();
    let mut current = Some(node);
    while let Some(here) = current {
        match here.kind() {
            NodeKind::Root => break,
            NodeKind::Element => {
                let Some(name) = here.expanded_name() else {
                    break;
                };
                let qualified = match name.namespace_uri.as_deref().map(|ns| (ns, prefix(ns))) {
                    None | Some((_, Some(""))) => name.local_name.clone(),
                    Some((_, Some(p))) => format!("{p}:{}", name.local_name),
                    Some((ns, None)) => format!(
                        "*[local-name()='{}' and namespace-uri()='{ns}']",
                        name.local_name
                    ),
                };
                let is_root = here.parent().is_some_and(|p| p.kind() == NodeKind::Root);
                if is_root {
                    parts.push(qualified);
                } else {
                    let index = here
                        .parent()
                        .map(|parent| {
                            parent
                                .children()
                                .filter(|sibling| sibling.kind() == NodeKind::Element)
                                .take_while(|sibling| *sibling != here)
                                .filter(|sibling| sibling.expanded_name() == here.expanded_name())
                                .count()
                        })
                        .unwrap_or(0);
                    parts.push(format!("{qualified}[{}]", index + 1));
                }
            }
            NodeKind::Attribute => {
                if let Some(name) = here.expanded_name() {
                    parts.push(format!("@{}", name.local_name));
                }
            }
            NodeKind::Text => parts.push("text()".to_owned()),
            _ => {}
        }
        current = here.parent();
    }
    parts.reverse();
    format!("/{}", parts.join("/"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use xpath_eval::Document;

    const RULES: &str = r#"<schema xmlns="http://purl.oclc.org/dsdl/schematron" queryBinding="xslt2">
        <ns prefix="cbc" uri="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2"/>
        <ns prefix="cac" uri="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2"/>
        <ns prefix="u" uri="utils"/>
        <xsl:function xmlns:xsl="http://www.w3.org/1999/XSL/Transform" name="u:small" as="xs:boolean">
            <xsl:param name="n" as="xs:decimal"/>
            <xsl:value-of select="$n &lt; 100"/>
        </xsl:function>
        <pattern>
            <rule context="cac:Line">
                <assert id="r-small" flag="fatal" test="u:small(cbc:Amount)">Amount must be small</assert>
                <assert id="r-warn" flag="warning" test="cbc:Amount != 7">Seven is unlucky</assert>
            </rule>
        </pattern>
    </schema>"#;

    const DOC: &str = r#"<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2"
        xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2"
        xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2">
        <cac:Line><cbc:Amount>5</cbc:Amount></cac:Line>
        <cac:Line><cbc:Amount>500</cbc:Amount></cac:Line>
        <cac:Line><cbc:Amount>7</cbc:Amount></cac:Line>
    </Invoice>"#;

    #[test]
    fn failures_carry_rule_flag_location_and_test() {
        let rules = Rules::load(RULES, "test.sch").unwrap();
        let step = rules.run(StepName::Pint, &XmlDoc::parse(DOC).unwrap());
        assert_eq!(step.status, StepStatus::Fail);
        let summary: Vec<_> = step
            .failed
            .iter()
            .map(|f| (f.rule.as_str(), f.flag.as_str(), f.location.as_str()))
            .collect();
        assert_eq!(
            summary,
            [
                ("r-small", "fatal", "/Invoice/cac:Line[2]"),
                ("r-warn", "warning", "/Invoice/cac:Line[3]")
            ]
        );
        assert_eq!(step.failed[0].test, "u:small(cbc:Amount)");
        assert_eq!(step.failed[0].message, "Amount must be small");
        assert_eq!(step.failed[0].line, Some(5));
    }

    #[test]
    fn warnings_alone_do_not_fail() {
        let rules = Rules::load(RULES, "test.sch").unwrap();
        let doc = DOC.replace(
            "<cbc:Amount>500</cbc:Amount>",
            "<cbc:Amount>50</cbc:Amount>",
        );
        let step = rules.run(StepName::Pint, &XmlDoc::parse(&doc).unwrap());
        assert_eq!(step.status, StepStatus::Pass);
        assert_eq!(step.failed.len(), 1);
        assert_eq!(step.failed[0].flag, "warning");
    }

    #[cfg(feature = "value-of-workaround")]
    #[test]
    fn the_workaround_is_noted() {
        let rules = Rules::load(RULES, "test.sch").unwrap();
        assert_eq!(rules.notes.len(), 1);
        assert!(rules.notes[0].contains("u:small"), "{:?}", rules.notes);
        // A function that already uses xsl:sequence, or is not boolean, is left alone.
        let other = RULES
            .replace(r#"as="xs:boolean""#, r#"as="xs:string""#)
            .replace("$n &lt; 100", "string($n &lt; 100)")
            .replace("u:small(cbc:Amount)", "u:small(cbc:Amount) = 'true'");
        assert!(Rules::load(&other, "test.sch").unwrap().notes.is_empty());
    }

    #[test]
    fn an_unsupported_function_is_incomplete_never_a_pass() {
        let rules = RULES.replace("u:small(cbc:Amount)", "fn:unparsed-text-available('x')");
        let rules = Rules::load(&rules, "test.sch").unwrap();
        let step = rules.run(StepName::PintAunz, &XmlDoc::parse(DOC).unwrap());
        assert_eq!(step.status, StepStatus::Incomplete);
        assert!(step.unsupported.is_some());
    }

    #[test]
    fn locations_name_unknown_namespaces_in_full() {
        let doc = XmlDoc::parse(r#"<a xmlns:x="urn:x"><x:b/><x:b>t</x:b></a>"#).unwrap();
        let root = doc.root();
        let a = root.children().next().unwrap();
        let second = a.children().nth(1).unwrap();
        assert_eq!(
            xpath_of(second),
            "/a/*[local-name()='b' and namespace-uri()='urn:x'][2]"
        );
        let text = second.children().next().unwrap();
        assert!(xpath_of(text).ends_with("/text()"));
    }
}
