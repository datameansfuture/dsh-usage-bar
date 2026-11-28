import test from "node:test";
import assert from "node:assert/strict";
import { SOURCES, sourceOf } from "../lib/sources.js";

test("sources: four vendors with fixed ids", () => {
  assert.deepEqual(SOURCES.map((s) => s.id), ["deepseek", "minimax", "zai", "kimi"]);
  assert.equal(sourceOf("nope"), undefined);
});

test("minimax: coding plan only; credits only when a console cookie is given", () => {
  const plain = sourceOf("minimax").requests("sk-test");
  assert.deepEqual(plain.map((r) => r.key), ["minimax:plan"]);
  assert.equal(plain[0].url, "https://api.minimaxi.com/v1/api/openplatform/coding_plan/remains");
  assert.equal(plain[0].headers.authorization, "Bearer sk-test");

  const withCookie = sourceOf("minimax").requests("sk-test", "session=abc");
  assert.deepEqual(withCookie.map((r) => r.key), ["minimax:plan", "minimax:credits"]);
  assert.equal(withCookie[1].url, "https://api.minimaxi.com/backend/account/token_plan_credit");
  assert.equal(withCookie[1].headers.cookie, "session=abc");
  // cookie 本身是敏感信息，错误信息里要能抹掉
  assert.equal(withCookie[1].secret, "session=abc");
});

test("zai: raw key in Authorization, no Bearer", () => {
  const [r] = sourceOf("zai").requests("key-zai");
  assert.equal(r.url, "https://open.bigmodel.cn/api/monitor/usage/quota/limit");
  assert.equal(r.headers.authorization, "key-zai");
});

test("deepseek: user/balance with Bearer", () => {
  const [r] = sourceOf("deepseek").requests("sk-ds");
  assert.equal(r.key, "deepseek:api");
  assert.equal(r.url, "https://api.deepseek.com/user/balance");
  assert.equal(r.headers.authorization, "Bearer sk-ds");
});

test("kimi: pay-as-you-go balance endpoint (not the coding-plan usages one)", () => {
  const reqs = sourceOf("kimi").requests("sk-ms-test");
  assert.deepEqual(reqs.map((r) => r.key), ["kimi:balance"]);
  assert.equal(reqs[0].url, "https://api.moonshot.cn/v1/users/me/balance");
  assert.equal(reqs[0].headers.authorization, "Bearer sk-ms-test");
});

test("every source lists credential refs, zai first ref is Z_AI_API_KEY", () => {
  for (const s of SOURCES) assert.ok(s.refs.length > 0, s.id);
  assert.equal(sourceOf("zai").refs[0], "Z_AI_API_KEY");
  assert.equal(sourceOf("minimax").refs[0], "MINIMAX_API_KEY");
});

test("cookie 端点带 5~50 分钟随机冷却窗口，开放平台端点不带", () => {
  const reqs = sourceOf("minimax").requests("sk-test", "session=abc");
  const credits = reqs.find((r) => r.key === "minimax:credits");
  const plan = reqs.find((r) => r.key === "minimax:plan");
  assert.deepEqual(credits.throttle, { minMs: 5 * 60_000, maxMs: 50 * 60_000 });
  assert.equal(plan.throttle, undefined);
});
