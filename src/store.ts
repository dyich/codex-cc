// 运行记录、日志和备份都放在用户目录的 .codex-cc 里。
// 不放在 AppData：桌面版应用会把那里的新文件夹重定向成自己私有的，终端里的 Claude 就看不到了。
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export const HOME = process.env.CODEX_CC_HOME || path.join(os.homedir(), ".codex-cc");
const RUNS_DIR = path.join(HOME, "runs");
const BACKUPS_DIR = path.join(HOME, "backups");
export const ACTIVE_FILE = path.join(HOME, "active.json");
const STOP_FILE = path.join(HOME, "stop.json");

const KEEP_RUNS = 30;
const KEEP_BACKUPS = 5;
const BACKUP_DAYS = 7;
const RUN_ID = /^run-\d{8}-\d{9}-[0-9a-f]{6}$/;

export type Kind = "review" | "do" | "ask";
export type Status = "queued" | "running" | "done" | "failed" | "stopped";

export interface RunRecord {
  id: string;
  kind: Kind;
  cwd: string;
  step: string;
  /** 从哪个软件里发起的：Claude 或 Antigravity。 */
  app: string;
  status: Status;
  createdAt: string;
  startedAt?: string;
  endedAt?: string;
  /** Codex 自己的会话编号，用来接着上次继续。 */
  sessionId?: string;
  /** Codex 的最终答复，或失败、停止的原因。 */
  message?: string;
  /** “让 Codex 做”时，运行前后对比出的文件变化。 */
  changes?: string[];
  backupDir?: string;
  tokens?: { input: number; output: number };
}

export function newRunId(now: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  const day = `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}`;
  const ms = String(now.getMilliseconds()).padStart(3, "0"); // 精确到毫秒，同一秒里的几次也能分出先后
  const time = `${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}${ms}`;
  return `run-${day}-${time}-${randomBytes(3).toString("hex")}`;
}

export function isRunId(value: string): boolean {
  return RUN_ID.test(value);
}

/** 杀毒软件或另一个窗口正好在读时，Windows 会短暂拒绝改名和删除，稍等再试。 */
function retryWhenBusy(action: () => void): void {
  for (let attempt = 1; ; attempt++) {
    try {
      return action();
    } catch (err) {
      const busy = ["EPERM", "EBUSY", "EACCES"].includes((err as NodeJS.ErrnoException).code ?? "");
      if (!busy || attempt >= 5) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 40);
    }
  }
}

/** 不用 fs.rmSync：Node 24 在带中文的路径下它删不掉文件，也不报错。 */
export function removeFile(file: string): void {
  try {
    retryWhenBusy(() => fs.unlinkSync(file));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
}

function writeJson(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), "utf8");
  retryWhenBusy(() => fs.renameSync(tmp, file));
}

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as T;
  } catch {
    return null;
  }
}

export const runFile = (id: string) => path.join(RUNS_DIR, `${id}.json`);

export function saveRun(run: RunRecord): void {
  writeJson(runFile(run.id), run);
}

export function readRun(id: string): RunRecord | null {
  return isRunId(id) ? readJson<RunRecord>(runFile(id)) : null;
}

/** 全部运行记录，新的在前（编号以时间开头，按名字排序即可）。 */
export function listRuns(): RunRecord[] {
  return runIds()
    .map(readRun)
    .filter((run) => run !== null);
}

function runIds(): string[] {
  return names(RUNS_DIR)
    .filter((name) => name.endsWith(".json"))
    .map((name) => name.slice(0, -".json".length))
    .filter(isRunId)
    .sort()
    .reverse();
}

function names(dir: string): string[] {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
}

export const logFile = (id: string) => path.join(RUNS_DIR, `${id}.log`);
/** Codex 写最终答复的文件。它的路径也出现在 Codex 的命令行里，用来认出“这次运行”的进程。 */
export const lastMessageFile = (id: string) => path.join(RUNS_DIR, `${id}.last.txt`);
export const backupDir = (id: string) => path.join(BACKUPS_DIR, id);

/** 正在运行的那一次。Codex 结束后会清掉；还留着就说明上次的插件进程是被强行关掉的。 */
export function readActive(): string | null {
  const id = readJson<{ runId?: string }>(ACTIVE_FILE)?.runId;
  return typeof id === "string" && isRunId(id) ? id : null;
}

export function writeActive(runId: string): void {
  writeJson(ACTIVE_FILE, { runId });
}

export function clearActive(): void {
  removeFile(ACTIVE_FILE);
}

/** 请所有窗口（包括 Claude 和 Antigravity）停掉在这之前开始的运行，包括排队的。 */
export function requestStop(): void {
  writeJson(STOP_FILE, { at: Date.now() });
}

/** 最近一次停止请求的时间，没有就返回 0。 */
export function lastStopRequest(): number {
  const at = readJson<{ at?: number }>(STOP_FILE)?.at;
  return typeof at === "number" ? at : 0;
}

/** 某次运行最近的一条进展，看别的窗口的运行时用。 */
export function lastProgress(id: string): string | undefined {
  try {
    return fs.readFileSync(logFile(id), "utf8").trimEnd().split("\n").at(-1) || undefined;
  } catch {
    return undefined;
  }
}

/** 只留最近的记录和备份。只删名字符合运行编号格式的东西。 */
export async function prune(): Promise<void> {
  for (const id of runIds().slice(KEEP_RUNS)) {
    for (const name of [`${id}.json`, `${id}.log`, `${id}.last.txt`]) {
      removeFile(path.join(RUNS_DIR, name));
    }
  }
  const oldest = newRunId(new Date(Date.now() - BACKUP_DAYS * 86_400_000)); // 编号以时间开头，比它小的就是过期的
  const backups = names(BACKUPS_DIR).filter(isRunId).sort().reverse();
  for (const id of backups.filter((id, index) => index >= KEEP_BACKUPS || id < oldest)) {
    // 有一个删不掉（例如正被打开），也不耽误删别的。
    await fsp.rm(backupDir(id), { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => {});
  }
}
