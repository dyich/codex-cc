// 提供给 Claude 或 Antigravity 的三个工具：运行、查看、停止。启动和列出工具时都不会调用 Codex。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { checkInstall } from "./check.ts";
import { NESTED_ENV } from "./codex.ts";
import { readConsent } from "./consent.ts";
import { HOST_APP } from "./host.ts";
import { buildPrompt } from "./prompt.ts";
import { renderOther, renderRun, renderRunning, renderStop } from "./render.ts";
import { Runner, type Job } from "./runner.ts";
import { containsSecret, isInSecretDir, isSecretFile, SECRET_DIRS } from "./secrets.ts";
import { HOME, isRunId, lastProgress, listRuns, readRun, type RunRecord } from "./store.ts";

const HEARTBEAT_MS = 15_000;
/** 对方要等结果时，最多等这么久再回复，省得它反复来问。 */
const STATUS_WAIT_MS = 45_000;
const DEFAULT_TIMEOUT_MINUTES = 60;

const runSchema = {
  kind: z
    .enum(["review", "do", "ask"])
    .describe("review = Codex checks a finished step, read-only; do = Codex carries out the step and can change files only inside cwd; ask = Codex gives its opinion, read-only"),
  user_request: z.string().trim().min(2).describe("The user's own words naming Codex, copied exactly and not translated. Do not call this tool if the user has not named Codex"),
  cwd: z.string().describe("Absolute path of the project folder"),
  goal: z.string().trim().min(4).describe("What the whole task is for. Codex cannot see your conversation, so write it to stand on its own, in the user's language"),
  step: z.string().trim().min(4).describe("The step the user named: what it should achieve, or what to do"),
  files: z
    .array(z.string().trim().min(1))
    .max(50)
    .describe("Paths of the related files; Codex opens them itself. review: the files to check and any needed to understand them. do: only files Codex may change or create; list a folder only if the user wants the whole folder changed, and put reference-only paths in context. ask: may be empty"),
  context: z
    .string()
    .trim()
    .min(1)
    .describe("Decisions from earlier steps, facts about the data (source, columns, units, missing values) and what must not change. Write \"none\" if there is nothing"),
  focus: z.string().trim().min(2).describe("review: what to look at most closely; do: what counts as done; ask: what exactly you want to know"),
  resume: z
    .string()
    .optional()
    .describe("To continue an earlier run, its run id, or last for the latest run in this folder. Only when the user asks to continue or to look again"),
  model: z.string().regex(/^[A-Za-z0-9][\w.-]{0,63}$/).optional().describe("Only if the user chose a model. Otherwise Codex uses its own default"),
  effort: z.string().regex(/^[a-z]{1,16}$/).optional().describe("Reasoning effort, only if the user chose one, such as low, medium, high, xhigh or max"),
  timeout_minutes: z.number().min(1).max(240).optional().describe(`Longest run time in minutes, ${DEFAULT_TIMEOUT_MINUTES} by default`),
};
type RunArgs = z.infer<z.ZodObject<typeof runSchema>>;

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };
const reply = (text: string, isError = false): ToolResult => ({ content: [{ type: "text", text }], ...(isError ? { isError } : {}) });

