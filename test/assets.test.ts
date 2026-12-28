import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { declarations, assetTerms, checkFiles } from "../src/hub/assets.js";
test("明确文件约束与旧卡兼容", async () => {
  assert.deepEqual(declarations("参考 report.pdf，是否交付再议"), []);
  assert.deepEqual(assetTerms("@A 查成果：a.pdf、b.csv。仅返回结果", "A"), [
    "a.pdf",
    "b.csv",
  ]);
  for (const name of [
    "..\\evil",
    "/abs",
    "C:/abc",
    "x/.env",
    "a:stream",
    "CON.txt",
    "a/../x",
    "a.txt sha256=xx",
  ])
    assert.throws(() => declarations("@output " + name));
  const dir = mkdtempSync(join(tmpdir(), "crew-files-"));
  const target = mkdtempSync(join(tmpdir(), "crew-outside-"));
  writeFileSync(join(target, "x.txt"), "outside");
  symlinkSync(target, join(dir, "link"), "junction");
  await assert.rejects(checkFiles(dir, "@output link/x.txt"), /链接/);
  mkdirSync(join(dir, "data"));
  const file = join(dir, "data", "x.csv");
  writeFileSync(file, "");
  await assert.rejects(checkFiles(dir, "@output data/x.csv"), /空文件/);
  writeFileSync(file, "x\n42");
  await assert.rejects(
    checkFiles(dir, "@output data/x.csv sha256=" + "0".repeat(64)),
    /版本/,
  );
  const rows = await checkFiles(dir, "@output data/x.csv");
  assert.equal(rows.length, 1);
  assert.equal(
    (await checkFiles(dir, "@output data/x.csv sha256=" + rows[0]!.sha256))
      .length,
    1,
  );
});
