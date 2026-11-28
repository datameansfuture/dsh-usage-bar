import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const { unwrapState, segmentsOf, toneOf, countdown, fmtCredits } = new Function(
  readFileSync(new URL("../client-shared.js", import.meta.url), "utf8"),
)();

const NOW = 1_796_983_320_000;
const snap = (key, windows, extra = {}) => ({ key, status: "ready", balances: [], windows, fetchedAt: 1, ...extra });
const win = (id, usedPercent, resetsAt) => ({ id, usedPercent, ...(resetsAt === undefined ? {} : { resetsAt }) });

const view = {
  sources: [{ id: "deepseek", label: "DeepSeek" }, { id: "minimax", label: "MiniMax" }, { id: "zai", label: "GLM" }, { id: "kimi", label: "Kimi" }],
  snapshots: [
    snap("deepseek:account", [], { balances: [{ amount: 69.41, currency: "CNY" }] }),
    snap("minimax:plan", [win("5h", 45, 1_797_000_000_000), win("7d", 85)]),
    snap("minimax:credits", [], { balances: [{ amount: 810000, currency: "PTS" }] }),
    snap("zai:plan", [win("5h", 9, NOW + 3_900_000), win("7d", 19)]),
  ],
  checkedAt: 1,
};

test("countdown helpers", () => {
  assert.equal(countdown(1_797_000_000_000, NOW), "4h38m");
  assert.equal(countdown(NOW + 3 * 86_400_000 + 11 * 3_600_000, NOW), "3d11h");
  assert.equal(countdown(NOW + 3_900_000, NOW), "1h05m");
  assert.equal(countdown(NOW + 12 * 60_000, NOW), "12m");
  assert.equal(countdown(NOW - 1, NOW), "");
  assert.equal(countdown(undefined, NOW), "");
});

// 用户 2026-11-28 定稿：百分比显示「已用」；已用越高越红。
// 0-25 深绿 / 25-50 浅绿 / 50-75 黄 / 75-91 橙 / 91-100 红。
test("five colour bands by USED percentage: green/lightgreen/yellow/orange/red", () => {
  assert.equal(toneOf(0), "green");
  assert.equal(toneOf(25), "green");
  assert.equal(toneOf(26), "lightgreen");
  assert.equal(toneOf(50), "lightgreen");
  assert.equal(toneOf(51), "yellow");
  assert.equal(toneOf(75), "yellow");
  assert.equal(toneOf(76), "orange");
  assert.equal(toneOf(91), "orange");
  assert.equal(toneOf(92), "red");
  assert.equal(toneOf(100), "red");
});

test("credits are shown in ten-thousands", () => {
  assert.equal(fmtCredits(810000), "81万");
  assert.equal(fmtCredits(812345), "81.2万");
  assert.equal(fmtCredits(9999), "1万");
});

test("vendor order is fixed (MiniMax, GLM, DeepSeek, Kimi) and ignores the current model", () => {
  const segs = segmentsOf(view, NOW);
  assert.deepEqual(segs.map((s) => s.vendor), ["minimax", "zai", "deepseek"]);
});

test("windows display USED percent; MiniMax shows plan + credits, no token-plan line", () => {
  const segs = segmentsOf(view, NOW);
  assert.deepEqual(segs.map((s) => [s.vendor, s.label, s.tone]), [
    ["minimax", "MiniMax", "orange"],
    ["zai", "GLM", "green"],
    ["deepseek", "DeepSeek", "neutral"],
  ]);
  assert.deepEqual(segs[0].parts, [
    { text: "5h 45% (4h38m)", tone: "lightgreen" },
    { text: "7d 85%", tone: "orange" },
    { text: "Credits 81万", tone: "neutral" },
  ]);
  assert.deepEqual(segs[1].parts, [
    { text: "5h 9% (1h05m)", tone: "green" },
    { text: "7d 19%", tone: "green" },
  ]);
  assert.deepEqual(segs[2].parts, [{ text: "¥69.41", tone: "neutral" }]);
  assert.equal(segs[0].text, "MiniMax · 5h 45% (4h38m) · 7d 85% · Credits 81万");
  assert.equal(segs[2].text, "DeepSeek ¥69.41");
});

test("segment tone is the worst window; stale keeps value but is flagged", () => {
  const crit = segmentsOf({ ...view, snapshots: [snap("minimax:plan", [win("5h", 100), win("7d", 50)])] }, NOW);
  assert.equal(crit[0].tone, "red");
  assert.equal(crit[0].parts[0].tone, "red");
  const mid = segmentsOf({ ...view, snapshots: [snap("zai:plan", [win("5h", 75)])] }, NOW);
  assert.equal(mid[0].tone, "yellow");
  assert.equal(mid[0].parts[0].tone, "yellow");
  const stale = segmentsOf({ ...view, snapshots: [snap("zai:plan", [win("5h", 10)], { stale: true, error: "HTTP 500" })] }, NOW);
  assert.equal(stale[0].tone, "green");
  assert.equal(stale[0].stale, true);
  assert.equal(stale[0].error, "HTTP 500");
});

test("a vendor whose every snapshot failed shows an error marker with the first message", () => {
  const segs = segmentsOf({ ...view, snapshots: [{ key: "zai:plan", status: "error", error: "HTTP 401", fetchedAt: 1 }] }, NOW);
  assert.deepEqual(segs, [{
    vendor: "zai",
    label: "GLM",
    parts: [{ text: "!", tone: "err" }],
    sep: " ",
    text: "GLM !",
    tone: "err",
    stale: false,
    error: "HTTP 401",
  }]);
});

test("USD balances are labelled; empty view yields no segments", () => {
  const segs = segmentsOf({ ...view, snapshots: [snap("deepseek:api", [], { balances: [{ amount: 3, currency: "USD" }] })] }, NOW);
  assert.deepEqual(segs[0].parts, [{ text: "$3.00", tone: "neutral" }]);
  assert.equal(segs[0].text, "DeepSeek $3.00");
  assert.deepEqual(segmentsOf({ sources: [], snapshots: [], checkedAt: 0 }, NOW), []);
});

test("unwrapState: RPC envelope -> view, error surface", () => {
  const view = { sources: [], snapshots: [] };
  assert.deepEqual(unwrapState({ ok: true, value: view }), { ok: true, view });
  assert.deepEqual(unwrapState({ ok: false, error: { message: "boom" } }), { ok: false, error: "boom" });
  assert.deepEqual(unwrapState({ ok: false, error: "plain" }), { ok: false, error: "plain" });
  assert.deepEqual(unwrapState(undefined), { ok: false, error: "remote error" });
});
