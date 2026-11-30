import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_SETTINGS, readSettings, sanitizeSettings, settingsPath, writeSettings } from "../lib/settings.js";

function home() {
  const dir = mkdtempSync(join(tmpdir(), "usage-bar-settings-"));
  return { dir, deps: { dshHome: dir } };
}

test("settings live under the plugin's own directory in the DSH home", () => {
  const { dir, deps } = home();
  try {
    assert.equal(settingsPath(deps), join(dir, "usage-bar", "settings.json"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("sanitizeSettings keeps only known fields", () => {
  const clean = sanitizeSettings({ disabledVendors: ["kimi"], customVendors: [{ id: "a" }], evil: "x" });
  assert.deepEqual(clean, { disabledVendors: ["kimi"], customVendors: [{ id: "a" }] });
  assert.deepEqual(sanitizeSettings({ disabledVendors: "kimi" }), { disabledVendors: [], customVendors: [] });
  assert.deepEqual(sanitizeSettings(null), { disabledVendors: [], customVendors: [] });
});

test("missing settings file yields the defaults and no issue", () => {
  const { dir, deps } = home();
  try {
    const { settings, issues } = readSettings(deps);
    assert.deepEqual(settings, DEFAULT_SETTINGS);
    assert.deepEqual(issues, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a corrupt settings file is reported as an issue instead of crashing", () => {
  const { dir, deps } = home();
  try {
    mkdirSync(join(dir, "usage-bar"), { recursive: true });
    writeFileSync(settingsPath(deps), "{not json");
    const { settings, issues } = readSettings(deps);
    assert.deepEqual(settings, DEFAULT_SETTINGS);
    assert.equal(issues.length, 1);
    assert.match(issues[0], /settings file is unreadable/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("writeSettings persists JSON with owner-only permissions and readSettings reads it back", () => {
  const { dir, deps } = home();
  try {
    const path = writeSettings({ disabledVendors: ["kimi"], customVendors: [] }, deps);
    assert.equal(path, settingsPath(deps));
    assert.equal(statSync(path).mode & 0o777, 0o600);
    assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), { disabledVendors: ["kimi"], customVendors: [] });
    const { settings, issues } = readSettings(deps);
    assert.deepEqual(settings.disabledVendors, ["kimi"]);
    assert.deepEqual(issues, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
