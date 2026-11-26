import { existsSync } from "node:fs";
import { homedir } from "node:os";

import {
  type App,
  FileSystemAdapter,
  ItemView,
  Keymap,
  MarkdownRenderer,
  Plugin,
  PluginSettingTab,
  Setting,
  type TFile,
  type WorkspaceLeaf,
} from "obsidian";

import {
  binaryCandidates,
  excerptMarkdown,
  folderOf,
  resolveBinary,
  runSimilar,
  type SimilarCard,
} from "./b2.ts";

const VIEW_TYPE = "b2-similar";

interface Settings {
  binaryPath: string;
  limit: number;
}

const DEFAULTS: Settings = { binaryPath: "", limit: 10 };

export default class B2SimilarPlugin extends Plugin {
  settings: Settings = DEFAULTS;

  async onload(): Promise<void> {
    this.settings = { ...DEFAULTS, ...(await this.loadData()) };

    this.registerView(VIEW_TYPE, (leaf) => new SimilarView(leaf, this));
    this.addSettingTab(new SettingsTab(this.app, this));
    this.addRibbonIcon("git-compare", "B2: similar notes", () => void this.reveal());
    this.addCommand({
      id: "open",
      name: "Show similar notes",
      callback: () => void this.reveal(),
    });

    this.registerEvent(this.app.workspace.on("file-open", (file) => this.refresh(file)));
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
    this.refresh(this.app.workspace.getActiveFile());
  }

  refresh(file: TFile | null): void {
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) {
      if (leaf.view instanceof SimilarView) void leaf.view.show(file);
    }
  }

  private async reveal(): Promise<void> {
    const { workspace } = this.app;
    let leaf = workspace.getLeavesOfType(VIEW_TYPE)[0];
    if (!leaf) {
      const right = workspace.getRightLeaf(false);
      if (!right) return;
      leaf = right;
      await leaf.setViewState({ type: VIEW_TYPE, active: true });
    }
    await workspace.revealLeaf(leaf);
  }
}

class SimilarView extends ItemView {
  private request = 0;

  constructor(
    leaf: WorkspaceLeaf,
    private plugin: B2SimilarPlugin,
  ) {
    super(leaf);
  }

  getViewType(): string {
    return VIEW_TYPE;
  }

  getDisplayText(): string {
    return "Similar notes";
  }

  getIcon(): string {
    return "git-compare";
  }

  async onOpen(): Promise<void> {
    await this.show(this.app.workspace.getActiveFile());
  }

  async show(file: TFile | null): Promise<void> {
    const request = ++this.request;
    const root = this.contentEl;
    root.empty();
    root.addClass("b2-similar");

    if (!file || file.extension !== "md") {
      root.createDiv({ cls: "b2-similar-note", text: "Open a note to see similar notes." });
      return;
    }
    const adapter = this.app.vault.adapter;
    if (!(adapter instanceof FileSystemAdapter)) {
      root.createDiv({ cls: "b2-similar-note", text: "B2 needs a vault stored on this computer." });
      return;
    }

    root.createDiv({ cls: "b2-similar-heading", text: `Similar to ${file.basename}` });
    const status = root.createDiv({ cls: "b2-similar-note", text: "Looking…" });

    const { binaryPath, limit } = this.plugin.settings;
    const bin = resolveBinary(binaryCandidates(binaryPath, homedir()), existsSync);
    let cards: SimilarCard[];
    try {
      cards = await runSimilar(bin, adapter.getBasePath(), file.path, limit);
    } catch (e) {
      if (request === this.request) {
        status.setText(e instanceof Error ? e.message : "B2 could not list similar notes.");
        status.addClass("b2-similar-error");
      }
      return;
    }
    // A slower answer for a note the user has already left must not replace the current list.
    if (request !== this.request) return;

    if (cards.length === 0) {
      status.setText("No similar notes that are not already linked.");
      return;
    }
    status.remove();
    for (const card of cards) this.renderCard(root, card, file.path);
  }

  private renderCard(root: HTMLElement, card: SimilarCard, sourcePath: string): void {
    const el = root.createDiv({ cls: "b2-similar-card" });
    el.createDiv({ cls: "b2-similar-title", text: card.title });
    const folder = folderOf(card.path);
    if (folder) el.createDiv({ cls: "b2-similar-folder", text: folder });
    if (card.evidence) {
      const evidence = el.createDiv({ cls: "b2-similar-evidence" });
      void MarkdownRenderer.render(this.app, excerptMarkdown(card.evidence), evidence, card.path, this);
    }

    el.addEventListener("click", (event) => {
      void this.app.workspace.openLinkText(card.path, sourcePath, Keymap.isModEvent(event));
    });
    el.addEventListener("mouseover", (event) => {
      this.app.workspace.trigger("hover-link", {
        event,
        source: VIEW_TYPE,
        hoverParent: this,
        targetEl: el,
        linktext: card.path,
        sourcePath,
      });
    });
  }
}

class SettingsTab extends PluginSettingTab {
  constructor(
    app: App,
    private plugin: B2SimilarPlugin,
  ) {
    super(app, plugin);
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    new Setting(containerEl)
      .setName("Path to the b2 command")
      .setDesc("Leave empty to look in ~/bin, ~/.cargo/bin, and the Homebrew folders.")
      .addText((text) =>
        text.setValue(this.plugin.settings.binaryPath).onChange(async (value) => {
          this.plugin.settings.binaryPath = value;
          await this.plugin.saveSettings();
        }),
      );

    new Setting(containerEl)
      .setName("How many similar notes to show")
      .addSlider((slider) =>
        slider
          .setLimits(1, 30, 1)
          .setValue(this.plugin.settings.limit)
          .setDynamicTooltip()
          .onChange(async (value) => {
            this.plugin.settings.limit = value;
            await this.plugin.saveSettings();
          }),
      );
  }
}
