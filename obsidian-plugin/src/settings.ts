// The plugin's settings tab. Live sections run the `b2` CLI; sections the port has not reached
// yet are drawn disabled with the phase that brings them, and save nothing.

import { existsSync } from "node:fs";
import { homedir } from "node:os";

import { type App, type ButtonComponent, FileSystemAdapter, type Plugin, PluginSettingTab, Setting } from "obsidian";

import { binaryCandidates, resolveBinary } from "./b2.ts";
import {
  type IndexStatus,
  type ReindexRunner,
  cancelReindex,
  checkBinary,
  describeStatus,
  runStatus,
} from "./b2index.ts";
import {
  DEFAULTS,
  type Notices,
  SIMILAR_LIMIT,
  type Settings,
  binaryPathDesc,
  rangeText,
} from "./settingsdata.ts";

export { DEFAULTS, loadSettings, type Notices, type Settings } from "./settingsdata.ts";

export type SettingsHost = Plugin & {
  settings: Settings;
  /** What `loadSettings` reported about the saved data; cleared per key on change. */
  settingNotices: Notices;
  reindex: ReindexRunner;
  saveSettings(): Promise<void>;
};

/** The binary the plugin runs: the configured path, else the first usual folder that has it. */
export function b2Binary(configured: string): string {
  return resolveBinary(binaryCandidates(configured, homedir()), existsSync);
}

const STATUS_POLL_MS = 2_000;

export class B2SettingTab extends PluginSettingTab {
  private unsubscribe: (() => void) | null = null;
  private pollTimer: number | null = null;
  // Bumped on every display and hide, so a status answer for a closed page is dropped.
  private generation = 0;
  private status: IndexStatus | null = null;

  constructor(
    app: App,
    private plugin: SettingsHost,
  ) {
    super(app, plugin);
  }

  display(): void {
    this.teardown();
    const { containerEl } = this;
    containerEl.empty();
    this.commandSection(containerEl);
    this.similarSection(containerEl);
    this.indexSection(containerEl);
    this.embeddingSection(containerEl);
    this.exclusionsSection(containerEl);
    this.searchSection(containerEl);
    this.chatSection(containerEl);
  }

  hide(): void {
    this.teardown();
    super.hide();
  }

  private teardown(): void {
    this.generation++;
    this.unsubscribe?.();
    this.unsubscribe = null;
    if (this.pollTimer !== null) window.clearTimeout(this.pollTimer);
    this.pollTimer = null;
  }

  private async save<K extends keyof Settings>(key: K, value: Settings[K]): Promise<void> {
    this.plugin.settings[key] = value;
    delete this.plugin.settingNotices[key];
    await this.plugin.saveSettings();
  }

  /** A description, plus the load notice for `key` when the saved value was not usable. */
  private describe(setting: Setting, text: string, key?: keyof Settings): void {
    const notice = key ? this.plugin.settingNotices[key] : undefined;
    setting.setDesc(
      createFragment((frag) => {
        frag.createDiv({ text });
        if (notice) frag.createDiv({ cls: "b2-settings-notice", text: notice });
      }),
    );
  }

  private vaultRoot(): string | null {
    const adapter = this.app.vault.adapter;
    return adapter instanceof FileSystemAdapter ? adapter.getBasePath() : null;
  }

  private bin(): string {
    return b2Binary(this.plugin.settings.binaryPath);
  }

  // --- B2 command --------------------------------------------------------------------

  private commandSection(el: HTMLElement): void {
    new Setting(el).setName("B2 command").setHeading();

    const pathRow = new Setting(el).setName("Path to the b2 command");
    const describePath = (): void => {
      const detected = binaryCandidates("", homedir()).find(existsSync) ?? null;
      this.describe(pathRow, binaryPathDesc(this.plugin.settings.binaryPath, detected), "binaryPath");
    };
    describePath();
    pathRow.addText((text) =>
      text
        .setPlaceholder("Found automatically")
        .setValue(this.plugin.settings.binaryPath)
        .onChange(async (value) => {
          await this.save("binaryPath", value);
          describePath();
          checkRow.setDesc(CHECK_DESC);
        }),
    );

    const checkRow = new Setting(el).setName("Check the command").setDesc(CHECK_DESC);
    checkRow.addButton((button) =>
      button.setButtonText("Check").onClick(async () => {
        const bin = this.bin();
        button.setDisabled(true);
        showLine(checkRow, "Checking…");
        try {
          showLine(checkRow, `Found ${await checkBinary(bin)} (${bin}).`);
        } catch (e) {
          showLine(checkRow, errorText(e, "The b2 command could not be started."), true);
        } finally {
          button.setDisabled(false);
        }
      }),
    );
  }

