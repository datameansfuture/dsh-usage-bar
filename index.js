// usage-bar 插件入口。
//
// 两种导出形态只用第一种（export function apply）：官方文档说 index.js 不要混用两种。
//   · export const name —— 必须与 package.json 的 name 逐字一致，否则 profile 装载认不出。
//   · export const inject —— cordis 依赖声明：timer（ctx.interval）、webServer（宿主 HTTP 路由）。
//
// 宿主侧注册一条只读 JSON 路由 /api/usage-bar/state，给手机端扩展页读额度。
// 路由挂在宿主自己的 webServer 上（扩展数据代理转发到的就是同一个端口、同一个 webServer）。

import { createUsageBar } from "./lib/host.js";
import { SOURCES } from "./lib/sources.js";

export const name = "@local/usage-bar";
export const inject = ["timer", "webServer"];

const ROUTE_PREFIX = "/api/usage-bar";

function json(res, status, body) {
  res.statusCode = status;
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.setHeader("cache-control", "no-store");
  res.end(JSON.stringify(body));
}

// 拿鉴权服务。ctx.get 找不到时可能抛异常，两种取法都试一遍。
function connectionOf(ctx) {
  try {
    const found = ctx.get("connection");
    if (found) return found;
  } catch (err) {
    // 忽略，走下面的兜底
  }
  return Reflect.get(ctx, "connection");
}

// 宿主不会替插件路由鉴权，每个请求自己走一遍 Host/Origin 与登录凭证检查；
// 拿不到鉴权服务时一律拒绝（fail-closed）。
function requestRejection(ctx, req) {
  const connection = connectionOf(ctx);
  if (typeof connection?.requestRejection !== "function") return 403;
  return connection.requestRejection({ headers: req.headers });
}

export function apply(ctx) {
  const bar = createUsageBar(ctx);
  bar.start();
  ctx.effect(() => () => bar.stop(), "usage-bar: stop");

  ctx.inject(["webServer"], (scoped) => {
    scoped.effect(
      () =>
        scoped.webServer.register(
          {
            kind: "prefix",
            path: ROUTE_PREFIX,
            handler: async (req, res) => {
              try {
                const rejection = requestRejection(ctx, req);
                if (rejection) {
                  json(res, rejection, { error: "unauthorized" });
                  return;
                }
                const url = new URL(req.url || "/", "http://local");
                const sub = url.pathname.replace(/^\/api\/usage-bar\/?/, "");
                if (sub !== "state") {
                  json(res, 404, { error: "not-found" });
                  return;
                }
                // 读数要现取，但不能让手机干等厂商接口：最多等 10 秒，
                // 超时就先返回上一次缓存（store 里已有值照样给出）。
                await Promise.race([
                  bar.getState(false).catch(() => {}),
                  new Promise((resolve) => setTimeout(resolve, 10_000)),
                ]);
                json(res, 200, {
                  sources: SOURCES.map((s) => ({ id: s.id, label: s.label })),
                  snapshots: bar.snapshots(),
                  checkedAt: Date.now(),
                });
              } catch (err) {
                json(res, 500, { error: String(err?.message || err) });
              }
            },
          },
          "usage-bar: /api/usage-bar routes",
        ),
    );
  });
}
