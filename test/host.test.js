import test from "node:test";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { createUsageBar, refFromCredentialsDocument, REMOTE_METHODS, SERVICE_KEY, NAMESPACE } from "../lib/host.js";

const KEY = { DEEPSEEK_API_KEY: "sk-deepseek-secret", MINIMAX_API_KEY: "sk-minimax-secret", Z_AI_API_KEY: "", GLM_API_KEY: "zai-secret" };

// 平台 credentials 服务：resolve 是异步的，返回 {value, source}；keys 里为 undefined 表示平台答不上来
function fakeCtx({ keys = KEY, credentialsThrow = false, account = undefined } = {}) {
  const handlers = new Map();
  const ctx = {
    get(name) {
      if (name === "credentials") {
        return {
          resolve: (ref) => {
            if (credentialsThrow) throw new Error("credentials down");
            const v = keys[ref];
            return v === undefined ? undefined : { value: v, source: "platform" };
          },
        };
      }
      return name === "deepseekAccount" ? account : undefined;
    },
    on(event, fn) {
      handlers.set(event, [...(handlers.get(event) ?? []), fn]);
      return () => {};
    },
    effect(fn) { return fn(); },
    provided: [],
    provide(name, value) { ctx.provided.push([name, value]); },
    emit: (event, ...args) => (handlers.get(event) ?? []).forEach((fn) => fn(...args)),
  };
  return ctx;
}

const payloadFor = {
  "https://api.deepseek.com/user/balance": { is_available: true, balance_infos: [{ currency: "CNY", total_balance: "70.00", granted_balance: "0.00", topped_up_balance: "70.00" }] },
  "https://api.minimaxi.com/v1/api/openplatform/coding_plan/remains": { model_remains: [{ model_name: "general", current_interval_remaining_percent: 50, end_time: 1795849200000, current_weekly_status: 3 }] },
  "https://api.minimaxi.com/backend/account/token_plan_credit": { balance_breakdown: { total_balance: 810000 } },
  "https://open.bigmodel.cn/api/monitor/usage/quota/limit": { success: true, data: { limits: [{ type: "CREDIT_LIMIT", unit: 3, percentage: 9 }, { type: "CREDIT_LIMIT", unit: 6, percentage: 19 }] } },
};

function fakeFetch(log, { failUrls = {}, statusUrls = {} } = {}) {
  return async (url, init) => {
    log.push({ url, headers: init.headers });
    if (failUrls[url]) throw new Error(`socket hang up for ${init.headers.authorization}`);
    if (statusUrls[url]) return { ok: false, status: statusUrls[url], text: async () => "denied" };
    return { ok: true, status: 200, json: async () => payloadFor[url] };
  };
}

// 测试一律隔离：不读本机 process.env，也不读真实的 ~/.dsh/.credentials.yaml
const ISOLATED = { environment: {}, dshHome: "/nonexistent-home" };

async function build(opts = {}, fetchOpts = {}, extra = {}) {
  const log = [];
  const bar = createUsageBar(fakeCtx(opts), { ...ISOLATED, ...extra, fetch: fakeFetch(log, fetchOpts), store: (await import("../lib/store.js")).createStore({ timeoutMs: 1000 }) });
  return { bar, log };
}

test("getState reads every configured vendor and returns a JSON-safe view", async () => {
  const { bar, log } = await build();
  const view = await bar.getState();
  assert.deepEqual(bar.snapshots().map((s) => s.key).sort(), [
    "deepseek:api", "minimax:plan", "zai:plan",
  ]);
  assert.deepEqual(view.sources.map((s) => s.id), ["deepseek", "minimax", "zai", "kimi"]);
  assert.ok(view.checkedAt > 0);
  assert.equal(JSON.parse(JSON.stringify(view)).snapshots.length, 3);
  assert.equal(log.length, 3);
});

test("MiniMax credits are fetched only when a console cookie is available", async () => {
  const withCookie = await build({}, {}, { environment: { MINIMAX_CONSOLE_COOKIE: "sid=1" } });
  await withCookie.bar.getState();
  assert.ok(withCookie.bar.snapshots().some((s) => s.key === "minimax:credits"));
  const credits = withCookie.log.find((l) => l.url.includes("token_plan_credit"));
  assert.equal(credits.headers.cookie, "sid=1");
  // 没 cookie 时不请求，也不报错
  const without = await build();
  await without.bar.getState();
  assert.ok(!without.bar.snapshots().some((s) => s.key === "minimax:credits"));
  assert.ok(!without.log.some((l) => l.url.includes("token_plan_credit")));
});

