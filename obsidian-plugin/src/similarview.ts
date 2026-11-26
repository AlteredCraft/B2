// The B2 panel in Obsidian's right sidebar: the open note's typed connections and the
// similar notes it does not link yet. It paints panel.ts's rows and walks them with the
// same list, and every card action is also a command (main.ts registers them).

import {
  Component,
  FileSystemAdapter,
  ItemView,
  Keymap,
  MarkdownRenderer,
  MarkdownView,
  Menu,
  Notice,
  type PaneType,
  setIcon,
  setTooltip,
  type TFile,
  type ViewStateResult,
  type WorkspaceLeaf,
} from "obsidian";

import {
  folderOf,
  LINK_VERBS,
  runExplain,
  runLink,
  runSimilar,
  runStatus,
  type LinkVerb,
  type SimilarCard,
  type Status,
} from "./b2.ts";
import {
  CONNECTIONS_EMPTY_TEXT,
  UNGRADED_TEXT,
  UNGRADED_TOOLTIP,
  UNRESOLVED_TOOLTIP,
  cardActions,
  cardMarkdown,
  commandAvailable,
  navigate,
  panelRows,
  panelWideError,
  reselect,
  rowPath,
  settle,
  showUngraded,
  similarEmptyText,
  type CardCommand,
  type CardRow,
  type NavIntent,
  type NavKey,
  type PanelData,
  type PanelSettings,
  type Result,
  type Row,
  type Section,
} from "./panel.ts";
import { strengthBand } from "./strength.ts";

export const VIEW_TYPE = "b2-similar";

/** What the panel needs from the plugin, so it does not depend on the settings' shape. */
export interface PanelHost {
  settings(): PanelSettings;
  /** The b2 binary to run, resolved from `settings().binaryPath`. */
  binary(): string;
  showStatus(status: Result<Status>): void;
}

const NAV_KEYS: ReadonlySet<string> = new Set(["ArrowUp", "ArrowDown", "Home", "End", "ArrowLeft", "ArrowRight"]);

const VERB_ICON: Record<LinkVerb, string> = {
  references: "link",
  supports: "check",
  contradicts: "x",
};

const SECTION_LABEL: Record<Section, string> = {
  connections: "Connections",
  similar: "Similar & unlinked",
};

interface Passage {
  el: HTMLElement;
  toggle: HTMLElement;
  path: string;
  overflows: boolean;
}

function isSection(v: unknown): v is Section {
  return v === "connections" || v === "similar";
}

export class SimilarView extends ItemView {
  private request = 0;
  private file: TFile | null = null;
  private data: PanelData | null = null;
  private status: Status | null = null;
  private rows: Row[] = [];
  private selected: string | null = null;
  private collapsed = new Set<Section>();
  /** Similar cards showing their whole passage, by note path, so a refresh keeps them. */
  private expanded = new Set<string>();
  private rowEls = new Map<string, HTMLElement>();
  private passages = new Map<string, Passage>();
  /** Owns what MarkdownRenderer loads for one paint, unloaded by the next. */
  private markdown: Component | null = null;

  constructor(
    leaf: WorkspaceLeaf,
    private host: PanelHost,
  ) {
    super(leaf);
  }

  getViewType(): string {
    return VIEW_TYPE;
  }

  getDisplayText(): string {
    return "B2";
  }

  getIcon(): string {
    return "git-compare";
  }

  getState(): Record<string, unknown> {
    return { ...super.getState(), collapsed: [...this.collapsed] };
  }

  async setState(state: unknown, result: ViewStateResult): Promise<void> {
    if (typeof state === "object" && state !== null && "collapsed" in state && Array.isArray(state.collapsed)) {
      this.collapsed = new Set(state.collapsed.filter(isSection));
      if (this.data) this.paint();
    }
    await super.setState(state, result);
  }

  async onOpen(): Promise<void> {
    this.addAction("refresh-cw", "Refresh", () => void this.show(this.app.workspace.getActiveFile()));
    this.contentEl.addClass("b2-panel");
    this.registerDomEvent(this.contentEl, "keydown", (evt) => this.onKey(evt));
    await this.show(this.app.workspace.getActiveFile());
  }

  async onClose(): Promise<void> {
    this.dropMarkdown();
  }

  onResize(): void {
    for (const key of this.passages.keys()) this.measure(key);
  }

  /** Ask again about the note already shown, as after a link changes its answers. */
  refresh(): Promise<void> {
    return this.show(this.file ?? this.app.workspace.getActiveFile());
  }

