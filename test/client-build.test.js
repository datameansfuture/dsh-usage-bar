import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildClient } from "../scripts/build-client.mjs";

const PKG = "dsh-usage-bar";

// 用假的 React / ctx 把构建产物当真实模块加载一遍，验证形状而不是像素。

const tree = (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat() });

// 假的定时器：setInterval / setTimeout 都只记账，不真的排程，
// 这样组件里的轮询不会吊住 node --test 的事件循环。
function installFakeTimers() {
  const real = {
    setInterval: globalThis.setInterval,
    clearInterval: globalThis.clearInterval,
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
  };
  const state = { intervals: new Map(), timeouts: new Map(), next: 1 };
  globalThis.setInterval = (fn) => { const id = state.next++; state.intervals.set(id, fn); return id; };
  globalThis.clearInterval = (id) => { state.intervals.delete(id); };
  globalThis.setTimeout = (fn) => { const id = state.next++; state.timeouts.set(id, fn); return id; };
  globalThis.clearTimeout = (id) => { state.timeouts.delete(id); };
  state.tick = () => { for (const fn of [...state.intervals.values()]) fn(); };
  state.restore = () => {
    globalThis.setInterval = real.setInterval;
    globalThis.clearInterval = real.clearInterval;
    globalThis.setTimeout = real.setTimeout;
    globalThis.clearTimeout = real.clearTimeout;
  };
  return state;
}

// 假 React：
//   · useState 的 cell 按组件函数分开存（跨渲染保留），set 写回同一个 cell
//   · useEffect 收集起来，渲染结束后统一执行
//   · 渲染是递归的：函数组件会被真正调用并把结果内联进树里
function createHarness() {
  const stores = new Map();
  let currentKey = null;
  let hookIndex = 0;
  let pending = [];

  const React = {
    createElement: tree,
    useState: (initial) => {
      const i = hookIndex++;
      let store = stores.get(currentKey);
      if (!store) { store = []; stores.set(currentKey, store); }
      if (!(i in store)) store[i] = typeof initial === "function" ? initial() : initial;
      const set = (v) => { store[i] = typeof v === "function" ? v(store[i]) : v; };
      return [store[i], set];
    },
    useEffect: (fn) => { pending.push(fn); },
    useCallback: (fn) => fn,
  };

  function renderNode(node) {
    if (node === null || node === undefined) return node;
    if (typeof node !== "object") return node;
    if (Array.isArray(node)) return node.map(renderNode);
    const { type, props, children } = node;
    if (typeof type === "function") {
      const prevKey = currentKey;
      const prevIndex = hookIndex;
      currentKey = type;
      hookIndex = 0;
      const result = type(props);
      currentKey = prevKey;
      hookIndex = prevIndex;
      return renderNode(result);
    }
    return { type, props, children: (children ?? []).map(renderNode) };
  }

  const disposers = [];
  return {
    React,
    // 注意：effect 的清理函数不能立刻调用 —— 组件用它标记 alive，
    // 立刻清理会让异步取数回来时被当作「已卸载」而丢弃结果。
    render(element) {
      pending = [];
      const out = renderNode(element);
      const effects = pending;
      pending = [];
      for (const fn of effects) {
        const dispose = fn();
        if (typeof dispose === "function") disposers.push(dispose);
      }
      return out;
    },
    disposeAll() {
      while (disposers.length) {
        const dispose = disposers.pop();
        try { dispose(); } catch { /* 清理失败不影响断言 */ }
      }
    },
  };
}

// 载入构建产物并 apply 到一个假 ctx 上。
function mount(options = {}) {
  const src = buildClient(PKG);
  let captured;
  new Function("window", src)({ __ModuleLoader__: { load: (m) => { captured = m; } } });
  const harness = createHarness();
  const calls = { injected: [], registered: [], locale: [] };
  const ctx = {
    effect: (fn) => fn(),
    remote: { $mount: (c) => { calls.mount = c; return Promise.resolve(() => {}); } },
    get: (name) => {
      if (name === "locale") return options.locale;
      if (name === "remote.usageBar") return options.service;
      return undefined;
    },
    slots: {
      inject: (name, fn) => { calls.injected.push(name); fn(); },
      register: (spec, component) => { calls.registered.push({ spec, component }); },
    },
  };
  const mod = captured.factory(() => harness.React);
  mod.apply(ctx);
  const byName = Object.fromEntries(calls.registered.map((r) => [r.spec.name, r]));
  return { mod, calls, byName, ctx, harness, src, captured };
}