  // --- Similar notes -----------------------------------------------------------------

  private similarSection(el: HTMLElement): void {
    new Setting(el).setName("Similar notes").setHeading();
    const s = this.plugin.settings;

    const limitRow = new Setting(el).setName("Notes to show");
    this.describe(limitRow, rangeText(SIMILAR_LIMIT, DEFAULTS.similarLimit), "similarLimit");
    limitRow.addSlider((slider) =>
      slider
        .setLimits(SIMILAR_LIMIT.min, SIMILAR_LIMIT.max, 1)
        .setValue(s.similarLimit)
        .setDynamicTooltip()
        .onChange(async (value) => {
          await this.save("similarLimit", value);
          this.describe(limitRow, rangeText(SIMILAR_LIMIT, DEFAULTS.similarLimit), "similarLimit");
        }),
    );

    this.toggle(
      el,
      "followActiveNote",
      "Follow the open note",
      "Update the list whenever you open another note. When off, the list changes only when you refresh it.",
    );
    this.toggle(el, "showExcerpt", "Show the matching passage", "Show the passage that matched under each note's title.");
    this.toggle(
      el,
      "showStrength",
      "Show match strength",
      "Mark each note as a strong, clear or near match, compared with the open note's other suggestions.",
    );
  }

  private toggle(
    el: HTMLElement,
    key: "followActiveNote" | "showExcerpt" | "showStrength",
    name: string,
    desc: string,
  ): void {
    const row = new Setting(el).setName(name);
    const text = `${desc} Default ${DEFAULTS[key] ? "on" : "off"}.`;
    this.describe(row, text, key);
    row.addToggle((toggle) =>
      toggle.setValue(this.plugin.settings[key]).onChange(async (value) => {
        await this.save(key, value);
        this.describe(row, text, key);
      }),
    );
  }

  // --- Index -------------------------------------------------------------------------

  private indexSection(el: HTMLElement): void {
    new Setting(el).setName("Index").setHeading();
    const root = this.vaultRoot();
    const runner = this.plugin.reindex;

    const statusRow = new Setting(el).setName("Status").setDesc("Checking…");
    const reindexRow = new Setting(el).setName("Reindex");
    let reindexButton: ButtonComponent | null = null;
    let cancelButton: ButtonComponent | null = null;

    const paintReindex = (): void => {
      const elsewhere = !runner.running && this.status?.reindexRunning === true;
      reindexButton?.setDisabled(root === null || runner.running || elsewhere);
      cancelButton?.setDisabled(root === null || !(runner.running || this.status?.reindexRunning));
      if (root === null) showLine(reindexRow, NO_LOCAL_VAULT, true);
      else if (runner.running) showLine(reindexRow, "Reindexing… You can close settings; it keeps going.");
      else if (elsewhere) showLine(reindexRow, "A reindex started outside Obsidian is running on this vault.");
      else if (runner.last) showLine(reindexRow, runner.last.message, !runner.last.ok);
      else showLine(reindexRow, REINDEX_DESC);
    };

    const refreshStatus = async (): Promise<void> => {
      if (root === null) {
        showLine(statusRow, NO_LOCAL_VAULT, true);
        return;
      }
      const generation = this.generation;
      let status: IndexStatus;
      try {
        status = await runStatus(this.bin(), root);
      } catch (e) {
        if (generation !== this.generation) return;
        this.status = null;
        showLine(statusRow, errorText(e, "B2 could not read the index status."), true);
        paintReindex();
        return;
      }
      if (generation !== this.generation) return;
      this.status = status;
      const lines = describeStatus(status);
      statusRow.setDesc(
        createFragment((frag) => {
          frag.createDiv({ text: lines.coverage });
          frag.createDiv({ text: lines.ranking });
          if (lines.running) frag.createDiv({ text: lines.running });
        }),
      );
      statusRow.descEl.toggleClass("b2-settings-error", false);
      paintReindex();
      // Poll only while a run is in flight, so the counts move as notes are embedded.
      if (this.pollTimer !== null) window.clearTimeout(this.pollTimer);
      this.pollTimer = null;
      if (status.reindexRunning || runner.running) {
        this.pollTimer = window.setTimeout(() => void refreshStatus(), STATUS_POLL_MS);
      }
    };

    statusRow.addExtraButton((button) =>
      button
        .setIcon("refresh-cw")
        .setTooltip("Check again")
        .onClick(() => void refreshStatus()),
    );

    reindexRow.addButton((button) => {
      reindexButton = button;
      button
        .setButtonText("Reindex")
        .setCta()
        .onClick(() => {
          if (root === null) return;
          void runner.start(this.bin(), root);
        });
    });
    reindexRow.addButton((button) => {
      cancelButton = button;
      button.setButtonText("Cancel").onClick(async () => {
        if (root === null) return;
        button.setDisabled(true);
        try {
          await cancelReindex(this.bin(), root);
          showLine(reindexRow, "Cancelling… The reindex stops after its current batch.");
        } catch (e) {
          showLine(reindexRow, errorText(e, "B2 could not cancel the reindex."), true);
          button.setDisabled(false);
        }
      });
    });

    this.unsubscribe = runner.onChange(() => {
      paintReindex();
      void refreshStatus();
    });
    paintReindex();
    void refreshStatus();
  }

