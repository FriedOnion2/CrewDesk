import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { z } from "zod";
import { GROUP_TOOLS, GroupMcpServer } from "../src/hub/group-mcp.js";
import { memberGuide, guideMarkdown, guideSections } from "../src/hub/member-guide.js";
import { runTool, toolSpecs, type ToolCtx } from "../src/adapters/api/tools.js";
import { apiSystemPrompt } from "../src/adapters/api/session.js";

test("手册覆盖群工具，文档和在线版同步，示例参数符合实际接口", () => {
  assert.equal(readFileSync("docs/member-guide.md", "utf8").replaceAll("\r\n", "\n"), guideMarkdown);
  for (const t of GROUP_TOOLS) assert.ok(guideMarkdown.includes(t.name), t.name);
  const examples = [...guideMarkdown.matchAll(/\x60(\w+)\((\{.*?\})\)\x60/g)];
  assert.ok(examples.length >= 15);
  for (const [, name, args] of examples) {
    const tool = GROUP_TOOLS.find((t) => t.name === name);
    assert.ok(tool, name);
    z.object(tool.shape).strict().parse(JSON.parse(args!));
  }
});

test("只读 API 成员能分节查手册，纯聊天不宣称有工具，令牌失效时拒绝", async () => {
  const hub = new GroupMcpServer();
  const ctx: ToolCtx = {
    member: {
      id: "m",
      name: "A",
      rolePrompt: "审阅报告",
      providerId: "api",
      model: "mock",
      effort: "medium",
      permissionTier: "readonly",
      cwd: ".",
      groupMcp: { url: "", token: hub.issueToken("m", "A") },
    },
    host: { backend: hub.backend, identify: (t) => hub.identify(t), readRoots: () => [] },
    signal: new AbortController().signal,
    approve: async () => "deny",
  };
  let count=0;
  hub.backend.onFeature=(_who,name,ok)=>{if(name==="member_guide" && ok) count++};
  const tools = toolSpecs("readonly", false);
  assert.ok(tools.some((t) => t.name === "member_guide"));
  assert.match(apiSystemPrompt(ctx.member, false, tools), /member_guide/);
  assert.deepEqual(toolSpecs("readonly", true), []);
  const prompt = apiSystemPrompt(ctx.member, true, []);
  assert.match(prompt, /审阅报告/);
  assert.doesNotMatch(prompt, /member_guide|group-chat MCP/);
  for (const section of guideSections)
    assert.equal(await runTool(ctx, "member_guide", { section }), memberGuide(section));
  await assert.rejects(runTool(ctx, "member_guide", { section: "nope" }), /参数/);
  assert.equal(count,guideSections.length);
  ctx.member.groupMcp.token = "invalid";
  await assert.rejects(runTool(ctx, "member_guide", {}), /不在这个群/);
});