// 收集树里所有字符串节点，方便断言文案。
function texts(node, out = []) {
  if (node === null || node === undefined) return out;
  if (typeof node === "string" || typeof node === "number") { out.push(String(node)); return out; }
  if (Array.isArray(node)) { node.forEach((n) => texts(n, out)); return out; }
  if (node.children) texts(node.children, out);
  return out;
}

const flush = () => new Promise((r) => setImmediate(r));

// 组件里的取数是异步的（Promise → setState），所以要「渲染 → 放行微任务 → 再渲染」地晃几轮。
async function settle(harness, element, rounds = 3) {
  for (let i = 0; i < rounds; i += 1) {
    harness.render(element);
    await flush();
  }
  return harness.render(element);
}

// 找出某个 div 下所有直接子 span。
function spansOf(node) {
  return (node?.children ?? []).filter((c) => c?.type === "span");
}

// 把 span 里的文本摊平成字符串数组。
function spanTexts(span) {
  return (span?.children ?? []).map((c) => (typeof c === "string" ? c : (c?.children ?? [])[0]));
}

test("built client.js on disk matches a fresh build", () => {
  const onDisk = readFileSync(new URL("../client.js", import.meta.url), "utf8");
  assert.equal(onDisk, buildClient(PKG) + "\n");
});

test("client module exposes the four host methods as strict remote descriptors", () => {
  const timers = installFakeTimers();
  try {
    const { calls } = mount();
    const contribution = calls.mount;
    assert.equal(contribution.package, PKG);
    assert.deepEqual(
      contribution.descriptors.map((d) => [d.namespace, d.method, d.invocation.kind]),
      [
        ["usageBar", "getState", "direct"],
        ["usageBar", "describeCredentials", "direct"],
        ["usageBar", "getSettings", "direct"],
        ["usageBar", "saveSettings", "direct"],
      ],
    );
    // wire 名必须等于宿主原型方法的参数名，否则宿主按 arguments-invalid 报错
    const byMethod = Object.fromEntries(contribution.descriptors.map((d) => [d.method, d]));
    assert.deepEqual(byMethod.getState.parameters.map((p) => [p.name, p.wire]), [["force", "force"]]);
    assert.deepEqual(byMethod.saveSettings.parameters.map((p) => [p.name, p.wire]), [["settings", "settings"]]);
    assert.deepEqual(byMethod.describeCredentials.parameters, []);
    assert.deepEqual(byMethod.getSettings.parameters, []);
    // 每个参数的 codec 必须是 strict，否则 $mount 直接拒绝
    for (const d of contribution.descriptors) {
      for (const p of d.parameters) assert.equal(p.codec.mode, "strict", `${d.method}.${p.name}`);
      assert.equal(d.result.mode, "src-json", d.method);
    }
    const forceParse = byMethod.getState.parameters[0].codec.create().parse;
    assert.deepEqual([forceParse(undefined), forceParse(true), forceParse(false)], [undefined, true, false]);
  } finally {
    timers.restore();
  }
});

test("settings codec validates the shape but never drops user fields", () => {
  const timers = installFakeTimers();
  try {
    const { calls } = mount();
    const save = calls.mount.descriptors.find((d) => d.method === "saveSettings");
    const parse = save.parameters[0].codec.create().parse;
    // 自定义厂商的 JSON 由用户手写，strict codec 若裁字段就会静默丢失配置
    const custom = { disabledVendors: [], customVendors: [{ id: "x", requests: [{ key: "k", url: "https://example.com" }] }] };
    assert.deepEqual(parse(custom), custom);
    assert.deepEqual(parse(undefined), { disabledVendors: [], customVendors: [] });
    assert.throws(() => parse("nope"));
    assert.throws(() => parse([1, 2]));
  } finally {
    timers.restore();
  }
});

