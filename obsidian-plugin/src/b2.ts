// The plugin's whole contact with B2: build a `b2 … --json` call, run it, read the result.
// The shapes read here are the CLI's `--json` view types. No Obsidian imports, so the suite
// runs under plain node.

import { execFile } from "node:child_process";

export interface SimilarCard {
  path: string;
  title: string;
  /** The passage flattened to one line, always served. */
  evidence: string;
  /** The passage's raw Markdown, when this `b2` serves it. */
  passage: string | null;
  z: number | null;
}

export interface Connection {
  path: string;
  title: string;
  relation: string;
  direction: "outbound" | "inbound";
  /** The verb outbound, its inverse inbound, as the engine words it. */
  label: string;
  origin: string;
}

export interface UnresolvedLink {
  /** The target exactly as written in the note. */
  target: string;
  relation: string;
  origin: string;
}

export interface NoteConnections {
  connections: Connection[];
  unresolved: UnresolvedLink[];
}

export interface Status {
  embedded: number;
  total: number;
  reindexRunning: boolean;
  /** The running reindex's process, when b2 has recorded one. */
  reindexPid: number | null;
}

export interface LinkReport {
  src: string;
  dst: string;
  relation: string;
  /** False when the link was already there and nothing was written. */
  created: boolean;
}

/** The verbs `b2 link` writes (ADR-0010). */
export const LINK_VERBS = ["references", "supports", "contradicts"] as const;
export type LinkVerb = (typeof LINK_VERBS)[number];

export type B2ErrorKind = "missing-binary" | "not-indexed" | "timeout" | "unreadable" | "failed";

export class B2Error extends Error {
  readonly kind: B2ErrorKind;

  constructor(kind: B2ErrorKind, message: string) {
    super(message);
    this.kind = kind;
  }
}

const UNREADABLE = "B2 returned something this plugin could not read.";

function unreadable(): B2Error {
  return new B2Error("unreadable", UNREADABLE);
}

export function similarArgs(vaultRoot: string, notePath: string, limit: number): string[] {
  return ["-C", vaultRoot, "similar", "--json", "--limit", String(limit), "--", notePath];
}

// `explain` rather than `neighbors`: `neighbors --json` leaves out the dangling links.
export function explainArgs(vaultRoot: string, notePath: string): string[] {
  return ["-C", vaultRoot, "explain", "--json", "--", notePath];
}

export function statusArgs(vaultRoot: string): string[] {
  return ["-C", vaultRoot, "status", "--json"];
}

export function linkArgs(vaultRoot: string, src: string, dst: string, verb: LinkVerb): string[] {
  return ["-C", vaultRoot, "link", "--json", "--type", verb, "--", src, dst];
}

