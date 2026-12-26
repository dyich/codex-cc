// 在 Antigravity 里用：说法对不对、和 Claude 会不会同时跑、登录和设置有没有保护好、清单写得对不对。
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { suite, test } from "node:test";
import { call, World } from "./harness.ts";

const DO = { kind: "do", user_request: "这个让 codex 做" };

suite("Antigravity", { concurrency: 4 }, () => {
  test("审查：告诉 Codex 是 Antigravity 做的，令牌不传过去", async (t) => {
    const world = new World(t);
    world.file("merge.py");
    const { client } = await world.open("antigravity");
    const reply = await call(client, "codex_run", world.args());
    assert.equal(reply.isError, false, reply.text);
    const { prompt, envLeak } = world.journal("start")[0]!;
    assert.match(prompt!, /另一个 AI（Antigravity）做完/);
    assert.doesNotMatch(prompt!, /Claude/);
    assert.deepEqual(envLeak, []);
  });

  test("和 Claude 同时用：仍然只有一个 Codex 在跑，能看到是谁在用", async (t) => {
    const world = new World(t);
    world.file("merge.py");
    const [claude, antigravity] = await Promise.all([world.open(), world.open("antigravity")]);
    const first = call(antigravity.client, "codex_run", world.args({ step: "第一个脚本 [[hang]]" }));
    const pid = await world.running();
    const second = call(claude.client, "codex_run", world.args({ step: "第二个脚本" }));
    const other = await world.open();
    assert.match((await call(other.client, "codex_status", {})).text, /另一个 Antigravity 窗口的 Codex 审查：正在运行/);
    assert.equal(world.journal("start").length, 1);

    await call(antigravity.client, "codex_stop", {});
    assert.equal(world.alive(pid), false);
    assert.match((await first).text, /已停止/);
    assert.equal((await second).isError, false);
  });

  test("结果不串：Claude 默认看不到 Antigravity 的回答，“接着上次”也不会接到它的", async (t) => {
    const world = new World(t);
    world.file("merge.py");
    const [claude, antigravity] = await Promise.all([world.open(), world.open("antigravity")]);
    await call(antigravity.client, "codex_run", world.args({ step: "还没公开的研究" }));
    const status = (await call(claude.client, "codex_status", {})).text;
    assert.match(status, /另一个 Antigravity 窗口的 Codex 审查：已经结束/);
    assert.doesNotMatch(status, /还没公开的研究|结论/);
    const resumed = await call(claude.client, "codex_run", world.args({ user_request: "让 codex 接着看", resume: "last" }));
    assert.match(resumed.text, /找不到可以接着做的运行/);
    // 用户明确要看那一次时，填编号就能看到。
    assert.match((await call(claude.client, "codex_status", { run_id: world.runIds()[0] })).text, /结论：可以继续/);
  });

  test("Antigravity 的登录信息：不交给 Codex，也不让改；它默认的项目文件夹照常能用", async (t) => {
    const world = new World(t);
    const gemini = path.join(world.home, ".gemini");
    const project = path.join(gemini, "antigravity", "scratch", "demo");
    fs.mkdirSync(project, { recursive: true });
    fs.writeFileSync(path.join(gemini, "oauth_creds.json"), "x");
    const { client } = await world.open("antigravity");
    const secret = await call(client, "codex_run", world.args({ files: [path.join(gemini, "oauth_creds.json")] }));
    assert.match(secret.text, /登录信息、密码或密钥文件/);
    for (const cwd of [gemini, path.join(gemini, "antigravity"), path.join(gemini, "antigravity", "scratch")]) {
      assert.match((await call(client, "codex_run", world.args({ ...DO, cwd, files: ["a.txt"] }))).text, /不能让 Codex 改/, cwd);
    }
    assert.equal(world.journal().length, 0);
    const allowed = await call(client, "codex_run", world.args({ ...DO, cwd: project, files: ["a.txt"] }));
    assert.equal(allowed.isError, false, allowed.text);
  });

  test("Codex 动了 Antigravity 的设置：单独标出来", async (t) => {
    const world = new World(t);
    const { client } = await world.open("antigravity");
    const step = "改写 [[antigravity-settings]]";
    const reply = await call(client, "codex_run", world.args({ ...DO, step, files: ["planned.py"] }));
    assert.match(reply.text, /- 新增 \.agents\\rules\\a\.md（Antigravity 的设置，计划外）/);
    assert.match(reply.text, /- 新增 GEMINI\.md（Antigravity 的设置，计划外）/);
  });
});

test("两份清单：名字和版本一致，启动的是同一个程序，等待时间够长", () => {
  const plugin = path.join(import.meta.dirname, "..", "plugin");
  const read = (file: string) => JSON.parse(fs.readFileSync(path.join(plugin, file), "utf8"));
  const [claude, antigravity] = [read(".claude-plugin/plugin.json"), read(".antigravity-plugin/plugin.json")];
  assert.deepEqual([antigravity.name, antigravity.version], [claude.name, claude.version]);
  const { args, timeoutSeconds } = read("mcp_config.json").mcpServers.codex;
  assert.deepEqual(args, ["${PLUGIN_ROOT}/server.mjs", "--host=antigravity"]);
  assert.ok(timeoutSeconds > 240 * 60, "要比最长的运行时间还长");
});
