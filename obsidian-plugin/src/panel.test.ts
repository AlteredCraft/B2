import assert from "node:assert/strict";
import { test } from "node:test";

import { B2Error, LINK_VERBS, type Connection, type SimilarCard, type UnresolvedLink } from "./b2.ts";
import {
  CARD_COMMANDS,
  cardActions,
  commandAvailable,
  cardMarkdown,
  navigate,
  panelRows,
  panelSettings,
  panelWideError,
  reselect,
  rowPath,
  type PanelData,
  type Row,
  settle,
  showUngraded,
  similarEmptyText,
  statusLine,
  typedConnections,
} from "./panel.ts";

function card(path: string, z: number | null = null): SimilarCard {
  return { path, title: path.replace(/\.md$/, ""), evidence: "e", passage: null, z };
}

function edge(path: string, relation: string, direction: "outbound" | "inbound" = "outbound"): Connection {
  return { path, title: path, relation, direction, label: relation, origin: "frontmatter" };
}

const dangling: UnresolvedLink = { target: "Missing", relation: "references", origin: "inline" };

function data(): PanelData {
  return {
    connections: {
      ok: true,
      value: { connections: [edge("r.md", "references"), edge("s.md", "supports")], unresolved: [dangling] },
    },
    similar: { ok: true, value: [card("a.md"), card("b.md")] },
  };
}

const keys = (rows: Row[]) => rows.map((r) => r.key);

test("typedConnections drops plain references and keeps every other verb, either way round", () => {
  const all = [
    edge("r.md", "references"),
    edge("s.md", "supports"),
    edge("c.md", "contradicts", "inbound"),
    edge("t.md", "related"),
  ];
  assert.deepEqual(typedConnections(all).map((c) => c.path), ["s.md", "c.md", "t.md"]);
});

test("panelRows lists Connections then Similar, each a head followed by its cards", () => {
  const rows = panelRows(data(), new Set());
  assert.deepEqual(keys(rows), [
    "section:connections",
    "connection:0:s.md",
    "unresolved:0:Missing",
    "section:similar",
    "similar:0:a.md",
    "similar:1:b.md",
  ]);
});

test("a section head counts its cards, and a collapsed section hides them", () => {
  const rows = panelRows(data(), new Set(["connections"]));
  assert.deepEqual(keys(rows), ["section:connections", "section:similar", "similar:0:a.md", "similar:1:b.md"]);
  const head = rows[0];
  assert.ok(head?.kind === "section" && head.count === 2 && head.collapsed);
});

test("a section whose call failed has a head with no count and no cards", () => {
  const d = data();
  d.similar = { ok: false, message: "B2 took too long to answer." };
  const rows = panelRows(d, new Set());
  const head = rows.find((r) => r.key === "section:similar");
  assert.ok(head?.kind === "section" && head.count === null);
  assert.equal(rows[rows.length - 1]?.key, "section:similar");
});

test("arrow keys walk the rows in order and stop at either end", () => {
  const rows = panelRows(data(), new Set());
  assert.deepEqual(navigate(rows, null, "ArrowDown", false), { kind: "select", key: "section:connections" });
  assert.deepEqual(navigate(rows, "connection:0:s.md", "ArrowDown", false), {
    kind: "select",
    key: "unresolved:0:Missing",
  });
  assert.deepEqual(navigate(rows, "connection:0:s.md", "ArrowUp", false), {
    kind: "select",
    key: "section:connections",
  });
  assert.equal(navigate(rows, "section:connections", "ArrowUp", false), null);
  assert.equal(navigate(rows, "similar:1:b.md", "ArrowDown", false), null);
  assert.deepEqual(navigate(rows, "similar:0:a.md", "Home", false), { kind: "select", key: "section:connections" });
  assert.deepEqual(navigate(rows, "section:connections", "End", false), { kind: "select", key: "similar:1:b.md" });
});

test("left and right fold a section head, and right on an open head steps into it", () => {
  const open = panelRows(data(), new Set());
  assert.deepEqual(navigate(open, "section:similar", "ArrowLeft", false), { kind: "fold", section: "similar" });
  assert.deepEqual(navigate(open, "section:similar", "ArrowRight", false), { kind: "select", key: "similar:0:a.md" });
  const closed = panelRows(data(), new Set(["similar"]));
  assert.deepEqual(navigate(closed, "section:similar", "ArrowRight", false), { kind: "unfold", section: "similar" });
  assert.equal(navigate(closed, "section:similar", "ArrowLeft", false), null);
});

