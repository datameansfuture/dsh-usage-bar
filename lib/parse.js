// 归一化解析。全部纯函数：输入厂商返回的 JSON，输出统一读数。
//   balances[] = {amount, currency, granted?, toppedUp?}
//   windows[]  = {id: "5h"|"7d", usedPercent(0..100 已用), resetsAt?(epoch ms)}
// 判定规则来自 quota-alert 的实测踩坑，见 spec 第 4 节。

function num(v) {
  if (typeof v === "number") return Number.isFinite(v) ? v : undefined;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
}

function clamp(p) {
  return Math.min(100, Math.max(0, Math.round(p * 10) / 10));
}

function epochMs(v) {
  const n = num(v);
  if (n === undefined || n <= 0) return undefined;
  return n >= 1e12 ? Math.round(n) : Math.round(n * 1000);
}

function record(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v) ? v : undefined;
}

class ParseError extends Error {}

// ---- MiniMax ----

function minimaxGeneral(body) {
  const base = record(body?.base_resp);
  if (base && base.status_code !== undefined && base.status_code !== 0) {
    throw new ParseError(`MiniMax ${base.status_code}: ${base.status_msg ?? ""}`.trim());
  }
  const list = Array.isArray(body?.model_remains) ? body.model_remains : [];
  const general = list.map(record).find((m) => m?.model_name === "general");
  if (!general) throw new ParseError("MiniMax response has no general plan row");
  return general;
}

function minimaxWindow(entry, prefix) {
  const total = num(entry[`${prefix}_total_count`]) ?? 0;
  const resetsAt = epochMs(prefix === "current_interval" ? entry.end_time : entry.weekly_end_time);
  if (total > 0) {
    const used = Math.min(num(entry[`${prefix}_usage_count`]) ?? 0, total);
    return { id: prefix === "current_interval" ? "5h" : "7d", usedPercent: clamp((used / total) * 100), resetsAt };
  }
  const remaining = num(entry[`${prefix}_remaining_percent`]);
  if (remaining === undefined) return undefined;
  return { id: prefix === "current_interval" ? "5h" : "7d", usedPercent: clamp(100 - remaining), resetsAt };
}

function parseMinimaxPlan(body) {
  const g = minimaxGeneral(body);
  const windows = [];
  const five = minimaxWindow(g, "current_interval");
  if (five) windows.push(five);
  // current_weekly_status: 1=正常 2=已耗尽 3=无周限额（百分比恒 100，不能显示成剩余 100%）
  if (g.current_weekly_status === 1 || g.current_weekly_status === 2) {
    const weekly = minimaxWindow(g, "current_weekly");
    if (weekly) windows.push(weekly);
  }
  if (windows.length === 0) throw new ParseError("MiniMax response has no usable window");
  return { balances: [], windows };
}

// 积分余额（Credits）：控制台会话接口 GET /backend/account/token_plan_credit
// 余额取 balance_breakdown.total_balance（缺失时退回顶层 remaining_credits，
// 再退回 buckets[] 求和）。单位是「积分」，展示时按万缩放。
function parseMinimaxCredits(body) {
  const base = record(body?.base_resp);
  if (base && base.status_code !== undefined && base.status_code !== 0) {
    throw new ParseError(`MiniMax ${base.status_code}: ${base.status_msg ?? ""}`.trim());
  }
  const breakdown = record(body?.balance_breakdown);
  let amount = num(breakdown?.total_balance);
  if (amount === undefined) amount = num(body?.remaining_credits);
  if (amount === undefined) {
    const buckets = Array.isArray(breakdown?.buckets) ? breakdown.buckets : [];
    const sum = buckets.map(record).reduce((acc, b) => {
      const v = num(b?.balance);
      return acc + (v === undefined ? 0 : v);
    }, 0);
    if (buckets.length > 0) amount = sum;
  }
  if (amount === undefined) throw new ParseError("MiniMax credits response has no total_balance");
  return { balances: [{ amount, currency: "PTS" }], windows: [] };
}

// ---- 智谱 GLM ----

function parseZai(body) {
  const root = record(body);
  if (!root) throw new ParseError("z.ai response is not an object");
  if (root.success === false) throw new ParseError(`z.ai ${root.code ?? ""}: ${root.msg ?? ""}`.trim());
  const limits = Array.isArray(record(root.data)?.limits) ? root.data.limits : [];
  const windows = [];
  for (const raw of limits) {
    const l = record(raw);
    if (!l || (l.type !== "TOKENS_LIMIT" && l.type !== "CREDIT_LIMIT")) continue;
    // 只按 unit 认窗口：3=小时窗，6=周窗；number 不可靠（周窗实测有 7 也有 1）
    const id = l.unit === 3 ? "5h" : l.unit === 6 ? "7d" : undefined;
    if (!id || windows.some((w) => w.id === id)) continue;
    const pct = num(l.percentage);
    const usage = num(l.usage);
    const current = num(l.currentValue);
    const usedPercent = pct !== undefined ? clamp(pct)
      : usage !== undefined && usage > 0 && current !== undefined ? clamp((current / usage) * 100)
        : undefined;
    if (usedPercent === undefined) continue;
    const resetsAt = epochMs(l.nextResetTime);
    windows.push({ id, usedPercent, ...(resetsAt === undefined ? {} : { resetsAt }) });
  }
  if (windows.length === 0) throw new ParseError("z.ai response has no usable window");
  windows.sort((a, b) => (a.id === "5h" ? -1 : 1));
  return { balances: [], windows };
}

