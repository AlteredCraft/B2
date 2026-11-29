//! `b2 serve` through the real binary: JSON Lines in on stdin, JSON Lines out on stdout,
//! many requests on one process. Each `ok` payload must equal what the matching one-shot
//! `--json` command prints, since the plugin reads the same view types (ADR-0012).

mod common;

use common::{golden_vault, run_in, stderr};
use serde_json::{json, Value};
use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};

/// The golden vault plus five unlinked notes, reindexed, so `similar` has candidates and
/// the graph ops have links to report.
fn serve_vault() -> (tempfile::TempDir, PathBuf) {
    let (tmp, root) = golden_vault();
    for name in ["alpha", "beta", "gamma", "delta", "epsilon"] {
        std::fs::write(
            root.join(format!("{name}.md")),
            format!("---\ntype: note\ntitle: {name}\n---\nA short note about {name} and memory.\n"),
        )
        .unwrap();
    }
    let out = run_in(&root, &["reindex"]);
    assert!(out.status.success(), "reindex: {}", stderr(&out));
    (tmp, root)
}

/// `b2 -C <vault> serve` with the given environment, fed `input` and then end of input.
fn serve_with(mut cmd: Command, vault: &Path, input: &[u8]) -> Output {
    let mut child = cmd
        .arg("-C")
        .arg(vault)
        .arg("serve")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("b2 serve spawns");
    child
        .stdin
        .take()
        .expect("stdin is piped")
        .write_all(input)
        .expect("write requests");
    child.wait_with_output().expect("b2 serve runs")
}

/// The binary under the fake embedder.
fn b2() -> Command {
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_b2"));
    cmd.env("B2_EMBEDDER", "fake");
    cmd
}

/// `b2 serve` under the fake embedder, fed `requests` one per line.
fn serve(vault: &Path, requests: &[Value]) -> Output {
    let input: String = requests.iter().map(|r| format!("{r}\n")).collect();
    serve_with(b2(), vault, input.as_bytes())
}

/// Every stdout line, parsed. A line that isn't JSON fails the test: stdout carries only
/// protocol lines.
fn lines(out: &Output) -> Vec<Value> {
    String::from_utf8(out.stdout.clone())
        .unwrap()
        .lines()
        .map(|l| {
            serde_json::from_str(l).unwrap_or_else(|e| panic!("non-JSON stdout line ({e}): {l}"))
        })
        .collect()
}

/// The one line that ends request `id`: it carries `ok` or `error`, and nothing else
/// for that id does.
fn reply(lines: &[Value], id: &Value) -> Value {
    let ends: Vec<&Value> = lines
        .iter()
        .filter(|l| &l["id"] == id && (l.get("ok").is_some() || l.get("error").is_some()))
        .collect();
    assert_eq!(ends.len(), 1, "exactly one reply for id {id}: {lines:?}");
    ends[0].clone()
}

/// The `ok` payload for `id`, failing the test on an error reply.
fn ok(lines: &[Value], id: &Value) -> Value {
    let r = reply(lines, id);
    assert!(r.get("error").is_none(), "id {id} failed: {r}");
    r["ok"].clone()
}

/// The error message for `id`, failing the test on a success.
fn error(lines: &[Value], id: &Value) -> String {
    let r = reply(lines, id);
    r["error"]
        .as_str()
        .unwrap_or_else(|| panic!("id {id} should have failed: {r}"))
        .to_string()
}

/// What the one-shot `b2 --json <args>` prints, parsed.
fn one_shot(vault: &Path, args: &[&str]) -> Value {
    let mut full = vec!["--json"];
    full.extend_from_slice(args);
    let out = run_in(vault, &full);
    assert!(out.status.success(), "{args:?}: {}", stderr(&out));
    serde_json::from_slice(&out.stdout).unwrap()
}

