import test from "node:test";
import assert from "node:assert/strict";
import { createStore } from "../lib/store.js";

const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};

function harness(opts = {}) {
  let t = 1_000_000;
  const clock = { now: () => t };
  const store = createStore({ now: clock.now, minIntervalMs: 60_000, timeoutMs: 50, ...opts });
  return { store, clock, tick: (ms) => { t += ms; } };
}

const entry = (key, read) => ({ key, read });

test("first refresh reads every entry and stores a ready snapshot", async () => {
  const { store } = harness();
  const calls = [];
  await store.refresh([
    entry("a:plan", async () => { calls.push("a"); return { balances: [], windows: [{ id: "5h", usedPercent: 10 }] }; }),
    entry("b:plan", async () => { calls.push("b"); return { balances: [{ amount: 1, currency: "CNY" }], windows: [] }; }),
  ]);
  assert.deepEqual(calls, ["a", "b"]);
  assert.equal(store.get("a:plan").status, "ready");
  assert.deepEqual(store.get("a:plan").windows, [{ id: "5h", usedPercent: 10 }]);
  assert.equal(store.get("b:plan").balances[0].amount, 1);
});

test("error without previous value stores status=error and the message", async () => {
  const { store } = harness();
  await store.refresh([entry("x:plan", async () => { throw new Error("HTTP 401"); })]);
  assert.equal(store.get("x:plan").status, "error");
  assert.match(store.get("x:plan").error, /401/);
});

test("error with previous good value keeps the value and marks it stale", async () => {
  const { store, tick } = harness();
  let fail = false;
  const read = async () => {
    if (fail) throw new Error("boom");
    return { balances: [], windows: [{ id: "5h", usedPercent: 42 }] };
  };
  await store.refresh([entry("x:plan", read)]);
  tick(60_001);
  fail = true;
  await store.refresh([entry("x:plan", read)]);
  const s = store.get("x:plan");
  assert.equal(s.status, "ready");
  assert.equal(s.stale, true);
  assert.equal(s.windows[0].usedPercent, 42);
  assert.match(s.error, /boom/);
});

test("within minInterval entries are skipped unless force", async () => {
  const { store, tick } = harness();
  let n = 0;
  const read = async () => { n++; return { balances: [], windows: [] }; };
  await store.refresh([entry("x:plan", read)]);
  await store.refresh([entry("x:plan", read)]);
  assert.equal(n, 1);
  await store.refresh([entry("x:plan", read)], { force: true });
  assert.equal(n, 2);
  tick(59_999);
  await store.refresh([entry("x:plan", read)]);
  assert.equal(n, 2);
  tick(1);
  await store.refresh([entry("x:plan", read)]);
  assert.equal(n, 3);
});

test("concurrent refreshes share one read per key", async () => {
  const { store } = harness({ timeoutMs: 10_000 });
  const d = deferred();
  let n = 0;
  const read = () => { n++; return d.promise; };
  const p1 = store.refresh([entry("x:plan", read)]);
  const p2 = store.refresh([entry("x:plan", read)], { force: true });
  assert.equal(n, 1);
  d.resolve({ balances: [], windows: [] });
  await Promise.all([p1, p2]);
  assert.equal(n, 1);
});

test("a read that exceeds timeoutMs becomes an error, not a hang", async () => {
  const { store } = harness({ timeoutMs: 20 });
  await store.refresh([entry("x:plan", () => new Promise(() => {}))]);
  assert.equal(store.get("x:plan").status, "error");
  assert.match(store.get("x:plan").error, /timed out/i);
});

test("read receives an abort signal that fires on timeout", async () => {
  const { store } = harness({ timeoutMs: 20 });
  let sawAbort = false;
  await store.refresh([entry("x:plan", (signal) => new Promise((resolve) => {
    signal.addEventListener("abort", () => { sawAbort = true; resolve({ balances: [], windows: [] }); });
  }))]);
  assert.equal(sawAbort, true);
});

