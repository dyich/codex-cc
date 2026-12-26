// 测试环境：每个测试有自己的文件夹、自己的假 Codex 和自己的运行名额，彼此不影响。
// 传给插件的环境变量是从零写的，PATH 里只有假 Codex，真的 Codex 找不到也调用不到。
import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { TestContext } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const ROOT = path.join(import.meta.dirname, "..");
export const SERVER = path.join(ROOT, "plugin", "server.mjs");
const REAL_CODEX = path.join(process.env.APPDATA ?? "", "npm", "node_modules", "@openai", "codex", "bin", "codex.js");

export interface JournalEntry {
  at: number;
  event: "start" | "end" | "version" | "login-status" | "help";
  pid?: number;
  args?: string[];
  cwd?: string;
  prompt?: string;
  envLeak?: string[];
}

export class World {
  readonly dir: string;
  readonly project: string;
  readonly home: string;
  /** 假 Codex 的脚本。 */
  readonly codexScript: string;
  readonly #fakeDir: string;
  readonly env: Record<string, string>;
  readonly #transports: StdioClientTransport[] = [];

  constructor(t: TestContext) {
    this.dir = fs.mkdtempSync(path.join(os.tmpdir(), "codex-cc-test-"));
    // 路径故意带空格、中文和 & 号，这些在命令行里最容易出错。
    this.project = path.join(this.dir, "我的 项目 & test");
    this.home = path.join(this.dir, "主目录 home");
    this.#fakeDir = path.join(this.dir, "fake");
    const npmDir = path.join(this.dir, "npm bin");
    const script = path.join(npmDir, "node_modules", "@openai", "codex", "bin", "codex.mjs");
    for (const dir of [this.project, this.home, this.#fakeDir, path.dirname(script)]) fs.mkdirSync(dir, { recursive: true });
    fs.copyFileSync(path.join(ROOT, "tests", "fake-codex.mjs"), script);
    // 真的 npm 入口指向 codex.js；假的放一个同名 .js，转到 .mjs，保持查找方式一致。
    fs.writeFileSync(script.replace(/\.mjs$/, ".js"), `import(${JSON.stringify("./codex.mjs")});\n`);
    fs.writeFileSync(
      path.join(npmDir, "codex.cmd"),
      '@ECHO off\r\n"%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*\r\n',
    );
    this.codexScript = script;
    this.env = {
      SystemRoot: process.env.SystemRoot ?? "C:\\Windows",
      TEMP: this.dir,
      TMP: this.dir,
      USERPROFILE: this.home,
      APPDATA: path.join(this.dir, "appdata"),
      PATH: npmDir,
      CODEX_CC_HOME: this.home,
      FAKE_CODEX_DIR: this.#fakeDir,
      CLAUDE_CODE_FAKE_TOKEN: "must-not-leak",
      ANTHROPIC_API_KEY: "must-not-leak",
      ANTIGRAVITY_FAKE_TOKEN: "must-not-leak",
      CODEX_API_KEY: "must-not-leak",
      CODEX_ACCESS_TOKEN: "must-not-leak",
    };
    assert.ok(!Object.values(this.env).some((value) => REAL_CODEX.toLowerCase().startsWith(value.toLowerCase())));
    t.after(() => this.#cleanUp());
  }

  /** 开一个“Claude 窗口”：启动插件并连上。传 "antigravity" 就是开一个 Antigravity 窗口。 */
  async open(host?: "antigravity"): Promise<{ client: Client; pid: number; transport: StdioClientTransport }> {
    const transport = new StdioClientTransport({ command: process.execPath, args: host ? [SERVER, `--host=${host}`] : [SERVER], env: this.env, stderr: "ignore" });
    const client = new Client({ name: "test", version: "1" });
    this.#transports.push(transport);
    await client.connect(transport);
    return { client, pid: transport.pid!, transport };
  }

  file(name: string, content = "x = 1\n"): string {
    const full = path.join(this.project, name);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
    return full;
  }

  /** 一份合格的调用参数，可以只改其中几项。 */
  args(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      kind: "review",
      user_request: "这步做完让 codex review 一下",
      cwd: this.project,
      goal: "合并两张表，然后做回归分析",
      step: "写好合并数据的脚本 merge.py",
      files: ["merge.py"],
      context: "两张表都用 id 作主键，id 没有缺失值",
      focus: "合并后行数会不会变多",
      ...overrides,
    };
  }

  journal(event?: JournalEntry["event"]): JournalEntry[] {
    const file = path.join(this.#fakeDir, "journal.txt");
    if (!fs.existsSync(file)) return [];
    const entries = fs.readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line) as JournalEntry);
    return event ? entries.filter((entry) => entry.event === event) : entries;
  }

  /** 假 Codex 的里层进程现在是否还在跑。 */
  alive(pid: number): boolean {
    const file = path.join(this.#fakeDir, `alive-${pid}`);
    return fs.existsSync(file) && Date.now() - fs.statSync(file).mtimeMs < 600;
  }

  /** 全部运行记录的编号，先来的在前。 */
  runIds(): string[] {
    return fs
      .readdirSync(path.join(this.home, "runs"))
      .filter((name) => name.endsWith(".json"))
      .map((name) => name.slice(0, -5))
      .sort();
  }

  /** 现存备份里的全部文件，相对各自的备份文件夹。 */
  backups(): string[] {
    const root = path.join(this.home, "backups");
    if (!fs.existsSync(root)) return [];
    return fs
      .readdirSync(root)
      .flatMap((id) => (fs.readdirSync(path.join(root, id), { recursive: true }) as string[]).map((rel) => path.join(root, id, rel)))
      .filter((file) => fs.statSync(file).isFile())
      .map((file) => path.relative(root, file).split(path.sep).slice(1).join("/"))
      .sort();
  }

  /** 等到第 n 个 Codex 真的跑起来，返回它的进程号。 */
  async running(n = 1): Promise<number> {
    await until(() => {
      const pid = this.journal("start")[n - 1]?.pid;
      return pid !== undefined && this.alive(pid);
    });
    return this.journal("start")[n - 1]!.pid!;
  }

  async #cleanUp(): Promise<void> {
    await Promise.all(this.#transports.map((transport) => transport.close().catch(() => {})));
    for (const { pid } of this.journal("start")) if (this.alive(pid!)) process.kill(pid!);
    await fsp.rm(this.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}

export async function until(condition: () => boolean, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) assert.fail("等了太久，条件一直没有满足");
    await sleep(50);
  }
}

export interface Reply {
  text: string;
  isError: boolean;
}

export async function call(client: Client, name: string, args: Record<string, unknown>, options = {}): Promise<Reply> {
  const result = await client.callTool({ name, arguments: args }, undefined, { timeout: 50_000, ...options });
  const content = result.content as { text: string }[];
  return { text: content[0]!.text, isError: result.isError === true };
}