  async show(file: TFile | null): Promise<void> {
    const request = ++this.request;
    const sameNote = this.data !== null && file !== null && file.path === this.file?.path;
    this.file = file;

    if (!file || file.extension !== "md") {
      this.forget();
      this.message("Open a note to see its connections and similar notes.");
      return;
    }
    const adapter = this.app.vault.adapter;
    if (!(adapter instanceof FileSystemAdapter)) {
      this.forget();
      this.message("B2 needs a vault stored on this computer.");
      return;
    }
    if (sameNote) {
      this.contentEl.addClass("is-refreshing");
    } else {
      this.forget();
      this.message("Loading…");
    }

    const bin = this.host.binary();
    const root = adapter.getBasePath();
    const [similar, connections, status] = await Promise.allSettled([
      runSimilar(bin, root, file.path, this.host.settings().similarLimit),
      runExplain(bin, root, file.path),
      runStatus(bin, root),
    ]);
    // A slower answer for a note the user has already left must not replace the current one.
    if (request !== this.request) return;
    this.contentEl.removeClass("is-refreshing");

    const statusResult = settle(status);
    this.status = statusResult.ok ? statusResult.value : null;
    this.host.showStatus(statusResult);

    const wide = panelWideError(similar);
    if (wide !== null) {
      this.forget();
      this.message(wide, true);
      return;
    }
    this.data = { similar: settle(similar), connections: settle(connections) };
    this.paint();
  }

  /** Focus the selected row, or the first card, so the keyboard can take over. */
  focusList(): void {
    if (this.rows.length === 0) return;
    const firstCard = this.rows.find((r) => r.kind !== "section");
    this.select(this.selected ?? firstCard?.key ?? this.rows[0]?.key ?? null, true);
  }

  /** Run, or with `checking` only test, a card command on the selected card. */
  runCommand(command: CardCommand, checking: boolean): boolean {
    const row = this.selectedRow();
    if (!row || row.kind === "section" || !commandAvailable(row, command)) return false;
    if (checking) return true;
    const path = rowPath(row);
    switch (command.kind) {
      case "open":
        if (path) this.openNote(path, command.newTab ? "tab" : false);
        break;
      case "link":
        if (row.kind === "similar") void this.link(row.card, command.verb);
        break;
      case "insert":
        if (path) this.insertLink(path);
        break;
      case "menu":
        void this.showMenuAtRow(row);
        break;
    }
    return true;
  }

  // --- painting -----------------------------------------------------------------------

  private forget(): void {
    this.data = null;
    this.rows = [];
    this.selected = null;
    this.expanded.clear();
  }

  private clear(): void {
    this.dropMarkdown();
    this.rowEls.clear();
    this.passages.clear();
    this.contentEl.empty();
  }

  private dropMarkdown(): void {
    if (this.markdown) this.removeChild(this.markdown);
    this.markdown = null;
  }

  private message(text: string, error = false): void {
    this.clear();
    const el = this.contentEl.createDiv({ cls: "pane-empty b2-panel-message", text });
    if (error) el.addClass("mod-error");
  }

  private paint(): void {
    if (!this.data) return;
    const hadFocus = this.contentEl.contains(this.contentEl.ownerDocument.activeElement);
    const before = this.rows;
    this.rows = panelRows(this.data, this.collapsed);
    this.selected = reselect(before, this.rows, this.selected);

    this.clear();
    this.markdown = this.addChild(new Component());
    const tree = this.contentEl.createDiv({ cls: "b2-rows", attr: { role: "tree", "aria-label": "B2" } });
    let body: HTMLElement | null = null;
    for (const row of this.rows) {
      if (row.kind === "section") body = this.paintSection(tree, row, this.data);
      else if (body) this.paintCard(body, row);
    }
    this.applySelection(hadFocus);
  }

