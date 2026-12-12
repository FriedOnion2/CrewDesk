import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/hub/store.js";

const base = { groupId: "g", topicId: "t", memberId: "m", hops: 0, rootId: null };
const mention = { text: "hi", mentions: [], toUser: true };
const diff = { type: "diff", title: "change", path: "" } as const;
const approval = { source: "cli", action: "test", detail: "" } as const;

test("待办索引迁移已有记录，跟随确认、撤回、审批和合并更新", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "awg-inbox-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "hub.db");
  const old = new Store(file);
  old.db.exec(`
    DROP INDEX pending_notices; DROP INDEX pending_cards;
    DROP INDEX inbox_notices; DROP INDEX inbox_cards; PRAGMA user_version = 3;
  `);
  const m = old.appendEvent({ ...base, kind: "message", payload: mention });
  const e = old.appendEvent({ ...base, kind: "system", payload: { text: "error", level: "error" } });
  const task = old.appendEvent({ ...base, kind: "task_update", payload: { taskId: "T", status: "blocked" } });
  const a = old.appendEvent({ ...base, kind: "approval", payload: approval });
  const d = old.appendEvent({ ...base, kind: "artifact", payload: diff });
  old.appendEvent({ ...base, groupId: "other", kind: "approval", payload: approval });
  old.appendEvent({ ...base, memberId: null, kind: "task_update", payload: { taskId: "T", status: "done" } });
  old.close();

  const s = new Store(file);
  try {
    const notices = () => s.listInboxEvents("g", "notices");
    const cards = () => s.listInboxEvents("g", "cards");
    assert.deepEqual(notices(), [m, e, task]);
    assert.deepEqual(cards(), [a, d]);
    s.updateEventPayload(m.id, { ...mention, recalledAt: 1 });
    s.updateEventPayload(e.id, { text: "error", level: "error", userAckAt: 1 });
    s.updateEventPayload(task.id, { taskId: "T", status: "done", userAckAt: 1 });
    assert.deepEqual(notices(), []);
    s.updateEventPayload(a.id, { ...approval, decision: "deny" });
    for (const patch of [{ mergedAt: 1 }, { mergedWith: 1 }, { supersededBy: 1 }]) {
      s.updateEventPayload(d.id, { ...diff, ...patch });
      assert.deepEqual(cards(), []);
      s.updateEventPayload(d.id, diff);
      assert.deepEqual(cards(), [d]);
    }
  } finally {
    s.close();
  }
});

test("待办按原事件窗口截断，其他群和其他类型不占名额", () => {
  const s = new Store(":memory:");
  try {
    const m = s.appendEvent({ ...base, kind: "message", payload: mention });
    const a = s.appendEvent({ ...base, kind: "approval", payload: approval });
    const fill = s.db.prepare(`
      WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n < ?)
      INSERT INTO events(group_id,topic_id,kind,payload,created_at)
      SELECT 'g','t',?,'{}',1 FROM seq
    `);
    fill.run(1999, "system");
    fill.run(9999, "artifact");
    s.appendEvent({ ...base, groupId: "other", kind: "message", payload: mention });
    assert.deepEqual(s.listInboxEvents("g", "notices"), [m]);
    assert.deepEqual(s.listInboxEvents("g", "cards"), [a]);
    fill.run(1, "system");
    fill.run(1, "artifact");
    assert.deepEqual(s.listInboxEvents("g", "notices"), []);
    assert.deepEqual(s.listInboxEvents("g", "cards"), []);
  } finally {
    s.close();
  }
});

test("回复只考虑同群同话题、回复前 300 条消息，保留顺序并跟随撤回", () => {
  const s = new Store(":memory:");
  try {
    const first = s.appendEvent({ ...base, kind: "message", payload: mention });
    s.appendEvent({ ...base, topicId: "other", kind: "message", payload: mention });
    s.appendEvent({ ...base, groupId: "other", kind: "message", payload: mention });
    s.appendEvent({ ...base, kind: "system", payload: { level: "error", text: "error" } });
    for (let i = 0; i < 298; i++) s.appendEvent({ ...base, kind: "message", payload: { text: "hi", mentions: [] } });
    const second = s.appendEvent({ ...base, kind: "message", payload: mention });
    const reply = s.appendEvent({ ...base, kind: "message", payload: { text: "ok", mentions: [] } });
    s.appendEvent({ ...base, kind: "message", payload: mention });
    assert.deepEqual(s.pendingMentions("g", "t", reply.id), [first, second]);
    assert.deepEqual(s.pendingMentions("g", "t", reply.id + 1), [second]);
    s.updateEventPayload(second.id, { ...mention, recalledAt: 1 });
    assert.deepEqual(s.pendingMentions("g", "t", reply.id + 1), []);
  } finally {
    s.close();
  }
});

test("文件区保留附件和产物，窗口按全部消息和产物计算", () => {
  const s = new Store(":memory:");
  try {
    const payload = { ...mention, attachments: [{ name: "a", path: "a", size: 1 }] };
    const file = s.appendEvent({ ...base, kind: "message", payload });
    const card = s.appendEvent({ ...base, kind: "artifact", payload: diff });
    s.db.exec(`
      WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n < 9998)
      INSERT INTO events(group_id,topic_id,kind,payload,created_at)
      SELECT 'g','t','message','{"attachments":[]}',1 FROM seq
    `);
    assert.deepEqual(s.fileEvents("g"), [file, card]);
    const last = s.appendEvent({ ...base, kind: "message", payload });
    assert.deepEqual(s.fileEvents("g"), [card, last]);
    s.updateEventPayload(last.id, mention);
    assert.deepEqual(s.fileEvents("g"), [card]);
  } finally {
    s.close();
  }
});
