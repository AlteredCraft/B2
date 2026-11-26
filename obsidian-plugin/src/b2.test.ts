import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  binaryCandidates,
  excerptMarkdown,
  failureMessage,
  folderOf,
  parseSimilar,
  resolveBinary,
  runSimilar,
  similarArgs,
} from "./b2.ts";

test("similarArgs puts the note after -- so a leading dash is never read as a flag", () => {
  assert.deepEqual(similarArgs("/v", "-odd.md", 7), [
    "-C",
    "/v",
    "similar",
    "--json",
    "--limit",
    "7",
    "--",
    "-odd.md",
  ]);
});

test("parseSimilar reads cards and falls back to the filename for a missing title", () => {
  const out = JSON.stringify([
    { path: "a/b.md", title: "B", score: -0.4, evidence: "text", z: 2.5 },
    { path: "a/c d.md", score: -0.5, evidence: "more" },
  ]);
  assert.deepEqual(parseSimilar(out), [
    { path: "a/b.md", title: "B", evidence: "text", z: 2.5 },
    { path: "a/c d.md", title: "c d", evidence: "more", z: null },
  ]);
});

test("parseSimilar rejects output that is not a list of cards", () => {
  assert.throws(() => parseSimilar("not json"));
  assert.throws(() => parseSimilar('{"results": []}'));
  assert.throws(() => parseSimilar('[{"title": "no path"}]'));
});

test("parseSimilar accepts an empty list", () => {
  assert.deepEqual(parseSimilar("[]"), []);
});

test("a configured binary path is the only candidate", () => {
  assert.deepEqual(binaryCandidates("  /opt/b2 ", "/home/me"), ["/opt/b2"]);
});

test("with no configured path the home bin folders are tried first", () => {
  const candidates = binaryCandidates("", "/home/me");
  assert.equal(candidates[0], "/home/me/bin/b2");
  assert.equal(candidates[1], "/home/me/.cargo/bin/b2");
});

test("resolveBinary takes the first candidate that exists, else the bare name", () => {
  const candidates = ["/a/b2", "/b/b2"];
  assert.equal(resolveBinary(candidates, (p) => p === "/b/b2"), "/b/b2");
  assert.equal(resolveBinary(candidates, () => false), "b2");
});

test("failureMessage names a missing binary, passes b2's own message, and is generic otherwise", () => {
  assert.match(failureMessage({ code: "ENOENT" }, ""), /not found/);
  assert.match(failureMessage({ killed: true }, ""), /too long/);
  assert.equal(failureMessage({ code: 1 }, "Note not found: 'x.md'.\n"), "Note not found: 'x.md'.");
  assert.match(failureMessage({ code: 1 }, ""), /could not/);
});

test("folderOf is the path without the filename, empty at the vault root", () => {
  assert.equal(folderOf("a/b/c.md"), "a/b");
  assert.equal(folderOf("c.md"), "");
});

test("runSimilar returns the unlinked notes from the real b2 binary, capped at the limit", async () => {
  const bin = process.env.B2_BIN ?? "b2";
  const vault = mkdtempSync(join(tmpdir(), "b2-obsidian-"));
  const env = { ...process.env, B2_EMBEDDER: "fake" };
  try {
    writeFileSync(join(vault, "tea.md"), "Tea is brewed from leaves in hot water.\n");
    writeFileSync(join(vault, "coffee.md"), "Coffee is brewed from roasted beans.\n");
    writeFileSync(join(vault, "-bridge.md"), "Bridges carry roads over rivers.\n");
    execFileSync(bin, ["-C", vault, "reindex"], { env, stdio: "pipe" });

    const cards = await runSimilar(bin, vault, "tea.md", 5, env);
    assert.deepEqual(cards.map((c) => c.path).sort(), ["-bridge.md", "coffee.md"]);
    assert.deepEqual(cards.map((c) => c.title).sort(), ["-bridge", "coffee"]);
    assert.ok(cards.every((c) => c.evidence.length > 0));

    assert.equal((await runSimilar(bin, vault, "-bridge.md", 1, env)).length, 1);

    await assert.rejects(runSimilar(bin, vault, "missing.md", 5, env), /Note not found/);
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

test("excerptMarkdown drops block markers a flattened excerpt cannot honour and keeps inline marks", () => {
  assert.equal(
    excerptMarkdown("# Notes ## Vault cleanup — **confirmed** state…"),
    "Notes · Vault cleanup — **confirmed** state…",
  );
  assert.equal(
    excerptMarkdown("# TODO > [!note] Backlog snapshot > Every checkbox…"),
    "TODO Backlog snapshot > Every checkbox…",
  );
  assert.equal(excerptMarkdown("> quoted [[a/b|B]] and `code`"), "quoted [[a/b|B]] and `code`");
});

test("excerptMarkdown turns embeds into links and removes code fences", () => {
  assert.equal(excerptMarkdown("see ![[img.png]] and ![alt](x.png)"), "see [[img.png]] and [alt](x.png)");
  assert.equal(excerptMarkdown("```todoist name: x ``` done"), "name: x done");
});

test("excerptMarkdown leaves tags and plain text alone", () => {
  assert.equal(excerptMarkdown("a #tag and C# code"), "a #tag and C# code");
});
