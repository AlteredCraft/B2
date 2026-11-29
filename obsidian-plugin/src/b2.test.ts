import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  B2Error,
  binaryCandidates,
  classifyFailure,
  excerptMarkdown,
  explainArgs,
  folderOf,
  linkArgs,
  parseExplain,
  parseLink,
  parseSimilar,
  parseStatus,
  resolveBinary,
  runExplain,
  runLink,
  runSimilar,
  runStatus,
  similarArgs,
  statusArgs,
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

test("explainArgs, statusArgs and linkArgs name the vault and keep paths after --", () => {
  assert.deepEqual(explainArgs("/v", "-odd.md"), ["-C", "/v", "explain", "--json", "--", "-odd.md"]);
  assert.deepEqual(statusArgs("/v"), ["-C", "/v", "status", "--json"]);
  assert.deepEqual(linkArgs("/v", "a.md", "-b.md", "supports"), [
    "-C",
    "/v",
    "link",
    "--json",
    "--type",
    "supports",
    "--",
    "a.md",
    "-b.md",
  ]);
});

test("parseSimilar reads cards and falls back to the filename for a missing title", () => {
  const out = JSON.stringify([
    { path: "a/b.md", title: "B", score: -0.4, evidence: "text", z: 2.5 },
    { path: "a/c d.md", score: -0.5, evidence: "more" },
  ]);
  assert.deepEqual(parseSimilar(out), [
    { path: "a/b.md", title: "B", evidence: "text", passage: null, z: 2.5 },
    { path: "a/c d.md", title: "c d", evidence: "more", passage: null, z: null },
  ]);
});

test("parseSimilar keeps the raw passage when b2 serves one", () => {
  const out = JSON.stringify([{ path: "a.md", evidence: "# H text", passage: "# H\n\ntext" }]);
  assert.equal(parseSimilar(out)[0]?.passage, "# H\n\ntext");
});

test("parseSimilar rejects output that is not a list of cards", () => {
  assert.throws(() => parseSimilar("not json"));
  assert.throws(() => parseSimilar('{"results": []}'));
  assert.throws(() => parseSimilar('[{"title": "no path"}]'));
});

test("parseSimilar accepts an empty list", () => {
  assert.deepEqual(parseSimilar("[]"), []);
});

test("parseExplain reads every connection and every dangling link", () => {
  const out = JSON.stringify({
    path: "tea.md",
    title: "tea",
    connections: [
      { path: "c.md", title: "coffee", relation: "supports", direction: "outbound", label: "supports", origin: "frontmatter" },
      { path: "b.md", title: null, relation: "supports", direction: "inbound", label: "supported-by", origin: "frontmatter" },
    ],
    resources: [],
    unresolved: [{ target: "Missing", relation: "references", origin: "inline" }],
  });
  assert.deepEqual(parseExplain(out), {
    connections: [
      { path: "c.md", title: "coffee", relation: "supports", direction: "outbound", label: "supports", origin: "frontmatter" },
      { path: "b.md", title: "b", relation: "supports", direction: "inbound", label: "supported-by", origin: "frontmatter" },
    ],
    unresolved: [{ target: "Missing", relation: "references", origin: "inline" }],
  });
});

test("parseExplain rejects a shape it does not know", () => {
  assert.throws(() => parseExplain("[]"), B2Error);
  assert.throws(() => parseExplain('{"connections": [{"path": 1}], "unresolved": []}'), B2Error);
  assert.throws(() => parseExplain('{"connections": [], "unresolved": [{}]}'), B2Error);
});

test("parseStatus reads coverage and whether a reindex is running", () => {
  const out = '{"embedded": 3, "total": 4, "reindex_running": true, "reindex_pid": 12}';
  assert.deepEqual(parseStatus(out), { embedded: 3, total: 4, reindexRunning: true, reindexPid: 12 });
  assert.throws(() => parseStatus('{"embedded": "3"}'), B2Error);
});

