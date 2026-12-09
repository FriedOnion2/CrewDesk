import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openReadonlyWorkspace } from "../src/hub/workspace.js";

function repo(): string {
  const dir = mkdtempSync(join(tmpdir(), "awg-repo-"));
  const g = (...a: string[]) => execFileSync("git", ["-C", dir, ...a], { stdio: "ignore" });
  g("init", "-q");
  writeFileSync(join(dir, "a.txt"), "v1\n");
  g("add", ".");
  g("-c", "user.name=t", "-c", "user.email=t@localhost", "commit", "-qm", "v1");
  return dir;
}

test("只读成员误写的东西在刷新时被清掉，主目录不受影响", async () => {
  process.env.AIWG_WORKSPACES = mkdtempSync(join(tmpdir(), "awg-ws-"));
  const project = repo();
  const ws = await openReadonlyWorkspace(project, "neon");
  try {
    assert.equal(readFileSync(join(ws.cwd, "a.txt"), "utf8").replace(/\r/g, ""), "v1\n");
    writeFileSync(join(ws.cwd, "a.txt"), "改坏了\n");
    writeFileSync(join(ws.cwd, "stray.md"), "x");
    const cleaned = await ws.refresh();
    assert.deepEqual(cleaned.sort(), ["a.txt", "stray.md"]);
    assert.equal(readFileSync(join(ws.cwd, "a.txt"), "utf8").replace(/\r/g, ""), "v1\n");
    assert.equal(existsSync(join(ws.cwd, "stray.md")), false);
    assert.equal(existsSync(join(project, "stray.md")), false);
  } finally {
    await ws.dispose();
  }
  assert.equal(existsSync(ws.cwd), false);
});

test("刷新会跟上项目的新提交", async () => {
  process.env.AIWG_WORKSPACES = mkdtempSync(join(tmpdir(), "awg-ws-"));
  const project = repo();
  const ws = await openReadonlyWorkspace(project, "carbon");
  try {
    writeFileSync(join(project, "a.txt"), "v2\n");
    execFileSync("git", ["-C", project, "-c", "user.name=t", "-c", "user.email=t@localhost", "commit", "-qam", "v2"]);
    await ws.refresh();
    assert.equal(readFileSync(join(ws.cwd, "a.txt"), "utf8").replace(/\r/g, ""), "v2\n");
  } finally {
    await ws.dispose();
  }
});
