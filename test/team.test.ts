import { test } from "node:test";
import assert from "node:assert/strict";
import { digestWithIds } from "../src/hub/context.js";
import { addUsage, memoryText, MEMORY_LIMIT, planRoute } from "../src/shared/team.js";
import type { GroupEvent, Member, Group, TeamNote, Topic } from "../src/shared/types.js";

test("限量记忆按范围、命中词和时间排序，超长列表仍在预算内", () => {
  const notes: TeamNote[] = Array.from({ length: 40 }, (_, i) => ({
    id: String(i), kind: "约定", text: "x".repeat(390) + i, updatedAt: i,
  }));
  notes.push({ id: "topic", text: "话题优先", kind: "进度", topicId: "a", updatedAt: 0 },
    { id: "match", text: "精确命中", kind: "避坑", keyword: "API", updatedAt: 0 },
    { id: "other", text: "私密", topicId: "b", kind: "决策", updatedAt: 100 });
  const out = memoryText(notes, "a", "api");
  assert.ok(out.length <= MEMORY_LIMIT);
  assert.match(out, /^- 避坑 · 精确命中\n- 进度 · 话题优先/);
  assert.doesNotMatch(out, /私密/);
  assert.doesNotMatch(memoryText(notes, "a", ""), /精确命中/);
  assert.equal(notes[0]!.id, "0");
});

test("缺失用量与缓存独立计算，不把缓存重复计入输入，也不从输入强行扣除", () => {
  const b = addUsage(undefined, { inputTokens: 5, outputTokens: 2, cachedInputTokens: 30 }, 42);
  assert.deepEqual(addUsage(b, undefined, 40), { input: 5, output: 2, cached: 30, turns: 2, unknown: 1, promptChars: 82 });
  assert.equal(b.turns, 1);
});

test("分流矩阵：只有公开话题的未点名只读请求能离开主持人", () => {
  const group = { adaptive: true, hostMemberId: "h", dispatchMode: "confirm" } as Group;
  const topic = { memberIds: null } as Topic;
  const host = { id: "h", roleIds: ["host"] } as Member;
  for (const [text, role] of [["审查方案", "reviewer"], ["调研选型", "researcher"], ["这是什么？", "advisor"]] as const) {
    for (const permissionTier of ["readonly", "workspace", "exec"] as const) {
      const members = [host, { id: "x", roleIds: [role], permissionTier } as Member];
      const plan = planRoute(group, topic, members, text, new Set());
      assert.equal(plan?.memberId, permissionTier === "readonly" ? "x" : "h");
      assert.equal(plan?.suggestedId, permissionTier === "readonly" ? undefined : "x");
      assert.equal(planRoute(group, topic, members, text, new Set(["x"])), undefined);
      assert.equal(planRoute(group, topic, members, text + "并修改", new Set())?.memberId, "h");
      for (const [g, t, q] of [
        [{ ...group, frozen: true }, topic, text], [{ ...group, adaptive: false }, topic, text],
        [group, { ...topic, memberIds: ["x", "h"] }, text], [group, { ...topic, discussionId: "d" }, text],
        [group, topic, "@人 " + text], [group, topic, "#1 " + text],
      ] as const) assert.equal(planRoute(g, t as Topic, members, q, new Set()), undefined);
    }
  }
});

test("精简摘要：200 组混合事件中，只有非触发的自动批准记录可折叠", () => {
  const base = { memberId: "m", topicId: "t", groupId: "g", hops: 0, rootId: null, createdAt: 0 };
  for (let seed = 1; seed <= 200; seed++) {
    const events: GroupEvent[] = Array.from({ length: 1 + seed % 85 }, (_, j) => {
      const id = j + 1;
      const k = (seed * 7 + j * 3) % 8;
      if (k === 0) return { ...base, id, kind: "message", memberId: null, payload: { text: "用户", mentions: [] } };
      if (k === 1) return { ...base, id, kind: "task_update", payload: { taskId: "T-1", status: "review" } };
      return { ...base, id, kind: "approval", payload: { source: "cli", action: "检查", detail: "", auto: k >= 4,
        decision: k === 2 ? undefined : k === 3 ? "deny" : "allow" } };
    });
    const must = [events[0]!, events.at(-1)!];
    const original = digestWithIds(events, "self", () => "成员", must);
    const compact = digestWithIds(events, "self", () => "成员", must, true);
    for (const e of must) assert.ok(compact.ids.has(e.id));
    for (const e of events) {
      if (!original.ids.has(e.id) || compact.ids.has(e.id)) continue;
      assert.ok(e.kind === "approval" && "auto" in e.payload && e.payload.auto && e.payload.decision === "allow");
    }
    assert.ok(compact.text.length <= original.text.length);
  }
});

