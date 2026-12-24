import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cliInfo, pickNewest } from "../src/adapters/cli-pick.js";
import { findCodex, resetCodexCache } from "../src/adapters/codex/spawn.js";

function files(...names: string[]): string[] {
  const dir = mkdtempSync(join(tmpdir(), "cli-pick-"));
  return names.map((n) => {
    const p = join(dir, n);
    writeFileSync(p, "");
    return p;
  });
}

test("本机有好几份 CLI：用版本最新的，不管 PATH 上谁排前面", async () => {
  const [old, desk] = files("old-codex.exe", "desk-codex.exe");
  const versions: Record<string, string | null> = { [old!]: "0.172.0", [desk!]: "0.177.1" };
  const r = await pickNewest(
    [
      { path: old!, how: "PATH" },
      { path: join(tmpdir(), "nope-not-here.exe"), how: "npm 全局" },
      { path: desk!, how: "Codex 桌面版" },
    ],
    async (c) => versions[c.path] ?? null,
  );
  assert.equal(r?.pick.path, desk);
  assert.equal(r?.pick.version, "0.177.1");
  const info = cliInfo(r!);
  assert.equal(info.how, "Codex 桌面版");
  assert.deepEqual(info.others, [{ path: old, version: "0.172.0", how: "PATH" }], "不存在的那份不列出来");
});

test("版本一样按顺序；读不到版本的排在读得到的后面；同一个文件只算一次；都不存在时返回 null", async () => {
  const [a, b, c] = files("a.exe", "b.exe", "c.exe");
  const v: Record<string, string | null> = { [a!]: null, [b!]: "1.2.0", [c!]: "1.2.0" };
  const r = await pickNewest(
    [
      { path: a!, how: "1" },
      { path: b!, how: "2" },
      { path: b!.toUpperCase(), how: "重复" },
      { path: c!, how: "3" },
    ],
    async (x) => v[x.path] ?? null,
  );
  assert.equal(r?.pick.how, "2");
  assert.equal(r?.all.length, 3);
  assert.equal(await pickNewest([{ path: join(tmpdir(), "none-1.exe"), how: "x" }]), null);
});

test("Codex 桌面版更新后 fresh 查找不复用旧 exe 路径", async () => {
  const [oldExe, newExe] = files("old-codex.exe", "new-codex.exe");
  const previous = process.env.AIWG_CODEX_BIN;
  try {
    resetCodexCache();
    process.env.AIWG_CODEX_BIN = oldExe!;
    assert.equal((await findCodex()).pick.path, oldExe);

    process.env.AIWG_CODEX_BIN = newExe!;
    assert.equal((await findCodex(true)).pick.path, newExe);
  } finally {
    if (previous === undefined) delete process.env.AIWG_CODEX_BIN;
    else process.env.AIWG_CODEX_BIN = previous;
    resetCodexCache();
  }
});
