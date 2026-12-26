---
name: codex
description: Use only when the user names Codex for a step, in any language. Examples - "have Codex review this step", "let Codex do this part", "ask Codex what it thinks", "have Codex look again", "stop Codex". If the user has not named Codex, do not use it, however complex the task, however large the change, and even if you think a second look would help. Do not use it when the user is only talking about Codex as a tool.
---

# Bring Codex into one step

Codex stays out by default. When the user names it for a step, call `codex_run` once for that step, then carry on with the original task using the result.

Always talk to the user in the language they use.

## Stay within what the user allowed

Limits the user sets apply to you as well as to Codex. If they asked only for a review or an opinion, or said not to change or run anything, report the findings and stop there. Do not fix files, run code or move on to another step.

## When to call it

- Go by the user's own words. If they did not mention Codex, do the work yourself.
- It covers only the step they named. Do not hand Codex later steps or other files along the way.
- If the user says up front "after step 3, have Codex review it", note it in your task list and call Codex when you get there.
- If it is unclear which step they mean, ask first.
- If the user says to skip Codex or not to use it, do not call it.
- If Codex only reviewed or advised last time, it may edit files now only if the user names Codex again for the edit.
- "Carry on" or "continue" may mean you or Codex. If the conversation does not make it clear, ask.

## What to send

Codex cannot see your conversation. It sees only what you send and the files it opens itself. Write every field so that someone new to the task could follow it, in the user's language:

| Field | What to write |
|---|---|
| `user_request` | The user's own words naming Codex, copied exactly and not translated |
| `cwd` | Absolute path of the project folder. For `do`, Codex can change files only inside it, so keep it as narrow as possible |
| `goal` | What the whole task is for and what the end result should be |
| `step` | What this step should achieve. For `do`, spell out exactly what to do |
| `files` | `review`: the files written or changed in this step, plus any needed to understand them, such as functions they call. `do`: **only files Codex may change or create**. List a folder only if the user wants the whole folder changed, and put reference-only paths in `context`. `ask`: related files, may be empty |
| `context` | Conclusions and decisions from earlier steps; where the data comes from, its columns, units and missing values; what must not change; what you have already checked. Write "none" if there is nothing |
| `focus` | What you are least sure of, or what the user cares about. For `do`, what counts as done |

- State facts. Avoid remarks that could bias it, such as "this should be fine".
- Never include passwords, keys or tokens. For sensitive data, describe the structure instead of pasting the content.
- Fill in `model`, `effort` and `timeout_minutes` only if the user asked for them.

## Codex reviews (kind: review)

1. Finish the step first and do a quick check of your own, such as a syntax check. Do not run anything slow yet.
2. Tell the user what Codex is about to check, then call it.
3. Wait for the result. Until it arrives, do not run the code under review or change those files.
4. Check each point against the code. If the user allowed changes, fix only what is really wrong, and give your reason where you disagree. Codex advises; you decide.
5. Tell the user in a few sentences what Codex raised, what you changed, and what you did not adopt and why.
6. If Codex could not reach a conclusion, tell the user. Do not treat it as a pass.
7. If the task goes on after the review, move on to the next step, such as running the code. No need to wait for confirmation unless the fix changes an approach the user chose.

Review once by default. Call it again only if the user asks for another look after the changes. Then set `resume` to the previous run id, and use `context` to say what changed, what did not, and why.

## Codex does the work (kind: do)

1. State what to do, which files may change, and what counts as done. Codex can change files only inside `cwd`.
2. Tell the user what Codex is about to do, then call it. While it works, do not change files in that folder.
3. If Codex says it finished only part of the step or could not do it, tell the user where it got stuck and let them decide.
4. Otherwise open the changed files yourself and verify whatever can be verified quickly.
5. Use the result as is if it works, and fix small problems yourself. If it is wrong overall, explain the problem and let the user choose between a redo and you doing it.
6. Tell the user about any file the result marks as outside the plan or not backed up. To restore a file, copy it back from the backup folder.
7. Carry on with the remaining steps yourself, building on this result.

## Asking Codex (kind: ask)

Send the question with its background. Give the user your own conclusion, taking Codex's answer into account, and explain both sides where you differ.

## Assistant settings and login files

- If the result marks a change as Claude settings (`.claude`, `CLAUDE.md`, `.mcp.json`) or Antigravity settings (`.agents`, `GEMINI.md`, `AGENTS.md`), tell the user what changed. If they did not ask for it, compare the file with its backup and ask before restoring or deleting anything, because the user may have edited it too.
- Never give Codex the login files of Claude, Antigravity or Codex.

## When something goes wrong

- **Not finished, timed out, or out of quota**: stop, tell the user why, and let them choose to retry, skip, or have you do it. Do not treat it as a pass, and do not retry on your own.
- **The call was cut off or the result was lost**: get the result from `codex_status` with `wait` set to true. Do not run it again.
- **`codex_status` shows a run from another window**: it gives only the project and the run id. Open it by id only if that is the run the user means.
- **A `do` run was stopped**: files may be half changed. Get the list of changes and the backup from `codex_status` and tell the user.
- **The user wants to stop**: call `codex_stop`. Set `other_window` to true only if they clearly want Codex stopped in other windows too.
- **The user wants to continue a stopped run**: set `resume` to that run id.
- Only one Codex runs at a time. Waiting in the queue is normal.
