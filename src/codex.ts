// 找到本机的 Codex，并用 `codex exec` 跑一次。
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { applyEvent, describe, parseLine, type TurnState } from "./events.ts";
import { killRun, killTree } from "./processes.ts";
import { redact } from "./secrets.ts";
import { lastMessageFile, logFile, removeFile, type Kind } from "./store.ts";

export const NESTED_ENV = "CODEX_CC_ACTIVE";
const STDERR_KEEP = 8000;
const CLOSE_WAIT_MS = 5000;

export interface Program {
  readonly file: string;
  readonly args: readonly string[];
}

/**
 * 找 Codex 程序。npm 装的是 codex.cmd，直接运行它要经过 cmd.exe，引号和特殊字符会出问题，
 * 所以读出它指向的 .js，用 node 直接运行。只找 PATH 里的绝对路径，不找当前文件夹，
 * 免得误运行项目里同名的文件。
 */
export function locateCodex(env: NodeJS.ProcessEnv = process.env): Program | null {
  const dirs = (env.PATH ?? env.Path ?? "").split(";").map((dir) => dir.trim().replace(/^"|"$/g, ""));
  if (env.APPDATA) dirs.push(path.join(env.APPDATA, "npm"));
  for (const dir of dirs) {
    if (!path.isAbsolute(dir)) continue;
    const exe = path.join(dir, "codex.exe");
    if (fs.existsSync(exe)) return { file: exe, args: [] };
    const script = readText(path.join(dir, "codex.cmd")).match(/"%(?:~dp0|dp0%)\\([^"]+\.[mc]?js)"/)?.[1];
    if (script && fs.existsSync(path.join(dir, script))) {
      return { file: process.execPath, args: [path.join(dir, script)] };
    }
  }
  return null;
}

/**
 * Codex 的运行环境，标记“已经在 Codex 里”，并去掉两类变量：Claude 和 Antigravity 自己的（里面有登录令牌），
 * 以及会让 Codex 改用别的账号或按量计费的，保证它只用你平时登录的那个账号。
 */
export function codexEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const kept = Object.entries(env).filter(([key]) => !/^(CLAUDE|ANTHROPIC|ANTIGRAVITY|AGY_|CODEX_API_KEY$|CODEX_ACCESS_TOKEN$)/i.test(key));
  return { ...Object.fromEntries(kept), [NESTED_ENV]: "1" };
}

export interface ExecOptions {
  readonly runId: string;
  readonly kind: Kind;
  readonly cwd: string;
  readonly prompt: string;
  readonly model?: string;
  readonly effort?: string;
  /** 接着这个 Codex 会话继续。 */
  readonly resume?: string;
}

/**
 * 后台运行没有窗口能问用户，需要批准的操作这样处理：
 * 外部工具（mcp_elicitations，例如 Stata）交给 Codex 自带的自动审查，由它判断批准还是拒绝；
 * 想突破文件权限的请求一律拒绝，所以下面的只读和只写项目文件夹不会被放宽。
 */
const APPROVALS = [
  "-c",
  'approvals_reviewer="auto_review"',
  "-c",
  "approval_policy={granular={mcp_elicitations=true,sandbox_approval=false,request_permissions=false,rules=false,skill_approval=false}}",
];

/** 权限只由任务种类决定：只有“让 Codex 做”能写，而且只能写项目文件夹。 */
export function buildArgs(options: ExecOptions): string[] {
  const sandbox = options.kind === "do" ? "workspace-write" : "read-only";
  const common = [
    "--json",
    "--skip-git-repo-check",
    "--output-last-message",
    lastMessageFile(options.runId),
    ...APPROVALS,
    ...(options.model ? ["-m", options.model] : []),
    ...(options.effort ? ["-c", `model_reasoning_effort="${options.effort}"`] : []),
  ];
  return options.resume
    ? ["exec", "resume", ...common, "-c", `sandbox_mode="${sandbox}"`, options.resume, "-"]
    : ["exec", ...common, "--sandbox", sandbox, "-C", options.cwd, "-"];
}

export interface ExecHooks {
  onSession(sessionId: string): void;
  onProgress(line: string): void;
}

export interface ExecResult {
  readonly message: string;
  readonly tokens?: { input: number; output: number };
}

/** Codex 没有正常完成。`message` 是给用户看的原因。 */
export class CodexError extends Error {}
/** 停止了，但确认不了 Codex 已经结束。 */
export class StillRunningError extends Error {}
export const NOT_STOPPED = "没能确认 Codex 已经停掉，它可能还在运行、继续消耗额度。先关掉你自己开的 Codex，再看任务管理器，还有 codex.exe 就结束它。";

