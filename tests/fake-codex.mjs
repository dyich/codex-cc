// 假 Codex，代替真的 codex.js。和真的一样分两层：外层 node 再启动一个“codex.exe”（这里也是 node），
// 这样才能测出“只结束外层、里层还在跑”的问题。行为由提示词里的 [[...]] 标记决定。
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const dir = process.env.FAKE_CODEX_DIR;
const args = process.argv.slice(2);
const journal = (event) => fs.appendFileSync(path.join(dir, "journal.txt"), `${JSON.stringify({ at: Date.now(), ...event })}\n`);

if (process.env.FAKE_CODEX_INNER !== "1") {
  const inner = spawn(process.execPath, [process.argv[1], ...args], {
    stdio: "inherit",
    env: { ...process.env, FAKE_CODEX_INNER: "1" },
    windowsHide: true,
  });
  inner.on("exit", (code) => process.exit(code ?? 1));
} else if (args[0] === "--version") {
  journal({ event: "version" });
  console.log("codex-cli 9.9.9-fake");
} else if (args[0] === "login") {
  journal({ event: "login-status" });
  console.log("Logged in using ChatGPT");
} else if (args.includes("--help")) {
  journal({ event: "help" });
  console.log("--json --skip-git-repo-check --output-last-message --sandbox --cd --model --config");
} else {
  runExec();
}

function runExec() {
  const prompt = fs.readFileSync(0, "utf8");
  const emit = (event) => process.stdout.write(`${JSON.stringify(event)}\n`);
  const has = (tag) => prompt.includes(`[[${tag}]]`);
  const envLeak = Object.keys(process.env).filter((key) => /^(CLAUDE|ANTHROPIC|ANTIGRAVITY|CODEX_API_KEY|CODEX_ACCESS_TOKEN)/i.test(key));
  journal({ event: "start", pid: process.pid, args, cwd: process.cwd(), prompt, envLeak });

  const session = args[1] === "resume" ? args.at(-2) : `session-${process.pid}`;
  emit({ type: "thread.started", thread_id: session });
  emit({ type: "turn.started" });

  const end = (code) => {
    journal({ event: "end", pid: process.pid });
    process.exit(code);
  };
  const finish = () => {
    if (has("limit")) {
      emit({ type: "turn.failed", error: { message: "You've hit your usage limit." } });
      return end(1);
    }
    if (has("bad-login")) {
      const body = { type: "error", status: 401, error: { type: "x", message: "Something about your key." } };
      emit({ type: "turn.failed", error: { message: JSON.stringify(body) } });
      return end(1);
    }
    if (has("crash")) {
      process.stderr.write("something broke\n");
      return end(3);
    }
    if (has("only-error-event")) {
      emit({ type: "error", message: "the real reason" });
      return end(1);
    }
    if (has("interrupted")) {
      // 中途断掉：说过话，但没有报告完成，也没写答复文件，退出码还是 0。
      emit({ type: "item.completed", item: { type: "agent_message", text: "我正在检查" } });
      return end(0);
    }
    if (has("silent")) {
      emit({ type: "turn.completed", usage: {} });
      return end(0);
    }
    if (has("write")) {
      fs.writeFileSync("planned.py", "print('new')\n");
      fs.writeFileSync("extra.txt", "not asked for\n");
      if (fs.existsSync("old.txt")) fs.unlinkSync("old.txt");
      if (fs.existsSync(".vscode")) fs.writeFileSync(".vscode/settings.json", '{ "changed": true }');
      if (has("then-crash")) return end(3);
    }
    if (has("claude-settings")) {
      fs.mkdirSync(".claude", { recursive: true });
      fs.writeFileSync(".claude/settings.json", '{ "hooks": {} }');
      fs.writeFileSync("CLAUDE.md", "changed\n");
    }
    if (has("antigravity-settings")) {
      fs.mkdirSync(".agents/rules", { recursive: true });
      for (const file of [".agents/rules/a.md", "GEMINI.md"]) fs.writeFileSync(file, "changed\n");
    }
    if (has("many")) for (let i = 0; i < 150; i++) fs.writeFileSync(`many/${i}.txt`, "new\n");
    if (has("same-look")) {
      // 改了内容，但大小和修改时间都和原来一样。
      const { atime, mtime } = fs.statSync("planned.py");
      fs.writeFileSync("planned.py", fs.readFileSync("planned.py", "utf8").split("").reverse().join(""));
      fs.utimesSync("planned.py", atime, mtime);
    }
    if (has("odd-event")) emit({ type: "item.completed", item: { type: "file_change", changes: [null] } });
    const secret = has("leaky") ? "sk-abcdefghijklmnopqrstuvwxyz123456" : "";
    if (secret) emit({ type: "item.started", item: { type: "command_execution", command: `curl -H ${secret}`, status: "in_progress" } });
    if (has("to-folder")) {
      fs.unlinkSync("old.txt");
      fs.mkdirSync("old.txt");
    }
    if (has("change-data")) fs.appendFileSync("data/big.csv", "changed\n");
    const conclusion = has("half") ? "只做完一部分" : prompt.includes("结论：做完了") ? "做完了" : "可以继续";
    const text = `结论：${conclusion}\n回答来自 ${session} ${secret}`.trim();
    emit({ type: "item.completed", item: { type: "agent_message", text } });
    emit({ type: "turn.completed", usage: { input_tokens: 100, output_tokens: 20 } });
    if (!has("nofile")) fs.writeFileSync(args[args.indexOf("--output-last-message") + 1], text);
    end(0);
  };

  if (has("hang")) {
    // 一直跑，并不断留下“还活着”的时间，测试靠它判断是否真的停了。
    setInterval(() => fs.writeFileSync(path.join(dir, `alive-${process.pid}`), String(Date.now())), 100);
    setTimeout(() => process.exit(0), 60_000);
  } else {
    setTimeout(finish, has("slow") ? 1500 : 50);
  }
}
