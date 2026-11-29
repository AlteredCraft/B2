import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  ReindexRunner,
  cancelReindex,
  checkBinary,
  describeStatus,
  parseReindexReport,
  reindexArgs,
  reindexResultLine,
} from "./b2index.ts";
import { parseStatus, runStatus } from "./b2.ts";

const BIN = process.env.B2_BIN ?? "b2";
const ENV = { ...process.env, B2_EMBEDDER: "fake" };

function tempVault(): string {
  const vault = mkdtempSync(join(tmpdir(), "b2-obsidian-index-"));
  writeFileSync(join(vault, "tea.md"), "Tea is brewed from leaves in hot water.\n");
  writeFileSync(join(vault, "coffee.md"), "Coffee is brewed from roasted beans.\n");
  return vault;
}

// Captured from `b2 -C <vault> status --json` against a two-note vault.
const STATUS_ALL = `{
  "embedded": 2,
  "total": 2,
  "reindex_running": false,
  "reindex_pid": null
}`;

test("parseStatus reads b2 status --json", () => {
  assert.deepEqual(parseStatus(STATUS_ALL), {
    embedded: 2,
    total: 2,
    reindexRunning: false,
    reindexPid: null,
  });
  assert.deepEqual(
    parseStatus('{"embedded":1,"total":3,"reindex_running":true,"reindex_pid":4242}'),
    { embedded: 1, total: 3, reindexRunning: true, reindexPid: 4242 },
  );
});

test("parseStatus rejects output it cannot read", () => {
  assert.throws(() => parseStatus("not json"), /could not read/);
  assert.throws(() => parseStatus("[]"), /could not read/);
  assert.throws(() => parseStatus('{"embedded":"2","total":2}'), /could not read/);
});

test("describeStatus: an empty index says nothing is indexed yet", () => {
  const d = describeStatus({ embedded: 0, total: 0, reindexRunning: false, reindexPid: null });
  assert.equal(d.coverage, "No notes indexed yet.");
  assert.match(d.ranking, /off/);
  assert.equal(d.running, null);
});

test("describeStatus: nothing embedded is keyword-only", () => {
  const d = describeStatus({ embedded: 0, total: 5, reindexRunning: false, reindexPid: null });
  assert.equal(d.coverage, "0 of 5 notes embedded.");
  assert.match(d.ranking, /keyword/);
});

test("describeStatus: partial coverage counts the notes still keyword-only", () => {
  const d = describeStatus({ embedded: 3, total: 5, reindexRunning: false, reindexPid: null });
  assert.equal(d.coverage, "3 of 5 notes embedded.");
  assert.match(d.ranking, /partly live.*2 notes/);
});

test("describeStatus: full coverage is live, and one note is singular", () => {
  const d = describeStatus(parseStatus(STATUS_ALL));
  assert.equal(d.coverage, "2 of 2 notes embedded.");
  assert.match(d.ranking, /live for every note/);
  const one = describeStatus({ embedded: 1, total: 1, reindexRunning: false, reindexPid: null });
  assert.equal(one.coverage, "1 of 1 note embedded.");
  const partOne = describeStatus({ embedded: 1, total: 2, reindexRunning: false, reindexPid: null });
  assert.match(partOne.ranking, /1 note is/);
});

test("describeStatus: a running reindex is reported", () => {
  const d = describeStatus({ embedded: 1, total: 2, reindexRunning: true, reindexPid: 9 });
  assert.equal(d.running, "A reindex is running.");
});

// Captured from `b2 -C <vault> reindex --json`.
const REPORT = `{
  "indexed": 302,
  "embedded": 300,
  "cancelled": false,
  "skipped": [],
  "notes_pruned": 0,
  "resources_indexed": 0,
  "resources_pruned": 0
}`;

test("reindexResultLine reports notes indexed and embedded", () => {
  assert.equal(reindexResultLine(parseReindexReport(REPORT)), "Indexed 302 notes and embedded 300.");
});

test("reindexResultLine: nothing to embed, pruned notes, skipped files", () => {
  const r = parseReindexReport(
    JSON.stringify({
      indexed: 1,
      embedded: 0,
      cancelled: false,
      skipped: [{ path: "a.md", reason: "x" }, { path: "b.md", reason: "y" }],
      notes_pruned: 3,
    }),
  );
  assert.equal(
    reindexResultLine(r),
    "Indexed 1 note. Nothing needed embedding. Removed 3 deleted notes from the index. 2 files could not be read.",
  );
});