function parseJson(stdout: string): unknown {
  try {
    return JSON.parse(stdout);
  } catch {
    throw unreadable();
  }
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function str(row: Record<string, unknown>, key: string): string {
  const v = row[key];
  if (typeof v !== "string") throw unreadable();
  return v;
}

export function parseSimilar(stdout: string): SimilarCard[] {
  const rows = parseJson(stdout);
  if (!Array.isArray(rows)) throw unreadable();
  return rows.map((row: unknown) => {
    if (!isRecord(row)) throw unreadable();
    const path = str(row, "path");
    return {
      path,
      title: typeof row.title === "string" && row.title ? row.title : stemOf(path),
      evidence: typeof row.evidence === "string" ? row.evidence : "",
      passage: typeof row.passage === "string" ? row.passage : null,
      z: typeof row.z === "number" ? row.z : null,
    };
  });
}

export function parseExplain(stdout: string): NoteConnections {
  const view = parseJson(stdout);
  if (!isRecord(view) || !Array.isArray(view.connections) || !Array.isArray(view.unresolved)) {
    throw unreadable();
  }
  const connections = view.connections.map((row: unknown): Connection => {
    if (!isRecord(row)) throw unreadable();
    const path = str(row, "path");
    const direction = str(row, "direction");
    if (direction !== "outbound" && direction !== "inbound") throw unreadable();
    return {
      path,
      title: typeof row.title === "string" && row.title ? row.title : stemOf(path),
      relation: str(row, "relation"),
      direction,
      label: str(row, "label"),
      origin: str(row, "origin"),
    };
  });
  const unresolved = view.unresolved.map((row: unknown): UnresolvedLink => {
    if (!isRecord(row)) throw unreadable();
    return { target: str(row, "target"), relation: str(row, "relation"), origin: str(row, "origin") };
  });
  return { connections, unresolved };
}

export function parseStatus(stdout: string): Status {
  const view = parseJson(stdout);
  if (
    !isRecord(view) ||
    typeof view.embedded !== "number" ||
    typeof view.total !== "number" ||
    typeof view.reindex_running !== "boolean"
  ) {
    throw unreadable();
  }
  return {
    embedded: view.embedded,
    total: view.total,
    reindexRunning: view.reindex_running,
    reindexPid: typeof view.reindex_pid === "number" ? view.reindex_pid : null,
  };
}

export function parseLink(stdout: string): LinkReport {
  const view = parseJson(stdout);
  if (!isRecord(view) || typeof view.created !== "boolean") throw unreadable();
  return {
    src: str(view, "src_path"),
    dst: str(view, "dst_path"),
    relation: str(view, "relation"),
    created: view.created,
  };
}

// Obsidian is a GUI app, so on macOS it does not inherit the shell's PATH; the usual
// install folders are tried by absolute path before the bare name.
export function binaryCandidates(configured: string, home: string): string[] {
  const set = configured.trim();
  if (set) return [set];
  return [`${home}/bin/b2`, `${home}/.cargo/bin/b2`, "/opt/homebrew/bin/b2", "/usr/local/bin/b2"];
}

export function resolveBinary(candidates: string[], exists: (path: string) => boolean): string {
  return candidates.find(exists) ?? "b2";
}

export function classifyFailure(
  err: { code?: unknown; killed?: boolean },
  stderr: string,
): { kind: B2ErrorKind; message: string } {
  if (err.code === "ENOENT") {
    return {
      kind: "missing-binary",
      message: "The b2 command was not found. Set its path in the B2 Similar settings.",
    };
  }
  if (err.killed) return { kind: "timeout", message: "B2 took too long to answer." };
  const line = stderr.trim().split("\n")[0] ?? "";
  // A note Obsidian has but the index does not: new, or made since the last reindex.
  if (line.startsWith("Note not found:")) {
    return {
      kind: "not-indexed",
      message: "This note is not indexed yet. Run a reindex (b2 reindex), then refresh.",
    };
  }
  return { kind: "failed", message: line || "B2 could not answer." };
}

export function folderOf(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash < 0 ? "" : path.slice(0, slash);
}

function stemOf(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1);
  return name.endsWith(".md") ? name.slice(0, -3) : name;
}

function runB2<T>(
  bin: string,
  args: string[],
  parse: (stdout: string) => T,
  env: NodeJS.ProcessEnv,
): Promise<T> {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { env, timeout: 10_000, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        const { kind, message } = classifyFailure(err, stderr);
        reject(new B2Error(kind, message));
        return;
      }
      try {
        resolve(parse(stdout));
      } catch (e) {
        reject(e);
      }
    });
  });
}

export function runSimilar(
  bin: string,
  vaultRoot: string,
  notePath: string,
  limit: number,
  env: NodeJS.ProcessEnv = process.env,
): Promise<SimilarCard[]> {
  return runB2(bin, similarArgs(vaultRoot, notePath, limit), parseSimilar, env);
}

export function runExplain(
  bin: string,
  vaultRoot: string,
  notePath: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<NoteConnections> {
  return runB2(bin, explainArgs(vaultRoot, notePath), parseExplain, env);
}

export function runStatus(bin: string, vaultRoot: string, env: NodeJS.ProcessEnv = process.env): Promise<Status> {
  return runB2(bin, statusArgs(vaultRoot), parseStatus, env);
}

export function runLink(
  bin: string,
  vaultRoot: string,
  src: string,
  dst: string,
  verb: LinkVerb,
  env: NodeJS.ProcessEnv = process.env,
): Promise<LinkReport> {
  return runB2(bin, linkArgs(vaultRoot, src, dst, verb), parseLink, env);
}

// B2 serves the passage as one flattened line, so block syntax has lost the line breaks it
// depends on: a leading `#` would turn the whole excerpt into a heading and an unclosed
// fence would swallow it. Those markers are dropped; inline marks are left for Obsidian's
// renderer. Embeds become plain links so a card never loads an image or a whole note.
export function excerptMarkdown(evidence: string): string {
  return unembed(evidence)
    .replace(/```[A-Za-z0-9_-]*/g, "")
    .replace(/>\s*\[![^\]]*\]\s*/g, "")
    .replace(/^\s*>\s*/, "")
    .replace(/^\s*#{1,6}\s+/, "")
    .replace(/\s#{1,6}\s+/g, " · ")
    .replace(/\s+/g, " ")
    .trim();
}

export function unembed(markdown: string): string {
  return markdown.replace(/!\[/g, "[");
}