/** 跑一次 Codex，不重试。`signal` 取消时停掉整棵进程树，确认停干净后才返回。 */
export async function runCodex(options: ExecOptions, signal: AbortSignal, hooks: ExecHooks): Promise<ExecResult> {
  const program = locateCodex();
  if (!program) throw new CodexError("没有找到 Codex。请先在终端里确认 codex 命令能用。");
  signal.throwIfAborted();

  const child = spawn(program.file, [...program.args, ...buildArgs(options)], {
    cwd: options.cwd,
    env: codexEnv(),
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  const closed = new Promise<number | null>((resolve, reject) => {
    child.once("error", (err) => reject(new CodexError(`Codex 启动失败：${err.message}`)));
    child.once("close", resolve);
  });

  // 取消时：先停干净，再让下面的等待以“已停止”结束。
  let onAbort = (): void => {};
  const stopped = new Promise<never>((_, reject) => {
    onAbort = () => void stopAll(child, options.runId).then(() => reject(signal.reason), reject);
  });
  stopped.catch(() => {});
  signal.addEventListener("abort", onAbort, { once: true });

  const log = fs.createWriteStream(logFile(options.runId), { flags: "a" });
  log.on("error", () => {}); // 日志写不进去不影响运行
  const state: TurnState = { completed: false };
  const stderr = collect(child, state, log, hooks);
  child.stdin.on("error", () => {}); // Codex 提前退出时写不进去，原因由退出码说明
  child.stdin.end(options.prompt);

  try {
    const code = await Promise.race([closed, stopped]);
    if (signal.aborted) await stopped;
    return finish(code, state, stderr(), options.runId);
  } finally {
    // Codex 已经结束，之后的取消不能再对它的旧进程号动手：那个号可能已经分给别的程序。
    signal.removeEventListener("abort", onAbort);
    log.end();
    try {
      removeFile(lastMessageFile(options.runId));
    } catch {
      // 删不掉只是多留一个小文件，不影响已经拿到的结果
    }
  }
}

async function stopAll(child: ChildProcess, runId: string): Promise<void> {
  const hasExited = (): boolean => child.exitCode !== null || child.signalCode !== null;
  let treeKilled = false;
  if (child.pid && !hasExited()) {
    const exited = new Promise((resolve) => child.once("exit", resolve));
    treeKilled = await killTree(child.pid);
    await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, CLOSE_WAIT_MS).unref())]);
  }
  // 再按命令行查一遍，确认里层的 codex.exe 也没有漏网。查不了时，以系统结束进程树的结果为准。
  const clean = (await killRun(runId)) ?? treeKilled;
  if (!clean || (child.pid && !hasExited())) throw new StillRunningError(NOT_STOPPED);
}

function collect(child: ChildProcess, state: TurnState, log: fs.WriteStream, hooks: ExecHooks): () => string {
  let buffer = "";
  child.stdout!.setEncoding("utf8").on("data", (chunk: string) => {
    buffer += chunk;
    const lines = buffer.split("\n");
    buffer = lines.pop()!;
    lines.forEach(handle);
  });
  child.stdout!.on("end", () => handle(buffer));

  function handle(line: string): void {
    try {
      const evt = parseLine(line);
      if (!evt) return;
      const known = state.sessionId;
      applyEvent(state, evt);
      if (state.sessionId && state.sessionId !== known) hooks.onSession(state.sessionId);
      const progress = describe(evt);
      if (progress) {
        log.write(`${new Date().toLocaleTimeString("zh-CN", { hour12: false })}  ${progress}\n`);
        hooks.onProgress(progress);
      }
    } catch {
      // 格式没见过的事件跳过，不影响运行
    }
  }

  let stderr = "";
  child.stderr!.setEncoding("utf8").on("data", (chunk: string) => {
    stderr = (stderr + chunk).slice(-STDERR_KEEP);
  });
  return () => stderr.trim();
}

function finish(code: number | null, state: TurnState, stderr: string, runId: string): ExecResult {
  if (code !== 0 || (state.failure && !state.completed)) {
    throw new CodexError(explainFailure(state.failure ?? state.lastError ?? (stderr || `Codex 异常退出（代码 ${code ?? "无"}）`)));
  }
  // Codex 只在正常做完时才写答复文件、报告完成。中途断掉时，前面说过的话不能当成答复。
  const message = readText(lastMessageFile(runId)) || (state.completed ? state.message?.trim() : "");
  if (message) return { message: redact(message), tokens: state.tokens };
  if (state.completed) throw new CodexError("Codex 结束了，但没有给出答复。");
  throw new CodexError(state.lastError ? explainFailure(state.lastError) : "Codex 中途停下了，没有做完。");
}

function readText(file: string): string {
  try {
    return fs.readFileSync(file, "utf8").trim();
  } catch {
    return "";
  }
}

/** 在 Codex 的原话前面加一句中文说明。 */
export function explainFailure(raw: string): string {
  const safe = redact(raw);
  const detail = safe.length > 1500 ? `…${safe.slice(-1500)}` : safe;
  const hint = /usage limit|rate limit|too many requests|out of credits|quota|\b429\b/i.test(raw)
    ? "Codex 额度用完或被限流。"
    : /model.*(not supported|not found|does not exist|not available)/i.test(raw)
      ? "这个模型用不了。"
      : /unauthori[sz]ed|not logged in|token (has )?expired|refresh.token|invalid_grant|(invalid|incorrect).api.key|\b40[13]\b|codex login/i.test(raw)
        ? "Codex 需要重新登录，请在终端运行 codex login。"
        : /econnre|etimedout|network|dns|stream disconnected|error sending request/i.test(raw)
          ? "网络连接失败。"
          : /\b50[0234]\b|overloaded|internal server error|service unavailable/i.test(raw)
            ? "OpenAI 的服务暂时有问题，可以过一会儿再试。"
            : "Codex 运行失败。";
  return `${hint}\nCodex 的原话：${detail}`;
}
