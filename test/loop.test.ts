import { test } from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdirSync, mkdtempSync, writeFileSync, symlinkSync } from "node:fs";
import { specVersion } from "../src/hub/runner.js";
import {
  NetworkProgress,
  ReadLoop,
  specEvidence,
  documentEvidence,
  searchSharedSpec,
} from "../src/hub/loop.js";
test("重连与模型进度分开计时", () => {
  const s = new NetworkProgress();
  s.retry(10);
  s.retry(1000);
  s.retry(120000);
  assert.ok(!s.stalled(180000));
  assert.ok(s.stalled(180011));
  s.progress();
  for (let n = 0; n < 52; n++) s.retry(181000 + n * 70000);
  assert.ok(!s.stalled(5000000));
});
test("同名不同结果、不同页码、修改后不提示重复", () => {
  const l = new ReadLoop(),
    f = (v: string, n = 1) => l.result("read_file", { n }, true, v);
  assert.ok(!f("x") && !f("x", 2) && !f("y") && !f("x"));
  l.clear();
  assert.ok(!f("x") && !f("x") && f("x") && !f("x"));
});
test("规格命中按内容版本隔离，缺词、超长、多页都回退", () => {
  const s = "日期=周三\n地点=东门",
    hash = specVersion(s);
  const ask = "@A 请按当前 SPEC 核对日期、地点。";
  assert.match(specEvidence(s, hash, ask, "A"), /周三/);
  assert.equal(specEvidence(s, hash, ask, "B"), "");
  assert.equal(specEvidence(s, hash, "查规格：日期、未定", "B"), "");
  const m = s.repeat(9);
  assert.equal(specEvidence(m, specVersion(m), ask, "A"), "");
  assert.equal(
    searchSharedSpec(s, hash, "日期", 0),
    searchSharedSpec(s, hash, "日期", 0),
  );
  const n = s.replace("周三", "周五");
  assert.doesNotMatch(specEvidence(n, specVersion(n), ask, "A"), /周三/);
});
test("明确引用整个资料章节，改版即时生效，重名或链接不预取", async () => {
  const root = mkdtempSync(join(tmpdir(), "crew-doc-"));
  mkdirSync(join(root, "docs"));
  const path = join(root, "docs", "data.md");
  const query = (name: string, file = "docs/data.md") =>
    documentEvidence(
      root,
      "@" + name + " 查资料：" + file + "#说明。核对",
      name,
    );
  writeFileSync(path, "# 说明\nOne\n# 其他\nsecret");
  assert.match(await query("A"), /One/);
  assert.doesNotMatch(await query("B"), /secret/);
  writeFileSync(path, "# 说明\nTwo\n# 其他\nsecret");
  assert.match(await query("B"), /Two/);
  writeFileSync(path, "# 说明\nTwo\n# 说明\nsecret");
  assert.equal(await query("A"), "");
  const other = mkdtempSync(join(tmpdir(), "elsewhere-"));
  writeFileSync(join(other, "x.md"), "# 说明\nsecret");
  symlinkSync(other, join(root, "docs", "link"), "junction");
  assert.equal(await query("A", "docs/link/x.md"), "");
  assert.equal(await query("A", "docs/../data.md"), "");
});

test("同轮并发同参读共享执行，换人、改版、写入和重查不合并", async () => {
  const { invokeGroupTool } = await import("../src/hub/group-mcp.js");
  let n = 0,
    revision = 1;
  const turn = {};
  const b = {
    readScope: () => ({ turn, revision }),
  } as unknown as import("../src/hub/group-mcp.js").GroupBackend;
  const call = (memberId = "Alice", name = "read_history") =>
    invokeGroupTool(
      { name, description: "", shape: {}, run: async () => String(++n) },
      b,
      { memberId, memberName: memberId },
      { query: "test" },
    );
  const a = call(),
    same = call(),
    other = call("Bob");
  revision++;
  const updated = call();
  assert.deepEqual(await Promise.all([a, same, other, updated]), [
    "1",
    "1",
    "2",
    "3",
  ]);
  assert.equal(await call(), "4");
  assert.deepEqual(
    await Promise.all([
      call("Alice", "update_task"),
      call("Alice", "update_task"),
    ]),
    ["5", "6"],
  );
});
