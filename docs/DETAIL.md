# 官方额度一览（@local/usage-bar）

在会话区末尾（输入框上方那一行）并排显示各家官方额度，悬停可看每段读数、错误原因与更新时间。

| 厂商 | 显示内容 | 端点 | 凭据 |
|---|---|---|---|
| DeepSeek | 账号余额（已登录时）；否则 API Key 余额 | Harness 账号服务 / `api.deepseek.com/user/balance` | 登录账号 / `DEEPSEEK_API_KEY` |
| MiniMax | Coding Plan 5h 窗已用、积分余额（Credits，以万为单位） | `api.minimaxi.com/v1/api/openplatform/coding_plan/remains`、`api.minimaxi.com/backend/account/token_plan_credit` | `MINIMAX_API_KEY` + 控制台 Cookie |
| GLM | Coding Plan 5h 与周窗已用 | `open.bigmodel.cn/api/monitor/usage/quota/limit` | `Z_AI_API_KEY` 或 `GLM_API_KEY` |
| Kimi | 按量付费余额 | `api.moonshot.cn/v1/users/me/balance` | `KIMI_API_KEY` 或 `MOONSHOT_API_KEY` |

## 口径

- 顺序固定 **MiniMax → GLM → DeepSeek → Kimi**，不随当前模型变化，也不对当前厂商做高亮。
- 百分比一律显示**已用**（端点返回的是剩余，界面做 `100 - 剩余`）。MiniMax 无周限额
  （`current_weekly_status=3`）时不显示周窗。
- MiniMax 的 **Credits 是积分余额**，来自控制台接口 `GET /backend/account/token_plan_credit`
  的 `balance_breakdown.total_balance`（缺失时退顶层 `remaining_credits`，再退 `buckets[].balance` 求和），
  单位「积分」，显示时换算成万（810000 → `81万`）。
  开放平台 API 不返回积分余额，只认网页登录 Cookie，所以没配 Cookie 时这一项不显示。
  Cookie 放 `~/.dsh/usage-bar/minimax-cookie`（第一行）或环境变量 `MINIMAX_CONSOLE_COOKIE`；
  文件优先，改完即时生效，不用重启 DSH。
- Token Plan 与 Coding Plan 是两个池但读数一致，所以只显示 Coding Plan 一条。

## 颜色

百分比全部显示「已用」（用户 2026-11-28 定稿），颜色随已用升高而变红：

| 已用 | 颜色 | token |
|---|---|---|
| 0-25% | 深绿 | `--dsw-alias-state-success-primary` |
| 25-50% | 浅绿 | `--dsw-alias-state-success-secondary` |
| 50-75% | 黄 | `--dsw-alias-state-warn-primary` |
| 75-91% | 橙 | `--dsw-static-amber-600` |
| 91-100% | 红 | `--dsw-alias-state-error-primary` |

厂商名保持中性灰；余额不是百分比，不参与分档（归零才报红）。
请求失败但仍有旧值时半透明显示旧值；全部失败显示 `厂商 !`。

## 其它

- 没配凭据的厂商不显示、不请求。
- 刷新：每回合结束后、每 5 分钟、界面每 30 秒读取缓存；真实请求最小间隔 60 秒。
- **Cookie 端点单独限流**：MiniMax 积分（`minimax:credits`，走控制台 Cookie）每次真实请求后进入
  **随机 5–50 分钟**冷却（每次重新随机取点，不是固定间隔，避免撞上官方频率限制）；
  冷却期内该段沿用缓存旧值，不重复打接口。其他厂商端点仍按 60 秒最小间隔。
  手动「立即刷新」（force）可以打破冷却立即取一次新值。
- 密钥只用于向签发方的官方域名发请求，不进入快照、RPC 返回值和日志；错误信息里会被抹成 `[redacted]`。
- 宿主侧改 `lib/*.js` 需要重启 DSH 生效；只改 `client-shared.js` / `client.template.js` 时
  跑 `npm run build` 重建 `client.js`，刷新界面即可。