// ---- DeepSeek ----

function pickBalance(infos) {
  const entries = infos
    .map(record)
    .filter((e) => e && num(e.total_balance) !== undefined)
    .map((e) => ({
      amount: num(e.total_balance),
      currency: typeof e.currency === "string" ? e.currency.toUpperCase() : "",
      ...(num(e.granted_balance) === undefined ? {} : { granted: num(e.granted_balance) }),
      ...(num(e.topped_up_balance) === undefined ? {} : { toppedUp: num(e.topped_up_balance) }),
    }));
  const funded = entries.filter((e) => e.amount > 0);
  return (funded.find((e) => e.currency === "CNY") ?? funded[0] ?? entries.find((e) => e.currency === "CNY") ?? entries[0]);
}

function parseDeepseekApi(body) {
  const infos = Array.isArray(record(body)?.balance_infos) ? body.balance_infos : [];
  const picked = pickBalance(infos);
  if (!picked) throw new ParseError("DeepSeek balance_infos is empty");
  return { balances: [picked], windows: [] };
}

function parseDeepseekAccount(body) {
  const root = record(body);
  if (root?.status === "failed") throw new ParseError("Harness account balance is temporarily unavailable");
  if (root?.status !== "ready" || !Array.isArray(root.value) || !Array.isArray(root.bonusWallets)) {
    throw new ParseError("Invalid Harness account balance response");
  }
  const wallets = new Map();
  for (const [rows, field] of [[root.value, "toppedUp"], [root.bonusWallets, "granted"]]) {
    for (const raw of rows) {
      const row = record(raw);
      const amount = num(row?.balance);
      const currency = row?.currency;
      if (amount === undefined || (currency !== "CNY" && currency !== "USD")) {
        throw new ParseError("Invalid Harness account wallet");
      }
      const w = wallets.get(currency) ?? { toppedUp: 0, granted: 0 };
      w[field] += amount;
      wallets.set(currency, w);
    }
  }
  const picked = pickBalance([...wallets].map(([currency, w]) => ({
    currency, total_balance: w.toppedUp + w.granted, granted_balance: w.granted, topped_up_balance: w.toppedUp,
  })));
  if (!picked) throw new ParseError("Harness account has no usable wallets");
  return { balances: [picked], windows: [] };
}

// ---- Kimi ----

function percentFrom(d) {
  const limit = num(d.limit);
  if (limit === undefined || limit <= 0) return undefined;
  const used = num(d.used);
  if (used !== undefined && used >= 0) return clamp(Math.min(1, used / limit) * 100);
  const remaining = num(d.remaining);
  if (remaining !== undefined && remaining >= 0 && remaining <= limit) return clamp(((limit - remaining) / limit) * 100);
  return undefined;
}

function windowId(w) {
  const unit = typeof w?.timeUnit === "string" ? w.timeUnit.toLowerCase().replace(/^time_unit_/, "") : "";
  const d = num(w?.duration);
  if (!unit || d === undefined) return undefined;
  if (unit.startsWith("hour")) return d % 24 === 0 ? `${d / 24}d` : `${d}h`;
  if (unit.startsWith("day")) return d === 7 ? "7d" : `${d}d`;
  if (unit.startsWith("week")) return d === 1 ? "7d" : `${d * 7}d`;
  return undefined;
}

function parseKimi(body) {
  const root = record(body);
  if (!root) throw new ParseError("Kimi response is not an object");
  if (root.error != null || root.status === false) throw new ParseError("Kimi response contains an API error");
  const found = new Map();
  for (const raw of Array.isArray(root.limits) ? root.limits : []) {
    const row = record(raw);
    const detail = record(row?.detail);
    const id = windowId(record(row?.window));
    const pct = detail ? percentFrom(detail) : undefined;
    if (!id || pct === undefined || found.has(id)) continue;
    const resetsAt = epochMs(detail.resetTime ?? detail.reset_at ?? detail.resetsAt);
    found.set(id, { id, usedPercent: pct, ...(resetsAt === undefined ? {} : { resetsAt }) });
  }
  const usage = record(root.usage);
  if (usage && !found.has("7d")) {
    const pct = percentFrom(usage);
    if (pct !== undefined) {
      const resetsAt = epochMs(usage.resetTime ?? usage.reset_at ?? usage.resetsAt);
      found.set("7d", { id: "7d", usedPercent: pct, ...(resetsAt === undefined ? {} : { resetsAt }) });
    }
  }
  if (found.size === 0) throw new ParseError("Kimi response has no usable window");
  return { balances: [], windows: [...found.values()] };
}

