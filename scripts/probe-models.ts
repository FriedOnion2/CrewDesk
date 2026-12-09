// 三家当前能用的模型（实时从 CLI 问，不是静态表）。
// 运行：npx tsx scripts/probe-models.ts
import { AgyAdapter } from "../src/adapters/agy.js";
import { ClaudeAdapter } from "../src/adapters/claude.js";
import { CodexAdapter } from "../src/adapters/codex.js";

for (const a of [new ClaudeAdapter(), new CodexAdapter(), new AgyAdapter({})]) {
  const t = Date.now();
  try {
    const models = await a.listModels();
    console.log(`${a.label}（${Date.now() - t}ms）`);
    for (const m of models) console.log(`  ${m.id.padEnd(28)} ${m.label.padEnd(30)} ${m.efforts.join("/")}`);
  } catch (e) {
    console.log(`${a.label} 失败：${e instanceof Error ? e.message : e}`);
  }
}
process.exit(0);