test("one failing entry does not stop the others", async () => {
  const { store } = harness();
  await store.refresh([
    entry("bad:plan", async () => { throw new Error("nope"); }),
    entry("good:plan", async () => ({ balances: [], windows: [] })),
  ]);
  assert.equal(store.get("bad:plan").status, "error");
  assert.equal(store.get("good:plan").status, "ready");
});

test("entries absent from the next refresh are dropped", async () => {
  const { store } = harness();
  await store.refresh([entry("gone:plan", async () => ({ balances: [], windows: [] }))]);
  assert.ok(store.get("gone:plan"));
  await store.refresh([]);
  assert.equal(store.get("gone:plan"), undefined);
});

test("snapshots are JSON-safe and carry no reader or secret", async () => {
  const { store } = harness();
  const read = async () => ({ balances: [], windows: [], extra: "dropped" });
  await store.refresh([entry("x:plan", read)]);
  const s = store.get("x:plan");
  assert.deepEqual(Object.keys(s).sort(), ["balances", "fetchedAt", "key", "status", "windows"]);
  assert.equal(JSON.parse(JSON.stringify(store.all())).length, 1);
});

// ---- Cookie 端点的随机节流（防官方限流） ----

function throttleHarness(opts = {}) {
  let t = 1_000_000;
  const clock = { now: () => t };
  const store = createStore({ now: clock.now, random: () => 0.5, minIntervalMs: 60_000, timeoutMs: 50, ...opts });
  return { store, tick: (ms) => { t += ms; } };
}

test("a throttled entry is skipped until its randomized cooldown elapses", async () => {
  const { store, tick } = throttleHarness();
  let n = 0;
  const read = async () => { n++; return { balances: [], windows: [] }; };
  const throttle = { minMs: 5 * 60_000, maxMs: 50 * 60_000 };
  const entries = [{ key: "c:credits", read, throttle }];

  await store.refresh(entries);
  assert.equal(n, 1);

  tick(4 * 60_000);
  await store.refresh(entries);
  assert.equal(n, 1);

  // random()=0.5 → 5min + 0.5*(45min) = 27.5min
  tick(23 * 60_000);
  await store.refresh(entries);
  assert.equal(n, 1, "27 分钟时还没到冷却窗口末尾");

  tick(30_000);
  await store.refresh(entries);
  assert.equal(n, 2);
});

test("a throttled entry that failed is not retried before the cooldown", async () => {
  const { store, tick } = throttleHarness();
  let n = 0;
  const read = async () => { n++; throw new Error("HTTP 429"); };
  const throttle = { minMs: 5 * 60_000, maxMs: 50 * 60_000 };
  const entries = [{ key: "c:credits", read, throttle }];

  await store.refresh(entries);
  assert.equal(store.get("c:credits").status, "error");
  tick(60_000);
  await store.refresh(entries);
  assert.equal(n, 1);
});

test("cooldown random draw stays inside [minMs, maxMs]", async () => {
  for (const [draw, expected] of [[0, 5 * 60_000], [1, 50 * 60_000]]) {
    let t = 0;
    const store = createStore({ now: () => t, random: () => draw, minIntervalMs: 60_000, timeoutMs: 50 });
    let n = 0;
    const read = async () => { n++; return { balances: [], windows: [] }; };
    const throttle = { minMs: 5 * 60_000, maxMs: 50 * 60_000 };
    const entries = [{ key: "c:credits", read, throttle }];
    await store.refresh(entries);
    t = expected - 1;
    await store.refresh(entries);
    assert.equal(n, 1, `draw=${draw} 在到期前不该再打`);
    t = expected;
    await store.refresh(entries);
    assert.equal(n, 2, `draw=${draw} 到期后应该再打`);
  }
});

test("force bypasses the throttle", async () => {
  const { store } = throttleHarness();
  let n = 0;
  const read = async () => { n++; return { balances: [], windows: [] }; };
  const entries = [{ key: "c:credits", read, throttle: { minMs: 5 * 60_000, maxMs: 50 * 60_000 } }];
  await store.refresh(entries);
  await store.refresh(entries, { force: true });
  assert.equal(n, 2);
});