#[test]
fn serve_answers_many_requests_on_one_process_matched_by_id() {
    let (_g, root) = serve_vault();
    let out = serve(
        &root,
        &[
            json!({"id": 1, "op": "status"}),
            json!({"id": "two", "op": "similar", "args": {"note": "alpha.md"}}),
            json!({"id": 3, "op": "neighbors", "args": {"note": "concepts/memory.md"}}),
            json!({"id": 4, "op": "search", "args": {"query": "memory"}}),
            json!({"id": 5, "op": "status"}),
        ],
    );
    assert!(out.status.success(), "{}", stderr(&out));
    let lines = lines(&out);
    assert_eq!(lines.len(), 5, "one line per request: {lines:?}");
    // One request at a time, so replies come back in request order.
    let ids: Vec<&Value> = lines.iter().map(|l| &l["id"]).collect();
    assert_eq!(
        ids,
        [&json!(1), &json!("two"), &json!(3), &json!(4), &json!(5)]
    );
    for line in &lines {
        assert!(line.get("ok").is_some(), "every request succeeded: {line}");
    }
    assert_eq!(ok(&lines, &json!(1)), ok(&lines, &json!(5)));
}

#[test]
fn each_ok_payload_equals_the_one_shot_json_command() {
    let (_g, root) = serve_vault();
    let out = serve(
        &root,
        &[
            json!({"id": 1, "op": "status"}),
            json!({"id": 2, "op": "similar", "args": {"note": "alpha.md", "limit": 3}}),
            json!({"id": 3, "op": "similar_explain",
                   "args": {"note": "alpha.md", "other": "beta.md", "limit": 3}}),
            json!({"id": 4, "op": "search",
                   "args": {"query": "memory", "limit": 4, "exclude": ["alpha.md"]}}),
            json!({"id": 5, "op": "neighbors", "args": {"note": "notes/spaced-repetition.md"}}),
            json!({"id": 6, "op": "explain", "args": {"note": "concepts/memory.md"}}),
            json!({"id": 7, "op": "explain", "args": {"note": "resources/diagram.png"}}),
            json!({"id": 8, "op": "similar", "args": {"note": "alpha.md"}}),
        ],
    );
    assert!(out.status.success(), "{}", stderr(&out));
    let lines = lines(&out);

    let expected = [
        (1, one_shot(&root, &["status"])),
        (2, one_shot(&root, &["similar", "alpha.md", "--limit", "3"])),
        (
            3,
            one_shot(
                &root,
                &[
                    "similar",
                    "alpha.md",
                    "--explain",
                    "beta.md",
                    "--limit",
                    "3",
                ],
            ),
        ),
        (
            4,
            one_shot(
                &root,
                &["search", "memory", "--limit", "4", "--exclude", "alpha.md"],
            ),
        ),
        (
            5,
            one_shot(&root, &["neighbors", "notes/spaced-repetition.md"]),
        ),
        (6, one_shot(&root, &["explain", "concepts/memory.md"])),
        (7, one_shot(&root, &["explain", "resources/diagram.png"])),
        // Omitted args take the CLI's defaults.
        (8, one_shot(&root, &["similar", "alpha.md"])),
    ];
    for (id, want) in expected {
        assert_eq!(ok(&lines, &json!(id)), want, "op id {id}");
    }
    assert!(
        !ok(&lines, &json!(2)).as_array().unwrap().is_empty(),
        "the comparison is over a real list, not two empty ones"
    );
}

#[test]
fn a_facade_error_carries_the_message_the_cli_prints() {
    let (_g, root) = serve_vault();
    let out = serve(
        &root,
        &[
            json!({"id": 1, "op": "similar", "args": {"note": "nope.md"}}),
            json!({"id": 2, "op": "status"}),
        ],
    );
    assert!(out.status.success(), "{}", stderr(&out));
    let lines = lines(&out);

    let cli = run_in(&root, &["similar", "nope.md"]);
    assert!(!cli.status.success());
    assert_eq!(error(&lines, &json!(1)), stderr(&cli).trim_end());
    ok(&lines, &json!(2));
}

