import { test } from "node:test";
import assert from "node:assert/strict";
import { approvalSummary, redactSecrets } from "../src/hub/approval-summary.js";
import { permissionRule } from "../src/hub/context.js";

test("审批摘要：从参数里挑命令或路径，压成一行，去掉凭据，截到 80 字", () => {
  assert.equal(approvalSummary("Bash", 'needs approval\n{"command":"npm test -- --grep login","description":"跑测试"}'), "Bash：npm test -- --grep login");
  assert.equal(approvalSummary("Write", "{\"file_path\":\"src/a.txt\",\"content\":\"x\"}"), "Write：src/a.txt");
  assert.equal(approvalSummary("联网装依赖", ""), "联网装依赖");
  const s = approvalSummary("Bash", '{"command":"curl -H \\"Authorization: Bearer abc123def\\" https://user:pw@example.com/x?api_key=SECRET1 && export OPENAI_KEY=sk-proj-AAAAAAAAAAAAAAAA"}');
  assert.ok(!/abc123def|SECRET1|sk-proj-AAAA|user:pw/.test(s), s);
  assert.ok(s.length <= 80);
  assert.equal(redactSecrets("token=abcdef password: hunter2"), "token=*** password: ***");
  assert.equal(approvalSummary("Bash", `{"command":"${"x".repeat(30)} ${"y".repeat(30)} ${"z".repeat(30)}"}`).length, 80);
});

test("唤醒提示里的审批规则按接入方式说：Claude 的命令要批，Codex 在沙箱里不用", () => {
  assert.match(permissionRule({ providerId: "claude", permissionTier: "workspace" }), /Glob \/ Read \/ Grep[\s\S]*每次都会弹审批卡/);
  assert.match(permissionRule({ providerId: "codex", permissionTier: "exec" }), /沙箱/);
  assert.match(permissionRule({ providerId: "api-x", permissionTier: "workspace" }), /没有执行命令的工具/);
  assert.match(permissionRule({ providerId: "api-x", permissionTier: "exec" }), /run_command 每次都要用户批准/);
  assert.match(permissionRule({ providerId: "claude", permissionTier: "readonly" }), /只读/);
});
