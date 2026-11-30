# Official quota bar (dsh-usage-bar)

A quota line at the end of the conversation area (the row just above the composer) shows every
vendor's official quota side by side. Hovering it reveals each reading, the error behind it and
the time of the last refresh.

| Vendor | Shown | Endpoint | Credential |
|---|---|---|---|
| DeepSeek | Account balance when signed in, otherwise API-key balance | Harness account service / `api.deepseek.com/user/balance` | Signed-in account / `DEEPSEEK_API_KEY` |
| MiniMax | Coding Plan 5h window usage, plus credit balance (in ten-thousands) | `api.minimaxi.com/v1/api/openplatform/coding_plan/remains`, `api.minimaxi.com/backend/account/token_plan_credit` | `MINIMAX_API_KEY` + console cookie |
| GLM | Coding Plan 5h and weekly window usage | `open.bigmodel.cn/api/monitor/usage/quota/limit` | `Z_AI_API_KEY` or `GLM_API_KEY` |
| Kimi | Pay-as-you-go balance | `api.moonshot.cn/v1/users/me/balance` | `KIMI_API_KEY` or `MOONSHOT_API_KEY` |

## Semantics

- The order is fixed: **MiniMax → GLM → DeepSeek → Kimi**. It does not follow the model you are
  currently talking to, and the current vendor is not highlighted.
- Every percentage is the **used** share of the window (the endpoints return the remaining share,
  the UI shows `100 - remaining`). MiniMax has no weekly limit when `current_weekly_status` is
  `3`, and the weekly window is then hidden.
- MiniMax **credits are the point balance**, taken from the console endpoint
  `GET /backend/account/token_plan_credit`, field `balance_breakdown.total_balance` (falling back
  to `remaining_credits`, then to the sum of `buckets[].balance`). The unit is points, displayed
  in ten-thousands (`810000` → `81万`).
  The open-platform API does not return the credit balance — it only accepts a web-session
  cookie — so this row is hidden when no cookie is configured.
  The cookie goes in `~/.dsh/usage-bar/minimax-cookie` (first line) or in the
  `MINIMAX_CONSOLE_COOKIE` environment variable; the file wins, and changes take effect
  immediately without restarting DSH.
- Token Plan and Coding Plan are two separate pools but report the same numbers, so only the
  Coding Plan row is shown.

## Colours

Every percentage is the **used** share, and the colour escalates as it grows:

| Used | Colour | Token |
|---|---|---|
| 0–25% | deep green | `--dsw-alias-state-success-primary` |
| 25–50% | light green | `--dsw-alias-state-success-secondary` |
| 50–75% | yellow | `--dsw-alias-state-warn-primary` |
| 75–91% | amber | `--dsw-static-amber-600` |
| 91–100% | red | `--dsw-alias-state-error-primary` |

Vendor names stay neutral grey. Balances are not percentages, so they are not banded — only a
zero balance turns red. When a request fails but a previous value exists, the stale value is shown
dimmed; when every vendor fails, the vendor shows as `Vendor !`.

## Other behaviour

- A vendor without credentials is neither shown nor requested.
- Refresh: after every turn, every 5 minutes, and the UI reads the cache every 30 seconds. Real
  requests are limited to one per 60 seconds.
- **The cookie endpoint is throttled separately**: MiniMax credits (`minimax:credits`, which
  goes through the console cookie) enter a **random 5–50 minute** cooldown after each real
  request (re-randomised every time, never a fixed interval, so it does not form a rhythm that
  trips the vendor's rate limit). While the cooldown is active, that row keeps its cached value
  and the endpoint is not called again. Every other vendor endpoint still refreshes at a
  60-second minimum interval. A manual "refresh now" (force) breaks the cooldown and takes one
  fresh value.
- Keys are only used to call the vendor's own official domain. They never enter the snapshot,
  the RPC return value or the logs, and they are masked as `[redacted]` in error messages.
- Changing `lib/*.js` on the host side needs a DSH restart. Changing only `client-shared.js` or
  `client.template.js` needs `npm run build` to rebuild `client.js`, then a UI refresh.
