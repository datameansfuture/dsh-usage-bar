// 手机端（AI-HUB）扩展页相关的约束：
// 宿主路由、扩展声明、扩展页产物三者必须对得上，否则手机上扩展页打不开或读不到数。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildExtensionShared } from "../scripts/build-client.mjs";
import * as plugin from "../index.js";

const PKG = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const MANIFEST = JSON.parse(
  readFileSync(new URL("../extensions/usage-quota/manifest.json", import.meta.url), "utf8"),
);
const PAGE = readFileSync(new URL("../extensions/usage-quota/index.html", import.meta.url), "utf8");

// 宿主保留命名空间：声明的 allow 盖到这些前缀会被直接丢弃（third-party-extensions.js PROTECTED_PREFIXES）
const PROTECTED_PREFIXES = ["/api/mobile", "/api/mobile/v1/plugin", "/api/relay", "/connect"];

function overlapsProtected(prefix) {
  return PROTECTED_PREFIXES.some((ns) => prefix === ns || prefix.startsWith(`${ns}/`) || ns.startsWith(prefix));
}

/** 假 ctx：只提供 apply() 用到的那几个能力，把注册的路由抓出来。 */
function fakeContext({ rejection } = {}) {
  const registered = [];
  const ctx = {
    provided: [],
    handlers: [],
    effect: (fn) => {
      const dispose = fn();
      if (typeof dispose === "function") ctx.handlers.push(dispose);
    },
    on: () => {},
    interval: () => () => {},
    provide: (key) => ctx.provided.push(key),
    get: (name) => {
      if (name === "connection") {
        return {
          requestRejection: () => rejection,
        };
      }
      return undefined;
    },
    inject: (names, fn) => {
      fn({
        effect: (f) => f(),
        webServer: {
          register: (spec) => {
            registered.push(spec);
            return () => {};
          },
        },
      });
    },
  };
  return { ctx, registered };
}

function fakeRes() {
  const res = {
    statusCode: 200,
    headers: {},
    body: "",
    setHeader(key, value) {
      this.headers[key] = value;
    },
    end(chunk) {
      this.body = chunk ?? "";
    },
  };
  return res;
}

test("plugin entry declares name/inject and registers a single prefixed route", () => {
  assert.equal(plugin.name, PKG.name);
  assert.deepEqual(plugin.inject, ["timer", "webServer"]);

  const { ctx, registered } = fakeContext();
  plugin.apply(ctx);
  assert.equal(registered.length, 1);
  assert.equal(registered[0].kind, "prefix");
  assert.equal(registered[0].path, "/api/usage-bar");
  assert.equal(typeof registered[0].handler, "function");
  // handler 只能收 (req, res) 两个参数：多写一个会让 res 变 undefined（官方文档踩过的坑）
  assert.equal(registered[0].handler.length, 2);
});

test("host route rejects unauthenticated callers and unknown subpaths", async () => {
  const deniedCtx = fakeContext({ rejection: 403 });
  plugin.apply(deniedCtx.ctx);
  const deniedHandler = deniedCtx.registered[0].handler;

  const denied = fakeRes();
  await deniedHandler({ url: "/api/usage-bar/state", headers: {} }, denied);
  assert.equal(denied.statusCode, 403);
  assert.match(denied.headers["content-type"], /application\/json/);

  // 已授权但路径不对 -> 404（不是 403）
  const allowedCtx = fakeContext({ rejection: undefined });
  plugin.apply(allowedCtx.ctx);
  const allowedHandler = allowedCtx.registered[0].handler;
  const missing = fakeRes();
  await allowedHandler({ url: "/api/usage-bar/nope", headers: {} }, missing);
  assert.equal(missing.statusCode, 404);
  assert.deepEqual(JSON.parse(missing.body), { error: "not-found" });
});

test("host route fails closed when the connection service is unavailable", async () => {
  // ctx.get 抛异常 / 取不到鉴权服务时，一律 403，不能放行
  const ctx = fakeContext().ctx;
  ctx.get = () => {
    throw new Error("no such service");
  };
  plugin.apply(ctx);
  const handler = ctx.handlers && ctx.handlers[0];
  assert.ok(handler);
  const registered = [];
  ctx.inject = (names, fn) =>
    fn({
      effect: (f) => f(),
      webServer: { register: (spec) => registered.push(spec) },
    });
  plugin.apply(ctx);
  const res = fakeRes();
  await registered[0].handler({ url: "/api/usage-bar/state", headers: {} }, res);
  assert.equal(res.statusCode, 403);
});

