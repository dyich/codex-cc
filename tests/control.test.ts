// 只有一个 Codex 在跑、取消就停干净、异常关闭后不留残余。
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { suite, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { isClientTimeout } from "../src/server.ts";
import { call, SERVER, until, World } from "./harness.ts";

const HANG = { step: "写好合并数据的脚本 [[hang]]" };

suite("控制", { concurrency: 4 }, () => {
  test("两个窗口同时发 5 个任务，始终只有一个在跑，全部完成", async (t) => {
    const world = new World(t);
    world.file("merge.py");
    const [a, b] = await Promise.all([world.open(), world.open()]);
    const replies = await Promise.all(
      [a, b, a, b, a].map(({ client }, n) => call(client, "codex_run", world.args({ step: `写好第 ${n} 个脚本 [[slow]]` }))),
    );
    for (const reply of replies) assert.equal(reply.isError, false, reply.text);

    let running = 0;
    for (const entry of world.journal()) {
      if (entry.event === "start") running += 1;
      if (entry.event === "end") running -= 1;
      assert.ok(running <= 1, "同时跑了不止一个 Codex");
    }
    assert.equal(world.journal("start").length, 5);
  });

  test("取消：里外两层进程都停掉，之后能接着做", async (t) => {
    const world = new World(t);
    world.file("merge.py");
    const { client } = await world.open();
    const abort = new AbortController();
    const pending = call(client, "codex_run", world.args(HANG), { signal: abort.signal });
    const pid = await world.running();
    abort.abort("user pressed stop");
    await assert.rejects(pending);

    await until(() => !world.alive(pid));
    await sleep(1000);
    assert.equal(world.alive(pid), false);
    let status = await call(client, "codex_status", {});
    assert.match(status.text, /已停止/);

    const resumed = await call(client, "codex_run", world.args({ user_request: "接着做", resume: "last" }));
    assert.equal(resumed.isError, false, resumed.text);
    assert.equal(world.journal("start")[1]!.args!.at(-2), `session-${pid}`);
    status = await call(client, "codex_status", {});
    assert.match(status.text, /审查完成/);
  });

  test("取消排队中的任务：它不会启动，正在跑的不受影响", async (t) => {
    const world = new World(t);
    world.file("merge.py");
    const { client } = await world.open();
    const first = call(client, "codex_run", world.args({ step: "写好合并数据的脚本 [[slow]]" }));
    await until(() => world.journal("start").length === 1);
    const abort = new AbortController();
    const second = call(client, "codex_run", world.args(), { signal: abort.signal });
    await sleep(300);
    abort.abort("user pressed stop");
    await assert.rejects(second);
    assert.equal((await first).isError, false);
    await sleep(1500);
    assert.equal(world.journal("start").length, 1);
  });

  test("排队时：只通知一次，不刷屏；别的窗口查到的是正在跑的那个", async (t) => {
    const world = new World(t);
    world.file("merge.py");
    const [a, b] = await Promise.all([world.open(), world.open()]);
    const jobs = [call(a.client, "codex_run", world.args({ step: "第一个任务 [[hang]]" }))];
    await world.running();
    let notices = 0;
    jobs.push(call(a.client, "codex_run", world.args({ step: "第二个任务" }), { onprogress: () => (notices += 1) }));
    await sleep(3500);
    assert.equal(notices, 1);
    const shown = (await call(b.client, "codex_status", {})).text;
    assert.ok(shown.includes(world.runIds()[0]!), shown);
    await call(a.client, "codex_stop", {});
    await Promise.all(jobs);
  });

  test("排队时 Claude 等超时：直接取消，之后不会突然启动", async (t) => {
    const world = new World(t);
    world.file("merge.py");
    const [a, b] = await Promise.all([world.open(), world.open()]);
    const first = call(a.client, "codex_run", world.args({ step: "占着名额 [[slow]]" }));
    await until(() => world.journal("start").length === 1);
    await assert.rejects(call(b.client, "codex_run", world.args({ step: "排队的任务" }), { timeout: 500 }), /timed out/i);
    assert.match((await call(b.client, "codex_status", {})).text, /还没轮到就取消了/);
    await first;
    await sleep(1500);
    assert.equal(world.journal("start").length, 1);
  });

  test("同一个步骤，想知道的不同：两个都跑", async (t) => {
    const world = new World(t);
    const { client } = await world.open();
    const ask = (focus: string) => call(client, "codex_run", world.args({ kind: "ask", files: [], step: "选个方案 [[slow]]", focus }));
    for (const reply of await Promise.all([ask("看运行速度"), ask("看统计是否正确")])) assert.equal(reply.isError, false, reply.text);
    assert.equal(world.journal("start").length, 2);
  });

  test("只是 Claude 等超时：Codex 继续跑，结果能取回，不重复运行", async (t) => {
    const world = new World(t);
    world.file("merge.py");
    const { client } = await world.open();
    await assert.rejects(
      call(client, "codex_run", world.args({ step: "写好合并数据的脚本 [[slow]]" }), { timeout: 700 }),
      /timed out/i,
    );
    const again = await call(client, "codex_run", world.args({ step: "写好合并数据的脚本 [[slow]]" }));
    assert.match(again.text, /同样的任务已经在跑/);
    const reply = await call(client, "codex_status", { wait: true });
    assert.match(reply.text, /结论：可以继续/);
    assert.equal(world.journal("start").length, 1);
  });

  test("codex_stop：停掉正在跑的和排队的", async (t) => {
    const world = new World(t);
    world.file("merge.py");
    const { client } = await world.open();
    const jobs = [call(client, "codex_run", world.args(HANG)), call(client, "codex_run", world.args())];
    const pid = await world.running();
    const reply = await call(client, "codex_stop", {});
    assert.match(reply.text, /已经停止/);
    assert.equal(world.alive(pid), false);
    for (const job of await Promise.all(jobs)) assert.match(job.text, /已停止/);
    assert.equal(world.journal("start").length, 1);
  });

  test("另一个窗口的 Codex：默认不动；明确要求才停，排队的也一起停，不会接着启动", async (t) => {
    const world = new World(t);
    world.file("merge.py");
    const [a, b] = await Promise.all([world.open(), world.open()]);
    const jobs = [call(a.client, "codex_run", world.args(HANG))];
    const pid = await world.running();
    jobs.push(call(a.client, "codex_run", world.args({ step: "写好另一个脚本 [[hang]]" })));
    await until(() => fs.readdirSync(path.join(world.home, "runs")).filter((name) => name.endsWith(".json")).length === 2);

    const asked = Date.now();
    const other = (await call(b.client, "codex_status", {})).text;
    assert.match(other, /另一个 Claude 窗口的 Codex 审查：正在运行/);
    assert.doesNotMatch(other, /写好合并数据的脚本/, "别的窗口在做什么不能直接给出来");
    const detail = await call(b.client, "codex_status", { run_id: world.runIds()[0] });
    assert.match(detail.text, /在另一个 Claude 窗口里运行。.*正在思考/);
    assert.match((await call(a.client, "codex_status", {})).text, /正在运行/);
    assert.ok(Date.now() - asked < 5000, "查看进度应该立即返回");
    assert.match((await call(b.client, "codex_stop", {})).text, /另一个 Claude 窗口的 Codex 审查：正在运行/);
    assert.equal(world.alive(pid), true);

    const reply = await call(b.client, "codex_stop", { other_window: true });
    assert.equal(reply.isError, false, reply.text);
    assert.equal(reply.text.match(/已经停止/g)?.length, 2, reply.text);
    assert.equal(world.alive(pid), false);
    for (const job of await Promise.all(jobs)) assert.match(job.text, /在另一个窗口被停止/);
    await sleep(1500);
    assert.equal(world.journal("start").length, 1);
  });

  test("停过一次之后，新的运行不受影响", async (t) => {
    const world = new World(t);
    world.file("merge.py");
    const [a, b] = await Promise.all([world.open(), world.open()]);
    await call(b.client, "codex_stop", { other_window: true });
    const reply = await call(a.client, "codex_run", world.args({ step: "写好合并数据的脚本 [[slow]]" }));
    assert.equal(reply.isError, false, reply.text);
  });

  test("关闭 Claude：Codex 跟着停", async (t) => {
    const world = new World(t);
    world.file("merge.py");
    const { client, transport } = await world.open();
    call(client, "codex_run", world.args(HANG)).catch(() => {});
    const pid = await world.running();
    await transport.close();
    await until(() => !world.alive(pid));
  });

  test("和 Claude 的连接突然断开：Codex 停掉，记录写明已停止", async (t) => {
    const world = new World(t);
    world.file("merge.py");
    const plugin = spawn(process.execPath, [SERVER], { env: world.env, stdio: ["pipe", "pipe", "ignore"] });
    t.after(() => plugin.kill());
    const send = (message: object) => plugin.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
    const clientInfo = { name: "test", version: "1" };
    send({ id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo } });
    send({ method: "notifications/initialized" });
    send({ id: 2, method: "tools/call", params: { name: "codex_run", arguments: world.args(HANG) } });
    const pid = await world.running();
    plugin.stdout.destroy();
    send({ id: 3, method: "tools/list" }); // 插件回复时才会发现对方已经不在

    await until(() => plugin.exitCode !== null);
    assert.equal(world.alive(pid), false);
    const next = await world.open();
    assert.match((await call(next.client, "codex_status", { run_id: world.runIds()[0] })).text, /Claude 已关闭/);
  });

  test("上次残留的 Codex 还在后台跑：先停掉它，再开始新的", async (t) => {
    const world = new World(t);
    world.file("merge.py");
    // 造一个没有插件管着的 Codex：登记为正在运行，但插件已经不在。
    const id = "run-20260101-080000000-abcdef";
    const runs = path.join(world.home, "runs");
    fs.mkdirSync(runs, { recursive: true });
    fs.writeFileSync(path.join(world.home, "active.json"), JSON.stringify({ runId: id }));
    fs.writeFileSync(path.join(runs, `${id}.last.txt`), "没有盖住密钥的原始回答");
    const record = { id, app: "Claude", kind: "ask", cwd: world.project, step: "残留的", status: "running", createdAt: "2026-01-01T00:00:00Z" };
    fs.writeFileSync(path.join(runs, `${id}.json`), JSON.stringify(record));
    const args = ["exec", "--output-last-message", path.join(runs, `${id}.last.txt`), "-"];
    const orphan = spawn(process.execPath, [world.codexScript, ...args], { env: world.env, stdio: ["pipe", "ignore", "ignore"] });
    orphan.stdin.end("[[hang]]");
    const pid = await world.running();

    const { client } = await world.open();
    const reply = await call(client, "codex_run", world.args());
    assert.equal(reply.isError, false, reply.text);
    assert.equal(world.alive(pid), false);
    assert.match((await call(client, "codex_status", { run_id: id })).text, /已停止/);
    assert.equal(fs.existsSync(path.join(runs, `${id}.last.txt`)), false);
  });

  test("插件被强行关掉：Codex 跟着停，下次能正常运行", async (t) => {
    const world = new World(t);
    world.file("merge.py");
    const { client, pid: serverPid } = await world.open();
    call(client, "codex_run", world.args(HANG)).catch(() => {});
    const pid = await world.running();
    // 只结束插件进程本身，不给它收尾的机会。
    execFileSync(path.join(process.env.SystemRoot!, "System32", "taskkill.exe"), ["/PID", String(serverPid), "/F"]);
    await until(() => !world.alive(pid));

    const next = await world.open();
    assert.match((await call(next.client, "codex_status", {})).text, /没有用过 Codex。[^]*已经结束/);
    assert.match((await call(next.client, "codex_status", { run_id: world.runIds()[0] })).text, /Claude 被强行关闭/);
    const reply = await call(next.client, "codex_run", world.args());
    assert.equal(reply.isError, false, reply.text);
  });
});

test("区分“等超时”和“用户取消”", () => {
  assert.equal(isClientTimeout("McpError: MCP error -32001: Request timed out"), true);
  assert.equal(isClientTimeout('MCP server "codex" tool "codex_run" timed out after 60s'), true);
  assert.equal(isClientTimeout("AbortError: This operation was aborted"), false);
  assert.equal(isClientTimeout("user pressed stop"), false);
  assert.equal(isClientTimeout(undefined), false);
});
