// 查询进程失败时，不能说成“已经停干净”。单独一个文件，因为要在加载 src 之前改系统路径。
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import { test } from "node:test";
import { World } from "./harness.ts";

test("查不了进程时，如实返回“没法确认”", async (t) => {
  const world = new World(t);
  const id = "run-20260101-080000000-abcdef";
  const args = ["exec", "--output-last-message", path.join(world.home, `${id}.last.txt`), "-"];
  const codex = spawn(process.execPath, [world.codexScript, ...args], { env: world.env, stdio: ["pipe", "ignore", "ignore"] });
  codex.stdin.end("[[hang]]");
  const pid = await world.running();

  process.env.SystemRoot = path.join(world.dir, "no-such-windows");
  const { killRun } = await import("../src/processes.ts");
  assert.equal(await killRun(id), null);
  assert.equal(world.alive(pid), true);
});
