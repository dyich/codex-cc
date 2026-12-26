---
description: Show Codex progress or the latest result. Add a run id for a specific run, or "check" to test the setup
argument-hint: "[check | run id]"
disable-model-invocation: true
---

Arguments: $ARGUMENTS

- `check`: call `codex_status` with `check` set to true.
- A run id (starts with `run-`): call `codex_status` with `run_id` set to it.
- Nothing: call `codex_status` with no arguments.
- Leave `wait` out in every case, so it returns at once.

Tell the user the result briefly, in their language. Do not start a new Codex run.
