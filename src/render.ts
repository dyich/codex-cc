// 返回给 Claude 或 Antigravity 的文字：结果本身，加上“接下来该怎么用这个结果”。
import fs from "node:fs";
import { logFile, runFile, type Kind, type RunRecord } from "./store.ts";

const KIND_NAME: Record<Kind, string> = { review: "审查", do: "代做", ask: "咨询" };
const MAX_MESSAGE = 30_000;
const MAX_CHANGES = 100;

const NEXT: Record<Kind, string> = {
  review:
    "这是参考意见，不一定都对，逐条对照代码核实。用户只要求审查或提意见，或说过不要改、不要运行的，就只汇报结果，不改文件，也不运行代码。否则确实有问题的才改，不采纳的说明理由，然后继续原任务的下一步。如果 Codex 的结论是“无法判断”，先告诉用户，不要当作通过。用户没要求就不要再让 Codex 复查。",
  do: "Codex 没有全部做完时，先告诉用户卡在哪里，由用户决定怎么办。做完了就先检查它改的文件：能用就直接用，小问题你自己改好，然后在这个结果上继续原任务的下一步。有“计划外”的改动要告诉用户。标了“Claude 的设置”或“Antigravity 的设置”的，用户确认之前不要用。不要把后面的步骤也交给 Codex。",
  ask: "这是参考意见。结合你自己的判断决定怎么做，然后继续原任务。",
};

const NOT_DONE =
  "Codex 没有完成这一步。先停下来告诉用户原因，由用户决定重试、跳过还是由你来做。不要当作已经通过，也不要自己重新调用。";

/** 正常结束时的标题。“让 Codex 做”以它自己写的结论为准，它说没做完就不能写成完成。 */
function outcome(run: RunRecord): string {
  if (run.kind !== "do") return "完成";
  const conclusion = run.message?.split("\n", 1)[0] ?? "";
  if (/只做完一部分|没有做成/.test(conclusion)) return "没有全部做完";
  return conclusion.includes("做完了") ? "完成" : "已结束，没有写明做没做完";
}

function duration(run: RunRecord): string {
  const ms = Date.parse(run.endedAt ?? new Date().toISOString()) - Date.parse(run.startedAt ?? run.createdAt);
  const seconds = Math.max(0, Math.round(ms / 1000));
  return seconds < 60 ? `${seconds} 秒` : `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`;
}

function details(run: RunRecord): string[] {
  const lines = [`这一步：${run.step}`];
  if (run.changes) {
    const shown = run.changes.slice(0, MAX_CHANGES).map((line) => `- ${line}`);
    const more = run.changes.length - shown.length;
    if (more > 0) shown.push(`- 还有 ${more} 个没有列出，完整清单在 ${runFile(run.id)}`);
    lines.push(shown.length > 0 ? `文件变化：\n${shown.join("\n")}` : "文件变化：无");
  }
  if (run.backupDir) lines.push(`改动前的备份：${fs.existsSync(run.backupDir) ? run.backupDir : "已经过期删除"}`);
  if (run.tokens) lines.push(`用量：输入 ${run.tokens.input}，输出 ${run.tokens.output} tokens`);
  return lines;
}

export function renderRun(run: RunRecord): string {
  const name = KIND_NAME[run.kind];
  if (run.status !== "done") {
    const title = run.status === "stopped" ? "已停止" : "没有完成";
    const resume = run.sessionId ? [`用户想接着做时，resume 填 ${run.id}。`] : [];
    return [`[Codex ${name}${title}｜${run.id}]`, `原因：${run.message ?? "未知"}`, ...details(run), "", NOT_DONE, ...resume].join("\n");
  }
  const message = run.message ?? "";
  const shown =
    message.length > MAX_MESSAGE ? `${message.slice(0, MAX_MESSAGE)}\n\n（太长，只显示前 ${MAX_MESSAGE} 个字，完整内容在 ${runFile(run.id)}）` : message;
  return [`[Codex ${name}${outcome(run)}｜用时 ${duration(run)}｜${run.id}]`, ...details(run), "", "Codex 的回答：", shown, "", `接下来：${NEXT[run.kind]}`].join(
    "\n",
  );
}

export function renderRunning(run: RunRecord, latest: string): string {
  const queued = run.status === "queued";
  const state = queued ? "还在排队" : `正在运行，已经 ${duration(run)}`;
  const log = queued ? "" : `\n详细过程：${logFile(run.id)}`;
  return `[Codex ${KIND_NAME[run.kind]}${state}｜${run.id}]\n这一步：${run.step}\n最新进展：${latest}${log}`;
}

/** 别的窗口里的运行：只说是哪个项目、什么状态，不给内容，免得把别的项目的东西带进来。 */
export function renderOther(run: RunRecord, running: boolean): string {
  const state = running ? `正在运行，已经 ${duration(run)}` : run.endedAt ? "已经结束" : "还没有结果，可能在排队，也可能没有开始";
  return `另一个 ${run.app} 窗口的 Codex ${KIND_NAME[run.kind]}：${state}。项目：${run.cwd}，编号：${run.id}。确定用户要看的是这一次，再把 run_id 填成这个编号。`;
}

export function renderStop(run: RunRecord, result: string): string {
  const changed = run.changes?.length ? "。停止前已经改了文件，用 codex_status 看清单和备份" : "";
  return `- ${run.step}（${run.cwd}，${run.id}）：${result}${changed}`;
}
