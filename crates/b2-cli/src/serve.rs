//! `b2 serve`: the CLI as one long-running process per vault, for a host (the Obsidian
//! plugin) that would otherwise pay the embedding model's load on every search. Still a
//! dumb adapter (ADR-0012): each request is one façade call, and its `ok` payload is what
//! the matching `--json` command prints.
//!
//! The protocol is JSON Lines over stdio (quickstart.md, "Long-running mode"):
//!
//! - A request is one line: `{"id": 1, "op": "similar", "args": {"note": "a.md"}}`. `id` is
//!   any JSON value and is echoed back. `args` uses the CLI command's names and defaults,
//!   and can be left out when every arg has a default.
//! - Every request ends with exactly one reply line: `{"id": 1, "ok": <view>}` or
//!   `{"id": 1, "error": "<the CLI's message>"}`. A line that isn't a JSON object gets
//!   `"id": null`. Blank lines are ignored.
//! - Before its reply, a long op may send event lines, `{"id": 1, "event": "<kind>", …}`.
//!   `reindex` sends `progress`.
//! - Requests run one at a time, in order. End of input exits 0.
//!
//! A blocking read loop, with no async and no threads (ADR-0011).

use crate::args::{Cli, DEFAULT_LIMIT, DEFAULT_RELATION};
use crate::cancel::{cancel_flow, install_cancel_on_sigint, while_busy};
use crate::error::{user_message, CliError};
use crate::read::explain_view;
use crate::reindex::{status_view, take_reindex_lock};
use b2_core::ingest::ReindexProgress;
use b2_core::vault::{ReindexReport, Vault};
use b2_embed::SharedEmbedder;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::io::{BufRead, Write};
use std::ops::ControlFlow;
use std::path::PathBuf;

pub fn cmd_serve(cli: &Cli) -> Result<(), CliError> {
    // `link` and `reindex` write, so the writing commands' rule applies.
    let mut session = Session {
        root: cli.require_vault(None)?.to_path_buf(),
        model: None,
    };
    // Ctrl-C, or `b2 reindex --cancel` from a terminal, stops a reindex in progress and
    // the session carries on. While idle, Ctrl-C exits.
    install_cancel_on_sigint(true);
    let mut input = std::io::stdin().lock();
    let mut out = std::io::stdout().lock();
    let mut line = Vec::new();
    loop {
        line.clear();
        if input.read_until(b'\n', &mut line)? == 0 {
            return Ok(());
        }
        if line.trim_ascii().is_empty() {
            continue;
        }
        let (id, op) = parse_request(&line);
        let reply = match op.and_then(|op| session.run(&op, &id, &mut out)) {
            Ok(ok) => Reply::Done { id: &id, ok },
            Err(e) => Reply::Failed {
                id: &id,
                error: user_message(&e),
            },
        };
        send(&mut out, &reply)?;
    }
}

/// A request's operation and its args, named and defaulted as the CLI command's are.
#[derive(Debug, Deserialize)]
#[serde(
    tag = "op",
    content = "args",
    rename_all = "snake_case",
    deny_unknown_fields
)]
enum Op {
    Status {},
    Similar {
        note: String,
        #[serde(default = "default_limit")]
        limit: usize,
    },
    /// `similar NOTE --explain OTHER`.
    SimilarExplain {
        note: String,
        other: String,
        #[serde(default = "default_limit")]
        limit: usize,
    },
    Search {
        query: String,
        #[serde(default = "default_limit")]
        limit: usize,
        #[serde(default)]
        exclude: Vec<String>,
    },
    Neighbors {
        note: String,
    },
    Explain {
        note: String,
    },
    Link {
        src: String,
        dst: String,
        #[serde(rename = "type", default = "default_relation")]
        edge_type: String,
    },
    Reindex {
        #[serde(default)]
        force: bool,
    },
}

fn default_limit() -> usize {
    DEFAULT_LIMIT
}

fn default_relation() -> String {
    DEFAULT_RELATION.to_string()
}

/// The line that ends a request.
#[derive(Serialize)]
#[serde(untagged)]
enum Reply<'a> {
    Done { id: &'a Value, ok: Value },
    Failed { id: &'a Value, error: String },
}

/// A line sent while a request runs, before its [`Reply`].
#[derive(Serialize)]
struct EventLine<'a> {
    id: &'a Value,
    #[serde(flatten)]
    event: Event<'a>,
}

#[derive(Serialize)]
#[serde(tag = "event", rename_all = "snake_case")]
enum Event<'a> {
    /// A reindex embed batch finished. The fields are [`ReindexProgress`]'s.
    Progress(&'a ReindexProgress),
}