  private paintSection(tree: HTMLElement, row: Extract<Row, { kind: "section" }>, data: PanelData): HTMLElement | null {
    const section = tree.createDiv({ cls: "b2-section" });
    const head = section.createDiv({
      cls: "tree-item-self is-clickable b2-row b2-section-head",
      attr: { role: "treeitem", "aria-level": 1, "aria-expanded": !row.collapsed },
    });
    head.toggleClass("is-collapsed", row.collapsed);
    setIcon(head.createDiv({ cls: "tree-item-icon collapse-icon" }), "right-triangle");
    head.createDiv({ cls: "tree-item-inner", text: SECTION_LABEL[row.section] });
    if (row.count !== null) {
      head.createDiv({ cls: "tree-item-flair-outer" }).createSpan({ cls: "tree-item-flair", text: String(row.count) });
    }
    this.registerRow(head, row);
    head.addEventListener("click", () => {
      this.select(row.key);
      this.setCollapsed(row.section, !row.collapsed);
    });
    if (row.collapsed) return null;

    const body = section.createDiv({ cls: "b2-section-body", attr: { role: "group" } });
    const result = row.section === "connections" ? data.connections : data.similar;
    if (!result.ok) {
      body.createDiv({ cls: "b2-section-message mod-error", text: result.message });
    } else if (row.count === 0) {
      const text = row.section === "connections" ? CONNECTIONS_EMPTY_TEXT : similarEmptyText(this.status);
      body.createDiv({ cls: "b2-section-message", text });
    } else if (
      data.similar.ok &&
      row.section === "similar" &&
      this.host.settings().showStrength &&
      showUngraded(data.similar.value)
    ) {
      const notice = body.createDiv({ cls: "b2-notice" });
      setIcon(notice.createDiv({ cls: "b2-notice-icon" }), "info");
      notice.createDiv({ text: UNGRADED_TEXT });
      setTooltip(notice, UNGRADED_TOOLTIP);
    }
    return body;
  }

  private paintCard(body: HTMLElement, row: CardRow): void {
    const el = body.createDiv({ cls: "b2-card b2-row", attr: { role: "treeitem", "aria-level": 2 } });
    const head = el.createDiv({ cls: "b2-card-head" });

    if (row.kind === "similar") {
      head.createDiv({ cls: "b2-card-title", text: row.card.title });
      const band = this.host.settings().showStrength ? strengthBand(row.card.z) : null;
      if (band) {
        const bandEl = head.createDiv({ cls: "b2-band" });
        bandEl.createSpan({ cls: "b2-band-glyph", text: band.glyph });
        bandEl.createSpan({ cls: "b2-sigma", text: band.value, attr: { "aria-hidden": "true" } });
        setTooltip(bandEl, band.title);
      }
    } else if (row.kind === "connection") {
      el.addClass("b2-edge");
      const c = row.connection;
      setIcon(head.createDiv({ cls: "b2-edge-icon" }), c.direction === "outbound" ? "arrow-right" : "arrow-left");
      head.createDiv({ cls: "b2-verb", text: c.label });
      head.createDiv({ cls: "b2-card-title", text: c.title });
    } else {
      el.addClasses(["b2-edge", "b2-unresolved"]);
      setIcon(head.createDiv({ cls: "b2-edge-icon" }), "alert-triangle");
      head.createDiv({ cls: "b2-verb", text: row.link.relation });
      head.createDiv({ cls: "b2-card-title", text: `[[${row.link.target}]]` });
      el.createDiv({ cls: "b2-card-folder", text: "unresolved" });
      setTooltip(el, UNRESOLVED_TOOLTIP);
    }

    const path = rowPath(row);
    if (path) {
      this.paintActions(head, row);
      const folder = folderOf(path);
      if (folder) el.createDiv({ cls: "b2-card-folder", text: folder });
      el.addEventListener("mouseover", (event) => {
        this.app.workspace.trigger("hover-link", {
          event,
          source: VIEW_TYPE,
          hoverParent: this,
          targetEl: el,
          linktext: path,
          sourcePath: this.file?.path ?? "",
        });
      });
    }
    if (row.kind === "similar" && this.host.settings().showExcerpt) this.paintPassage(el, row, row.card);

    this.registerRow(el, row);
    el.addEventListener("click", (evt) => {
      if (evt.target instanceof Element && evt.target.closest(".b2-control, a")) return;
      this.select(row.key);
      if (path) this.openNote(path, Keymap.isModEvent(evt));
    });
    el.addEventListener("contextmenu", (evt) => {
      const menu = this.cardMenu(row);
      if (!menu) return;
      evt.preventDefault();
      this.select(row.key);
      menu.showAtMouseEvent(evt);
    });
  }

  private paintActions(head: HTMLElement, row: CardRow): void {
    const can = cardActions(row);
    const path = rowPath(row);
    const actions = head.createDiv({ cls: "b2-card-actions" });
    const button = (icon: string, label: string, onClick: (evt: MouseEvent) => void) => {
      const b = actions.createDiv({ cls: "clickable-icon b2-control", attr: { "aria-label": label } });
      setIcon(b, icon);
      b.addEventListener("click", (evt) => {
        this.select(row.key);
        onClick(evt);
      });
    };
    if (can.link && row.kind === "similar") {
      button("link", "Link as…", (evt) => this.verbMenu(row.card).showAtMouseEvent(evt));
    }
    if (can.insert && path) button("text-cursor-input", "Insert link at cursor", () => this.insertLink(path));
    button("more-horizontal", "More", (evt) => this.cardMenu(row)?.showAtMouseEvent(evt));
  }

