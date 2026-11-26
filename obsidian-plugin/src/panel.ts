// The B2 panel as pure data: which rows it shows, in what order, how the arrow keys walk
// them, what each card can do, and the panel's words. The view (similarview.ts) paints
// these and the arrow keys walk the same list, so the order you see and the order you walk
// cannot drift. Modelled on ui/src/sidenav.ts.

import {
  B2Error,
  excerptMarkdown,
  LINK_VERBS,
  unembed,
  type Connection,
  type LinkVerb,
  type NoteConnections,
  type SimilarCard,
  type Status,
  type UnresolvedLink,
} from "./b2.ts";
import { STRENGTH_MIN_CANDIDATES, strengthBand } from "./strength.ts";

export type Section = "connections" | "similar";

export type Result<T> = { ok: true; value: T } | { ok: false; message: string };

export interface PanelData {
  connections: Result<NoteConnections>;
  similar: Result<SimilarCard[]>;
}

/** One navigable row. `key` carries the list position because two edges to one note are
 *  legal, and the target so a stale key fails to match rather than land on another card. */
export type Row =
  | { key: string; kind: "section"; section: Section; count: number | null; collapsed: boolean }
  | { key: string; kind: "similar"; card: SimilarCard }
  | { key: string; kind: "connection"; connection: Connection }
  | { key: string; kind: "unresolved"; link: UnresolvedLink };

export type CardRow = Exclude<Row, { kind: "section" }>;

/** The settings the panel reads, named as the plugin's `Settings` names them, so the
 *  plugin can hand its settings object straight in. */
export interface PanelSettings {
  binaryPath: string;
  similarLimit: number;
  /** When false the panel refreshes only on request, not on every note opened. */
  followActiveNote: boolean;
  showExcerpt: boolean;
  showStrength: boolean;
}

export const PANEL_DEFAULTS: PanelSettings = {
  binaryPath: "",
  similarLimit: 10,
  followActiveNote: true,
  showExcerpt: true,
  showStrength: true,
};

export function panelSettings(raw: unknown): PanelSettings {
  const s: Record<string, unknown> = typeof raw === "object" && raw !== null ? { ...raw } : {};
  const bool = (key: keyof PanelSettings, fallback: boolean): boolean => {
    const v = s[key];
    return typeof v === "boolean" ? v : fallback;
  };
  const limit = s.similarLimit;
  return {
    binaryPath: typeof s.binaryPath === "string" ? s.binaryPath : PANEL_DEFAULTS.binaryPath,
    similarLimit:
      typeof limit === "number" && Number.isFinite(limit)
        ? Math.min(30, Math.max(1, Math.round(limit)))
        : PANEL_DEFAULTS.similarLimit,
    followActiveNote: bool("followActiveNote", PANEL_DEFAULTS.followActiveNote),
    showExcerpt: bool("showExcerpt", PANEL_DEFAULTS.showExcerpt),
    showStrength: bool("showStrength", PANEL_DEFAULTS.showStrength),
  };
}

export function settle<T>(outcome: PromiseSettledResult<T>): Result<T> {
  if (outcome.status === "fulfilled") return { ok: true, value: outcome.value };
  const reason: unknown = outcome.reason;
  return { ok: false, message: reason instanceof Error ? reason.message : "B2 could not answer." };
}

/** Failures that would say the same thing in every section, so the panel says it once. */
export function panelWideError(outcome: PromiseSettledResult<unknown>): string | null {
  if (outcome.status === "fulfilled") return null;
  const reason: unknown = outcome.reason;
  const wide = reason instanceof B2Error && (reason.kind === "missing-binary" || reason.kind === "not-indexed");
  return wide ? reason.message : null;
}

/** Plain links are left to Obsidian's backlinks pane; the panel shows what it can't. */
export function typedConnections(all: readonly Connection[]): Connection[] {
  return all.filter((c) => c.relation !== "references");
}

export function sectionKey(section: Section): string {
  return `section:${section}`;
}

