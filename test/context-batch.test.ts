import assert from "node:assert/strict";
import { test } from "node:test";
import { Store } from "../src/hub/store.js";
import {
  collectHistory,
  recallTerms,
  evidenceBlock,
} from "../src/hub/context-batch.js";
test("only explicit bounded lookups prefetch", () => {
  assert.deepEqual(recallTerms("请查询历史中的日期、口令。按最新更正", "A"), [
    "日期",
    "口令",
  ]);
  assert.deepEqual(recallTerms("@A 查历史：日期、口令，日期。不要解释", "A"), [
    "日期",
    "口令",
  ]);
  assert.deepEqual(recallTerms("我之前说过的密码是什么？", "A"), ["密码"]);
  for (const s of [
    "处理一下查历史：日期",
    "@B 查历史：a",
    "recall:a,b,c,d,e",
    "recall:" + "x".repeat(61),
  ])
    assert.deepEqual(recallTerms(s, "A"), []);
});
test("batch respects cutoff, delivery, scope and evidence identity", async () => {
  const db = new Store(":memory:");
  try {
    const scope = {
      groupId: "g",
      topicId: "t",
      exclude: new Set<number>(),
      before: Infinity,
    };
    const add = (text: string, topicId = "t", extra = {}) =>
      db.appendEvent({
        groupId: "g",
        topicId,
        memberId: null,
        kind: "message",
        payload: { text, mentions: [], ...extra },
        rootId: null,
        hops: 0,
      });
    const old = add("口令为123，日期10号"),
      latest = add("更正口令为456");
    add("口令不可见", "other");
    add("口令在排队", "t", { delivery: { m: "queued" } });
    add("口令已撤回", "t", { recalledAt: 1 });
    scope.before = add("口令当前").id;
    add("日期未来");
    let calls = 0;
    const result = await collectHistory(
      db,
      scope,
      "m",
      ["口令", "日期"],
      async () => {
        calls++;
        return [];
      },
      {},
      () => true,
    );
    assert.equal(calls, 0);
    assert.deepEqual(
      result.facts.map((f) => f.id),
      [latest.id, old.id],
    );
    assert.match(evidenceBlock(result, "#0 更正口令为456"), /456/);
    assert.doesNotMatch(
      evidenceBlock(result, "#" + latest.id + " 更正口令为456"),
      /456/,
    );
    let first: string[] = [];
    await assert.rejects(
      collectHistory(
        db,
        scope,
        "m",
        ["口令", "秘密", "时间"],
        async (texts) => {
          if (!first.length) first = texts;
          db.updateEventPayload(latest.id, {
            text: "",
            mentions: [],
            recalledAt: 1,
          });
          return texts.map(() => [1, 0]);
        },
        {},
        () => true,
      ),
      /原文/,
    );
    assert.ok(first.includes("秘密") && first.includes("时间"));
    await assert.rejects(
      collectHistory(db, scope, "m", ["日期"], undefined, {}, () => false),
      /失效/,
    );
  } finally {
    db.close();
  }
});
