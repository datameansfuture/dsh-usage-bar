window.__ModuleLoader__.load({
  id: "dsh-usage-bar",
  factory: (require) => {
    const React = require("react");
    const h = React.createElement;
    const { useState, useEffect, useCallback } = React;

const { segmentsOf, dashboardRows, toneOf, countdown, fmtBalance, fmtCredits, vendorOfModel, unwrapState } = (() => {
// 纯函数：把宿主返回的视图整理成「每家一段」的展示数据。client.js 构建时内联这份代码，
// 所以这里不能有 import，也不能碰 DOM/React。
//
// 展示口径（用户 2026-11-28 定）：
//   · 厂商顺序固定 MiniMax → GLM → DeepSeek → Kimi，不随当前模型变化，也不做高亮
//   · 百分比全部显示「已用」；颜色随已用升高而变红：
//     0-25 深绿 / 25-50 浅绿 / 50-75 黄 / 75-91 橙 / 91-100 红
//   · 段内用 " · " 分隔，段间用 "｜" 分隔
//   · MiniMax 的积分余额标成 "Credits"，数值以万为单位

const CNY = new Intl.NumberFormat("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const USD = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const RULES = [
  ["minimax", /minimax/i],
  ["zai", /glm|zhipu|bigmodel/i],
  ["kimi", /kimi|moonshot/i],
  ["deepseek", /deepseek/i],
];

// 固定展示顺序。新增厂商时追加到这里即可，顺序不会因为当前模型切换而变。
const DISPLAY_ORDER = ["minimax", "zai", "deepseek", "kimi"];

// 余额前的标签：只有 MiniMax 用 "Credits"（积分余额），其余厂商直接显示金额。
const BALANCE_LABEL = { minimax: "Credits" };

function vendorOfModel(model) {
  if (typeof model !== "string") return null;
  for (const [vendor, re] of RULES) if (re.test(model)) return vendor;
  return null;
}

// 用户口径（2026-11-28 定）：百分比全部显示「已用」。
// 颜色随已用升高而变红：0-25 深绿 / 25-50 浅绿 / 50-75 黄 / 75-91 橙 / 91-100 红。
function toneOf(usedPercent) {
  if (usedPercent <= 25) return "green";
  if (usedPercent <= 50) return "lightgreen";
  if (usedPercent <= 75) return "yellow";
  if (usedPercent <= 91) return "orange";
  return "red";
}

function fmtPercent(p) {
  return `${Number.isInteger(p) ? p : p.toFixed(1)}%`;
}

function countdown(resetsAt, now) {
  if (!Number.isFinite(resetsAt) || resetsAt <= now) return "";
  let s = Math.round((resetsAt - now) / 1000);
  const d = Math.floor(s / 86_400);
  s -= d * 86_400;
  const h = Math.floor(s / 3_600);
  const m = Math.floor((s - h * 3_600) / 60);
  if (d > 0) return `${d}d${h}h`;
  if (h > 0) return `${h}h${String(m).padStart(2, "0")}m`;
  return `${m}m`;
}

// 积分（PTS）以万为单位显示，例如 810000 → "81万"。
function fmtCredits(amount) {
  const wan = Math.round((amount / 10_000) * 10) / 10;
  return `${Number.isInteger(wan) ? wan : wan.toFixed(1)}万`;
}

function fmtBalance(b) {
  const amount = Number(b.amount);
  if (!Number.isFinite(amount)) return "";
  if (b.currency === "PTS") return fmtCredits(amount);
  const text = b.currency === "USD" ? `$${USD.format(amount)}` : `¥${CNY.format(amount)}`;
  return b.currency === "USD" || b.currency === "CNY" ? text : `${text} ${b.currency}`;
}

// 档位严重度排序（越大越糟），用于整段取最差档。
function worst(a, b) {
  const rank = { err: 6, red: 5, orange: 4, yellow: 3, lightgreen: 2, green: 1, neutral: 0 };
  return rank[a] >= rank[b] ? a : b;
}

// 窗口显示「已用」百分比；tone 也按已用分档。
function windowPart(id, w, now) {
  const left = countdown(w.resetsAt, now);
  return {
    text: `${id} ${fmtPercent(w.usedPercent)}${left ? ` (${left})` : ""}`,
    tone: toneOf(w.usedPercent),
  };
}

// 余额不是百分比，不参与五档配色；只有归零才报红。
function balancePart(b, label) {
  const amount = Number(b.amount);
  if (!Number.isFinite(amount)) return undefined;
  const text = fmtBalance(b);
  if (!text) return undefined;
  return { text: label ? `${label} ${text}` : text, tone: amount <= 0 ? "red" : "neutral" };
}

// 一家厂商 = 一段。parts 是 [{text, tone}]，每项单独着色。
// sep：厂商名与第一项之间的分隔符（" · " 或空格），由调用方按段使用。
function segmentOf(vendor, source, snaps, now) {
  const ready = snaps.filter((s) => s.status === "ready");
  const label = source?.label ?? vendor;
  if (ready.length === 0) {
    return {
      vendor,
      label,
      parts: [{ text: "!", tone: "err" }],
      sep: " ",
      text: `${label} !`,
      tone: "err",
      stale: false,
      error: snaps[0]?.error ?? "no data",
    };
  }
  const plan = [];
  const balances = [];
  let tone = "neutral";
  let stale = false;
  let error;
  for (const s of ready) {
    if (s.stale) { stale = true; error ??= s.error; }
    // Token Plan 与 Coding Plan 是两个池但读数一致，只显示 Coding Plan 一条
    if (String(s.key).endsWith(":tokenplan")) continue;
    for (const w of s.windows) {
      const p = windowPart(w.id, w, now);
      plan.push(p);
      tone = worst(tone, p.tone);
    }
    for (const b of s.balances) {
      // 「Credits」是积分余额的标签，只加在积分上（cash 余额不加）
      const lbl = b.currency === "PTS" ? BALANCE_LABEL[vendor] : undefined;
      const p = balancePart(b, lbl);
      if (p) { balances.push(p); tone = worst(tone, p.tone); }
    }
  }
  const parts = [...plan, ...balances];
  // 只有一段、且那一段是余额时用空格（"DeepSeek ¥69.41"），其余用 " · "
  const sep = parts.length === 1 && plan.length === 0 ? " " : " · ";
  const text = parts.length === 0 ? `${label} !` : `${label}${sep}${parts.map((p) => p.text).join(" · ")}`;
  return { vendor, label, parts, sep, text, tone, stale, ...(error === undefined ? {} : { error }) };
}

// RPC 返回信封 {ok, value} 或 {ok:false, error}；真正数据在 value 里。
// 旧插件 client.js:2541-2556 同样先判 result.ok 再取 result.value。
function unwrapState(result) {
  if (!result || result.ok !== true) {
    const message = result?.error?.message ?? result?.error ?? "remote error";
    return { ok: false, error: String(message) };
  }
  return { ok: true, view: result.value };
}

// 按 key 前缀把快照分组到厂商。
function groupByVendor(view) {
  const byVendor = new Map();
  for (const s of view?.snapshots ?? []) {
    const vendor = String(s.key).split(":")[0];
    byVendor.set(vendor, [...(byVendor.get(vendor) ?? []), s]);
  }
  return byVendor;
}

// 厂商排序：内置顺序优先，自定义厂商按 settings 里的顺序排在后面。
function vendorOrder(view, byVendor) {
  const sourceOrder = (view?.sources ?? []).map((x) => x.id);
  return [...byVendor.keys()].sort((a, b) => {
    const ra = DISPLAY_ORDER.indexOf(a);
    const rb = DISPLAY_ORDER.indexOf(b);
    const ka = ra === -1 ? DISPLAY_ORDER.length : ra;
    const kb = rb === -1 ? DISPLAY_ORDER.length : rb;
    if (ka !== kb) return ka - kb;
    return sourceOrder.indexOf(a) - sourceOrder.indexOf(b);
  });
}

function segmentsOf(view, now) {
  if (!view || !Array.isArray(view.snapshots)) return [];
  const byVendor = groupByVendor(view);
  return vendorOrder(view, byVendor).map((v) =>
    segmentOf(v, (view.sources ?? []).find((x) => x.id === v), byVendor.get(v), now));
}

// 看板用的明细：每家厂商的每个窗口、每笔余额都单独列出，方便画进度条。
function vendorDetail(vendor, source, snaps, now) {
  const ready = snaps.filter((s) => s.status === "ready");
  const label = source?.label ?? vendor;
  const windows = [];
  const balances = [];
  let stale = false;
  let error;
  for (const s of ready) {
    if (s.stale) { stale = true; error ??= s.error; }
    // Token Plan 与 Coding Plan 是两个池但读数一致，只显示 Coding Plan 一条
    if (String(s.key).endsWith(":tokenplan")) continue;
    for (const w of s.windows) {
      const p = windowPart(w.id, w, now);
      windows.push({ id: w.id, usedPercent: w.usedPercent, resetsAt: w.resetsAt, text: p.text, tone: p.tone });
    }
    for (const b of s.balances) {
      const amount = Number(b.amount);
      if (!Number.isFinite(amount)) continue;
      balances.push({
        amount,
        currency: b.currency,
        text: fmtBalance(b),
        tone: amount <= 0 ? "red" : "neutral",
        label: b.currency === "PTS" ? BALANCE_LABEL[vendor] : undefined,
      });
    }
  }
  if (ready.length === 0) {
    return { vendor, label, ok: false, windows: [], balances: [], stale: false, error: snaps[0]?.error ?? "no data" };
  }
  return { vendor, label, ok: true, windows, balances, stale, ...(error === undefined ? {} : { error }) };
}

function dashboardRows(view, now) {
  if (!view || !Array.isArray(view.snapshots)) return [];
  const byVendor = groupByVendor(view);
  return vendorOrder(view, byVendor).map((v) =>
    vendorDetail(v, (view.sources ?? []).find((x) => x.id === v), byVendor.get(v), now));
}

return {
  segmentsOf, dashboardRows, toneOf, countdown, fmtBalance, fmtCredits, fmtPercent,
  vendorOfModel, unwrapState, groupByVendor, vendorOrder,
};
})();

    // ─────────────────────────────────────────────────────────────────────────
    // Remote 契约
    // 与 lib/host.js 的 UsageBarService 原型方法一一对应；端点 = <namespace>/<method>。
    // 两条硬规则（照 dsh-api-gateway 源码）：
    //   1. 每个参数的 codec.mode 必须是 "strict"，否则 $mount 报
    //      "generated Remote ... field \"x\" has no strict codec"。
    //   2. 参数 wire 名必须等于宿主原型方法的参数名 —— 宿主侧是按方法签名反推
    //      参数的（methodParameterNames），名字对不上，宿主会当成多传/少传参数
    //      直接报 gateway/arguments-invalid。
    //      getState(force) / describeCredentials() / getSettings() / saveSettings(settings)
    // ─────────────────────────────────────────────────────────────────────────
    const forceCodec = {
      mode: "strict",
      typeSymbol: "dsh-usage-bar#Force",
      create: () => ({ parse: (value) => (value === undefined ? undefined : value === true) }),
    };
    // 设置是开放结构（自定义厂商的 JSON 由用户自己写），codec 只做「是个对象」的校验，
    // 不裁字段 —— 裁字段会让自定义厂商配置静默丢失。
    const settingsCodec = {
      mode: "strict",
      typeSymbol: "dsh-usage-bar#Settings",
      create: () => ({
        parse: (value) => {
          if (value === undefined || value === null) return { disabledVendors: [], customVendors: [] };
          if (typeof value !== "object" || Array.isArray(value)) throw new Error("settings must be an object");
          return value;
        },
      }),
    };
    const CONTRIBUTION = {
      package: "dsh-usage-bar",
      descriptors: [
        {
          id: "dsh-usage-bar#usageBar/getState",
          service: "usageBar",
          namespace: "usageBar",
          method: "getState",
          invocation: { kind: "direct" },
          parameters: [{ name: "force", wire: "force", source: "json", acceptsUndefined: true, codec: forceCodec }],
          result: { mode: "src-json" },
        },
        {
          id: "dsh-usage-bar#usageBar/describeCredentials",
          service: "usageBar",
          namespace: "usageBar",
          method: "describeCredentials",
          invocation: { kind: "direct" },
          parameters: [],
          result: { mode: "src-json" },
        },
        {
          id: "dsh-usage-bar#usageBar/getSettings",
          service: "usageBar",
          namespace: "usageBar",
          method: "getSettings",
          invocation: { kind: "direct" },
          parameters: [],
          result: { mode: "src-json" },
        },
        {
          id: "dsh-usage-bar#usageBar/saveSettings",
          service: "usageBar",
          namespace: "usageBar",
          method: "saveSettings",
          invocation: { kind: "direct" },
          parameters: [{ name: "settings", wire: "settings", source: "json", codec: settingsCodec }],
          result: { mode: "src-json" },
        },
      ],
    };
    const POLL_INTERVAL_MS = 30000;
    const MOUNT_RETRY_MS = 500;
    const inject = ["slots", "remote"];
    // 左侧栏行 id 与 main 面板 key 必须是同一个字符串：
    // 宿主 layout.selectPanel(id) 会去 main slot 里找 key === id 的注册项。
    const PANEL_ID = "usage-bar";

    // ─────────────────────────────────────────────────────────────────────────
    // 文案：走 Client locale；宿主没装 dsh-client-locale 时退回中文内置文案。
    // ─────────────────────────────────────────────────────────────────────────
    const NS = "dsh-usage-bar";
    const DICT = {
      zh: {
        tab: "剩余血量",
        panel: "剩余血量",
        config: "额度设置",
        refresh: "刷新",
        saving: "保存中…",
        save: "保存",
        saved: "已保存",
        failed: "保存失败",
        vendors: "厂商",
        enabled: "启用",
        disabled: "已停用",
        enable: "启用",
        disable: "停用",
        on: "已启用",
        off: "已停用",
        custom: "自定义",
        builtIn: "内置",
        requests: "端点",
        credentials: "凭据",
        configured: "已配置",
        missing: "未配置",
        customVendors: "自定义厂商 JSON",
        customHint: "数组，每项含 id / label / refs / requests；保存后立即生效",
        invalidJson: "JSON 解析失败",
        issues: "问题",
        noVendors: "没有启用任何厂商",
        loading: "加载中…",
        updated: "更新于",
        stale: "（数据过期）",
        balance: "余额",
        noData: "暂无数据",
        window: "窗口",
      },
      en: {
        tab: "Remaining quota",
        panel: "Remaining quota",
        config: "Quota settings",
        refresh: "Refresh",
        saving: "Saving…",
        save: "Save",
        saved: "Saved",
        failed: "Save failed",
        vendors: "Vendors",
        enabled: "Enabled",
        disabled: "Disabled",
        enable: "Enable",
        disable: "Disable",
        on: "Enabled",
        off: "Disabled",
        custom: "Custom",
        builtIn: "Built-in",
        requests: "Endpoints",
        credentials: "Credentials",
        configured: "configured",
        missing: "missing",
        customVendors: "Custom vendors JSON",
        customHint: "An array; each item needs id / label / refs / requests. Saved settings apply immediately.",
        invalidJson: "Invalid JSON",
        issues: "Issues",
        noVendors: "No vendor is enabled",
        loading: "Loading…",
        updated: "Updated",
        stale: "(stale)",
        balance: "Balance",
        noData: "No data",
        window: "Window",
      },
    };
    // 文案回退链：宿主 locale 缺 key 时返回 key 本身（不是 undefined），
    // 所以不能用 ?? 判断，得显式比对；内置中文永远兜底。
    let translate = (key) => DICT.zh[key] ?? key;
    function installLocale(ctx) {
      const locale = ctx.get("locale");
      if (!locale) return false;
      try {
        // 同一命名空间重复注册会抛 "locale namespace ... already has locale"，
        // 抛错点在写入之前，所以旧字典仍然可用 —— 直接忽略即可。
        ctx.effect(() => locale.register(NS, DICT), "usage-bar: dictionaries");
      } catch {
        // 已经注册过，沿用旧的
      }
      try {
        const bound = locale.bind(NS);
        if (typeof bound !== "function") return false;
        translate = (key) => {
          const value = bound(key);
          // bound 缺 key 时返回 key 本身，用内置中文兜底
          if (value === undefined || value === key) return DICT.zh[key] ?? key;
          return value;
        };
        return true;
      } catch {
        return false;
      }
    }
    // locale 服务由宿主包提供，加载顺序不保证比本插件早；
    // 拿不到就稍后重试几次，别把界面永久钉在中文上。
    // 定时器句柄记在模块级，插件卸载时随下面的 ctx.effect 一起清掉。
    let localeRetryTimer = null;
    function ensureLocale(ctx, attempt = 0) {
      if (installLocale(ctx)) return;
      if (attempt >= 25) return;
      localeRetryTimer = setTimeout(() => {
        localeRetryTimer = null;
        ensureLocale(ctx, attempt + 1);
      }, 200);
    }

    // 与平台输入框下方统计行同一套字号（照抄 dsh-usage-state 实测结论，见其 DOCK_STYLE 注释）
    // 宽度按 --dsh-chat-content-width 对齐到消息正文列，避免整条贴着左侧边缘。
    const STYLE = {
      display: "flex",
      alignItems: "center",
      justifyContent: "flex-start",
      // 厂商之间已有 ｜ 分隔，gap 归零避免整条被撑出正文列
      gap: "0",
      width: "min(100%, var(--dsh-chat-content-width, 100%))",
      margin: "0 auto",
      fontSize: "calc(var(--dsh-content-font-size-secondary, 13px) - 1px)",
      lineHeight: "calc(20px + var(--dsh-content-font-delta-secondary, 0px))",
      whiteSpace: "nowrap",
      // 不用 overflow:hidden —— 文字超出正文列宽时让它溢出显示，别把 Kimi 余额截掉
      overflow: "visible",
    };
    // 颜色按「已用百分比」分五档（用户 2026-11-28 定）：
    // 0-25 深绿 / 25-50 浅绿 / 50-75 黄 / 75-91 橙 / 91-100 红。
    // 厂商名保持中性灰，额度数字各自按档位着色，一眼扫过去只看数字的颜色。
    // 橙色没有 alias token，用底层静态色 --dsw-static-amber-600 (#dd8629)。
    const COLOR = {
      neutral: "var(--dsw-alias-label-secondary)",
      green: "var(--dsw-alias-state-success-primary)",
      lightgreen: "var(--dsw-alias-state-success-secondary)",
      yellow: "var(--dsw-alias-state-warn-primary)",
      orange: "var(--dsw-static-amber-600)",
      red: "var(--dsw-alias-state-error-primary)",
      err: "var(--dsw-alias-state-error-primary)",
    };
    const PANEL = {
      wrap: {
        display: "flex",
        flexDirection: "column",
        gap: "12px",
        padding: "12px 0",
        color: "var(--dsw-alias-label-primary)",
        fontSize: "var(--dsh-content-font-size-secondary, 13px)",
      },
      card: {
        border: "1px solid var(--dsw-alias-border-l1)",
        borderRadius: "8px",
        background: "var(--dsw-alias-bg-layer-1)",
        padding: "12px",
      },
      row: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" },
      title: { fontWeight: 600 },
      dim: { color: "var(--dsw-alias-label-secondary)" },
      bar: { height: "6px", borderRadius: "3px", background: "var(--dsw-alias-fill-l1)", overflow: "hidden" },
      input: {
        width: "100%",
        minHeight: "120px",
        fontFamily: "var(--dsh-font-mono, monospace)",
        fontSize: "12px",
        padding: "8px",
        borderRadius: "6px",
        border: "1px solid var(--dsw-alias-border-l1)",
        background: "var(--dsw-alias-bg-base)",
        color: "var(--dsw-alias-label-primary)",
      },
      button: {
        padding: "4px 10px",
        borderRadius: "6px",
        border: "1px solid var(--dsw-alias-border-l2)",
        background: "var(--dsw-alias-button-ghost-hover)",
        color: "var(--dsw-alias-label-primary)",
        cursor: "pointer",
      },
      buttonPrimary: {
        padding: "4px 12px",
        borderRadius: "6px",
        border: "none",
        background: "var(--dsw-alias-button-primary-fill)",
        color: "var(--dsw-alias-label-on-color)",
        cursor: "pointer",
      },
    };

    function clock(ts) {
      try {
        return new Date(ts).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
      } catch {
        return "";
      }
    }

    // ctx.get 是不经 inject 的取法：本插件自己贡献的 remote.usageBar 在 $mount 之前不存在，
    // 写进 inject 会死锁。
    function remoteService(ctx) {
      try {
        return ctx.get("remote.usageBar");
      } catch {
        return undefined;
      }
    }

    // 插槽组件的 props 里没有 ctx，用 ref 把 apply 收到的 ctx 递进去
    const ctxRef = { current: undefined };

    // ─────────────────────────────────────────────────────────────────────────
    // 输入框下方的额度条（沿用原实现）
    // ─────────────────────────────────────────────────────────────────────────
    function UsageBar() {
      const [state, setState] = useState({ view: undefined, error: undefined });
      useEffect(() => {
        let alive = true;
        const load = () => {
          const service = remoteService(ctxRef.current);
          if (!service) return false;
          service.getState(false).then(
            (result) => {
              if (!alive) return;
              const unwrapped = unwrapState(result);
              if (!unwrapped.ok) {
                setState((s) => ({ view: s.view, error: unwrapped.error }));
                return;
              }
              setState({ view: unwrapped.view, error: undefined });
            },
            (error) => { if (alive) setState((s) => ({ view: s.view, error: String(error?.message ?? error) })); },
          );
          return true;
        };
        let waited = 0;
        const early = setInterval(() => {
          if (load() || (waited += MOUNT_RETRY_MS) >= 15000) clearInterval(early);
        }, MOUNT_RETRY_MS);
        load();
        const timer = setInterval(load, POLL_INTERVAL_MS);
        return () => { alive = false; clearInterval(early); clearInterval(timer); };
      }, []);

      const segments = segmentsOf(state.view, Date.now());
      if (segments.length === 0) {
        if (!state.error) return null;
        return h("div", { style: STYLE, title: state.error }, h("span", { style: { color: COLOR.err } }, "额度 !"));
      }
      const fetchedAt = Math.max(0, ...(state.view.snapshots ?? []).map((s) => s.fetchedAt ?? 0));
      const title = segments.map((s) => s.text + (s.error ? " — " + s.error : "")).join("\n")
        + (fetchedAt ? `\n更新于 ${clock(fetchedAt)}` : "") + (state.error ? `\n${state.error}` : "");
      // 渲染结构：每个厂商一个 span（内部再按额度项嵌套 span 逐项着色），
      // 厂商之间用 "｜" 分隔；厂商内部用 " · " 分隔各额度项。
      // 厂商段做成单个 flex 子元素，STYLE.gap 只作用在厂商之间，避免整条被撑宽。
      const children = [];
      segments.forEach((s, i) => {
        if (i > 0) children.push(h("span", { key: "sep" + i, style: { color: COLOR.neutral } }, "｜"));
        const inner = [];
        inner.push(h("span", { key: "label", style: { color: COLOR.neutral, fontWeight: 600 } }, s.label));
        s.parts.forEach((p, j) => {
          const dot = j === 0 ? (s.sep ?? " · ") : " · ";
          inner.push(h("span", { key: `dot${j}`, style: { color: COLOR.neutral } }, dot));
          inner.push(h("span", {
            key: `p${j}`,
            style: { color: COLOR[p.tone] ?? COLOR.neutral },
          }, p.text));
        });
        children.push(h("span", {
          key: s.vendor,
          style: { opacity: s.stale ? "0.6" : "1" },
        }, inner));
      });
      return h("div", { style: STYLE, title }, children);
    }

    // ─────────────────────────────────────────────────────────────────────────
    // 面板共用的数据加载：远端服务就绪前先等一等
    // ─────────────────────────────────────────────────────────────────────────
    function useRemoteReady() {
      const [ready, setReady] = useState(false);
      useEffect(() => {
        let alive = true;
        let waited = 0;
        const tick = setInterval(() => {
          if (!remoteService(ctxRef.current)) {
            waited += MOUNT_RETRY_MS;
            if (waited >= 15000) clearInterval(tick);
            return;
          }
          clearInterval(tick);
          if (alive) setReady(true);
        }, MOUNT_RETRY_MS);
        return () => { alive = false; clearInterval(tick); };
      }, []);
      return ready;
    }

    function unbox(result) {
      if (!result || result.ok !== true) {
        const message = result?.error?.message ?? result?.error ?? "remote error";
        return { ok: false, error: String(message) };
      }
      return { ok: true, value: result.value };
    }

    // ─────────────────────────────────────────────────────────────────────────
    // 额度看板（plugins.tab）
    // ─────────────────────────────────────────────────────────────────────────
    function DashboardSection() {
      const ready = useRemoteReady();
      const [view, setView] = useState(undefined);
      const [error, setError] = useState(undefined);
      const [busy, setBusy] = useState(false);
      const load = useCallback(async (force) => {
        const service = remoteService(ctxRef.current);
        if (!service) return;
        setBusy(true);
        try {
          const result = unbox(await service.getState(force === true));
          if (!result.ok) { setError(result.error); return; }
          setView(result.value);
          setError(undefined);
        } catch (e) {
          setError(String(e?.message ?? e));
        } finally {
          setBusy(false);
        }
      }, []);
      useEffect(() => {
        if (!ready) return undefined;
        load(false);
        const timer = setInterval(() => load(false), POLL_INTERVAL_MS);
        return () => clearInterval(timer);
      }, [ready, load]);

      const rows = dashboardRows(view, Date.now());
      const fetchedAt = Math.max(0, ...(view?.snapshots ?? []).map((s) => s.fetchedAt ?? 0));
      const children = [];
      children.push(h("div", { key: "head", style: { ...PANEL.row, justifyContent: "space-between" } }, [
        h("span", { key: "tt", style: { display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" } }, [
          h("span", { key: "t", style: PANEL.title }, translate("tab")),
          h("span", { key: "u", style: PANEL.dim },
            fetchedAt ? `${translate("updated")} ${clock(fetchedAt)}` : ""),
        ]),
        h("button", {
          key: "b",
          style: PANEL.button,
          disabled: busy,
          onClick: () => load(true),
        }, busy ? translate("saving") : translate("refresh")),
      ]));
      if (error) {
        children.push(h("div", { key: "err", style: { color: COLOR.err } }, error));
      }
      if (rows.length === 0) {
        // 首次取数还没回来时不要报「没有启用任何厂商」——那是误导。
        // 只有拿到过视图、且视图里确实一家厂商都没有，才是真的空。
        children.push(h("div", { key: "empty", style: PANEL.dim },
          view === undefined && !error ? translate("loading") : translate("noVendors")));
      }
      rows.forEach((row) => {
        const card = [];
        card.push(h("div", { key: "h", style: { ...PANEL.row, marginBottom: "8px" } }, [
          h("span", { key: "l", style: PANEL.title }, row.label),
          row.stale ? h("span", { key: "s", style: PANEL.dim }, translate("stale")) : null,
          row.error ? h("span", { key: "e", style: { color: COLOR.err } }, row.error) : null,
        ]));
        if (!row.ok) {
          card.push(h("div", { key: "nd", style: PANEL.dim }, translate("noData")));
        }
        row.windows.forEach((w) => {
          const pct = Math.max(0, Math.min(100, Number(w.usedPercent) || 0));
          card.push(h("div", { key: "w" + w.id, style: { marginBottom: "8px" } }, [
            h("div", { key: "t", style: PANEL.row }, [
              h("span", { key: "n", style: { color: COLOR[w.tone] ?? COLOR.neutral } }, w.text),
            ]),
            h("div", { key: "b", style: PANEL.bar }, [
              h("div", {
                key: "f",
                style: { width: `${pct}%`, height: "100%", background: COLOR[w.tone] ?? COLOR.neutral },
              }),
            ]),
          ]));
        });
        row.balances.forEach((b, i) => {
          card.push(h("div", { key: "b" + i, style: PANEL.row }, [
            h("span", { key: "l", style: PANEL.dim }, b.label ? `${b.label}` : translate("balance")),
            h("span", { key: "v", style: { color: COLOR[b.tone] ?? COLOR.neutral } }, b.text),
          ]));
        });
        children.push(h("div", { key: row.vendor, style: PANEL.card }, card));
      });
      return h("div", { style: PANEL.wrap }, children);
    }

    // ─────────────────────────────────────────────────────────────────────────
    // 左侧栏图标：自己画 SVG，不依赖宿主 primitives 包
    // （practices.md 明确要求插件不要 require 任何 Harness Client 包）。
    // props 来自 sidebar 的 PanelIcon：{ size, active }
    // ─────────────────────────────────────────────────────────────────────────
    function QuotaPanelIcon(props) {
      const size = Number(props?.size) || 18;
      const color = props?.active
        ? "var(--dsw-alias-label-primary)"
        : "var(--dsw-alias-label-secondary)";
      const bar = (x, y, w, hgt) => h("rect", {
        key: x + "-" + y,
        x, y, width: w, height: hgt, rx: 1.5, fill: color,
      });
      return h("svg", {
        width: size,
        height: size,
        viewBox: "0 0 18 18",
        fill: "none",
        "aria-hidden": "true",
      }, [
        bar(2, 7, 3, 9),
        bar(6.5, 4, 3, 12),
        bar(11, 9.5, 3, 6.5),
        h("rect", {
          key: "d",
          x: 15, y: 2.5, width: 1.6, height: 13, rx: 0.8,
          fill: color, opacity: "0.45",
        }),
      ]);
    }

    // ─────────────────────────────────────────────────────────────────────────
    // 左侧栏打开的全局面板页（main slot，key = usage-bar）
    // ─────────────────────────────────────────────────────────────────────────
    function QuotaPanel() {
      return h("div", {
        style: {
          display: "flex",
          flexDirection: "column",
          gap: "8px",
          padding: "16px 24px 32px",
          maxWidth: "860px",
          width: "100%",
          margin: "0 auto",
          boxSizing: "border-box",
          color: "var(--dsw-alias-label-primary)",
          fontSize: "var(--dsh-content-font-size-secondary, 13px)",
        },
      }, [h(DashboardSection)]);
    }

    // ─────────────────────────────────────────────────────────────────────────
    // 设置面板（plugins.bundle.config）
    // ─────────────────────────────────────────────────────────────────────────
    function SettingsCard() {
      const ready = useRemoteReady();
      const [settings, setSettings] = useState(undefined);
      const [vendors, setVendors] = useState([]);
      const [issues, setIssues] = useState([]);
      const [creds, setCreds] = useState([]);
      const [draft, setDraft] = useState("[]");
      const [status, setStatus] = useState(undefined);
      const [busy, setBusy] = useState(false);

      const load = useCallback(async () => {
        const service = remoteService(ctxRef.current);
        if (!service) return;
        try {
          const res = unbox(await service.getSettings());
          if (!res.ok) { setStatus(res.error); return; }
          const value = res.value ?? {};
          setSettings(value.settings ?? { disabledVendors: [], customVendors: [] });
          setVendors(value.vendors ?? []);
          setIssues(value.issues ?? []);
          setDraft(JSON.stringify(value.settings?.customVendors ?? [], null, 2));
          const cred = unbox(await service.describeCredentials());
          if (cred.ok) setCreds(cred.value ?? []);
        } catch (e) {
          setStatus(String(e?.message ?? e));
        }
      }, []);
      useEffect(() => { if (ready) load(); }, [ready, load]);

      const toggleVendor = async (vendorId) => {
        const service = remoteService(ctxRef.current);
        if (!service) return;
        const current = new Set(settings?.disabledVendors ?? []);
        if (current.has(vendorId)) current.delete(vendorId); else current.add(vendorId);
        setBusy(true);
        try {
          const res = unbox(await service.saveSettings({
            disabledVendors: [...current],
            customVendors: settings?.customVendors ?? [],
          }));
          if (!res.ok) { setStatus(res.error); return; }
          setStatus(translate("saved"));
          await load();
        } catch (e) {
          setStatus(String(e?.message ?? e));
        } finally {
          setBusy(false);
        }
      };

      const saveCustom = async () => {
        const service = remoteService(ctxRef.current);
        if (!service) return;
        let parsed;
        try {
          parsed = JSON.parse(draft || "[]");
        } catch (e) {
          setStatus(`${translate("invalidJson")}: ${String(e?.message ?? e)}`);
          return;
        }
        if (!Array.isArray(parsed)) {
          setStatus(translate("invalidJson"));
          return;
        }
        setBusy(true);
        try {
          const res = unbox(await service.saveSettings({
            disabledVendors: settings?.disabledVendors ?? [],
            customVendors: parsed,
          }));
          if (!res.ok) { setStatus(res.error); return; }
          setStatus(translate("saved"));
          await load();
        } catch (e) {
          setStatus(String(e?.message ?? e));
        } finally {
          setBusy(false);
        }
      };

      const children = [];
      children.push(h("div", { key: "h", style: PANEL.row }, [
        h("span", { key: "t", style: PANEL.title }, translate("config")),
        h("button", { key: "b", style: PANEL.button, onClick: load }, translate("refresh")),
        status ? h("span", { key: "s", style: PANEL.dim }, status) : null,
      ]));

      children.push(h("div", { key: "v", style: PANEL.card }, [
        h("div", { key: "vt", style: { ...PANEL.title, marginBottom: "8px" } }, translate("vendors")),
        ...(vendors.length === 0
          ? [h("div", { key: "none", style: PANEL.dim },
              settings === undefined ? translate("loading") : translate("noVendors"))]
          : vendors.map((v) => {
          const disabled = v.disabled === true;
          return h("div", { key: v.id, style: { ...PANEL.row, marginBottom: "6px" } }, [
            h("span", { key: "n", style: { minWidth: "120px" } }, v.label ?? v.id),
            h("span", { key: "k", style: PANEL.dim }, v.custom ? translate("custom") : translate("builtIn")),
            h("span", { key: "r", style: PANEL.dim }, (v.requests ?? []).map((r) => r.key).join(", ")),
            h("span", { key: "s", style: PANEL.dim }, disabled ? translate("off") : translate("on")),
            h("button", {
              key: "b",
              style: PANEL.button,
              disabled: busy,
              onClick: () => toggleVendor(v.id),
            }, disabled ? translate("enable") : translate("disable")),
          ]);
        })),
      ]));

      children.push(h("div", { key: "c", style: PANEL.card }, [
        h("div", { key: "ct", style: { ...PANEL.title, marginBottom: "4px" } }, translate("customVendors")),
        h("div", { key: "ch", style: { ...PANEL.dim, marginBottom: "8px" } }, translate("customHint")),
        h("textarea", {
          key: "ta",
          style: PANEL.input,
          value: draft,
          onChange: (e) => setDraft(e.target.value),
        }),
        h("div", { key: "b", style: { ...PANEL.row, marginTop: "8px" } }, [
          h("button", { key: "s", style: PANEL.buttonPrimary, disabled: busy, onClick: saveCustom },
            busy ? translate("saving") : translate("save")),
        ]),
      ]));

      if (creds.length > 0) {
        children.push(h("div", { key: "cr", style: PANEL.card }, [
          h("div", { key: "ct", style: { ...PANEL.title, marginBottom: "8px" } }, translate("credentials")),
          ...creds.map((c) => h("div", { key: c.ref + c.source, style: PANEL.row }, [
            h("span", { key: "r", style: { minWidth: "160px" } }, c.ref),
            h("span", { key: "s", style: PANEL.dim }, c.source),
            h("span", {
              key: "c",
              style: { color: c.configured ? COLOR.green : COLOR.err },
            }, c.configured ? translate("configured") : translate("missing")),
          ])),
        ]));
      }

      if (issues.length > 0) {
        children.push(h("div", { key: "is", style: PANEL.card }, [
          h("div", { key: "t", style: { ...PANEL.title, marginBottom: "8px" } }, translate("issues")),
          ...issues.map((issue, i) => h("div", { key: "i" + i, style: { color: COLOR.err } }, String(issue))),
        ]));
      }

      return h("div", { style: PANEL.wrap }, children);
    }

    function apply(ctx) {
      ctxRef.current = ctx;
      ensureLocale(ctx);
      ctx.effect(() => {
        let dispose;
        let cancelled = false;
        ctx.remote.$mount(CONTRIBUTION).then((off) => {
          if (cancelled) { off(); return; }
          dispose = off;
        }, (error) => {
          console.error("usage-bar: remote contribution did not mount", error);
        });
        return () => { cancelled = true; if (dispose) dispose(); };
      }, "usage-bar: remote contribution");
      // 卸载时停掉 locale 重试定时器，别让插件走了还挂着定时器。
      ctx.effect(() => () => {
        if (localeRetryTimer) { clearTimeout(localeRetryTimer); localeRetryTimer = null; }
      }, "usage-bar: locale retry cleanup");
      // order 取 -10：排在官方 dock 占用者之前（todo=0 / goal=10 / queue=20），
      // 于是本条渲染在输入框上方「消息区末尾」那一行（红框位置），而不是被挤到待发送队列下面。
      ctx.slots.inject("conversation.input.dock", () => ctx.slots.register(
        { name: "conversation.input.dock", id: "usage-bar", order: -10 },
        (props) => h(UsageBar, props),
      ));
      // 设置面板：挂在插件自己的 bundle 页（key 必须是 bundle 的 npm 包名）。
      // 注意：不声明 locale 选项 —— 宿主没装 dsh-client-locale 时，
      // 声明了会在渲染期抛 SlotAssemblyError（"no locale face is installed"）。
      // 组件内部一律用模块级 translate()，不依赖宿主注入的 t。
      ctx.slots.inject("plugins.bundle.config", () => ctx.slots.register(
        { name: "plugins.bundle.config", key: "dsh-usage-bar" },
        (ownerProps = {}) => (ownerProps.view === "page" ? h(SettingsCard) : null),
      ));
      // 左侧栏入口：一个真正的全局面板行，而不是插件页里的一个标签。
      // 宿主要求两处都注册，否则点左侧栏会报
      // "layout.selectPanel: main panel "usage-bar" is not registered"：
      //   1) sidebar.panellist（list）—— 左侧栏那一行 + 图标；
      //   2) main（keyed，key 必须等于上面的 id）—— 点击后主列显示的面板页。
      // order 取 1：排在官方 plugins（order 0）后面。
      ctx.slots.inject("sidebar.panellist", () => ctx.slots.register(
        { name: "sidebar.panellist", id: PANEL_ID, order: 1, label: () => translate("panel") },
        (props) => h(QuotaPanelIcon, props),
      ));
      ctx.slots.inject("main", () => ctx.slots.register(
        { name: "main", key: PANEL_ID },
        () => h(QuotaPanel),
      ));
    }

    return { apply, inject };
  },
});