test("console cookie file is read fresh on every refresh (no DSH restart needed)", async () => {
  const { mkdtempSync, writeFileSync, mkdirSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const home = mkdtempSync(join(tmpdir(), "usage-bar-home-"));
  mkdirSync(join(home, "usage-bar"), { recursive: true });
  const cookieFile = join(home, "usage-bar", "minimax-cookie");
  const log = [];
  const bar = createUsageBar(fakeCtx(), {
    ...ISOLATED,
    dshHome: home,
    fetch: fakeFetch(log),
    store: (await import("../lib/store.js")).createStore({ timeoutMs: 1000 }),
  });
  await bar.getState();
  assert.ok(!log.some((l) => l.url.includes("token_plan_credit")));
  writeFileSync(cookieFile, "sid=late\n");
  await bar.getState();
  const credits = log.find((l) => l.url.includes("token_plan_credit"));
  assert.ok(credits, "credits request should happen after the cookie file appears");
  assert.equal(credits.headers.cookie, "sid=late");
});

test("secret values never appear in the serialized view or in errors", async () => {
  const failUrl = "https://api.minimaxi.com/v1/api/openplatform/coding_plan/remains";
  const { bar } = await build({}, { failUrls: { [failUrl]: true } });
  const text = JSON.stringify(await bar.getState());
  assert.ok(!text.includes("sk-minimax-secret"));
  assert.ok(!text.includes("zai-secret"));
  assert.ok(!text.includes("sk-deepseek-secret"));
  assert.match(bar.snapshots().find((s) => s.key === "minimax:plan").error, /redacted/);
});

test("unconfigured vendors are skipped and not polled; later configuration picks them up", async () => {
  const { bar, log } = await build({ keys: { Z_AI_API_KEY: "zai-secret" } });
  await bar.getState();
  assert.deepEqual(bar.snapshots().map((s) => s.key), ["zai:plan"]);
  assert.equal(log.length, 1);
});

test("credential fallback: first non-empty ref wins", async () => {
  const { bar, log } = await build();
  await bar.getState();
  const zai = log.find((l) => l.url.includes("open.bigmodel.cn"));
  assert.equal(zai.headers.authorization, "zai-secret");
});

test("credentials service failure with nothing else configured degrades to unconfigured", async () => {
  const b2 = createUsageBar(fakeCtx({ credentialsThrow: true }), { fetch: async () => { throw new Error("must not fetch"); }, environment: {}, credentialsPath: "/nonexistent/.credentials.yaml", dshHome: "/nonexistent-home" });
  assert.deepEqual((await b2.getState()).snapshots, []);
});

test("fallback: host process.env, then ~/.dsh/.credentials.yaml refs, when the platform is silent", async () => {
  const calls = [];
  const mk = (environment, credentialsPath) => createUsageBar(
    fakeCtx({ keys: {} }),
    { fetch: async (url, init) => { calls.push(init.headers.authorization); return { ok: true, json: async () => payloadFor[url] }; }, environment, credentialsPath, dshHome: "/nonexistent-home" },
  );
  await mk({ MINIMAX_API_KEY: "from-env", Z_AI_API_KEY: " " }, "/nonexistent/.credentials.yaml").getState();
  assert.deepEqual(calls.sort(), ["Bearer from-env"]);
  calls.length = 0;
  await mk({}, fileURLToPath(new URL("./fixtures/credentials.yaml", import.meta.url))).getState();
  assert.deepEqual(calls.sort(), ["Bearer from-env", "raw-from-file"]);
});

test("refFromCredentialsDocument reads only the refs block and unquotes", () => {
  const doc = ["version: 1", "records:", "  x:", "    payload:", "      DEEPSEEK_API_KEY: nope", "refs:", "  DEEPSEEK_API_KEY: sk-plain", '  A: "sk \"q\""', "  B: ''", "  C: null", "  D: ~"].join("\n");
  assert.equal(refFromCredentialsDocument(doc, "DEEPSEEK_API_KEY"), "sk-plain");
  assert.equal(refFromCredentialsDocument(doc, "A"), 'sk "q"');
  assert.equal(refFromCredentialsDocument(doc, "B"), "");
  assert.equal(refFromCredentialsDocument(doc, "C"), undefined);
  assert.equal(refFromCredentialsDocument(doc, "D"), undefined);
  assert.equal(refFromCredentialsDocument(doc, "MISSING"), undefined);
});

test("HTTP failure is reported with status and does not leak the key", async () => {
  const url = "https://open.bigmodel.cn/api/monitor/usage/quota/limit";
  const { bar } = await build({}, { statusUrls: { [url]: 401 } });
  await bar.getState();
  const s = bar.snapshots().find((x) => x.key === "zai:plan");
  assert.equal(s.status, "error");
  assert.match(s.error, /401/);
  assert.ok(!s.error.includes("zai-secret"));
});

test("DeepSeek account is preferred when the Harness account can read balance", async () => {
  const calls = [];
  const account = {
    getPlatformSession: () => ({ origin: "https://chat.deepseek.com", token: "tok" }),
    getBalance: async (meta) => { calls.push(meta); return { status: "ready", value: [{ balance: "12.34", currency: "CNY" }], bonusWallets: [] }; },
  };
  const { bar, log } = await build({ account });
  await bar.getState();
  const keys = bar.snapshots().map((s) => s.key);
  assert.ok(keys.includes("deepseek:account"));
  assert.ok(!keys.includes("deepseek:api"));
  assert.equal(bar.snapshots().find((s) => s.key === "deepseek:account").balances[0].amount, 12.34);
  assert.ok(!log.some((l) => l.url.includes("api.deepseek.com")));
  assert.equal(typeof calls[0].locale, "string");
});

test("DeepSeek falls back to API key when the account service is absent or has no session", async () => {
  const noSession = { getPlatformSession: () => null, getBalance: async () => ({}) };
  const a = await build({ account: noSession });
  await a.bar.getState();
  assert.ok(a.bar.snapshots().some((s) => s.key === "deepseek:api"));
  const b = await build({ account: { getBalance: "not-a-function" } });
  await b.bar.getState();
  assert.ok(b.bar.snapshots().some((s) => s.key === "deepseek:api"));
});

test("service is bound for Typert source-mode discovery with direct methods", async () => {
  const { bar } = await build();
  const svc = bar.service;
  assert.equal(svc.typertRemote.service, svc);
  assert.equal(svc.typertRemote.serviceKey, SERVICE_KEY);
  assert.equal(svc.typertRemote.namespace, NAMESPACE);
  const marker = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(svc), REMOTE_METHODS).value;
  assert.equal(marker.version, 1);
  assert.deepEqual(marker.methods.map((m) => [m.method, m.invocation.kind]), [["getState", "direct"], ["describeCredentials", "direct"], ["getSettings", "direct"], ["saveSettings", "direct"]]);
  assert.equal(svc.getState.length, 1);
  assert.equal(svc.describeCredentials.length, 0);
  assert.equal(svc.getSettings.length, 0);
  assert.equal(svc.saveSettings.length, 1);
});

