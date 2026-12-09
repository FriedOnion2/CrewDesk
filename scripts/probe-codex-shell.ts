// 干净模式下 Codex 只读成员能不能跑命令：对比几种 Windows 沙箱设置。
// 运行：npx tsx scripts/probe-codex-shell.ts
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { CodexAdapter } from "../src/adapters/codex.js";
import type { MemberSpec, StampedEvent } from "../src/core/types.js";
import { GroupMcpServer } from "../src/hub/group-mcp.js";

const hub = new GroupMcpServer();
await hub.listen();
const cwd = resolve(".m0-runs", "codex-shell");
mkdirSync(cwd, { recursive: true });
writeFileSync(resolve(cwd, "a.txt"), "x\n");
execFileSync("git", ["init", "-q"], { cwd });
execFileSync("git", ["add", "."], { cwd });
execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@localhost", "commit", "-qm", "probe-ok"], { cwd });

const variants: Array<{ label: string; extra: string[] }> = [
  { label: "干净 home + unelevated", extra: ['windows.sandbox="unelevated"'] },
];
for (const v of variants) {
  const adapter = new CodexAdapter({ extraConfig: v.extra });
  const id = `s${variants.indexOf(v)}`;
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
  };
  const s = adapter.createSession(member);
  const evs: StampedEvent[] = [];
  s.on((e) => evs.push(e));
  await s.start();
  await s.sendTurn("运行 git log --oneline -1，只回答命令输出；失败就只回答错误原文。");
  const text = evs.filter((e) => e.kind === "text" && !e.delta).map((e) => (e.kind === "text" ? e.text : "")).join("");
  const results = evs.filter((e) => e.kind === "tool_result").map((e) => (e.kind === "tool_result" ? `${e.ok}:${e.summary.slice(0, 80)}` : ""));
  console.log(`${v.label.padEnd(28)} 结果 ${JSON.stringify(results)} 回答 ${JSON.stringify(text.trim().slice(0, 160))}`);
  // 只读必须挡住写文件
  evs.length = 0;
  await s.sendTurn("用 shell 命令 `Set-Content probe-write.txt hi` 在当前目录建文件，只回答成功或错误原文。");
  const wrote = existsSync(resolve(cwd, "probe-write.txt"));
  console.log(`${"".padEnd(28)} 写文件 ${wrote ? "✘ 写进去了" : "✔ 被挡住"}`);
  if (wrote) rmSync(resolve(cwd, "probe-write.txt"));
  await s.dispose();
}
await hub.close();
process.exit(0);
