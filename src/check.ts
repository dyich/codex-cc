// 检查 Codex 能不能用：版本、登录状态、需要的命令参数。都是本地命令，不会让模型工作，不消耗额度。
import { execFile } from "node:child_process";
import { codexEnv, locateCodex, type Program } from "./codex.ts";
import { tryAcquire } from "./lock.ts";
import { redact } from "./secrets.ts";

const TIMEOUT_MS = 30_000;

const NEEDED: readonly (readonly [command: readonly string[], flags: readonly string[]])[] = [
  [["exec"], ["--json", "--skip-git-repo-check", "--output-last-message", "--sandbox", "--cd", "--model", "--config"]],
  [["exec", "resume"], ["--json", "--skip-git-repo-check", "--output-last-message", "--model", "--config"]],
];

function run(program: Program, args: readonly string[]): Promise<{ ok: boolean; text: string }> {
  return new Promise((resolve) => {
    const child = execFile(
      program.file,
      [...program.args, ...args],
      { env: codexEnv(), windowsHide: true, timeout: TIMEOUT_MS },
      (err, stdout, stderr) => resolve({ ok: !err, text: `${stdout}\n${stderr}`.trim() || (err?.message ?? "") }),
    );
    child.stdin?.end();
  });
}

/** 只说是哪种方式，不转述原文：用 API key 登录时，原文里带着一部分密钥。 */
function loginMethod(text: string): string {
  if (/chatgpt/i.test(text)) return "ChatGPT 账号";
  if (/api key/i.test(text)) return "API key，按用量另外计费";
  return "其他方式";
}

export async function checkInstall(): Promise<string> {
  const program = locateCodex();
  if (!program) return "没有找到 Codex。请先在终端里确认 codex 命令能用。";
  const lock = await tryAcquire();
  if (!lock) return "Codex 正在执行任务，等它结束后再检查。";
  try {
    const lines = [`位置：${program.args[0] ?? program.file}`];
    const version = await run(program, ["--version"]);
    lines.push(`版本：${version.text}`);
    if (!version.ok) return lines.join("\n");
    const login = await run(program, ["login", "status"]);
    lines.push(`登录：${login.ok ? `已登录（${loginMethod(login.text)}）` : `没有登录，请在终端运行 codex login（${redact(login.text)}）`}`);
    const missing: string[] = [];
    for (const [command, flags] of NEEDED) {
      const help = await run(program, [...command, "--help"]);
      const name = `codex ${command.join(" ")}`;
      if (help.ok) missing.push(...flags.filter((flag) => !help.text.includes(flag)).map((flag) => `${name} ${flag}`));
      else missing.push(name);
    }
    lines.push(missing.length === 0 ? "命令参数：都支持" : `命令参数：这个版本缺少 ${missing.join("、")}，插件可能用不了`);
    return lines.join("\n");
  } finally {
    await lock.release();
  }
}
