// M1 冒烟：用真的三家 CLI 走一遍 Hub（不经界面）。在临时项目里：
//   1. 人类 @Astra（Codex，写工作区）写一个文件 → 自动 diff 卡 → 合并
//   2. 人类 @Neon（agy，只读）读那个文件并 @Sonnet → Sonnet（Claude，主持人）被 AI 唤醒
//   3. Astra 和 Neon 讨论一轮（同时发言）→ Sonnet 写结论 → 采纳进 SPEC.md
// 运行：npx tsx scripts/m1-smoke.ts
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { AgyAdapter } from "../src/adapters/agy.js";
import { ClaudeAdapter } from "../src/adapters/claude.js";
import { CodexAdapter } from "../src/adapters/codex.js";
import { Hub } from "../src/hub/hub.js";
import type { ArtifactPayload, GroupEvent, MessagePayload } from "../src/shared/types.js";

// 不放 %TEMP%：Codex 的 Windows 沙箱在临时目录里写不了文件（M0 就踩过）
const smokeRoot = join(homedir(), ".ai-workgroup", "smoke");
mkdirSync(smokeRoot, { recursive: true });
const base = mkdtempSync(join(smokeRoot, "m1-"));
process.env.AIWG_WORKSPACES = join(base, "worktrees");
const hub = new Hub({
  dbPath: join(base, "hub.db"),
  adapters: [new ClaudeAdapter(), new CodexAdapter(), new AgyAdapter({})],
  modelsFile: join(base, "models.json"),
  watchModels: false,
  maxConcurrentPerProvider: 2,
});
await hub.start();
const t0 = Date.now();
const sec = () => `${((Date.now() - t0) / 1000).toFixed(1)}s`;
const events: GroupEvent[] = [];
hub.onUpdate((u) => {
  if (u.type === "event") {
    events.push(u.event);
    const p = u.event.payload as unknown as Record<string, unknown>;
    const who = u.event.memberId ? (snapNames.get(u.event.memberId) ?? "?") : u.event.kind === "system" ? "系统" : "你";
    const text = String(p.text ?? p.title ?? p.action ?? p.name ?? "").replace(/\s+/g, " ").slice(0, 140);
    console.log(`${sec()} #${u.event.id} [${u.event.kind}] ${who}: ${text}`);
  }
  if (u.type === "event" && u.event.kind === "approval") {
    // 冒烟用的临时项目：审批一律批准，并记下是哪种审批
    const p = u.event.payload as unknown as { source: string; detail: string };
    console.log(`   审批来源 ${p.source}：${p.detail.slice(0, 120)} → 自动批准`);
    setTimeout(() => void hub.decideApproval(u.event.id, "allow"), 0);
  }
  if (u.type === "event_patch") {
    const i = events.findIndex((e) => e.id === u.event.id);
    if (i >= 0) events[i] = u.event;
  }
});
const snapNames = new Map<string, string>();

const root = join(base, "proj");
const group = await hub.createGroup({
  name: "M1 冒烟",
  rootDir: root,
  goal: "验证 Hub 能驱动三家 CLI",
  dispatchMode: "manual",
  hostIndex: 0,
  members: [
    { providerId: "claude", name: "Sonnet", model: "claude-sonnet-5-5", effort: "low", roleIds: ["host"], roleExtra: "回答尽量一句话。", permissionTier: "readonly" },
    { providerId: "codex", name: "Astra", model: "gpt-6.2-astra", effort: "low", roleIds: ["implementer"], roleExtra: "回答尽量简短。", permissionTier: "workspace", scopeGlobs: ["notes/**"] },
    { providerId: "agy", name: "Neon", model: "gemini-4-neon", effort: "low", roleIds: ["reviewer"], roleExtra: "回答尽量一句话。", permissionTier: "readonly" },
  ],
});
const snap = await hub.getSnapshot(group.id);
for (const m of snap.members) snapNames.set(m.id, m.name);
const topicId = snap.topics[0]!.id;

