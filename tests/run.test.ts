// 正常使用：什么会发给 Codex、权限对不对、结果怎么回来、改动怎么列出。
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { suite, test } from "node:test";
import { call, World } from "./harness.ts";

/** 外部工具交给自动审查，突破文件权限的请求一律拒绝。 */
function assertApprovals(args: string[]): void {
  assert.ok(args.includes('approvals_reviewer="auto_review"'));
  const policy = args.find((arg) => arg.startsWith("approval_policy="))!;
  assert.match(policy, /mcp_elicitations=true/);
  for (const name of ["sandbox_approval", "request_permissions"]) assert.ok(policy.includes(`${name}=false`), name);
}

suite("正常使用", { concurrency: 4 }, () => {
  test("启动和列出工具时不碰 Codex", async (t) => {
    const world = new World(t);
    const { client } = await world.open();
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((tool) => tool.name).sort(), ["codex_run", "codex_status", "codex_stop"]);
    assert.equal(world.journal().length, 0);
  });

  test("审查：内容完整送到，只读，结果返回", async (t) => {
    const world = new World(t);
    const file = world.file("merge.py");
    const { client } = await world.open();
    const reply = await call(client, "codex_run", world.args());

    assert.equal(reply.isError, false, reply.text);
    assert.match(reply.text, /结论：可以继续/);
    assert.match(reply.text, /继续原任务的下一步/);
    assert.match(reply.text, /只要求审查.*不改文件，也不运行代码/);

    const [start] = world.journal("start");
    const { args, prompt, cwd, envLeak } = start!;
    assert.equal(args![args!.indexOf("--sandbox") + 1], "read-only");
    assert.equal(cwd, world.project);
    assert.equal(args![args!.indexOf("-C") + 1], world.project);
    assertApprovals(args!);
    for (const part of ["合并两张表，然后做回归分析", "写好合并数据的脚本", file, "id 没有缺失值", "行数会不会变多"]) {
      assert.ok(prompt!.includes(part), `提示词里缺少：${part}`);
    }
    assert.deepEqual(envLeak, [], "Claude 的环境变量不能传给 Codex");
    assert.ok(!args!.includes("-m") && !args!.some((arg) => arg.startsWith("model_reasoning_effort")), "默认不指定模型和强度");
    assert.ok(fs.readFileSync(file, "utf8") === "x = 1\n");
  });

  test("让 Codex 做：只能写项目文件夹，改动和备份都列出来", async (t) => {
    const world = new World(t);
    world.file("planned.py", "print('old')\n");
    world.file("old.txt", "keep me\n");
    world.file("data/untouched.csv");
    const { client } = await world.open();
    const reply = await call(
      client,
      "codex_run",
      world.args({ kind: "do", user_request: "这个让 codex 做", step: "改写 planned.py [[write]]", files: ["planned.py"] }),
    );

    assert.equal(reply.isError, false, reply.text);
    const { args } = world.journal("start")[0]!;
    assert.equal(args![args!.indexOf("--sandbox") + 1], "workspace-write");
    assertApprovals(args!);
    assert.match(reply.text, /- 修改 planned\.py\n/);
    assert.match(reply.text, /- 新增 extra\.txt（计划外）/);
    assert.match(reply.text, /- 删除 old\.txt（计划外）/);
    assert.doesNotMatch(reply.text, /untouched/);

    const backup = reply.text.match(/改动前的备份：(.+)/)![1]!;
    assert.equal(fs.readFileSync(path.join(backup, "planned.py"), "utf8"), "print('old')\n");
    assert.equal(fs.readFileSync(path.join(backup, "old.txt"), "utf8"), "keep me\n");
    // 没被改过的文件不留备份，空文件夹也不留。
    assert.deepEqual(world.backups(), ["old.txt", "planned.py"]);
    assert.equal(fs.existsSync(path.join(backup, "data")), false);
  });

  test("内容改了，但大小和修改时间都没变：照样发现，原件还在", async (t) => {
    const world = new World(t);
    world.file("planned.py", "ABCDEF");
    // 时间取整，假 Codex 才能把修改时间原样改回去。
    fs.utimesSync(path.join(world.project, "planned.py"), 1_700_000_000, 1_700_000_000);
    const { client } = await world.open();
    const args = world.args({ kind: "do", user_request: "让 codex 做", step: "改写 [[same-look]]", files: ["planned.py"] });
    const reply = await call(client, "codex_run", args);
    assert.equal(fs.readFileSync(path.join(world.project, "planned.py"), "utf8"), "FEDCBA");
    assert.match(reply.text, /- 修改 planned\.py\n/);
    const backup = reply.text.match(/改动前的备份：(.+)/)![1]!;
    assert.equal(fs.readFileSync(path.join(backup, "planned.py"), "utf8"), "ABCDEF");
  });

  test("原文件被换成同名文件夹：算作删除，原件还在", async (t) => {
    const world = new World(t);
    world.file("old.txt", "keep me\n");
    const { client } = await world.open();
    const args = world.args({ kind: "do", user_request: "让 codex 做", step: "改写 [[to-folder]]", files: ["planned.py"] });
    const reply = await call(client, "codex_run", args);
    assert.match(reply.text, /- 删除 old\.txt（计划外）/);
    assert.deepEqual(world.backups(), ["old.txt"]);
  });

  test("点名文件夹里的大文件也备份；没点名的不备份，会标出来", async (t) => {
    const world = new World(t);
    const big = "x".repeat(6 * 1024 * 1024);
    world.file("data/big.csv", big);
    const { client } = await world.open();
    const run = (step: string, files: string[]) => call(client, "codex_run", world.args({ kind: "do", user_request: "让 codex 做", step, files }));
    const named = await run("改数据 [[change-data]]", ["data"]);
    assert.match(named.text, /- 修改 data\\big\.csv\n/);
    const backup = named.text.match(/改动前的备份：(.+)/)![1]!;
    assert.equal(fs.statSync(path.join(backup, "data", "big.csv")).size, big.length);
    const other = await run("再改一次 [[change-data]]", ["planned.py"]);
    assert.match(other.text, /- 修改 data\\big\.csv（计划外，没有备份）/);
  });

  test("Codex 说只做完一部分：标题不写完成，提醒先告诉用户", async (t) => {
    const world = new World(t);
    const { client } = await world.open();
    const run = (step: string) => call(client, "codex_run", world.args({ kind: "do", user_request: "让 codex 做", step, files: ["planned.py"] }));
    const half = await run("改写 [[half]]");
    assert.match(half.text, /^\[Codex 代做没有全部做完/);
    assert.match(half.text, /先告诉用户卡在哪里/);
    assert.match((await run("再改一次")).text, /^\[Codex 代做完成/);
  });

  test("备份只留最近 5 次，超过 7 天的也删掉", async (t) => {
    const world = new World(t);
    const id = (daysAgo: number, n: number): string => {
      const day = new Date(Date.now() - daysAgo * 86_400_000);
      const date = `${day.getFullYear()}${String(day.getMonth() + 1).padStart(2, "0")}${String(day.getDate()).padStart(2, "0")}`;
      return `run-${date}-00000000${n}-abcdef`;
    };
    const make = (name: string): void => {
      fs.mkdirSync(path.join(world.home, "backups", name), { recursive: true });
      fs.writeFileSync(path.join(world.home, "backups", name, "a.txt"), "x");
    };
    const left = (): string[] => fs.readdirSync(path.join(world.home, "backups")).sort();
    const { client } = await world.open();
    make(id(9, 1));
    make(id(2, 1));
    make("我自己放的");
    await call(client, "codex_run", world.args({ kind: "ask", files: [], step: "随便问问" }));
    assert.deepEqual(left(), [id(2, 1), "我自己放的"]);
    for (let n = 2; n <= 7; n++) make(id(2, n));
    await call(client, "codex_run", world.args({ kind: "ask", files: [], step: "再问一次" }));
    assert.deepEqual(left(), [3, 4, 5, 6, 7].map((n) => id(2, n)).concat("我自己放的"));
  });

  test("进度、日志和回答里的密钥会盖住", async (t) => {
    const world = new World(t);
    world.file("merge.py");
    const { client } = await world.open();
    const reply = await call(client, "codex_run", world.args({ step: "写好合并数据的脚本 [[leaky]] [[odd-event]]" }));
    assert.equal(reply.isError, false, reply.text);
    assert.match(reply.text, /已隐藏/);
    const runs = path.join(world.home, "runs");
    const saved = fs.readdirSync(runs).map((name) => fs.readFileSync(path.join(runs, name), "utf8")).join("\n");
    assert.match(saved, /运行命令：curl -H \[已隐藏\]/);
    assert.doesNotMatch(reply.text + saved, /sk-abcdef/);
  });

  test("点名的文件：大小写写得不同、在跳过的文件夹里，都有备份，不算计划外", async (t) => {
    const world = new World(t);
    world.file("Planned.py", "print('old')\n");
    world.file(".vscode/settings.json", "{}");
    const { client } = await world.open();
    const reply = await call(
      client,
      "codex_run",
      world.args({ kind: "do", user_request: "让 codex 做", step: "改写 [[write]]", files: ["planned.PY", ".vscode/Settings.json"] }),
    );
    assert.match(reply.text, /- 修改 Planned\.py\n/);
    assert.match(reply.text, /- 修改 \.vscode\\Settings\.json\n/i);
    const backup = reply.text.match(/改动前的备份：(.+)/)![1]!;
    assert.equal(fs.readFileSync(path.join(backup, "Planned.py"), "utf8"), "print('old')\n");
    assert.equal(fs.readFileSync(path.join(backup, ".vscode", "settings.json"), "utf8"), "{}");
  });

  test("点名整个文件夹：里面的改动都列出来，有备份，不算计划外", async (t) => {
    const world = new World(t);
    world.file(".vscode/settings.json", "{}");
    const { client } = await world.open();
    const reply = await call(
      client,
      "codex_run",
      world.args({ kind: "do", user_request: "让 codex 做", step: "改写 [[write]]", files: [".vscode"] }),
    );
    assert.match(reply.text, /- 修改 \.vscode\\settings\.json\n/);
    assert.match(reply.text, /- 新增 planned\.py（计划外）/);
    const backup = reply.text.match(/改动前的备份：(.+)/)![1]!;
    assert.equal(fs.readFileSync(path.join(backup, ".vscode", "settings.json"), "utf8"), "{}");
  });

  test("Codex 动了 Claude 的设置：单独标出来，原文件有备份", async (t) => {
    const world = new World(t);
    world.file("CLAUDE.md", "mine\n");
    world.file("old.txt");
    const { client } = await world.open();
    const reply = await call(
      client,
      "codex_run",
      world.args({ kind: "do", user_request: "让 codex 做", step: "改写 [[write]] [[claude-settings]]", files: ["planned.py"] }),
    );
    // 排在最前面，改动再多也看得到。
    assert.match(reply.text, /文件变化：\n- .*Claude 的设置.*\n- .*Claude 的设置.*\n- 删除 old\.txt/);
    assert.match(reply.text, /- 新增 \.claude\\settings\.json（Claude 的设置，计划外）/);
    assert.match(reply.text, /- 修改 CLAUDE\.md（Claude 的设置，计划外）/);
    const backup = reply.text.match(/改动前的备份：(.+)/)![1]!;
    assert.equal(fs.readFileSync(path.join(backup, "CLAUDE.md"), "utf8"), "mine\n");

    // 直接在 .claude 文件夹里做事，也要标。
    const inside = path.join(world.project, ".claude");
    const direct = await call(client, "codex_run", world.args({ kind: "do", cwd: inside, step: "改写 [[write]]", files: ["planned.py"] }));
    assert.match(direct.text, /- 新增 planned\.py（Claude 的设置）/);
  });

  test("改动太多时只列一部分；原文件都没动时不留备份", async (t) => {
    const world = new World(t);
    world.file("many/first.txt");
    const { client } = await world.open();
    const run = (step: string) => call(client, "codex_run", world.args({ kind: "do", user_request: "让 codex 做", step, files: ["many"] }));
    const many = await run("写很多文件 [[many]]");
    assert.equal(many.text.match(/- 新增 many/g)!.length, 100);
    assert.match(many.text, /还有 50 个没有列出/);

    const none = await run("什么都不改");
    assert.match(none.text, /文件变化：无/);
    assert.doesNotMatch(many.text + none.text, /改动前的备份/);
    assert.deepEqual(fs.readdirSync(path.join(world.home, "backups")), []);
  });

  test("让 Codex 做但中途失败：已经改掉的文件照样列出来", async (t) => {
    const world = new World(t);
    world.file("planned.py", "print('old')\n");
    const { client } = await world.open();
    const reply = await call(
      client,
      "codex_run",
      world.args({ kind: "do", user_request: "让 codex 做", step: "改写 [[write]] [[then-crash]]", files: ["planned.py"] }),
    );
    assert.equal(reply.isError, true);
    assert.match(reply.text, /- 修改 planned\.py\n/);
    assert.match(reply.text, /改动前的备份/);
  });

  test("咨询：可以不带文件，背景可以写“无”，简短的说明也行", async (t) => {
    const world = new World(t);
    const { client } = await world.open();
    const reply = await call(client, "codex_run", {
      kind: "ask",
      user_request: "问问 codex 怎么看",
      cwd: world.project,
      goal: "修复登录",
      step: "选个方案",
      files: [],
      context: "无",
      focus: "哪个好",
    });
    assert.equal(reply.isError, false, reply.text);
    const { args } = world.journal("start")[0]!;
    assert.equal(args![args!.indexOf("--sandbox") + 1], "read-only");
  });

  test("再看一遍：接着上次的会话，仍然只读", async (t) => {
    const world = new World(t);
    world.file("merge.py");
    const { client } = await world.open();
    await call(client, "codex_run", world.args());
    const first = world.journal("start")[0]!;
    const reply = await call(client, "codex_run", world.args({ user_request: "改完再让它看一遍", resume: "last" }));

    assert.equal(reply.isError, false, reply.text);
    const { args } = world.journal("start")[1]!;
    assert.deepEqual(args!.slice(0, 2), ["exec", "resume"]);
    assert.equal(args!.at(-2), `session-${first.pid}`);
    assert.ok(args!.includes('sandbox_mode="read-only"'));
    assertApprovals(args!);
  });

  test("用户指定模型和强度时才传给 Codex", async (t) => {
    const world = new World(t);
    world.file("merge.py");
    const { client } = await world.open();
    await call(client, "codex_run", world.args({ model: "gpt-x", effort: "low" }));
    const { args } = world.journal("start")[0]!;
    assert.equal(args![args!.indexOf("-m") + 1], "gpt-x");
    assert.ok(args!.includes('model_reasoning_effort="low"'));
  });

  test("最终答复文件没写出来时，用输出里的答复", async (t) => {
    const world = new World(t);
    world.file("merge.py");
    const { client } = await world.open();
    const reply = await call(client, "codex_run", world.args({ step: "写好合并数据的脚本 [[nofile]]" }));
    assert.equal(reply.isError, false, reply.text);
    assert.match(reply.text, /结论：可以继续/);
  });

  test("检查安装：只运行本地命令，不启动任务", async (t) => {
    const world = new World(t);
    const { client } = await world.open();
    const reply = await call(client, "codex_status", { check: true });
    assert.match(reply.text, /9\.9\.9-fake/);
    assert.match(reply.text, /已登录（ChatGPT 账号）/);
    assert.match(reply.text, /都支持/);
    assert.equal(world.journal("start").length, 0);
  });
});

suite("不该调用时不调用", { concurrency: 4 }, () => {
  const cases: [name: string, overrides: Record<string, unknown>, reason: RegExp][] = [
    ["用户没提 Codex", { user_request: "帮我把数据合并一下" }, /没有提到 Codex/],
    ["用户说别用 Codex", { user_request: "别调用 Codex，我只想讨论插件本身" }, /不要用 Codex/],
    ["用户说不用 Codex 了，哪怕是续跑", { user_request: "不用codex了", resume: "last" }, /不要用 Codex/],
    ["文件名是空的", { kind: "do", files: [" "] }, /files/],
    ["文件不存在", { files: ["nope.py"] }, /文件不存在/],
    ["没写文件", { files: [] }, /files 不能为空/],
    ["密码文件", { files: ["merge.py", ".env"] }, /密码或密钥/],
    ["说明里有密钥", { context: "接口密钥是 sk-abcdefghijklmnopqrstuvwxyz" }, /像密钥的内容/],
    ["说明里有带密码的连接地址", { context: "数据库是 mysql://root:123456@127.0.0.1/db" }, /像密钥的内容/],
    ["改项目外的文件", { kind: "do", files: ["../other.py"] }, /不在项目文件夹里/],
    ["改整个盘", { kind: "do", cwd: "C:\\", files: ["a.py"] }, /不能让 Codex 改/],
    ["不带盘符的路径", { cwd: "\\Windows" }, /不是绝对路径/],
    ["项目文件夹不对", { cwd: "relative/path" }, /不是绝对路径/],
    ["没有可以接着做的", { resume: "last" }, /找不到可以接着做的运行/],
  ];
  for (const [name, overrides, reason] of cases) {
    test(name, async (t) => {
      const world = new World(t);
      world.file("merge.py");
      world.file(".env");
      const { client } = await world.open();
      const reply = await call(client, "codex_run", world.args(overrides));
      assert.equal(reply.isError, true);
      assert.match(reply.text, reason);
      assert.equal(world.journal().length, 0);
    });
  }

  test("说法里带“别”“不”字，但其实是点名：照常调用", async (t) => {
    const world = new World(t);
    world.file("merge.py");
    const { client } = await world.open();
    for (const user_request of ["别忘了让 codex 看看", "分别用 codex 和你自己检查", "不要用 codex 改，让 codex 只看"]) {
      const reply = await call(client, "codex_run", world.args({ user_request }));
      assert.equal(reply.isError, false, `${user_request}：${reply.text}`);
    }
  });

  test("上次只能看，这次要改文件：必须再次点名 Codex", async (t) => {
    const world = new World(t);
    world.file("merge.py");
    const { client } = await world.open();
    await call(client, "codex_run", world.args());
    const args = { kind: "do", resume: "last", step: "按审查意见改" };
    const refused = await call(client, "codex_run", world.args({ ...args, user_request: "接着弄吧" }));
    assert.match(refused.text, /需要用户点名/);
    assert.equal(world.journal("start").length, 1);
    const allowed = await call(client, "codex_run", world.args({ ...args, user_request: "让 codex 直接改好" }));
    assert.equal(allowed.isError, false, allowed.text);
  });

  test("让 Codex 改存放登录信息的文件夹：不管直接指、指子文件夹还是走链接，都拒绝", async (t) => {
    const world = new World(t);
    const sealed = path.join(world.home, ".codex");
    const link = path.join(world.dir, "link");
    fs.mkdirSync(path.join(sealed, "sub"), { recursive: true });
    fs.symlinkSync(sealed, link, "junction");
    const { client } = await world.open();
    for (const cwd of [sealed, path.join(sealed, "sub"), link, world.home, world.dir]) {
      const reply = await call(client, "codex_run", world.args({ kind: "do", cwd, files: ["config.toml"] }));
      assert.match(reply.text, /不能让 Codex 改/, cwd);
    }
    assert.equal(world.journal().length, 0);
  });

  test("登录信息所在的文件夹本身是链接，或项目里的链接指向外面：也拒绝", async (t) => {
    const world = new World(t);
    const real = path.join(world.dir, "real-codex");
    const outside = path.join(world.dir, "outside");
    for (const dir of [real, outside]) fs.mkdirSync(dir);
    fs.symlinkSync(real, path.join(world.home, ".codex"), "junction");
    fs.symlinkSync(outside, path.join(world.project, "linked"), "junction");
    const { client } = await world.open();
    const first = await call(client, "codex_run", world.args({ kind: "do", cwd: real, files: ["config.toml"] }));
    assert.match(first.text, /不能让 Codex 改/);
    const second = await call(client, "codex_run", world.args({ kind: "do", files: ["linked/new.txt"] }));
    assert.match(second.text, /通过链接指向了外面/);
    assert.equal(world.journal().length, 0);
  });

  test("Claude 和其他登录文件：审查时也不交给 Codex", async (t) => {
    const world = new World(t);
    const files = [".claude/.credentials.json", ".claude.json", ".codex/auth.json", ".ssh/config", "_netrc", "my.ppk"];
    for (const name of files) {
      fs.mkdirSync(path.dirname(path.join(world.home, name)), { recursive: true });
      fs.writeFileSync(path.join(world.home, name), "x");
    }
    const { client } = await world.open();
    for (const name of files) {
      const reply = await call(client, "codex_run", world.args({ files: [path.join(world.home, name)] }));
      assert.match(reply.text, /登录信息、密码或密钥文件/, name);
    }
    const folder = await call(client, "codex_run", world.args({ kind: "ask", cwd: path.join(world.home, ".ssh"), files: [] }));
    assert.match(folder.text, /存放的是登录信息/);
    assert.equal(world.journal().length, 0);
  });

  test("模型名不能以 - 开头", async (t) => {
    const world = new World(t);
    world.file("merge.py");
    const { client } = await world.open();
    assert.equal((await call(client, "codex_run", world.args({ model: "--full-auto" }))).isError, true);
    assert.equal(world.journal().length, 0);
  });

  test("缺少背景说明时发不出去", async (t) => {
    const world = new World(t);
    world.file("merge.py");
    const { client } = await world.open();
    const { context: _, ...incomplete } = world.args();
    const reply = await call(client, "codex_run", incomplete);
    assert.equal(reply.isError, true);
    assert.equal(world.journal().length, 0);
  });
});

suite("Codex 没做成", { concurrency: 4 }, () => {
  const cases: [name: string, tag: string, reason: RegExp][] = [
    ["额度用完", "limit", /额度用完或被限流/],
    ["登录失效，只有状态码能看出来", "bad-login", /需要重新登录/],
    ["异常退出", "crash", /something broke/],
    ["只发了一条报错就退出", "only-error-event", /the real reason/],
    ["没有答复", "silent", /没有给出答复/],
    ["中途断掉，只有半截话", "interrupted", /中途停下了，没有做完/],
  ];
  for (const [name, tag, reason] of cases) {
    test(`${name}：说明原因，不重试，不当作通过`, async (t) => {
      const world = new World(t);
      world.file("merge.py");
      const { client } = await world.open();
      const reply = await call(client, "codex_run", world.args({ step: `写好合并数据的脚本 [[${tag}]]` }));
      assert.equal(reply.isError, true);
      assert.match(reply.text, reason);
      assert.match(reply.text, /不要当作已经通过/);
      assert.equal(world.journal("start").length, 1);
    });
  }
});
