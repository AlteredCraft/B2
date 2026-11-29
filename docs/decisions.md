# Decisions

The few decisions that shape B2 and would be expensive to reverse, with the reason for each.
[invariants.md](invariants.md) says what must stay true; this page says why.

- Each entry has a stable id that code comments cite (`ADR-0014`). The numbers have gaps:
  records whose content an invariant now carries in full were retired.
- Add an entry only for a decision that is expensive to reverse and whose reason can't be
  read off the code.
- When a decision changes, edit its entry. The issue that drove the change and the commit
  that shipped it are the history.

## ADR-0002. The vault is the truth; the index is a disposable projection

*Invariants S1 to S5.*

An AI layer over notes can own them (a database with an export button) or sit beside them.
Owning them is lock-in, and it turns every index bug into a data-loss risk. So
`index = projection of (the vault directory)`: delete `.b2/`, reindex, and the same index
comes back.

Ruled out: any durable state outside the Markdown (event logs, sidecar files, review
queues), and data migrations. A feature that needs durable state finds a home in the
Markdown or does without.

## ADR-0003. A note's identity is its path

*Invariants L1, L3. GH #170.*

Until 2026-08 B2 stamped a `b2id:` into every note so it could follow a file moved outside
B2. That cost an unbidden write, a machine key in every file, a collision subsystem and an
exception to S3, and no link ever named the id. Links are already written by path, so the
path is the identity.

The trade: a move made outside B2 is a delete plus a create, and inbound links dangle
visibly until repaired. Content-addressed vectors (M4) make that cheap, because nothing
re-embeds.

## ADR-0004. Markdown is the only thing B2 writes, and only on command

*Invariants W1 to W5.*

"Your files stay yours" is only true if it is mechanical. A tool that tidies frontmatter or
injects its own syntax on read has taken ownership of the vault. So reading writes nothing,
the writes are a closed list (W3), and the body is never B2's to author.

Ruled out: B2-authored body sections, typed-link syntax parsed out of prose, and
reformatting in passing. Every connection must be expressible as Markdown a person could
have typed.

## ADR-0005. AI sits behind two seams; the core is model-free

*Invariants M1, M5.*

Build for tomorrow's model. Machinery that compensates for today's model becomes the thing
that blocks a better one, and a model dependency inside the engine makes its tests slow and
nondeterministic. So `Embedder` and `LlmProvider` are traits in `b2-core`, the engine runs
on fakes, and the real models live in `b2-embed` (candle, in-process) and `b2-llm`.

What follows:

- The embedder carries the index's identity (M2). Chat carries none and stores nothing.
- The embedding model is fetched by an explicit `b2 init`, never by a surprise download.
- Per-pair adjudication, query expansion and rerankers stay out until the eval harness says
  one pays. Each would arrive as a new seam.

## ADR-0010. Typed links: two homes, a three-verb core, no suggestion queue

*Invariants G1 to G6.*

Typed relations need a home that survives B2 being deleted, without turning prose into a
markup dialect. So body links stay plain, and a verb lives only in frontmatter.

A typed link is a link listed under a frontmatter key, and the key is the verb:
`supports: ["[[path]]"]`. Until 2026-11 it was a string in one namespaced key,
`b2_relations: ["supports [[path]] — why"]`. That was a small grammar B2 had to
pattern-match: an entry that failed to match yielded no edge and no warning, any other tool
had to reimplement the rules, and Obsidian showed the entry as plain text. With one key per
verb, YAML carries the structure, B2 parses only the link, and the link is an ordinary
Obsidian property.

Two things were given up for that. There is no explanation on a link, because a second
structure to hold one would bring the grammar back; the reason goes in the prose. And B2 no
longer has a namespaced key that can never collide with mine: the guard is that an entry is
read only when it is exactly one link, and that B2 writes only on `b2 link`. In exchange,
links a vault already keeps under its own keys (`related:`) become edges, typed by the key.

The core is three verbs because stance is the one thing similarity can't infer. The vectors
already say two notes are related; whether one supports or contradicts the other is
something only I know.

Ruled out: reading `b2_relations:` alongside the new shape (two grammars to keep), an inbox of machine-proposed links with accept and reject state (it would make
the index authoritative for something), stored reciprocal links, and edge ids or provenance
written into files.

## ADR-0011. No async

B2 is a local tool whose I/O is a file walk, a SQLite handle and one HTTP stream at a time.
A runtime buys nothing and costs a large dependency tree. Everything is sync, and cancelling
a stream is returning early from a blocking read.

