// 编译时，把打包进 plugin/server.mjs 的第三方库的许可证写进 plugin/THIRD_PARTY_NOTICES.txt。
import fs from "node:fs";
import path from "node:path";

const { inputs } = JSON.parse(fs.readFileSync("node_modules/.build-meta.json", "utf8"));
const folders = new Set(Object.keys(inputs).flatMap((file) => file.match(/^.*node_modules\/(?:@[^/]+\/)?[^/]+/)?.[0] ?? []));
const parts = [...folders].sort().map((folder) => {
  const { name, version, license } = JSON.parse(fs.readFileSync(path.join(folder, "package.json"), "utf8"));
  const file = fs.readdirSync(folder).find((entry) => /^(licen[sc]e|copying)/i.test(entry));
  if (!file) throw new Error(`${name} 没有许可证文件，请手动确认`);
  return `${name} ${version} (${license})\n\n${fs.readFileSync(path.join(folder, file), "utf8").trim()}\n`;
});
const head = "server.mjs includes the following third-party packages.\n";
fs.writeFileSync("plugin/THIRD_PARTY_NOTICES.txt", [head, ...parts].join(`\n${"=".repeat(72)}\n\n`));
