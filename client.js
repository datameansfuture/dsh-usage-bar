window.__ModuleLoader__.load({
  id: "@local/usage-bar",
  factory: (require) => {
    const React = require("react");
    const h = React.createElement;
    const { useState, useEffect } = React;

const { segmentsOf, remainingOf, toneOf, countdown, fmtBalance, fmtCredits, vendorOfModel, unwrapState } = (() => {
// 纯函数：把宿主返回的视图整理成「每家一段」的展示数据。client.js 构建时内联这份代码，
// 所以这里不能有 import，也不能碰 DOM/React。
//
// 展示口径（用户 2026-11-28 定）：
//   · 厂商顺序固定 MiniMax → GLM → DeepSeek → Kimi，不随当前模型变化，也不做高亮
//   · 颜色按「剩余百分比」分五档：0-25 红 / 25-50 橙 / 50-75 黄 / 75-91 浅绿 / 91-100 深绿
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

function remainingOf(usedPercent) {
  return Math.round((100 - usedPercent) * 10) / 10;
}

// 剩余越少越危险，五档：红 / 橙 / 黄 / 浅绿 / 深绿。
function toneOf(remaining) {
  if (remaining <= 25) return "red";
  if (remaining <= 50) return "orange";
  if (remaining <= 75) return "yellow";
  if (remaining <= 91) return "lightgreen";
  return "green";
}

function fmtRemaining(r) {
  return `${Number.isInteger(r) ? r : r.toFixed(1)}%`;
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

function windowPart(id, w, now) {
  const left = countdown(w.resetsAt, now);
  const remaining = remainingOf(w.usedPercent);
  return {
    text: `${id} ${fmtRemaining(remaining)}${left ? ` (${left})` : ""}`,
    tone: toneOf(remaining),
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

function segmentsOf(view, now) {
  if (!view || !Array.isArray(view.snapshots)) return [];
  const byVendor = new Map();
  for (const s of view.snapshots) {
    const vendor = String(s.key).split(":")[0];
    byVendor.set(vendor, [...(byVendor.get(vendor) ?? []), s]);
  }
  const sourceOrder = (view.sources ?? []).map((x) => x.id);
  const vendors = [...byVendor.keys()].sort((a, b) => {
    const ra = DISPLAY_ORDER.indexOf(a);
    const rb = DISPLAY_ORDER.indexOf(b);
    const ka = ra === -1 ? DISPLAY_ORDER.length : ra;
    const kb = rb === -1 ? DISPLAY_ORDER.length : rb;
    if (ka !== kb) return ka - kb;
    return sourceOrder.indexOf(a) - sourceOrder.indexOf(b);
  });
  return vendors.map((v) => segmentOf(v, (view.sources ?? []).find((x) => x.id === v), byVendor.get(v), now));
}

return { segmentsOf, remainingOf, toneOf, countdown, fmtBalance, fmtCredits, vendorOfModel, unwrapState };
})();

    // 与 lib/host.js 原型上的 remote-methods 标记一一对应；端点 = <namespace>/<method>
    // 实测：参数 codec 必须是 strict（src-json 只能用于 result），否则 $mount 报
    // "generated Remote ... field \"force\" has no strict codec"
    const forceCodec = {
      mode: "strict",
      typeSymbol: "@local/usage-bar#Force",
      create: () => ({ parse: (value) => (value === undefined ? undefined : value === true) }),
    };
    const CONTRIBUTION = {
      package: "@local/usage-bar",
      descriptors: [
        {
          id: "@local/usage-bar#usageBar/getState",
          service: "usageBar",
          namespace: "usageBar",
          method: "getState",
          invocation: { kind: "direct" },
          parameters: [{ name: "force", wire: "force", source: "json", acceptsUndefined: true, codec: forceCodec }],
          result: { mode: "src-json" },
        },
      ],
    };
    const POLL_INTERVAL_MS = 30000;
    const MOUNT_RETRY_MS = 500;
    const inject = ["slots", "remote"];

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
    // 颜色按「剩余百分比」分五档（用户 2026-11-28 定）：
    // 0-25 红 / 25-50 橙 / 50-75 黄 / 75-91 浅绿 / 91-100 深绿。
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

    function UsageBar(props) {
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
        inner.push(h("span", { key: "label", style: { color: COLOR.neutral } }, s.label));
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

    // 插槽组件的 props 里没有 ctx，用 ref 把 apply 收到的 ctx 递进去
    const ctxRef = { current: undefined };

    function apply(ctx) {
      ctxRef.current = ctx;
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
      // order 取 -10：排在官方 dock 占用者之前（todo=0 / goal=10 / queue=20），
      // 于是本条渲染在输入框上方「消息区末尾」那一行（红框位置），而不是被挤到待发送队列下面。
      ctx.slots.inject("conversation.input.dock", () => ctx.slots.register(
        { name: "conversation.input.dock", id: "usage-bar", order: -10 },
        (props) => h(UsageBar, props),
      ));
    }

    return { apply, inject };
  },
});

