// 宿主侧：把「有哪些凭据 → 打哪些官方端点 → 存快照」串起来，并通过 Typert 暴露给 client。
// 密钥只在这里出现：用来拼请求头、用来把错误信息里的密钥抹掉；快照和 RPC 返回值都不带密钥。
//
// 厂商列表来自 lib/vendors.js（内置四家是声明式的，用户可在设置里开关或加自己的），
// 用户的开关与自定义定义存在 ~/.dsh/usage-bar/settings.json（见 lib/settings.js）。
import {
  ACCOUNT_KEY,
  CONSOLE_COOKIE_ENV,
  CONSOLE_COOKIE_FILE,
  USAGE_BAR_DIR,
  headersFor,
  mergeVendors,
  listVendors,
  secretFor,
} from "./vendors.js";
import { parseWithRule } from "./parse.js";
import { readSettings, writeSettings } from "./settings.js";
import { createStore } from "./store.js";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const SERVICE_KEY = "usageBar";
export const NAMESPACE = "usageBar";
export const REMOTE_METHODS = "@deepseek-ai/dsh-typert-protocol/remote-methods";
const REFRESH_INTERVAL_MS = 5 * 60_000;

function clientMetadata() {
  return {
    version: "",
    locale: Intl.DateTimeFormat().resolvedOptions().locale,
    timezoneOffsetSeconds: -new Date().getTimezoneOffset() * 60,
  };
}

/** Harness 登录账号可用 = 能拿到会话 且 getBalance 是函数。 */
function accountReader(account) {
  if (!account || typeof account.getBalance !== "function" || typeof account.getPlatformSession !== "function") return undefined;
  let session;
  try {
    session = account.getPlatformSession();
  } catch {
    return undefined;
  }
  if (!session?.origin || !session?.token) return undefined;
  return {
    key: ACCOUNT_KEY,
    vendor: "deepseek",
    secret: String(session.token),
    parser: ACCOUNT_KEY,
    read: async () => {
      const payload = await account.getBalance(clientMetadata());
      if (payload === null || payload === undefined) throw new Error("Harness account balance is unavailable (login expired?)");
      return payload;
    },
  };
}

