//! peppol-validate: validate UBL files and print the results as JSON.
//!
//!   peppol-validate [--artefacts DIR] [--target pint-aunz@1.1.4] FILE...
//!   peppol-validate [--artefacts DIR] --status
//!
//! The exit code is 0 when every file passes, 1 when any fails, 2 for a
//! usage error and 3 when the validator is not ready (not_run or incomplete).

use std::process::ExitCode;

use nexustech_peppol::{ArtefactDir, Status, Target, Validator};

fn main() -> ExitCode {
    let mut args = std::env::args().skip(1);
    let (mut dir, mut target, mut status, mut files) = (
        "artefacts/cache".to_owned(),
        Target::PintAunz114,
        false,
        Vec::new(),
    );
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--artefacts" => dir = args.next().unwrap_or_default(),
            "--target" => match args.next().unwrap_or_default().parse() {
                Ok(t) => target = t,
                Err(e) => return usage(&e),
            },
            "--status" => status = true,
            "-h" | "--help" => return usage(""),
            _ if arg.starts_with('-') => return usage(&format!("unknown option {arg}")),
            _ => files.push(arg),
        }
    }
    let dir = ArtefactDir::new(dir);
    if status {
        println!(
            "{}",
            serde_json::to_string_pretty(&dir.status_all()).expect("serialisable")
        );
        return ExitCode::SUCCESS;
    }
    if files.is_empty() {
        return usage("no files given");
    }
    let validator = Validator::new(&dir, target);
    let mut worst = 0u8;
    let mut out = Vec::new();
    for file in &files {
        let result = match std::fs::read(file) {
            Ok(bytes) => validator.validate(&bytes),
            Err(e) => {
                eprintln!("{file}: {e}");
                worst = worst.max(2);
                continue;
            }
        };
        worst = worst.max(match result.status {
            Status::Pass => 0,
            Status::Fail => 1,
            Status::Incomplete | Status::NotRun => 3,
        });
        out.push(serde_json::json!({ "file": file, "result": result }));
    }
    println!(
        "{}",
        serde_json::to_string_pretty(&out).expect("serialisable")
    );
    ExitCode::from(worst)
}

fn usage(error: &str) -> ExitCode {
    if !error.is_empty() {
        eprintln!("peppol-validate: {error}");
    }
    eprintln!(
        "usage: peppol-validate [--artefacts DIR] [--target pint-aunz@1.1.3|pint-aunz@1.1.4] FILE..."
    );
    eprintln!("       peppol-validate [--artefacts DIR] --status");
    ExitCode::from(2)
}
