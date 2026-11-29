# Roadmap

What the Obsidian plugin still has to gain before it covers everything B2 does, and in what
order. The decision to make the plugin the only interface is ADR-0024 in
[decisions.md](decisions.md). How the plugin is built is in
[architecture.md](architecture.md).

This page is a plan, so it is the one doc that describes what is not built yet. When a step
ships, delete it here and describe the behaviour in its real home. When a step turns into
more than a line of work, give it a GitHub issue and link it.

## Where things stand

| Piece | State |
|---|---|
| The B2 panel: Connections, Similar with strength dots, Link as…, Insert link, card menu, keyboard walk, commands, status bar | Built, used daily. |
| Settings tab: the `b2` path with a check, Similar options, index status with Reindex and Cancel | Built. Search, Chat, Exclusions and Embedding model are drawn disabled. |
| `b2 serve` (JSON lines over stdio, model loaded once): `status`, `similar`, `similar_explain`, `search`, `neighbors`, `explain`, `link`, `reindex` with progress | Built and tested in `b2-cli`. The plugin does not use it yet. No `ask` or `why`. |
| Search, Explain, chat, Why? in the plugin | Not built. The CLI has all four. |
| Auto-indexing from Obsidian's file events | Not built. |

## Next, in order

1. **Point the plugin at `b2 serve`.** Replace the spawn per call (`runB2` in
   `obsidian-plugin/src/b2.ts`) with one child process per vault. Start it on load, stop it
   on unload, and verify nothing is left running after Obsidian quits.
2. **Auto-indexing.** Forward create, modify, rename and delete to `serve`: project after
   300 ms of quiet, embed after 2 s, queue changes that arrive mid-run. One incremental
   reindex on vault open, to catch edits made while Obsidian was closed.
3. **Notes are written through Obsidian** (open decision 1). The engine computes the new
   text, a façade operation that returns the spliced note without writing it, and the plugin
   applies it with Obsidian's `Vault.process`. Then move Link as… off the external `b2 link`
   write. Obsidian's `processFrontMatter` is not a substitute: it re-serializes the whole
   YAML block, which breaks W5.
4. **Exclusions.** In the first hour of use, the top suggestions were daily notes, archived
   TODO lists and `CLAUDE`/`AGENTS` files. Discovery needs a configurable exclusion list.
   File the `observed` issue and add an eval check before any ranking change.

## Phases

Each phase ends in something used daily.

| Phase | Scope | Done when |
|---|---|---|
| 1. Discovery I can live in | Steps 1 to 4 above. | A week passes without reaching for the terminal to find a connection. |
| 2. Search and explanation (GH #264) | A search modal with the `vouched` verdict ("no evidence in this vault"). An Explain view over `similar --explain`. Open a note at the cited passage (GH #232). | Search in Obsidian replaces `b2 search` for daily use. |
| 3. Chat (GH #264) | A chat panel: streaming, citations that open the note at the passage, Why?, the open note as context (GH #253), the thinking setting (GH #249). `ask` and `why` under `serve`. | Chat in Obsidian replaces `b2 chat`. |
| 4. Chat edits | The chat-edits design (GH #255) with the plugin as the review surface: diff view, Apply, Apply all, Skip, Undo. | Phase 1 of GH #255 is closed against the plugin. |

## Engine and CLI work the plugin depends on

- **Link resolution where my vault needs it.** Markdown links with `%20` never resolve
  (GH #243), and Obsidian writes that form when wikilinks are off. Links written against an
  `aliases:` entry dangle. Obsidian's default "shortest path" links (`[[note]]` meaning any
  note of that name) wait for a vault that needs them.
- **Renames as re-keys.** If the plugin forwards Obsidian's rename event, the engine can
  re-key the note's rows as `b2 mv` does. Without it the result is still correct, because
  vectors are keyed by content, but the note is projected again from scratch.
- **Report the embedding model an index was built with.** No command does, so that settings
  row is disabled.
- **Where the chat API key lives.** Obsidian has a secret storage API (`app.secretStorage`,
  since 1.11.4). The alternative is the macOS Keychain behind `b2 serve`.
  `B2_LLM_API_KEY` still overrides either.

`b2-llm`'s setup probe (`probe_setup`) and `b2-embed`'s model picker (`model_choices`,
`set_model`) have no caller today. They are kept for the Chat and Embedding model settings
in phase 3. If those settings are dropped, delete them.

## Known gaps

- `b2 link` opens the vault with the real embedding model, so the first link in a session is
  slow. `serve` fixes the repeat cost, not the first one.
- `b2 status` creates `.b2/` in a vault that was never indexed, and creates the folder
  itself when given a path that does not exist. The settings page triggers the first by
  opening.
- `b2 reindex --cancel` sent just after a `serve` reindex releases its lock could reach an
  idle `serve` and end it. Untested.
- Obsidian 1.13 deprecates `PluginSettingTab.display()` for a declarative form that makes
  settings searchable. The tab uses `display()` for now.
- The panel has never been checked in a dark theme or a narrow sidebar.
- The plugin's id is still `b2-similar`, from the spike. Renaming it means renaming the
  folder in the vault and enabling it again.

## Open decisions

1. **Who writes to notes.** Recommended: the engine computes, Obsidian applies (step 3). The
   alternative is to keep `b2 link` writing to disk and accept the race with an unsaved
   editor.
2. **Chat edits before or after chat.** Recommended: after phase 3. The core work (GH #256
   to #258) does not depend on the interface and can proceed now.
3. **How far link resolution goes.** Recommended: only what my vault needs (GH #243,
   aliases).

## To verify before building

These come from working knowledge of the Obsidian API, not from a test in this repo.

- That `Vault.process` is atomic against an editor with unsaved changes in the same note.
- How Obsidian opens a note at a given line from a plugin, and whether it can highlight a
  range.
- What `MarkdownRenderer` sanitizes, since model output will be rendered through it.
- How a child process started by a plugin is cleaned up when Obsidian quits or the plugin is
  disabled, so no `b2 serve` is left running and holding the index.

## Worth recovering from the desktop app

The app is gone from the tree and kept at the tag `desktop-final`. These modules hold logic
the plugin will need. Read them with `git show desktop-final:<path>`.

| Path at the tag | Holds | Needed for |
|---|---|---|
| `ui/src/reconcile.ts` | The debounce and queue sequencing for indexing after edits, as pure logic. | Step 2. |
| `ui/src/explain.ts` | The wording of the Explain view. | Phase 2. |
| `ui/src/chat.ts` | Chat state, streaming and citation handling, as pure logic. | Phase 3. |
| `crates/b2-desktop/src/keychain.rs` | The macOS Keychain store for the chat key. | Phase 3, if the key stays out of Obsidian. |