  private paintPassage(el: HTMLElement, row: CardRow, card: SimilarCard): void {
    const markdown = cardMarkdown(card);
    if (!markdown || !this.markdown) return;
    const passage = el.createDiv({ cls: "b2-passage markdown-rendered" });
    passage.toggleClass("is-clamped", !this.expanded.has(card.path));
    const toggle = el.createDiv({ cls: "b2-passage-toggle b2-control" });
    toggle.hide();
    toggle.addEventListener("click", () => {
      this.select(row.key);
      this.togglePassage(row.key);
    });
    passage.addEventListener("click", (evt) => this.onPassageClick(evt, card.path));
    this.passages.set(row.key, { el: passage, toggle, path: card.path, overflows: false });
    void MarkdownRenderer.render(this.app, markdown, passage, card.path, this.markdown).then(() => this.measure(row.key));
  }

  /** The show more / show less line appears only when the clamp actually hides text. */
  private measure(key: string): void {
    const p = this.passages.get(key);
    if (!p) return;
    const expanded = this.expanded.has(p.path);
    // Unmeasurable while the sidebar is hidden (both heights 0); onResize measures again.
    p.overflows = expanded || p.el.scrollHeight > p.el.clientHeight + 1;
    p.toggle.toggle(p.overflows);
    p.toggle.setText(expanded ? "Show less" : "Show more");
  }

  private togglePassage(key: string): void {
    const p = this.passages.get(key);
    if (!p || !p.overflows) return;
    if (this.expanded.has(p.path)) this.expanded.delete(p.path);
    else this.expanded.add(p.path);
    p.el.toggleClass("is-clamped", !this.expanded.has(p.path));
    this.measure(key);
  }

  private onPassageClick(evt: MouseEvent, sourcePath: string): void {
    const a = evt.target instanceof Element ? evt.target.closest("a") : null;
    if (!a || a.hasClass("external-link")) return;
    evt.preventDefault();
    const href = a.getAttr("data-href") ?? a.getAttr("href");
    if (a.hasClass("internal-link") && href) {
      void this.app.workspace.openLinkText(href, sourcePath, Keymap.isModEvent(evt));
    }
  }

  // --- selection and keys -------------------------------------------------------------

  private registerRow(el: HTMLElement, row: Row): void {
    el.tabIndex = -1;
    el.addEventListener("focus", () => this.select(row.key));
    this.rowEls.set(row.key, el);
  }

  private selectedRow(): Row | null {
    return this.rows.find((r) => r.key === this.selected) ?? null;
  }

  private select(key: string | null, focus = false): void {
    this.selected = key;
    this.applySelection(focus);
  }

  /** The selected row is the list's one Tab stop, and stays marked when focus leaves, so a
   *  command run from the palette visibly acts on it. */
  private applySelection(focus: boolean): void {
    const stop = this.selected ?? this.rows[0]?.key ?? null;
    for (const [key, el] of this.rowEls) {
      el.toggleClass("is-selected", key === this.selected);
      el.setAttr("aria-selected", key === this.selected);
      el.tabIndex = key === stop ? 0 : -1;
    }
    if (!focus || stop === null) return;
    const el = this.rowEls.get(stop);
    if (!el) return;
    el.focus();
    el.scrollIntoView({ block: "nearest" });
  }

  private onKey(evt: KeyboardEvent): void {
    if (!(evt.target instanceof Element) || !evt.target.closest(".b2-row")) return;
    const row = this.selectedRow();
    const plain = !evt.altKey && !evt.ctrlKey && !evt.metaKey && !evt.shiftKey;

    if (NAV_KEYS.has(evt.key) && plain) {
      evt.preventDefault();
      const expanded = row?.kind === "similar" && this.expanded.has(row.card.path);
      this.apply(navigate(this.rows, this.selected, evt.key as NavKey, expanded));
      return;
    }
    if (!row) return;
    if (evt.key === "Enter" || evt.key === " ") {
      evt.preventDefault();
      const path = rowPath(row);
      if (row.kind === "section") this.setCollapsed(row.section, !row.collapsed);
      else if (evt.key === "Enter" && path) this.openNote(path, Keymap.isModEvent(evt));
      else if (evt.key === " ") this.togglePassage(row.key);
      return;
    }
    if ((evt.key === "ContextMenu" || (evt.key === "F10" && evt.shiftKey)) && row.kind !== "section") {
      evt.preventDefault();
      void this.showMenuAtRow(row);
    }
  }

