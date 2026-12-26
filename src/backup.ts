// “让 Codex 做”之前先备份，之后对比出它改了哪些文件，只留下被改过的那些文件的原件。
// 没有 git 的文件夹也能这样找回原文件。
import fs from "node:fs/promises";
import path from "node:path";
import { isSecretFile } from "./secrets.ts";

/** 不扫描的文件夹。里面被点名的文件仍然会备份和对比。 */
const SKIP_DIRS = new Set([".git", "node_modules", ".venv", "venv", "__pycache__", ".vs"]);
const MAX_FILES = 50_000;
const MB = 1024 * 1024;
/** 单独点名的文件一定备份，不受这些限制。点名文件夹里的文件限制放宽，因为很可能会被改；其余的多半不会动。 */
const LIMITS = { inNamedFolder: { file: 100 * MB, total: 1024 * MB }, other: { file: 5 * MB, total: 200 * MB } };
const CONCURRENCY = 16;

interface Entry {
  /** 相对项目文件夹的路径。 */
  readonly rel: string;
  readonly size: number;
  readonly mtimeMs: number;
  /** 系统记录的最后变动时间。修改时间可以被程序改回去，这个不行。 */
  readonly ctimeMs: number;
}
/** 以小写路径为键：Windows 不区分大小写，调用时写的大小写可能和磁盘上的不同。 */
type Files = Map<string, Entry>;
const keyOf = (rel: string): string => rel.toLowerCase();

interface Scan {
  readonly files: Files;
  /** 没能扫描完整的原因。 */
  readonly gap?: string;
}

export interface Snapshot extends Scan {
  /** 备份所在的文件夹。 */
  readonly dir: string;
  /** 已备份文件的键。 */
  readonly backedUp: ReadonlySet<string>;
}

const isMissing = (err: NodeJS.ErrnoException): boolean => err.code === "ENOENT" || err.code === "ENOTDIR";

/** 点名的可以是文件，也可以是文件夹。它们最先记录，不受“不扫描的文件夹”和数量限制影响；读不了就抛错。 */
async function scan(root: string, named: readonly string[], signal?: AbortSignal): Promise<Scan> {
  const files: Files = new Map();
  const pending = [""];
  const visited = new Set<string>();
  let gap: string | undefined;
  const add = (rel: string, { size, mtimeMs, ctimeMs }: Omit<Entry, "rel">): void => {
    files.set(keyOf(rel), { rel, size, mtimeMs, ctimeMs });
  };

  for (const rel of named) {
    const stat = await fs.stat(path.join(root, rel)).catch((err: NodeJS.ErrnoException) => {
      if (isMissing(err)) return null; // 要新建的文件，现在还没有
      throw new Error(`读不了 ${rel}：${err.message}`);
    });
    if (stat?.isDirectory()) pending.push(rel);
    else if (stat?.isFile()) add(rel, stat);
  }

  while (pending.length > 0 && files.size < MAX_FILES) {
    signal?.throwIfAborted();
    const dir = pending.pop()!;
    if (visited.has(keyOf(dir))) continue;
    visited.add(keyOf(dir));
    const entries = await fs.readdir(path.join(root, dir), { withFileTypes: true }).catch((err: NodeJS.ErrnoException) => {
      if (!isMissing(err)) gap = `有的文件夹读不了，例如 ${dir || root}`;
      return [];
    });
    for (const entry of entries) {
      const rel = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) pending.push(rel);
      } else if (entry.isFile()) {
        const known = files.get(keyOf(rel));
        if (known) {
          files.set(keyOf(rel), { ...known, rel }); // 显示磁盘上的大小写
        } else if (files.size < MAX_FILES) {
          const stat = await fs.stat(path.join(root, rel)).catch((err: NodeJS.ErrnoException) => {
            if (!isMissing(err)) gap = `有的文件读不了，例如 ${rel}`;
            return null;
          });
          if (stat) add(rel, stat);
        }
      }
    }
  }
  if (files.size >= MAX_FILES) gap = `文件夹里文件超过 ${MAX_FILES} 个`;
  return { files, gap };
}

/** 判断一个文件是不是点名的，或在点名的文件夹里。 */
function planner(named: readonly string[]): (key: string) => boolean {
  const names = named.map(keyOf);
  return (key) => names.some((name) => name === "" || key === name || key.startsWith(name + path.sep));
}

