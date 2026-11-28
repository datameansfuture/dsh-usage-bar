// 快照存储：按 key 缓存厂商读数，管最小间隔、超时、并发合并、失败降级。
// 宿主每次调用 refresh(entries) 传入「现在有哪些 key 可读、怎么读」；
// store 只认识 key 和 read(signal)，不碰凭据，快照里也不会出现密钥。

const DEFAULTS = { minIntervalMs: 60_000, timeoutMs: 15_000, now: Date.now, random: Math.random };

export function createStore(options = {}) {
  const { minIntervalMs, timeoutMs, now, random } = { ...DEFAULTS, ...options };
  const snapshots = new Map();
  const inflight = new Map();
  // 节流表：key → 下次允许再打这个端点的时刻（毫秒）。
  // 只给需要防限流的端点用（目前是带 Cookie 的积分余额）。
  const cooldownUntil = new Map();

  /**
   * 冷却窗口：minMs ~ maxMs 之间随机取一个（闭区间）。
   * 随机是为了让请求在时间轴上摊开，而不是固定节奏撞上游的频率限制。
   */
  function cooldownMs(throttle) {
    const min = Math.max(0, throttle.minMs ?? 0);
    const max = Math.max(min, throttle.maxMs ?? min);
    if (max === min) return min;
    return min + random() * (max - min);
  }

  function settle(key, outcome, fetchedAt) {
    const previous = snapshots.get(key);
    if (outcome.ok) {
      const { balances, windows } = outcome.value;
      snapshots.set(key, { key, status: "ready", balances, windows, fetchedAt });
      return;
    }
    const error = String(outcome.error?.message ?? outcome.error);
    if (previous?.status === "ready") {
      snapshots.set(key, { ...previous, stale: true, error });
    } else {
      snapshots.set(key, { key, status: "error", error, fetchedAt });
    }
  }

  async function readOne(key, read, fetchedAt) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    // 不能 unref：unref 的定时器不撑事件循环，进程空闲时直接退出，超时永远不触发
    // read 可能不响应 signal，所以超时必须由这里兜底，不能只靠 abort
    const expired = new Promise((resolve) => {
      controller.signal.addEventListener("abort", () => resolve({ ok: false, error: new Error("request timed out") }), { once: true });
    });
    let outcome;
    try {
      outcome = await Promise.race([read(controller.signal).then((value) => ({ ok: true, value })), expired]);
    } catch (error) {
      outcome = { ok: false, error: controller.signal.aborted ? new Error("request timed out") : error };
    } finally {
      clearTimeout(timer);
    }
    settle(key, outcome, fetchedAt);
  }

  function refreshKey(key, read, force, throttle) {
    const running = inflight.get(key);
    if (running) return running;
    const current = snapshots.get(key);
    if (throttle) {
      // 节流端点：冷却窗口内一律不再打（失败重试也算，免得把上游打疼）。
      const until = cooldownUntil.get(key);
      if (!force && until !== undefined && now() < until) return Promise.resolve();
    } else if (!force && current?.status === "ready" && !current.stale && now() - current.fetchedAt < minIntervalMs) {
      return Promise.resolve();
    }
    const fetchedAt = now();
    if (throttle) cooldownUntil.set(key, fetchedAt + cooldownMs(throttle));
    const task = readOne(key, read, fetchedAt).finally(() => inflight.delete(key));
    inflight.set(key, task);
    return task;
  }

  async function refresh(entries, { force = false } = {}) {
    const live = new Set();
    await Promise.all(entries.map(({ key, read, throttle }) => {
      live.add(key);
      return refreshKey(key, read, force, throttle);
    }));
    for (const key of snapshots.keys()) if (!live.has(key)) snapshots.delete(key);
    for (const key of cooldownUntil.keys()) if (!live.has(key)) cooldownUntil.delete(key);
  }

  return {
    refresh,
    get: (key) => snapshots.get(key),
    all: () => [...snapshots.values()],
  };
}
