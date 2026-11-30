// 厂商定义。内置四家是声明式数据，用户可在设置里开关它们、加自己的厂商。
//
// 一个厂商 = { id, label, refs, requests[] }
// 一个请求 = { key, url, auth, headers, parser, ... }
//   auth.type: bearer（Authorization: Bearer <key>）
//              raw   （Authorization: <key>，智谱就是这样）
//              header(<name>, <prefix>)（自定义头，如 x-api-key）
//              cookie（用控制台会话 Cookie，MiniMax 积分余额用）
//              none
//   parser: 字符串 = 内置解析器名；对象 = 通用解析规则（见 parse.js）
//
// 密钥只在这里被引用（refs 指环境变量名），值由 host.js 从凭据服务取。

// 带网页 Cookie 的控制台端点比开放平台 API 更容易被限流，
// 所以给它一个 5~50 分钟的随机冷却窗口：既不频繁打，也不形成固定节奏。
export const COOKIE_THROTTLE = { minMs: 5 * 60_000, maxMs: 50 * 60_000 };

// 插件在 ~/.dsh 下自有的目录与文件名。
export const USAGE_BAR_DIR = "usage-bar";
export const SETTINGS_FILE = "settings.json";
export const CONSOLE_COOKIE_ENV = "MINIMAX_CONSOLE_COOKIE";
export const CONSOLE_COOKIE_FILE = "minimax-cookie";

// Harness 登录账号余额的读数 key（不是厂商端点，是平台账号）。
export const ACCOUNT_KEY = "deepseek:account";

export const BUILTIN_VENDORS = [
  {
    id: "deepseek",
    label: "DeepSeek",
    refs: ["DEEPSEEK_API_KEY"],
    requests: [
      {
        key: "deepseek:api",
        url: "https://api.deepseek.com/user/balance",
        auth: { type: "bearer" },
        headers: { accept: "application/json" },
        parser: "deepseek:api",
      },
    ],
  },
  {
    id: "minimax",
    label: "MiniMax",
    refs: ["MINIMAX_API_KEY"],
    requests: [
      {
        key: "minimax:plan",
        url: "https://api.minimaxi.com/v1/api/openplatform/coding_plan/remains",
        auth: { type: "bearer" },
        headers: { accept: "application/json" },
        parser: "minimax:plan",
      },
      {
        // 积分余额（Credits）只认控制台会话 Cookie，开放平台 API 不返回。
        key: "minimax:credits",
        url: "https://api.minimaxi.com/backend/account/token_plan_credit",
        auth: { type: "cookie" },
        headers: { accept: "application/json" },
        parser: "minimax:credits",
        throttle: COOKIE_THROTTLE,
        needsCookie: true,
      },
    ],
  },
  {
    id: "zai",
    label: "GLM",
    refs: ["Z_AI_API_KEY", "GLM_API_KEY"],
    requests: [
      {
        key: "zai:plan",
        url: "https://open.bigmodel.cn/api/monitor/usage/quota/limit",
        // 智谱的 Authorization 是裸 key，不加 Bearer
        auth: { type: "raw" },
        headers: { "accept-language": "zh-CN,zh", "content-type": "application/json" },
        parser: "zai:plan",
      },
    ],
  },
  {
    id: "kimi",
    label: "Kimi",
    refs: ["KIMI_API_KEY", "MOONSHOT_API_KEY"],
    requests: [
      {
        // 按量付费（platform key, sk-ms-…）只有余额，没有 5h/周窗。
        // 注意别用 api.kimi.com/coding/v1/usages：platform key 在那里回 401
        // "The API Key appears to be invalid or may have expired"。
        key: "kimi:balance",
        url: "https://api.moonshot.cn/v1/users/me/balance",
        auth: { type: "bearer" },
        headers: { accept: "application/json" },
        parser: "kimi:balance",
      },
    ],
  },
];

export const BUILTIN_VENDOR_IDS = BUILTIN_VENDORS.map((v) => v.id);

const ID_RE = /^[a-z][a-z0-9_-]*$/;

