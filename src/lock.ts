// 全机唯一的“运行名额”：同一时间只有一个 Codex 在跑，不管开了几个 Claude 或 Antigravity 窗口。
//
// 用 Windows 命名管道实现：同名管道只能被一个进程占住，进程退出（包括崩溃）时系统自动释放，
// 所以不会像锁文件那样留下死锁。
import { createHash } from "node:crypto";
import net from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { HOME } from "./store.ts";

const PIPE = `\\\\.\\pipe\\codex-cc-${createHash("sha256").update(HOME.toLowerCase()).digest("hex").slice(0, 16)}`;
const POLL_MS = 1000;

export interface Lock {
  release(): Promise<void>;
}

/** 名额空着就占住并返回，否则返回 null。 */
export function tryAcquire(): Promise<Lock | null> {
  return new Promise((resolve, reject) => {
    const server = net.createServer((socket) => socket.destroy());
    server.once("error", (err: NodeJS.ErrnoException) => {
      if (err.code === "EADDRINUSE") resolve(null);
      else reject(err);
    });
    server.listen(PIPE, () => {
      resolve({ release: () => new Promise((done) => server.close(() => done())) });
    });
  });
}

/** 一直等到占住名额。`isNext` 保证同一个窗口里先来的先跑；要等时调用一次 `onWait`；`signal` 取消时抛出。 */
export async function acquire(signal: AbortSignal, isNext: () => boolean, onWait: () => void): Promise<Lock> {
  for (let waiting = false; ; waiting = true) {
    signal.throwIfAborted();
    const lock = isNext() ? await tryAcquire() : null;
    if (lock) {
      if (!signal.aborted) return lock;
      await lock.release();
      signal.throwIfAborted();
    }
    if (!waiting) onWait();
    await sleep(POLL_MS, undefined, { signal }).catch(() => {}); // 取消时由循环开头抛出真正的原因
  }
}
