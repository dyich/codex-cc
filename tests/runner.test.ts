// 直接测 Runner：这些情况从外面很难造出来，例如超时、保存失败、备份到一半取消。
import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { until, World } from "./harness.ts";

test("Runner", async (t) => {
  const world = new World(t);
  Object.assign(process.env, world.env); // 要在加载 src 之前设好，保存位置在加载时就定了
  const { runCodex } = await import("../src/codex.ts");
  const { tryAcquire } = await import("../src/lock.ts");
  const { Runner } = await import("../src/runner.ts");
  const { backupDir, newRunId, runFile } = await import("../src/store.ts");
  const base = { kind: "ask" as const, cwd: world.project, step: "写脚本", files: [], timeoutMs: 60_000 };

  /** 名额能拿到，说明前面的运行已经让出来了。 */
  async function assertSlotFree(): Promise<void> {
    const lock = await tryAcquire();
    assert.ok(lock, "运行名额没有让出来");
    await lock.release();
  }

  await t.test("超时：停掉 Codex，不重试，之后能接着做", async () => {
    const job = new Runner().start({ ...base, prompt: "[[hang]]", timeoutMs: 2500 });
    const pid = await world.running();
    const record = await job.done;
    assert.equal(record.status, "failed");
    assert.match(record.message!, /还没做完，已经停止/);
    assert.equal(record.sessionId, `session-${pid}`);
    await until(() => !world.alive(pid));
    assert.equal(world.journal("start").length, 1);
    await assertSlotFree();
  });

  await t.test("记录保存不了：结果照样返回，名额照样让出来", async () => {
    const job = new Runner().start({ ...base, prompt: "[[slow]]" });
    await until(() => job.record.sessionId !== undefined);
    // 用同名文件夹占住记录文件的位置，让最后一次保存必定失败。
    fs.unlinkSync(runFile(job.record.id));
    fs.mkdirSync(runFile(job.record.id));
    const record = await job.done;
    assert.equal(record.status, "done", record.message);
    assert.match(record.message!, /结论：可以继续/);
    await assertSlotFree();
  });

  await t.test("Codex 正常结束后，取消不再对它的旧进程号起作用", async () => {
    const controller = new AbortController();
    await runCodex({ ...base, runId: newRunId(), prompt: "hi" }, controller.signal, { onSession() {}, onProgress() {} });
    assert.equal(getEventListeners(controller.signal, "abort").length, 0);
  });

  await t.test("备份到一半取消：很快停下，不启动 Codex，不留半份备份", async () => {
    for (let i = 0; i < 3000; i++) world.file(`many/${i}.txt`);
    const started = world.journal("start").length;
    const runner = new Runner();
    const job = runner.start({ ...base, kind: "do", prompt: "x", files: [path.join(world.project, "many", "0.txt")] });
    await until(() => fs.existsSync(backupDir(job.record.id)));
    const [record] = await runner.stopAll("不要了");
    assert.equal(record!.status, "stopped");
    assert.equal(fs.existsSync(backupDir(job.record.id)), false);
    assert.equal(world.journal("start").length, started);
    await assertSlotFree();
  });

  await t.test("运行编号能分出先后", () => {
    const at = (ms: number) => newRunId(new Date(2026, 0, 1, 8, 0, 0, ms));
    assert.ok(at(5) < at(40) && at(40) < at(300));
  });
});