`make no-tokio` gates it across the whole workspace, because one dependency added with
default features can pull the whole async HTTP stack back in while every other check stays
green. That happened once (GH #174). `b2 serve` is a blocking read loop on stdin, so the
long-running mode needs no runtime either.

## ADR-0012. One typed façade, thin adapters

*Invariant E3.*

Two front ends over one engine grow into two subtly different products unless the boundary
is enforced. So `Vault` is the only API, and the `b2` CLI is the only code that calls it:
each command, one-shot or under `b2 serve`, is parse, one call, render. The Obsidian plugin
sits one step further out. It calls `b2`, reads the same `--json` views a terminal or an
agent gets, and holds no engine logic. A fix in the core fixes every surface, and the plugin
inherits the engine's tests.

## ADR-0014. Discovery always serves the ranked list

*Invariant D1. GH #196, #197, #200.*

Discovery first shipped with a z-score gate: a candidate had to stand out from the anchor's
other candidates to be shown. On a real single-subject vault, 16 of 17 panes went dark while
the ranking was correct throughout. The fault was the gate, not its tuning. A statistic over
one population can't tell "nothing is related" from "everything is related". So the list is
always served, the z only grades it, and I am the judge.

Before adding any rule that hides or folds candidates: it must win the measured bake-off on
both eval corpora and on a real vault, and "no fold" is allowed to win. The first candidate
tried (mutual nearest neighbours) lost.

## ADR-0015. A served search result is a claim of evidence

*Invariant D2. GH #201, #202, #206.*

The vector half of search always has a nearest neighbour, and rank fusion throws away the
absolute scores. Left alone, the pipeline can't answer zero: a nonsense query got ten
confident results. So search carries two absolute readings beside the fused order (lexical
coverage and best cosine) and serves rows only when one of them holds. Two signals, because
one can't tell "nothing matches" from "everything matches".

What it taught:

- The first lexical rule, a document-frequency ceiling, read clean on the labelled corpus
  and then called `drone` and `comb` stopwords in a beekeeping vault. The rule changed (IDF
  as a weight); the number was not re-tuned. A threshold read off one corpus describes that
  corpus.
- Folding the weak tail of a real query's results was measured and doesn't pay. The fused
  order isn't an evidence order, so that complaint is reranking work, not disclosure work.

## ADR-0024. B2 runs inside Obsidian, as a plugin over a local engine

*Invariants E3, E5, K1. Decided 2026-11-29.*

B2 began as its own desktop app, built to replace Obsidian. The reason for a second app was
that Obsidian hid non-Markdown files, and its "detect all file extensions" setting removed
that reason. What B2 has that Obsidian lacks is the intelligence layer: evidence-checked
search, the related notes I have not linked, typed links, cited chat, and a CLI agents can
drive. Obsidian already does the editor, the file tree, the graph and the keyboard, and
does them better than a second app would. So the desktop app and its frontend were deleted,
and the only interface is an Obsidian plugin over the same engine. The last commit that
holds the app is tagged `desktop-final`.

The plugin talks to the engine through the `b2` binary, moving to one long-running
`b2 serve` per vault over stdio. A spawn per call is fast for reads over stored vectors
(12 ms on a 941-note vault) and unusable for anything that loads the embedding model (6 s).

What this gives up:

- **Mobile.** The plugin runs a local binary, so it is desktop only.
- **A vault only B2 writes to.** The W invariants hold for B2's own writes and no further.
  Obsidian rewrites links on rename and reformats YAML when a property is edited.
- **A rendering boundary B2 owns end to end.** B2 controls its own panels only (E5).
- **The typed graph view and one keyboard registry.** Obsidian's graph shows links without
  their type, and Obsidian's hotkey settings replace the registry (K1).
- **Driving the UI in tests.** Obsidian has no headless harness, so the plugin stays thin
  and its logic lives in modules that run under node.
- **A self-contained install.** B2 is three installs: Obsidian, the `b2` binary, the model.

Ruled out: a local HTTP server (a port and an attack surface for something one parent
process uses), and compiling the engine to WASM or a Node addon (it loses Metal and puts a
440 MB model inside Electron's renderer; its only gain is mobile).

A custom interface can return if daily use shows Obsidian is the limit. The engine and the
CLI do not depend on Obsidian, so that would be a new adapter, not a rewrite.
