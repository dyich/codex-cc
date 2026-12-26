// 一次 Codex 运行的全过程：排队 → 备份 → 运行 → 对比改动 → 保存结果。
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { findChanges, takeSnapshot, trimBackup, type Snapshot } from "./backup.ts";
import { NOT_STOPPED, runCodex, StillRunningError } from "./codex.ts";
import { HOST_APP } from "./host.ts";
import { acquire, tryAcquire, type Lock } from "./lock.ts";
import { killRun } from "./processes.ts";
import {
  ACTIVE_FILE,
  backupDir,
  clearActive,
  lastMessageFile,
  lastStopRequest,
  listRuns,
  newRunId,
  prune,
  readActive,
  readRun,
  removeFile,
  requestStop,
  saveRun,
  writeActive,
  type Kind,
  type RunRecord,
} from "./store.ts";

/** 每隔这么久看一次，有没有别的窗口要求停止。 */
const STOP_CHECK_MS = 500;
/** 请别的窗口停止后，最多等它这么久；没反应就直接动手停。 */
const STOP_WAIT_MS = 10_000;

export interface RunRequest {
  readonly kind: Kind;
  readonly cwd: string;
  readonly step: string;
  readonly focus?: string;
  readonly prompt: string;
  /** 点名的文件，绝对路径。 */
  readonly files: readonly string[];
  readonly model?: string;
  readonly effort?: string;
  readonly resumeSession?: string;
  readonly timeoutMs: number;
}

/** 被要求停止，不算失败。 */
class StopError extends Error {}
class TimeLimitError extends Error {}

export class Job {
  readonly record: RunRecord;
  readonly request: RunRequest;
  readonly done: Promise<RunRecord>;
  latest = "准备中";
  readonly #controller = new AbortController();
  readonly #listeners = new Set<(line: string) => void>();

