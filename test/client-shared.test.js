import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// client-shared.js 是一段「函数体」，构建时内联进 client.js；测试用同样的方式加载它。
const { unwrapState, segmentsOf, remainingOf, toneOf, countdown, fmtCredits } = new Function(
  readFileSync(new URL("../client-shared.js", import.meta.url), "utf8"),
)();

const NOW = 1_796_983_320_000; // 距 5h 重置 4h38m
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

test("remaining/tone/countdown helpers", () => {
  assert.equal(remainingOf(9), 91);
  assert.equal(remainingOf(19.25), 80.8);
  assert.equal(countdown(1_797_000_000_000, NOW), "4h38m");
  assert.equal(countdown(NOW + 3 * 86_400_000 + 11 * 3_600_000, NOW), "3d11h");
  assert.equal(countdown(NOW + 3_900_000, NOW), "1h05m");
  assert.equal(countdown(NOW + 12 * 60_000, NOW), "12m");
  assert.equal(countdown(NOW - 1, NOW), "");
  assert.equal(countdown(undefined, NOW), "");
});

test("five colour bands by remaining percentage: red/orange/yellow/lightgreen/green", () => {
  assert.equal(toneOf(100), "green");
  assert.equal(toneOf(92), "green");
  assert.equal(toneOf(91), "lightgreen");
  assert.equal(toneOf(76), "lightgreen");
  assert.equal(toneOf(75), "yellow");
  assert.equal(toneOf(51), "yellow");
  assert.equal(toneOf(50), "orange");
  assert.equal(toneOf(26), "orange");
  assert.equal(toneOf(25), "red");
  assert.equal(toneOf(0), "red");
  assert.equal(toneOf(-1), "red");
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

test("one segment per vendor; MiniMax shows plan + credits, no token-plan line", () => {
  const segs = segmentsOf(view, NOW);
  assert.deepEqual(segs.map((s) => [s.vendor, s.label, s.tone]), [
    ["minimax", "MiniMax", "red"],
    ["zai", "GLM", "lightgreen"],
    ["deepseek", "DeepSeek", "neutral"],
  ]);
  // parts 是 {text, tone} 结构：每个额度/余额单独着色
  assert.deepEqual(segs[0].parts, [
    { text: "5h 55% (4h38m)", tone: "yellow" },
    { text: "7d 15%", tone: "red" },
    { text: "Credits 81万", tone: "neutral" },
  ]);
  assert.deepEqual(segs[1].parts, [
    { text: "5h 91% (1h05m)", tone: "lightgreen" },
    { text: "7d 81%", tone: "lightgreen" },
  ]);
  assert.deepEqual(segs[2].parts, [{ text: "¥69.41", tone: "neutral" }]);
  // 文本形态：多段用 " · " 分隔，单段用空格
  assert.equal(segs[0].text, "MiniMax · 5h 55% (4h38m) · 7d 15% · Credits 81万");
  assert.equal(segs[2].text, "DeepSeek ¥69.41");
});

test("segment tone is the worst window; stale keeps value but is flagged", () => {
  const crit = segmentsOf({ ...view, snapshots: [snap("minimax:plan", [win("5h", 100), win("7d", 50)])] }, NOW);
  assert.equal(crit[0].tone, "red");
  assert.equal(crit[0].parts[0].tone, "red");
  const warn = segmentsOf({ ...view, snapshots: [snap("zai:plan", [win("5h", 50)])] }, NOW);
  assert.equal(warn[0].tone, "orange");
  assert.equal(warn[0].parts[0].tone, "orange");
  const stale = segmentsOf({ ...view, snapshots: [snap("zai:plan", [win("5h", 10)], { stale: true, error: "HTTP 500" })] }, NOW);
  assert.equal(stale[0].tone, "lightgreen");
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
