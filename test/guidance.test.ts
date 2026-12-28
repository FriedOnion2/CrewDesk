import assert from "node:assert/strict";
import test from "node:test";
import { planGuide, recordUse, startUsage } from "../src/hub/guidance.js";
import { Store } from "../src/hub/store.js";
import type { Group, Member, Task } from "../src/shared/types.js";

test("角色按当前职责切换，未交付可再试，静默或无工具不培训", () => {
  const db = new Store(":memory:");
  try {
    const group = { hostMemberId: "m" } as Group;
    const member = { id: "m", roleIds: [] } as unknown as Member;
    const ask = (options: Partial<Parameters<typeof planGuide>[3]> = {}) =>
      planGuide(db, group, member, { enabled: true, text: "", ...options });
    assert.equal(ask({ enabled: false }), undefined);
    assert.match(ask()!.text, /create_task/);
    const guide = ask()!;
    assert.match(guide.text, /member_guide/);
    guide.delivered();
    assert.equal(ask(), undefined);
    const review = ask({ review: true })!;
    assert.match(review.text, /独立核验/);
    assert.doesNotMatch(review.text, /member_guide|create_task/);
    review.delivered();
    assert.equal(ask({ review: true }), undefined);
    const work = ask({
      assigned: true,
      task: { id: "x", title: "长任务", ownerId: "m", status: "doing" } as Task,
    })!;
    assert.match(work.text, /提审|review/);
    assert.match(work.text, /checkpoint=true/);
    assert.doesNotMatch(work.text, /create_task/);
    work.delivered();
    assert.match(
      ask({ text: "卡住了" })!.text,
      /post_message.*request_approval/,
    );
  } finally {
    db.close();
  }
});
test("同任务按场景冷却，跨任务独立，普通轮无附加提示", () => {
  const db = new Store(":memory:");
  try {
    const ask = (id: string, text: string, now = 1e12) =>
      planGuide(
        db,
        {} as Group,
        { id: "m", roleIds: [] } as unknown as Member,
        {
          enabled: true,
          task: { id, ownerId: "m", status: "doing" } as Task,
          text,
        },
        now,
      );
    const g = ask("t", "阶段")!;
    assert.ok(g.text.length < 200);
    g.delivered();
    assert.equal(ask("t", "普通"), undefined);
    assert.equal(ask("t", "阶段"), undefined);
    assert.match(ask("t", "交付")!.text, /share_artifact/);
    assert.match(ask("t", "阶段", 1e12 + 86400000)!.text, /checkpoint/);
    assert.match(ask("u", "阶段")!.text, /checkpoint/);
  } finally {
    db.close();
  }
});
test("只统计本群工具次数、异常和时间", () => {
  const db = new Store(":memory:");
  try {
    recordUse(db, "a", "share_artifact", false);
    recordUse(db, "a", "share_artifact", true);
    const row = startUsage(db, "a").tools.share_artifact!;
    assert.equal(row.calls, 2);
    assert.equal(row.errors, 1);
    assert.ok(row.last > 0);
    assert.deepEqual(startUsage(db, "b").tools, {});
  } finally {
    db.close();
  }
});

test("否定交付、解除阻塞、真实交付和角色切换不混淆", () => {
  const db = new Store(":memory:");
  try {
    const ask = (text: string, task?: Task) =>
      planGuide(
        db,
        {} as Group,
        { id: "r", roleIds: ["reviewer"] } as unknown as Member,
        { text, enabled: true, task },
      );
    const task = { id: "task", ownerId: "r", status: "doing" } as Task;
    const first = ask("第一阶段，暂不交付", task)!;
    assert.match(first.text, /checkpoint=true/);
    assert.doesNotMatch(first.text, /逐项验收|独立核验/);
    first.delivered();
    for (const msg of [
      "不需要批准",
      "问题已解决，不再阻塞",
      "not blocked",
      "先别交付",
      "do not deliver yet",
      "不要结项",
      "暂时不要提交验收",
      "unblocked",
      "没有卡住",
    ]) {
      assert.equal(ask(msg, task), undefined, msg);
    }
    assert.match(ask("不再阻塞，现在交付", task)!.text, /share_artifact/);
    assert.match(ask("没权限，交付受阻", task)!.text, /request_approval/);
  } finally {
    db.close();
  }
});
test("没有任务卡时不建议写检查点，已明确非负责人也不提示改任务", () => {
  const db = new Store(":memory:");
  try {
    const member = { id: "m", roleIds: [] } as unknown as Member;
    for (const task of [
      undefined,
      { id: "t", ownerId: "other", status: "doing" } as Task,
    ]) {
      const g = planGuide(db, {} as Group, member, {
        text: "长任务分阶段",
        enabled: true,
        task,
      });
      assert.doesNotMatch(g?.text ?? "", /checkpoint=true/);
    }
  } finally {
    db.close();
  }
});

test("退回返工不误导为审批，独立验收不被提交证据中的关键词覆盖", () => {
  const db = new Store(":memory:");
  try {
    const task = {
      id: "t",
      ownerId: "m",
      reviewerId: "r",
      status: "blocked",
      reviewRounds: 1,
      feedback: "结果错误",
    } as Task;
    const member = { id: "m", roleIds: [] } as unknown as Member;
    const retry = planGuide(db, {} as Group, member, {
      text: "返工，修复后重新提交验收",
      enabled: true,
      assigned: true,
      task,
    })!;
    assert.match(retry.text, /返工/);
    assert.doesNotMatch(retry.text, /request_approval/);
    const review = planGuide(
      db,
      {} as Group,
      { ...member, id: "r" },
      {
        text: "独立验收，提交证据含 permission denied",
        enabled: true,
        review: true,
        task: { ...task, status: "review" },
      },
    )!;
    assert.match(review.text, /独立核验/);
    assert.doesNotMatch(review.text, /request_approval/);
  } finally {
    db.close();
  }
});
