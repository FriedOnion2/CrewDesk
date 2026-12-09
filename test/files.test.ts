import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listDir, previewFile, PREVIEW_TEXT_BYTES } from "../src/hub/files.js";

function project(): { root: string; outside: string } {
  const base = mkdtempSync(join(tmpdir(), "awg-files-"));
  const root = join(base, "proj");
  mkdirSync(join(root, "src"), { recursive: true });
  mkdirSync(join(root, "node_modules", "x"), { recursive: true });
  writeFileSync(join(root, "README.md"), "# 你好\n");
  writeFileSync(join(root, "src", "a.ts"), "export const a = 1;\n");
  writeFileSync(join(root, "logo.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2]));
  writeFileSync(join(root, "blob.bin"), Buffer.from([1, 2, 0, 3]));
  writeFileSync(join(root, "big.log"), "x".repeat(PREVIEW_TEXT_BYTES + 10));
  const outside = join(base, "secret.txt");
  writeFileSync(outside, "不该被看到");
  return { root, outside };
}

test("文件区：列目录（文件夹在前、node_modules 标灰），预览文本 / 图片 / 二进制 / 超长", async () => {
  const { root } = project();
  const top = await listDir(root, "");
  assert.deepEqual(top.slice(0, 2).map((e) => [e.name, e.dir]), [["node_modules", true], ["src", true]]);
  assert.equal(top.find((e) => e.name === "node_modules")!.dimmed, true);
  assert.equal(top.find((e) => e.name === "src")!.dimmed, undefined);
  assert.deepEqual((await listDir(root, "src")).map((e) => e.path), ["src/a.ts"]);

  const md = await previewFile("README.md", [root]);
  assert.equal(md.kind, "text");
  assert.equal(md.text, "# 你好\n");
  const img = await previewFile(join(root, "logo.png"), [root]);
  assert.equal(img.kind, "image");
  assert.match(img.dataUrl!, /^data:image\/png;base64,/);
  assert.equal((await previewFile("blob.bin", [root])).kind, "binary");
  const big = await previewFile("big.log", [root]);
  assert.equal(big.truncated, true);
  assert.equal(big.text!.length, PREVIEW_TEXT_BYTES);
});

test("文件区：项目目录外的文件看不到（.. 、绝对路径、符号链接都不行）", async () => {
  const { root, outside } = project();
  await assert.rejects(previewFile("../secret.txt", [root]), /只能查看/);
  await assert.rejects(previewFile(outside, [root]), /只能查看/);
  await assert.rejects(listDir(root, ".."), /只能查看/);
  let linked = false;
  try {
    symlinkSync(outside, join(root, "link.txt"));
    linked = true;
  } catch {
    // Windows 没有开发者模式时建不了符号链接：跳过这一项
  }
  if (linked) await assert.rejects(previewFile("link.txt", [root]), /只能查看/);
  // 第二个根（比如附件目录）里的文件可以看
  assert.equal((await previewFile(outside, [root, join(outside, "..")])).text, "不该被看到");
});