test("apply registers the composer dock, the bundle config page and a left-sidebar panel", () => {
  const timers = installFakeTimers();
  try {
    const { calls } = mount();
    assert.deepEqual([...calls.injected].sort(), [
      "conversation.input.dock",
      "main",
      "plugins.bundle.config",
      "sidebar.panellist",
    ]);

    const dock = calls.registered.find((r) => r.spec.name === "conversation.input.dock");
    assert.equal(dock.spec.id, "usage-bar");
    // order 必须小于官方 dock 占用者（todo=0 / goal=10 / queue=20），
    // 这样额度条才会渲染在「消息区末尾」那一行，而不是被挤到待发送队列下面。
    assert.ok(dock.spec.order < 0, `order ${dock.spec.order} should be negative`);

    const config = calls.registered.find((r) => r.spec.name === "plugins.bundle.config");
    // keyed 槽：key 必须是 bundle 的 npm 包名，宿主按 entryKey=pkg.name 匹配
    assert.equal(config.spec.key, PKG);
    // 不声明 locale：宿主没装 dsh-client-locale 时声明会抛 SlotAssemblyError
    assert.equal(config.spec.locale, undefined);

    // 左侧栏入口：sidebar.panellist 决定「那一行 + 图标」，
    // main（keyed，key 必须与 panellist 的 id 相同）决定点开后的主列面板页。
    // 两处缺一不可：只注册 panellist 会报
    // "layout.selectPanel: main panel \"usage-bar\" is not registered"。
    const panel = calls.registered.find((r) => r.spec.name === "sidebar.panellist");
    assert.equal(panel.spec.id, "usage-bar");
    assert.equal(typeof panel.spec.label, "function");
    // 没有 locale 服务时回退到内置中文（左侧栏那行显示短标签）
    assert.equal(panel.spec.label(), "剩余血量");
    assert.equal(panel.spec.locale, undefined);

    const main = calls.registered.find((r) => r.spec.name === "main");
    assert.equal(main.spec.key, "usage-bar");
    assert.equal(main.spec.locale, undefined);
  } finally {
    timers.restore();
  }
});

test("the left-sidebar panel icon is drawn by the plugin itself", () => {
  const timers = installFakeTimers();
  try {
    const { byName, harness } = mount();
    const panel = byName["sidebar.panellist"];
    const out = harness.render(panel.component({ size: 18, active: false }));
    // 不许 require 宿主 primitives 包，图标必须是自己画的 SVG
    assert.equal(out.type, "svg");
    assert.equal(out.props.viewBox, "0 0 18 18");
    assert.ok(out.children.length > 0, "icon should draw something");
  } finally {
    timers.restore();
  }
});

test("locale dictionaries are registered and the host translation wins", () => {
  const timers = installFakeTimers();
  try {
    const registered = [];
    const locale = {
      register: (ns, dicts) => { registered.push([ns, dicts]); return () => {}; },
      bind: () => (key) => (key === "tab" ? "Remaining quota" : key === "panel" ? "Remaining quota" : key),
    };
    const { calls } = mount({ locale });
    assert.equal(registered.length, 1);
    const [ns, dicts] = registered[0];
    assert.equal(ns, PKG);
    assert.equal(dicts.zh.tab, "剩余血量");
    assert.equal(dicts.en.tab, "Remaining quota");
    // 字典值必须是字符串：嵌套对象在宿主 locale 里会被当成非字符串值
    for (const lang of ["zh", "en"]) {
      for (const [key, value] of Object.entries(dicts[lang])) {
        assert.equal(typeof value, "string", `${lang}.${key}`);
      }
    }
    // 宿主能翻的键用宿主译文
    const panel = calls.registered.find((r) => r.spec.name === "sidebar.panellist");
    assert.equal(panel.spec.label(), "Remaining quota");
  } finally {
    timers.restore();
  }
});