/** 只读解析 ~/.dsh/.credentials.yaml 的 refs: 段（平台服务没答上来的兜底）。 */
export function refFromCredentialsDocument(text, ref) {
  let inRefs = false;
  for (const line of text.split(/\r?\n/)) {
    if (/^[A-Za-z_][A-Za-z0-9_]*:/.test(line)) { inRefs = line.startsWith("refs:"); continue; }
    if (!inRefs) continue;
    const m = /^\s+([A-Za-z_][A-Za-z0-9_]*):\s*(.*)$/.exec(line);
    if (!m || m[1] !== ref) continue;
    const raw = (m[2] ?? "").trim();
    if (raw === "" || raw === "null" || raw === "~") return undefined;
    const quoted = /^(['"])(.*)\1$/.exec(raw);
    return quoted ? (quoted[2] ?? "") : raw;
  }
  return undefined;
}

function credentialsPath(deps) {
  if (deps.credentialsPath) return deps.credentialsPath;
  const home = deps.dshHome ?? process.env.DSH_HOME;
  return join((home && home.trim() !== "" ? home : join(homedir(), ".dsh")), ".credentials.yaml");
}

/**
 * 凭据解析：平台 credentials 服务优先（异步，返回 {value, source}）；
 * 它答不上来时按 宿主 process.env → ~/.dsh/.credentials.yaml 的 refs 兜底。
 * 平台对 env 来源的 key 实测会返回 undefined（旧插件同理），所以兜底不是可选项。
 */
function credentialLookup(ctx, deps) {
  const environment = deps.environment ?? process.env;
  const path = credentialsPath(deps);
  const clean = (v) => (typeof v === "string" && v.trim() !== "" ? v.trim() : undefined);
  const fromEnvironment = (ref) => clean(environment[ref]);
  const fromFile = (ref) => {
    try {
      return clean(refFromCredentialsDocument(readFileSync(path, "utf8"), ref));
    } catch {
      return undefined;
    }
  };
  return {
    async resolve(ref) {
      try {
        const provider = ctx.get("credentials");
        const described = provider === undefined ? undefined : await provider.resolve(ref);
        const value = clean(described?.value);
        if (value !== undefined) return value;
      } catch {
        // 平台服务异常按「未配置」处理，不让整个状态栏崩掉
      }
      return fromEnvironment(ref) ?? fromFile(ref);
    },
  };
}

/** 从凭据里挑第一把能用的（refs 顺序即优先级）。 */
async function apiKeyFor(vendor, lookup) {
  for (const ref of vendor.refs ?? []) {
    const key = await lookup.resolve(ref);
    if (key !== undefined) return { key, ref };
  }
  return undefined;
}

/**
 * 把一个厂商的请求摊平成可轮询的条目。
 * 认证方式决定「需要什么」：bearer/raw/header 需要 API key，cookie 需要网页会话 Cookie，none 什么都不需要。
 */
function entriesForVendor(vendor, { key, cookie, fetch }) {
  const entries = [];
  for (const request of vendor.requests ?? []) {
    const auth = request.auth ?? { type: "none" };
    const needsKey = auth.type !== "cookie" && auth.type !== "none";
    if (needsKey && !key) continue;
    if (auth.type === "cookie" && !cookie) continue;
    const headers = headersFor(request, { key, cookie });
    const secret = secretFor(request, { key, cookie });
    entries.push({
      key: request.key,
      vendor: vendor.id,
      secret,
      // 带 Cookie 的端点带节流窗口；store 据此决定多久才再打一次。
      throttle: request.throttle,
      parser: request.parser,
      read: async (signal) => {
        let response;
        try {
          response = await fetch(request.url, { headers, signal, redirect: "error" });
        } catch (error) {
          throw new Error(`network: ${error?.message ?? error}`);
        }
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.json();
      },
    });
  }
  return entries;
}

/**
 * MiniMax 控制台会话 Cookie：官方开放平台 API 不返回积分余额，
 * 只有控制台接口 GET /backend/account/token_plan_credit 认网页 Cookie。
 * 取值顺序：~/.dsh/usage-bar/minimax-cookie 文件第一行 → env MINIMAX_CONSOLE_COOKIE。
 * 文件优先，这样换 Cookie 不用重启 DSH。
 */
function consoleCookie(deps) {
  const environment = deps.environment ?? process.env;
  const home = deps.dshHome ?? process.env.DSH_HOME;
  const base = home && home.trim() !== "" ? home.trim() : join(homedir(), ".dsh");
  try {
    const text = readFileSync(join(base, USAGE_BAR_DIR, CONSOLE_COOKIE_FILE), "utf8");
    const line = text.split(/\r?\n/).map((l) => l.trim()).find((l) => l !== "");
    if (line) return line;
  } catch {
    // 没有 cookie 文件是正常状态：只是不显示积分余额
  }
  const fromEnv = environment[CONSOLE_COOKIE_ENV];
  return typeof fromEnv === "string" && fromEnv.trim() !== "" ? fromEnv.trim() : undefined;
}

function redact(error, secret) {
  const text = String(error?.message ?? error);
  return secret ? text.replaceAll(secret, "[redacted]") : text;
}

export function createUsageBar(ctx, deps = {}) {
  const fetch = deps.fetch ?? globalThis.fetch;
  const store = deps.store ?? createStore();
  const lookup = credentialLookup(ctx, deps);
  const account = (() => { try { return ctx.get("deepseekAccount"); } catch { return undefined; } })();
  const reader = accountReader(account);

  /** 当前生效的厂商列表（内置 + 用户自定义，去掉被禁用的）。 */
  function activeVendors() {
    const { settings, issues } = readSettings(deps);
    const merged = mergeVendors(settings);
    return { vendors: merged.vendors, issues: [...issues, ...merged.issues] };
  }

  async function buildEntries() {
    const entries = [];
    const { vendors } = activeVendors();
    // MiniMax 控制台 Cookie 只给声明了 cookie 认证的请求用，别的厂商拿不到也不需要
    const cookie = consoleCookie(deps);
    for (const vendor of vendors) {
      // DeepSeek 登录态能读账户余额时优先用它，不去打 API key 端点
      if (vendor.id === "deepseek" && reader) {
        entries.push(reader);
        continue;
      }
      const auth = await apiKeyFor(vendor, lookup);
      entries.push(...entriesForVendor(vendor, { key: auth?.key, cookie, fetch }));
    }
    return entries.map((e) => ({
      key: e.key,
      throttle: e.throttle,
      read: async (signal) => {
        try {
          return parseWithRule(e.parser, await e.read(signal));
        } catch (error) {
          throw new Error(redact(error, e.secret));
        }
      },
    }));
  }

  async function getState(force) {
    await store.refresh(await buildEntries(), { force: force === true });
    const { vendors } = activeVendors();
    return {
      sources: vendors.map((v) => ({ id: v.id, label: v.label, custom: v.custom === true })),
      snapshots: store.all(),
      checkedAt: Date.now(),
    };
  }

  async function describeCredentials() {
    const out = [];
    // 凭据面板跟设置页一致，列出全部厂商（含已停用的），否则停用后看不到它的凭据状态
    const { settings } = readSettings(deps);
    const { vendors } = listVendors(settings);
    for (const vendor of vendors) {
      for (const ref of vendor.refs ?? []) {
        out.push({ ref, source: vendor.id, configured: (await lookup.resolve(ref)) !== undefined });
      }
    }
    if (reader) out.push({ ref: "deepseek-account", source: "deepseek", configured: true });
    return out;
  }

  /** 设置面板要用的完整视图：当前设置 + 解析出来的问题 + 全部厂商（含已停用的）。 */
  async function getSettings() {
    const { settings, issues } = readSettings(deps);
    const merged = listVendors(settings);
    return {
      settings,
      issues: [...issues, ...merged.issues],
      vendors: merged.vendors.map((v) => ({
        id: v.id,
        label: v.label,
        custom: v.custom === true,
        disabled: v.disabled === true,
        refs: v.refs ?? [],
        requests: (v.requests ?? []).map((r) => ({ key: r.key, url: r.url })),
      })),
    };
  }

  /** 保存设置。写完立刻重建条目，下一次刷新按新设置走。 */
  async function saveSettings(next) {
    const path = writeSettings(next, deps);
    const view = await getSettings();
    return { ...view, path };
  }

  class UsageBarService {
    getState(force) {
      return getState(force);
    }
    describeCredentials() {
      return describeCredentials();
    }
    getSettings() {
      return getSettings();
    }
    saveSettings(settings) {
      return saveSettings(settings);
    }
  }
  Object.defineProperty(UsageBarService.prototype, REMOTE_METHODS, {
    configurable: true,
    value: Object.freeze({
      version: 1,
      methods: Object.freeze([
        Object.freeze({ method: "getState", invocation: Object.freeze({ kind: "direct" }) }),
        Object.freeze({ method: "describeCredentials", invocation: Object.freeze({ kind: "direct" }) }),
        Object.freeze({ method: "getSettings", invocation: Object.freeze({ kind: "direct" }) }),
        Object.freeze({ method: "saveSettings", invocation: Object.freeze({ kind: "direct" }) }),
      ]),
    }),
  });
  const service = new UsageBarService();
  Object.defineProperty(service, "typertRemote", {
    enumerable: false,
    writable: false,
    configurable: false,
    value: Object.freeze({ service, serviceKey: SERVICE_KEY, namespace: NAMESPACE }),
  });

  let timer;
  let stopScheduled;
  function start() {
    if (timer) return;
    ctx.provide(SERVICE_KEY, service);
    const schedule = deps.schedule ?? ((fn) => { fn(); return () => {}; });
    ctx.on("session/event", (...args) => {
      if (args[1]?.type === "turn/end") stopScheduled = schedule(() => void getState(false));
    });
    if (typeof ctx.interval === "function") {
      ctx.effect(() => {
        timer = ctx.interval(() => void getState(false), REFRESH_INTERVAL_MS);
        return () => { if (typeof timer === "function") timer(); timer = undefined; };
      });
    }
  }
  function stop() {
    if (typeof stopScheduled === "function") stopScheduled();
    stopScheduled = undefined;
  }

  return {
    service,
    getState,
    describeCredentials,
    getSettings,
    saveSettings,
    start,
    stop,
    snapshots: store.all,
  };
}
