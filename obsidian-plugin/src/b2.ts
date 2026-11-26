// The plugin's whole contact with B2: build one `b2 similar --json` call, run it, read the
// result. No Obsidian imports, so the suite runs under plain node.

import { execFile } from "node:child_process";

export interface SimilarCard {
  path: string;
  title: string;
  evidence: string;
  z: number | null;
}

export class B2Error extends Error {}

export function similarArgs(vaultRoot: string, notePath: string, limit: number): string[] {
  return ["-C", vaultRoot, "similar", "--json", "--limit", String(limit), "--", notePath];
}

export function parseSimilar(stdout: string): SimilarCard[] {
  let rows: unknown;
  try {
    rows = JSON.parse(stdout);
  } catch {
    throw new B2Error("B2 returned something this plugin could not read.");
  }
  if (!Array.isArray(rows)) {
    throw new B2Error("B2 returned something this plugin could not read.");
  }
  return rows.map((row) => {
    if (typeof row?.path !== "string") {
      throw new B2Error("B2 returned something this plugin could not read.");
    }
    return {
      path: row.path,
      title: typeof row.title === "string" && row.title ? row.title : stemOf(row.path),
      evidence: typeof row.evidence === "string" ? row.evidence : "",
      z: typeof row.z === "number" ? row.z : null,
    };
  });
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

export function failureMessage(err: { code?: unknown; killed?: boolean }, stderr: string): string {
  if (err.code === "ENOENT") {
    return "The b2 command was not found. Set its path in the B2 Similar settings.";
  }
  if (err.killed) return "B2 took too long to answer.";
  const line = stderr.trim().split("\n")[0];
  return line || "B2 could not list similar notes.";
}

export function folderOf(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash < 0 ? "" : path.slice(0, slash);
}

function stemOf(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1);
  return name.endsWith(".md") ? name.slice(0, -3) : name;
}

export function runSimilar(
  bin: string,
  vaultRoot: string,
  notePath: string,
  limit: number,
  env: NodeJS.ProcessEnv = process.env,
): Promise<SimilarCard[]> {
  return new Promise((resolve, reject) => {
    execFile(
      bin,
      similarArgs(vaultRoot, notePath, limit),
      { env, timeout: 10_000, maxBuffer: 8 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          reject(new B2Error(failureMessage(err, stderr)));
          return;
        }
        try {
          resolve(parseSimilar(stdout));
        } catch (e) {
          reject(e);
        }
      },
    );
  });
}

// B2 serves the passage as one flattened line, so block syntax has lost the line breaks it
// depends on: a leading `#` would turn the whole excerpt into a heading and an unclosed
// fence would swallow it. Those markers are dropped; inline marks are left for Obsidian's
// renderer. Embeds become plain links so a card never loads an image or a whole note.
export function excerptMarkdown(evidence: string): string {
  return evidence
    .replace(/!\[/g, "[")
    .replace(/```[A-Za-z0-9_-]*/g, "")
    .replace(/>\s*\[![^\]]*\]\s*/g, "")
    .replace(/^\s*>\s*/, "")
    .replace(/^\s*#{1,6}\s+/, "")
    .replace(/\s#{1,6}\s+/g, " · ")
    .replace(/\s+/g, " ")
    .trim();
}
