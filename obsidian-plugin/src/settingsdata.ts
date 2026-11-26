// The plugin's saved settings: their shape, defaults, ranges, and how saved data is read
// back. No Obsidian imports, so the suite runs under plain node.

import { binaryCandidates, folderOf } from "./b2.ts";

export interface Settings {
  /** Path to the `b2` binary. Empty means look in the usual install folders. */
  binaryPath: string;
  /** How many notes the Similar panel lists. Within `SIMILAR_LIMIT`. */
  similarLimit: number;
  /** Refresh the Similar panel when another note opens. Off means refresh on demand. */
  followActiveNote: boolean;
  /** Show the matched passage on each Similar card. */
  showExcerpt: boolean;
  /** Show the strength band (strong, clear, near) on each Similar card. */
  showStrength: boolean;
}

export const DEFAULTS: Readonly<Settings> = Object.freeze({
  binaryPath: "",
  similarLimit: 10,
  followActiveNote: true,
  showExcerpt: true,
  showStrength: true,
});

export interface Range {
  min: number;
  max: number;
}

export const SIMILAR_LIMIT: Readonly<Range> = Object.freeze({ min: 1, max: 30 });

/** Per setting, why the saved value was not used as saved. Shown beside that setting. */
export type Notices = Partial<Record<keyof Settings, string>>;

export interface Loaded {
  settings: Settings;
  notices: Notices;
}

export function rangeText(range: Range, fallback: number): string {
  return `From ${range.min} to ${range.max}. Default ${fallback}.`;
}

/** The path field's description. `detected` is the first usual folder that holds `b2`. */
export function binaryPathDesc(configured: string, detected: string | null): string {
  const folders = binaryCandidates("", "~").map(folderOf);
  const searched = `Leave empty to look in ${folders.slice(0, -1).join(", ")} and ${folders[folders.length - 1]}.`;
  if (configured.trim()) return searched;
  return detected ? `${searched} Found ${detected}.` : `${searched} Not found in any of them, so set the path here.`;
}

function shown(value: unknown): string {
  if (typeof value === "boolean") return value ? "on" : "off";
  if (value === "") return "empty";
  return String(value);
}

function invalid(fallback: unknown): string {
  return `The saved value could not be used, so the default (${shown(fallback)}) is in use.`;
}

/**
 * Read whatever `Plugin.loadData()` returned. Known keys are kept, unknown ones dropped, and a
 * value that cannot be used falls back to its default with a notice saying so. The spike
 * saved the list length as `limit`; it carries over as `similarLimit`.
 */
export function loadSettings(saved: unknown): Loaded {
  const settings: Settings = { ...DEFAULTS };
  const notices: Notices = {};
  if (typeof saved !== "object" || saved === null || Array.isArray(saved)) {
    return { settings, notices };
  }
  const raw = saved as Record<string, unknown>;

  if ("binaryPath" in raw) {
    const value = raw.binaryPath;
    if (typeof value === "string") settings.binaryPath = value;
    else notices.binaryPath = invalid(DEFAULTS.binaryPath);
  }
  for (const key of ["followActiveNote", "showExcerpt", "showStrength"] as const) {
    if (!(key in raw)) continue;
    const value = raw[key];
    if (typeof value === "boolean") settings[key] = value;
    else notices[key] = invalid(DEFAULTS[key]);
  }
  const limitKey = "similarLimit" in raw ? "similarLimit" : "limit" in raw ? "limit" : null;
  if (limitKey) {
    const value = raw[limitKey];
    if (typeof value !== "number" || !Number.isFinite(value)) {
      notices.similarLimit = invalid(DEFAULTS.similarLimit);
    } else {
      const clamped = clamp(Math.round(value), SIMILAR_LIMIT);
      settings.similarLimit = clamped;
      if (clamped !== Math.round(value)) {
        notices.similarLimit = `The saved value ${value} is outside ${SIMILAR_LIMIT.min} to ${SIMILAR_LIMIT.max}, so ${clamped} is in use.`;
      }
    }
  }
  return { settings, notices };
}

function clamp(value: number, range: Range): number {
  return Math.min(range.max, Math.max(range.min, value));
}