test("parseLink reads whether the link was new", () => {
  const out = '{"src_path": "a.md", "dst_path": "b", "relation": "supports", "created": false}';
  assert.deepEqual(parseLink(out), { src: "a.md", dst: "b", relation: "supports", created: false });
  assert.throws(() => parseLink("{}"), B2Error);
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

test("classifyFailure names a missing binary and a timeout", () => {
  assert.deepEqual(classifyFailure({ code: "ENOENT" }, "").kind, "missing-binary");
  assert.match(classifyFailure({ code: "ENOENT" }, "").message, /not found/);
  assert.deepEqual(classifyFailure({ killed: true }, "").kind, "timeout");
  assert.match(classifyFailure({ killed: true }, "").message, /too long/);
});

test("classifyFailure reads b2's note-not-found as a note that is not indexed yet", () => {
  const f = classifyFailure({ code: 1 }, "Note not found: 'x.md'. Check the path, and run `b2 reindex` first.\n");
  assert.equal(f.kind, "not-indexed");
  assert.match(f.message, /not indexed yet/);
  assert.match(f.message, /reindex/);
});

test("classifyFailure passes b2's own first line on, and is generic when there is none", () => {
  assert.deepEqual(classifyFailure({ code: 1 }, "Can't edit that frontmatter: inline list.\nmore\n"), {
    kind: "failed",
    message: "Can't edit that frontmatter: inline list.",
  });
  assert.match(classifyFailure({ code: 1 }, "").message, /could not/);
});

test("folderOf is the path without the filename, empty at the vault root", () => {
  assert.equal(folderOf("a/b/c.md"), "a/b");
  assert.equal(folderOf("c.md"), "");
});

test("the real b2 binary serves similar, explain, status and link in the shapes this plugin reads", async () => {
  const bin = process.env.B2_BIN ?? "b2";
  const vault = mkdtempSync(join(tmpdir(), "b2-obsidian-"));
  const env = { ...process.env, B2_EMBEDDER: "fake" };
  try {
    mkdirSync(join(vault, "sub"));
    writeFileSync(
      join(vault, "tea.md"),
      '---\nsupports:\n  - "[[coffee.md]]"\n---\nTea is brewed from leaves. See [[sub/bridge.md]] and [[Missing]].\n',
    );
    writeFileSync(join(vault, "coffee.md"), "Coffee is brewed from roasted beans.\n");
    writeFileSync(join(vault, "sub/bridge.md"), '---\ncontradicts:\n  - "[[tea.md]]"\n---\nBridges carry roads.\n');
    writeFileSync(join(vault, "water.md"), "Water boils at a hundred degrees.\n");
    writeFileSync(join(vault, "-dash.md"), "A note whose name starts with a dash.\n");
    execFileSync(bin, ["-C", vault, "reindex"], { env, stdio: "pipe" });

    const similar = await runSimilar(bin, vault, "tea.md", 5, env);
    assert.deepEqual(similar.map((c) => c.path).sort(), ["-dash.md", "water.md"]);
    assert.ok(similar.every((c) => c.evidence.length > 0));
    assert.equal((await runSimilar(bin, vault, "-dash.md", 1, env)).length, 1);

    const explained = await runExplain(bin, vault, "tea.md", env);
    const edges = explained.connections.map((c) => `${c.direction} ${c.label} ${c.path}`).sort();
    assert.deepEqual(edges, [
      "inbound contradicts sub/bridge.md",
      "outbound references sub/bridge.md",
      "outbound supports coffee.md",
    ]);
    assert.deepEqual(explained.unresolved, [{ target: "Missing", relation: "references", origin: "inline" }]);

    assert.deepEqual(await runStatus(bin, vault, env), { embedded: 5, total: 5, reindexRunning: false, reindexPid: null });

    const linked = await runLink(bin, vault, "tea.md", "water.md", "supports", env);
    assert.equal(linked.created, true);
    assert.equal(linked.relation, "supports");
    assert.match(readFileSync(join(vault, "tea.md"), "utf8"), /supports:\n {2}- "\[\[coffee\.md\]\]"\n {2}- "\[\[water/);
    assert.equal((await runLink(bin, vault, "tea.md", "water.md", "supports", env)).created, false);
    assert.deepEqual((await runSimilar(bin, vault, "tea.md", 5, env)).map((c) => c.path), ["-dash.md"]);

    await assert.rejects(runSimilar(bin, vault, "missing.md", 5, env), (e: unknown) => {
      return e instanceof B2Error && e.kind === "not-indexed";
    });
    await assert.rejects(runSimilar(join(vault, "no-such-b2"), vault, "tea.md", 5, env), (e: unknown) => {
      return e instanceof B2Error && e.kind === "missing-binary";
    });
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
