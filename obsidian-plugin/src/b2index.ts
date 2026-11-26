// The settings page's calls to B2: which binary is installed, the index's status, and
// starting or cancelling a reindex. No Obsidian imports, so the suite runs under plain node.

import { type ChildProcess, execFile, spawn } from "node:child_process";

import { B2Error, type B2ErrorKind, classifyFailure } from "./b2.ts";

const UNREADABLE = "B2 returned something this plugin could not read.";

export interface IndexStatus {
  embedded: number;
  total: number;
  reindexRunning: boolean;
  reindexPid: number | null;
}

export function parseStatus(stdout: string): IndexStatus {
  const row = parseObject(stdout);
  if (
    typeof row.embedded !== "number" ||
    typeof row.total !== "number" ||
    typeof row.reindex_running !== "boolean"
  ) {
    throw new B2Error("unreadable", UNREADABLE);
  }
  return {
    embedded: row.embedded,
    total: row.total,
    reindexRunning: row.reindex_running,
    reindexPid: typeof row.reindex_pid === "number" ? row.reindex_pid : null,
  };
}

export interface StatusLines {
  coverage: string;
  ranking: string;
  running: string | null;
}

function notes(n: number): string {
  return `${n} note${n === 1 ? "" : "s"}`;
}

export function describeStatus(s: IndexStatus): StatusLines {
  const running = s.reindexRunning ? "A reindex is running." : null;
  if (s.total === 0) {
    return {
      coverage: "No notes indexed yet.",
      ranking: "Similar notes and semantic search are off until the vault is indexed.",
      running,
    };
  }
  const coverage = `${s.embedded} of ${notes(s.total)} embedded.`;
  if (s.embedded === 0) {
    return {
      coverage,
      ranking: "Ranking by meaning is off: search matches keywords only until notes are embedded.",
      running,
    };
  }
  if (s.embedded < s.total) {
    const rest = s.total - s.embedded;
    return {
      coverage,
      ranking: `Ranking by meaning is partly live: ${notes(rest)} ${rest === 1 ? "is" : "are"} still matched by keywords only.`,
      running,
    };
  }
  return { coverage, ranking: "Ranking by meaning is live for every note.", running };
}

export interface ReindexReport {
  indexed: number;
  embedded: number;
  cancelled: boolean;
  skipped: number;
  notesPruned: number;
}

export function parseReindexReport(stdout: string): ReindexReport {
  const row = parseObject(stdout);
  if (
    typeof row.indexed !== "number" ||
    typeof row.embedded !== "number" ||
    typeof row.cancelled !== "boolean"
  ) {
    throw new B2Error("unreadable", UNREADABLE);
  }
  return {
    indexed: row.indexed,
    embedded: row.embedded,
    cancelled: row.cancelled,
    skipped: Array.isArray(row.skipped) ? row.skipped.length : 0,
    notesPruned: typeof row.notes_pruned === "number" ? row.notes_pruned : 0,
  };
}

export function reindexResultLine(r: ReindexReport): string {
  const parts = r.cancelled
    ? [
        `Cancelled after embedding ${r.embedded} of the notes that needed it.`,
        "The index is usable; Reindex again to finish.",
      ]
    : r.embedded > 0
      ? [`Indexed ${notes(r.indexed)} and embedded ${r.embedded}.`]
      : [`Indexed ${notes(r.indexed)}.`, "Nothing needed embedding."];
  if (r.notesPruned > 0) {
    parts.push(`Removed ${r.notesPruned} deleted ${r.notesPruned === 1 ? "note" : "notes"} from the index.`);
  }
  if (r.skipped > 0) {
    parts.push(`${r.skipped} ${r.skipped === 1 ? "file" : "files"} could not be read.`);
  }
  return parts.join(" ");
}

function parseObject(stdout: string): Record<string, unknown> {
  let row: unknown;
  try {
    row = JSON.parse(stdout);
  } catch {
    throw new B2Error("unreadable", UNREADABLE);
  }
  if (typeof row !== "object" || row === null || Array.isArray(row)) {
    throw new B2Error("unreadable", UNREADABLE);
  }
  return row as Record<string, unknown>;
}

