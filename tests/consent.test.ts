// 用户原话该放行还是拦下。拦错了会让 AI 先问用户，放错了会白花额度，所以拿不准的宁可拦。
import assert from "node:assert/strict";
import { test } from "node:test";
import { readConsent } from "../src/consent.ts";
import type { Kind } from "../src/store.ts";

const cases: [request: string, kind: Kind, resuming: boolean, expected: "放行" | RegExp][] = [
  // 点名了
  ["这步做完让 codex review 一下", "review", false, "放行"],
  ["用 codex-cc 审查一下", "review", false, "放行"],
  ["用户点名：/codex-cc:review merge.py", "review", false, "放行"],
  ["别忘了让 codex 看看", "review", false, "放行"],
  ["分别用 codex 和你自己检查", "review", false, "放行"],
  ["能不能用 codex 看一下", "review", false, "放行"],
  ["不要用 codex 改，让 codex 只看", "review", false, "放行"],
  ["让 codex 审查一下脚本，不要运行它", "review", false, "放行"],
  ["让 codex 改 a.py，不要改文件名", "do", false, "放行"],
  ["让 codex 做，别改别的文件", "do", false, "放行"],
  ["让 codex 只看 b.py 学一下写法，然后改 a.py", "do", false, "放行"],
  // 没点名，或说了不要
  ["帮我把数据合并一下", "review", false, /没有提到 Codex/],
  ["别调用 Codex，我只想讨论插件本身", "review", false, /不要用 Codex/],
  ["请检查 codex-cc，别调用 Codex", "review", false, /不要用 Codex/],
  ["Codex 是什么？不要调用它。", "review", false, /不要用 Codex/],
  ["不能用 codex", "review", false, /不要用 Codex/],
  ["review this, but don't use codex", "review", false, /不要用 Codex/],
  // 只让看，不能改
  ["让 Codex 只看，别改文件", "do", false, /只看、不改文件/],
  ["不要用 codex 改，让 codex 只看", "do", false, /只看、不改文件/],
  ["让 codex 审查，不要修改代码", "do", false, /只看、不改文件/],
  ["codex review only, do not edit any files", "do", false, /只看、不改文件/],
  // 续跑
  ["改完再让它看一遍", "review", true, "放行"],
  ["接着做", "do", true, "放行"],
  ["别再跑了", "do", true, /不要再继续/],
  ["不用codex了", "review", true, /不要用 Codex/],
];

for (const [request, kind, resuming, expected] of cases) {
  test(`${request}（${kind}${resuming ? "，续跑" : ""}）`, () => {
    const { objection } = readConsent(request, kind, resuming);
    if (expected === "放行") assert.equal(objection, undefined);
    else assert.match(objection ?? "放行了", expected);
  });
}