  private apply(intent: NavIntent | null): void {
    if (!intent) return;
    switch (intent.kind) {
      case "select":
        this.select(intent.key, true);
        break;
      case "fold":
        this.setCollapsed(intent.section, true);
        break;
      case "unfold":
        this.setCollapsed(intent.section, false);
        break;
      case "expand-passage":
      case "collapse-passage":
        if (this.selected) this.togglePassage(this.selected);
        break;
    }
  }

  private setCollapsed(section: Section, collapsed: boolean): void {
    if (collapsed) this.collapsed.add(section);
    else this.collapsed.delete(section);
    this.app.workspace.requestSaveLayout();
    this.paint();
  }

  // --- actions ------------------------------------------------------------------------

  private openNote(path: string, newLeaf: PaneType | boolean): void {
    void this.app.workspace.openLinkText(path, this.file?.path ?? "", newLeaf);
  }

  private verbMenu(card: SimilarCard): Menu {
    const menu = new Menu();
    this.addLinkItems(menu, card);
    return menu;
  }

  private addLinkItems(menu: Menu, card: SimilarCard): void {
    for (const verb of LINK_VERBS) {
      menu.addItem((item) =>
        item
          .setTitle(`Link as ${verb}`)
          .setIcon(VERB_ICON[verb])
          .onClick(() => void this.link(card, verb)),
      );
    }
  }

  private cardMenu(row: CardRow): Menu | null {
    const can = cardActions(row);
    const path = rowPath(row);
    if (!path) return null;
    const menu = new Menu();
    if (can.open) {
      menu.addItem((item) => item.setTitle("Open").setIcon("file").onClick(() => this.openNote(path, false)));
      menu.addItem((item) => item.setTitle("Open in new tab").setIcon("file-plus").onClick(() => this.openNote(path, "tab")));
    }
    if (can.link && row.kind === "similar") {
      menu.addSeparator();
      this.addLinkItems(menu, row.card);
    }
    if (can.insert) {
      menu.addSeparator();
      menu.addItem((item) =>
        item
          .setTitle("Insert link at cursor")
          .setIcon("text-cursor-input")
          .onClick(() => this.insertLink(path)),
      );
    }
    const passage = this.passages.get(row.key);
    if (passage?.overflows) {
      const expanded = this.expanded.has(passage.path);
      menu.addItem((item) =>
        item
          .setTitle(expanded ? "Show less of the passage" : "Show the whole passage")
          .setIcon(expanded ? "chevrons-down-up" : "chevrons-up-down")
          .onClick(() => this.togglePassage(row.key)),
      );
    }
    return menu;
  }

  private async showMenuAtRow(row: CardRow): Promise<void> {
    const menu = this.cardMenu(row);
    if (!menu) return;
    await this.app.workspace.revealLeaf(this.leaf);
    const el = this.rowEls.get(row.key);
    if (!el) return;
    el.scrollIntoView({ block: "nearest" });
    const rect = el.getBoundingClientRect();
    menu.showAtPosition({ x: rect.left, y: rect.bottom });
  }

  /** `b2 link` writes the source note on disk, outside Obsidian's editor (ADR-0024). */
  private async link(card: SimilarCard, verb: LinkVerb): Promise<void> {
    const file = this.file;
    const adapter = this.app.vault.adapter;
    if (!file || !(adapter instanceof FileSystemAdapter)) return;
    try {
      const report = await runLink(this.host.binary(), adapter.getBasePath(), file.path, card.path, verb);
      const pair = `${file.basename} ${verb} ${card.title}`;
      new Notice(report.created ? `Linked: ${pair}.` : `Already linked: ${pair}. Nothing changed.`);
    } catch (e) {
      new Notice(e instanceof Error ? e.message : "B2 could not write the link.");
    }
    if (this.file?.path === file.path) await this.refresh();
  }

  /** Into the editor last used, with Obsidian's own link format (wikilink or Markdown,
   *  shortest or absolute path), so the inserted link matches the vault's setting. */
  private insertLink(path: string): void {
    const target = this.app.vault.getFileByPath(path);
    if (!target) {
      new Notice(`${path} is not in this vault.`);
      return;
    }
    const view = this.app.workspace.getMostRecentLeaf()?.view;
    if (!(view instanceof MarkdownView) || !view.file) {
      new Notice("Open a note in an editor to insert a link.");
      return;
    }
    if (view.getMode() === "preview") {
      new Notice("Switch the note to editing view to insert a link.");
      return;
    }
    view.editor.replaceSelection(this.app.fileManager.generateMarkdownLink(target, view.file.path));
  }
}