/** Reindex writes, so the vault is always named (`-C`); `cancel` signals a run in flight. */
export function reindexArgs(vaultRoot: string, cancel = false): string[] {
  return ["-C", vaultRoot, "reindex", ...(cancel ? ["--cancel"] : []), "--json"];
}

// When b2 printed nothing, each call supplies its own sentence for what could not be done.
function classify(
  err: { code?: unknown; killed?: boolean },
  stderr: string,
  fallback: string,
): { kind: B2ErrorKind; message: string } {
  return classifyFailure(err, stderr.trim() ? stderr : fallback);
}

function failure(err: { code?: unknown; killed?: boolean }, stderr: string, fallback: string): string {
  return classify(err, stderr, fallback).message;
}

function run(
  bin: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  timeout: number,
  fallback: string,
): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { env, timeout, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        const { kind, message } = classify(err, stderr, fallback);
        reject(new B2Error(kind, message));
      } else resolve(stdout);
    });
  });
}

/** The version line `b2 --version` prints, such as `b2 0.1.0`. */
export async function checkBinary(bin: string, env: NodeJS.ProcessEnv = process.env): Promise<string> {
  const out = await run(bin, ["--version"], env, 5_000, "The b2 command did not report a version.");
  const line = out.trim().split("\n")[0];
  if (!line) throw new B2Error("failed", "The b2 command did not report a version.");
  return line;
}

export async function runStatus(
  bin: string,
  vaultRoot: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<IndexStatus> {
  const out = await run(bin, ["-C", vaultRoot, "status", "--json"], env, 10_000, "B2 could not read the index status.");
  return parseStatus(out);
}

/** Ask the reindex running on this vault, whoever started it, to stop after its current batch. */
export async function cancelReindex(
  bin: string,
  vaultRoot: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  await run(bin, reindexArgs(vaultRoot, true), env, 10_000, "B2 could not cancel the reindex.");
}

export interface ReindexOutcome {
  /** False when b2 failed. A cancelled run is not a failure. */
  ok: boolean;
  message: string;
}

/**
 * At most one `b2 reindex` started by this plugin at a time. It outlives the settings page,
 * so the page can close and reopen on the same run. A run started elsewhere (a terminal) is
 * refused by b2's own lock, and that refusal comes back as the outcome.
 */
export class ReindexRunner {
  private child: ChildProcess | null = null;
  private listeners = new Set<() => void>();
  last: ReindexOutcome | null = null;

  get running(): boolean {
    return this.child !== null;
  }

  /** Subscribe to start and exit. Returns the unsubscribe. */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Start a reindex, or return null when one this plugin started is still running. */
  start(bin: string, vaultRoot: string, env: NodeJS.ProcessEnv = process.env): Promise<ReindexOutcome> | null {
    if (this.child) return null;
    const child = spawn(bin, reindexArgs(vaultRoot), { env, stdio: ["ignore", "pipe", "pipe"] });
    this.child = child;
    this.notify();

    let stdout = "";
    let stderr = "";
    child.stdout?.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
    child.stderr?.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));

    return new Promise((resolve) => {
      let settled = false;
      const finish = (outcome: ReindexOutcome): void => {
        if (settled) return;
        settled = true;
        this.child = null;
        this.last = outcome;
        this.notify();
        resolve(outcome);
      };
      child.on("error", (err: NodeJS.ErrnoException) => {
        finish({ ok: false, message: failure(err, "", "B2 could not start the reindex.") });
      });
      child.on("close", (code, signal) => {
        // Interrupted before b2 installed its own handler: nothing had been written yet.
        if (signal === "SIGINT") {
          finish({ ok: true, message: "Cancelled before anything was indexed. Reindex again to finish." });
          return;
        }
        if (code !== 0) {
          finish({ ok: false, message: failure({ code }, stderr, "The reindex stopped with an error.") });
          return;
        }
        try {
          finish({ ok: true, message: reindexResultLine(parseReindexReport(stdout)) });
        } catch (e) {
          finish({ ok: false, message: e instanceof Error ? e.message : UNREADABLE });
        }
      });
    });
  }

  /**
   * Interrupt the run when the plugin unloads, so no reindex is left holding the index. SIGINT
   * is b2's own cancel signal: the run stops after its current batch with the index consistent.
   */
  stop(): void {
    this.child?.kill("SIGINT");
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }
}
