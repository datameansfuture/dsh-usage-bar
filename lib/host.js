// 宿主侧：把「有哪些凭据 → 打哪些官方端点 → 存快照」串起来，并通过 Typert 暴露给 client。
// 密钥只在这里出现：用来拼请求头、用来把错误信息里的密钥抹掉；快照和 RPC 返回值都不带密钥。
import { SOURCES, ACCOUNT_KEY, sourceOf, CONSOLE_COOKIE_ENV, CONSOLE_COOKIE_FILE, USAGE_BAR_DIR } from "./sources.js";
import { parseReading } from "./parse.js";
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
async function apiKeyFor(source, lookup) {
  for (const ref of source.refs) {
    const key = await lookup.resolve(ref);
    if (key !== undefined) return { key, ref };
  }
  return undefined;
}

function httpEntries(source, apiKey, fetch, cookie) {
  return source.requests(apiKey, cookie).map((request) => ({
    key: request.key,
    vendor: source.id,
    secret: request.secret ?? apiKey,
    // 带 Cookie 的端点带节流窗口；store 据此决定多久才再打一次。
    throttle: request.throttle,
    read: async (signal) => {
      let response;
      try {
        response = await fetch(request.url, { headers: request.headers, signal, redirect: "error" });
      } catch (error) {
        throw new Error(`network: ${error?.message ?? error}`);
      }
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response.json();
    },
  }));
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
  const secretsByKey = new Map();

  async function buildEntries() {
    const entries = [];
    const reader = accountReader(account);
    if (reader) {
      entries.push(reader);
    } else {
      const apiKey = await apiKeyFor(sourceOf("deepseek"), lookup);
      if (apiKey) entries.push(...httpEntries(sourceOf("deepseek"), apiKey.key, fetch));
    }
    // MiniMax 控制台 Cookie 只给 minimax 用（积分余额），别的厂商拿不到也不需要
    const cookie = consoleCookie(deps);
    for (const source of SOURCES) {
      if (source.id === "deepseek") continue;
      const apiKey = await apiKeyFor(source, lookup);
      if (apiKey) entries.push(...httpEntries(source, apiKey.key, fetch, cookie));
    }
    for (const e of entries) secretsByKey.set(e.key, e.secret);
    return entries.map((e) => ({
      key: e.key,
      throttle: e.throttle,
      read: async (signal) => {
        try {
          return parseReading(e.key, await e.read(signal));
        } catch (error) {
          throw new Error(redact(error, e.secret));
        }
      },
    }));
  }

  async function getState(force) {
    await store.refresh(await buildEntries(), { force: force === true });
    return {
      sources: SOURCES.map((s) => ({ id: s.id, label: s.label })),
      snapshots: store.all(),
      checkedAt: Date.now(),
    };
  }

  async function describeCredentials() {
    const out = [];
    for (const source of SOURCES) {
      for (const ref of source.refs) {
        out.push({ ref, source: source.id, configured: (await lookup.resolve(ref)) !== undefined });
      }
    }
    if (accountReader(account)) out.push({ ref: "deepseek-account", source: "deepseek", configured: true });
    return out;
  }

  class UsageBarService {
    getState(force) {
      return getState(force);
    }
    describeCredentials() {
      return describeCredentials();
    }
  }
  Object.defineProperty(UsageBarService.prototype, REMOTE_METHODS, {
    configurable: true,
    value: Object.freeze({
      version: 1,
      methods: Object.freeze([
        Object.freeze({ method: "getState", invocation: Object.freeze({ kind: "direct" }) }),
        Object.freeze({ method: "describeCredentials", invocation: Object.freeze({ kind: "direct" }) }),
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

  return { service, getState, describeCredentials, start, stop, snapshots: store.all };
}