#[test]
fn a_malformed_line_gets_an_error_and_the_loop_answers_the_next_request() {
    let (_g, root) = serve_vault();
    let mut input = Vec::new();
    input.extend_from_slice(b"this is not json\n");
    input.extend_from_slice(b"[1, 2, 3]\n");
    input.extend_from_slice(b"{\"id\": 3, \"op\": \"status\", \"args\": \xff\xfe}\n");
    // Blank lines are not requests, so they get no reply.
    input.extend_from_slice(b"\n   \n");
    input.extend_from_slice(b"{\"id\": 9, \"op\": \"status\"}\n");
    let out = serve_with(b2(), &root, &input);
    assert!(out.status.success(), "{}", stderr(&out));
    let lines = lines(&out);
    assert_eq!(
        lines.len(),
        4,
        "three errors, then the good request: {lines:?}"
    );

    // A line that never parsed has no id to echo.
    for bad in &lines[..3] {
        assert_eq!(bad["id"], Value::Null, "{bad}");
        let msg = bad["error"].as_str().expect("an error reply");
        assert!(msg.contains("request"), "names what was wrong: {msg}");
    }
    ok(&lines, &json!(9));
}

#[test]
fn an_unknown_op_or_bad_args_get_an_error_naming_the_problem() {
    let (_g, root) = serve_vault();
    let out = serve(
        &root,
        &[
            json!({"id": 1, "op": "frobnicate"}),
            json!({"id": 2, "op": "similar"}),
            json!({"id": 3, "op": "similar", "args": {"note": "alpha.md", "limt": 3}}),
            json!({"id": 4, "op": "similar", "args": {"note": "alpha.md", "limit": "ten"}}),
            json!({"id": 5, "args": {}}),
            json!({"id": 6, "op": "status"}),
        ],
    );
    assert!(out.status.success(), "{}", stderr(&out));
    let lines = lines(&out);

    let unknown = error(&lines, &json!(1));
    assert!(unknown.contains("frobnicate"), "{unknown}");
    assert!(
        unknown.contains("similar"),
        "lists the ops there are: {unknown}"
    );
    let missing = error(&lines, &json!(2));
    assert!(missing.contains("note"), "{missing}");
    let misspelt = error(&lines, &json!(3));
    assert!(
        misspelt.contains("limt"),
        "an unknown arg is refused, not ignored: {misspelt}"
    );
    let mistyped = error(&lines, &json!(4));
    assert!(mistyped.contains("ten"), "{mistyped}");
    let no_op = error(&lines, &json!(5));
    assert!(no_op.contains("op"), "{no_op}");
    ok(&lines, &json!(6));
}

#[test]
fn end_of_input_exits_cleanly_with_status_zero() {
    let (_g, root) = serve_vault();
    let out = serve(&root, &[]);
    assert_eq!(out.status.code(), Some(0), "{}", stderr(&out));
    assert!(out.stdout.is_empty(), "no request, no reply");
}

#[test]
fn serve_requires_an_explicit_vault() {
    // `link` and `reindex` write, so serve takes the writing commands' rule.
    let out = b2()
        .env_remove("B2_VAULT_PATH")
        .arg("serve")
        .stdin(Stdio::null())
        .output()
        .expect("b2 runs");
    assert!(!out.status.success());
    assert!(stderr(&out).contains("-C"), "{}", stderr(&out));
}

