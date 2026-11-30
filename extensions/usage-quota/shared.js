// 由 scripts/build-client.mjs 生成，勿手改；源文件是 ../../client-shared.js
window.__usageBarShared = (() => {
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
