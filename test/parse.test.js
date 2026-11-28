import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseReading, vendorOfModel } from "../lib/parse.js";

const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8"));

test("minimax plan: general only, percentage-based 5h, no weekly when status=3", () => {
  const r = parseReading("minimax:plan", fixture("minimax-coding-plan.json"));
  assert.deepEqual(r.balances, []);
  assert.equal(r.windows.length, 1);
  assert.equal(r.windows[0].id, "5h");
  assert.equal(r.windows[0].usedPercent, 45);
  assert.equal(r.windows[0].resetsAt, 1795849200000);
});

test("minimax plan: count-based window uses counts, not the lying percent", () => {
  const body = {
    base_resp: { status_code: 0 },
    model_remains: [
      {
        model_name: "general",
        current_interval_total_count: 10,
        current_interval_usage_count: 4,
        current_interval_remaining_percent: 100,
        end_time: 1795849200000,
        current_weekly_status: 1,
        current_weekly_total_count: 100,
        current_weekly_usage_count: 25,
        weekly_end_time: 1795968000000,
      },
    ],
  };
  const r = parseReading("minimax:plan", body);
  assert.deepEqual(r.windows.map((w) => [w.id, w.usedPercent]), [["5h", 40], ["7d", 25]]);
});

test("minimax tokenplan: same shape, general row only", () => {
  const r = parseReading("minimax:tokenplan", fixture("minimax-token-plan.json"));
  assert.deepEqual(r.windows.map((w) => [w.id, w.usedPercent]), [["5h", 45]]);
});

test("minimax credits: balance_breakdown.total_balance, in points", () => {
  const r = parseReading("minimax:credits", fixture("minimax-credits.json"));
  assert.deepEqual(r.balances, [{ amount: 810000, currency: "PTS" }]);
  assert.deepEqual(r.windows, []);
});

test("minimax credits: falls back to remaining_credits, then to bucket sum", () => {
  const top = parseReading("minimax:credits", { remaining_credits: 42 });
  assert.equal(top.balances[0].amount, 42);
  const buckets = parseReading("minimax:credits", {
    balance_breakdown: { buckets: [{ source: 1, balance: 30 }, { source: 3, balance: 12 }] },
  });
  assert.equal(buckets.balances[0].amount, 42);
});

test("minimax credits: error envelope throws, missing balance throws", () => {
  assert.throws(
    () => parseReading("minimax:credits", { base_resp: { status_code: 1004, status_msg: "not login" } }),
    /1004/,
  );
  assert.throws(() => parseReading("minimax:credits", {}), /total_balance/);
});

test("minimax error envelope throws with status text", () => {
  assert.throws(
    () => parseReading("minimax:plan", { base_resp: { status_code: 2012, status_msg: "invalid api key" } }),
    /2012/,
  );
});

test("zai plan: unit 3 -> 5h, unit 6 -> 7d, percentage is used", () => {
  const r = parseReading("zai:plan", fixture("zai-quota.json"));
  assert.deepEqual(r.windows.map((w) => [w.id, w.usedPercent]), [["5h", 9], ["7d", 19]]);
  assert.equal(r.windows[0].resetsAt, 1795862226436);
});

test("zai success:false throws", () => {
  assert.throws(() => parseReading("zai:plan", { success: false, code: 401, msg: "bad key" }), /401/);
});

test("deepseek api balance picks CNY", () => {
  const r = parseReading("deepseek:api", fixture("deepseek-balance.json"));
  assert.deepEqual(r.balances, [{ amount: 69.41, currency: "CNY", granted: 0, toppedUp: 69.41 }]);
});

test("deepseek account balance sums toppedUp and granted", () => {
  const r = parseReading("deepseek:account", fixture("deepseek-account-ready.json"));
  assert.equal(r.balances.length, 1);
  assert.equal(r.balances[0].currency, "CNY");
  assert.equal(r.balances[0].amount, 15.55);
  assert.equal(r.balances[0].granted, 3.21);
  assert.equal(r.balances[0].toppedUp, 12.34);
});

test("deepseek account failed status throws", () => {
  assert.throws(() => parseReading("deepseek:account", { status: "failed" }), /unavailable/i);
});

test("kimi plan: limits[] detail + weekly usage", () => {
  const r = parseReading("kimi:plan", fixture("kimi-usages.json"));
  assert.deepEqual(r.windows.map((w) => [w.id, w.usedPercent]), [["5h", 25], ["7d", 30]]);
});

test("kimi balance: available = cash + voucher, platform key shape", () => {
  const r = parseReading("kimi:balance", fixture("kimi-balance.json"));
  assert.deepEqual(r.balances, [{ amount: 64.99781, currency: "CNY", granted: 14.99891, toppedUp: 49.998898 }]);
  assert.deepEqual(r.windows, []);
});

test("kimi balance: error payload throws", () => {
  assert.throws(() => parseReading("kimi:balance", { error: "invalid_authentication_error" }), /Kimi/i);
});

test("unknown key throws", () => {
  assert.throws(() => parseReading("nope:x", {}), /unknown/i);
});

test("vendorOfModel is case-insensitive", () => {
  assert.equal(vendorOfModel("MiniMax-M3.1-Flash"), "minimax");
  assert.equal(vendorOfModel("glm-5.4"), "zai");
  assert.equal(vendorOfModel("GLM-5.4"), "zai");
  assert.equal(vendorOfModel("kimi-k3.1-pro"), "kimi");
  assert.equal(vendorOfModel("moonshot-v1"), "kimi");
  assert.equal(vendorOfModel("deepseek-flash"), "deepseek");
  assert.equal(vendorOfModel("gpt-x"), null);
  assert.equal(vendorOfModel(undefined), null);
});
