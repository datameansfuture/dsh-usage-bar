// 把 client-shared.js 的函数体内联进 client.template.js，产出独立的 client.js。
// 用法：node scripts/build-client.mjs  （输出到 ../client.js）
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const root = new URL("../", import.meta.url);

export function buildClient(pkg) {
  const template = readFileSync(new URL("client.template.js", root), "utf8");
  const shared = readFileSync(new URL("client-shared.js", root), "utf8").trimEnd();
  if (/^\s*(import|export)\s/m.test(shared)) throw new Error("client-shared.js must not contain import/export");
  // client-shared.js 是函数体（以 return 结尾），必须包成 IIFE，否则它会从 factory 提前返回
  const inlined = `const { segmentsOf, remainingOf, toneOf, countdown, fmtBalance, fmtCredits, vendorOfModel, unwrapState } = (() => {\n${shared}\n})();`;
  return template.replace("/*__SHARED__*/", () => inlined).replaceAll("__PKG__", pkg);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const pkg = JSON.parse(readFileSync(new URL("package.json", root), "utf8")).name;
  writeFileSync(new URL("client.js", root), buildClient(pkg) + "\n");
  console.log("wrote client.js");
}
