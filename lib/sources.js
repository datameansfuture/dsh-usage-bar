// 厂商端点定义。固定四家，端点都是官方域名，不可配置（YAGNI）。
// requests(apiKey, cookie) 返回该厂商所有要打的请求；key 是 snapshot 的索引。
//
// MiniMax 的三块额度：
//   · Coding Plan（/v1/api/openplatform/coding_plan/remains）→ 订阅配额的 5h 窗
//   · Token Plan（/v1/token_plan/remains）→ 另一套池，实测与上面读数一致，
//     用户要求只保留一条，所以不再请求（mmx quota 走的就是它）。
//   · 积分余额（Credits）→ 控制台会话接口 GET /backend/account/token_plan_credit，
//     开放平台 API 不返回，只认网页 Cookie；读 balance_breakdown.total_balance。

const MINIMAX = "https://api.minimaxi.com";

// 带网页 Cookie 的控制台端点比开放平台 API 更容易被限流，
// 所以给它一个 5~50 分钟的随机冷却窗口：既不频繁打，也不形成固定节奏。
export const COOKIE_THROTTLE = { minMs: 5 * 60_000, maxMs: 50 * 60_000 };

export const SOURCES = [
  {
    id: "deepseek",
    label: "DeepSeek",
    refs: ["DEEPSEEK_API_KEY"],
    requests(apiKey) {
      return [
        {
          key: "deepseek:api",
          url: "https://api.deepseek.com/user/balance",
          headers: { authorization: `Bearer ${apiKey}`, accept: "application/json" },
        },
      ];
    },
  },
  {
    id: "minimax",
    label: "MiniMax",
    refs: ["MINIMAX_API_KEY"],
    requests(apiKey, cookie) {
      const headers = { authorization: `Bearer ${apiKey}`, accept: "application/json" };
      const out = [
        { key: "minimax:plan", url: `${MINIMAX}/v1/api/openplatform/coding_plan/remains`, headers },
      ];
      // 积分余额必须带控制台会话 Cookie；没有 Cookie 就跳过，不报错也不显示。
      if (cookie) {
        out.push({
          key: "minimax:credits",
          url: `${MINIMAX}/backend/account/token_plan_credit`,
          headers: { cookie, accept: "application/json" },
          secret: cookie,
          throttle: COOKIE_THROTTLE,
        });
      }
      return out;
    },
  },
  {
    id: "zai",
    label: "GLM",
    refs: ["Z_AI_API_KEY", "GLM_API_KEY"],
    requests(apiKey) {
      return [
        {
          key: "zai:plan",
          url: "https://open.bigmodel.cn/api/monitor/usage/quota/limit",
          // 智谱的 Authorization 是裸 key，不加 Bearer
          headers: {
            authorization: apiKey,
            "accept-language": "zh-CN,zh",
            "content-type": "application/json",
          },
        },
      ];
    },
  },
  {
    id: "kimi",
    label: "Kimi",
    refs: ["KIMI_API_KEY", "MOONSHOT_API_KEY"],
    requests(apiKey) {
      return [
        // 按量付费（platform key, sk-ms-…）只有余额，没有 5h/周窗。
        // 注意别用 api.kimi.com/coding/v1/usages：platform key 在那里回 401
        // "The API Key appears to be invalid or may have expired"。
        {
          key: "kimi:balance",
          url: "https://api.moonshot.cn/v1/users/me/balance",
          headers: { authorization: `Bearer ${apiKey}`, accept: "application/json" },
        },
      ];
    },
  },
];

export function sourceOf(id) {
  return SOURCES.find((s) => s.id === id);
}

export const ACCOUNT_KEY = "deepseek:account";

// MiniMax 控制台 Cookie 的来源（按顺序）：
//   1. ~/.dsh/usage-bar/minimax-cookie 文件第一行（改完即时生效，不用重启 DSH）
//   2. ~/.dsh/.env 的 MINIMAX_CONSOLE_COOKIE（宿主进程 env，需要重启才生效）
export const CONSOLE_COOKIE_ENV = "MINIMAX_CONSOLE_COOKIE";
export const CONSOLE_COOKIE_FILE = "minimax-cookie";
export const USAGE_BAR_DIR = "usage-bar";
