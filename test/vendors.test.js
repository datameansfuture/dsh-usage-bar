import test from "node:test";
import assert from "node:assert/strict";
import {
  BUILTIN_VENDORS,
  BUILTIN_VENDOR_IDS,
  COOKIE_THROTTLE,
  headersFor,
  mergeVendors,
  listVendors,
  normalizeCustomVendor,
  secretFor,
} from "../lib/vendors.js";

test("builtin vendors cover the four official endpoints with their own auth shapes", () => {
  assert.deepEqual(BUILTIN_VENDOR_IDS, ["deepseek", "minimax", "zai", "kimi"]);
  const byId = Object.fromEntries(BUILTIN_VENDORS.map((v) => [v.id, v]));
  assert.equal(byId.deepseek.requests[0].url, "https://api.deepseek.com/user/balance");
  assert.equal(byId.deepseek.requests[0].auth.type, "bearer");
  assert.equal(byId.minimax.requests.length, 2);
  assert.equal(byId.minimax.requests[1].key, "minimax:credits");
  assert.equal(byId.minimax.requests[1].auth.type, "cookie");
  assert.deepEqual(byId.minimax.requests[1].throttle, COOKIE_THROTTLE);
  assert.equal(byId.zai.requests[0].auth.type, "raw");
  assert.equal(byId.kimi.requests[0].url, "https://api.moonshot.cn/v1/users/me/balance");
});

test("cookie throttle window is 5 to 50 minutes", () => {
  assert.equal(COOKIE_THROTTLE.minMs, 5 * 60_000);
  assert.equal(COOKIE_THROTTLE.maxMs, 50 * 60_000);
});

test("a custom vendor is accepted and its request keys are namespaced", () => {
  const { vendor, error } = normalizeCustomVendor({
    id: "acme",
    label: "Acme",
    refs: ["ACME_API_KEY"],
    requests: [{ key: "balance", url: "https://api.acme.dev/balance", auth: { type: "bearer" }, parser: { kind: "balance", path: "data.amount", currency: "usd" } }],
  });
  assert.equal(error, undefined);
  assert.equal(vendor.id, "acme");
  assert.equal(vendor.label, "Acme");
  assert.equal(vendor.custom, true);
  assert.equal(vendor.requests[0].key, "acme:balance");
  assert.equal(vendor.requests[0].parser.kind, "balance");
  assert.equal(vendor.requests[0].parser.path, "data.amount");
  assert.equal(vendor.requests[0].parser.currency, "USD");
});

test("invalid custom vendors are rejected with a reason, not thrown", () => {
  assert.match(normalizeCustomVendor(null).error, /must be an object/);
  assert.match(normalizeCustomVendor({ id: "Bad Id", requests: [] }).error, /invalid vendor id/);
  assert.match(normalizeCustomVendor({ id: "deepseek", requests: [] }).error, /conflicts with builtin/);
  assert.match(normalizeCustomVendor({ id: "ok", requests: [] }).error, /no requests/);
  assert.match(normalizeCustomVendor({ id: "ok", requests: [{ key: "a:b", url: "https://x.dev" }] }).error, /must not contain/);
  assert.match(normalizeCustomVendor({ id: "ok", requests: [{ key: "a", url: "ftp://x.dev" }] }).error, /must be http/);
  assert.match(normalizeCustomVendor({ id: "ok", requests: [{ key: "a", url: "https://x.dev" }, "junk"] }).error, /malformed request/);
  assert.match(normalizeCustomVendor({ id: "ok", requests: [{ url: "https://x.dev" }] }).error, /without key or url/);
});

test("normalizeAuth falls back to bearer for unknown or header-without-name", () => {
  const { vendor } = normalizeCustomVendor({
    id: "acme",
    requests: [
      { key: "a", url: "https://a.dev", auth: { type: "weird" } },
      { key: "b", url: "https://b.dev", auth: { type: "header" } },
      { key: "c", url: "https://c.dev", auth: { type: "header", header: "x-api-key", prefix: "Bearer " } },
      { key: "d", url: "https://d.dev", auth: { type: "none" } },
    ],
  });
  assert.equal(vendor.requests[0].auth.type, "bearer");
  assert.equal(vendor.requests[1].auth.type, "bearer");
  assert.deepEqual(vendor.requests[2].auth, { type: "header", header: "x-api-key", prefix: "Bearer " });
  assert.equal(vendor.requests[3].auth.type, "none");
});

test("mergeVendors drops disabled builtins and keeps custom ones, collecting issues", () => {
  const { vendors, issues } = mergeVendors({
    disabledVendors: ["kimi"],
    customVendors: [
      { id: "acme", requests: [{ key: "b", url: "https://a.dev" }] },
      { id: "deepseek", requests: [{ key: "b", url: "https://a.dev" }] },
      { id: "acme", requests: [{ key: "b", url: "https://a.dev" }] },
    ],
  });
  assert.deepEqual(vendors.map((v) => v.id), ["deepseek", "minimax", "zai", "acme"]);
  assert.equal(vendors.find((v) => v.id === "acme").custom, true);
  assert.equal(vendors.find((v) => v.id === "deepseek").custom, false);
  assert.equal(issues.length, 2);
  assert.match(issues[0], /conflicts with builtin/);
  assert.match(issues[1], /duplicate vendor id/);
});

test("listVendors keeps disabled builtins visible with a disabled flag", () => {
  const { vendors, issues } = listVendors({
    disabledVendors: ["kimi", "zai"],
    customVendors: [{ id: "acme", requests: [{ key: "b", url: "https://a.dev" }] }],
  });
  assert.deepEqual(vendors.map((v) => v.id), ["deepseek", "minimax", "zai", "kimi", "acme"]);
  assert.deepEqual(vendors.map((v) => v.disabled), [false, false, true, true, false]);
  assert.equal(issues.length, 0);
});

test("headersFor builds each auth shape and secretFor matches the used credential", () => {
  const bearer = { auth: { type: "bearer" }, headers: { accept: "application/json" } };
  assert.deepEqual(headersFor(bearer, { key: "sk-1" }), { accept: "application/json", authorization: "Bearer sk-1" });
  assert.deepEqual(headersFor({ auth: { type: "raw" } }, { key: "sk-2" }), { authorization: "sk-2" });
  assert.deepEqual(headersFor({ auth: { type: "header", header: "x-api-key", prefix: "Bearer " } }, { key: "sk-3" }), { "x-api-key": "Bearer sk-3" });
  assert.deepEqual(headersFor({ auth: { type: "cookie" } }, { cookie: "sid=1" }), { cookie: "sid=1" });
  assert.deepEqual(headersFor({ auth: { type: "none" } }, { key: "sk-4" }), {});
  assert.equal(secretFor({ auth: { type: "cookie" } }, { key: "sk-5", cookie: "sid=1" }), "sid=1");
  assert.equal(secretFor({ auth: { type: "bearer" } }, { key: "sk-5", cookie: "sid=1" }), "sk-5");
});