async function waitFor(cond: () => boolean, ms: number, what: string): Promise<boolean> {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > ms) {
      console.log(`!! 等待超时：${what}`);
      return false;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  return true;
}
console.log("== 1. Astra 写文件 ==");
await hub.sendMessage(group.id, topicId, "@Astra 在 notes/hello.md 里写一行「你好，工作群」，写完用一句话说明。");
const isDiff = (e: GroupEvent) => e.kind === "artifact" && (e.payload as ArtifactPayload).type === "diff";
const gotDiff = await waitFor(() => events.some(isDiff), 300_000, "Astra 的 diff 卡");
let merged = false;
if (gotDiff) {
  const card = events.find(isDiff)!;
  const p = card.payload as ArtifactPayload;
  console.log(`diff 卡：${p.title} · ${p.stat} · 试合并 ${p.mergeCheck}${p.note ? ` · ${p.note}` : ""}`);
  const after = await hub.mergeArtifact(card.id);
  merged = Boolean((after.payload as ArtifactPayload).mergedAt);
  console.log(`合并：${merged ? "成功" : `失败 ${(after.payload as ArtifactPayload).mergeError}`}`);
  if (merged) console.log(`主目录里的文件：${JSON.stringify(readFileSync(join(root, "notes", "hello.md"), "utf8").trim())}`);
}

console.log("== 2. Neon 读文件并 @Sonnet ==");
const before = events.length;
await hub.sendMessage(group.id, topicId, "@Neon 读一下 notes/hello.md 的内容，用 post_message 发到群里，并在那条消息里 @ 主持人（名字是 Sonnet）请它确认。");
const sonnetWoke = await waitFor(
  () => events.slice(before).some((e) => e.kind === "message" && snapNames.get(e.memberId ?? "") === "Sonnet" && e.hops === 2),
  240_000,
  "Sonnet 被 Neon @ 后回应",
);

console.log("== 3. 讨论一轮，主持人写结论 ==");
let discussion: { status: string; conclusion: string | null } | undefined;
hub.onUpdate((u) => {
  if (u.type === "discussion") {
    discussion = u.discussion;
    console.log(`${sec()} 讨论：${u.discussion.status} 第 ${u.discussion.round}/${u.discussion.maxRounds} 轮`);
  }
});
const d = await hub.startDiscussion(group.id, {
  parentTopicId: topicId,
  question: "notes/hello.md 以后要不要改成英文？各给一句理由。",
  memberIds: snap.members.filter((m) => m.name !== "Sonnet").map((m) => m.id),
  maxRounds: 1,
  order: "free",
});
const discussed = await waitFor(() => discussion?.status === "done" || discussion?.status === "stopped", 480_000, "讨论结束");
let adopted = false;
if (discussed && discussion?.conclusion) {
  console.log(`结论：${discussion.conclusion.replace(/\s+/g, " ").slice(0, 300)}`);
  await hub.adoptConclusion(d.id);
  adopted = readFileSync(join(root, "SPEC.md"), "utf8").includes("要不要改成英文");
  console.log(`采纳进 SPEC：${adopted}`);
}
const discussionMsgs = events.filter((e) => e.kind === "message" && e.memberId && e.topicId !== topicId);

const msgs = events.filter((e) => e.kind === "message" && e.memberId);
const final = await hub.getSnapshot(group.id);
console.log("\n== 汇总 ==");
for (const r of final.runtimes) {
  const name = snapNames.get(r.memberId);
  console.log(`${name?.padEnd(7)} 状态 ${r.state} 轮数 ${r.turns} 输入 ${r.usage.inputTokens ?? 0} 输出 ${r.usage.outputTokens ?? 0} cwd ${r.cwd} ${r.branch ?? ""} ${r.lastError ?? ""}`);
}
console.log(
  JSON.stringify({
    diffCard: gotDiff,
    merged,
    sonnetWokeByAi: sonnetWoke,
    discussion: discussion?.status,
    concludedByHost: Boolean(discussion?.conclusion),
    adopted,
    discussionMessages: discussionMsgs.map((e) => `${snapNames.get(e.memberId!)}${(e.payload as MessagePayload).fallback ? "(代发)" : ""}`),
    memberMessages: msgs.map((e) => `${snapNames.get(e.memberId!)}${(e.payload as MessagePayload).fallback ? "(代发)" : ""} h${e.hops}`),
  }),
);
await hub.close();
console.log(`数据在 ${base}`);
process.exit(0);
