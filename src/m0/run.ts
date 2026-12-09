// M0 总验证：三家各两个成员（共 6 个）同时在一个群里。
//   第 1 轮：所有人同时用 post_message 报到。
//   第 2 轮：Hub 把别人的报到内容作为增量注入，每人挑一位「别家」成员 @ 它回应。
//   第 3 轮：在真实 git 目录里让一个 Codex 成员跑只读命令，复查 %TEMP% 下命令被拒的问题。
// 运行：npm run m0
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { AgyAdapter } from "../adapters/agy.js";
import { ClaudeAdapter } from "../adapters/claude.js";
import { CodexAdapter } from "../adapters/codex.js";
import type { AgentSession, Effort, MemberSpec, ProviderAdapter, StampedEvent } from "../core/types.js";
import { GroupMcpServer, type GroupPost } from "../hub/group-mcp.js";

interface Plan {
  id: string;
  name: string;
  provider: "claude" | "codex" | "agy";
  model: string;
  effort: Effort;
}

const ROSTER: Plan[] = [
  { id: "opus", name: "Opus", provider: "claude", model: "claude-opus-5-5", effort: "low" },
  { id: "sonnet", name: "Sonnet", provider: "claude", model: "claude-sonnet-5-5", effort: "low" },
  { id: "astra", name: "Astra", provider: "codex", model: "gpt-6.2-astra", effort: "low" },
  { id: "sol", name: "Sol", provider: "codex", model: "gpt-6.2-sol", effort: "low" },
  { id: "neon", name: "Neon", provider: "agy", model: "gemini-4-neon", effort: "low" },
  { id: "carbon", name: "Carbon", provider: "agy", model: "gemini-4-carbon", effort: "low" },
];

const adapters: Record<Plan["provider"], ProviderAdapter> = {
  claude: new ClaudeAdapter(),
  codex: new CodexAdapter(),
  agy: new AgyAdapter(),
};

const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const runDir = resolve(".m0-runs", stamp);
const workDir = join(runDir, "project");
mkdirSync(workDir, { recursive: true });
writeFileSync(join(workDir, "README.md"), "# 示例项目\n\n一个待办清单小工具，用来测试 AI 工作群。\n");
execFileSync("git", ["init", "-q"], { cwd: workDir });
execFileSync("git", ["add", "."], { cwd: workDir });
execFileSync("git", ["-c", "user.name=m0", "-c", "user.email=m0@localhost", "commit", "-qm", "init"], { cwd: workDir });

const hub = new GroupMcpServer();
await hub.listen();

const events: StampedEvent[] = [];
const t0 = Date.now();
const sec = (ts: number) => ((ts - t0) / 1000).toFixed(1);

function spec(p: Plan): MemberSpec {
  const others = ROSTER.filter((o) => o.id !== p.id).map((o) => `${o.name}（${o.provider}）`).join("、");
  return {
    id: p.id,
    name: p.name,
    providerId: p.provider,
    model: p.model,
    effort: p.effort,
    rolePrompt: `你的角色：顾问。群里的其他成员有：${others}。回答和发言都尽量简短，一两句话。`,
    permissionTier: "readonly",
    cwd: workDir,
    groupMcp: { url: hub.url, token: hub.issueToken(p.id, p.name) },
  };
}

const sessions = new Map<string, AgentSession>();
for (const p of ROSTER) {
  const s = adapters[p.provider].createSession(spec(p));
  s.on((ev) => {
    events.push(ev);
    if (ev.kind === "error") console.log(`${sec(ev.ts)}s ${ev.memberId} ERROR ${ev.message}`);
    if (ev.kind === "approval_request") {
      console.log(`${sec(ev.ts)}s ${ev.memberId} 审批请求 ${ev.action}，自动拒绝`);
      s.respondApproval(ev.requestId, "deny");
    }
  });
  sessions.set(p.id, s);
}
hub.onPost((p) => console.log(`${sec(p.ts)}s 群 #${p.seq} ${p.memberName}: ${JSON.stringify(p.body).slice(0, 140)}`));

interface RoundResult {
  member: string;
  ok: boolean;
  seconds: number;
  error?: string;
}

async function round(label: string, prompts: Map<string, string>): Promise<RoundResult[]> {
  console.log(`\n== ${label} ==`);
  return Promise.all(
    [...prompts].map(async ([id, prompt]) => {
      const s = sessions.get(id)!;
      const start = Date.now();
      try {
        await s.sendTurn(prompt);
        return { member: id, ok: true, seconds: (Date.now() - start) / 1000 };
      } catch (e) {
        return { member: id, ok: false, seconds: (Date.now() - start) / 1000, error: String(e) };
      }
    }),
  );
}

