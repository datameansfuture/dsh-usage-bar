// 插件自己的设置文件。
//
// 为什么不走 DSH 的 configEditor：改 profile 里的字段会触发插件重启（改一次重启一次），
// 而且那会把设置写进用户的模型订阅 profile；插件自持一份状态更干净，也方便一键清理。
//
// 文件位置：~/.dsh/usage-bar/settings.json（0600，目录 0700）。
// 同目录下的 minimax-cookie 存 MiniMax 控制台的网页登录 Cookie（也是 0600）。

import { readFileSync, writeFileSync, mkdirSync, renameSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { SETTINGS_FILE, USAGE_BAR_DIR } from "./vendors.js";

export const DEFAULT_SETTINGS = Object.freeze({
  // 被禁用的内置厂商 id（保留各自的读数缓存，重新启用即可恢复）
  disabledVendors: [],
  // 用户自定义厂商，结构见 vendors.js 的 normalizeCustomVendor
  customVendors: [],
});

export function settingsPath(deps = {}) {
  const home = deps.dshHome ?? process.env.DSH_HOME ?? join(homedir(), ".dsh");
  return join(home, USAGE_BAR_DIR, SETTINGS_FILE);
}

/** 只保留认识的字段，其余丢弃，避免脏数据进内核。 */
export function sanitizeSettings(raw) {
  const settings = { disabledVendors: [], customVendors: [] };
  if (!raw || typeof raw !== "object") return settings;
  if (Array.isArray(raw.disabledVendors)) {
    settings.disabledVendors = raw.disabledVendors
      .filter((id) => typeof id === "string" && id !== "")
      .map((id) => id.trim());
  }
  if (Array.isArray(raw.customVendors)) {
    settings.customVendors = raw.customVendors.filter((v) => v && typeof v === "object");
  }
  return settings;
}

/**
 * 读设置。文件不存在是正常状态（用默认值）；文件坏了也不抛错，
 * 只是把问题作为 issues 报回去，让 UI 提示用户而不是让整个插件挂掉。
 */
export function readSettings(deps = {}) {
  const path = settingsPath(deps);
  const issues = [];
  let raw;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    if (error?.code !== "ENOENT") {
      issues.push(`settings file is unreadable: ${error?.message ?? error}`);
    }
    return { settings: { ...DEFAULT_SETTINGS }, issues, path };
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    issues.push("settings file is not a JSON object; defaults are used");
    return { settings: { ...DEFAULT_SETTINGS }, issues, path };
  }
  return { settings: sanitizeSettings(raw), issues, path };
}

/** 写设置。先写临时文件再 rename，避免宿主读到半个 JSON。 */
export function writeSettings(settings, deps = {}) {
  const path = settingsPath(deps);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(sanitizeSettings(settings), null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, path);
  return path;
}
