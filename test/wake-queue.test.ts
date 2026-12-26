import { test } from "node:test";
import assert from "node:assert/strict";
import { enqueueWake, wakeTriggerIds } from "../src/hub/wake-queue.js";
import type { WakeRequest } from "../src/hub/runner.js";

function wake(overrides: Partial<WakeRequest> = {}): WakeRequest {
  return { topicId: "topic-a", reason: "r1", rootId: 7, hops: 1, triggerEventId: 10, kind: "message", ...overrides };
}

test("同话题同消息链的普通唤醒合并触发和原因", () => {
  const queue = [wake()];
  assert.equal(enqueueWake(queue, wake({ reason: "r2", triggerEventId: 11, hops: 3 })), "merged");
  assert.equal(queue.length, 1);
  assert.deepEqual(wakeTriggerIds(queue[0]!), [10, 11]);
  assert.match(queue[0]!.reason, /r1\n另外：r2/);
  assert.equal(queue[0]!.hops, 3);
});

test("重复事件不会再排一轮", () => {
  const queue = [wake({ triggerIds: [10, 11] })];
  assert.equal(enqueueWake(queue, wake({ triggerEventId: 11, reason: "duplicate" })), "duplicate");
  assert.equal(queue.length, 1);
  assert.equal(queue[0]!.reason, "r1");
});

test("主持人通知同话题合并并保留所有触发", () => {
  const queue = [wake({ kind: "host_collect", triggerEventId: 20 })];
  assert.equal(enqueueWake(queue, wake({ kind: "host_task", triggerEventId: 21, reason: "task done", hops: 2 })), "merged");
  assert.equal(queue.length, 1);
  assert.equal(queue[0]!.kind, "host_task");
  assert.deepEqual(wakeTriggerIds(queue[0]!), [20, 21]);
  assert.match(queue[0]!.reason, /task done/);
  assert.equal(queue[0]!.hops, 2);
});

test("不同话题、链路和带完成回调的请求不合并", () => {
  const queue = [wake()];
  assert.equal(enqueueWake(queue, wake({ topicId: "topic-b", triggerEventId: 11 })), "queued");
  assert.equal(enqueueWake(queue, wake({ rootId: 8, triggerEventId: 12 })), "queued");
  assert.equal(enqueueWake(queue, wake({ triggerEventId: 13, onDone() {} })), "queued");
  assert.equal(queue.length, 4);
});

test("批量补叫保留全部新事件，部分重叠也不丢消息", () => {
  const queue = [wake()];
  assert.equal(enqueueWake(queue, wake({ triggerIds: [11, 12], triggerEventId: 12 })), "merged");
  assert.deepEqual(wakeTriggerIds(queue[0]!), [10, 11, 12]);
  assert.equal(enqueueWake(queue, wake({ triggerIds: [12, 13], triggerEventId: 13 })), "merged");
  assert.deepEqual(wakeTriggerIds(queue[0]!), [10, 11, 12, 13]);
});

test("纯回复合并仍可跳过已读，重复通知不会无限追加原因", () => {
  const queue = [wake({ kind: "host_collect" })];
  const reply = () => wake({ kind: "host_collect", triggerEventId: 12, reason: "reply" });
  enqueueWake(queue, reply());
  enqueueWake(queue, reply());
  assert.equal(queue[0]!.kind, "host_collect");
  assert.equal(queue[0]!.reason, "r1\nreply");
});

test("等待账号名额的请求也去重，重叠批次只排尚未接收的消息", () => {
  const queue: WakeRequest[] = [];
  const active = wake();
  assert.equal(enqueueWake(queue, wake(), active), "duplicate");
  assert.equal(enqueueWake(queue, wake({ triggerIds: [11, 10] }), active), "queued");
  assert.deepEqual(wakeTriggerIds(queue[0]!), [11]);
  assert.equal(queue[0]!.triggerEventId, 11);
});

test("用户点名按到达顺序优先，补充消息提升原队列项，保留重跑位置", () => {
  const queue = [wake({ kind: "resume", triggerEventId: null }), wake({ kind: "task", triggerEventId: null }), wake()];
  enqueueWake(queue, wake({ userDirected: true, rootId: 8, triggerEventId: 11 }));
  enqueueWake(queue, wake({ userDirected: true, triggerEventId: 12 }));
  enqueueWake(queue, wake({ userDirected: true, rootId: 9, triggerEventId: 13 }));
  assert.deepEqual(queue.map(q => q.kind), ["resume", "message", "message", "message", "task"]);
  assert.deepEqual(queue.map(wakeTriggerIds), [[], [11], [10, 12], [13], []]);
});

test("同链通知只在准备阶段加入本轮，开始发送后保持独立", () => {
  const active = wake({ kind: "host_collect" });
  const queue: WakeRequest[] = [];
  for (let i = 11; i <= 110; i++)
    assert.equal(enqueueWake(queue, wake({ kind: "host_task", triggerEventId: i, reason: "状态" + i }), active, true), "merged");
  assert.equal(queue.length, 0);
  assert.equal(wakeTriggerIds(active).length, 101);
  assert.match(active.reason, /状态110/);
  assert.equal(enqueueWake(queue, wake({ kind: "host_task", triggerEventId: 111 }), active, false), "queued");
  assert.equal(wakeTriggerIds(active).length, 101);
  assert.equal(enqueueWake(queue, wake({ rootId: 9, triggerEventId: 112 }), active, true), "queued");
});