  constructor(record: RunRecord, request: RunRequest, execute: (job: Job, signal: AbortSignal) => Promise<RunRecord>) {
    this.record = record;
    this.request = request;
    this.done = execute(this, this.#controller.signal);
  }

  report(line: string): void {
    this.latest = line;
    for (const listener of this.#listeners) listener(line);
  }

  onProgress(listener: (line: string) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  get stopping(): boolean {
    return this.#controller.signal.aborted;
  }

  stop(why: string): void {
    this.#controller.abort(new StopError(why));
  }

  expire(why: string): void {
    this.#controller.abort(new TimeLimitError(why));
  }
}

export class Runner {
  /** 这个窗口里还没结束的运行，先来的在前。 */
  readonly #jobs = new Map<string, Job>();
  #stopWatch: NodeJS.Timeout | undefined;
  /** 这个窗口里最近结束的一次。 */
  last: RunRecord | undefined;

  start(request: RunRequest): Job {
    const record: RunRecord = {
      id: newRunId(),
      kind: request.kind,
      cwd: request.cwd,
      step: request.step,
      app: HOST_APP,
      status: "queued",
      createdAt: new Date().toISOString(),
      sessionId: request.resumeSession,
    };
    saveRun(record);
    const job = new Job(record, request, async (self, signal) => {
      await Promise.resolve(); // 等下面登记完再开始
      return this.#execute(self, request, signal);
    });
    this.#jobs.set(record.id, job);
    this.#stopWatch ??= setInterval(() => this.#obeyStopRequest(), STOP_CHECK_MS);
    return job;
  }

  find(id: string): Job | undefined {
    return this.#jobs.get(id);
  }

  /** 这个窗口里还没结束的、内容相同的运行，正在停止的不算。用来防止同一个任务跑两遍。 */
  findSame(request: Pick<RunRequest, "kind" | "cwd" | "step" | "focus" | "files" | "resumeSession">): Job | undefined {
    const keyOf = (r: typeof request): string =>
      JSON.stringify([r.kind, r.cwd, r.step, r.focus, [...r.files].sort(), r.resumeSession]).toLowerCase();
    return [...this.#jobs.values()].find((job) => !job.stopping && keyOf(job.request) === keyOf(request));
  }

  /** 这个窗口里最早的、还没结束的运行。 */
  current(): Job | undefined {
    return this.#jobs.values().next().value;
  }

  /** 停掉这个窗口的全部运行（包括排队的），确认停干净后返回。 */
  async stopAll(why: string): Promise<RunRecord[]> {
    const jobs = [...this.#jobs.values()];
    for (const job of jobs) job.stop(why);
    return Promise.all(jobs.map((job) => job.done));
  }

  /**
   * 别的窗口里正在跑的那一次，没有就返回 null。
   * 名额没人占却还留着记录，说明那个窗口已经不在了，顺手收拾掉。
   */
  async elsewhere(): Promise<RunRecord | null> {
    const id = readActive();
    if (!id || this.#jobs.has(id)) return null;
    const lock = await tryAcquire();
    if (!lock) return readRun(id);
    try {
      await cleanLeftover();
    } finally {
      await lock.release();
    }
    return null;
  }

  /**
   * 停掉别的窗口里正在跑和排队的运行，返回它们最后的状态。
   * 由那些窗口自己停，这样排队的不会接着启动，它们也能记下真实结果；没反应才直接动手。
   */
  async stopElsewhere(): Promise<RunRecord[]> {
    const pending = listRuns().filter((run) => !run.endedAt && !this.#jobs.has(run.id));
    requestStop();
    const active = await this.elsewhere();
    const running = pending.some((run) => run.id === active?.id) ? active : null; // 刚刚才开始的不是用户要停的
    const deadline = Date.now() + (running ? STOP_WAIT_MS : pending.length > 0 ? 2 * STOP_CHECK_MS : 0);
    while (Date.now() < deadline && !(running && readRun(running.id)?.endedAt)) await sleep(200);

    const ended = pending.map((run) => readRun(run.id)).filter((run) => run?.endedAt) as RunRecord[];
    if (running && !ended.some((run) => run.id === running.id)) {
      const clean = await killRun(running.id);
      ended.push({ ...running, status: clean ? "stopped" : "failed", message: clean ? undefined : NOT_STOPPED });
    }
    return ended;
  }

  #obeyStopRequest(): void {
    const at = lastStopRequest();
    for (const job of this.#jobs.values()) {
      if (Date.parse(job.record.createdAt) <= at) job.stop("在另一个窗口被停止。");
    }
  }

  async #execute(job: Job, request: RunRequest, signal: AbortSignal): Promise<RunRecord> {
    const { record } = job;
    const named = request.files.map((file) => path.relative(request.cwd, file));
    let lock: Lock | undefined;
    let before: Snapshot | undefined;
    let timer: NodeJS.Timeout | undefined;
    let stillRunning = false;
    try {
      lock = await acquire(
        signal,
        () => this.current() === job,
        () => job.report("前面还有一个 Codex 任务，正在排队"),
      );
      await cleanLeftover();
      writeActive(record.id);
      record.status = "running";
      record.startedAt = new Date().toISOString();
      saveRun(record);
      timer = setTimeout(
        () => job.expire(`超过 ${Math.round(request.timeoutMs / 60_000)} 分钟还没做完，已经停止。`),
        request.timeoutMs,
      );

      if (request.kind === "do") {
        job.report("正在备份文件");
        before = await takeSnapshot(request.cwd, named, backupDir(record.id), signal);
        record.backupDir = before.dir;
        saveQuietly(record); // 现在就记下位置，插件被强行关掉后也找得到备份
      }
      this.#obeyStopRequest(); // 启动前再看一次，免得刚被要求停止还启动
      const result = await runCodex(
        {
          runId: record.id,
          kind: request.kind,
          cwd: request.cwd,
          prompt: request.prompt,
          model: request.model,
          effort: request.effort,
          resume: request.resumeSession,
        },
        signal,
        {
          // 一拿到会话编号就保存，中途停止后也能接着做。
          onSession: (sessionId) => {
            record.sessionId = sessionId;
            saveQuietly(record);
          },
          onProgress: (line) => job.report(line),
        },
      );
      record.status = "done";
      record.message = result.message;
      record.tokens = result.tokens;
    } catch (err) {
      stillRunning = err instanceof StillRunningError;
      record.status = err instanceof StopError ? "stopped" : "failed";
      record.message = err instanceof Error ? err.message : String(err);
    } finally {
      clearTimeout(timer);
      // 失败或中途停止时，文件也可能已经改了一半，所以同样要对比。
      if (before) await this.#recordChanges(record, before, named, stillRunning);
      record.endedAt = new Date().toISOString();
      saveQuietly(record);
      try {
        // 没停干净就留着这个标记，下一次运行前会先再停一遍。
        if (lock && !stillRunning) clearActive();
        if (lock) await prune();
      } catch {
        // 收尾没做完，下次运行时会再做
      } finally {
        // 不管前面出什么错，名额一定要让出来，否则后面的任务会一直排队。
        this.#jobs.delete(record.id);
        this.last = record;
        if (this.#jobs.size === 0) {
          clearInterval(this.#stopWatch);
          this.#stopWatch = undefined;
        }
        await lock?.release();
      }
    }
    return record;
  }

  /** 列出改动，备份只留被改过的文件。这一步出错不影响结果，备份会全部留着。 */
  async #recordChanges(record: RunRecord, before: Snapshot, named: readonly string[], stillRunning: boolean): Promise<void> {
    try {
      const changes = await findChanges(record.cwd, before, named);
      record.changes = changes.lines;
      // Codex 可能还在改文件时，先不动备份。
      if (!stillRunning && !(await trimBackup(before, changes))) record.backupDir = undefined;
    } catch (err) {
      record.changes = [...(record.changes ?? []), `没能对比出全部改动：${(err as Error).message}`];
    }
  }
}

/** 保存失败不影响运行：结果还在内存里，会照常返回。 */
function saveQuietly(run: RunRecord): void {
  try {
    saveRun(run);
  } catch {
    // 只是之后查不到这次的记录
  }
}

/**
 * 上一次的插件进程如果是被强行关掉的，Codex 可能还在后台跑。占住名额后先把它停掉，
 * 保证接下来仍然只有一个 Codex。只能在占住名额时调用。
 */
async function cleanLeftover(): Promise<void> {
  const id = readActive();
  if (!id) return;
  if (!(await killRun(id))) {
    throw new StillRunningError(
      `没能确认上一次的 Codex 已经停掉，所以没有启动新的。先关掉你自己开的 Codex，再看任务管理器：还有 codex.exe 就结束它，没有就删除 ${ACTIVE_FILE}，然后再试。`,
    );
  }
  try {
    removeFile(lastMessageFile(id)); // Codex 的原始回答，没经过盖住密钥这一步，不能留着
  } catch {
    // 删不掉的，清理旧记录时会再删
  }
  const record = readRun(id);
  if (record?.status === "running") {
    saveQuietly({ ...record, status: "stopped", message: `${record.app} 被强行关闭，这次运行已停止。`, endedAt: new Date().toISOString() });
  }
  clearActive();
}
