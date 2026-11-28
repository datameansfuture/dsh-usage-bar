import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildClient } from "../scripts/build-client.mjs";

const PKG = "@local/usage-bar";

// 用假的 React / window 把构建产物当真实模块加载一遍，验证形状而不是像素。

test("built client.js on disk matches a fresh build", () => {
  const onDisk = readFileSync(new URL("../client.js", import.meta.url), "utf8");
  assert.equal(onDisk, buildClient(PKG) + "\n");
});

test("client module: loader id, inject list, apply registers the composer dock slot and mounts RPC", async () => {
  const src = buildClient(PKG);
  const hooks = { effects: [] };
  const calls = {};
  const ctx = {
    effect: (fn) => fn(),
    remote: { $mount: (c) => { calls.mount = c; return Promise.resolve(() => { calls.unmounted = true; }); } },
    get: () => undefined,
    slots: {
      inject: (name, fn) => { calls.injected = name; fn(); },
      register: (spec, component) => { calls.spec = spec; calls.component = component; },
    },
  };
  let captured;
  new Function("window", src)({ __ModuleLoader__: { load: (m) => { captured = m; } } });
  assert.equal(captured.id, PKG);
  const React = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat() }),
    useState: (initial) => [typeof initial === "function" ? initial(undefined) : initial, () => {}],
    useEffect: (fn) => fn(),
  };
  const mod = captured.factory((name) => { assert.equal(name, "react"); return React; });
  assert.deepEqual(mod.inject, ["slots", "remote"]);
  mod.apply(ctx);
  assert.equal(calls.injected, "conversation.input.dock");
  assert.equal(calls.spec.id, "usage-bar");
  assert.equal(calls.spec.name, "conversation.input.dock");
  // order 必须小于官方 dock 占用者（todo=0 / goal=10 / queue=20），
  // 这样额度条才会渲染在「消息区末尾」那一行，而不是被挤到待发送队列下面。
  assert.ok(calls.spec.order < 0, `order ${calls.spec.order} should be negative`);
  assert.equal(typeof calls.component, "function");
  const contribution = calls.mount;
  assert.equal(contribution.package, PKG);
  assert.deepEqual(contribution.descriptors.map((d) => [d.namespace, d.method, d.invocation.kind]), [["usageBar", "getState", "direct"]]);
  assert.deepEqual(contribution.descriptors[0].parameters.map((p) => [p.name, p.wire, p.acceptsUndefined]), [["force", "force", true]]);
  assert.equal(contribution.descriptors[0].result.mode, "src-json");
  assert.equal(contribution.descriptors[0].parameters[0].codec.mode, "strict");
  const parse = contribution.descriptors[0].parameters[0].codec.create().parse;
  assert.deepEqual([parse(undefined), parse(true), parse(false)], [undefined, true, false]);
});