test("on a card, right shows the whole passage and left shrinks it, then climbs to the head", () => {
  const rows = panelRows(data(), new Set());
  assert.deepEqual(navigate(rows, "similar:1:b.md", "ArrowRight", false), { kind: "expand-passage" });
  assert.deepEqual(navigate(rows, "similar:1:b.md", "ArrowLeft", true), { kind: "collapse-passage" });
  assert.deepEqual(navigate(rows, "similar:1:b.md", "ArrowLeft", false), { kind: "select", key: "section:similar" });
  assert.deepEqual(navigate(rows, "unresolved:0:Missing", "ArrowLeft", false), {
    kind: "select",
    key: "section:connections",
  });
});

test("a selection whose row is gone falls to the row now at its place", () => {
  const before = panelRows(data(), new Set());
  const d = data();
  d.similar = { ok: true, value: [card("b.md")] };
  const after = panelRows(d, new Set());
  assert.equal(reselect(before, after, "similar:0:a.md"), "similar:0:b.md");
  assert.equal(reselect(before, after, "connection:0:s.md"), "connection:0:s.md");
  assert.equal(reselect(before, after, null), null);
});

test("a selection follows its note when the note moves within the section", () => {
  const before = panelRows(data(), new Set());
  const d = data();
  d.similar = { ok: true, value: [card("c.md"), card("a.md")] };
  const after = panelRows(d, new Set());
  assert.equal(reselect(before, after, "similar:0:a.md"), "similar:1:a.md");
});

test("an emptied panel keeps a selection on the last row there is", () => {
  const before = panelRows(data(), new Set());
  const d = data();
  d.similar = { ok: true, value: [] };
  const after = panelRows(d, new Set());
  assert.equal(reselect(before, after, "similar:1:b.md"), "section:similar");
});

test("similar cards carry every action, a connection opens and inserts, a dangling link has none", () => {
  const rows = panelRows(data(), new Set());
  const find = (key: string) => rows.find((r) => r.key === key) as Row;
  assert.deepEqual(cardActions(find("similar:0:a.md")), { open: true, link: true, insert: true });
  assert.deepEqual(cardActions(find("connection:0:s.md")), { open: true, link: false, insert: true });
  assert.deepEqual(cardActions(find("unresolved:0:Missing")), { open: false, link: false, insert: false });
  assert.deepEqual(cardActions(find("section:similar")), { open: false, link: false, insert: false });
  assert.equal(rowPath(find("connection:0:s.md")), "s.md");
  assert.equal(rowPath(find("unresolved:0:Missing")), null);
});

test("every card action is also a command, available only where the card offers it", () => {
  const rows = panelRows(data(), new Set());
  const find = (key: string) => rows.find((r) => r.key === key) ?? null;
  const ids = CARD_COMMANDS.map((c) => c.id);
  for (const verb of LINK_VERBS) assert.ok(ids.includes(`link-selected-as-${verb}`));
  for (const kind of ["open", "insert", "menu"]) assert.ok(CARD_COMMANDS.some((c) => c.command.kind === kind));

  const linkSupports = { kind: "link", verb: "supports" } as const;
  assert.equal(commandAvailable(find("similar:0:a.md"), linkSupports), true);
  assert.equal(commandAvailable(find("connection:0:s.md"), linkSupports), false);
  assert.equal(commandAvailable(find("connection:0:s.md"), { kind: "insert" }), true);
  assert.equal(commandAvailable(find("unresolved:0:Missing"), { kind: "open", newTab: false }), false);
  assert.equal(commandAvailable(find("unresolved:0:Missing"), { kind: "menu" }), false);
  assert.equal(commandAvailable(find("section:similar"), { kind: "menu" }), false);
  assert.equal(commandAvailable(null, { kind: "insert" }), false);
});

test("cardMarkdown renders the raw passage when b2 serves one, without loading embeds", () => {
  const c = { ...card("a.md"), passage: "# Head\n\nSee ![[img.png]] and ![alt](x.png).", evidence: "# Head See" };
  assert.equal(cardMarkdown(c), "# Head\n\nSee [[img.png]] and [alt](x.png).");
});