  // --- Embedding model ---------------------------------------------------------------

  private embeddingSection(el: HTMLElement): void {
    new Setting(el).setName("Embedding model").setHeading();
    new Setting(el)
      .setName("Model used by this index")
      .setDesc(
        "Not available yet. No B2 command reports which model built the index, so it cannot be shown here. The model is set in B2's config file.",
      )
      .setDisabled(true);
  }

  // --- Planned sections --------------------------------------------------------------

  private exclusionsSection(el: HTMLElement): void {
    planned(el, "Discovery exclusions", "Comes in phase 1 of the move to Obsidian, once B2 can leave folders out of Similar notes.");
    new Setting(el)
      .setName("Folders to leave out")
      .setDesc("Notes in these folders, one per line, would not be suggested. For example daily notes and archives.")
      .addTextArea((area) => area.setPlaceholder("Daily\nArchive").setDisabled(true))
      .setDisabled(true);
  }

  private searchSection(el: HTMLElement): void {
    planned(el, "Search", "Comes in phase 2 of the move to Obsidian, with the search window.");
    new Setting(el)
      .setName("Results to show")
      .setDesc("How many notes a search lists. Default 10.")
      .addText((text) => text.setPlaceholder("10").setDisabled(true))
      .setDisabled(true);
  }

  private chatSection(el: HTMLElement): void {
    planned(el, "Chat", "Comes in phase 3 of the move to Obsidian, with the chat panel.");
    new Setting(el)
      .setName("Server address")
      .setDesc("The address of the model server that answers. Ollama on this computer is the default.")
      .addText((text) => text.setPlaceholder("http://localhost:11434/v1").setDisabled(true))
      .setDisabled(true);
    new Setting(el)
      .setName("Model")
      .setDesc("The chat model's name, as the server knows it.")
      .addText((text) => text.setPlaceholder("gemma4:e2b").setDisabled(true))
      .setDisabled(true);
    new Setting(el)
      .setName("API key")
      .setDesc("Needed only for a cloud provider. It will be kept outside the vault, never in this plugin's settings file.")
      .addText((text) => {
        text.inputEl.type = "password";
        text.setPlaceholder("Not set").setDisabled(true);
      })
      .setDisabled(true);
    new Setting(el)
      .setName("Thinking")
      .setDesc("Whether the model thinks before it answers. Thinking is slower and more careful.")
      .addDropdown((dropdown) =>
        dropdown
          .addOptions({ default: "Model default", off: "Off", on: "On" })
          .setValue("default")
          .setDisabled(true),
      )
      .setDisabled(true);
    new Setting(el)
      .setName("Tool calls per reply")
      .setDesc("The most B2 tools the model may use in one answer. From 1 to 4096. Default 64.")
      .addText((text) => text.setPlaceholder("64").setDisabled(true))
      .setDisabled(true);
  }
}

const CHECK_DESC = "Runs b2 --version to confirm Obsidian can start it.";
const REINDEX_DESC =
  "Re-reads every note and embeds the ones that changed. It writes only to the .b2 folder in this vault, never to your notes.";
const NO_LOCAL_VAULT = "B2 needs a vault stored on this computer.";

function planned(el: HTMLElement, title: string, when: string): void {
  new Setting(el).setName(title).setHeading();
  new Setting(el).setName("Not available yet").setDesc(when);
}

function showLine(setting: Setting, text: string, error = false): void {
  setting.setDesc(text);
  setting.descEl.toggleClass("b2-settings-error", error);
}

function errorText(e: unknown, fallback: string): string {
  return e instanceof Error && e.message ? e.message : fallback;
}