export function createServer(runner: Runner): McpServer {
  const server = new McpServer({ name: "codex-cc", version: "1.0.0" });

  server.registerTool(
    "codex_run",
    {
      title: "Bring Codex into this step",
      description:
        "Hand one step of the task to Codex to check (review), carry out (do) or advise on (ask), and wait for the result. " +
        "Call it only when the user has clearly named Codex, and only for the step they named. Never call it because you think it would help. " +
        "Only one Codex runs at a time and the rest wait in a queue. Failures are not retried.",
      inputSchema: runSchema,
      annotations: { destructiveHint: true, openWorldHint: true },
    },
    async (args, extra) => {
      const checked = check(args);
      if (typeof checked === "string") return reply(`没有调用 Codex：${checked}`, true);
      const same = runner.findSame({
        kind: args.kind,
        cwd: checked.cwd,
        step: args.step,
        focus: args.focus,
        files: checked.files,
        resumeSession: checked.resumeSession,
      });
      if (same) return reply(`没有再调用一次 Codex：同样的任务已经在跑或在排队（${same.record.id}）。用 codex_status 取结果，wait 填 true。`, true);

      const job = runner.start({
        kind: args.kind,
        cwd: checked.cwd,
        step: args.step,
        focus: args.focus,
        files: checked.files,
        prompt: buildPrompt(args.kind, { ...args, files: checked.files }),
        model: args.model,
        effort: args.effort,
        resumeSession: checked.resumeSession,
        timeoutMs: (args.timeout_minutes ?? DEFAULT_TIMEOUT_MINUTES) * 60_000,
      });

      const token = extra._meta?.progressToken;
      const stopProgress =
        token === undefined
          ? () => {}
          : sendProgress(job, (progress, message) =>
              // 对方已经不等了，进度发不出去也没关系。
              void extra
                .sendNotification({ method: "notifications/progress", params: { progressToken: token, progress, message } })
                .catch(() => {}),
            );
      const cancel = (): void => {
        stopProgress();
        const timedOut = isClientTimeout(extra.signal.reason);
        // 只是对方等超时的话，已经开跑的让它跑完，之后用 codex_status 取结果。
        // 还在排队的就取消，免得过了很久、用户已经在做别的事时突然启动。
        if (timedOut && job.record.status !== "queued") return;
        job.stop(timedOut ? "等得太久，还没轮到就取消了，没有启动 Codex。" : "你取消了这次调用。");
      };
      if (extra.signal.aborted) cancel();
      else extra.signal.addEventListener("abort", cancel, { once: true });
      try {
        const record = await job.done;
        return reply(renderRun(record), record.status !== "done");
      } finally {
        stopProgress();
      }
    },
  );

  server.registerTool(
    "codex_status",
    {
      title: "Check Codex progress or results",
      description:
        "See what Codex is doing, or get the result of a run. If codex_run was cut off, timed out or lost its result, get it from here instead of running it again. " +
        "With check set to true, tests whether Codex is ready to use, at no quota cost.",
      inputSchema: {
        run_id: z.string().optional().describe("Run id. Leave it out for the latest run of this window"),
        wait: z.boolean().optional().describe("Set to true when you need the result before going on; waits up to 45 seconds. Leave it out to show progress at once"),
        check: z.boolean().optional().describe("Check that Codex is installed, signed in and supports the options needed"),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ run_id, wait, check: wantCheck }, extra) => {
      if (wantCheck) return reply(await checkInstall());
      if (run_id && !isRunId(run_id)) return reply(`运行编号不对：${run_id}`, true);
      const job = run_id ? runner.find(run_id) : runner.current();
      if (job) {
        // 正在停止的，等它收尾完再说，不然会把马上要结束的说成还在跑或还在排队。
        if (wait || job.stopping) await Promise.race([job.done, sleep(STATUS_WAIT_MS, undefined, { ref: false, signal: extra.signal }).catch(() => {})]);
        return reply(job.record.endedAt ? renderRun(job.record) : renderRunning(job.record, job.latest));
      }
      const elsewhere = await runner.elsewhere();
      if (!run_id) {
        const mine = runner.last ? renderRun(runner.last) : "这个窗口打开后还没有用过 Codex。";
        const other = elsewhere ?? (runner.last ? undefined : listRuns()[0]);
        return reply(other ? `${mine}\n\n${renderOther(other, other === elsewhere)}` : mine);
      }
      const record = readRun(run_id);
      if (!record) return reply(`找不到这次运行：${run_id}`, true);
      if (record.endedAt) return reply(renderRun(record));
      return reply(
        record.id === elsewhere?.id
          ? renderRunning(record, `在另一个 ${record.app} 窗口里运行。${lastProgress(record.id) ?? ""}`)
          : `运行 ${record.id}（${record.step}）还没有结果。它可能在另一个窗口排队，也可能因为 ${record.app} 关闭而没有开始。`,
      );
    },
  );

  server.registerTool(
    "codex_stop",
    {
      title: "Stop Codex",
      description: "Call when the user asks to stop Codex. Stops the running and queued Codex runs of this window and confirms that the processes have ended.",
      inputSchema: {
        other_window: z
          .boolean()
          .optional()
          .describe("Only when the user clearly wants Codex stopped in another window too. Stops running and queued runs in every window, in both Claude and Antigravity"),
      },
      annotations: { destructiveHint: true },
    },
    async ({ other_window }) => {
      const runs = await runner.stopAll("按你的要求停止。");
      if (other_window) runs.push(...(await runner.stopElsewhere()));
      if (runs.length > 0) {
        return reply(runs.map((run) => renderStop(run, stopOutcome(run))).join("\n"), runs.some((run) => run.status === "failed"));
      }
      const elsewhere = await runner.elsewhere();
      return reply(
        elsewhere
          ? `这个窗口没有在跑的 Codex。\n${renderOther(elsewhere, true)}\n用户确认要停它时，再把 other_window 设为 true。`
          : "现在没有 Codex 在跑。",
      );
    },
  );

  return server;
}

/** 要求停止时，任务也可能刚好已经结束，照实说。 */
function stopOutcome(run: RunRecord): string {
  if (run.status === "stopped") return "已经停止";
  if (run.status === "done") return "停止前刚好做完了，可以用 codex_status 取结果";
  return run.message ?? "没有做完";
}