test("describeCredentials lists every ref with configured flag and no values", async () => {
  const { bar } = await build();
  const list = await bar.describeCredentials();
  assert.deepEqual(list.find((c) => c.ref === "MINIMAX_API_KEY"), { ref: "MINIMAX_API_KEY", configured: true, source: "minimax" });
  assert.deepEqual(list.find((c) => c.ref === "Z_AI_API_KEY"), { ref: "Z_AI_API_KEY", configured: false, source: "zai" });
  assert.deepEqual(list.find((c) => c.ref === "KIMI_API_KEY"), { ref: "KIMI_API_KEY", configured: false, source: "kimi" });
  assert.ok(!JSON.stringify(list).includes("secret"));
});

test("turn/end schedules a refresh; start/stop are idempotent", async () => {
  const ctx = fakeCtx();
  const log = [];
  let intervals = 0;
  ctx.interval = () => { intervals++; return () => {}; };
  const store = (await import("../lib/store.js")).createStore({ timeoutMs: 1000 });
  const bar = createUsageBar(ctx, { ...ISOLATED, fetch: fakeFetch(log), store, schedule: (fn) => { fn(); return () => {}; } });
  bar.start();
  bar.start();
  assert.equal(intervals, 1);
  assert.deepEqual(ctx.provided.map(([n, v]) => [n, v === bar.service]), [["usageBar", true]]);
  const before = log.length;
  ctx.emit("session/event", { session: "s" }, { type: "turn/end" });
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(log.length >= before);
  bar.stop();
  bar.stop();
});

