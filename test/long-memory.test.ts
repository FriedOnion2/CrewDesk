import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Store } from "../src/hub/store.js";
import { searchTaskMemory } from "../src/hub/memory-search.js";
const scope = { groupId: "g", topicId: "t", exclude: new Set<number>() };
function add(db: Store, text: string) {
  return db.appendEvent({
    groupId: "g",
    topicId: "t",
    memberId: null,
    kind: "message",
    payload: { text, mentions: [] },
    rootId: null,
    hops: 0,
  });
}
test("旧证据、长文尾部、跨重启复用、模型更换与撤回失效", async () => {
  const path = join(mkdtempSync(join(tmpdir(), "crew-index-")), "test.db");
  let db = new Store(path);
  const calls: string[][] = [];
  const embed = async (texts: string[]) => {
    calls.push(texts);
    return texts.map((t) => (/退款|退还货款/.test(t) ? [1, 0] : [0, 1]));
  };
  const run = (engine = "test1") => searchTaskMemory(db, scope, "a", "退款", 4, embed, { engine });
  try {
    const target = add(db, "早期设计".repeat(180) + "退还货款限七个工作日");
    for (let i = 0; i < 90; i++) add(db, "组件" + String.fromCodePoint(0x4e00 + i) + "回归通过");
    assert.equal((await run()).facts[0]?.id, target.id);
    assert.ok(calls.length > 2 && calls.every((c) => c.length <= 32));
    db.close();
    db = new Store(path);
    calls.length = 0;
    assert.match((await run()).facts[0]!.text, /七个工作日/);
    assert.deepEqual(calls, [["退款"]]);
    calls.length = 0;
    await run("test2");
    assert.ok(calls.length > 2);
    db.updateEventPayload(target.id, { text: "已撤回", mentions: [], recalledAt: Date.now() });
    assert.equal((await run()).facts.length, 0);
    assert.equal(db.db.prepare("SELECT count(*) n FROM memory_vectors WHERE event_id=?").get(target.id)!.n, 0);
  } finally {
    db.close();
  }
});
test("索引中途关闭立即停止，不写入向量", async () => {
  const db = new Store(":memory:");
  try {
    add(db, "退还货款");
    let enabled = true;
    const result = await searchTaskMemory(
      db,
      scope,
      "a",
      "退款",
      4,
      async (x) => {
        enabled = false;
        return x.map(() => [1, 0]);
      },
      { engine: "t", active: () => enabled },
    );
    assert.equal(result.semantic, false);
    assert.equal(db.db.prepare("SELECT count(*) n FROM memory_vectors").get()!.n, 0);
  } finally {
    db.close();
  }
});

test("角色卡只在连续会话且系统指令完全相同时引用，更新或切换必须给全文", async () => {
  const { wakeRole } = await import("../src/hub/context.js");
  const role = "按流程执行并保留证据。".repeat(50);
  assert.ok(wakeRole(role, role, true).length < 80);
  assert.equal(wakeRole(role, undefined, true), role);
  assert.equal(wakeRole(role, role, false), role);
  assert.equal(wakeRole(role, role + "x", true), role);
});
test("API 投影只复用逐字相同任务卡，不改变存档、用户输入和变更后的验收", async () => {
  const { buildWakePrompt } = await import("../src/hub/context.js");
  const { compactSpecs } = await import("../src/adapters/api/neutral.js");
  const acceptance = "离线测试保留所有报告。".repeat(40);
  function turn(note: string) {
    const spans: { tasks?: { start: number; length: number } } = {};
    const text = buildWakePrompt(
      {
        member: { providerId: "fake" } as import("../src/shared/types.js").Member,
        roleCard: "顾问",
        spec: "",
        digest: "[任务] 你负责的任务\n保留用户原文",
        tasks: [
          {
            code: "T-1",
            id: "t",
            title: "测试",
            status: "doing",
            scopeGlobs: [],
            acceptance: note,
            groupId:"g",topicId:"t",ownerId:"a",assignedBy:null,proposed:false,createdAt:1,updatedAt:1,
          } as import("../src/shared/types.js").Task,
        ],
        reason: "继续",
        topicName: "t",
        workspaceNote: "",
      },
      spans,
    );
    return { role: "user" as const, text, turnStart: true, taskSpan: spans.tasks };
  }
  const history = [turn(acceptance), turn(acceptance + "已更正"), turn(acceptance)];
  const projected = compactSpecs(history);
  assert.ok(history[0]!.text.includes(acceptance));
  assert.ok(
    "text" in projected[0]! && !projected[0].text.includes(acceptance) && projected[0].text.includes("保留用户原文"),
  );
  assert.deepEqual(projected.slice(1), history.slice(1));
});
test("弱相关候选附核对提醒，完全命中依旧不启用模型", async () => {
  const db = new Store(":memory:");
  try {
    add(db, "调整布局");
    add(db, "日志回放");
    const result = await searchTaskMemory(db, scope, "a", "天气", 4, async () => [
      [1, 0],
      [0.5, 0.866],
      [0.51, 0.86],
    ]);
    assert.ok(result.warning);
    assert.equal(result.facts.length, 2);
    const exact = await searchTaskMemory(db, scope, "a", "日志", 4, async () => {
      throw Error("should not run");
    });
    assert.equal(exact.facts.length, 1);
    assert.equal(exact.warning, undefined);
  } finally {
    db.close();
  }
});
