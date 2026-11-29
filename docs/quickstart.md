# Quick start

Build B2, point it at a folder of Markdown, then search it, connect notes, and ask it
questions, from the terminal and from inside Obsidian. About ten minutes, most of it a
one-time model download.

Your notes stay plain Markdown. B2 keeps its index in a hidden `.b2/` folder you can delete
at any time, and writes to a note only when you ask it to.

## Set up

You need a Rust toolchain ([rustup.rs](https://rustup.rs)). The Obsidian plugin also needs
Node 22.6 or later to build. macOS is the tested platform. `make doctor` checks all of this
and prints the fix for anything missing.

```console
$ git clone https://github.com/AlteredCraft/B2 && cd B2
$ make install        # puts `b2` on your PATH
$ b2 init             # one time: download the embedding model (~440 MB)
```

On Apple Silicon `make install` builds `b2` to embed on the Metal GPU, and
`make install-cpu` forces CPU. The two produce different vectors, so switching re-embeds
the vault once.

`b2 init` is the only download B2 ever makes. Indexing, search and discovery run locally,
with no account and no key. To skip the model, prefix commands with `B2_EMBEDDER=fake`:
search then works by keyword only, and says so.

## Index a vault

A vault is any folder of `.md` files. An Obsidian vault works as it is; nothing is imported
or converted.

```console
$ cd ~/notes
$ b2 reindex .
Indexed 2 notes (2 embedded) and 0 resources
```

Indexing reads your notes and never writes to them. It is incremental, so run it again
after editing. `--dry-run` previews the work, `--force` re-projects everything, and
`b2 status` shows embedding coverage and whether a reindex is running. If the vault is a
git repo, add `.b2/` to `.gitignore`.

Commands find the vault from `-C <path>`, from `B2_VAULT_PATH`, or from the current
directory. Commands that write (`reindex`, `add`, `write`, `mv`, `rm`, `link`) need it
stated explicitly, so a typo can't touch the wrong folder. Every command takes `--json`.

## Search

```console
$ b2 search "how does forgetting work"
0.0328 spaced-repetition (notes/spaced-repetition.md)
   Spaced repetition exploits the retrieval curve of [[concepts/memory]].
```

Search combines keyword and semantic matching, so it finds notes by wording and by meaning.
When the vault holds no evidence for a query, it says so instead of showing its nearest
guesses:

```console
$ b2 search "Fasdfadsf"
No matches. Nothing in the vault matches "Fasdfadsf".
```

`--limit` is a cap, not a quota. With `--json` the answer is an object: `results` plus a
`vouched` verdict.

## Find and make connections

`b2 similar` lists the notes most like this one that it isn't linked to yet. It reads
stored vectors, so there is no model call and no network.

```console
$ b2 similar notes/spaced-repetition
0.7132 cramming (notes/cramming.md)
   Massed practice yields only short-term recall. - Spacing beats it.
```

With `--json` each card also carries the matching passage verbatim and where it sits in
the note (UTF-8 byte offsets into the body, frontmatter excluded):

```json
{
  "path": "notes/cramming.md",
  "title": "cramming",
  "score": 0.7132,
  "evidence": "Massed practice yields only short-term recall. - Spacing beats it.",
  "passage": "Massed practice yields only short-term recall.\n\n- Spacing beats it.",
  "passage_heading_path": "Effects",
  "passage_byte_range": { "start": 412, "end": 479 },
  "z": 1.84
}
```

The list is always the ranked nearest. Similarity is relative to your vault, so B2 ranks
and leaves the judgment to you; an empty list means only that there was nothing to compare.
`--explain <other>` shows the passage pairs behind one candidate, and
`b2 why <note> <candidate>` asks the chat model to explain it with citations.

A connection exists once you write it. There are two kinds:

- **A `[[link]]` in the body**, written in any editor. Always a plain `references` link.
- **A typed link**, written into the source note's frontmatter by `b2 link`:

```console
$ b2 link notes/spaced-repetition notes/cramming --type contradicts
```

```yaml
contradicts:
  - "[[notes/cramming]]"
```

`--type` is `references` (the default), `supports` or `contradicts`. To undo a link, delete
its line. `b2 neighbors <note>` lists a note's links in both directions. `b2 explain <note>`
adds where each came from, and flags orphans and links that resolve to nothing.

## Ask

`b2 ask` answers from your notes and cites them. It needs a model server:
[Ollama](https://ollama.com) by default (`ollama serve`, then `ollama pull gemma4:e2b`), or
any OpenAI-compatible endpoint through `--llm-url` and `--llm-model`.

```console
$ b2 ask "why does spacing out reviews beat cramming?"
Spaced repetition exploits the retrieval curve [1], where massed practice yields only
short-term recall [2].

Sources:
  [1] notes/spaced-repetition.md
  [2] notes/cramming.md
```

`b2 chat` is the interactive form: follow-ups remember the conversation, Ctrl-C stops an
answer, `/exit` leaves. Chat stores nothing. The default endpoint is local, and a cloud
endpoint is used only if you configure one. Its key comes from `B2_LLM_API_KEY`, never from
a flag or a file.

## Move and rename

```console
$ b2 mv concepts/memory concepts/human-memory
Moved concepts/memory.md → concepts/human-memory.md
Rewrote 1 inbound link(s) across 1 file(s).
```

A move through B2 rewrites every link that pointed at the old path. Folders move whole.
Rename a note outside B2 and its inbound links break, as they would anywhere. `b2 explain`
lists each as unresolved, and it heals when a note exists at that path again. Obsidian's own
rename is the exception: it rewrites the links itself, so run `b2 reindex` afterwards and
nothing dangles.

## In Obsidian

The plugin puts B2 beside the note you are reading. It runs the `b2` binary you installed,
so it is desktop only. Build it, then link it into the vault's plugin folder:

```console
$ make plugin-build
$ ln -s "$PWD/obsidian-plugin" ~/notes/.obsidian/plugins/b2-similar
```

In Obsidian, open Settings → Community plugins and enable **B2 Similar**. Index the vault
first (`b2 reindex ~/notes`). What the plugin does today:

- **The B2 panel** in the right sidebar follows the open note. **Connections** lists the
  note's typed links and any link that resolves to nothing. **Similar** lists the nearest
  notes it isn't linked to yet, each with its matching passage and strength dots.
- **On a card:** open the note, **Link as…** `references`, `supports` or `contradicts`
  (this runs `b2 link`), or insert a `[[link]]` at the cursor.
- **Every action is a command**, so it is in the command palette and can be given a hotkey
  in Obsidian's own settings. The plugin ships no hotkeys.
- **The status bar** shows how many notes are embedded and whether a reindex is running.
- **Settings:** the path to `b2` with a check, how many similar notes to show, and the index
  status with Reindex and Cancel.

What it does not do yet, and where to do it meanwhile:

- **Search and chat** are not in the plugin. Use `b2 search`, `b2 ask` and `b2 chat`.
- **Indexing is not automatic.** After editing, run `b2 reindex` or press Reindex in the
  plugin's settings.
- **Link as…** writes the note on disk from outside Obsidian. Save the note first if it has
  unsaved edits.

[roadmap.md](roadmap.md) lists what comes next.

### Reading the strength dots

The dots grade a candidate against this note's other candidates. They are not a percentage,
and they never decide what appears.

- ●●● is a strong match, ●●○ a clear one, ●○○ a near one.
- The same pair of notes can show different dots from each side, because each side has
  different competition.
- In a vault about one subject everything is close, and the dots can all read modest. The
  order is still right.
- A list with fewer than a dozen candidates, or one indexed with the fake embedder, is
  ungraded and says so.

## Long-running mode

`b2 serve` is for a program that calls B2 many times. It keeps one
process open per vault, so the embedding model loads once instead of on every `search`. It
loads on the first request that needs it; `similar`, `explain` and the other reads over
stored vectors never load it.

```console
$ b2 -C ~/notes serve
{"id": 1, "op": "similar", "args": {"note": "notes/spaced-repetition", "limit": 5}}
{"id":1,"ok":[{"path":"notes/cramming.md","score":0.7132, ...}]}
```

The protocol is JSON Lines: one request per line on stdin, and one reply line on stdout for
each request, in order.

- **A request** is `{"id": …, "op": "…", "args": {…}}`. The `id` can be any JSON value and
  is echoed back. The ops are `status`, `similar`, `similar_explain`, `search`, `neighbors`,
  `explain`, `link` and `reindex`. Their args use the CLI's names and defaults: `note`,
  `limit` (default 10), `other` (the `--explain` note), `query`, `exclude`, `src`, `dst`,
  `type` (default `references`) and `force`. An unknown arg is an error.
- **A reply** is `{"id": …, "ok": …}`, where `ok` is exactly what the matching `--json`
  command prints, or `{"id": …, "error": "…"}` with the message the CLI would print. A line
  that isn't a JSON object gets `"id": null`. The process keeps running either way.
- **Events** come before a reply when an op has progress to report, as
  `{"id": …, "event": "…", …}`. `reindex` sends one `progress` event per embed batch.
- End of input exits with status 0. Logging stays on stderr.

`serve` needs `-C` (or `B2_VAULT_PATH`), because `link` and `reindex` write. Its reindex
takes the same lock as `b2 reindex`, so `b2 status` and `b2 reindex --cancel` work on it
from a terminal. The model is read once, so restart `serve` after changing the embedding
model.

## Commands

| Command | What it does |
|---|---|
| `b2 init` | Download and verify the embedding model. Once per machine. |
| `b2 reindex` | Bring the index up to date. `--dry-run`, `--force`, `--cancel`. |
| `b2 status` | Embedding coverage, and whether a reindex is running. |
| `b2 search <query>` | Hybrid search. `--limit N`; `--exclude <path>` (repeatable) drops notes already seen, for agent loops. |
| `b2 similar <note>` | The nearest notes not yet linked. `--limit N`, `--explain <other>`. |
| `b2 why <note> <candidate>` | The chat model's cited explanation of one suggestion. |
| `b2 link <src> <dst>` | Write a typed link into the source's frontmatter. `--type`. |
| `b2 neighbors <note>` | A note's links, in and out. |
| `b2 explain <note>` | Every connection with its origin and why. Flags orphans and unresolved links. |
| `b2 add <path>` | Create a note (`--content`, `--title`) and index it. |
| `b2 write <note>` | Replace a note's body from stdin. Frontmatter is left alone. |
| `b2 mv <from> <to>` | Move a note, file or folder and repair its inbound links. |
| `b2 rm <target>` | Delete a note, file or folder (`-r`). Inbound links dangle and are surfaced. |
| `b2 ask <question>` | One grounded, cited answer. `--json` is a JSONL event stream. |
| `b2 chat` | Interactive grounded chat. |
| `b2 serve` | Answer JSON requests on stdin, one per line, with the model kept loaded. For a program that calls B2 many times. |

Notes are addressed by vault-relative path, with or without `.md`. `b2 --help` includes the
retrieval loop for agents.

## Config and environment

Nothing needs configuring. One optional file sets the embedder: `~/Library/Application Support/b2/config.toml` on macOS,
`~/.config/b2/config.toml` on Linux.

```toml
[embedder]
model = "BAAI/bge-base-en-v1.5"      # the default: 768-dim, ~440 MB
# model = "BAAI/bge-small-en-v1.5"   # 384-dim, ~130 MB: faster, a little weaker
# source = "https://hf-mirror.com"   # a mirror URL, or a local folder of model files
# cache_dir = "/path/to/models"      # default: <data dir>/b2/models
# query_prefix = "..."               # the instruction prepended to queries; "" for none
```

Changing the model is a swap: run `b2 init`, then `b2 reindex` to rebuild the vectors.
Until then `search` refuses rather than mix two models.

| Variable | Effect |
|---|---|
| `B2_VAULT_PATH` | The vault root. `-C`/`--vault` overrides it. |
| `B2_EMBEDDER=fake` | A deterministic, non-semantic embedder. Search runs keyword-only. |
| `HF_ENDPOINT` | The Hugging Face mirror `b2 init` downloads from, when the config's `source` names none. |
| `B2_LLM_URL`, `B2_LLM_MODEL` | The OpenAI-compatible chat endpoint and model. Defaults: `http://localhost:11434/v1` and `gemma4:e2b`. A flag beats the variable, which beats the default. |
| `B2_LLM_API_KEY` | Bearer token for a cloud chat endpoint. A variable and never a flag, because a key in a flag is a key in `ps`. |
| `B2_LLM=fake` | A deterministic chat provider, for tests and offline use. |
| `B2_LLM_MAX_TOOL_CALLS` | The most tool calls one model reply may carry in `b2 why` (default 64, allowed 1 to 4096). A reply over the cap fails with its own message. |
| `B2_DEBUG` | Print internal error detail after the generic message. |
| `B2_LOG` | Structured logging as JSON Lines on stderr. Takes a tracing filter (`debug`, `b2::sqlite=debug`, `warn`). |
| `B2_LOG_FILE` | Append the structured log to this file instead of stderr. |
| `B2_SLOW_QUERY_MS` | The slow-query threshold in milliseconds (default 100). Statements at or over it log at WARN. |