test("reindexResultLine: a cancelled run says the index is usable and how to finish", () => {
  const r = parseReindexReport(JSON.stringify({ indexed: 10, embedded: 4, cancelled: true, skipped: [] }));
  assert.match(reindexResultLine(r), /^Cancelled after embedding 4 of the notes that needed it\./);
  assert.match(reindexResultLine(r), /Reindex again to finish/);
});

test("parseReindexReport rejects output it cannot read", () => {
  assert.throws(() => parseReindexReport("Indexed 2 notes"), /could not read/);
  assert.throws(() => parseReindexReport('{"embedded": 1}'), /could not read/);
});

test("reindexArgs names the vault explicitly and asks for JSON", () => {
  assert.deepEqual(reindexArgs("/v"), ["-C", "/v", "reindex", "--json"]);
  assert.deepEqual(reindexArgs("/v", true), ["-C", "/v", "reindex", "--cancel", "--json"]);
});

test("checkBinary returns the version line of the real binary", async () => {
  assert.match(await checkBinary(BIN, ENV), /^b2 \d+\.\d+\.\d+$/);
});

test("checkBinary says plainly when the binary is missing", async () => {
  await assert.rejects(checkBinary("/nonexistent/b2", ENV), /not found/);
});

test("runStatus reads the real binary's status for a temp vault", async () => {
  const vault = tempVault();
  try {
    assert.deepEqual(await runStatus(BIN, vault, ENV), {
      embedded: 0,
      total: 0,
      reindexRunning: false,
      reindexPid: null,
    });
    execFileSync(BIN, ["-C", vault, "reindex"], { env: ENV, stdio: "pipe" });
    const after = await runStatus(BIN, vault, ENV);
    assert.equal(after.total, 2);
    assert.equal(after.embedded, 2);
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

test("the reindex runner starts a reindex, refuses a second, and reports the result on exit", async () => {
  const vault = tempVault();
  try {
    const runner = new ReindexRunner();
    const seen: boolean[] = [];
    runner.onChange(() => seen.push(runner.running));

    const first = runner.start(BIN, vault, ENV);
    assert.ok(first, "the first start runs");
    assert.equal(runner.running, true);
    assert.equal(runner.start(BIN, vault, ENV), null, "a second start while running is refused");

    const outcome = await first;
    assert.deepEqual(outcome, { ok: true, message: "Indexed 2 notes and embedded 2." });
    assert.equal(runner.running, false);
    assert.deepEqual(runner.last, outcome);
    assert.deepEqual(seen, [true, false]);

    const again = runner.start(BIN, vault, ENV);
    assert.ok(again, "a new run can start once the last one exited");
    assert.deepEqual(await again, { ok: true, message: "Indexed 2 notes. Nothing needed embedding." });
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

test("stopping the runner interrupts the run and reports it as cancelled, not failed", async () => {
  const vault = tempVault();
  try {
    const runner = new ReindexRunner();
    const run = runner.start(BIN, vault, ENV);
    runner.stop();
    const outcome = await run;
    assert.equal(outcome?.ok, true);
    assert.match(outcome?.message ?? "", /^Cancelled/);
    assert.equal(runner.running, false);
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

test("the reindex runner reports a missing binary as a failure, not a crash", async () => {
  const runner = new ReindexRunner();
  const outcome = await runner.start("/nonexistent/b2", tmpdir(), ENV);
  assert.equal(outcome?.ok, false);
  assert.match(outcome?.message ?? "", /not found/);
  assert.equal(runner.running, false);
});

test("the reindex runner passes on b2's own message when the run fails", async () => {
  const vault = tempVault();
  try {
    // A file where `.b2/` must go makes the real binary fail before it indexes anything.
    writeFileSync(join(vault, ".b2"), "not a folder");
    const outcome = await new ReindexRunner().start(BIN, vault, ENV);
    assert.equal(outcome?.ok, false);
    assert.match(outcome?.message ?? "", /check the vault path/);
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

test("cancel with no reindex running passes on b2's message", async () => {
  const vault = tempVault();
  try {
    await assert.rejects(cancelReindex(BIN, vault, ENV), /No reindex is running/);
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});