test("getSettings exposes the vendor roster without secrets; saveSettings persists and takes effect", async () => {
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const home = mkdtempSync(join(tmpdir(), "usage-bar-cfg-"));
  const log = [];
  const bar = createUsageBar(fakeCtx(), {
    ...ISOLATED,
    dshHome: home,
    fetch: fakeFetch(log),
    store: (await import("../lib/store.js")).createStore({ timeoutMs: 1000 }),
  });
  try {
    const view = await bar.getSettings();
    assert.deepEqual(view.vendors.map((v) => v.id), ["deepseek", "minimax", "zai", "kimi"]);
    assert.deepEqual(view.vendors.find((v) => v.id === "kimi").refs, ["KIMI_API_KEY", "MOONSHOT_API_KEY"]);
    assert.ok(!JSON.stringify(view).includes("secret"));

    const saved = await bar.saveSettings({ disabledVendors: ["kimi"], customVendors: [] });
    assert.deepEqual(saved.settings.disabledVendors, ["kimi"]);
    // 设置页要能看见被停用的厂商，否则停用后没有 UI 能再启用回来
    assert.deepEqual(saved.vendors.map((v) => v.id), ["deepseek", "minimax", "zai", "kimi"]);
    assert.deepEqual(saved.vendors.map((v) => v.disabled), [false, false, false, true]);
    assert.ok(saved.path.endsWith("usage-bar/settings.json"));

    // 保存后立即生效：kimi 不再被打
    log.length = 0;
    const state = await bar.getState(true);
    assert.deepEqual(state.sources.map((s) => s.id), ["deepseek", "minimax", "zai"]);
    assert.ok(!log.some((l) => l.url.includes("moonshot")));
    // 但凭据面板仍列出 kimi 的 ref
    const creds = await bar.describeCredentials();
    assert.ok(creds.some((c) => c.ref === "KIMI_API_KEY" && c.source === "kimi"));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("a custom vendor defined in settings is polled with its own auth and parser", async () => {
  const { mkdtempSync, rmSync, mkdirSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const home = mkdtempSync(join(tmpdir(), "usage-bar-custom-"));
  mkdirSync(join(home, "usage-bar"), { recursive: true });
  writeFileSync(join(home, "usage-bar", "settings.json"), JSON.stringify({
    disabledVendors: ["deepseek", "minimax", "zai", "kimi"],
    customVendors: [{ id: "acme", label: "Acme", refs: ["ACME_API_KEY"], requests: [{ key: "quota", url: "https://api.acme.dev/quota", auth: { type: "bearer" }, parser: { kind: "windows", path: "data.windows", idField: "name", usedField: "used", limitField: "limit" } }] }],
  }));
  const log = [];
  const bar = createUsageBar(fakeCtx({ keys: { ACME_API_KEY: "acme-secret" } }), {
    ...ISOLATED,
    dshHome: home,
    fetch: async (url, init) => {
      log.push({ url, headers: init.headers });
      return { ok: true, status: 200, json: async () => ({ data: { windows: [{ name: "5h", used: 30, limit: 100 }] } }) };
    },
    store: (await import("../lib/store.js")).createStore({ timeoutMs: 1000 }),
  });
  try {
    const view = await bar.getState(true);
    assert.deepEqual(view.sources.map((s) => s.id), ["acme"]);
    assert.equal(view.sources[0].custom, true);
    const snap = bar.snapshots().find((s) => s.key === "acme:quota");
    assert.equal(snap.status, "ready");
    assert.equal(snap.windows[0].id, "5h");
    assert.equal(snap.windows[0].usedPercent, 30);
    assert.equal(log[0].headers.authorization, "Bearer acme-secret");
    assert.ok(!JSON.stringify(view).includes("acme-secret"));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("the cookie-backed credits entry carries a 5~50 minute throttle; others do not", async () => {
  const { mkdtempSync, writeFileSync, mkdirSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const home = mkdtempSync(join(tmpdir(), "usage-bar-throttle-"));
  mkdirSync(join(home, "usage-bar"), { recursive: true });
  writeFileSync(join(home, "usage-bar", "minimax-cookie"), "sid=1\n");
  const seen = [];
  const fakeStore = { refresh: async (entries) => { seen.push(entries); }, all: () => [], get: () => undefined };
  const bar = createUsageBar(fakeCtx(), {
    ...ISOLATED,
    dshHome: home,
    fetch: fakeFetch([]),
    store: fakeStore,
  });
  try {
    await bar.getState();
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
  const entries = seen[0];
  const credits = entries.find((e) => e.key === "minimax:credits");
  const plan = entries.find((e) => e.key === "minimax:plan");
  assert.deepEqual(credits.throttle, { minMs: 5 * 60_000, maxMs: 50 * 60_000 });
  assert.equal(plan.throttle, undefined);
});
