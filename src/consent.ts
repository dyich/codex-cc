// 从用户的原话判断能不能调用 Codex。原话由 AI 填写，所以这只是第二道防线，挡住明显和原话相反的调用。
// 拿不准的宁可拦下，让 AI 先问用户。
import type { Kind } from "./store.ts";

const NOT = "(?:(?<![特分个级类区])别|(?<![要用需能])不(?:要|用|必|许|能|需要)|无需|禁止|跳过|don'?t|do not|without)";
/** 后面到此为止：句子结束、标点，或接着说“不……”“别……”。 */
const END = "$|[，。,.；;！!、）)]|不|别";

/** “别用 codex”“不需要 Codex”。“别忘了让 codex 看看”“分别用 codex 和你自己看”不算。 */
const NO_CODEX = new RegExp(`${NOT}\\s*(?:再|去)?\\s*(?:调用|使用|启动|运行|用|找|叫|use|using|call|run)?\\s*codex`, "gi");
/** “Codex 是什么？不要调用它”。只认“调用”：“不要运行它”说的多半是代码。 */
const NO_IT = new RegExp(`${NOT}\\s*(?:再|去)?\\s*(?:调用|call)\\s*(?:它|it\\b)`, "i");
/** “只看，别改文件”。“只看 b.py”“不要改文件名”不算。 */
const LOOK_ONLY = new RegExp(
  `[只仅](?:看|读|审查|检查|提意见|提建议)(?=${END})|${NOT}\\s*(?:修改|改动|改|动)(?:任何)?(?:文件|代码)(?=\\s|${END})|read[- ]only|${NOT}\\s*(?:edit|change|modify)\\s+(?:any\\s+)?(?:files?|code)\\b`,
  "i",
);
/** 续跑时说“别再跑了”。 */
const NO_MORE = new RegExp(`${NOT}\\s*再?\\s*(?:跑|做|弄|继续|搞|看|审查?)`, "i");

/** `named` 是用户有没有点名 Codex；`objection` 是不能调用的原因，没有就是可以。 */
export function readConsent(request: string, kind: Kind, resuming: boolean): { named: boolean; objection?: string } {
  const asked = request.replace(NO_CODEX, "");
  const refused = asked !== request;
  // 说了不用 Codex 之后，插件的名字 codex-cc 不算点名；命令 /codex-cc:review 算。
  const named = /codex/i.test(refused ? asked.replace(/(?<!\/)codex-cc/gi, "") : asked);
  const ask = "如果理解错了，先问用户。";
  if ((refused && !named) || NO_IT.test(request)) return { named: false, objection: `用户的原话是不要用 Codex。请自己完成这一步；${ask}` };
  if (kind === "do" && LOOK_ONLY.test(request)) return { named, objection: `用户的原话是只看、不改文件，不能让 Codex 改。${ask}` };
  if (named) return { named };
  if (!resuming) return { named, objection: "用户的原话里没有提到 Codex。只有用户点名 Codex 时才能调用，请自己完成这一步。" };
  return NO_MORE.test(request) ? { named, objection: `用户的原话是不要再继续。${ask}` } : { named };
}