function parseKimiBalance(body) {
  const root = record(body);
  if (!root) throw new ParseError("Kimi balance is not an object");
  const data = record(root.data);
  if (!data) throw new ParseError(`Kimi balance error: ${root.error ?? root.code ?? "unknown"}`);
  const amount = num(data.available_balance);
  if (amount === undefined) throw new ParseError("Kimi balance has no available_balance");
  const granted = num(data.voucher_balance);
  const toppedUp = num(data.cash_balance);
  return {
    balances: [
      {
        amount,
        currency: "CNY",
        ...(granted === undefined ? {} : { granted }),
        ...(toppedUp === undefined ? {} : { toppedUp }),
      },
    ],
    windows: [],
  };
}

const PARSERS = {
  "minimax:plan": parseMinimaxPlan,
  "minimax:tokenplan": parseMinimaxPlan,
  "minimax:credits": parseMinimaxCredits,
  "zai:plan": parseZai,
  "deepseek:api": parseDeepseekApi,
  "deepseek:account": parseDeepseekAccount,
  "kimi:balance": parseKimiBalance,
  "kimi:plan": parseKimi,
};

// ---- 通用解析（用户自定义厂商用） ----
//
// 规则对象由 vendors.js 的 normalizeParser 归一化：
//   { kind: "balance", path: "data.balance", currency: "CNY" }
//   { kind: "windows", path: "data.limits", idField: "id", usedField: "used",
//     limitField: "limit", remainingField: "remaining", resetField: "resetAt" }
// path 是点号路径，取不到就当作没这个字段。

function atPath(root, path) {
  if (typeof path !== "string" || path === "") return undefined;
  let current = root;
  for (const part of path.split(".")) {
    if (current === null || current === undefined) return undefined;
    current = current[part];
  }
  return current;
}

function parseGenericBalance(body, rule) {
  const raw = atPath(body, rule.path);
  const source = record(raw);
  const amount = source ? num(source.amount ?? source.balance ?? source.total) : num(raw);
  if (amount === undefined) throw new ParseError("balance path has no numeric value");
  const currency = (source?.currency ?? rule.currency ?? "").toString().toUpperCase();
  return { balances: [{ amount, currency }], windows: [] };
}

function parseGenericWindows(body, rule) {
  const raw = atPath(body, rule.path);
  const list = Array.isArray(raw) ? raw : raw === undefined ? [] : [raw];
  const windows = [];
  for (const item of list) {
    const row = record(item);
    if (!row) continue;
    const id = String(row[rule.idField] ?? "").trim();
    if (id === "") continue;
    const used = num(row[rule.usedField]);
    const limit = num(row[rule.limitField]);
    const remaining = num(row[rule.remainingField]);
    let usedPercent;
    if (limit !== undefined && limit > 0) {
      if (used !== undefined) usedPercent = clamp(Math.min(1, used / limit) * 100);
      else if (remaining !== undefined) usedPercent = clamp(Math.min(1, Math.max(0, (limit - remaining) / limit)) * 100);
    }
    if (usedPercent === undefined) continue;
    const resetsAt = epochMs(row[rule.resetField]);
    windows.push({ id, usedPercent, ...(resetsAt === undefined ? {} : { resetsAt }) });
  }
  if (windows.length === 0) throw new ParseError("windows path has no usable window");
  return { balances: [], windows };
}

export { ParseError };
export function parseReading(key, payload) {
  const fn = PARSERS[key];
  if (!fn) throw new ParseError(`unknown reading key: ${key}`);
  return fn(payload);
}

/**
 * 按规则解析。rule 可以是内置解析器名（字符串），也可以是通用规则对象。
 * @param {string|object} rule
 * @param {unknown} payload
 */
export function parseWithRule(rule, payload) {
  if (typeof rule === "string") return parseReading(rule, payload);
  if (!rule || typeof rule !== "object") throw new ParseError("parser rule is missing");
  if (rule.kind === "windows") return parseGenericWindows(payload, rule);
  return parseGenericBalance(payload, rule);
}

const VENDOR_RULES = [
  ["minimax", /minimax/i],
  ["zai", /glm|zhipu|bigmodel/i],
  ["kimi", /kimi|moonshot/i],
  ["deepseek", /deepseek/i],
];

export function vendorOfModel(model) {
  if (typeof model !== "string") return null;
  for (const [vendor, re] of VENDOR_RULES) if (re.test(model)) return vendor;
  return null;
}
