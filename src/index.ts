import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { HOST_APP } from "./host.ts";
import { Runner } from "./runner.ts";
import { createServer } from "./server.ts";

if (process.platform !== "win32") {
  process.stderr.write("codex-cc 目前只支持 Windows。\n");
  process.exit(1);
}

const runner = new Runner();
let leaving = false;

/** Claude 或 Antigravity 关闭时，先把 Codex 停干净再退出。 */
async function leave(): Promise<void> {
  if (leaving) return;
  leaving = true;
  try {
    await runner.stopAll(`${HOST_APP} 已关闭。`);
  } finally {
    process.exit(0);
  }
}

process.stdin.once("end", () => void leave());
process.stdin.once("close", () => void leave());
// 和对方的连接断开后，再往外发消息会报错；不接住的话插件会直接崩掉，来不及收尾。
process.stdout.on("error", () => void leave());
process.once("SIGINT", () => void leave());
process.once("SIGTERM", () => void leave());

await createServer(runner).connect(new StdioServerTransport());
