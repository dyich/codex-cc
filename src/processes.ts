// 把 Codex 连同它启动的所有子进程一起停掉。
//
// npm 装的 Codex 是“node → codex.exe”两层，只结束外层的话 codex.exe 会继续跑、继续耗额度，
// 所以必须结束整棵进程树。
import { execFile } from "node:child_process";
import path from "node:path";
import { isRunId, lastMessageFile } from "./store.ts";

const SYSTEM32 = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32");
const TASKKILL = path.join(SYSTEM32, "taskkill.exe");
const POWERSHELL = path.join(SYSTEM32, "WindowsPowerShell", "v1.0", "powershell.exe");

/** taskkill 用这个退出码表示进程已经不在了，正是想要的结果。 */
const ALREADY_GONE = 128;

function run(file: string, args: string[]): Promise<{ code: number | string; stdout: string }> {
  return new Promise((resolve) => {
    execFile(file, args, { windowsHide: true, timeout: 20_000 }, (err, stdout) => resolve({ code: err ? (err.code ?? 1) : 0, stdout }));
  });
}

/** 结束整棵进程树。返回系统是否确认全部结束。 */
export async function killTree(pid: number): Promise<boolean> {
  const { code } = await run(TASKKILL, ["/PID", String(pid), "/T", "/F"]);
  if (code === 0) return true;
  if (code !== ALREADY_GONE) {
    try {
      process.kill(pid); // taskkill 用不了时，至少结束这个进程本身
    } catch {
      // 已经不在，或没有权限；停没停掉由调用方再查一遍
    }
  }
  return false;
}

/**
 * 找出属于某次运行的 Codex 进程。靠命令行里的“最终答复文件”路径来认，每次运行都不同，
 * 所以不会因为进程号被系统重复使用而误杀别的程序。查询本身失败时返回 null，不能当成“没有”。
 */
export async function findRunProcesses(runId: string): Promise<number[] | null> {
  if (!isRunId(runId)) return [];
  const marker = path.basename(lastMessageFile(runId));
  const script =
    `$ErrorActionPreference = 'Stop'; Get-CimInstance Win32_Process -Filter "Name='node.exe' OR Name='codex.exe'" | ` +
    `Where-Object { $_.CommandLine -like '*${marker}*' } | ForEach-Object { $_.ProcessId }`;
  const { code, stdout } = await run(POWERSHELL, ["-NoProfile", "-NonInteractive", "-Command", script]);
  if (code !== 0) return null;
  return stdout
    .split(/\s+/)
    .map(Number)
    .filter((pid) => Number.isInteger(pid) && pid > 0);
}

/** 停掉某次运行的全部进程。返回是否已经停干净；查不了、没法确认时返回 null。 */
export async function killRun(runId: string): Promise<boolean | null> {
  const pids = await findRunProcesses(runId);
  if (!pids) return null;
  if (pids.length === 0) return true;
  await Promise.all(pids.map(killTree));
  const left = await findRunProcesses(runId);
  return left && left.length === 0;
}
