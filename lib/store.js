// 快照存储：按 key 缓存厂商读数，管最小间隔、超时、并发合并、失败降级。
// 宿主每次调用 refresh(entries) 传入「现在有哪些 key 可读、怎么读」；
// store 只认识 key 和 read(signal)，不碰凭据，快照里也不会出现密钥。

const DEFAULTS = { minIntervalMs: 60_000, timeoutMs: 15_000, now: Date.now };

export function createStore(options = {}) {
  const { minIntervalMs, timeoutMs, now } = { ...DEFAULTS, ...options };
  const snapshots = new Map();
  const inflight = new Map();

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

  function refreshKey(key, read, force) {
    const running = inflight.get(key);
    if (running) return running;
    const current = snapshots.get(key);
    if (!force && current?.status === "ready" && !current.stale && now() - current.fetchedAt < minIntervalMs) {
      return Promise.resolve();
    }
    const fetchedAt = now();
    const task = readOne(key, read, fetchedAt).finally(() => inflight.delete(key));
    inflight.set(key, task);
    return task;
  }

  async function refresh(entries, { force = false } = {}) {
    const live = new Set();
    await Promise.all(entries.map(({ key, read }) => {
      live.add(key);
      return refreshKey(key, read, force);
    }));
    for (const key of snapshots.keys()) if (!live.has(key)) snapshots.delete(key);
  }

  return {
    refresh,
    get: (key) => snapshots.get(key),
    all: () => [...snapshots.values()],
  };
}
