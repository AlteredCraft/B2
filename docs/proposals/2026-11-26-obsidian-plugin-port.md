# Proposal: B2 becomes an Obsidian plugin over the same engine

- **Status:** In progress, 2026-11-26. Phase 0 is done and most of phase 1 is built on branch
  `plugin/phase-1`. See [Status](#status-what-is-built-and-what-is-next). The open decisions
  at the end are still open.
- **Refs:** invariants W1 to W5, L1, G2, M2, C1, E3, E5, K1, S4 · ADR-0002, ADR-0004, ADR-0010,
  ADR-0011, ADR-0012 · the chat-edits proposal (branch `chat/edits-adr`, GH #255) · the plugin
  in [`obsidian-plugin/`](../../obsidian-plugin)

## The pivot in one paragraph

B2 was built to replace Obsidian. The blocker that justified a whole second app was that
Obsidian hid non-Markdown files; its "detect all file extensions" setting removes that. What
is left of B2's case is the intelligence layer: hybrid search that says "no matches" when
there is no evidence, the related notes I have not linked yet, **Why?** with citations, typed
links, grounded chat, and a CLI agents can drive. Obsidian has none of those, and it already
does the editor, the file tree, the graph and the keyboard better than `ui/` will. So: keep
the engine and the CLI exactly as they are, and replace the desktop app with an Obsidian
plugin that is a third thin adapter over the same engine.

The spike on 2026-11-26 tested the three things that could have killed this. All three passed:

| Question | Result |
|---|---|
| Is a CLI call fast enough for a panel that follows the open note? | `b2 similar --json` answers in 12 ms on the 941-note vault. |
| Does a B2 panel sit naturally in Obsidian's sidebar? | Yes. The Similar panel runs in the right sidebar and follows the open note. |
| Can typed links be something Obsidian understands? | Yes, after the typed-link change (ADR-0010). `supports: ["[[x]]"]` is clickable in the properties panel. |

One measurement went the other way and shapes the design: `b2 search` took 6.3 s for a single
call, because every call loads the embedding model. Search cannot be a process per query.

## Status: what is built and what is next

As of 2026-11-26, on branch `plugin/phase-1`. `make ci` and `make test-plugin` pass.

| Piece | State |
|---|---|
| Typed links as one frontmatter key per verb (ADR-0010) | Done. Schema 8, so an existing index rebuilds on the next `b2 reindex`. |
| `b2 serve` (JSON lines over stdio, model loaded once) | Built and tested in `b2-cli`: `status`, `similar`, `similar_explain`, `search`, `neighbors`, `explain`, `link`, `reindex` with progress events. **Not used by the plugin yet.** No `ask` or `why`. |
| Raw passage on Similar cards (`passage`, `passage_heading_path`, `passage_byte_range`) | Done in the engine. The plugin renders `passage` when present. |
| The B2 panel | Built: Connections (typed and broken links), Similar with strength band, Link as…, Insert link at cursor, card menu, keyboard walk, commands, status bar. Seen working in Obsidian. |
| Settings tab | Built: B2 command with Check, Similar options, Index status with Reindex and Cancel. Search, Chat, Exclusions and Embedding model are drawn disabled. |
| Auto-indexing from Obsidian's file events | Not started. |
| Discovery exclusion list | Not started. Needs an `observed` issue and an eval check first. |

Next, in this order:

1. **Point the plugin at `b2 serve`.** Replace the spawn-per-call in `obsidian-plugin/src/b2.ts`
   (`runB2`) with one child process per vault. Start it on load, stop it on unload, and
   verify nothing is left running after Obsidian quits.
2. **Auto-indexing.** Forward create, modify, rename and delete to `serve` with the debounce
   rules in `ui/src/reconcile.ts`. One incremental reindex on vault open.
3. **Decide who writes to notes** (open decision 1), then move Link as… off the external
   `b2 link` write.
4. **Exclusions.** File the `observed` issue: in the first hour, the top suggestions were
   daily notes, archived TODO lists and `CLAUDE`/`AGENTS` files.
5. **Wire `make test-plugin` into `make ci`** and the CI workflow (it needs
   `npm --prefix obsidian-plugin ci`), once open decision 3 is settled.

Known gaps and loose ends:

- The installed `b2` on my machine must be rebuilt from this branch before Link as… is used.
  An older build writes the retired `b2_relations:` format.
- `b2 link` opens the vault with the real embedding model, so the first link in a session is
  slow. `serve` fixes the repeat cost, not the first one.
- `b2 status` creates `.b2/` in a vault that was never indexed, and creates the folder itself
  when given a path that does not exist. The settings page triggers the first by opening.
- `b2 reindex --cancel` sent just after a `serve` reindex releases its lock could reach an
  idle `serve` and end it. Untested.
- No existing command reports the embedding model the index was built with, so the settings
  row for it is disabled.
- Obsidian has a secret storage API (`app.secretStorage`, since 1.11.4). That answers the
  "to verify" item about where the chat key could live.
- Obsidian 1.13 deprecates `PluginSettingTab.display()` for a declarative form that makes
  settings searchable. The tab uses `display()` for now.
- The panel has never been checked in a dark theme or a narrow sidebar.

## What stays, what goes

| Piece | Lines (non-test) | Fate |
|---|---|---|
| `b2-core` (engine, `Vault` façade) | 9,300 | Stays. Two additions, listed under Alterations. |
| `b2-embed` (local embedder) | | Stays unchanged. |
| `b2-llm` (chat client) | | Stays unchanged. |
| `b2-cli` (`b2` binary) | 1,800 | Stays. Gains a long-running mode. |
| Eval harness, fixtures, specs | | Stay unchanged. |
| `b2-desktop` (Tauri host) | 4,000 | Retired once the plugin has replaced it in daily use. |
| `ui/` (frontend) | 14,400 | Retired with it. A few pure modules are worth carrying over. |
| `obsidian-plugin/` | 300 today | Grows into the new adapter. |

The two governing ideas are untouched. The vault is still the truth and `.b2/b2.sqlite` is
still a disposable projection of it. Every AI part still sits behind its seam.

## Architecture

```
Obsidian (editor, tree, graph, hotkeys, properties)
  └── B2 plugin: panels, modals, commands, settings          TypeScript, no engine logic
        └── one long-running `b2 serve` per open vault       stdio, JSON lines
              └── Vault façade → b2-core, b2-embed, b2-llm    unchanged
                    └── <vault>/.b2/b2.sqlite                 unchanged

Terminal and agents ── `b2 <command> --json` ────────────────┘  unchanged
```

The plugin obeys the same rule as the two adapters today (E3, ADR-0012): parse input, make
one façade call, render the result. It reuses the CLI's `--json` view types as its contract.
A branch or rule that wants to live in the plugin belongs in `b2-core`.

### Transport: `b2 serve` over stdio

The plugin starts one `b2 serve -C <vault>` child process when the vault opens and keeps it
for the session. Requests and responses are JSON lines on stdin and stdout, one façade call
per request, the same view types the CLI prints. The model loads once.

- It needs no async. A blocking read loop on stdin fits ADR-0011, and the binary still links
  no tokio.
- Streaming (`ask`, `why`) already has a JSONL event form in `b2 ask --json`.
- Cancelling a stream is a request on the same pipe.
- A second writer (a terminal `b2 reindex` while Obsidian is open) is already safe: writers
  serialize on SQLite's own locks (C1).

Options considered and not recommended:

| Option | Why not |
|---|---|
| Spawn `b2` per call (what the spike does) | Fine for Similar at 12 ms. Unusable for search and chat at 6 s of model load per call. |
| A local HTTP server | A port, a lifecycle and an attack surface for something one parent process uses. `b2-desktop/CLAUDE.md` already rules HTTP out for the same reason. |
| Compile the engine to WASM or a Node addon and load it in the plugin | Loses Metal, puts a 440 MB model inside Electron's renderer, and couples the build to Electron's ABI. Its only gain is mobile. |

### Who watches the vault

Obsidian already knows about every create, modify, rename and delete, including its own. The
plugin forwards those events to `b2 serve` instead of running a second filesystem watcher.
The debounce rules the desktop app settled on carry over: project after 300 ms of quiet,
embed after 2 s, queue changes that arrive mid-run (`ui/src/reconcile.ts` holds that
sequencing as pure logic and is worth porting as is). On vault open the plugin asks for one
incremental reindex to catch edits made while Obsidian was closed.

## What to move

Each row is a B2 feature and where it lands in Obsidian.

| Feature | In B2 today | In the plugin | Work |
|---|---|---|---|
| Similar and unlinked notes | Right-column cards | Sidebar panel (`ItemView`). Built in the spike. | Add the strength band (`strength.ts` ports as is), the ungraded notice, and the card actions below. |
| Link a card | Card menu → Link… → verb → frontmatter | A verb button on the card, and a command. Writes `supports: ["[[x]]"]`. | Small. See "Who writes to notes". |
| Insert link at cursor | Drag a card onto a line, or card menu | Card action that inserts `[[x]]` at the cursor of the last active editor, using Obsidian's own link format setting. | Small. Obsidian supplies the link text. |
| Explain a card (no model) | Compare view in the centre pane | A view or modal showing the passage pairs from `similar --explain`. | Medium. `explain.ts` holds the words and is pure. |
| Why? (cited, tool-using) | Streams into chat | Same, into the plugin's chat panel. | Rides on the chat panel. |
| Search | Search field (⌘⇧F), with the `vouched` verdict | A `SuggestModal` on a hotkey. Shows "no evidence in this vault" when `vouched` is false. | Medium. Needs `b2 serve`. |
| Grounded chat | Chat pane, streamed, cited | Sidebar panel. A citation opens the note at the cited passage. | Medium to large. `chat.ts` is pure and ports. |
| Chat knows the open note (GH #253) | Not built | The plugin always knows the active file and sends it. | Easier here than in the desktop app. |
| Typed links | `b2_relations:` strings | Obsidian properties. Done (ADR-0010). | None. |
| A note's typed connections | Connections cards, with inverse labels and unresolved links | A section of the B2 panel listing typed edges only (`supports`, `contradicts`, tail keys) and dangling links. Untyped links are left to Obsidian's own backlinks pane. | Small. |
| Automatic indexing | Watcher, debounce, background embed | Obsidian vault events forwarded to `b2 serve`. | Medium. |
| Index status and progress | Settings → Index, banners | A status bar item (coverage, "indexing…") and a section in the settings tab with Reindex and Cancel. | Small. `coverage.ts` ports. |
| Settings | Five tabs | One plugin settings tab: `b2` path, list limits, embedding model, chat endpoint and model, tool-call cap. | Medium. Every existing limit keeps its setting. |
| Chat API key | macOS Keychain (`keychain.rs`) | Keep the Keychain, moved behind `b2 serve`, so the key never enters Obsidian's data files. `B2_LLM_API_KEY` still overrides. | Small move. To verify: whether Obsidian's own secret storage API is a better home. |
| Chat proposes edits (GH #255) | Planned: diff cards, Apply, Undo | Same model. Core issues #256, #257, #258 and CLI #260 are unchanged. The diff cards become a plugin view. | #259 is replaced by a plugin issue. |
| CLI and agents | `b2 … --json` | Unchanged. | None. |

## What Obsidian replaces

These are not ported. Obsidian already does each one, and its version becomes the only one.

| Dropped from B2 | Obsidian's replacement |
|---|---|
| CodeMirror editor, live preview, syntax highlighting, tables, lists, formatting chords | The Obsidian editor |
| Find in note, wikilink completion, rich paste | Built in |
| File tree: create, rename, move, delete, import by drop | File explorer |
| Move and rename with link repair (`b2 mv` from the UI) | Obsidian's rename, with "automatically update internal links" |
| Frontmatter drawer | Properties panel |
| Conflict bar and the content-hash save guard | Obsidian's own save and merge behaviour |
| Resource viewing (images, PDFs) | Built in |
| Graph view | Obsidian's graph (see "not supported" for what is lost) |
| Keyboard registry, rebinding, recorder, hold-⌘ sheet, menu bar | Obsidian hotkeys and command palette |
| Theme, zoom, pane layout, vault switcher | Built in |
| Markdown rendering and its sanitizer | `MarkdownRenderer` |

`b2 mv`, `b2 rm`, `b2 add` and `b2 write` stay in the CLI for scripts and agents. The plugin
never calls them.

## Alterations needed

In rough order of how much the plugin depends on them.

1. **`b2 serve`** (new, `b2-cli`). The long-running stdio mode described above. Blocks search,
   chat, Why? and auto-indexing in the plugin. Similar alone does not need it.
2. **Notes are written through Obsidian, not around it.** Today `b2 link` writes the file on
   disk. Inside Obsidian that races with the editor: a note open with unsaved changes can
   lose one side. The fix is to split the write in two. The engine computes the new text (a
   façade operation that returns the spliced note without writing it), and the plugin applies
   it with Obsidian's atomic `Vault.process`. Applying a chat edit and undoing one take the
   same path. This keeps B2's splice byte-exact (W5) and keeps the rule that every write is
   the mechanics of a command I ran (W1, W3). Obsidian's `processFrontMatter` is not a
   substitute: it re-serializes the whole YAML block.
3. **Raw passage text on a Similar card.** The engine serves the passage as one flattened
   line, so the plugin strips Markdown marks before rendering it. Serving the passage's raw
   text as well lets Obsidian render it properly. A new field on `SimilarView`.
4. **Keep discovery free of structural notes.** In the first hour of use, three of the four
   visible suggestions were daily notes or archived TODO lists. Obsidian has an "excluded
   files" setting; B2 has only the dot-folder rule. Discovery needs an exclusion list, as a
   configurable setting. This wants an `observed` issue and an eval check before any ranking
   change.
5. **Link resolution matches Obsidian where my vault needs it.** B2 resolves a link as a
   vault-relative path. My vault is set to "absolute path in vault", so that already agrees.
   Two gaps remain: Markdown links with `%20` never resolve (GH #243, now more important),
   and links written against an `aliases:` entry dangle. Supporting Obsidian's default
   "shortest path" links (`[[note]]` meaning any note of that name) is only needed if the
   plugin is ever used on a vault other than mine.
6. **Renames are re-keys, not delete plus create.** Obsidian renames the file and rewrites
   inbound links itself. If the plugin forwards the rename event, the engine can re-key the
   note's rows the way `b2 mv` does. Without it the result is still correct, because vectors
   are content-addressed, but the note is re-projected from scratch.
7. **Open a note at a passage** (GH #232). Citations and Explain want to land on the cited
   passage. The engine knows each chunk's character range; the plugin converts that to a
   line and opens the note there. No ids are injected into notes.
8. **One build of `b2` with Metal.** The plugin runs whatever `b2` is on disk. `make install`
   should build the Metal variant on Apple Silicon, since the device is part of the embedding
   space's identity (M2) and a CPU build would re-embed the vault.
9. **Every panel action is also a command.** K1 becomes: no B2 action is reachable only by
   mouse. Each card action registers an Obsidian command so it can be bound and found in the
   command palette.

## Concepts that would not be supported

These are the real costs. Each is something B2 promises or does today that the plugin
direction gives up or weakens.

- **Mobile.** The plugin runs a local binary, so it is desktop only. Notes still open on
  mobile Obsidian; the B2 panels do not exist there.
- **A vault only B2 writes to.** "B2 writes nothing I didn't ask for" stays true of B2. It
  stops being true of the app I am looking at. Obsidian rewrites links on rename, reformats
  a note's YAML when a property is edited in the panel, and other plugins write freely. The
  byte-exact round trip (W5) holds for B2's own writes and no further.
- **"A move never breaks a backlink" as a B2 guarantee.** Link repair on rename becomes
  Obsidian's job, with Obsidian's rules.
- **The guarded save.** B2's content-hash revision check and conflict bar go away with the
  editor. Chat edits need their own check that the note still matches what the model saw
  before applying (the chat-edits proposal already requires this).
- **The typed graph view.** Obsidian's graph shows links but not their type, and it cannot
  show the "ghost" candidates B2 draws around the open note. Typed edges are visible in the
  properties panel and the B2 panel only.
- **One keyboard registry.** No single table of chords, no clash checks in the test suite,
  no recorder, no hold-⌘ sheet. Obsidian's hotkey settings replace all of it (K1 is
  superseded in spirit).
- **A rendering boundary B2 owns.** E5 made every rendered byte pass B2's sanitizer.
  In Obsidian, notes render by Obsidian's rules. The part B2 still controls is its own
  panels: chat answers and passages must go through `MarkdownRenderer`, streamed tokens must
  be written as text, and citations must stay plugin buttons rather than links.
- **Testing the UI the way `ui/` is tested.** Pure modules still run under node. There is no
  equivalent of driving the real UI with a mocked host; Obsidian has no headless harness. The
  plugin has to stay thin enough that this does not matter.
- **An explanation on a link.** Already removed (ADR-0010). The reason goes in the prose.
- **A self-contained app.** B2 becomes three installs: Obsidian, the `b2` binary, the model.
  It cannot ship through Obsidian's community plugin list in that form. For one user this
  costs nothing.
- **Independence from a closed-source host.** The notes stay plain Markdown, so there is no
  data lock-in, and the CLI works without Obsidian. The reading and writing surface now
  depends on Obsidian and on a plugin API that can change.

## Phases

Each phase ends in something used daily. The desktop app stays in the repo until phase 5.

| Phase | Scope | Done when |
|---|---|---|
| 0. Spike | Similar panel over `b2 similar --json`. | Done, 2026-11-26. |
| 1. Discovery I can live in | `b2 serve`; auto-indexing from vault events; status bar; Similar with strength band, raw passages, Link and Insert link; exclusion list. | A week passes without opening the desktop app to find a connection. |
| 2. Search and explanation | Search modal with the `vouched` verdict; Explain view; open at passage. | Search in Obsidian replaces the desktop app's search. |
| 3. Chat | Chat panel, streaming, citations, Why?, the open note as context (GH #253), thinking setting (GH #249). | `make app` is no longer part of the day. |
| 4. Chat edits | The chat-edits proposal with the plugin as the review surface: diff view, Apply, Apply all, Skip, Undo. | Phase 1 of GH #255 is closed against the plugin. |
| 5. Retire the desktop app | Delete `b2-desktop` and `ui/`. Rewrite root `CLAUDE.md` and `architecture.md`. Edit ADR-0012's "two adapters" and invariants E5 and K1. | `make ci` is green without them. |

## What this does to the backlog

| Issue | Effect |
|---|---|
| #256, #257, #258 chat edits, core and eval | Unchanged. |
| #260 chat edits, CLI | Unchanged. |
| #259 chat edits, desktop diff cards | Replace with a plugin issue. Do not build it in `ui/`. |
| #255 chat edits umbrella | Keep, retarget its UI half. |
| #253 chat doesn't know the open note | Keep. Simpler in the plugin. |
| #251 embedder refresh, #244 passages over 512 tokens | Unchanged. Engine work. |
| #249 thinking setting | Keep. The setting moves to the plugin's settings tab. |
| #243 `%20` links never resolve | Keep, raise priority. Obsidian writes this form when wikilinks are off. |
| #241 doctor | Unchanged. CLI. |
| #235, #237, #238, #239, #240 index observability, Explain v2, passages view | Keep the engine and CLI halves. Each desktop surface becomes a plugin view or is dropped when it is picked up. |
| #232 in-note addresses | Keep. Becomes "open at passage" in alteration 7. |

## Open decisions

1. **Who writes to notes.** Recommended: the engine computes, Obsidian applies (alteration
   2). The alternative is to keep `b2 link` writing to disk and accept the race with an
   unsaved editor.
2. **Transport.** Recommended: `b2 serve` over stdio.
3. **Where the plugin lives.** Recommended: stay in this repo as `obsidian-plugin/`, so the
   view types and the plugin change in one commit, and add its tests to `make ci`.
4. **Chat edits before or after the port.** Recommended: after phase 3. The core work
   (#256 to #258) can proceed now because it does not depend on either UI.
5. **How far link resolution goes.** Recommended: only what my vault needs (#243, aliases).
   Shortest-path resolution waits for a second vault that needs it.
6. **When the desktop app is deleted.** Recommended: at phase 5, not before. Until then it
   is the fallback and the reference for behaviour.

## To verify before building

These come from working knowledge of the Obsidian API, not from a test in this repo.

- That `Vault.process` is atomic against an editor with unsaved changes in the same note.
- How Obsidian opens a note at a given line from a plugin, and whether it can highlight a
  range.
- Whether Obsidian's secret storage API exists in the version in use and suits the chat key.
- What `MarkdownRenderer` sanitizes, since model output is rendered through it.
- How a child process started by a plugin is cleaned up when Obsidian quits or the plugin is
  disabled, so no `b2 serve` is left running and holding the index.