test("package.json declares the mobile extension and a data service covering the host route", () => {
  assert.equal(PKG.dshMobileExtensions, "extensions");
  const services = PKG.dshMobileDataServices;
  assert.ok(Array.isArray(services) && services.length === 1);
  const service = services[0];
  assert.equal(service.service, MANIFEST.hostData.service);
  // allow 必须盖住 match，否则页面请求会被 path-not-allowed 挡回
  for (const match of MANIFEST.hostData.match) {
    assert.ok(
      service.allow.some((prefix) => match.startsWith(prefix)),
      `allow ${JSON.stringify(service.allow)} should cover match ${match}`,
    );
  }
  for (const prefix of service.allow) {
    assert.ok(prefix.startsWith("/"), "allow must be an absolute path");
    assert.ok(!overlapsProtected(prefix), `allow ${prefix} overlaps a host namespace`);
  }
  // 扩展必须进包（files 白名单），否则宿主扫描不到
  assert.ok(PKG.files.includes("extensions"));
  // 宿主读声明需要能拿到 package.json
  assert.equal(PKG.exports["./package.json"], "./package.json");
});

test("extension manifest declares host.data and a panel placement", () => {
  assert.equal(MANIFEST.apiVersion, "1");
  assert.ok(MANIFEST.capabilities.includes("host.data"));
  assert.ok(MANIFEST.capabilities.includes("content.read"));
  assert.equal(MANIFEST.placement, "panel");
  assert.ok(MANIFEST.entry.name.length <= 10);
  assert.ok(MANIFEST.version);
});

test("extension page fetches through the declared service and only uses theme variables", () => {
  assert.ok(PAGE.includes(`"${MANIFEST.hostData.service}"`));
  assert.ok(PAGE.includes("/api/usage-bar/state"));
  // 扩展页是自包含的：不许外链，也不许 import/export
  assert.ok(!/https?:\/\//.test(PAGE), "page must not reference external URLs");
  assert.ok(!/^\s*(import|export)\s/m.test(PAGE));
  // 配色只用 App 注入的 --dsh-theme-*，不写死颜色
  assert.ok(!/#[0-9a-f]{6}/i.test(PAGE), "page must not hardcode colors");
  assert.ok(PAGE.includes("--dsh-theme-background"));
});

test("extension shared.js on disk matches a fresh build", () => {
  const onDisk = readFileSync(new URL("../extensions/usage-quota/shared.js", import.meta.url), "utf8");
  assert.equal(onDisk, buildExtensionShared());
});

test("extension page renders the same vendor order and texts as the desktop bar", () => {
  // 页面直接复用 client-shared.js 的展示口径，所以这里验证它对同一份视图的输出
  const win = {};
  new Function("window", buildExtensionShared())(win);
  const shared = win.__usageBarShared;
  assert.equal(typeof shared.segmentsOf, "function");

  const view = {
    sources: [
      { id: "deepseek", label: "DeepSeek" },
      { id: "minimax", label: "MiniMax" },
      { id: "zai", label: "GLM" },
    ],
    snapshots: [
      { key: "deepseek:api", status: "ready", balances: [{ amount: 63.91, currency: "CNY" }], windows: [], fetchedAt: 1 },
      { key: "minimax:plan", status: "ready", balances: [], windows: [{ id: "5h", usedPercent: 45 }], fetchedAt: 1 },
      { key: "zai:plan", status: "ready", balances: [], windows: [{ id: "7d", usedPercent: 52 }], fetchedAt: 1 },
    ],
    checkedAt: 1,
  };
  const segments = shared.segmentsOf(view, Date.now());
  // 固定顺序：MiniMax → GLM → DeepSeek（不随当前模型变化）
  assert.deepEqual(segments.map((s) => s.label), ["MiniMax", "GLM", "DeepSeek"]);
  assert.deepEqual(segments[0].parts.map((p) => p.text), ["5h 45%"]);
  assert.deepEqual(segments[2].parts.map((p) => p.text), ["¥63.91"]);
  // 余额独占一段时，厂商名与金额之间是空格；其余用 " · "
  assert.equal(segments[2].sep, " ");
  assert.equal(segments[0].sep, " · ");
});
