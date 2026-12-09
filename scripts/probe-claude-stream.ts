// 探针：Claude 成员逐字输出（includePartialMessages）——数一数一轮里收到几段文字增量。
// 运行：npx tsx scripts/probe-claude-stream.ts
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ClaudeAdapter } from "../src/adapters/claude.js";
import { GroupMcpServer } from "../src/hub/group-mcp.js";

const mcp = new GroupMcpServer();
await mcp.listen();
const s = new ClaudeAdapter().createSession({
  id: "h",
  name: "Haiku",
  providerId: "claude",
  model: "claude-haiku-5-5",
  effort: "low",
  rolePrompt: "你的角色：顾问。",
  permissionTier: "readonly",
  cwd: mkdtempSync(join(tmpdir(), "awg-stream-")),
  groupMcp: { url: mcp.url, token: mcp.issueToken("h", "Haiku") },
});
let deltas = 0;
let streamed = "";
const finals: string[] = [];
s.on((e) => {
  if (e.kind !== "text") return;
  if (e.delta) {
    deltas++;
    streamed += e.text;
  } else finals.push(e.text);
});
await s.start();
await s.sendTurn("不要调用任何工具。从 1 数到 30，每个数字一行，然后说「完」。");
await s.dispose();
await mcp.close();
console.log(JSON.stringify({ deltas, finals: finals.length, sameText: streamed.trim() === finals.join("").trim(), tail: streamed.slice(-20) }));
process.exit(0);
