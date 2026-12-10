import { test } from "node:test";
import assert from "node:assert/strict";
import { collectMilestones } from "../src/shared/milestones.js";
import type { ArtifactPayload, Discussion, GroupEvent, Task } from "../src/shared/types.js";

const art = (id: number, p: Partial<ArtifactPayload>, createdAt = id * 1000): GroupEvent =>
  ({ id, groupId: "g", topicId: "t1", memberId: "m-astra", kind: "artifact", payload: { type: "diff", title: `卡 ${id}`, path: "a.ts", ...p }, createdAt }) as GroupEvent;

const task = (id: string, over: Partial<Task>): Task => ({
  id,
  groupId: "g",
  topicId: "t1",
  code: `T-${id}`,
  title: `任务 ${id}`,
  ownerId: "m-neon",
  status: "done",
  acceptance: "",
  scopeGlobs: [],
  assignedBy: null,
  proposed: false,
  createdAt: 1,
  updatedAt: 1,
  ...over,
});

test("成果：只收落地了的，按落地时间新的在前", () => {
  const events = [
    art(1, { mergedAt: 50_000, stat: "a.ts | 3 ++-\n1 个文件 +2 −1" }),
    art(2, {}), // 还没合并
    art(3, { mergedAt: 51_000, mergedWith: 1 }), // 随卡 1 一起合并的，不重复算
    art(4, { type: "changes", files: [{ path: "src/x.ts", change: "modified" }, { path: "src/y.ts", change: "added" }] }, 40_000),
    art(5, { type: "changes", files: [] }), // 什么都没改
    art(6, { type: "file", title: "SPEC.md" }), // 分享的文件不算
  ];
  const tasks = [
    task("1", { updatedAt: 45_000, acceptance: "能登录" }),
    task("2", { status: "doing" }),
    task("3", { cancelled: true }),
    task("4", { proposed: true }),
  ];
  const discussions = [
    { id: "d1", groupId: "g", topicId: "t2", question: "轮询还是推送？", conclusion: "先轮询", adoptedAt: 60_000 },
    { id: "d2", groupId: "g", topicId: "t2", question: "要不要离线？", conclusion: "要", adoptedAt: null },
  ] as unknown as Discussion[];

  const out = collectMilestones({ events, tasks, discussions });
  assert.deepEqual(
    out.map((m) => [m.kind, m.key, m.at]),
    [
      ["conclusion", "cd1", 60_000],
      ["merge", "m1", 50_000],
      ["task", "t1", 45_000],
      ["changes", "f4", 40_000],
    ],
  );
  assert.equal(out[1]!.detail, "1 个文件 +2 −1");
  assert.equal(out[1]!.eventId, 1);
  assert.equal(out[2]!.memberId, "m-neon");
  assert.equal(out[2]!.detail, "验收条件：能登录");
  assert.equal(out[3]!.detail, "src/x.ts 等 2 个文件");
  assert.equal(out[0]!.memberId, null);
});