#[test]
fn reindex_streams_progress_events_before_its_result() {
    let (_g, served) = golden_vault();
    let (_h, one_shot_root) = golden_vault();
    let out = serve(
        &served,
        &[
            json!({"id": 1, "op": "reindex"}),
            json!({"id": 2, "op": "status"}),
        ],
    );
    assert!(out.status.success(), "{}", stderr(&out));
    let lines = lines(&out);

    let end = lines
        .iter()
        .position(|l| l["id"] == 1 && l.get("ok").is_some())
        .expect("the reindex result");
    let events = &lines[..end];
    assert!(
        !events.is_empty(),
        "embedding a fresh vault reports progress"
    );
    for e in events {
        assert_eq!(e["id"], 1, "an event names its request: {e}");
        assert_eq!(e["event"], "progress", "{e}");
        assert!(e["notes_to_embed"].as_u64().is_some(), "{e}");
    }
    assert_eq!(
        ok(&lines, &json!(1)),
        one_shot(&one_shot_root, &["reindex"])
    );
    assert_eq!(
        ok(&lines, &json!(2))["embedded"],
        2,
        "the index the reindex built"
    );
}

#[test]
fn link_reports_and_connects_as_the_one_shot_command_does() {
    let (_g, served) = serve_vault();
    let (_h, one_shot_root) = serve_vault();
    let args = json!({"src": "alpha.md", "dst": "beta.md", "type": "supports"});
    let out = serve(
        &served,
        &[
            json!({"id": 1, "op": "link", "args": args}),
            json!({"id": 2, "op": "neighbors", "args": {"note": "alpha.md"}}),
        ],
    );
    assert!(out.status.success(), "{}", stderr(&out));
    let lines = lines(&out);

    let want = one_shot(
        &one_shot_root,
        &["link", "alpha.md", "beta.md", "--type", "supports"],
    );
    assert_eq!(ok(&lines, &json!(1)), want);
    assert_eq!(ok(&lines, &json!(1))["created"], true);
    let neighbors = ok(&lines, &json!(2));
    assert_eq!(
        neighbors,
        one_shot(&one_shot_root, &["neighbors", "alpha.md"])
    );
    assert!(
        neighbors
            .as_array()
            .unwrap()
            .iter()
            .any(|n| n["path"] == "beta.md" && n["relation"] == "supports"),
        "the next request sees the new edge: {neighbors}"
    );
}

/// With no model installed, a request that reads stored vectors still answers, and one
/// that embeds fails with the CLI's "run `b2 init`" message without ending the session.
/// That is what lazy loading buys: `similar` never waits on, or needs, the model.
#[test]
fn a_request_that_needs_no_model_never_loads_it() {
    let (_g, root) = serve_vault();
    let home = tempfile::TempDir::new().unwrap();
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_b2"));
    // A home with no model in it, and no fake to fall back on.
    cmd.env_remove("B2_EMBEDDER")
        .env_remove("XDG_CONFIG_HOME")
        .env_remove("XDG_DATA_HOME")
        .env("HOME", home.path());
    let requests = [
        json!({"id": 1, "op": "similar", "args": {"note": "alpha.md"}}),
        json!({"id": 2, "op": "search", "args": {"query": "memory"}}),
        json!({"id": 3, "op": "similar", "args": {"note": "alpha.md"}}),
    ];
    let input: String = requests.iter().map(|r| format!("{r}\n")).collect();
    let out = serve_with(cmd, &root, input.as_bytes());
    assert!(out.status.success(), "{}", stderr(&out));
    let lines = lines(&out);

    ok(&lines, &json!(1));
    let search = error(&lines, &json!(2));
    assert!(search.contains("b2 init"), "{search}");
    assert_eq!(ok(&lines, &json!(3)), ok(&lines, &json!(1)));
}

#[test]
fn logging_stays_on_stderr() {
    let (_g, root) = serve_vault();
    let mut cmd = b2();
    cmd.env("B2_LOG", "debug");
    let input = format!(
        "{}\n{}\n",
        json!({"id": 1, "op": "similar", "args": {"note": "alpha.md"}}),
        json!({"id": 2, "op": "search", "args": {"query": "memory"}})
    );
    let out = serve_with(cmd, &root, input.as_bytes());
    assert!(out.status.success(), "{}", stderr(&out));
    // `lines` fails on any stdout line that isn't a protocol line.
    assert_eq!(lines(&out).len(), 2);
    assert!(stderr(&out).contains("b2::vault"), "the log went to stderr");
}
