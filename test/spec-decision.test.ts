import { test } from "node:test";
import assert from "node:assert/strict";
import { appendDecision } from "../src/hub/hub.js";

test("决议追加到「## 决议」一节末尾，后面的小节不动", () => {
  const spec = "# X\n\n## 决议\n\n### 旧的\n\n旧内容\n\n## 接口约定\n\n约定\n";
  const out = appendDecision(spec, "### 新的\n\n新内容\n");
  assert.equal(out, "# X\n\n## 决议\n\n### 旧的\n\n旧内容\n\n### 新的\n\n新内容\n\n## 接口约定\n\n约定\n");
});

test("没有「决议」一节时在文末新建；CRLF 也认", () => {
  assert.equal(appendDecision("# X\r\n\r\n目标\r\n", "### 新\n"), "# X\n\n目标\n\n## 决议\n\n### 新\n");
  assert.equal(appendDecision("## 决议\n", "### 新\n"), "## 决议\n\n### 新\n");
});
