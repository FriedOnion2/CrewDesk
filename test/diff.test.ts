import { test } from "node:test";
import assert from "node:assert/strict";
import { fileTree, hunkRange, parseDiff, reviewMessage } from "../src/shared/diff.js";

const DIFF = [
  "diff --git a/src/a.ts b/src/a.ts",
  "index 111..222 100644",
  "--- a/src/a.ts",
  "+++ b/src/a.ts",
  "@@ -1,3 +1,3 @@",
  " const x = 1;",
  "-const y = 2;",
  "+const y = 3;",
  " export {};",
  "@@ -10,3 +10,2 @@ function f() {",
  " a();",
  "-b();",
  " c();",
  "diff --git a/src/lib/util/b.ts b/src/lib/util/b.ts",
  "new file mode 100644",
  "--- /dev/null",
  "+++ b/src/lib/util/b.ts",
  "@@ -0,0 +1,2 @@",
  "+line1",
  "+line2",
  "diff --git a/README.md b/README.md",
  "--- a/README.md",
  "+++ b/README.md",
  "@@ -5 +5 @@",
  "-old",
  "+new",
  "",
].join("\r\n");

test("diff 按文件、按段拆开，算出改动行号", () => {
  const files = parseDiff(DIFF, "x");
  assert.deepEqual(files.map((f) => f.path), ["src/a.ts", "src/lib/util/b.ts", "README.md"]);
  const a = files[0]!;
  assert.equal(a.hunks.length, 2);
  assert.equal(a.add, 1);
  assert.equal(a.del, 2);
  assert.deepEqual(hunkRange(a.hunks[0]!), { side: "new", from: 2, to: 2 });
  // 整段只有删除：给原文件的行号
  assert.deepEqual(hunkRange(a.hunks[1]!), { side: "old", from: 11, to: 11 });
  assert.equal(files[1]!.tag, "新文件");
  assert.deepEqual(hunkRange(files[1]!.hunks[0]!), { side: "new", from: 1, to: 2 });
  // diff 卡画的全部行里仍带 hunk 头
  assert.equal(a.lines.filter((l) => l.t === "hunk").length, 2);
});

test("审查意见拼成 @ 消息：带文件、行号、摘录，太长的段截断", () => {
  const files = parseDiff(DIFF, "x");
  const long = parseDiff(["--- a/big.txt", "+++ b/big.txt", "@@ -1,0 +1,20 @@", ...Array.from({ length: 20 }, (_, i) => `+l${i}`)].join("\n"), "big.txt")[0]!;
  const msg = reviewMessage(
    "Astra",
    "改 y",
    [
      { path: "src/a.ts", hunk: files[0]!.hunks[0]!, text: "y 应该是 4" },
      { path: "src/a.ts", hunk: files[0]!.hunks[1]!, text: "b() 不能删" },
      { path: "big.txt", hunk: long.hunks[0]!, text: "太多了" },
    ],
    "整体可以",
  );
  assert.match(msg, /^@Astra 审查「改 y」的意见（3 条）/);
  assert.match(msg, /整体可以/);
  assert.match(msg, /1\. `src\/a\.ts` 第 2 行：y 应该是 4/);
  assert.match(msg, /2\. `src\/a\.ts` 原文件第 11 行：b\(\) 不能删/);
  assert.match(msg, /```diff\n const x = 1;\n-const y = 2;\n\+const y = 3;/);
  assert.match(msg, /第 1–20 行/);
  assert.match(msg, /这一段还有 8 行/);
});

test("文件树：目录在前，单子目录合并", () => {
  const tree = fileTree(["src/a.ts", "src/lib/util/b.ts", "src/lib/util/c.ts", "README.md"]);
  assert.deepEqual(tree.map((n) => n.name), ["src", "README.md"]);
  const src = tree[0]!;
  assert.deepEqual(src.children.map((n) => n.name), ["lib/util", "a.ts"]);
  assert.deepEqual(src.children[0]!.children.map((n) => n.file), ["src/lib/util/b.ts", "src/lib/util/c.ts"]);
});