test("摘要：叫醒你的长消息给全文，其他长消息截短并说明怎么看全文", () => {
  const base = { topicId: "t", groupId: "g", hops: 0, rootId: null, createdAt: 0 };
  const long = (tag: string) => tag + "甲".repeat(1500) + "【结尾】";
  const events: GroupEvent[] = [
    { ...base, id: 7, memberId: "a", kind: "message", payload: { text: long("旁人"), mentions: [] } },
    { ...base, id: 8, memberId: "b", kind: "message", payload: { text: long("叫你"), mentions: ["self"] } },
  ];
  const { text } = digestWithIds(events, "self", (id) => id ?? "用户", [events[1]!]);
  const [other, trigger] = text.split("\n");
  assert.match(other!, /^#7 a：旁人甲+…（截断，共 1506 字；要看全文用 read_history\(since=6, limit=1\)）$/);
  assert.ok(trigger!.startsWith("#8 b：叫你") && trigger!.endsWith("【结尾】"), "叫醒你的消息不截断");
});

test("SPEC 精确去重只修改请求视图，版本变化、伪造标题和用户插话不会丢失", async () => {
  const { buildWakePrompt, verifyPrompt } = await import("../src/hub/context.js");
  const { compactSpecs } = await import("../src/adapters/api/neutral.js");
  const core: TeamNote[] = [{ id: "1", kind: "约定", updatedAt: 1, text: "必须保留", priority: "P0" }];
  const create = (spec: string) => {
    const text = buildWakePrompt({ core, member: { providerId: "fake" } as Member, roleCard: "角色", spec, includeFullSpec: true, digest: "必须保留", tasks: [], reason: "检查", topicName: "主线", workspaceNote: "" });
    const specSpan = verifyPrompt(text, core, "角色", spec, true);
    assert.throws(() => verifyPrompt(text.replace("必须保留", ""), core, "角色", spec, true));
    assert.throws(() => verifyPrompt(text.replace(spec, spec.slice(0, -1)), core, "角色", spec, true));
    return { role: "user" as const, turnStart: true, text, specSpan };
  };
  const spec = "🧅".repeat(10000) + "\r\n[增量]\n尾部重要  ";
  const a = create(spec);
  const b = create(spec + "改");
  const steer = { role: "user" as const, text: "[SPEC.md]\n" + spec };
  const history = [a, b, steer, a];
  const view = compactSpecs(history);
  assert.equal(view[3], a);
  assert.equal(view[1], b);
  assert.equal(view[2], steer);
  assert.ok(view[0]!.role === "user" && view[0]!.text.length < a.text.length);
  assert.equal((view[0] as typeof a).text.replace(/（此版本.*?。）/, spec), a.text);
  assert.equal(compactSpecs([a, b])[0], a);
  assert.equal(history[0], a);
});

test("默认唤醒只引用 SPEC，不把整份项目文档塞进每轮上下文", async () => {
  const { buildWakePrompt } = await import("../src/hub/context.js");
  const spec = "内部项目细节".repeat(20_000);
  const base = {
    member: { providerId: "fake" } as Member,
    roleCard: "主持人",
    spec,
    digest: "请处理 T-1",
    tasks: [],
    reason: "有任务待处理",
    topicName: "主线",
    workspaceNote: "",
  };

  const compact = buildWakePrompt(base);
  assert.ok(compact.length < 2_000, "默认提示应保持短小");
  assert.ok(!compact.includes("内部项目细节"));
  assert.match(compact, /read_spec/);

  const full = buildWakePrompt({ ...base, includeFullSpec: true });
  assert.ok(full.includes(spec), "显式要求全文时仍可完整注入");
});

test("分流：要动手的问句不交给只读成员；只读成员被告知找主持人；建议的成员写进主持人提示", () => {
  const group = { adaptive: true, hostMemberId: "h", dispatchMode: "confirm" } as Group;
  const topic = { memberIds: null } as Topic;
  const host = { id: "h", name: "Lead", roleIds: ["host"] } as Member;
  const ro = { id: "x", name: "Sage", roleIds: ["advisor"], permissionTier: "readonly" } as Member;
  const members = [host, ro];
  for (const text of ["能把首页按钮改成蓝色吗？", "帮我看看为什么跑不起来", "可以加一个导出按钮吗？", "给我写个脚本是什么难度？"])
    assert.equal(planRoute(group, topic, members, text, new Set()), undefined, text);
  const plan = planRoute(group, topic, members, "样本内百分位秩啥意思", new Set());
  assert.equal(plan?.memberId, "x");
  assert.match(plan!.instruction, /@Lead/);
  assert.equal(planRoute(group, topic, members, "这样行吗？", new Set()), undefined, "光有问号不算答疑");
  const writer = { ...ro, permissionTier: "workspace" } as Member;
  const hostPlan = planRoute(group, topic, [host, writer], "这个指标是什么意思", new Set());
  assert.equal(hostPlan?.memberId, "h");
  assert.match(hostPlan!.instruction, /Sage/);
});
