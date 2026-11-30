// 把 client-shared.js 的函数体内联进 client.template.js，产出独立的 client.js；
// 同时把同一份函数体写成 extensions/usage-quota/shared.js，供手机扩展页
// 用 <script src="shared.js"> 相对引用（扩展页从 file:// 加载，只能引同目录文件）。
// 用法：node scripts/build-client.mjs  （输出到 ../client.js 与 extensions/usage-quota/shared.js）
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const root = new URL("../", import.meta.url);

export function readShared() {
  const shared = readFileSync(new URL("client-shared.js", root), "utf8").trimEnd();
  if (/^\s*(import|export)\s/m.test(shared)) throw new Error("client-shared.js must not contain import/export");
  return shared;
}

export function buildClient(pkg) {
  const template = readFileSync(new URL("client.template.js", root), "utf8");
  const shared = readShared();
  // client-shared.js 是函数体（以 return 结尾），必须包成 IIFE，否则它会从 factory 提前返回
  const inlined = `const { segmentsOf, dashboardRows, toneOf, countdown, fmtBalance, fmtCredits, vendorOfModel, unwrapState } = (() => {\n${shared}\n})();`;
  return template.replace("/*__SHARED__*/", () => inlined).replaceAll("__PKG__", pkg);
}

// 手机扩展页用的同名纯函数：挂到 window.__usageBarShared，页面按 window.__usageBarShared.segmentsOf(view, now) 调用。
export function buildExtensionShared() {
  const shared = readShared();
  return `// 由 scripts/build-client.mjs 生成，勿手改；源文件是 ../../client-shared.js\nwindow.__usageBarShared = (() => {\n${shared}\n})();\n`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const pkg = JSON.parse(readFileSync(new URL("package.json", root), "utf8")).name;
  writeFileSync(new URL("client.js", root), buildClient(pkg) + "\n");
  writeFileSync(new URL("extensions/usage-quota/shared.js", root), buildExtensionShared());
  console.log("wrote client.js and extensions/usage-quota/shared.js");
}
