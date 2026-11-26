import { existsSync } from "node:fs";
import { homedir } from "node:os";

import { type App, Plugin, PluginSettingTab, Setting, type TFile, FileSystemAdapter, setTooltip } from "obsidian";

import { binaryCandidates, resolveBinary, runStatus, type Status } from "./b2.ts";
import { CARD_COMMANDS, panelSettings, settle, statusLine, type Result } from "./panel.ts";
import { type PanelHost, SimilarView, VIEW_TYPE } from "./similarview.ts";

interface Settings {
  binaryPath: string;
  limit: number;
}

const DEFAULTS: Settings = { binaryPath: "", limit: 10 };

export default class B2SimilarPlugin extends Plugin {
  settings: Settings = DEFAULTS;
  private statusEl: HTMLElement | null = null;
  private statusRequest = 0;

  private host: PanelHost = {
    settings: () => panelSettings(this.settings),
    binary: () => resolveBinary(binaryCandidates(panelSettings(this.settings).binaryPath, homedir()), existsSync),
    showStatus: (status) => {
      ++this.statusRequest;
      this.paintStatus(status);
    },
  };

  async onload(): Promise<void> {
    this.settings = { ...DEFAULTS, ...(await this.loadData()) };

    this.registerView(VIEW_TYPE, (leaf) => new SimilarView(leaf, this.host));
    this.registerHoverLinkSource(VIEW_TYPE, { display: "B2", defaultMod: true });
    this.addSettingTab(new SettingsTab(this.app, this));
    this.addRibbonIcon("git-compare", "B2: similar notes", () => void this.reveal());
    this.addCommand({
      id: "open",
      name: "Show similar notes",
      callback: () => void this.reveal(),
    });
    this.addCommand({ id: "focus-panel", name: "Focus the B2 panel", callback: () => void this.focusPanel() });
    this.addCommand({
      id: "refresh-panel",
      name: "Refresh the B2 panel",
      callback: () => this.refresh(this.app.workspace.getActiveFile()),
    });
    for (const { id, name, command } of CARD_COMMANDS) {
      this.addCommand({ id, name, checkCallback: (checking) => this.panel()?.runCommand(command, checking) ?? false });
    }

    const statusEl = this.addStatusBarItem();
    statusEl.addClass("mod-clickable", "b2-status");
    statusEl.addEventListener("click", () => void this.reveal());
    this.statusEl = statusEl;
    this.app.workspace.onLayoutReady(() => void this.refreshStatus());

    this.registerEvent(
      this.app.workspace.on("file-open", (file) => {
        if (this.host.settings().followActiveNote) this.refresh(file);
      }),
    );
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
    this.refresh(this.app.workspace.getActiveFile());
  }

  /** Refresh every open panel, which refreshes the status bar too; with none open, just it. */
  refresh(file: TFile | null): void {
    const views = this.app.workspace
      .getLeavesOfType(VIEW_TYPE)
      .map((leaf) => leaf.view)
      .filter((view) => view instanceof SimilarView);
    if (views.length === 0) void this.refreshStatus();
    for (const view of views) void view.show(file);
  }

  private panel(): SimilarView | null {
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) {
      if (leaf.view instanceof SimilarView) return leaf.view;
    }
    return null;
  }

  private async refreshStatus(): Promise<void> {
    const adapter = this.app.vault.adapter;
    if (!(adapter instanceof FileSystemAdapter)) return;
    const request = ++this.statusRequest;
    const [status] = await Promise.allSettled([runStatus(this.host.binary(), adapter.getBasePath())]);
    if (request === this.statusRequest) this.paintStatus(settle(status));
  }

  private paintStatus(status: Result<Status>): void {
    const el = this.statusEl;
    if (!el) return;
    const line = status.ok
      ? statusLine(status.value)
      : { text: "B2 unavailable", tooltip: `${status.message} Click to open the B2 panel.` };
    el.setText(line.text);
    setTooltip(el, line.tooltip, { placement: "top" });
  }

  private async reveal(): Promise<SimilarView | null> {
    const { workspace } = this.app;
    let leaf = workspace.getLeavesOfType(VIEW_TYPE)[0];
    if (!leaf) {
      const right = workspace.getRightLeaf(false);
      if (!right) return null;
      leaf = right;
      await leaf.setViewState({ type: VIEW_TYPE, active: true });
    }
    await workspace.revealLeaf(leaf);
    return leaf.view instanceof SimilarView ? leaf.view : null;
  }

  private async focusPanel(): Promise<void> {
    const view = await this.reveal();
    if (!view) return;
    this.app.workspace.setActiveLeaf(view.leaf, { focus: true });
    view.focusList();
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
