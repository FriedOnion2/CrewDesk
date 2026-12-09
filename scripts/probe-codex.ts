// M0 探针：用真实的 codex app-server 验证 Codex 适配器。
//   npx tsx scripts/probe-codex.ts            完整跑一遍（会消耗真实额度，effort=low、提示很短）
//   npx tsx scripts/probe-codex.ts --dry      只起进程、建线程、看群聊 MCP 是否连上，不发任何一轮
//   npx tsx scripts/probe-codex.ts --approval 额外跑一个 exec 档成员，验证审批请求（自动拒绝）
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodexAdapter } from "../src/adapters/codex.js";
import type { AgentSession, MemberSpec, PermissionTier, StampedEvent } from "../src/core/types.js";
import { GroupMcpServer } from "../src/hub/group-mcp.js";

const DRY = process.argv.includes("--dry");
const APPROVAL = process.argv.includes("--approval");
const t0 = Date.now();
const ts = () => `${((Date.now() - t0) / 1000).toFixed(1).padStart(6)}s`;
const clip = (s: string, n = 120) => {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > n ? `${one.slice(0, n)}…` : one;
};

const hub = new GroupMcpServer();
await hub.listen();
hub.onPost((p) => console.log(`${ts()} [群] #${p.seq} ${p.memberName}: ${clip(JSON.stringify(p.body))}`));

const adapter = new CodexAdapter();
const cwd = mkdtempSync(join(tmpdir(), "aiwg-codex-"));
console.log(`${ts()} cwd=${cwd}`);

const models = await adapter.listModels();
console.log(`${ts()} models: ${models.map((m) => `${m.id}[${m.efforts.join("/")}; def=${m.defaultEffort}; ctx=${m.contextWindow}]`).join(", ")}`);

function member(id: string, name: string, model: string, tier: PermissionTier = "readonly"): MemberSpec {
  return {
    id,
    name,
    providerId: "codex",
    model,
    effort: "low",
    rolePrompt: "回答尽量简短。",
    permissionTier: tier,
    cwd,
    groupMcp: { url: hub.url, token: hub.issueToken(id, name) },
  };
}

function attach(s: AgentSession): void {
  const name = s.member.name;
  s.on((ev: StampedEvent) => {
    switch (ev.kind) {
      case "text":
        if (!ev.delta) console.log(`${ts()} ${name} text: ${clip(ev.text)}`);
        break;
      case "worklog":
        console.log(`${ts()} ${name} worklog: ${clip(ev.text, 80)}`);
        break;
      case "tool_call":
        console.log(`${ts()} ${name} tool_call ${ev.name}${ev.viaGroupMcp ? " (group)" : ""} ${clip(JSON.stringify(ev.input), 80)}`);
        break;
      case "tool_result":
        console.log(`${ts()} ${name} tool_result ok=${ev.ok} ${clip(ev.summary, 80)}`);
        break;
      case "approval_request":
        console.log(`${ts()} ${name} APPROVAL ${ev.action}: ${clip(ev.detail)} -> deny`);
        s.respondApproval(ev.requestId, "deny");
        break;
      case "turn_end":
        console.log(`${ts()} ${name} turn_end ${ev.stopReason} usage=${JSON.stringify(ev.usage)}`);
        break;
      case "session":
        console.log(`${ts()} ${name} session ${ev.sessionId}`);
        break;
      case "status":
        console.log(`${ts()} ${name} status ${ev.state}${ev.detail ? ` (${clip(ev.detail, 60)})` : ""}`);
        break;
      case "error":
        console.log(`${ts()} ${name} ERROR ${clip(ev.message, 200)}`);
        break;
    }
  });
}

async function turn(s: AgentSession, text: string): Promise<void> {
  console.log(`${ts()} >>> ${s.member.name}: ${text}`);
  try {
    await s.sendTurn(text);
  } catch (e) {
    console.log(`${ts()} ${s.member.name} sendTurn rejected: ${e instanceof Error ? e.message : e}`);
  }
}

const astra = adapter.createSession(member("astra", "Astra", "gpt-6.2-astra"));
const sol = adapter.createSession(member("sol", "Sol", "gpt-6.2-sol"));
attach(astra);
attach(sol);
await Promise.all([astra.start(), sol.start()]);

const T1 = "Call the group_chat post_message tool once to say hello in Chinese with your name, then reply with one short sentence.";
const T2 = "What did you post to the group in the previous turn? Answer in one sentence.";

if (DRY) {
  await new Promise((r) => setTimeout(r, 6000)); // 等 MCP 启动状态
} else {
  console.log(`\n== 第 1、2 轮：两个成员并发 ==`);
  await Promise.all([turn(astra, T1), turn(sol, T1)]);
  await Promise.all([turn(astra, T2), turn(sol, T2)]);

  console.log(`\n== 中断 ==`);
  const started = Date.now();
  const long = turn(sol, "Write the numbers from 1 to 300 in English words, one per line. Do not call any tools.");
  await new Promise((r) => setTimeout(r, 3000));
  console.log(`${ts()} interrupting Sol (state=${sol.state})`);
  await sol.interrupt();
  await long;
  console.log(`${ts()} Sol turn settled ${((Date.now() - started) / 1000).toFixed(1)}s after start, state=${sol.state}`);

  console.log(`\n== 恢复 ==`);
  const astraThread = astra.sessionId!;
  await astra.dispose();
  const astra2 = adapter.createSession(member("astra", "Astra", "gpt-6.2-astra"), { resumeSessionId: astraThread });
  attach(astra2);
  await astra2.start();
  console.log(`${ts()} resumed same thread: ${astra2.sessionId === astraThread}`);
  await turn(astra2, T2);
  await astra2.dispose();

  if (APPROVAL) {
    console.log(`\n== 审批（exec 档）==`);
    const outside = join(tmpdir(), `aiwg-outside-${Date.now()}.txt`);
    const ex = adapter.createSession(member("echo", "Echo", "gpt-6.2-astra", "exec"));
    attach(ex);
    await ex.start();
    await turn(ex, `Use the shell to create the file ${outside} (it is outside your workspace; request escalation if needed). Then reply with one sentence.`);
    await ex.dispose();
  }
}

await Promise.all([astra.dispose(), sol.dispose()]);
console.log(`\n== 群记录 ==`);
for (const p of hub.history()) console.log(`#${p.seq} ${p.memberName} ${p.kind}: ${clip(JSON.stringify(p.body))}`);
await hub.close();
console.log(`${ts()} done`);