export function panelRows(data: PanelData, collapsed: ReadonlySet<Section>): Row[] {
  const rows: Row[] = [];

  const conn = data.connections;
  const typed = conn.ok ? typedConnections(conn.value.connections) : [];
  const dangling = conn.ok ? conn.value.unresolved : [];
  const connCollapsed = collapsed.has("connections");
  rows.push({
    key: sectionKey("connections"),
    kind: "section",
    section: "connections",
    count: conn.ok ? typed.length + dangling.length : null,
    collapsed: connCollapsed,
  });
  if (!connCollapsed) {
    typed.forEach((c, i) => rows.push({ key: `connection:${i}:${c.path}`, kind: "connection", connection: c }));
    dangling.forEach((u, i) => rows.push({ key: `unresolved:${i}:${u.target}`, kind: "unresolved", link: u }));
  }

  const sim = data.similar;
  const simCollapsed = collapsed.has("similar");
  rows.push({
    key: sectionKey("similar"),
    kind: "section",
    section: "similar",
    count: sim.ok ? sim.value.length : null,
    collapsed: simCollapsed,
  });
  if (!simCollapsed && sim.ok) {
    sim.value.forEach((c, i) => rows.push({ key: `similar:${i}:${c.path}`, kind: "similar", card: c }));
  }
  return rows;
}

export type NavKey = "ArrowUp" | "ArrowDown" | "Home" | "End" | "ArrowLeft" | "ArrowRight";

export type NavIntent =
  | { kind: "select"; key: string }
  | { kind: "fold"; section: Section }
  | { kind: "unfold"; section: Section }
  | { kind: "expand-passage" }
  | { kind: "collapse-passage" };

/** What a key does from the selected row, following the tree pattern Obsidian's own panes
 *  use: up and down walk, left and right fold. `passageExpanded` is the selected card's. */
export function navigate(
  rows: readonly Row[],
  current: string | null,
  key: NavKey,
  passageExpanded: boolean,
): NavIntent | null {
  if (rows.length === 0) return null;
  const at = current === null ? -1 : rows.findIndex((r) => r.key === current);
  const select = (i: number): NavIntent | null => {
    const row = rows[i];
    return row && i !== at ? { kind: "select", key: row.key } : null;
  };
  if (at < 0) return select(key === "End" ? rows.length - 1 : 0);

  switch (key) {
    case "ArrowDown":
      return select(Math.min(at + 1, rows.length - 1));
    case "ArrowUp":
      return select(Math.max(at - 1, 0));
    case "Home":
      return select(0);
    case "End":
      return select(rows.length - 1);
  }

  const row = rows[at];
  if (!row) return null;
  if (row.kind === "section") {
    if (key === "ArrowLeft") return row.collapsed ? null : { kind: "fold", section: row.section };
    if (row.collapsed) return { kind: "unfold", section: row.section };
    const next = rows[at + 1];
    return next && next.kind !== "section" ? select(at + 1) : null;
  }
  if (key === "ArrowRight") return row.kind === "similar" ? { kind: "expand-passage" } : null;
  if (passageExpanded) return { kind: "collapse-passage" };
  for (let i = at - 1; i >= 0; i--) {
    if (rows[i]?.kind === "section") return select(i);
  }
  return null;
}

/** The key to select after the rows change: the same row, else the same note in the same
 *  group, else whatever now sits at its place. */
export function reselect(before: readonly Row[], after: readonly Row[], key: string | null): string | null {
  if (key === null || after.length === 0) return null;
  if (after.some((r) => r.key === key)) return key;
  const [group, , id] = splitKey(key);
  const moved = after.find((r) => {
    const [g, , i] = splitKey(r.key);
    return g === group && i === id;
  });
  if (moved) return moved.key;
  const at = before.findIndex((r) => r.key === key);
  const fallback = after[Math.min(Math.max(at, 0), after.length - 1)];
  return fallback ? fallback.key : null;
}

function splitKey(key: string): [string, string, string] {
  const first = key.indexOf(":");
  const second = key.indexOf(":", first + 1);
  if (first < 0 || second < 0) return [key, "", ""];
  return [key.slice(0, first), key.slice(first + 1, second), key.slice(second + 1)];
}

export interface CardActions {
  open: boolean;
  /** Link as a typed relation: offered on suggestions, the notes not linked yet. */
  link: boolean;
  insert: boolean;
}

export function cardActions(row: Row): CardActions {
  switch (row.kind) {
    case "similar":
      return { open: true, link: true, insert: true };
    case "connection":
      return { open: true, link: false, insert: true };
    default:
      return { open: false, link: false, insert: false };
  }
}

export type CardCommand =
  | { kind: "open"; newTab: boolean }
  | { kind: "link"; verb: LinkVerb }
  | { kind: "insert" }
  | { kind: "menu" };

/** No card action is mouse-only (K1): each is a command on the selected card, so it can be
 *  bound to a hotkey and found in the command palette. */
