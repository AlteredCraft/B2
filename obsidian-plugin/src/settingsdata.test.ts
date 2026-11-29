import assert from "node:assert/strict";
import { test } from "node:test";

import { DEFAULTS, SIMILAR_LIMIT, binaryPathDesc, loadSettings, rangeText } from "./settingsdata.ts";

test("nothing saved loads the defaults with no notices", () => {
  for (const saved of [null, undefined]) {
    const { settings, notices } = loadSettings(saved);
    assert.deepEqual(settings, DEFAULTS);
    assert.deepEqual(notices, {});
  }
});

test("the spike's saved {binaryPath, limit} keeps both values", () => {
  const { settings, notices } = loadSettings({ binaryPath: "/opt/b2", limit: 7 });
  assert.deepEqual(settings, { ...DEFAULTS, binaryPath: "/opt/b2", similarLimit: 7 });
  assert.deepEqual(notices, {});
});

test("a current similarLimit wins over a leftover spike limit", () => {
  assert.equal(loadSettings({ limit: 7, similarLimit: 12 }).settings.similarLimit, 12);
});

test("unknown keys are dropped", () => {
  const { settings } = loadSettings({ binaryPath: "", theme: "dark", limit: 5 });
  assert.deepEqual(Object.keys(settings).sort(), Object.keys(DEFAULTS).sort());
});

test("every current key round-trips", () => {
  const saved = {
    binaryPath: "/usr/local/bin/b2",
    similarLimit: 20,
    followActiveNote: false,
    showExcerpt: false,
    showStrength: false,
  };
  assert.deepEqual(loadSettings(saved), { settings: saved, notices: {} });
});

test("a value of the wrong type falls back to its default and says so", () => {
  const { settings, notices } = loadSettings({
    binaryPath: 42,
    similarLimit: "lots",
    followActiveNote: "yes",
  });
  assert.equal(settings.binaryPath, DEFAULTS.binaryPath);
  assert.equal(settings.similarLimit, DEFAULTS.similarLimit);
  assert.equal(settings.followActiveNote, DEFAULTS.followActiveNote);
  assert.match(notices.similarLimit ?? "", /default \(10\)/);
  assert.match(notices.followActiveNote ?? "", /default \(on\)/);
  assert.match(notices.binaryPath ?? "", /default/);
  assert.equal(notices.showExcerpt, undefined);
});

test("a number outside the range is clamped to the nearest end and says so", () => {
  const high = loadSettings({ similarLimit: 500 });
  assert.equal(high.settings.similarLimit, SIMILAR_LIMIT.max);
  assert.match(high.notices.similarLimit ?? "", /500.*1 to 30.*30 is in use/);

  const low = loadSettings({ similarLimit: 0 });
  assert.equal(low.settings.similarLimit, SIMILAR_LIMIT.min);
});

test("a fractional number is rounded, and non-finite numbers fall back to the default", () => {
  assert.equal(loadSettings({ similarLimit: 4.6 }).settings.similarLimit, 5);
  assert.equal(loadSettings({ similarLimit: Number.NaN }).settings.similarLimit, DEFAULTS.similarLimit);
  assert.equal(
    loadSettings({ similarLimit: Number.POSITIVE_INFINITY }).settings.similarLimit,
    DEFAULTS.similarLimit,
  );
});

test("saved data that is not an object loads the defaults", () => {
  for (const saved of ["text", 3, [1, 2]]) {
    assert.deepEqual(loadSettings(saved).settings, DEFAULTS);
  }
});

test("loading never shares the defaults object", () => {
  const { settings } = loadSettings(null);
  settings.similarLimit = 3;
  assert.equal(DEFAULTS.similarLimit, 10);
});

test("rangeText states the range and the default", () => {
  assert.equal(rangeText({ min: 1, max: 30 }, 10), "From 1 to 30. Default 10.");
});

test("binaryPathDesc names the folders searched and what was found there", () => {
  assert.equal(
    binaryPathDesc("", "/Users/me/.cargo/bin/b2"),
    "Leave empty to look in ~/bin, ~/.cargo/bin, /opt/homebrew/bin and /usr/local/bin. Found /Users/me/.cargo/bin/b2.",
  );
  assert.match(binaryPathDesc("", null), /Not found in any of them, so set the path here\.$/);
  assert.match(binaryPathDesc("/opt/b2", "/Users/me/bin/b2"), /\/usr\/local\/bin\.$/);
});