test("cardMarkdown falls back to the flattened evidence when there is no passage", () => {
  assert.equal(cardMarkdown({ ...card("a.md"), evidence: "# Head ## Sub text" }), "Head · Sub text");
  assert.equal(cardMarkdown({ ...card("a.md"), passage: "", evidence: "plain" }), "plain");
});

test("settle turns a call's outcome into a result carrying b2's message", () => {
  assert.deepEqual(settle({ status: "fulfilled", value: 3 }), { ok: true, value: 3 });
  assert.deepEqual(settle({ status: "rejected", reason: new B2Error("timeout", "B2 took too long to answer.") }), {
    ok: false,
    message: "B2 took too long to answer.",
  });
  assert.deepEqual(settle({ status: "rejected", reason: "boom" }), { ok: false, message: "B2 could not answer." });
});

test("a missing binary or an unindexed note fills the panel; any other failure stays in its section", () => {
  const missing = new B2Error("missing-binary", "The b2 command was not found.");
  const unindexed = new B2Error("not-indexed", "This note is not indexed yet.");
  assert.equal(panelWideError({ status: "rejected", reason: missing }), "The b2 command was not found.");
  assert.equal(panelWideError({ status: "rejected", reason: unindexed }), "This note is not indexed yet.");
  assert.equal(panelWideError({ status: "rejected", reason: new B2Error("timeout", "slow") }), null);
  assert.equal(panelWideError({ status: "fulfilled", value: [] }), null);
});

test("panelSettings reads the five settings by name and defaults each one it cannot read", () => {
  assert.deepEqual(panelSettings({}), {
    binaryPath: "",
    similarLimit: 10,
    followActiveNote: true,
    showExcerpt: true,
    showStrength: true,
  });
  assert.deepEqual(
    panelSettings({
      binaryPath: "/opt/b2",
      similarLimit: 4,
      followActiveNote: false,
      showExcerpt: false,
      showStrength: false,
      limit: 99,
    }),
    { binaryPath: "/opt/b2", similarLimit: 4, followActiveNote: false, showExcerpt: false, showStrength: false },
  );
  assert.equal(panelSettings({ similarLimit: 0 }).similarLimit, 1);
  assert.equal(panelSettings({ similarLimit: 400 }).similarLimit, 30);
  assert.equal(panelSettings({ similarLimit: "7" }).similarLimit, 10);
  assert.equal(panelSettings(null).showExcerpt, true);
});

test("the ungraded notice shows only when there are candidates and none carries a z", () => {
  assert.equal(showUngraded([]), false);
  assert.equal(showUngraded([card("a.md"), card("b.md")]), true);
  assert.equal(showUngraded([card("a.md"), card("b.md", 2.1)]), false);
});

test("an empty Similar list says why it is empty", () => {
  assert.match(similarEmptyText(null), /stored vectors/);
  assert.match(similarEmptyText({ embedded: 0, total: 9, reindexRunning: false, reindexPid: null }), /No notes are embedded/);
  assert.match(similarEmptyText({ embedded: 0, total: 9, reindexRunning: true, reindexPid: null }), /reindex is running/);
  assert.match(similarEmptyText({ embedded: 9, total: 9, reindexRunning: false, reindexPid: null }), /stored vectors/);
});

test("the status line reads coverage as embedded over total", () => {
  assert.equal(statusLine({ embedded: 941, total: 941, reindexRunning: false, reindexPid: null }).text, "B2 941/941");
  assert.match(statusLine({ embedded: 941, total: 941, reindexRunning: false, reindexPid: null }).tooltip, /All 941 notes/);
  assert.match(statusLine({ embedded: 900, total: 941, reindexRunning: false, reindexPid: null }).tooltip, /900 of 941/);
  assert.match(statusLine({ embedded: 0, total: 941, reindexRunning: false, reindexPid: null }).tooltip, /No notes are embedded/);
  assert.equal(statusLine({ embedded: 0, total: 0, reindexRunning: false, reindexPid: null }).text, "B2 not indexed");
  assert.equal(statusLine({ embedded: 3, total: 9, reindexRunning: true, reindexPid: null }).text, "B2 indexing 3/9");
});