export const CARD_COMMANDS: readonly { id: string; name: string; command: CardCommand }[] = [
  { id: "open-selected", name: "Open the selected card's note", command: { kind: "open", newTab: false } },
  {
    id: "open-selected-in-new-tab",
    name: "Open the selected card's note in a new tab",
    command: { kind: "open", newTab: true },
  },
  ...LINK_VERBS.map((verb) => ({
    id: `link-selected-as-${verb}`,
    name: `Link the selected card as ${verb}`,
    command: { kind: "link", verb } as const,
  })),
  {
    id: "insert-link-to-selected",
    name: "Insert a link to the selected card at the cursor",
    command: { kind: "insert" },
  },
  { id: "show-selected-card-menu", name: "Show the selected card's menu", command: { kind: "menu" } },
];

export function commandAvailable(row: Row | null, command: CardCommand): boolean {
  if (!row) return false;
  const can = cardActions(row);
  switch (command.kind) {
    case "open":
      return can.open;
    case "link":
      return can.link;
    case "insert":
      return can.insert;
    case "menu":
      return can.open || can.link || can.insert;
  }
}

export function rowPath(row: Row): string | null {
  if (row.kind === "similar") return row.card.path;
  if (row.kind === "connection") return row.connection.path;
  return null;
}

export function rowTitle(row: CardRow): string {
  if (row.kind === "similar") return row.card.title;
  if (row.kind === "connection") return row.connection.title;
  return row.link.target;
}

/** The Markdown a card renders: the raw passage when served, else the flattened evidence
 *  made safe to render. Embeds become links so a card never loads an image or a note. */
export function cardMarkdown(card: SimilarCard): string {
  return card.passage ? unembed(card.passage) : excerptMarkdown(card.evidence);
}

// --- words ---------------------------------------------------------------------------

/** Candidates exist but none carries a z. Silence would read as "everything scored low". */
export function showUngraded(similar: readonly SimilarCard[]): boolean {
  return similar.length > 0 && !similar.some((c) => strengthBand(c.z));
}

export const UNGRADED_TEXT = `Ungraded — ranked by nearness, not strength. Grading needs ${STRENGTH_MIN_CANDIDATES} or more notes in the vault to compare against.`;

export const UNGRADED_TOOLTIP = `A strength band says how far a candidate stands above this note's other candidates. Under ${STRENGTH_MIN_CANDIDATES} of them, or with no spread between them, there is no distribution to measure against, so B2 claims no strength rather than guessing one.`;

export const CONNECTIONS_EMPTY_TEXT = "No typed or broken links. Plain links are in Obsidian's backlinks pane.";

export const UNRESOLVED_TOOLTIP =
  "This link points to nothing: no note or file has this name. A note is a single .md file, so a folder can't be linked.";

/** The ranked list is always served (GH #197), so an empty one means no candidates at all. */
export function similarEmptyText(status: Status | null): string {
  if (status && status.embedded === 0 && status.total > 0) {
    return status.reindexRunning
      ? "No notes are embedded yet. A reindex is running; refresh when it has embedded some."
      : "No notes are embedded yet, so nothing can be compared. Run a reindex to embed the vault.";
  }
  return "Nothing unlinked has stored vectors to compare. A reindex may still be filling them.";
}

/** The status bar item: how much of the vault semantic ranking can see. The classes are
 *  ui/src/coverage.ts's. */
export function statusLine(s: Status): { text: string; tooltip: string } {
  const { embedded: n, total: m } = s;
  const open = "Click to open the B2 panel.";
  if (s.reindexRunning) {
    return {
      text: `B2 indexing ${n}/${m}`,
      tooltip: `A reindex is running: ${n} of ${m} notes are embedded so far. ${open}`,
    };
  }
  if (m === 0) {
    return {
      text: "B2 not indexed",
      tooltip: `No notes are indexed yet. Run a reindex (b2 reindex) to build the index. ${open}`,
    };
  }
  const text = `B2 ${n}/${m}`;
  if (n >= m) {
    return { text, tooltip: `All ${m} notes are embedded, so similar notes are found across the whole vault. ${open}` };
  }
  if (n === 0) {
    return { text, tooltip: `No notes are embedded yet, so there are no similar notes. Run a reindex to embed the vault. ${open}` };
  }
  return {
    text,
    tooltip: `${n} of ${m} notes are embedded. Similar notes are found only among embedded notes; a reindex embeds the rest. ${open}`,
  };
}
