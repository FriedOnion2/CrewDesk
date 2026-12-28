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
    const work = ask({ assigned: true })!;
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
        { enabled: true, task: { id } as Task, text },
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
