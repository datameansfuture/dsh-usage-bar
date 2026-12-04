window.__ModuleLoader__.load({
  id: "__PKG__",
  factory: (require) => {
    const React = require("react");
    const h = React.createElement;
    const { useState, useEffect, useCallback } = React;

/*__SHARED__*/

    // ─────────────────────────────────────────────────────────────────────────
    // Remote 契约
    // 与 lib/host.js 的 UsageBarService 原型方法一一对应；端点 = <namespace>/<method>。
    // 两条硬规则（照 dsh-api-gateway 源码）：
    //   1. 每个参数的 codec.mode 必须是 "strict"，否则 $mount 报
    //      "generated Remote ... field \"x\" has no strict codec"。
    //   2. 参数 wire 名必须等于宿主原型方法的参数名 —— 宿主侧是按方法签名反推
    //      参数的（methodParameterNames），名字对不上，宿主会当成多传/少传参数
    //      直接报 gateway/arguments-invalid。
    //      getState(force) / describeCredentials() / getSettings() / saveSettings(settings)
    // ─────────────────────────────────────────────────────────────────────────
    const forceCodec = {
      mode: "strict",
      typeSymbol: "__PKG__#Force",
      create: () => ({ parse: (value) => (value === undefined ? undefined : value === true) }),
    };
    // 设置是开放结构（自定义厂商的 JSON 由用户自己写），codec 只做「是个对象」的校验，
    // 不裁字段 —— 裁字段会让自定义厂商配置静默丢失。
    const settingsCodec = {
      mode: "strict",
      typeSymbol: "__PKG__#Settings",
      create: () => ({
        parse: (value) => {
          if (value === undefined || value === null) return { disabledVendors: [], customVendors: [] };
          if (typeof value !== "object" || Array.isArray(value)) throw new Error("settings must be an object");
          return value;
        },
      }),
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
        {
          id: "__PKG__#usageBar/describeCredentials",
          service: "usageBar",
          namespace: "usageBar",
          method: "describeCredentials",
          invocation: { kind: "direct" },
          parameters: [],
          result: { mode: "src-json" },
        },
        {
          id: "__PKG__#usageBar/getSettings",
          service: "usageBar",
          namespace: "usageBar",
          method: "getSettings",
          invocation: { kind: "direct" },
          parameters: [],
          result: { mode: "src-json" },
        },
        {
          id: "__PKG__#usageBar/saveSettings",
          service: "usageBar",
          namespace: "usageBar",
          method: "saveSettings",
          invocation: { kind: "direct" },
          parameters: [{ name: "settings", wire: "settings", source: "json", codec: settingsCodec }],
          result: { mode: "src-json" },
        },
      ],
    };
    const POLL_INTERVAL_MS = 30000;
    const MOUNT_RETRY_MS = 500;
    const inject = ["slots", "remote"];
    // 左侧栏行 id 与 main 面板 key 必须是同一个字符串：
    // 宿主 layout.selectPanel(id) 会去 main slot 里找 key === id 的注册项。
    const PANEL_ID = "usage-bar";

    // ─────────────────────────────────────────────────────────────────────────
    // 文案：走 Client locale；宿主没装 dsh-client-locale 时退回中文内置文案。
    // ─────────────────────────────────────────────────────────────────────────
    const NS = "__PKG__";
    const DICT = {
      zh: {
        tab: "剩余血量",
        panel: "剩余血量",
        config: "额度设置",
        refresh: "刷新",
        saving: "保存中…",
        save: "保存",
        saved: "已保存",
        failed: "保存失败",
        vendors: "厂商",
        enabled: "启用",
        disabled: "已停用",
        enable: "启用",
        disable: "停用",
        on: "已启用",
        off: "已停用",
        custom: "自定义",
        builtIn: "内置",
        requests: "端点",
        credentials: "凭据",
        configured: "已配置",
        missing: "未配置",
        customVendors: "自定义厂商 JSON",
        customHint: "数组，每项含 id / label / refs / requests；保存后立即生效",
        invalidJson: "JSON 解析失败",
        issues: "问题",
        noVendors: "没有启用任何厂商",
        loading: "加载中…",
        updated: "更新于",
        stale: "（数据过期）",
        balance: "余额",
        noData: "暂无数据",
        window: "窗口",
      },
      en: {
        tab: "Remaining quota",
        panel: "Remaining quota",
        config: "Quota settings",
        refresh: "Refresh",
        saving: "Saving…",
        save: "Save",
        saved: "Saved",
        failed: "Save failed",
        vendors: "Vendors",
        enabled: "Enabled",
        disabled: "Disabled",
        enable: "Enable",
        disable: "Disable",
        on: "Enabled",
        off: "Disabled",
        custom: "Custom",
        builtIn: "Built-in",
        requests: "Endpoints",
        credentials: "Credentials",
        configured: "configured",
        missing: "missing",
        customVendors: "Custom vendors JSON",
        customHint: "An array; each item needs id / label / refs / requests. Saved settings apply immediately.",
        invalidJson: "Invalid JSON",
        issues: "Issues",
        noVendors: "No vendor is enabled",
        loading: "Loading…",
        updated: "Updated",
        stale: "(stale)",
        balance: "Balance",
        noData: "No data",
        window: "Window",
      },
    };
    // 文案回退链：宿主 locale 缺 key 时返回 key 本身（不是 undefined），
    // 所以不能用 ?? 判断，得显式比对；内置中文永远兜底。
    let translate = (key) => DICT.zh[key] ?? key;
    function installLocale(ctx) {
      const locale = ctx.get("locale");
      if (!locale) return false;
      try {
        // 同一命名空间重复注册会抛 "locale namespace ... already has locale"，
        // 抛错点在写入之前，所以旧字典仍然可用 —— 直接忽略即可。
        ctx.effect(() => locale.register(NS, DICT), "usage-bar: dictionaries");
      } catch {
        // 已经注册过，沿用旧的
      }
      try {
        const bound = locale.bind(NS);
        if (typeof bound !== "function") return false;
        translate = (key) => {
          const value = bound(key);
          // bound 缺 key 时返回 key 本身，用内置中文兜底
          if (value === undefined || value === key) return DICT.zh[key] ?? key;
          return value;
        };
        return true;
      } catch {
        return false;
      }
    }
    // locale 服务由宿主包提供，加载顺序不保证比本插件早；
    // 拿不到就稍后重试几次，别把界面永久钉在中文上。
    // 定时器句柄记在模块级，插件卸载时随下面的 ctx.effect 一起清掉。
    let localeRetryTimer = null;
    function ensureLocale(ctx, attempt = 0) {
      if (installLocale(ctx)) return;
      if (attempt >= 25) return;
      localeRetryTimer = setTimeout(() => {
        localeRetryTimer = null;
        ensureLocale(ctx, attempt + 1);
      }, 200);
    }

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
    // 颜色按「已用百分比」分五档（用户 2026-11-28 定）：
    // 0-25 深绿 / 25-50 浅绿 / 50-75 黄 / 75-91 橙 / 91-100 红。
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
    const PANEL = {
      wrap: {
        display: "flex",
        flexDirection: "column",
        gap: "12px",
        padding: "12px 0",
        color: "var(--dsw-alias-label-primary)",
        fontSize: "var(--dsh-content-font-size-secondary, 13px)",
      },
      card: {
        border: "1px solid var(--dsw-alias-border-l1)",
        borderRadius: "8px",
        background: "var(--dsw-alias-bg-layer-1)",
        padding: "12px",
      },
      row: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" },
      title: { fontWeight: 600 },
      dim: { color: "var(--dsw-alias-label-secondary)" },
      bar: { height: "6px", borderRadius: "3px", background: "var(--dsw-alias-fill-l1)", overflow: "hidden" },
      input: {
        width: "100%",
        minHeight: "120px",
        fontFamily: "var(--dsh-font-mono, monospace)",
        fontSize: "12px",
        padding: "8px",
        borderRadius: "6px",
        border: "1px solid var(--dsw-alias-border-l1)",
        background: "var(--dsw-alias-bg-base)",
        color: "var(--dsw-alias-label-primary)",
      },
      button: {
        padding: "4px 10px",
        borderRadius: "6px",
        border: "1px solid var(--dsw-alias-border-l2)",
        background: "var(--dsw-alias-button-ghost-hover)",
        color: "var(--dsw-alias-label-primary)",
        cursor: "pointer",
      },
      buttonPrimary: {
        padding: "4px 12px",
        borderRadius: "6px",
        border: "none",
        background: "var(--dsw-alias-button-primary-fill)",
        color: "var(--dsw-alias-label-on-color)",
        cursor: "pointer",
      },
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

    // 插槽组件的 props 里没有 ctx，用 ref 把 apply 收到的 ctx 递进去
    const ctxRef = { current: undefined };

    // ─────────────────────────────────────────────────────────────────────────
    // 输入框下方的额度条（沿用原实现）
    // ─────────────────────────────────────────────────────────────────────────
    function UsageBar() {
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

    // ─────────────────────────────────────────────────────────────────────────
    // 面板共用的数据加载：远端服务就绪前先等一等
    // ─────────────────────────────────────────────────────────────────────────
    function useRemoteReady() {
      const [ready, setReady] = useState(false);
      useEffect(() => {
        let alive = true;
        let waited = 0;
        const tick = setInterval(() => {
          if (!remoteService(ctxRef.current)) {
            waited += MOUNT_RETRY_MS;
            if (waited >= 15000) clearInterval(tick);
            return;
          }
          clearInterval(tick);
          if (alive) setReady(true);
        }, MOUNT_RETRY_MS);
        return () => { alive = false; clearInterval(tick); };
      }, []);
      return ready;
    }

    function unbox(result) {
      if (!result || result.ok !== true) {
        const message = result?.error?.message ?? result?.error ?? "remote error";
        return { ok: false, error: String(message) };
      }
      return { ok: true, value: result.value };
    }

    // ─────────────────────────────────────────────────────────────────────────
    // 额度看板（plugins.tab）
    // ─────────────────────────────────────────────────────────────────────────
    function DashboardSection() {
      const ready = useRemoteReady();
      const [view, setView] = useState(undefined);
      const [error, setError] = useState(undefined);
      const [busy, setBusy] = useState(false);
      const load = useCallback(async (force) => {
        const service = remoteService(ctxRef.current);
        if (!service) return;
        setBusy(true);
        try {
          const result = unbox(await service.getState(force === true));
          if (!result.ok) { setError(result.error); return; }
          setView(result.value);
          setError(undefined);
        } catch (e) {
          setError(String(e?.message ?? e));
        } finally {
          setBusy(false);
        }
      }, []);
      useEffect(() => {
        if (!ready) return undefined;
        load(false);
        const timer = setInterval(() => load(false), POLL_INTERVAL_MS);
        return () => clearInterval(timer);
      }, [ready, load]);

      const rows = dashboardRows(view, Date.now());
      const fetchedAt = Math.max(0, ...(view?.snapshots ?? []).map((s) => s.fetchedAt ?? 0));
      const children = [];
      children.push(h("div", { key: "head", style: { ...PANEL.row, justifyContent: "space-between" } }, [
        h("span", { key: "tt", style: { display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" } }, [
          h("span", { key: "t", style: PANEL.title }, translate("tab")),
          h("span", { key: "u", style: PANEL.dim },
            fetchedAt ? `${translate("updated")} ${clock(fetchedAt)}` : ""),
        ]),
        h("button", {
          key: "b",
          style: PANEL.button,
          disabled: busy,
          onClick: () => load(true),
        }, busy ? translate("saving") : translate("refresh")),
      ]));
      if (error) {
        children.push(h("div", { key: "err", style: { color: COLOR.err } }, error));
      }
      if (rows.length === 0) {
        // 首次取数还没回来时不要报「没有启用任何厂商」——那是误导。
        // 只有拿到过视图、且视图里确实一家厂商都没有，才是真的空。
        children.push(h("div", { key: "empty", style: PANEL.dim },
          view === undefined && !error ? translate("loading") : translate("noVendors")));
      }
      rows.forEach((row) => {
        const card = [];
        card.push(h("div", { key: "h", style: { ...PANEL.row, marginBottom: "8px" } }, [
          h("span", { key: "l", style: PANEL.title }, row.label),
          row.stale ? h("span", { key: "s", style: PANEL.dim }, translate("stale")) : null,
          row.error ? h("span", { key: "e", style: { color: COLOR.err } }, row.error) : null,
        ]));
        if (!row.ok) {
          card.push(h("div", { key: "nd", style: PANEL.dim }, translate("noData")));
        }
        row.windows.forEach((w) => {
          const pct = Math.max(0, Math.min(100, Number(w.usedPercent) || 0));
          card.push(h("div", { key: "w" + w.id, style: { marginBottom: "8px" } }, [
            h("div", { key: "t", style: PANEL.row }, [
              h("span", { key: "n", style: { color: COLOR[w.tone] ?? COLOR.neutral } }, w.text),
            ]),
            h("div", { key: "b", style: PANEL.bar }, [
              h("div", {
                key: "f",
                style: { width: `${pct}%`, height: "100%", background: COLOR[w.tone] ?? COLOR.neutral },
              }),
            ]),
          ]));
        });
        row.balances.forEach((b, i) => {
          card.push(h("div", { key: "b" + i, style: PANEL.row }, [
            h("span", { key: "l", style: PANEL.dim }, b.label ? `${b.label}` : translate("balance")),
            h("span", { key: "v", style: { color: COLOR[b.tone] ?? COLOR.neutral } }, b.text),
          ]));
        });
        children.push(h("div", { key: row.vendor, style: PANEL.card }, card));
      });
      return h("div", { style: PANEL.wrap }, children);
    }

    // ─────────────────────────────────────────────────────────────────────────
    // 左侧栏图标：自己画 SVG，不依赖宿主 primitives 包
    // （practices.md 明确要求插件不要 require 任何 Harness Client 包）。
    // props 来自 sidebar 的 PanelIcon：{ size, active }
    // ─────────────────────────────────────────────────────────────────────────
    function QuotaPanelIcon(props) {
      const size = Number(props?.size) || 18;
      const color = props?.active
        ? "var(--dsw-alias-label-primary)"
        : "var(--dsw-alias-label-secondary)";
      const bar = (x, y, w, hgt) => h("rect", {
        key: x + "-" + y,
        x, y, width: w, height: hgt, rx: 1.5, fill: color,
      });
      return h("svg", {
        width: size,
        height: size,
        viewBox: "0 0 18 18",
        fill: "none",
        "aria-hidden": "true",
      }, [
        bar(2, 7, 3, 9),
        bar(6.5, 4, 3, 12),
        bar(11, 9.5, 3, 6.5),
        h("rect", {
          key: "d",
          x: 15, y: 2.5, width: 1.6, height: 13, rx: 0.8,
          fill: color, opacity: "0.45",
        }),
      ]);
    }

    // ─────────────────────────────────────────────────────────────────────────
    // 左侧栏打开的全局面板页（main slot，key = usage-bar）
    // ─────────────────────────────────────────────────────────────────────────
    function QuotaPanel() {
      return h("div", {
        style: {
          display: "flex",
          flexDirection: "column",
          gap: "8px",
          padding: "16px 24px 32px",
          maxWidth: "860px",
          width: "100%",
          margin: "0 auto",
          boxSizing: "border-box",
          color: "var(--dsw-alias-label-primary)",
          fontSize: "var(--dsh-content-font-size-secondary, 13px)",
        },
      }, [h(DashboardSection)]);
    }

    // ─────────────────────────────────────────────────────────────────────────
    // 设置面板（plugins.bundle.config）
    // ─────────────────────────────────────────────────────────────────────────
    function SettingsCard() {
      const ready = useRemoteReady();
      const [settings, setSettings] = useState(undefined);
      const [vendors, setVendors] = useState([]);
      const [issues, setIssues] = useState([]);
      const [creds, setCreds] = useState([]);
      const [draft, setDraft] = useState("[]");
      const [status, setStatus] = useState(undefined);
      const [busy, setBusy] = useState(false);

      const load = useCallback(async () => {
        const service = remoteService(ctxRef.current);
        if (!service) return;
        try {
          const res = unbox(await service.getSettings());
          if (!res.ok) { setStatus(res.error); return; }
          const value = res.value ?? {};
          setSettings(value.settings ?? { disabledVendors: [], customVendors: [] });
          setVendors(value.vendors ?? []);
          setIssues(value.issues ?? []);
          setDraft(JSON.stringify(value.settings?.customVendors ?? [], null, 2));
          const cred = unbox(await service.describeCredentials());
          if (cred.ok) setCreds(cred.value ?? []);
        } catch (e) {
          setStatus(String(e?.message ?? e));
        }
      }, []);
      useEffect(() => { if (ready) load(); }, [ready, load]);

      const toggleVendor = async (vendorId) => {
        const service = remoteService(ctxRef.current);
        if (!service) return;
        const current = new Set(settings?.disabledVendors ?? []);
        if (current.has(vendorId)) current.delete(vendorId); else current.add(vendorId);
        setBusy(true);
        try {
          const res = unbox(await service.saveSettings({
            disabledVendors: [...current],
            customVendors: settings?.customVendors ?? [],
          }));
          if (!res.ok) { setStatus(res.error); return; }
          setStatus(translate("saved"));
          await load();
        } catch (e) {
          setStatus(String(e?.message ?? e));
        } finally {
          setBusy(false);
        }
      };

      const saveCustom = async () => {
        const service = remoteService(ctxRef.current);
        if (!service) return;
        let parsed;
        try {
          parsed = JSON.parse(draft || "[]");
        } catch (e) {
          setStatus(`${translate("invalidJson")}: ${String(e?.message ?? e)}`);
          return;
        }
        if (!Array.isArray(parsed)) {
          setStatus(translate("invalidJson"));
          return;
        }
        setBusy(true);
        try {
          const res = unbox(await service.saveSettings({
            disabledVendors: settings?.disabledVendors ?? [],
            customVendors: parsed,
          }));
          if (!res.ok) { setStatus(res.error); return; }
          setStatus(translate("saved"));
          await load();
        } catch (e) {
          setStatus(String(e?.message ?? e));
        } finally {
          setBusy(false);
        }
      };

      const children = [];
      children.push(h("div", { key: "h", style: PANEL.row }, [
        h("span", { key: "t", style: PANEL.title }, translate("config")),
        h("button", { key: "b", style: PANEL.button, onClick: load }, translate("refresh")),
        status ? h("span", { key: "s", style: PANEL.dim }, status) : null,
      ]));

      children.push(h("div", { key: "v", style: PANEL.card }, [
        h("div", { key: "vt", style: { ...PANEL.title, marginBottom: "8px" } }, translate("vendors")),
        ...(vendors.length === 0
          ? [h("div", { key: "none", style: PANEL.dim },
              settings === undefined ? translate("loading") : translate("noVendors"))]
          : vendors.map((v) => {
          const disabled = v.disabled === true;
          return h("div", { key: v.id, style: { ...PANEL.row, marginBottom: "6px" } }, [
            h("span", { key: "n", style: { minWidth: "120px" } }, v.label ?? v.id),
            h("span", { key: "k", style: PANEL.dim }, v.custom ? translate("custom") : translate("builtIn")),
            h("span", { key: "r", style: PANEL.dim }, (v.requests ?? []).map((r) => r.key).join(", ")),
            h("span", { key: "s", style: PANEL.dim }, disabled ? translate("off") : translate("on")),
            h("button", {
              key: "b",
              style: PANEL.button,
              disabled: busy,
              onClick: () => toggleVendor(v.id),
            }, disabled ? translate("enable") : translate("disable")),
          ]);
        })),
      ]));

      children.push(h("div", { key: "c", style: PANEL.card }, [
        h("div", { key: "ct", style: { ...PANEL.title, marginBottom: "4px" } }, translate("customVendors")),
        h("div", { key: "ch", style: { ...PANEL.dim, marginBottom: "8px" } }, translate("customHint")),
        h("textarea", {
          key: "ta",
          style: PANEL.input,
          value: draft,
          onChange: (e) => setDraft(e.target.value),
        }),
        h("div", { key: "b", style: { ...PANEL.row, marginTop: "8px" } }, [
          h("button", { key: "s", style: PANEL.buttonPrimary, disabled: busy, onClick: saveCustom },
            busy ? translate("saving") : translate("save")),
        ]),
      ]));

      if (creds.length > 0) {
        children.push(h("div", { key: "cr", style: PANEL.card }, [
          h("div", { key: "ct", style: { ...PANEL.title, marginBottom: "8px" } }, translate("credentials")),
          ...creds.map((c) => h("div", { key: c.ref + c.source, style: PANEL.row }, [
            h("span", { key: "r", style: { minWidth: "160px" } }, c.ref),
            h("span", { key: "s", style: PANEL.dim }, c.source),
            h("span", {
              key: "c",
              style: { color: c.configured ? COLOR.green : COLOR.err },
            }, c.configured ? translate("configured") : translate("missing")),
          ])),
        ]));
      }

      if (issues.length > 0) {
        children.push(h("div", { key: "is", style: PANEL.card }, [
          h("div", { key: "t", style: { ...PANEL.title, marginBottom: "8px" } }, translate("issues")),
          ...issues.map((issue, i) => h("div", { key: "i" + i, style: { color: COLOR.err } }, String(issue))),
        ]));
      }

      return h("div", { style: PANEL.wrap }, children);
    }

    function apply(ctx) {
      ctxRef.current = ctx;
      ensureLocale(ctx);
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
      // 卸载时停掉 locale 重试定时器，别让插件走了还挂着定时器。
      ctx.effect(() => () => {
        if (localeRetryTimer) { clearTimeout(localeRetryTimer); localeRetryTimer = null; }
      }, "usage-bar: locale retry cleanup");
      // order 取 -10：排在官方 dock 占用者之前（todo=0 / goal=10 / queue=20），
      // 于是本条渲染在输入框上方「消息区末尾」那一行（红框位置），而不是被挤到待发送队列下面。
      ctx.slots.inject("conversation.input.dock", () => ctx.slots.register(
        { name: "conversation.input.dock", id: "usage-bar", order: -10 },
        (props) => h(UsageBar, props),
      ));
      // 设置面板：挂在插件自己的 bundle 页（key 必须是 bundle 的 npm 包名）。
      // 注意：不声明 locale 选项 —— 宿主没装 dsh-client-locale 时，
      // 声明了会在渲染期抛 SlotAssemblyError（"no locale face is installed"）。
      // 组件内部一律用模块级 translate()，不依赖宿主注入的 t。
      ctx.slots.inject("plugins.bundle.config", () => ctx.slots.register(
        { name: "plugins.bundle.config", key: "__PKG__" },
        (ownerProps = {}) => (ownerProps.view === "page" ? h(SettingsCard) : null),
      ));
      // 左侧栏入口：一个真正的全局面板行，而不是插件页里的一个标签。
      // 宿主要求两处都注册，否则点左侧栏会报
      // "layout.selectPanel: main panel "usage-bar" is not registered"：
      //   1) sidebar.panellist（list）—— 左侧栏那一行 + 图标；
      //   2) main（keyed，key 必须等于上面的 id）—— 点击后主列显示的面板页。
      // order 取 1：排在官方 plugins（order 0）后面。
      ctx.slots.inject("sidebar.panellist", () => ctx.slots.register(
        { name: "sidebar.panellist", id: PANEL_ID, order: 1, label: () => translate("panel") },
        (props) => h(QuotaPanelIcon, props),
      ));
      ctx.slots.inject("main", () => ctx.slots.register(
        { name: "main", key: PANEL_ID },
        () => h(QuotaPanel),
      ));
    }

    return { apply, inject };
  },
});
