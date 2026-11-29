# dsh-usage-bar

DeepSeek Harness 插件：在会话末尾并排显示各家的官方额度与余额。

```
MiniMax · 5h 55% (4h38m) · Credits 81万｜GLM · 5h 91% (1h05m) · 7d 81%｜DeepSeek ¥69.41｜Kimi ¥65.00
```

| 厂商 | 显示内容 | 端点 | 凭据 |
|---|---|---|---|
| DeepSeek | 账号余额（已登录时）；否则 API Key 余额 | Harness 账号服务 / `api.deepseek.com/user/balance` | 登录账号 / `DEEPSEEK_API_KEY` |
| MiniMax | Coding Plan 5h 窗已用、积分余额（Credits，以万为单位） | `api.minimaxi.com/v1/api/openplatform/coding_plan/remains`、`api.minimaxi.com/backend/account/token_plan_credit` | `MINIMAX_API_KEY` + 控制台 Cookie |
| GLM | Coding Plan 5h 与周窗已用 | `open.bigmodel.cn/api/monitor/usage/quota/limit` | `Z_AI_API_KEY` 或 `GLM_API_KEY` |
| Kimi | 按量付费余额 | `api.moonshot.cn/v1/users/me/balance` | `KIMI_API_KEY` 或 `MOONSHOT_API_KEY` |

详细口径见 [docs/DETAIL.md](docs/DETAIL.md)。

## 颜色

百分比全部显示「已用」，颜色随已用升高而变红，厂商名保持中性灰加粗：

| 已用 | 颜色 |
|---|---|
| 0-25% | 深绿 |
| 25-50% | 浅绿 |
| 50-75% | 黄 |
| 75-91% | 橙 |
| 91-100% | 红 |

## 安装

DSH 插件用 `dsh` 命令安装（见 dsh-doc skill 的 plugin-development）：

```bash
dsh plugin install /path/to/dsh-usage-bar
```

或把本目录软链/克隆到 DSH profile 的依赖位置，再在 profile 的 `cordis.patch.yml` 里加一行：

```yaml
- id: usage-bar
  name: '@local/usage-bar'
  config: {}
```

替换已安装的包需要重启 DSH。

## 配置

所有凭据走 DSH 的 credentials 服务 / `~/.dsh/.env`（`Z_AI_API_KEY`、`DEEPSEEK_API_KEY`、
`MINIMAX_API_KEY`、`MOONSHOT_API_KEY` 等），插件只读不写。

MiniMax 的积分余额只有控制台网页会话能读（开放平台 API 不返回），需要额外提供 Cookie：

```bash
mkdir -p ~/.dsh/usage-bar
printf '%s' '你的 Cookie 请求头' > ~/.dsh/usage-bar/minimax-cookie
chmod 600 ~/.dsh/usage-bar/minimax-cookie
```

文件优先于环境变量 `MINIMAX_CONSOLE_COOKIE`，改完即时生效，不用重启 DSH。

积分端点带 Cookie，容易撞官方频率限制，所以插件给它单独加了**随机 5–50 分钟**的冷却窗口
（每次重新随机，不是固定间隔）；冷却期内沿用缓存旧值，不重复打接口。
其余厂商的端点仍按 60 秒最小间隔刷新。

## 手机端（AI-HUB）

桌面那条额度线是**客户端 UI 层**的 slot 注入，AI-HUB 的原生聊天界面是 React Native、不加载第三方
client bundle，所以在原生界面里看不到本插件。插件因此附带一个**手机扩展页**：

| 项 | 值 |
|---|---|
| 扩展目录 | `extensions/usage-quota/`（入口固定 `index.html`） |
| 扩展 slug | `local.usage-bar.usage-quota` |
| 宿主路由 | `GET /api/usage-bar/state` → `{sources, snapshots, checkedAt}` |
| 数据服务 | service `usage-bar`，allow `/api/usage-bar/` |

宿主路由注册在插件自己的 `index.js`（`ctx.inject(["webServer"], …)` + `ctx.webServer.register`），
扩展页通过 `window.__dshHostFetch("usage-bar", "/api/usage-bar/state")` 取数。
手机端扩展页浮在对话页卡片里（`placement: "panel"`），配色只用 App 注入的 `--dsh-theme-*`。

**改完要让手机看到新版本**：
- 宿主侧（`index.js` / `lib/`）改动**由 DSH 的插件热加载生效**，实测无需重启
  （2026-11-29 12:38：宿主进程 01:23 启动，12:06 改的 `index.js` 已在 64131/64132/64133 上
  以本插件的响应形状应答）。若发现没生效，完全退出重启 DSH 再试。
- 只改了 `package.json` 里的声明**不会**触发模块重载，要等 profile 重组或重启。
- 改完在手机扩展页下拉刷新 → 安装「额度一览」→ 同意「读取电脑数据」权限。
  扩展页的声明是「装的那一刻」定死的，事后补声明要抬 `version` 让用户重装。

## 开发

```bash
npm test        # 会先重建 client.js 与 extensions/usage-quota/shared.js 再跑 node --test
npm run build   # 只重建这两个产物
```

- `client-shared.js` 是纯函数（无 import/export），构建时内联进 `client.js`。
- `client.template.js` + `client-shared.js` → `client.js` 由 `scripts/build-client.mjs` 生成。
- 同一份 `client-shared.js` 也会生成 `extensions/usage-quota/shared.js`
  （`window.__usageBarShared`），让手机扩展页与桌面状态条用同一套口径。
- 宿主侧代码在 `lib/`，改完由插件热加载生效（必要时重启 DSH）；只改客户端时重建 `client.js` 刷新界面即可。
