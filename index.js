// DSH 插件入口：host 侧只在 apply 里装配 usage-bar 服务。
import { createUsageBar } from "./lib/host.js";

export const inject = ["timer"];

export function apply(ctx) {
  const bar = createUsageBar(ctx);
  bar.start();
  ctx.effect(() => () => bar.stop(), "usage-bar: stop");
}
