# codex-cc

Ask Codex to review a change, answer a question, or complete one step from Claude Code, Antigravity, or Claude Desktop. The local MCP server starts your installed Codex CLI on Windows. Model requests use your CLI's account and provider settings.

[中文使用说明](#怎么用) · [安装与更新](#安装与更新) · [权限与数据](#权限与数据) · [MIT](LICENSE)

| Client | Integration | How to start |
| --- | --- | --- |
| Claude Code | Plugin with a skill, commands and a local MCP server | `/codex-cc:review`, `/codex-cc:do`, `/codex-cc:status`, `/codex-cc:stop` |
| Antigravity | Plugin with the same skill and MCP server | Name Codex and describe the step |
| Claude Desktop | Local stdio MCP server | Ask Claude to use `codex_run`, `codex_status` or `codex_stop`. The Claude Code slash commands are specific to that client. |

**Requirements** — Windows, Node.js 22.18 or newer, and a signed-in Codex CLI on PATH. The [plugin folder](plugin) contains the compiled server. No npm install is needed to use it. This is an independent community project.

**Quick install for Claude Code** — In Claude Code, add the marketplace and install the plugin.

```text
/plugin marketplace add dyich/codex-cc
/plugin install codex-cc@dyich-plugins
```

For Antigravity, copy the contents of `plugin` into `%USERPROFILE%\.gemini\config\plugins\codex-cc`. For Claude Desktop, keep a copy of `plugin` in a permanent location and merge the [local server entry](#claude-desktop) below into its configuration. Restart the client when convenient. Configure each client once to avoid duplicate tools.

**Before use** — Each task can consume your Codex allowance or incur provider charges. Review and ask use the read-only command sandbox. Enabled external tools can have separate permissions. Use trusted projects and keep your own backups.

## 怎么用

可以直接用自然语言说明任务。

| 你说 | 会发生什么 |
|---|---|
| “写好后让 codex review 一下，没问题再跑” | Claude 写完 → Codex 检查 → Claude 核实并修改 → 继续运行 |
| “让 codex 审查一下，只提意见，别改” | Codex 检查 → Claude 核实后只汇报，不改文件，也不运行代码 |
| “第 3 步让 codex 做” | Codex 做第 3 步 → Claude 检查、小改 → 在这个结果上继续第 4 步 |
| “问问 codex 怎么看” | Codex 给意见，Claude 结合自己的判断回答你 |
| “改完再让 codex 看一遍” | 接着上次的检查再看一次 |
| “停掉 codex” | 停止当前窗口里正在跑和排队的 Codex |

在 Antigravity 中由它负责整理任务和核实结果。桌面聊天中请同时说明项目绝对路径和要看的文件。

不同客户端提供的入口如下。

- Claude Code 提供 `/codex-cc:review`、`/codex-cc:do`、`/codex-cc:status`、`/codex-cc:stop`。`/codex-cc:status check` 检查 Codex 能不能用，不消耗额度。
- Antigravity 使用自然语言点名 Codex，也可以从技能菜单选择 `codex`。
- Claude Desktop 通过 MCP 提供运行、查看、停止三个工具。日志中的 Claude 标签同时用于 Claude Code 和 Claude Desktop。

## 安装与更新

Windows 需要安装 Node.js 22.18 或更高版本，并在本机装好、登录 Codex CLI。若客户端找不到命令，请检查它能否通过 PATH 找到 Node.js 和 Codex。普通使用无需编译。

### Claude Code

在 Claude Code 中依次输入上面的两条命令。插件标识是 `codex-cc@dyich-plugins`。更新时在插件管理页刷新市场并更新插件，卸载时选择同一标识。通过 GitHub 市场安装后，无需保留开发用的源码目录。

### Antigravity

下载 [项目压缩包](https://github.com/dyich/codex-cc/archive/refs/heads/main.zip) 并解压。将仓库内的 `plugin` 目录复制到 `%USERPROFILE%\.gemini\config\plugins\codex-cc`。目标目录下应能直接看到 `mcp_config.json`、`server.mjs` 和 `.antigravity-plugin`。重启后可通过自然语言点名 Codex。更新时替换该目录，卸载时只移除这个插件。

### Claude Desktop

桌面版通过本机 MCP 接入。将 `plugin` 目录放在固定位置，然后在 `%APPDATA%\Claude\claude_desktop_config.json` 已有的 `mcpServers` 中加入 `codex-cc`。以下示例的两个绝对路径都要按本机安装位置替换。保留已有服务和其他配置。

```json
{
  "mcpServers": {
    "codex-cc": {
      "command": "C:/Program Files/nodejs/node.exe",
      "args": ["C:/Users/alex/AppData/Local/MCP/codex-cc/plugin/server.mjs"]
    }
  }
}
```

完全退出并重新打开 Claude Desktop 后，在本地工具列表查看 `codex-cc`。可以说“让 Codex 只审查 D:/project 下的 main.py，只提意见，不执行、不改文件”。桌面版只提供 MCP 工具，不加载 Claude Code 的斜杠命令。更新时替换程序目录，卸载时从 `mcpServers` 中删掉该条目。不要同时注册两次。

参考 [Claude Code 插件](https://code.claude.com/docs/en/plugins/install)、[Antigravity 插件](https://antigravity.google/docs/plugins/) 和 [Claude Desktop 本地 MCP](https://modelcontextprotocol.io/docs/develop/connect-local-servers)。

## 权限与数据

- **只在明确授权时委派**，只用于点名的那一步，审查默认只做一次。AI 有可能理解错你的意思，插件会再核对一遍你的原话，
  尝试拦截明确拒绝和只读要求。该校验依赖宿主传来的文字和有限的表达式，单独提到插件名也可能被识别为点名。请在宿主中核对实际工具调用、工作目录和授权范围。
- **同一运行目录只有一个执行名额**，三个客户端的其他请求排队。你自己手动打开的 Codex 不算在内。
- 审查和咨询请求只读命令沙箱。代做请求工作区可写沙箱，范围也可能包括 Codex 中配置的其他可写目录。文件清单是任务要求，插件会在事后标记扫描到的计划外修改。
- **外部工具**（如已连接的 Stata）三种情况下都可以用。需要批准时由 Codex 自带的自动审查决定，用 ChatGPT 账号登录时，
  自动审查[不占套餐额度](https://help.openai.com/en/articles/11369540-using-codex-with-your-chatgpt-plan)。
  批准后，这些工具能读写项目文件夹以外的文件，备份管不到那里。
- **模型和思考强度**用你 Codex 里的默认设置，你指定了才改。
- **失败后插件不会重新发起**，也不当作通过，会停下来告诉你原因。
- 取消任务、到达运行时限（默认 60 分钟）或正常关闭宿主连接时，插件会尝试结束进程。异常退出后可能需要在下次使用时清理残留。
- 宿主发送可识别的等待超时通知时，已开始的任务会继续，排队任务会取消。运行时限从获得名额开始计算，未收到取消通知的排队任务仍可能启动。
- 默认只返回本窗口的完整结果。其他窗口会显示项目和编号，按编号可以查阅详细记录。请仅在可信环境使用。

### 账号与隐私

- 插件通过本机标准输入输出调用 Codex CLI。实际账号、请求地址和计费方式由 CLI 配置、认证和环境决定。任务背景和相关文件内容可能发送给模型提供商，答复会返回宿主。
- 子进程过滤以 `CLAUDE`、`ANTHROPIC`、`ANTIGRAVITY`、`AGY_` 开头的变量以及 `CODEX_API_KEY`、`CODEX_ACCESS_TOKEN`。其他变量可能继承，请避免在宿主环境中放置无关凭据。
- 常见的登录、密码、密钥文件不会作为文件交给 Codex；进度、日志和回答里，常见格式的密钥会盖住。这不能覆盖所有格式。最终回答在脱敏前可能短暂写入磁盘，异常退出时可能有残留。
- 不能让 Codex 改你用户目录里的 `.claude`、`.codex`、`.gemini` 这类存放登录信息的文件夹。
- Codex 改了项目里会影响 Claude 或 Antigravity 的文件（例如 `.claude`、`CLAUDE.md`、`.agents`、`GEMINI.md`、`AGENTS.md`）时，结果里会单独标出来。
- 只读命令沙箱仍可读取其他可访问文件。

## 记录与备份

运行记录、日志和备份在 `C:\Users\你的用户名\.codex-cc`。插件在清理时保留最近 30 条记录。清理前请先确认没有任务在运行或排队，并保留需要的备份。
Codex 自己也会在 `.codex` 文件夹里留一份聊天记录，“改完再看一遍”要用到，那份不归插件管。

只有让 Codex 改文件时才备份，万一改坏了可以从这里找回原文件。审查和咨询不备份。

- Codex 做完后，只留**被改过的文件**的原件，确认没变的马上删掉。读不了、拿不准的也留着，结果里会说明。
- 只留最近 5 次；超过 7 天的，下次用 Codex 时删掉。
- 单独点名的文件，不管多大都会备份，备份不了就不让 Codex 开始。
- 点名整个文件夹时，里面的文件单个 100 MB 以内、一共 1 GB 以内的会备份。
- 其他文件单个 5 MB 以内、一共 200 MB 以内的会备份。
- 常见密钥文件会被过滤。默认跳过 `.git` 和 `node_modules` 等目录，单独点名的普通文件另行处理。

改动清单受扫描范围、权限及 50,000 个文件的上限影响。重要数据请另外备份。

## 开发与测试

在仓库根目录安装开发依赖，再检查类型、构建和测试。

| 想改什么 | 改哪里 | 之后要做什么 |
|---|---|---|
| 什么时候调用、拿到结果怎么处理 | `plugin/skills/codex/SKILL.md` | 更新插件 |
| 发给 Codex 的要求 | `src/prompt.ts` | 编译、测试、更新插件 |
| 其他功能 | `src/` | 编译、测试、更新插件 |

```powershell
npm ci
npm run typecheck
npm run build
npm test
```

改版本号时，`plugin/.claude-plugin/plugin.json` 和 `plugin/.antigravity-plugin/plugin.json` 里的 `version` 要一起改，两个必须一样。

集成测试使用 `tests/fake-codex.mjs` 和临时目录模拟 CLI，不需要模型账号。测试会启动本地子进程并检查取消、清理和备份。

## License

[MIT](LICENSE) · [Bundled third-party notices](plugin/THIRD_PARTY_NOTICES.txt)
