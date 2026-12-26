# codex-cc

Use Codex from **Claude Code, Antigravity, or Claude Desktop** on Windows. Ask it to review a change, answer a question, or handle one step of a larger task. A local [MCP](https://modelcontextprotocol.io/) server runs your installed Codex CLI and returns the result to your chat.

> Have Codex review `merge.py` for duplicate rows after the join. Report the findings only. Do not edit files or run the script.

[Installation](#installation) · [Usage](#usage) · [Permissions and privacy](#permissions-and-privacy) · [Backups](#backups) · [Development](#development)

## Installation

You need Windows, Node.js 22.18 or later, and a signed-in Codex CLI. Make sure your client can find `node` and `codex` on `PATH`. The [plugin directory](plugin) includes the compiled server. No build is required.

| Client | Install method | What you get |
| --- | --- | --- |
| [Claude Code](#claude-code) | GitHub plugin marketplace | A skill, four slash commands, and MCP tools |
| [Antigravity](#antigravity) | Local plugin directory | The Codex skill and MCP tools |
| [Claude Desktop](#claude-desktop) | Local MCP configuration | Three MCP tools for chat |

Register the server once per client to avoid duplicate tools.

### Claude Code

Run these commands in Claude Code, one at a time.

```text
/plugin marketplace add dyich/codex-cc
/plugin install codex-cc@dyich-plugins
```

Restart Claude Code, then run `/codex-cc:status check` to check the CLI version, sign-in status, and supported flags without starting a model task.

To update, refresh the marketplace and update `codex-cc@dyich-plugins` in the [plugin manager](https://code.claude.com/docs/en/plugins/install). Select the same entry to uninstall. A marketplace installation works independently of your development checkout.

### Antigravity

1. [Download the repository ZIP](https://github.com/dyich/codex-cc/archive/refs/heads/main.zip) and extract it.
2. Copy the **contents** of `plugin` to `%USERPROFILE%\.gemini\config\plugins\codex-cc`. Include hidden files and directories.
3. Check that `server.mjs`, `mcp_config.json`, and `.antigravity-plugin` sit directly inside `codex-cc`.
4. Restart Antigravity. Mention Codex in your request or select the `codex` skill.

To update, replace the installed plugin files with a fresh copy. To uninstall, remove only the `codex-cc` plugin through [Antigravity's plugin manager](https://antigravity.google/docs/plugins/) or remove its directory.

### Claude Desktop

1. Extract the [repository ZIP](https://github.com/dyich/codex-cc/archive/refs/heads/main.zip) and keep the `plugin` directory in a permanent location.
2. Open `%APPDATA%\Claude\claude_desktop_config.json`. Add the `codex-cc` entry inside the existing `mcpServers` object. Keep your other servers and settings.
3. Replace both example paths below with the absolute paths to your Node.js executable and installed `server.mjs`.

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

Fully quit and reopen Claude Desktop. Look for `codex-cc` in the local tools list. In chat, include the absolute project path and the files you want Codex to inspect.

> Ask Codex to review `main.py` in `D:/project`. Report any errors without editing files or running the program.

To update, replace the plugin files at the same location. To uninstall, remove the `codex-cc` entry from `mcpServers` and restart Claude Desktop. See the [local MCP setup guide](https://modelcontextprotocol.io/docs/develop/connect-local-servers) for troubleshooting.

## Usage

Name Codex, describe the step, and say whether edits or execution are allowed. Your assistant sends Codex a task brief and checks the result. Codex can open files itself. It does not automatically receive the full chat history.

| Example request | Expected behavior |
| --- | --- |
| “After you write the import script, have Codex review it before you run it.” | The host checks the findings before proceeding. |
| “Have Codex review the changes. Findings only, no edits or execution.” | The host reports the findings and stops. |
| “Let Codex handle step 3. Only edit `merge.py`.” | Codex works on that step. The host checks the changes before continuing. |
| “Ask Codex whether this join could duplicate records.” | Codex gives an opinion for the host to evaluate. |
| “Have Codex check the fix again.” | The host can resume the previous Codex session for a follow-up review. |
| “Stop Codex.” | The host requests cancellation of running and queued tasks in the current window. |

The bundled prompts ask Codex to reply in Chinese. You can ask the host assistant to summarize the findings in English.

### Commands and tools

| Action | Claude Code command | MCP tool |
| --- | --- | --- |
| Review changes | `/codex-cc:review` | `codex_run` with `kind: "review"` |
| Delegate a step | `/codex-cc:do` | `codex_run` with `kind: "do"` |
| Ask a question | Ask in plain language | `codex_run` with `kind: "ask"` |
| Check progress or retrieve a result | `/codex-cc:status` | `codex_status` |
| Check the local installation | `/codex-cc:status check` | `codex_status` with `check: true` |
| Stop tasks in this window | `/codex-cc:stop` | `codex_stop` |

The slash commands are specific to Claude Code. Run records label both Claude Code and Claude Desktop as `Claude`.

### Queues, timeouts, and cancellation

- Clients sharing a run directory execute one plugin task at a time. Other requests wait in a queue. Codex sessions you start manually run independently.
- The default time limit is 60 minutes. Set `timeout_minutes` to a value from 1 to 240 to override it. The timer starts when the task gets the execution slot.
- If the client sends a recognized wait-timeout notification, a queued task is canceled and an active task continues. Without a cancellation notification, a queued task can still start later.
- If the client loses a reply, use `codex_status` before submitting the task again. The plugin does not automatically retry failed tasks. A failed or interrupted task may have changed files.
- On cancellation, a run timeout, or a normal client disconnect, the plugin tries to stop the process tree. After an abrupt exit, it may need to clean up a leftover process on the next use. To stop tasks across all connected windows, set `other_window: true` on `codex_stop`.

## Permissions and privacy

**Check the requested action and project directory before approving a call.** The skill asks the host to delegate only when you explicitly name Codex. The server checks the wording supplied by the host for common refusals and read-only requests. This check can miss ambiguous instructions or mistake a mention of the plugin name for permission.

| Mode | Requested command sandbox | File handling |
| --- | --- | --- |
| `review` and `ask` | `read-only` | Codex can read accessible files, including files outside the project. The plugin takes no backup. |
| `do` | `workspace-write` | Codex can write in the project and any additional writable roots configured in Codex. The plugin backs up eligible project files first. |

The file list tells Codex what it may change. It does not enforce a separate write restriction for each file. After a `do` run, the plugin flags detected changes outside the plan and highlights changes to assistant settings such as `.claude`, `CLAUDE.md`, `.mcp.json`, `.agents`, `GEMINI.md`, and `AGENTS.md`.

**External tools have their own permissions.** Tools connected to Codex, such as Stata, may be available in all three modes. The plugin routes eligible approval requests to Codex auto-review. External tools may read or write outside the project, beyond the plugin's backup coverage.

### Account and data handling

- The server communicates with the local CLI over standard input and output. Your CLI configuration, credentials, and environment determine the provider, endpoint, and billing. Tasks can consume your Codex allowance or incur provider charges. See [Codex usage and auto-review](https://help.openai.com/en/articles/11369540-using-codex-with-your-chatgpt-plan).
- Codex uses its configured model and reasoning effort unless the host passes overrides. Task context and file contents may reach the model provider. The answer returns to the host.
- The server removes environment variables starting with `CLAUDE`, `ANTHROPIC`, `ANTIGRAVITY`, or `AGY_`, plus `CODEX_API_KEY` and `CODEX_ACCESS_TOKEN`. Other variables may pass through. Keep unrelated credentials out of the host environment.
- The plugin rejects common credential filenames and blocks protected account directories such as `%USERPROFILE%\.codex` as editing targets. It masks recognizable secrets in progress messages, logs, and replies. These checks cannot catch every secret. The CLI may briefly write a raw reply to disk before redaction, and a crash can leave it behind.

## Run history

The default location for run records, logs, and backups is `%USERPROFILE%\.codex-cc`. Cleanup keeps the latest 30 run records. Codex maintains its own session history separately, which allows follow-up reviews.

By default, status shows full results for the current window. Other windows can see project paths and run IDs. Anyone with access to the shared records can request a detailed result by ID. Use the plugin in trusted environments.

Before clearing the run directory, check that no jobs are running or queued and save any backups you need.

## Backups

Before a `do` run, the plugin copies eligible files to `%USERPROFILE%\.codex-cc\backups\<run-id>`. The change report includes the backup path when originals are available.

| File selection | Per-file limit | Total limit |
| --- | --- | --- |
| Individually named existing files | No size limit | No size limit |
| Files inside a named folder | 100 MiB | 1 GiB |
| Other project files | 5 MiB | 200 MiB |

If an individually named file cannot be backed up, the task stops before Codex starts. The scan skips common secret files and normally skips directories such as `.git` and `node_modules`. Individually named files receive separate checks. Access restrictions and the 50,000-file scan limit can leave gaps in the report.

After the run, the plugin discards copies it confirms are unchanged. It keeps originals for changed, deleted, or uncertain files. Cleanup retains up to five backup sets and removes sets older than seven days on a later run.

To restore a file, compare it with the saved original before copying it back. Keep independent backups of important work.

## Development

Run these commands from the repository root on Windows.

```powershell
npm ci
npm run typecheck
npm run build
npm test
```

The integration tests launch [a simulated Codex CLI](tests/fake-codex.mjs) in temporary directories. They cover cancellation, cleanup, and backups without requiring a model account.

| To change | Edit | Next step |
| --- | --- | --- |
| When the host calls Codex and how it handles replies | [Skill instructions](plugin/skills/codex/SKILL.md) | Refresh the installed plugin. |
| Instructions sent to Codex | [Prompt templates](src/prompt.ts) | Rebuild, test, and update the installation. |
| Server behavior | [TypeScript source](src/) | Rebuild, test, and update the installation. |

Keep the versions in the [Claude Code manifest](plugin/.claude-plugin/plugin.json) and [Antigravity manifest](plugin/.antigravity-plugin/plugin.json) in sync.

## License

This independent community project uses the [MIT license](LICENSE). See [third-party notices](plugin/THIRD_PARTY_NOTICES.txt) for the licenses of bundled dependencies.
