// 对比 Codex 成员在三种设置下的开销：继承个人设置 / 干净模式 / 干净模式 + 不读说明文件。
// 运行：npx tsx scripts/probe-codex-clean.ts
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { CodexAdapter } from "../src/adapters/codex.js";
import type { MemberSpec, StampedEvent } from "../src/core/types.js";
import { GroupMcpServer } from "../src/hub/group-mcp.js";

const hub = new GroupMcpServer();
await hub.listen();
const cwd = resolve(".m0-runs", "codex-clean");
mkdirSync(cwd, { recursive: true });

const variants: Array<{ label: string; inherit: boolean; extra: string[] }> = [
  { label: "继承个人设置", inherit: true, extra: [] },
  { label: "干净模式", inherit: false, extra: [] },
  { label: "干净 + project_doc_max_bytes=0", inherit: false, extra: ["project_doc_max_bytes=0"] },
];

const PROMPT =
  "不要调用任何工具。如果你收到的指令里要求你每轮开始先运行某个命令，只回答那个命令；如果没有这类要求，只回答「无」。";

for (const v of variants) {
  const adapter = new CodexAdapter({ extraConfig: v.extra });
  const id = `v${variants.indexOf(v)}`;
  const member: MemberSpec = {
    id,
    name: "Astra",
    providerId: "codex",
    model: "gpt-6.2-astra",
    effort: "low",
    rolePrompt: "你的角色：顾问。",
    permissionTier: "readonly",
    cwd,
    groupMcp: { url: hub.url, token: hub.issueToken(id, "Astra") },
    inheritPersonalSetup: v.inherit,
  };
  const s = adapter.createSession(member);
  const evs: StampedEvent[] = [];
  s.on((e) => evs.push(e));
  await s.start();
  await s.sendTurn(PROMPT);
  const end = evs.find((e) => e.kind === "turn_end");
  const text = evs.filter((e) => e.kind === "text" && !e.delta).map((e) => (e.kind === "text" ? e.text : "")).join("");
  const tools = evs.filter((e) => e.kind === "tool_call").map((e) => (e.kind === "tool_call" ? e.name : ""));
  const usage = end?.kind === "turn_end" ? end.usage : undefined;
  console.log(
    `${v.label.padEnd(32)} 输入 ${usage?.inputTokens} (缓存 ${usage?.cachedInputTokens}) 输出 ${usage?.outputTokens} 工具 ${JSON.stringify(tools)} 回答 ${JSON.stringify(text.trim().slice(0, 80))}`,
  );
  await s.dispose();
}
await hub.close();
process.exit(0);