test("dock renders nothing before data, and one label+part span per vendor afterwards", async () => {
  const timers = installFakeTimers();
  try {
    const view = {
      sources: [{ id: "minimax", label: "MiniMax" }, { id: "zai", label: "GLM" }],
      snapshots: [
        { key: "minimax:plan", status: "ready", balances: [], windows: [{ id: "5h", usedPercent: 45 }], fetchedAt: 5 },
        { key: "zai:plan", status: "error", error: "HTTP 401", fetchedAt: 9 },
      ],
      checkedAt: 9,
    };
    const service = { getState: async () => ({ ok: true, value: view }) };
    const { byName, harness } = mount({ service });
    const dock = byName["conversation.input.dock"];
    // 第一次渲染还没有数据 -> null（effect 里已经发起 getState）
    assert.equal(harness.render(dock.component({})), null);
    const out = await settle(harness, dock.component({}));
    assert.equal(out.type, "div");
    const spans = spansOf(out);
    // 每个厂商一个 span（内部嵌套额度项），厂商之间用一个 ｜ 分隔 span
    assert.equal(spans.length, 3);
    assert.deepEqual(spans[1].children, ["｜"]);
    // 厂商内部：名字 + 分隔符 + 额度项
    assert.deepEqual(spanTexts(spans[0]), ["MiniMax", " · ", "5h 45%"]);
    // 取数失败的厂商：名字 + 空格 + "!"
    assert.deepEqual(spanTexts(spans[2]), ["GLM", " ", "!"]);
    // 厂商类名加粗（用户 2026-11-28 定）：label span fontWeight 600
    assert.equal(spans[0].children[0].props.style.fontWeight, 600);
    // 外层厂商 span 不做「当前厂商」高亮：没有 fontWeight，颜色只按额度档位给
    assert.ok(spans.every((s) => s.props.style.fontWeight === undefined));
    assert.match(out.props.title, /更新于/);
  } finally {
    timers.restore();
  }
});

test("component unwraps the RPC envelope: {ok,value} -> view", async () => {
  const timers = installFakeTimers();
  try {
    const view = {
      sources: [{ id: "zai", label: "GLM" }],
      snapshots: [{ key: "zai:plan", status: "ready", balances: [], windows: [{ id: "5h", usedPercent: 45 }], fetchedAt: 5 }],
      checkedAt: 5,
    };
    const service = { getState: async () => ({ ok: true, value: view }) };
    const { byName, harness } = mount({ service });
    const dock = byName["conversation.input.dock"];
    assert.equal(harness.render(dock.component({})), null);
    const out = await settle(harness, dock.component({}));
    assert.equal(out.type, "div");
    const spans = spansOf(out);
    assert.equal(spans.length, 1);
    assert.deepEqual(spanTexts(spans[0]), ["GLM", " · ", "5h 45%"]);
  } finally {
    timers.restore();
  }
});

test("the left-sidebar panel page renders one card per vendor once the remote answers", async () => {
  const timers = installFakeTimers();
  try {
    const view = {
      sources: [{ id: "zai", label: "GLM" }],
      snapshots: [{ key: "zai:plan", status: "ready", balances: [], windows: [{ id: "5h", usedPercent: 45 }], fetchedAt: 5 }],
      checkedAt: 5,
    };
    const service = { getState: async () => ({ ok: true, value: view }) };
    const { byName, harness } = mount({ service });
    const panel = byName["main"];
    // 远端服务就绪前：只有标题和加载态（不能误报「没有启用任何厂商」）
    const first = harness.render(panel.component({}));
    const flatFirst = texts(first);
    assert.ok(flatFirst.includes("剩余血量"), flatFirst.join("|"));
    assert.ok(flatFirst.includes("加载中…"), flatFirst.join("|"));
    assert.ok(!flatFirst.includes("没有启用任何厂商"), flatFirst.join("|"));
    // 轮询到服务就绪后重新取数
    timers.tick();
    const out = await settle(harness, panel.component({}));
    const flat = texts(out);
    assert.ok(flat.includes("GLM"), flat.join("|"));
    assert.ok(flat.includes("5h 45%"), flat.join("|"));
    // 进度条宽度按已用百分比
    const widths = [];
    const walk = (node) => {
      if (!node || typeof node !== "object") return;
      if (Array.isArray(node)) { node.forEach(walk); return; }
      if (node.props?.style?.width) widths.push(node.props.style.width);
      if (node.children) walk(node.children);
    };
    walk(out);
    assert.ok(widths.includes("45%"), widths.join(","));
  } finally {
    timers.restore();
  }
});

test("the panel page says no vendor only after the remote actually answered empty", async () => {
  const timers = installFakeTimers();
  try {
    const view = { sources: [], snapshots: [], checkedAt: 5 };
    const service = { getState: async () => ({ ok: true, value: view }) };
    const { byName, harness } = mount({ service });
    const panel = byName["main"];
    // 先渲染一次让 useRemoteReady 排上轮询，再 tick 让它发现服务已就绪
    harness.render(panel.component({}));
    timers.tick();
    const out = await settle(harness, panel.component({}));
    const flat = texts(out);
    assert.ok(flat.includes("没有启用任何厂商"), flat.join("|"));
    assert.ok(!flat.includes("加载中…"), flat.join("|"));
  } finally {
    timers.restore();
  }
});