/// Split a line into its `id` and its op. The id is taken first, so a request with a bad
/// op still gets an error the host can match to it.
fn parse_request(line: &[u8]) -> (Value, Result<Op, CliError>) {
    let mut request: Value = match serde_json::from_slice(line) {
        Ok(v) => v,
        Err(e) => return (Value::Null, Err(CliError::BadRequest(e.to_string()))),
    };
    let Some(fields) = request.as_object_mut() else {
        let why = "a request is a JSON object".to_string();
        return (Value::Null, Err(CliError::BadRequest(why)));
    };
    let id = fields.remove("id").unwrap_or(Value::Null);
    // So an op whose every arg has a default can leave `args` out.
    fields
        .entry("args")
        .or_insert_with(|| Value::Object(serde_json::Map::new()));
    let op = Op::deserialize(request).map_err(|e| CliError::BadRequest(e.to_string()));
    (id, op)
}

/// What outlives a request: the vault's root, and the embedding model once a request has
/// needed it. The vault itself is opened fresh per request, as the CLI and the desktop do,
/// so an index deleted and rebuilt underneath the session is picked up at once (S2).
struct Session {
    root: PathBuf,
    /// Loaded by the first request that embeds, then kept: the load `serve` exists to pay
    /// once. A request that only reads stored vectors never loads it.
    model: Option<SharedEmbedder>,
}

impl Session {
    /// Run one op: one façade call, whose view becomes the reply's `ok` payload. Each arm
    /// opens the vault the matching CLI command opens.
    fn run(&mut self, op: &Op, id: &Value, out: &mut dyn Write) -> Result<Value, CliError> {
        match op {
            Op::Status {} => to_value(status_view(&self.vault(false)?, &self.root)?),
            Op::Similar { note, limit } => to_value(self.vault(false)?.similar(note, *limit)?),
            Op::SimilarExplain { note, other, limit } => {
                to_value(self.vault(false)?.explain_similar(note, other, *limit)?)
            }
            Op::Search {
                query,
                limit,
                exclude,
            } => to_value(
                self.vault(true)?
                    .search_evidence_excluding(query, *limit, exclude)?,
            ),
            Op::Neighbors { note } => to_value(self.vault(false)?.neighbors(note)?),
            Op::Explain { note } => to_value(explain_view(&self.vault(false)?, note)?),
            Op::Link {
                src,
                dst,
                edge_type,
            } => to_value(self.vault(true)?.link(src, dst, edge_type, None)?),
            Op::Reindex { force } => to_value(self.reindex(*force, id, out)?),
        }
    }

    /// A vault for one request: with the real model when `needs_semantic` (loading it on
    /// first use), else with the fake. `B2_EMBEDDER=fake` forces the fake everywhere.
    fn vault(&mut self, needs_semantic: bool) -> Result<Vault, CliError> {
        if needs_semantic && self.model.is_none() {
            self.model = b2_embed::embedder_for(true)?.map(SharedEmbedder::new);
        }
        Ok(match (&self.model, needs_semantic) {
            (Some(model), true) => Vault::open_with_embedder(&self.root, Box::new(model.clone()))?,
            _ => Vault::open(&self.root)?,
        })
    }

    /// `reindex`, sending each embed batch as a `progress` event. It takes the CLI's
    /// single-in-flight lock, so `b2 status` and `b2 reindex --cancel` see this run too.
    fn reindex(
        &mut self,
        force: bool,
        id: &Value,
        out: &mut dyn Write,
    ) -> Result<ReindexReport, CliError> {
        let _lock = take_reindex_lock(&self.root)?;
        // Busy from before the model load, so a cancel that lands during the load stops
        // the run at its first batch instead of ending the session.
        while_busy(|| {
            let vault = self.vault(true)?;
            let mut on_progress = |progress: ReindexProgress| {
                let event = EventLine {
                    id,
                    event: Event::Progress(&progress),
                };
                match send(out, &event) {
                    Ok(()) => cancel_flow(),
                    // Nobody is reading: stop at this batch, as a cancel would.
                    Err(_) => ControlFlow::Break(()),
                }
            };
            Ok(vault.reindex_with_progress(force, &mut on_progress)?)
        })
    }
}

fn to_value(view: impl Serialize) -> Result<Value, CliError> {
    Ok(serde_json::to_value(view)?)
}

/// Write one protocol line and flush it, so the host sees it now rather than at exit.
fn send(out: &mut dyn Write, line: &impl Serialize) -> Result<(), CliError> {
    serde_json::to_writer(&mut *out, line)?;
    out.write_all(b"\n")?;
    Ok(out.flush()?)
}