test("component renders nothing before data, and one label+part span per vendor afterwards", () => {
  const src = buildClient(PKG);
  let captured;
  new Function("window", src)({ __ModuleLoader__: { load: (m) => { captured = m; } } });
  const tree = (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat() });
  let state = { view: undefined, error: undefined };
  const React = { createElement: tree, useState: () => [state, () => {}], useEffect: () => {} };
  const mod = captured.factory(() => React);
  const slots = {};
  mod.apply({
    effect: (fn) => fn(),
    remote: { $mount: () => Promise.resolve(() => {}) },
    get: () => undefined,
    slots: { inject: (n, fn) => fn(), register: (spec, c) => { slots.spec = spec; slots.c = c; } },
  });
  const view = {
    sources: [{ id: "minimax", label: "MiniMax" }, { id: "zai", label: "GLM" }],
    snapshots: [
      { key: "minimax:plan", status: "ready", balances: [], windows: [{ id: "5h", usedPercent: 45 }], fetchedAt: 5 },
      { key: "zai:plan", status: "error", error: "HTTP 401", fetchedAt: 9 },
    ],
    checkedAt: 9,
  };
  // 插槽组件只是 h(UsageBar, props)；再调一层才得到真正的渲染结果
  const render = (p) => { const el = slots.c(p); return el.type(el.props); };
  assert.equal(render({}), null);
  state = { view, error: undefined };
  const out = render({});
  assert.equal(out.type, "div");
  const spans = out.children.filter((c) => c.type === "span");
  // 每个厂商一个 span（内部嵌套额度项），厂商之间用一个 ｜ 分隔 span
  assert.equal(spans.length, 3);
  assert.equal(spans[1].children[0], "｜");
  // 厂商内部：名字 + 分隔符 + 额度项
  assert.deepEqual(
    spans[0].children.map((c) => (typeof c === "string" ? c : c.children[0])),
    ["MiniMax", " · ", "5h 45%"],
  );
  assert.deepEqual(
    spans[2].children.map((c) => (typeof c === "string" ? c : c.children[0])),
    ["GLM", " ", "!"],
  );
  // 厂商类名加粗（用户 2026-11-28 定）：label span fontWeight 600
  assert.equal(spans[0].children[0].props.style.fontWeight, 600);
  // 外层厂商 span 不做「当前厂商」高亮：没有 fontWeight 500，颜色只按额度档位给
  assert.ok(spans.every((s) => s.props.style.fontWeight === undefined));
  assert.match(out.props.title, /更新于/);
});

test("component unwraps the RPC envelope: {ok,value} -> view", async () => {
  const src = buildClient(PKG);
  let captured;
  new Function("window", src)({ __ModuleLoader__: { load: (m) => { captured = m; } } });
  const tree = (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat() });
  const view = {
    sources: [{ id: "zai", label: "GLM" }],
    snapshots: [{ key: "zai:plan", status: "ready", balances: [], windows: [{ id: "5h", usedPercent: 45 }], fetchedAt: 5 }],
    checkedAt: 5,
  };
  let state = { view: undefined, error: undefined };
  const setters = [];
  const React = {
    createElement: tree,
    useState: () => [state, (v) => setters.push(v)],
    useEffect: (fn) => { fn(); },
  };
  const mod = captured.factory(() => React);
  const slots = {};
  // 组件里用 setInterval 轮询；测试里换成一次性触发器，免得挂住事件循环
  const realSetInterval = globalThis.setInterval;
  const realClearInterval = globalThis.clearInterval;
  let tick;
  globalThis.setInterval = (fn) => { tick = fn; return 0; };
  globalThis.clearInterval = () => {};
  try {
    let resolveRpc;
    const promise = new Promise((r) => { resolveRpc = r; });
    mod.apply({
      effect: (fn) => fn(),
      remote: { $mount: () => Promise.resolve(() => {}) },
      get: () => ({ getState: () => promise }),
      slots: { inject: (n, fn) => fn(), register: (spec, c) => { slots.c = c; } },
    });
    // 首次渲染：还没数据 -> null；effect 里发起 getState
    const render = (p) => { const el = slots.c(p); return el.type(el.props); };
    assert.equal(render({}), null);
    resolveRpc({ ok: true, value: view });
    await promise;
    await new Promise((r) => setImmediate(r));
    const last = setters[setters.length - 1];
    const applied = typeof last === "function" ? last(state) : last;
    state = applied;
    assert.ok(state.view, "state.view should be set from result.value");
    const out = render({});
    assert.equal(out.type, "div");
    const spans = out.children.filter((c) => c.type === "span");
    assert.equal(spans.length, 1);
    assert.deepEqual(
      spans[0].children.map((c) => (typeof c === "string" ? c : c.children[0])),
      ["GLM", " · ", "5h 45%"],
    );
  } finally {
    globalThis.setInterval = realSetInterval;
    globalThis.clearInterval = realClearInterval;
  }
});

test("client.js has no import/export statements", () => {
  const src = buildClient(PKG);
  assert.ok(!/^\s*(import|export)\s/m.test(src));
  assert.ok(!src.includes("__SHARED__") && !src.includes("__PKG__"));
});
