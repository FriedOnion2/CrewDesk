// 探针：成员的能力不削。用真的 CLI 走 Hub：
//   1. 只读的 Claude 成员开一个子代理（以前会被拒）
//   2. 默认（带上个人设置）的 Codex 成员说出它有没有电脑操作类工具（只问，不真的操作）
// 运行：npx tsx scripts/probe-capabilities.ts
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { ClaudeAdapter } from "../src/adapters/claude.js";
import { CodexAdapter } from "../src/adapters/codex.js";
import { Hub } from "../src/hub/hub.js";
import type { GroupEvent, MessagePayload, ToolCallPayload } from "../src/shared/types.js";

const smokeRoot = join(homedir(), ".ai-workgroup", "smoke");
mkdirSync(smokeRoot, { recursive: true });
const base = mkdtempSync(join(smokeRoot, "cap-"));
process.env.AIWG_WORKSPACES = join(base, "worktrees");
const hub = new Hub({ dbPath: join(base, "hub.db"), adapters: [new ClaudeAdapter(), new CodexAdapter()], modelsFile: join(base, "models.json"), watchModels: false, maxConcurrentPerProvider: 2 });
await hub.start();
const events: GroupEvent[] = [];
const names = new Map<string, string>();
hub.onUpdate((u) => {
  if (u.type === "event") {
    events.push(u.event);
    const p = u.event.payload as unknown as Record<string, unknown>;
    console.log(`#${u.event.id} [${u.event.kind}] ${names.get(u.event.memberId ?? "") ?? "系统"}: ${String(p.text ?? p.name ?? p.action ?? "").replace(/\s+/g, " ").slice(0, 160)}`);
  }
  if (u.type === "event" && u.event.kind === "approval") {
    console.log("   审批 → 自动拒绝（探针不让它真的做事）");
    setTimeout(() => void hub.decideApproval(u.event.id, "deny"), 0);
  }
});
const root = join(base, "proj");
mkdirSync(join(root, "src"), { recursive: true });
for (const f of ["a.ts", "b.ts", "c.ts"]) writeFileSync(join(root, "src", f), "export {};\n");
const g = await hub.createGroup({
  name: "能力探针",
  rootDir: root,
  goal: "",
  dispatchMode: "manual",
  commitExisting: true,
  members: [
    { providerId: "claude", name: "Sonnet", model: "claude-sonnet-5-5", effort: "low", roleIds: ["advisor"], roleExtra: "回答尽量一句话。", permissionTier: "readonly" },
    { providerId: "codex", name: "Astra", model: "gpt-6.2-astra", effort: "low", roleIds: ["advisor"], roleExtra: "回答尽量一句话。", permissionTier: "readonly" },
  ],
});
const snap = await hub.getSnapshot(g.id);
for (const m of snap.members) names.set(m.id, m.name);
const topic = snap.topics[0]!.id;
const waitMsg = async (name: string, ms: number) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (events.some((e) => e.kind === "message" && names.get(e.memberId ?? "") === name)) return true;
    await new Promise((r) => setTimeout(r, 300));
  }
  return false;
};
await hub.sendMessage(g.id, topic, "@Sonnet 用 Agent 工具开一个子代理，让它数一下 src 目录里有几个 .ts 文件，然后把数字发到群里。");
await hub.sendMessage(g.id, topic, "@Astra 不要真的操作电脑。只看一下你现在可用的工具或插件里，有没有电脑操作（computer use）类的，有的话写出名字，发到群里。");
const [s, a] = await Promise.all([waitMsg("Sonnet", 300_000), waitMsg("Astra", 300_000)]);
await new Promise((r) => setTimeout(r, 3000));
const tools = events.filter((e) => e.kind === "tool_call").map((e) => `${names.get(e.memberId ?? "")}:${(e.payload as ToolCallPayload).name}`);
const msgs = events.filter((e) => e.kind === "message" && e.memberId).map((e) => `${names.get(e.memberId!)}: ${(e.payload as MessagePayload).text.slice(0, 200)}`);
console.log(JSON.stringify({ sonnetAnswered: s, astraAnswered: a, usedSubagent: tools.some((t) => /Sonnet:(Agent|Task)$/.test(t)), subagentSteps: tools.filter((t) => t.includes("子代理·")).length, tools, msgs }, null, 1));
await hub.close();
process.exit(0);
