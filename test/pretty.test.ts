import { test } from "node:test";
import assert from "node:assert/strict";
import { prettyCommand, prettyPath } from "../src/renderer/src/util.js";

test("工具调用摘要：去掉 shell 外壳和多一层的转义", () => {
  // Codex 在 Windows 上真实报出的样子（真人对话自检里抓的）
  const ps = String.raw`"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command "Get-Content src/sum.js; node test/sum.test.js"`;
  assert.equal(prettyCommand(ps), "Get-Content src/sum.js; node test/sum.test.js");
  const mixed = String.raw`"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command "New-Item -Force test | Out-Null
git status --short'`;
  assert.equal(prettyCommand(mixed), "New-Item -Force test | Out-Null\ngit status --short", "首尾引号不成对也去掉");
  const nested = String.raw`"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command "cmd /c \"C:\\tools\\tb.cmd\" pack \"hi\""`;
  assert.equal(prettyCommand(nested), String.raw`"C:\tools\tb.cmd" pack "hi"`);
  assert.equal(prettyCommand("/bin/bash -lc 'npm test -- --run'"), "npm test -- --run");
  assert.equal(prettyCommand("git status"), "git status");
});

test("工具调用摘要：成员工作区里的路径只留项目内的部分", () => {
  assert.equal(prettyPath(String.raw`C:\Users\x\.ai-workgroup\worktrees\proj-75bbde78\ro-efe26194-b450-4d00-88f2-c81b7229b910\src\sum.js`), "src/sum.js");
  assert.equal(prettyPath("/home/x/.ai-workgroup/worktrees/p/rw-cbd9c6b3-1a8c-4a4b-9d8f-be2272e8f901/a/b.ts"), "a/b.ts");
  assert.equal(prettyPath(String.raw`C:\Users\x\.gemini\mcp\post_message.json`), String.raw`C:\Users\x\.gemini\mcp\post_message.json`);
});