test("settings page renders vendor rows, a custom-vendor editor and credential state", async () => {
  const timers = installFakeTimers();
  try {
    const saved = [];
    const service = {
      getSettings: async () => ({
        ok: true,
        value: {
          settings: { disabledVendors: ["deepseek"], customVendors: [] },
          issues: ["custom vendor 缺少 url"],
          vendors: [
            { id: "zai", label: "GLM", custom: false, disabled: false, refs: ["Z_AI_API_KEY"], requests: [{ key: "plan", url: "https://open.bigmodel.cn" }] },
            { id: "myco", label: "MyCo", custom: true, disabled: false, refs: [], requests: [{ key: "quota", url: "https://example.com" }] },
            { id: "deepseek", label: "DeepSeek", custom: false, disabled: true, refs: [], requests: [{ key: "balance", url: "https://api.deepseek.com" }] },
          ],
        },
      }),
      describeCredentials: async () => ({ ok: true, value: [{ ref: "Z_AI_API_KEY", source: "z.ai", configured: true }] }),
      saveSettings: async (settings) => { saved.push(settings); return { ok: true, value: {} }; },
    };
    const { byName, harness } = mount({ service });
    const config = byName["plugins.bundle.config"];
    // view !== "page" 时不渲染（宿主 summary 视图走别的分支）
    assert.equal(config.component({ view: "summary" }), null);
    // 先渲染一次让「等远端服务就绪」的轮询挂上，再 tick 让它发现服务
    harness.render(config.component({ view: "page" }));
    timers.tick();
    const out = await settle(harness, config.component({ view: "page" }));
    const flat = texts(out);
    assert.ok(flat.includes("额度设置"), flat.join("|"));
    assert.ok(flat.includes("GLM"), flat.join("|"));
    assert.ok(flat.includes("MyCo"), flat.join("|"));
    assert.ok(flat.includes("自定义"), flat.join("|"));
    assert.ok(flat.includes("内置"), flat.join("|"));
    assert.ok(flat.includes("Z_AI_API_KEY"), flat.join("|"));
    assert.ok(flat.includes("已配置"), flat.join("|"));
    assert.ok(flat.includes("custom vendor 缺少 url"), flat.join("|"));
    // 厂商行同时给出当前状态与可点的动作：启用的显示「已启用」+「停用」，
    // 被 disabledVendors 停用的显示「已停用」+「启用」。
    assert.ok(flat.includes("已启用"), flat.join("|"));
    assert.ok(flat.includes("已停用"), flat.join("|"));
    assert.ok(flat.includes("停用"), flat.join("|"));
    assert.ok(flat.includes("启用"), flat.join("|"));
    // 有 textarea 供填写自定义厂商 JSON
    assert.ok(JSON.stringify(out).includes("textarea"), "expected a textarea editor");
    assert.ok(saved.length === 0, "no save should happen on render");

    // 点「停用」会把该厂商写进 disabledVendors，再点「启用」会移出来
    const buttons = [];
    const collect = (node) => {
      if (!node || typeof node !== "object") return;
      if (Array.isArray(node)) { node.forEach(collect); return; }
      if (node.type === "button" && typeof node.props?.onClick === "function") buttons.push(node);
      if (node.children) collect(node.children);
    };
    collect(out);
    const disableBtn = buttons.find((b) => texts(b)[0] === "停用");
    assert.ok(disableBtn, "expected a disable button");
    disableBtn.props.onClick();
    await settle(harness, config.component({ view: "page" }));
    assert.ok(saved.length === 1, `expected one save, got ${saved.length}`);
    assert.ok(saved[0].disabledVendors.includes("zai"), JSON.stringify(saved[0]));
    assert.ok(!saved[0].disabledVendors.includes("myco"), JSON.stringify(saved[0]));
  } finally {
    timers.restore();
  }
});

test("client.js has no import/export statements", () => {
  const src = buildClient(PKG);
  assert.ok(!/^\s*(import|export)\s/m.test(src));
  assert.ok(!src.includes("__SHARED__") && !src.includes("__PKG__"));
});
