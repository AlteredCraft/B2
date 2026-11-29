# B2

[![CI](https://github.com/AlteredCraft/B2/actions/workflows/ci.yml/badge.svg)](https://github.com/AlteredCraft/B2/actions/workflows/ci.yml)

**A research layer for an Obsidian vault.** B2 finds the connections you haven't made yet,
lets you say how two notes relate, searches honestly, and answers questions from your notes
with citations you can check. It runs on your machine, over the plain Markdown you already
have.

Obsidian is a good place to keep notes. B2 adds the part research needs: help seeing what
your notes have in common, how they bear on each other, and what they actually say. It is a
local engine with two ways in: an Obsidian plugin, and a `b2` command for the terminal and
for agents.

## What it does

- **Shows the connections you haven't made.** Beside the open note, a panel lists the
  related notes it isn't linked to yet, each with the passage that matched.
- **Lets you say how ideas relate.** Link two notes and type the link: `references`,
  `supports` or `contradicts`. Similarity can tell that two notes are about the same thing;
  only you know whether one backs the other up or argues against it. A typed link is an
  ordinary Obsidian property.
- **Searches honestly.** Keyword and semantic search together. When the vault holds no
  evidence for a query, B2 says "no matches" instead of showing its nearest guesses.
- **Answers from your notes, with sources.** Ask a question and get a streamed answer
  grounded only in your notes, each `[n]` pointing back to the passage it came from.
- **Works with agents.** Every command has a `--json` form, and the vault is plain Markdown
  on disk, so an agent can search, read and walk the graph the way you do.

The plugin has the connections panel and typed links today. Search and chat are in the
`b2` command and come to the plugin next ([roadmap](docs/roadmap.md)).

## What it promises

- **Your notes stay yours.** The vault is a folder of Markdown. B2's index lives in `.b2/`
  and can be deleted and rebuilt at any time.
- **No surprise writes.** Reading and indexing a vault change nothing. B2 writes only when
  you ask it to (a link, a move), and never into the body of a note on its own.
- **Local first.** Embeddings run on your machine. Chat uses a local model through Ollama
  by default; a cloud model is something you choose.

## Get started

```bash
make doctor                        # checks Rust, Node and the build toolchain
make install                       # puts `b2` on your PATH
make init                          # one time: download the embedding model
b2 reindex ~/notes                 # index a vault; reads your notes, writes only .b2/
```

From the terminal:

```bash
b2 -C ~/notes search "spaced repetition"
b2 -C ~/notes similar notes/memory
b2 -C ~/notes ask "what have I written about sleep and memory?"
```

In Obsidian:

```bash
make plugin-build
ln -s "$PWD/obsidian-plugin" ~/notes/.obsidian/plugins/b2-similar
```

Then enable **B2 Similar** under Settings → Community plugins. For chat, install
[Ollama](https://ollama.com) and run `ollama pull gemma4:e2b`.

The [quick start](docs/quickstart.md) has the walkthrough, every command and every setting.
B2 runs from source on macOS, and the plugin is desktop only.

## How it's built

A Rust workspace and one TypeScript plugin. `b2-core` is the whole engine: it turns a folder
of Markdown into a SQLite index (full-text search, vectors and a typed link graph) that is a
pure projection of the files. The `b2` command is a thin front end over its one typed API,
and the Obsidian plugin is a thin front end over the command. The real models sit behind
small seams (`b2-embed` for embeddings, `b2-llm` for chat) and the engine is tested without
them.

Two ideas shape every decision:

- **The vault is the truth; the index is disposable.** Drop the index, rebuild it, get the
  same thing back.
- **Build for tomorrow's model.** Do the least today's model needs, behind a seam, so the
  next one is an upgrade and not a rewrite.

## Docs

| Doc | What it covers |
|---|---|
| [Quick start](docs/quickstart.md) | Using B2: the walkthrough, commands, config, environment variables. |
| [Roadmap](docs/roadmap.md) | What the plugin gains next, and in what order. |
| [Data model](docs/data-model.md) | What a vault holds: notes, links, the verbs, resources. |
| [Architecture](docs/architecture.md) | How it's built: the parts, the index, the flows. |
| [Invariants](docs/invariants.md) | What must always be true, cited by id. Wins any conflict. |
| [Decisions](docs/decisions.md) | The few key decisions, and why. |
| [Evals](docs/evals.md) | How search, discovery and chat quality are measured. |

## Develop

```bash
make check     # the fast loop: format, lint, engine and plugin tests
make ci        # exactly what GitHub Actions runs; run it before pushing
make           # every target, grouped
```

New work starts from daily use: an
[`observed` issue](https://github.com/AlteredCraft/B2/issues?q=label%3Aobserved) saying what
I was doing, what I expected and what happened. Ground rules for contributors and agents
are in [CLAUDE.md](CLAUDE.md), with the plugin's own in
[obsidian-plugin/CLAUDE.md](obsidian-plugin/CLAUDE.md).