/** 通过就返回整理好的路径和会话，不通过返回原因。 */
function check(args: RunArgs): { cwd: string; files: string[]; resumeSession?: string } | string {
  if (process.env[NESTED_ENV]) return "现在就在 Codex 里面，不能再套一层。";
  const { named, objection } = readConsent(args.user_request, args.kind, Boolean(args.resume));
  if (objection) return objection;
  if (!/^([A-Za-z]:[\\/]|\\\\)/.test(args.cwd) || !isDirectory(args.cwd)) return `项目文件夹不存在，或不是绝对路径：${args.cwd}`;
  const cwd = path.resolve(args.cwd);
  const files = [...new Map(args.files.map((file) => path.resolve(cwd, file)).map((file) => [file.toLowerCase(), file])).values()];

  if (args.kind !== "ask" && files.length === 0) return "files 不能为空，要写明涉及哪些文件。";
  const secret = files.find((file) => isSecretFile(file) || isSecretFile(realPath(file)));
  if (secret) return `${secret} 看起来是登录信息、密码或密钥文件，不能交给 Codex。`;
  if (isInSecretDir(realPath(cwd))) return `${cwd} 里存放的是登录信息，不能交给 Codex。`;
  if (containsSecret([args.goal, args.step, args.context, args.focus].join("\n"))) {
    return "要发送的说明里有看起来像密钥的内容，请去掉后再试。";
  }
  if (args.kind === "do") {
    if (isProtected(cwd)) return `不能让 Codex 改 ${cwd}。请指定具体的项目文件夹，不要用整个盘、用户主目录、系统文件夹或存放登录信息的文件夹。`;
    const outside = files.find((file) => !isWithin(cwd, file) || !isWithin(realPath(cwd), realPath(file)));
    if (outside) return `${outside} 不在项目文件夹里，或通过链接指向了外面，Codex 没有权限改。`;
  } else {
    const missing = files.find((file) => !fs.existsSync(file));
    if (missing) return `文件不存在：${missing}`;
  }

  if (!args.resume) return { cwd, files };
  const previous = findPrevious(args.resume, cwd);
  if (!previous?.sessionId) return `找不到可以接着做的运行：${args.resume}`;
  if (args.kind === "do" && previous.kind !== "do" && !named) {
    return "上一次 Codex 只能看，这次要让它改文件，需要用户点名让 Codex 来改。请先问用户。";
  }
  return { cwd, files, resumeSession: previous.sessionId };
}

function findPrevious(resume: string, cwd: string): RunRecord | null | undefined {
  const sameFolder = (run: RunRecord) => run.cwd.toLowerCase() === cwd.toLowerCase();
  if (resume === "last") return listRuns().find((run) => sameFolder(run) && run.app === HOST_APP && run.sessionId && run.endedAt);
  const run = readRun(resume);
  return run && sameFolder(run) ? run : null;
}

function isDirectory(dir: string): boolean {
  return fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory() ?? false;
}

/** 就是 root 本身，或在它里面。 */
function isWithin(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

/** 还原文件夹链接和短文件名，得到真实路径。还不存在的部分原样接在后面。 */
function realPath(target: string): string {
  try {
    return fs.realpathSync.native(target);
  } catch {
    const parent = path.dirname(target);
    return parent === target ? target : path.join(realPath(parent), path.basename(target));
  }
}

/** 不能整个交给 Codex 改的地方。都用真实路径比较，免得通过文件夹链接绕过去。 */
function isProtected(cwd: string): boolean {
  const real = realPath(cwd);
  const home = os.homedir();
  const sealed = [
    ...[".codex", ".claude", ".gemini", ".antigravity", ".antigravity-ide", ...SECRET_DIRS].map((name) => path.join(home, name)),
    ...["Antigravity", "Antigravity IDE"].map((name) => process.env.APPDATA && path.join(process.env.APPDATA, name)),
    process.env.CLAUDE_CONFIG_DIR,
    process.env.CODEX_HOME,
    HOME,
    process.env.SystemRoot,
    process.env.ProgramFiles,
    process.env["ProgramFiles(x86)"],
    process.env.ProgramData,
  ]
    .filter((dir): dir is string => Boolean(dir))
    .map(realPath);
  // Antigravity 没选项目时，默认在这里面新建项目。
  const scratch = realPath(path.join(home, ".gemini", "antigravity", "scratch"));
  if (real !== scratch && isWithin(scratch, real)) return false;
  return (
    real === path.parse(real).root ||
    [realPath(home), ...sealed].some((dir) => isWithin(real, dir)) || // 它本身，或把它包在里面的上级文件夹
    sealed.some((dir) => isWithin(dir, real))
  );
}

/** 对方等得太久而放弃，和用户主动取消，靠取消原因区分。 */
export function isClientTimeout(reason: unknown): boolean {
  return /timed out|timeout|-32001/i.test(String(reason instanceof Error ? reason.message : reason));
}

/** 有新进展就发，没有也定时发一次，免得对方以为卡死了。 */
function sendProgress(job: Job, send: (count: number, message: string) => void): () => void {
  const since = Date.now();
  let count = 0;
  const emit = (): void => send(++count, `Codex ${Math.floor((Date.now() - since) / 60_000)} 分钟：${job.latest}`);
  const timer = setInterval(emit, HEARTBEAT_MS);
  const unsubscribe = job.onProgress(emit);
  return () => {
    clearInterval(timer);
    unsubscribe();
  };
}