/** 同时处理多个。有一个出错就不再取新的，等手头的都做完后抛出那个错误。 */
async function forEachParallel<T>(items: readonly T[], action: (item: T) => Promise<void>): Promise<void> {
  const queue = items.values();
  let failure: { reason: unknown } | undefined;
  const worker = async (): Promise<void> => {
    for (const item of queue) {
      if (failure) return;
      try {
        await action(item);
      } catch (reason) {
        failure ??= { reason };
      }
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  if (failure) throw failure.reason;
}

/**
 * `named` 是点名要改的文件（相对 `root` 的路径），一定会备份；备份不了就抛错，不让 Codex 开始。
 * 中途取消或出错时，会删掉没做完的备份。
 */
export async function takeSnapshot(root: string, named: readonly string[], dir: string, signal: AbortSignal): Promise<Snapshot> {
  const { files, gap } = await scan(root, named, signal);
  const mustCopy = new Set(named.map(keyOf).filter((key) => files.has(key)));
  const chosen = [...mustCopy];
  const isPlanned = planner(named);
  const used = { inNamedFolder: 0, other: 0 };
  for (const [key, file] of files) {
    if (mustCopy.has(key) || isSecretFile(file.rel)) continue;
    const group = isPlanned(key) ? "inNamedFolder" : "other";
    if (file.size > LIMITS[group].file || used[group] + file.size > LIMITS[group].total) continue;
    used[group] += file.size;
    chosen.push(key);
  }

  const backedUp = new Set<string>();
  try {
    await fs.mkdir(dir, { recursive: true });
    await forEachParallel(chosen, async (key) => {
      signal.throwIfAborted();
      const { rel } = files.get(key)!;
      const target = path.join(dir, rel);
      try {
        await fs.mkdir(path.dirname(target), { recursive: true });
        await fs.copyFile(path.join(root, rel), target);
        backedUp.add(key);
      } catch (err) {
        if (mustCopy.has(key)) throw new Error(`备份 ${rel} 失败，所以没有让 Codex 开始：${(err as Error).message}`);
      }
    });
  } catch (err) {
    await removeBackup(dir);
    throw err;
  }
  return { files, gap, dir, backedUp };
}

/**
 * Claude 和 Antigravity 会自动读取的文件（用小写的完整路径比较）。改了它们能改变助手的行为，甚至让它自动运行命令，
 * 所以要单独标出来。.claude\worktrees 里是普通的项目副本，不算。
 */
const SETTINGS_FILES: readonly (readonly [label: string, pattern: RegExp])[] = [
  ["Claude 的设置", /\\(\.claude\\(?!worktrees\\)|claude(\.local)?\.md$|\.mcp\.json$)/],
  ["Antigravity 的设置", /\\(\.agents?\\|(gemini|agents)\.md$)/],
];

export interface Changes {
  /** 每个文件一行。会影响 Claude 或 Antigravity 的排最前，然后是计划外的和没有备份的。 */
  readonly lines: string[];
  /** 已经确认没变的文件的键。只有它们的备份可以删。 */
  readonly unchanged: ReadonlySet<string>;
}

export async function findChanges(root: string, before: Snapshot, named: readonly string[]): Promise<Changes> {
  const after = await scan(root, named);
  const isPlanned = planner(named);
  const unchanged = new Set<string>();
  let unsure = 0;
  const found: { rank: number; line: string }[] = [];
  const add = (label: "新增" | "修改" | "删除", key: string, rel: string): void => {
    const settings = SETTINGS_FILES.filter(([, pattern]) => pattern.test(keyOf(path.join(root, rel)))).map(([name]) => name);
    const notes = [
      ...settings,
      ...(isPlanned(key) ? [] : ["计划外"]),
      ...(label !== "新增" && !before.backedUp.has(key) ? ["没有备份"] : []),
    ];
    const rank = settings.length > 0 ? 0 : notes.length > 0 ? 1 : 2;
    found.push({ rank, line: `${label} ${rel}${notes.length > 0 ? `（${notes.join("，")}）` : ""}` });
  };

  for (const [key, file] of after.files) {
    const old = before.files.get(key);
    if (!old) add("新增", key, file.rel);
    else if (await isModified(root, before, key, old, file)) add("修改", key, file.rel);
    else unchanged.add(key);
  }
  for (const [key, file] of before.files) {
    if (after.files.has(key)) continue;
    // 没扫到不等于删掉了，再确认一次。
    if (await isGone(path.join(root, file.rel))) add("删除", key, file.rel);
    else unsure += 1;
  }
  found.sort((a, b) => a.rank - b.rank || (a.line < b.line ? -1 : 1));

  const gap = before.gap ?? after.gap;
  const notices = [
    ...(gap ? [`${gap}，这份清单和备份可能不完整`] : []),
    ...(unsure > 0 ? [`有 ${unsure} 个文件没能核对有没有变，备份过的原件都留着`] : []),
  ];
  return { lines: [...notices, ...found.map(({ line }) => line)], unchanged };
}

async function isModified(root: string, before: Snapshot, key: string, old: Entry, now: Entry): Promise<boolean> {
  if (old.size !== now.size || old.mtimeMs !== now.mtimeMs) return true;
  if (old.ctimeMs === now.ctimeMs) return false;
  // 大小和修改时间都没变，系统却记录有变动：和备份逐字节比。没有备份或读不了，就当作改过。
  if (!before.backedUp.has(key)) return true;
  try {
    const [original, current] = await Promise.all([fs.readFile(path.join(before.dir, old.rel)), fs.readFile(path.join(root, now.rel))]);
    return !original.equals(current);
  } catch {
    return true;
  }
}

/** 文件不在了，或原来的位置变成了文件夹。读不了、说不准时返回 false。 */
async function isGone(file: string): Promise<boolean> {
  try {
    return !(await fs.stat(file)).isFile();
  } catch (err) {
    return isMissing(err as NodeJS.ErrnoException);
  }
}

/** 只删已经确认没变的文件的备份，改过的和拿不准的都留着。返回有没有留下东西。 */
export async function trimBackup(before: Snapshot, changes: Changes): Promise<boolean> {
  const extra = [...before.backedUp].filter((key) => changes.unchanged.has(key));
  if (extra.length === before.backedUp.size) {
    await removeBackup(before.dir);
    return false;
  }
  const folders = new Set<string>();
  await forEachParallel(extra, async (key) => {
    const { rel } = before.files.get(key)!;
    await fs.unlink(path.join(before.dir, rel));
    for (let dir = path.dirname(rel); dir !== "."; dir = path.dirname(dir)) folders.add(dir);
  });
  // 从最里层开始删空文件夹。里面还有原件的删不掉，正好留着。
  for (const dir of [...folders].sort((a, b) => b.length - a.length)) await fs.rmdir(path.join(before.dir, dir)).catch(() => {});
  return true;
}

async function removeBackup(dir: string): Promise<void> {
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => {});
}
