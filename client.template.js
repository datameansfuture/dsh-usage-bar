window.__ModuleLoader__.load({
  id: "__PKG__",
  factory: (require) => {
    const React = require("react");
    const h = React.createElement;
    const { useState, useEffect } = React;

/*__SHARED__*/

    // 与 lib/host.js 原型上的 remote-methods 标记一一对应；端点 = <namespace>/<method>
    // 实测：参数 codec 必须是 strict（src-json 只能用于 result），否则 $mount 报
    // "generated Remote ... field \"force\" has no strict codec"
    const forceCodec = {
      mode: "strict",
      typeSymbol: "__PKG__#Force",
      create: () => ({ parse: (value) => (value === undefined ? undefined : value === true) }),
    };
    const CONTRIBUTION = {
      package: "__PKG__",
      descriptors: [
        {
          id: "__PKG__#usageBar/getState",
          service: "usageBar",
          namespace: "usageBar",
          method: "getState",
          invocation: { kind: "direct" },
          parameters: [{ name: "force", wire: "force", source: "json", acceptsUndefined: true, codec: forceCodec }],
          result: { mode: "src-json" },
        },
      ],
    };
    const POLL_INTERVAL_MS = 30000;
    const MOUNT_RETRY_MS = 500;
    const inject = ["slots", "remote"];

    // 与平台输入框下方统计行同一套字号（照抄 dsh-usage-state 实测结论，见其 DOCK_STYLE 注释）
    // 宽度按 --dsh-chat-content-width 对齐到消息正文列，避免整条贴着左侧边缘。
    const STYLE = {
      display: "flex",
      alignItems: "center",
      justifyContent: "flex-start",
      // 厂商之间已有 ｜ 分隔，gap 归零避免整条被撑出正文列
      gap: "0",
      width: "min(100%, var(--dsh-chat-content-width, 100%))",
      margin: "0 auto",
      fontSize: "calc(var(--dsh-content-font-size-secondary, 13px) - 1px)",
      lineHeight: "calc(20px + var(--dsh-content-font-delta-secondary, 0px))",
      whiteSpace: "nowrap",
      // 不用 overflow:hidden —— 文字超出正文列宽时让它溢出显示，别把 Kimi 余额截掉
      overflow: "visible",
    };
    // 颜色按「剩余百分比」分五档（用户 2026-11-28 定）：
    // 0-25 红 / 25-50 橙 / 50-75 黄 / 75-91 浅绿 / 91-100 深绿。
    // 厂商名保持中性灰，额度数字各自按档位着色，一眼扫过去只看数字的颜色。
    // 橙色没有 alias token，用底层静态色 --dsw-static-amber-600 (#dd8629)。
    const COLOR = {
      neutral: "var(--dsw-alias-label-secondary)",
      green: "var(--dsw-alias-state-success-primary)",
      lightgreen: "var(--dsw-alias-state-success-secondary)",
      yellow: "var(--dsw-alias-state-warn-primary)",
      orange: "var(--dsw-static-amber-600)",
      red: "var(--dsw-alias-state-error-primary)",
      err: "var(--dsw-alias-state-error-primary)",
    };

    function clock(ts) {
      try {
        return new Date(ts).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
      } catch {
        return "";
      }
    }

    // ctx.get 是不经 inject 的取法：本插件自己贡献的 remote.usageBar 在 $mount 之前不存在，
    // 写进 inject 会死锁。
    function remoteService(ctx) {
      try {
        return ctx.get("remote.usageBar");
      } catch {
        return undefined;
      }
    }

    function UsageBar(props) {
      const [state, setState] = useState({ view: undefined, error: undefined });
      useEffect(() => {
        let alive = true;
        const load = () => {
          const service = remoteService(ctxRef.current);
          if (!service) return false;
          service.getState(false).then(
            (result) => {
              if (!alive) return;
              const unwrapped = unwrapState(result);
              if (!unwrapped.ok) {
                setState((s) => ({ view: s.view, error: unwrapped.error }));
                return;
              }
              setState({ view: unwrapped.view, error: undefined });
            },
            (error) => { if (alive) setState((s) => ({ view: s.view, error: String(error?.message ?? error) })); },
          );
          return true;
        };
        let waited = 0;
        const early = setInterval(() => {
          if (load() || (waited += MOUNT_RETRY_MS) >= 15000) clearInterval(early);
        }, MOUNT_RETRY_MS);
        load();
        const timer = setInterval(load, POLL_INTERVAL_MS);
        return () => { alive = false; clearInterval(early); clearInterval(timer); };
      }, []);

      const segments = segmentsOf(state.view, Date.now());
      if (segments.length === 0) {
        if (!state.error) return null;
        return h("div", { style: STYLE, title: state.error }, h("span", { style: { color: COLOR.err } }, "额度 !"));
      }
      const fetchedAt = Math.max(0, ...(state.view.snapshots ?? []).map((s) => s.fetchedAt ?? 0));
      const title = segments.map((s) => s.text + (s.error ? " — " + s.error : "")).join("\n")
        + (fetchedAt ? `\n更新于 ${clock(fetchedAt)}` : "") + (state.error ? `\n${state.error}` : "");
      // 渲染结构：每个厂商一个 span（内部再按额度项嵌套 span 逐项着色），
      // 厂商之间用 "｜" 分隔；厂商内部用 " · " 分隔各额度项。
      // 厂商段做成单个 flex 子元素，STYLE.gap 只作用在厂商之间，避免整条被撑宽。
      const children = [];
      segments.forEach((s, i) => {
        if (i > 0) children.push(h("span", { key: "sep" + i, style: { color: COLOR.neutral } }, "｜"));
        const inner = [];
        inner.push(h("span", { key: "label", style: { color: COLOR.neutral, fontWeight: 600 } }, s.label));
        s.parts.forEach((p, j) => {
          const dot = j === 0 ? (s.sep ?? " · ") : " · ";
          inner.push(h("span", { key: `dot${j}`, style: { color: COLOR.neutral } }, dot));
          inner.push(h("span", {
            key: `p${j}`,
            style: { color: COLOR[p.tone] ?? COLOR.neutral },
          }, p.text));
        });
        children.push(h("span", {
          key: s.vendor,
          style: { opacity: s.stale ? "0.6" : "1" },
        }, inner));
      });
      return h("div", { style: STYLE, title }, children);
    }

    // 插槽组件的 props 里没有 ctx，用 ref 把 apply 收到的 ctx 递进去
    const ctxRef = { current: undefined };

    function apply(ctx) {
      ctxRef.current = ctx;
      ctx.effect(() => {
        let dispose;
        let cancelled = false;
        ctx.remote.$mount(CONTRIBUTION).then((off) => {
          if (cancelled) { off(); return; }
          dispose = off;
        }, (error) => {
          console.error("usage-bar: remote contribution did not mount", error);
        });
        return () => { cancelled = true; if (dispose) dispose(); };
      }, "usage-bar: remote contribution");
      // order 取 -10：排在官方 dock 占用者之前（todo=0 / goal=10 / queue=20），
      // 于是本条渲染在输入框上方「消息区末尾」那一行（红框位置），而不是被挤到待发送队列下面。
      ctx.slots.inject("conversation.input.dock", () => ctx.slots.register(
        { name: "conversation.input.dock", id: "usage-bar", order: -10 },
        (props) => h(UsageBar, props),
      ));
    }

    return { apply, inject };
  },
});