console.log("启动 6 个成员…");
const startTimes: Record<string, number> = {};
await Promise.all(
  ROSTER.map(async (p) => {
    const t = Date.now();
    await sessions.get(p.id)!.start();
    startTimes[p.id] = (Date.now() - t) / 1000;
  }),
);

const r1 = await round(
  "第 1 轮：同时报到",
  new Map(
    ROSTER.map((p) => [
      p.id,
      "调用 group_chat 的 post_message，在群里报到：你的名字、你用的模型、以及你最想在这个群里负责什么（一句话）。然后用一句话回复我。",
    ]),
  ),
);

const roll = hub.history().filter((p) => p.kind === "message");
const digest = (selfName: string) =>
  roll
    .filter((p) => p.memberName !== selfName)
    .map((p) => `#${p.seq} ${p.memberName}：${String(p.body.text)}`)
    .join("\n");

const r2 = await round(
  "第 2 轮：注入增量，跨家回应",
  new Map(
    ROSTER.map((p) => [
      p.id,
      `群里其他成员刚才的发言：\n${digest(p.name)}\n\n请挑一位和你不是同一家（不同 CLI）的成员，调用 post_message 并在 mentions 里写上它的名字，对它的分工给一句具体回应。然后用一句话回复我你回应了谁。`,
    ]),
  ),
);

const r3 = await round(
  "第 3 轮：真实目录里跑只读命令",
  new Map([["astra", "在当前目录运行 git log --oneline -1，把输出原样用 post_message 发到群里。"]]),
);

// 汇总
const posts: GroupPost[] = [...hub.history()];
const providerOf = new Map(ROSTER.map((p) => [p.name, p.provider]));
const summary = ROSTER.map((p) => {
  const mine = events.filter((e) => e.memberId === p.id);
  const turns = mine.filter((e) => e.kind === "turn_end");
  const usage = turns.reduce(
    (a, e) => {
      if (e.kind !== "turn_end" || !e.usage) return a;
      return {
        input: a.input + (e.usage.inputTokens ?? 0),
        cached: a.cached + (e.usage.cachedInputTokens ?? 0),
        output: a.output + (e.usage.outputTokens ?? 0),
      };
    },
    { input: 0, cached: 0, output: 0 },
  );
  const myPosts = posts.filter((x) => x.memberName === p.name && x.kind === "message");
  const crossMentions = myPosts.flatMap((x) => (x.body.mentions as string[] | undefined) ?? []).filter((n) => providerOf.get(n) && providerOf.get(n) !== p.provider);
  return {
    member: p.name,
    provider: p.provider,
    model: p.model,
    startSec: startTimes[p.id],
    round1: r1.find((r) => r.member === p.id),
    round2: r2.find((r) => r.member === p.id),
    round3: r3.find((r) => r.member === p.id),
    groupPosts: myPosts.length,
    crossVendorMentions: crossMentions,
    groupToolCalls: mine.filter((e) => e.kind === "tool_call" && e.viaGroupMcp).length,
    otherToolCalls: mine.filter((e) => e.kind === "tool_call" && !e.viaGroupMcp).map((e) => (e.kind === "tool_call" ? e.name : "")),
    errors: mine.filter((e) => e.kind === "error").map((e) => (e.kind === "error" ? e.message : "")),
    usage,
  };
});

writeFileSync(join(runDir, "summary.json"), JSON.stringify({ summary, posts }, null, 2));
writeFileSync(join(runDir, "events.jsonl"), events.map((e) => JSON.stringify(e)).join("\n"));

console.log("\n== 汇总 ==");
for (const s of summary) {
  const fmt = (r?: RoundResult) => (r ? `${r.ok ? "✔" : "✘"}${r.seconds.toFixed(0)}s` : "-");
  console.log(
    `${s.member.padEnd(7)} ${s.provider.padEnd(6)} 启动${String(s.startSec?.toFixed(1)).padStart(5)}s  R1 ${fmt(s.round1).padEnd(5)} R2 ${fmt(s.round2).padEnd(5)} R3 ${fmt(s.round3).padEnd(5)} 发群${s.groupPosts} 跨家@${JSON.stringify(s.crossVendorMentions)} 输入${s.usage.input}+缓存${s.usage.cached} 输出${s.usage.output} 其他工具${JSON.stringify(s.otherToolCalls)} 错误${s.errors.length}`,
  );
}
console.log(`\n记录写在 ${runDir}`);

await Promise.all([...sessions.values()].map((s) => s.dispose().catch(() => undefined)));
await hub.close();
process.exit(0);
