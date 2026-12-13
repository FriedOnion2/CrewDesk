import { test } from "node:test";
import assert from "node:assert/strict";
import { checkSpecCompaction } from "../src/shared/spec.js";

test("压缩检查：换编号、换缩进、并行都认得出；改写的原句要进归档；约束行留在 SPEC 里", () => {
  const source = "## 约定\n- 必须保留原件\n- 页面用蓝色主题\n\n---\n## 进度\n1. 登录页做完了\n";
  // 换了列表记号、把进度改写成一句、原句进归档
  const ok = checkSpecCompaction(source, "## 约定\n* 必须保留原件\n- 页面用蓝色主题\n## 进度\n进度见归档\n", "- 登录页做完了");
  assert.deepEqual(ok, { lost: [], rulesMoved: [] });
  const lost = checkSpecCompaction(source, "## 约定\n- 必须保留原件\n", "");
  assert.deepEqual(lost.lost, ["- 页面用蓝色主题", "1. 登录页做完了"]);
  const moved = checkSpecCompaction(source, "## 约定\n- 页面用蓝色主题\n## 进度\n", "- 必须保留原件\n登录页做完了");
  assert.deepEqual(moved, { lost: [], rulesMoved: ["- 必须保留原件"] });
  const star = checkSpecCompaction("## ★ 分工与在办\n- 甲：T-1\n", "- 甲：T-1\n", "## ★ 分工与在办");
  assert.deepEqual(star.rulesMoved, ["## ★ 分工与在办"]);
});
