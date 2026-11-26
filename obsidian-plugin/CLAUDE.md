# CLAUDE.md: `obsidian-plugin/`

Rules for the Obsidian plugin. They add to the [root CLAUDE.md](../CLAUDE.md); everything
there still applies. The plan this plugin follows, with its phases and open decisions, is
[docs/proposals/2026-11-26-obsidian-plugin-port.md](../docs/proposals/2026-11-26-obsidian-plugin-port.md).
Read its "Status" section first.

## What the plugin is

The third dumb adapter over the engine (E3), after `b2-cli` and `b2-desktop`. Obsidian is the
editor, the file tree and the keyboard. The plugin adds what Obsidian lacks: the related
notes I have not linked, typed links, and later search and cited chat. It is desktop only,
because it runs the local `b2` binary.

## The one rule: hold no engine logic

Every action is: build one `b2 ... --json` call, run it, render the result. A rule about
what "linked" or "similar" means belongs in `b2-core`, behind the `Vault` façade.

- Today each call spawns `b2` (`runB2` in `src/b2.ts`). That is fast for calls that load no
  model (`similar`, `explain`, `status`: about 12 ms) and slow for ones that do (`search`,
  `link`, `reindex`: seconds). `b2 serve` exists for that and is not wired in yet.
- Parse every response defensively (`parseSimilar`, `parseExplain`, `parseStatus`). The
  plugin must keep working against an older `b2` that lacks a newer field: `passage` falls
  back to `evidence`.
- Errors shown to people come from `classifyFailure`: generic, actionable, no stack.

## Layout

| File | Role |
|---|---|
| `src/main.ts` | Wiring only: view, settings tab, ribbon, commands, status bar. |
| `src/similarview.ts` | The panel (`ItemView`): paints rows, handles mouse and keys. |
| `src/panel.ts` | The panel's pure model: rows, keyboard walk, command table, wording. |
| `src/settings.ts` | The settings tab. |
| `src/settingsdata.ts` | The `Settings` type, defaults, load and validation. Pure. |
| `src/b2.ts` | Every read call to `b2`, its argument lists and parsers. Pure. |
| `src/b2index.ts` | Version check, reindex runner, cancel. Pure. |
| `src/strength.ts` | The strength band, copied from `ui/src/strength.ts`. |

Pure means no `obsidian` import, so the module runs under node's test runner. Put logic
there and keep the two Obsidian-facing files thin: nothing can test them outside Obsidian.

## Build, test, try

```bash
make plugin-build   # tsc --noEmit, then esbuild to obsidian-plugin/main.js
make test-plugin    # builds this checkout's b2, runs the suite against it (fake embedder)
```

- The suite calls the real `b2`. Without `B2_BIN` it uses whatever `b2` is on PATH, which may
  be an older build with a different output shape. `make test-plugin` sets it.
- `make ci` does not run the plugin suite yet. Run `make test-plugin` yourself.
- My vault loads the plugin through a symlink:
  `<vault>/.obsidian/plugins/b2-similar -> obsidian-plugin/`. So a build here is live after a
  plugin reload. `data.json` (my saved settings) lands in this folder and is git-ignored.

### Verify in the running Obsidian, not by reading the code

The `obsidian` command-line tool drives the open app. Use it after every change to the two
Obsidian-facing files:

```bash
obsidian plugin:reload id=b2-similar
obsidian dev:screenshot path=/tmp/panel.png        # then look at the image
obsidian dev:debug on && obsidian dev:console level=error
obsidian eval code="app.workspace.getLeavesOfType('b2-similar').length"
```

`eval` can click the ribbon button, detach the panel, open Settings, and return the stack of
an error Obsidian swallowed. Test a fresh open (detach the leaf first), not only a refresh.

## Traps that have already bitten

- **A method name can shadow an Obsidian internal.** `ItemView` has undocumented methods
  (`open`, `close`, `load`, `handleDrop`, `onPaneMenu`, and more) that are not in
  `obsidian.d.ts`, so `tsc` cannot warn. The panel once had a private `open(path)`; Obsidian
  called it when opening the view and showed "o.startsWith is not a function". Give methods
  specific names (`openNote`), and check a new one against the live prototype chain with
  `obsidian eval` if in doubt.
- **Obsidian is a GUI app and does not inherit the shell's PATH.** `b2` is found by
  absolute path (`binaryCandidates`), or by the path in settings.
- **B2 serves `evidence` as one flattened line.** Block Markdown in it cannot be honoured, so
  `excerptMarkdown` strips heading, quote and fence markers before rendering. Prefer the raw
  `passage` field when the binary serves it.
- **`b2 link` writes the note from outside Obsidian.** A note open with unsaved edits can
  lose one side. Routing writes through Obsidian (`Vault.process`) is open decision 1 in the
  proposal; do not paper over it in the plugin.

## Every action is also a command

No action is reachable only by mouse (K1). Each card action is in `CARD_COMMANDS`
(`src/panel.ts`), which `main.ts` registers as Obsidian commands acting on the selected
card. A new card button or menu item needs its entry there too. Obsidian's hotkey settings
do the binding, so the plugin ships no default hotkeys.

## Settings

A control does something real, or is drawn disabled with the phase that will bring it. Never
ship a control that silently does nothing. Limits are clamped with the range shown, and a
saved value that had to be corrected says so beside the setting.

## Rendering is still a trust boundary

Note text and, later, model output are untrusted. They reach the DOM only through
`MarkdownRenderer.render` or as text (`setText`, `createDiv({ text })`). Never assign
`innerHTML`. Embeds in a passage are turned into plain links (`unembed`) so a card never
loads an image or a whole note.
