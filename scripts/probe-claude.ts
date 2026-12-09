// M0 探针：两个 Claude 成员同时在群，各跑两轮，验证主动发群、记忆、打断和续接。
// 运行：npx tsx scripts/probe-claude.ts
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ClaudeAdapter } from "../src/adapters/claude.js";
import type { AgentSession, MemberSpec, StampedEvent } from "../src/core/types.js";
import { GroupMcpServer } from "../src/hub/group-mcp.js";

const hub = new GroupMcpServer();
await hub.listen();
const adapter = new ClaudeAdapter();
const cwd = mkdtempSync(join(tmpdir(), "awg-claude-"));

function member(id: string, name: string, model: string): MemberSpec {
  return {
    id,
    name,
    providerId: "claude",
    model,
    effort: "low",
    rolePrompt: "你的角色：顾问。回答尽量简短。",
    permissionTier: "readonly",
    cwd,
    groupMcp: { url: hub.url, token: hub.issueToken(id, name) },
  };
}

const t0 = Date.now();
function log(ev: StampedEvent): void {
  const t = ((ev.ts - t0) / 1000).toFixed(1).padStart(5);
  const { memberId, ts: _ts, kind, ...rest } = ev;
  let s = JSON.stringify(rest);
  if (s.length > 160) s = s.slice(0, 157) + "...";
  console.log(`${t}s ${memberId.padEnd(6)} ${kind.padEnd(16)} ${s}`);
}

async function open(m: MemberSpec, resume?: string): Promise<AgentSession> {
  const s = adapter.createSession(m, resume ? { resumeSessionId: resume } : {});
  s.on(log);
  await s.start();
  return s;
}

const T1 = "调用 group_chat 的 post_message 工具，用中文向群里打个招呼并报上你的名字，然后用一句话回复我。";
const T2 = "你上一轮往群里发了什么？用一句话回答。";

const sonnet = await open(member("sonnet", "Sonnet", "claude-sonnet-5-5"));
const haiku = await open(member("haiku", "Haiku", "claude-haiku-5-5"));

console.log("\n== 并发两轮 ==");
await Promise.all([
  (async () => {
    await sonnet.sendTurn(T1);
    await sonnet.sendTurn(T2);
  })(),
  (async () => {
    await haiku.sendTurn(T1);
    await haiku.sendTurn(T2);
  })(),
]);

console.log("\n== 打断 ==");
const long = haiku.sendTurn("写一篇 3000 字的中文短篇小说，主题是灯塔看守人，不要调用任何工具。");
setTimeout(() => void haiku.interrupt(), 1500);
const tInt = Date.now();
await long.catch((e: unknown) => console.log("turn rejected:", String(e)));
console.log(`interrupt -> turn ended after ${((Date.now() - tInt) / 1000).toFixed(1)}s`);

console.log("\n== 续接 ==");
const sid = sonnet.sessionId;
await sonnet.dispose();
const resumed = await open(member("sonnet2", "Sonnet", "claude-sonnet-5-5"), sid);
await resumed.sendTurn(T2);

console.log("\n== 群记录 ==");
for (const p of hub.history()) console.log(`#${p.seq} ${p.memberName} ${p.kind}: ${JSON.stringify(p.body)}`);

await Promise.all([haiku.dispose(), resumed.dispose()]);
await hub.close();
