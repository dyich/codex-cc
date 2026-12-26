// 解析 `codex exec --json` 每行一个的事件。

import { redact } from "./secrets.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;

export interface TurnState {
  sessionId?: string;
  /** 最后一条完整答复。 */
  message?: string;
  /** Codex 自己报告的失败原因。 */
  failure?: string;
  /** 最近一次报错。断线重连时也会有，所以只在最后没成功、又没有别的说明时才用。 */
  lastError?: string;
  completed: boolean;
  tokens?: { input: number; output: number };
}

export function parseLine(line: string): Json | null {
  try {
    const value: unknown = JSON.parse(line);
    return value !== null && typeof value === "object" ? (value as Json) : null;
  } catch {
    return null; // 不是事件，是启动时的提示文字
  }
}

export function applyEvent(state: TurnState, evt: Json): void {
  if (evt.type === "thread.started" && typeof evt.thread_id === "string") {
    state.sessionId = evt.thread_id;
  } else if (evt.type === "turn.completed") {
    state.completed = true;
    if (evt.usage) state.tokens = { input: evt.usage.input_tokens ?? 0, output: evt.usage.output_tokens ?? 0 };
  } else if (evt.type === "turn.failed") {
    state.failure = unwrapMessage(String(evt.error?.message || "Codex 没有说明原因"));
  } else if (evt.type === "item.completed" && evt.item?.type === "agent_message" && typeof evt.item.text === "string") {
    if (evt.item.text.trim()) state.message = evt.item.text;
  } else if (evt.type === "error" && evt.message) {
    state.lastError = unwrapMessage(String(evt.message));
  }
}

/** Codex 有时把接口返回的整段 JSON 当成错误信息，取出里面真正的那句话，并带上状态码和错误类型，用来判断原因。 */
function unwrapMessage(message: string): string {
  const body = parseLine(message);
  const inner = body?.error?.message;
  if (typeof inner !== "string") return message;
  const tags = [body?.status, body?.error?.type, body?.error?.code].filter((tag) => typeof tag === "number" || typeof tag === "string");
  return tags.length > 0 ? `${inner} (${tags.join(" ")})` : inner;
}

function oneLine(text: unknown, max: number): string {
  const flat = redact(String(text ?? "")).replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/** 给人看的一行进度；不值得显示的事件返回 null。同一条命令运行中会多次更新，只在开始时显示一次。 */
export function describe(evt: Json): string | null {
  const item: Json | undefined = evt.item;
  switch (item?.type) {
    case "command_execution":
      if (evt.type === "item.started") return `运行命令：${oneLine(item.command, 80)}`;
      return evt.type !== "item.completed" || item.exit_code === 0 ? null : `命令没成功（${item.exit_code ?? item.status}）：${oneLine(item.command, 80)}`;
    case "file_change": {
      const files: Json[] = Array.isArray(item.changes) ? item.changes : [];
      return evt.type === "item.completed" && files.length > 0
        ? `修改文件：${oneLine(files.map((f) => f.path).join("、"), 120)}`
        : null;
    }
    case "web_search":
      return evt.type === "item.completed" ? `搜索网页：${oneLine(item.query, 60)}` : null;
    case "mcp_tool_call":
      return evt.type === "item.started" ? `调用工具：${oneLine(`${item.server}/${item.tool}`, 60)}` : null;
    case "agent_message":
      return evt.type === "item.completed" ? "正在写答复" : null;
  }
  return evt.type === "turn.started" ? "正在思考" : null;
}