/** 校验并归一化用户自定义的厂商定义；不合法就丢弃并给出原因。 */
export function normalizeCustomVendor(raw) {
  if (!raw || typeof raw !== "object") return { error: "vendor must be an object" };
  const id = typeof raw.id === "string" ? raw.id.trim() : "";
  if (!ID_RE.test(id)) return { error: `invalid vendor id: ${id || "(empty)"}` };
  if (BUILTIN_VENDOR_IDS.includes(id)) return { error: `vendor id conflicts with builtin: ${id}` };
  const label = typeof raw.label === "string" && raw.label.trim() !== "" ? raw.label.trim() : id;
  const refs = Array.isArray(raw.refs) ? raw.refs.filter((r) => typeof r === "string" && r.trim() !== "").map((r) => r.trim()) : [];
  const requests = Array.isArray(raw.requests) ? raw.requests : [];
  if (requests.length === 0) return { error: `vendor ${id} has no requests` };
  const out = [];
  for (const request of requests) {
    if (!request || typeof request !== "object") return { error: `vendor ${id} has a malformed request` };
    const key = typeof request.key === "string" ? request.key.trim() : "";
    const url = typeof request.url === "string" ? request.url.trim() : "";
    if (key === "" || url === "") return { error: `vendor ${id} has a request without key or url` };
    if (key.includes(":")) return { error: `request key must not contain ":": ${key}` };
    if (!/^https?:\/\//.test(url)) return { error: `request url must be http(s): ${url}` };
    out.push({
      key: `${id}:${key}`,
      url,
      auth: normalizeAuth(request.auth),
      headers: request.headers && typeof request.headers === "object" ? { ...request.headers } : {},
      parser: normalizeParser(request.parser),
      ...(request.throttle && typeof request.throttle === "object"
        ? {
            throttle: {
              minMs: Number(request.throttle.minMs) || 0,
              maxMs: Number(request.throttle.maxMs) || 0,
            },
          }
        : {}),
    });
  }
  if (out.length === 0) return { error: `vendor ${id} has no usable request` };
  return { vendor: { id, label, refs, requests: out, custom: true } };
}

function normalizeAuth(auth) {
  if (!auth || typeof auth !== "object") return { type: "bearer" };
  const type = typeof auth.type === "string" ? auth.type.trim().toLowerCase() : "bearer";
  if (type === "header") {
    const header = typeof auth.header === "string" ? auth.header.trim() : "";
    if (header === "") return { type: "bearer" };
    return { type: "header", header, prefix: typeof auth.prefix === "string" ? auth.prefix : "" };
  }
  if (type === "bearer" || type === "raw" || type === "cookie" || type === "none") return { type };
  return { type: "bearer" };
}

function normalizeParser(parser) {
  if (typeof parser === "string" && parser !== "") return parser;
  if (!parser || typeof parser !== "object") return { kind: "balance", path: "", currency: "" };
  const kind = parser.kind === "windows" ? "windows" : "balance";
  return {
    kind,
    path: typeof parser.path === "string" ? parser.path.trim() : "",
    currency: typeof parser.currency === "string" ? parser.currency.trim().toUpperCase() : "",
    idField: typeof parser.idField === "string" ? parser.idField.trim() : "id",
    usedField: typeof parser.usedField === "string" ? parser.usedField.trim() : "used",
    limitField: typeof parser.limitField === "string" ? parser.limitField.trim() : "limit",
    remainingField: typeof parser.remainingField === "string" ? parser.remainingField.trim() : "remaining",
    resetField: typeof parser.resetField === "string" ? parser.resetField.trim() : "resetAt",
  };
}

/**
 * 合并内置与自定义厂商。
 * @param {object} settings - { disabledVendors: string[], customVendors: object[] }
 * @returns {{ vendors: object[], issues: string[] }}
 */
export function mergeVendors(settings = {}) {
  const disabled = new Set(Array.isArray(settings.disabledVendors) ? settings.disabledVendors : []);
  const issues = [];
  const vendors = BUILTIN_VENDORS.filter((v) => !disabled.has(v.id)).map((v) => ({ ...v, custom: false }));
  for (const raw of Array.isArray(settings.customVendors) ? settings.customVendors : []) {
    const result = normalizeCustomVendor(raw);
    if (result.error) {
      issues.push(result.error);
      continue;
    }
    if (vendors.some((v) => v.id === result.vendor.id)) {
      issues.push(`duplicate vendor id: ${result.vendor.id}`);
      continue;
    }
    vendors.push(result.vendor);
  }
  return { vendors, issues };
}

/**
 * 设置面板要用的完整列表：包含被停用的厂商，并带上 disabled 标记。
 * 设置页必须能看见已停用的厂商，否则一旦停用就没有 UI 能再把它启用回来。
 * @param {object} settings - { disabledVendors: string[], customVendors: object[] }
 * @returns {{ vendors: object[], issues: string[] }}
 */
export function listVendors(settings = {}) {
  const disabled = new Set(Array.isArray(settings.disabledVendors) ? settings.disabledVendors : []);
  const issues = [];
  const vendors = BUILTIN_VENDORS.map((v) => ({ ...v, custom: false, disabled: disabled.has(v.id) }));
  for (const raw of Array.isArray(settings.customVendors) ? settings.customVendors : []) {
    const result = normalizeCustomVendor(raw);
    if (result.error) {
      issues.push(result.error);
      continue;
    }
    if (vendors.some((v) => v.id === result.vendor.id)) {
      issues.push(`duplicate vendor id: ${result.vendor.id}`);
      continue;
    }
    vendors.push({ ...result.vendor, disabled: false });
  }
  return { vendors, issues };
}

/** 给请求补上认证头。key 为凭据值，cookie 为控制台会话 Cookie。 */
export function headersFor(request, { key, cookie } = {}) {
  const headers = { ...(request.headers ?? {}) };
  const auth = request.auth ?? { type: "none" };
  switch (auth.type) {
    case "bearer":
      if (key) headers.authorization = `Bearer ${key}`;
      break;
    case "raw":
      if (key) headers.authorization = key;
      break;
    case "header":
      if (key) headers[auth.header] = `${auth.prefix ?? ""}${key}`;
      break;
    case "cookie":
      if (cookie) headers.cookie = cookie;
      break;
    default:
      break;
  }
  return headers;
}

/** 这个请求实际用的密钥是什么（用于把错误信息里的密钥抹掉）。 */
export function secretFor(request, { key, cookie } = {}) {
  const auth = request.auth ?? { type: "none" };
  if (auth.type === "cookie") return cookie;
  return key;
}
