// 发给 Codex 的内容。想调整 Codex 审查或做事的方式，改这里。
import { HOST_APP } from "./host.ts";
import type { Kind } from "./store.ts";

export interface Brief {
  /** 整个任务的目标。 */
  readonly goal: string;
  /** 点名的这一步要做到什么。 */
  readonly step: string;
  /** 相关文件，绝对路径。 */
  readonly files: readonly string[];
  /** 前面已定的做法、数据情况和限制。 */
  readonly context: string;
  /** 重点看什么，或怎样算做完。 */
  readonly focus: string;
}

const COMMON_RULES = `- 需要的内容自己打开文件看，不要凭文件名猜。
- 不要打开密码、密钥、登录信息一类的文件（例如 .env、.credentials.json、auth.json）。
- 用中文回答，简短直接。`;

const INTRO: Record<Kind, string> = {
  review: `下面是一个多步骤任务里的一步，已经由另一个 AI（${HOST_APP}）做完。请你独立检查这一步。只看，不修改任何文件。`,
  do: `下面是一个多步骤任务里的一步，请你来完成。做完后 ${HOST_APP} 会检查，并在你的结果上继续后面的步骤。`,
  ask: "下面是一个多步骤任务里遇到的问题，请给出你的看法。只看，不修改任何文件。",
};

const FILES_TITLE: Record<Kind, string> = {
  review: "要检查的文件",
  do: "只能修改或新建这些文件（写的是文件夹时，指里面的文件）",
  ask: "相关文件",
};

const FOCUS_TITLE: Record<Kind, string> = {
  review: "重点看什么",
  do: "怎样算做完",
  ask: "想知道什么",
};

const RULES: Record<Kind, string> = {
  review: `## 怎么检查
- 重点找会让后面白跑的问题：运行会报错；路径、列名、变量名不对；数据合并、筛选、计算的逻辑有错；结果和目标不符；跑完没有保存结果。
- 不要运行耗时的程序。
- 不提风格、命名、排版，也不提代码走不到的情况。没有问题就直接说没有，不要凑数。
- 拿不准的写明“不确定”，并说怎样能验证。
${COMMON_RULES}

## 回答格式
第一行只写下面三种之一：
结论：可以继续
结论：需要修改
结论：无法判断

然后写：
必须改：每条写清文件和行号、问题是什么、会造成什么后果、建议怎么改。没有就写“无”。
可以考虑：不改也能跑的建议，最多 3 条。没有就写“无”。`,

  do: `## 怎么做
- 只改上面列出的文件。如果必须动别的文件，先不要动，在回答里说明是哪个、为什么。
- 上面没有点名的话，不要动 .claude、.agents、.agent 文件夹，以及 CLAUDE.md、GEMINI.md、AGENTS.md 和 .mcp.json，那是 AI 助手的设置。
- 只做这一步，不顺手改别的，也不要提前做后面的步骤。
- 做完自己检查一遍。能快速验证的就验证，不要运行耗时的程序。
${COMMON_RULES}

## 回答格式
第一行只写下面三种之一：
结论：做完了
结论：只做完一部分
结论：没有做成

然后写：
做了什么：改了哪些文件，各改了什么。
怎么验证的：运行了什么，结果如何。没有验证就直说。
要注意的：没做完的、不确定的、后面步骤需要知道的。没有就写“无”。`,

  ask: `## 怎么回答
- 先给结论，再说理由。有更好的做法就直接说。
- 拿不准的写明“不确定”，并说怎样能验证。
${COMMON_RULES}`,
};

export function buildPrompt(kind: Kind, brief: Brief): string {
  const files = brief.files.length > 0 ? brief.files.map((file) => `- ${file}`).join("\n") : "没有指定";
  return `${INTRO[kind]}

## 整个任务的目标
${brief.goal}

## 这一步
${brief.step}

## ${FILES_TITLE[kind]}
${files}

## 前面已定的做法、数据情况和限制
${brief.context}

## ${FOCUS_TITLE[kind]}
${brief.focus}

${RULES[kind]}
`;
}
