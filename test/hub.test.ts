import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hub } from "../src/hub/hub.js";
import type { ApprovalPayload, ArtifactPayload, GroupEvent, MemberDraft, MessagePayload } from "../src/shared/types.js";
import { FakeAdapter, waitFor } from "./fake-adapter.js";

function tmp(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function draft(name: string, over: Partial<MemberDraft> = {}): MemberDraft {
  return { providerId: "fake", name, model: "fake-1", effort: "low", roleIds: ["advisor"], roleExtra: "", permissionTier: "readonly", ...over };
}

async function setup(members: MemberDraft[], opts: { hostIndex?: number; dispatchMode?: "manual" | "confirm" | "auto"; dbPath?: string; rootDir?: string; adapter?: FakeAdapter; maxConcurrent?: number; useGit?: boolean } = {}) {
  process.env.AIWG_WORKSPACES ??= tmp("awg-hub-ws-");
  const adapter = opts.adapter ?? new FakeAdapter();
  const hub = new Hub({
    dbPath: opts.dbPath ?? join(tmp("awg-hub-db-"), "hub.db"),
    adapters: [adapter],
    modelsFile: join(tmp("awg-hub-models-"), "models.json"),
    watchModels: false,
    ...(opts.maxConcurrent ? { maxConcurrentPerProvider: opts.maxConcurrent } : {}),
  });
  await hub.start();
  const events: GroupEvent[] = [];
  hub.onUpdate((u) => {
    if (u.type === "event") events.push(u.event);
    if (u.type === "event_patch") {
      const i = events.findIndex((e) => e.id === u.event.id);
      if (i >= 0) events[i] = u.event;
    }
  });
  const group = await hub.createGroup({
    name: "测试群",
    rootDir: opts.rootDir ?? join(tmp("awg-hub-proj-"), "proj"),
    goal: "做一个小工具",
    dispatchMode: opts.dispatchMode ?? "auto",
    members,
    ...(opts.hostIndex !== undefined ? { hostIndex: opts.hostIndex } : {}),
    ...(opts.useGit !== undefined ? { useGit: opts.useGit } : {}),
  });
  const snap = await hub.getSnapshot(group.id);
  const topicId = snap.topics[0]!.id;
  const idOf = (name: string) => snap.members.find((m) => m.name === name)!.id;
  const messages = () => events.filter((e) => e.kind === "message").map((e) => e.payload as MessagePayload);
  return { hub, adapter, group, topicId, events, idOf, messages };
}

test("建群：新目录自动 git init、补空提交、生成 SPEC，默认话题是主线", async () => {
  const root = join(tmp("awg-hub-proj-"), "新项目");
  const { hub, group, events } = await setup([draft("Astra")], { rootDir: root });
  try {
    assert.ok(existsSync(join(root, ".git")));
    assert.match(readFileSync(join(root, "SPEC.md"), "utf8"), /做一个小工具/);
    const snap = await hub.getSnapshot(group.id);
    assert.equal(snap.topics[0]!.name, "主线");
    assert.match(snap.spec, /做一个小工具/);
    const sys = events.find((e) => e.kind === "system");
    assert.ok(sys && /git init/.test((sys.payload as { text: string }).text));
    await assert.rejects(hub.createGroup({ name: "重复", rootDir: root, goal: "", dispatchMode: "manual", members: [] }), /已经属于群/);
  } finally {
    await hub.close();
  }
});

test("@ 路由：人类 @ 一跳、AI 互相 @ 最多两跳，第三跳不唤醒", async () => {
  const adapter = new FakeAdapter();
  adapter.scripts.set("Astra", async (c) => {
    if (c.prompt.includes("用户在")) await c.tool("post_message", { text: "我来做，@Neon 帮我看接口" });
    else c.say("好的");
  });
  adapter.scripts.set("Neon", async (c) => {
    await c.tool("post_message", { text: "接口没问题 @Astra" });
  });
  const { hub, group, topicId, events, messages } = await setup([draft("Astra"), draft("Neon")], { adapter });
  try {
    await hub.sendMessage(group.id, topicId, "@Astra 开工");
    await waitFor(() => events.some((e) => e.kind === "system" && /跳上限/.test((e.payload as { text: string }).text)), 8000, "跳数上限提示");
    assert.equal(adapter.promptsOf("Astra").length, 1, "Astra 只被人类唤醒一次，Neon 的 @ 是第三跳");
    assert.equal(adapter.promptsOf("Neon").length, 1);
    const neonMsg = events.find((e) => e.kind === "message" && (e.payload as MessagePayload).text.startsWith("接口没问题"))!;
    assert.equal(neonMsg.hops, 2);
    assert.deepEqual((neonMsg.payload as MessagePayload).mentions, ["Astra"]);
    // Astra 这一轮用过 post_message，最后的「好的」不应代发
    assert.ok(!messages().some((m) => m.fallback));
    // Neon 的唤醒提示里能看到 Astra 的消息
    assert.match(adapter.promptsOf("Neon")[0]!, /Astra：我来做/);
  } finally {
    await hub.close();
  }
});

test("没调用 post_message 时用最后的回答代发；没 @ 人时叫醒主持人", async () => {
  const adapter = new FakeAdapter();
  adapter.scripts.set("Opus", async (c) => {
    c.stream("先想一想");
    c.say("中间过程");
    c.say("我是主持人，收到");
  });
  const { hub, group, topicId, events, messages } = await setup([draft("Opus", { roleIds: ["host"] }), draft("Sol")], { adapter, hostIndex: 0 });
  try {
    await hub.sendMessage(group.id, topicId, "大家好");
    await waitFor(() => messages().some((m) => m.fallback), 8000, "代发");
    const fb = messages().find((m) => m.fallback)!;
    assert.equal(fb.text, "我是主持人，收到");
    assert.ok(events.some((e) => e.kind === "worklog" && (e.payload as { text: string }).text === "中间过程"));
    assert.equal(adapter.promptsOf("Sol").length, 0);
  } finally {
    await hub.close();
  }
});

test("写代码的成员：改动自动提交到自己的分支并发 diff 卡，点合并才进主分支", async () => {
  const adapter = new FakeAdapter();
  adapter.scripts.set("Astra", async (c) => {
    c.write("src/hello.txt", "hello\n");
    c.say("写好了 hello");
  });
  const root = join(tmp("awg-hub-proj-"), "proj");
  const { hub, group, topicId, events, idOf } = await setup([draft("Astra", { roleIds: ["implementer"], permissionTier: "workspace", scopeGlobs: ["src/**"] })], {
    adapter,
    rootDir: root,
  });
  try {
    await hub.sendMessage(group.id, topicId, "@Astra 写个 hello");
    await waitFor(() => events.some((e) => e.kind === "artifact"), 10000, "diff 卡");
    const card = events.find((e) => e.kind === "artifact")!;
    const p = card.payload as ArtifactPayload;
    assert.equal(p.type, "diff");
    assert.equal(p.mergeCheck, "clean");
    assert.match(p.diff!, /\+hello/);
    assert.ok(!/超出/.test(p.note ?? ""), "改动在负责范围内，没有越界提示");
    assert.equal(p.note, "写好了 hello", "成员最后的回答当说明");
    assert.equal(existsSync(join(root, "src", "hello.txt")), false, "合并前主目录没有这个文件");
    // Astra 的工作目录在项目之外
    assert.ok(!adapter.log.starts.find((s) => s.name === "Astra")!.cwd.startsWith(root));

    const merged = await hub.mergeArtifact(card.id);
    assert.ok((merged.payload as ArtifactPayload).mergedAt);
    assert.equal(readFileSync(join(root, "src", "hello.txt"), "utf8").replace(/\r/g, ""), "hello\n");
    assert.match(execFileSync("git", ["-C", root, "log", "--oneline", "-1"], { encoding: "utf8" }), /合并 Astra/);
    assert.ok(idOf("Astra"));
  } finally {
    await hub.close();
  }
});

test("同一分支交了新卡，旧卡标为被取代；合并任意一张，分支上其他卡一起标为已合并", async () => {
  const adapter = new FakeAdapter();
  let n = 0;
  adapter.scripts.set("Astra", async (c) => {
    n++;
    c.write(`src/f${n}.txt`, `${n}\n`);
    c.say(`第 ${n} 次改动`);
  });
  const root = join(tmp("awg-hub-proj-"), "proj");
  const { hub, group, topicId, events } = await setup([draft("Astra", { roleIds: ["implementer"], permissionTier: "workspace" })], { adapter, rootDir: root });
  const cards = () => events.filter((e) => e.kind === "artifact");
  try {
    await hub.sendMessage(group.id, topicId, "@Astra 改一处");
    await waitFor(() => cards().length === 1, 10000, "第一张 diff 卡");
    await hub.sendMessage(group.id, topicId, "@Astra 再改一处");
    await waitFor(() => cards().length === 2, 10000, "第二张 diff 卡");
    const [first, second] = cards() as [GroupEvent, GroupEvent];
    assert.equal((first.payload as ArtifactPayload).supersededBy, second.id, "新卡包含旧卡的改动，旧卡被取代");
    assert.equal((second.payload as ArtifactPayload).supersededBy, undefined);

    // 点了旧卡的合并：合并的是整条分支，新卡也算合并了
    await hub.mergeArtifact(first.id);
    assert.equal(readFileSync(join(root, "src", "f2.txt"), "utf8").trim(), "2");
    const after = cards()[1]!.payload as ArtifactPayload;
    assert.ok(after.mergedAt, "同一分支的新卡也标为已合并");
    assert.equal(after.mergedWith, first.id);
    assert.ok(events.some((e) => e.kind === "system" && /另外 1 张改动卡也一起合并了/.test((e.payload as { text: string }).text)));
  } finally {
    await hub.close();
  }
});

test("审批：CLI 权限请求和 request_approval 都变成审批卡，批复后放行", async () => {
  const adapter = new FakeAdapter();
  let cliDecision: string | undefined;
  let mcpResult: string | undefined;
  adapter.scripts.set("Sol", async (c) => {
    cliDecision = await c.cliApproval("rm -rf build");
    mcpResult = await c.tool("request_approval", { action: "npm publish", reason: "发布" });
    c.say("完事");
  });
  const { hub, group, topicId, events } = await setup([draft("Sol", { permissionTier: "exec" })], { adapter });
  try {
    await hub.sendMessage(group.id, topicId, "@Sol 清理一下");
    await waitFor(() => events.some((e) => e.kind === "approval"), 8000, "CLI 审批卡");
    const cli = events.find((e) => e.kind === "approval")!;
    assert.equal((cli.payload as ApprovalPayload).source, "cli");
    await hub.decideApproval(cli.id, "deny");
    await waitFor(() => events.filter((e) => e.kind === "approval").length === 2, 8000, "MCP 审批卡");
    const mcp = events.filter((e) => e.kind === "approval")[1]!;
    assert.equal((mcp.payload as ApprovalPayload).source, "mcp");
    await hub.decideApproval(mcp.id, "allow");
    await waitFor(() => mcpResult !== undefined, 8000, "MCP 审批结果");
    assert.equal(cliDecision, "deny");
    assert.equal(mcpResult, "用户已批准");
    assert.equal((events.find((e) => e.id === cli.id)!.payload as ApprovalPayload).decision, "deny");
  } finally {
    await hub.close();
  }
});

test("急停：打断正在跑的成员、清空排队、冻结后不再唤醒", async () => {
  const adapter = new FakeAdapter();
  adapter.scripts.set("Astra", async (c) => {
    await waitFor(() => c.interrupted, 8000, "被打断");
  });
  const { hub, group, topicId, events } = await setup([draft("Astra")], { adapter });
  try {
    await hub.sendMessage(group.id, topicId, "@Astra 干个长活");
    await hub.sendMessage(group.id, topicId, "@Astra 再排一个");
    await waitFor(() => adapter.promptsOf("Astra").length === 1, 8000, "开始第一轮");
    await hub.emergencyStop(group.id);
    assert.equal((await hub.getSnapshot(group.id)).group.frozen, true);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(adapter.promptsOf("Astra").length, 1, "排队的那一轮被清掉了");
    await hub.sendMessage(group.id, topicId, "@Astra 冻结时叫你");
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(adapter.promptsOf("Astra").length, 1, "冻结时不唤醒");
    assert.ok(events.some((e) => e.kind === "system" && /急停/.test((e.payload as { text: string }).text)));
    await hub.unfreeze(group.id);
    await hub.sendMessage(group.id, topicId, "@Astra 解冻了");
    await waitFor(() => adapter.promptsOf("Astra").length === 2, 8000, "解冻后唤醒");
  } finally {
    await hub.close();
  }
});

test("切换角色不悄悄提权；切成主持人时原主持人变回原角色", async () => {
  const { hub, group, idOf } = await setup([draft("Opus", { roleIds: ["host"] }), draft("Sol", { roleIds: ["reviewer"] })], { hostIndex: 0 });
  try {
    const sol = idOf("Sol");
    const r1 = await hub.updateMember(sol, { roleIds: ["implementer"] });
    assert.equal(r1.needsConfirm, true);
    assert.deepEqual(r1.member.roleIds, ["reviewer"], "没确认前什么都不改");
    assert.equal(r1.member.permissionTier, "readonly");
    const r2 = await hub.updateMember(sol, { roleIds: ["implementer"] }, { confirmEscalation: true });
    assert.deepEqual(r2.member.roleIds, ["implementer"]);
    assert.equal(r2.member.permissionTier, "exec");
    const r3 = await hub.updateMember(sol, { roleIds: ["tester"] });
    assert.equal(r3.member.permissionTier, "workspace", "测试员建议的权限更低，立即降");
    const r4 = await hub.updateMember(sol, { roleIds: ["reviewer"] });
    assert.equal(r4.member.permissionTier, "readonly", "建议权限更低时立即降");

    await hub.updateMember(sol, { roleIds: ["host"] });
    const snap = await hub.getSnapshot(group.id);
    assert.equal(snap.group.hostMemberId, sol);
    assert.deepEqual(snap.members.find((m) => m.name === "Opus")!.roleIds, [], "Opus 原本只是主持人，没有之前的角色");
    await hub.updateMember(idOf("Opus"), { roleIds: ["host"] });
    const snap2 = await hub.getSnapshot(group.id);
    assert.deepEqual(snap2.members.find((m) => m.id === sol)!.roleIds, ["reviewer"], "Sol 变回切换前的评审员");
  } finally {
    await hub.close();
  }
});

test("角色可以复选：角色卡合并几个角色，建议权限取最高；兼职主持人交出主持人后保留别的角色", async () => {
  const { hub, group, idOf } = await setup([draft("Opus", { roleIds: ["host", "architect"] }), draft("Sol", { roleIds: ["reviewer"] })], { hostIndex: 0 });
  try {
    const sol = idOf("Sol");
    const r1 = await hub.updateMember(sol, { roleIds: ["reviewer", "tester"] });
    assert.equal(r1.needsConfirm, true, "测试员建议写工作区，比只读高，要确认");
    const r2 = await hub.updateMember(sol, { roleIds: ["reviewer", "tester", "tester"] }, { confirmEscalation: true });
    assert.deepEqual(r2.member.roleIds, ["reviewer", "tester"], "重复的去掉");
    assert.equal(r2.member.permissionTier, "workspace");
    const card = hub.roleCard(r2.member);
    assert.match(card, /同时担任 2 个角色：评审员、测试员/);
    assert.match(card, /- 你是测试员：/);

    await hub.updateMember(sol, { roleIds: ["reviewer", "tester", "host"] });
    const snap = await hub.getSnapshot(group.id);
    assert.equal(snap.group.hostMemberId, sol);
    assert.deepEqual(snap.members.find((m) => m.name === "Opus")!.roleIds, ["architect"], "Opus 只交出主持人，架构师留着");
  } finally {
    await hub.close();
  }
});

test("主持人派活：确认模式先提议，你确认后才唤醒负责人；亲手派模式拒绝", async () => {
  const adapter = new FakeAdapter();
  let createResult = "";
  adapter.scripts.set("Opus", async (c) => {
    createResult = await c.tool("create_task", { title: "做登录页", owner: "Astra", acceptance: "能登录", scopeGlobs: ["src/login/**"] });
    c.say("已拆好");
  });
  const { hub, group, topicId, idOf } = await setup([draft("Opus", { roleIds: ["host"] }), draft("Astra", { roleIds: ["implementer"], permissionTier: "workspace" })], {
    adapter,
    hostIndex: 0,
    dispatchMode: "confirm",
  });
  try {
    await hub.sendMessage(group.id, topicId, "做登录");
    await waitFor(() => createResult !== "", 8000, "主持人建任务");
    assert.match(createResult, /等用户确认/);
    const task = (await hub.getSnapshot(group.id)).tasks[0]!;
    assert.equal(task.proposed, true);
    assert.equal(task.code, "T-1");
    assert.equal(adapter.promptsOf("Astra").length, 0);
    await hub.confirmTask(task.id, true);
    await waitFor(() => adapter.promptsOf("Astra").length === 1, 8000, "负责人被唤醒");
    assert.match(adapter.promptsOf("Astra")[0]!, /T-1/);
    const astra = (await hub.getSnapshot(group.id)).members.find((m) => m.id === idOf("Astra"))!;
    assert.deepEqual(astra.scopeGlobs, ["src/login/**"]);

    await hub.updateGroup(group.id, { dispatchMode: "manual" });
    createResult = "";
    await hub.sendMessage(group.id, topicId, "@Opus 再拆一个");
    await waitFor(() => createResult !== "", 8000, "亲手派模式下建任务");
    assert.match(createResult, /我亲手派/);
  } finally {
    await hub.close();
  }
});

test("重启后数据还在，成员续接上次的 CLI 会话", async () => {
  const dbPath = join(tmp("awg-hub-db-"), "hub.db");
  const root = join(tmp("awg-hub-proj-"), "proj");
  const a1 = new FakeAdapter();
  const first = await setup([draft("Astra")], { adapter: a1, dbPath, rootDir: root });
  await first.hub.sendMessage(first.group.id, first.topicId, "@Astra 你好");
  await waitFor(() => first.messages().some((m) => m.fallback), 8000, "第一次回复");
  await first.hub.close();

  const a2 = new FakeAdapter();
  const hub = new Hub({ dbPath, adapters: [a2], modelsFile: join(tmp("awg-hub-models-"), "m.json"), watchModels: false });
  await hub.start();
  try {
    const groups = await hub.listGroups();
    assert.equal(groups.length, 1);
    const snap = await hub.getSnapshot(groups[0]!.id);
    assert.ok(snap.events.some((e) => e.kind === "message" && (e.payload as MessagePayload).fallback));
    await hub.sendMessage(snap.group.id, snap.topics[0]!.id, "@Astra 还记得吗");
    await waitFor(() => a2.log.starts.length === 1, 8000, "重启后启动会话");
    assert.equal(a2.log.starts[0]!.resume, `fake-${snap.members[0]!.id}`);
    // 增量里不再出现上次已经看过的消息
    await waitFor(() => a2.promptsOf("Astra").length === 1, 8000, "重启后的唤醒");
    assert.doesNotMatch(a2.promptsOf("Astra")[0]!, /你好/);
  } finally {
    await hub.close();
  }
});

test("同一接入方式有并发上限：名额用完的成员排队等", async () => {
  const adapter = new FakeAdapter();
  let running = 0;
  let peak = 0;
  const slow = async (c: import("./fake-adapter.js").FakeCtx) => {
    running++;
    peak = Math.max(peak, running);
    await new Promise((r) => setTimeout(r, 300));
    running--;
    c.say("好");
  };
  adapter.scripts.set("Astra", slow);
  adapter.scripts.set("Sol", slow);
  const { hub, group, topicId, messages } = await setup([draft("Astra"), draft("Sol")], { adapter, maxConcurrent: 1 });
  try {
    await hub.sendMessage(group.id, topicId, "@Astra @Sol 一起来");
    await waitFor(() => messages().filter((m) => m.fallback).length === 2, 8000, "两人都回复");
    assert.equal(peak, 1);
  } finally {
    await hub.close();
  }
});
test("讨论模式：依次发言能看到前面的人；讨论里 @ 不唤醒；主持人写结论，采纳后进 SPEC 的决议", async () => {
  const adapter = new FakeAdapter();
  for (const name of ["Astra", "Neon"]) {
    adapter.scripts.set(name, async (c) => {
      const round = /第 (\d+)\/2 轮/.exec(c.prompt)?.[1] ?? "?";
      await c.tool("post_message", { text: `${name} 第${round}轮观点 @${name === "Astra" ? "Neon" : "Astra"}` });
    });
  }
  adapter.scripts.set("Sonnet", async (c) => {
    if (c.prompt.includes("conclude_discussion")) await c.tool("conclude_discussion", { conclusion: "共识：用 SQLite。\n分歧：无。" });
    else c.say("收到");
  });
  const { hub, group, topicId, idOf } = await setup([draft("Astra"), draft("Neon"), draft("Sonnet", { roleIds: ["host"] })], { adapter, hostIndex: 2 });
  const states: string[] = [];
  hub.onUpdate((u) => {
    if (u.type === "discussion") states.push(`${u.discussion.status}:${u.discussion.round}`);
  });
  try {
    const d = await hub.startDiscussion(group.id, { parentTopicId: topicId, question: "数据库用什么？", memberIds: [idOf("Astra"), idOf("Neon")], maxRounds: 2, order: "round", earlyStop: false });
    await waitFor(() => states.includes("done:2"), 10000, "讨论结束");
    const snap = await hub.getSnapshot(group.id);
    const done = snap.discussions.find((x) => x.id === d.id)!;
    assert.equal(done.conclusion, "共识：用 SQLite。\n分歧：无。");
    assert.ok(states.indexOf("running:1") < states.indexOf("running:2") && states.includes("concluding:2"));

    // 每人每轮只被叫一次：讨论里的 @ 不额外唤醒，主持人只在写结论时被叫
    assert.equal(adapter.promptsOf("Astra").length, 2);
    assert.equal(adapter.promptsOf("Neon").length, 2);
    assert.equal(adapter.promptsOf("Sonnet").length, 1);
    assert.match(adapter.promptsOf("Neon")[0]!, /Astra 第1轮观点/, "依次发言：Neon 看得到 Astra 刚说的");
    assert.match(adapter.promptsOf("Astra")[1]!, /Neon 第1轮观点/, "第二轮看得到上一轮");

    // 讨论卡在原话题里，结论同步到卡上
    const card = snap.events.find((e) => e.id === done.cardEventId)!;
    assert.equal(card.kind, "discussion");
    assert.equal(card.topicId, topicId);
    assert.equal((card.payload as { conclusion: string }).conclusion, done.conclusion);
    assert.equal(snap.topics.find((t) => t.id === done.topicId)?.discussionId, d.id);
    // 讨论话题末尾也有一张同样的卡，在讨论里就能看到结论
    const end = snap.events.find((e) => e.id === done.endCardEventId);
    assert.ok(end && end.kind === "discussion" && end.topicId === done.topicId, "讨论话题末尾有结论卡");
    assert.equal((end.payload as { conclusion: string }).conclusion, done.conclusion);

    await hub.adoptConclusion(d.id);
    const spec = readFileSync(join(group.rootDir, "SPEC.md"), "utf8");
    const decisions = spec.indexOf("## 决议");
    const entry = spec.indexOf("数据库用什么？");
    assert.ok(decisions >= 0 && entry > decisions && entry < spec.indexOf("## 接口约定"), "结论写在「决议」一节里");
    assert.match(spec, /共识：用 SQLite。/);
    assert.ok((await hub.getSnapshot(group.id)).discussions[0]!.adoptedAt);
  } finally {
    await hub.close();
  }
});

test("讨论模式：主持人没调用工具时用它的回答当结论；叫停会打断并跳过后面的人", async () => {
  const adapter = new FakeAdapter();
  let block = false;
  adapter.scripts.set("Astra", async (c) => {
    if (block) await waitFor(() => c.interrupted, 8000, "被打断");
    else await c.tool("post_message", { text: "Astra 的看法" });
  });
  adapter.scripts.set("Neon", async (c) => c.say("Neon 的看法"));
  adapter.scripts.set("Sonnet", async (c) => c.say("结论：两边都行，先用简单的。"));
  const { hub, group, topicId, idOf } = await setup([draft("Astra"), draft("Neon"), draft("Sonnet", { roleIds: ["host"] })], { adapter, hostIndex: 2 });
  const latest = new Map<string, string>();
  hub.onUpdate((u) => {
    if (u.type === "discussion") latest.set(u.discussion.id, u.discussion.status);
  });
  try {
    const d1 = await hub.startDiscussion(group.id, { parentTopicId: topicId, question: "A 还是 B？", memberIds: [idOf("Astra"), idOf("Neon")], maxRounds: 1, order: "free" });
    await waitFor(() => latest.get(d1.id) === "done", 10000, "第一场讨论结束");
    const s1 = (await hub.getSnapshot(group.id)).discussions.find((x) => x.id === d1.id)!;
    assert.equal(s1.conclusion, "结论：两边都行，先用简单的。");
    // Neon 没调用 post_message，它的回答由 Hub 代发在讨论话题里，但不叫醒任何人
    assert.equal(adapter.promptsOf("Sonnet").length, 1);

    block = true;
    const d2 = await hub.startDiscussion(group.id, { parentTopicId: topicId, question: "要不要拆服务？", memberIds: [idOf("Astra"), idOf("Neon")], maxRounds: 3, order: "round" });
    await waitFor(() => adapter.promptsOf("Astra").length === 2, 8000, "Astra 开始发言");
    await hub.stopDiscussion(d2.id);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(latest.get(d2.id), "stopped");
    assert.equal(adapter.promptsOf("Neon").length, 1, "叫停后 Neon 不会再被叫");
    assert.equal(adapter.promptsOf("Sonnet").length, 1, "叫停后不写结论");
    await assert.rejects(hub.adoptConclusion(d2.id), /还没有结论/);
  } finally {
    await hub.close();
  }
});

test("已读位置按话题记：在别的话题被叫醒后，回到主线还能看到没看过的消息", async () => {
  const adapter = new FakeAdapter();
  adapter.scripts.set("Astra", async (c) => c.say("好"));
  const { hub, group, topicId, idOf } = await setup([draft("Astra")], { adapter });
  try {
    await hub.sendMessage(group.id, topicId, "主线里的一条背景：预算 100 块");
    const side = await hub.createTopic(group.id, "支线", [idOf("Astra")]);
    await hub.sendMessage(group.id, side.id, "@Astra 支线问题");
    await waitFor(() => adapter.promptsOf("Astra").length === 1, 8000, "支线唤醒");
    await new Promise((r) => setTimeout(r, 100));
    await hub.sendMessage(group.id, topicId, "@Astra 回到主线");
    await waitFor(() => adapter.promptsOf("Astra").length === 2, 8000, "主线唤醒");
    assert.match(adapter.promptsOf("Astra")[1]!, /预算 100 块/);
  } finally {
    await hub.close();
  }
});

test("插话：成员在这个话题干活时塞进它这一轮；没在干活时按普通 @ 排队", async () => {
  const adapter = new FakeAdapter();
  let seen: readonly string[] = [];
  adapter.scripts.set("Astra", async (c) => {
    if (c.prompt.includes("干个长活")) {
      await waitFor(() => c.steered.length > 0, 8000, "收到插话");
      seen = [...c.steered];
    }
    c.say("好");
  });
  const { hub, group, topicId, idOf } = await setup([draft("Astra")], { adapter });
  try {
    await hub.sendMessage(group.id, topicId, "@Astra 干个长活");
    await waitFor(() => adapter.promptsOf("Astra").length === 1, 8000, "开始干活");
    await new Promise((r) => setTimeout(r, 50));
    const ev = await hub.steerMember(idOf("Astra"), topicId, "顺便把标题改短");
    assert.equal((ev.payload as MessagePayload).steered, true);
    await waitFor(() => seen.length === 1, 8000, "插话送达");
    assert.match(seen[0]!, /顺便把标题改短/);
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(adapter.promptsOf("Astra").length, 1, "插进去的话不额外排一轮");

    // 没在干活：当普通 @，叫醒一轮
    const ev2 = await hub.steerMember(idOf("Astra"), topicId, "再看一眼");
    assert.ok(!(ev2.payload as MessagePayload).steered);
    await waitFor(() => adapter.promptsOf("Astra").length === 2, 8000, "按普通 @ 唤醒");
  } finally {
    await hub.close();
  }
});

test("讨论提前收场：每轮后主持人判断，「继续」不发到群里，有共识就写结论结束", async () => {
  const adapter = new FakeAdapter();
  for (const name of ["Astra", "Neon"]) adapter.scripts.set(name, async (c) => void (await c.tool("post_message", { text: `${name} 的看法` })));
  let checks = 0;
  adapter.scripts.set("Sonnet", async (c) => {
    if (!c.prompt.includes("是否已经达成共识")) return c.say("收到");
    checks++;
    if (checks === 1) c.say("继续");
    else await c.tool("conclude_discussion", { conclusion: "共识：都同意。" });
  });
  const { hub, group, topicId, idOf, events } = await setup([draft("Astra"), draft("Neon"), draft("Sonnet", { roleIds: ["host"] })], { adapter, hostIndex: 2 });
  const latest = new Map<string, { status: string; round: number }>();
  hub.onUpdate((u) => {
    if (u.type === "discussion") latest.set(u.discussion.id, u.discussion);
  });
  try {
    const d = await hub.startDiscussion(group.id, { parentTopicId: topicId, question: "要不要加缓存？", memberIds: [idOf("Astra"), idOf("Neon")], maxRounds: 4, order: "round" });
    assert.equal(d.earlyStop, true, "默认开");
    await waitFor(() => latest.get(d.id)?.status === "done", 10000, "提前结束");
    assert.equal(latest.get(d.id)!.round, 2, "第 2 轮后收场");
    assert.equal(adapter.promptsOf("Astra").length, 2);
    assert.equal(checks, 2);
    const snap = await hub.getSnapshot(group.id);
    assert.equal(snap.discussions[0]!.conclusion, "共识：都同意。");
    assert.ok(!events.some((e) => e.kind === "message" && (e.payload as MessagePayload).text === "继续"), "「继续」只进工作日志");
    assert.ok(events.some((e) => e.kind === "system" && /第 2 轮就达成了共识/.test((e.payload as { text: string }).text)));
  } finally {
    await hub.close();
  }
});

test("完成任务叫醒主持人：开关打开才叫，同一条消息链最多 3 次", async () => {
  const adapter = new FakeAdapter();
  adapter.scripts.set("Sonnet", async (c) => {
    if (c.prompt.includes("用户在")) await c.tool("create_task", { title: "写 hello", owner: "Astra" });
    else c.say("看到了");
  });
  adapter.scripts.set("Astra", async (c) => {
    if (c.prompt.includes("派给你一个任务")) {
      for (let i = 0; i < 4; i++) await c.tool("update_task", { taskId: "T-1", status: "done" });
    }
    c.say("好");
  });
  const { hub, group, topicId, events } = await setup([draft("Sonnet", { roleIds: ["host"] }), draft("Astra")], { adapter, hostIndex: 0, dispatchMode: "auto" });
  try {
    await hub.updateGroup(group.id, { wakeHostOnTaskDone: true });
    await hub.sendMessage(group.id, topicId, "做个 hello");
    await waitFor(() => adapter.promptsOf("Sonnet").filter((p) => p.includes("标为完成")).length === 3, 10000, "主持人被叫醒 3 次");
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(adapter.promptsOf("Sonnet").filter((p) => p.includes("标为完成")).length, 3, "第 4 次不叫");
    assert.ok(events.some((e) => e.kind === "system" && /已经叫醒主持人 3 次/.test((e.payload as { text: string }).text)));

    // 关掉后不叫
    await hub.updateGroup(group.id, { wakeHostOnTaskDone: false });
    const before = adapter.promptsOf("Sonnet").length;
    await hub.sendMessage(group.id, topicId, "再做一个");
    await waitFor(() => adapter.promptsOf("Astra").length >= 2, 10000, "Astra 第二次干活");
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(adapter.promptsOf("Sonnet").filter((p) => p.includes("标为完成")).length, 3);
    assert.ok(adapter.promptsOf("Sonnet").length === before + 1, "只因为你的消息被叫醒一次");
  } finally {
    await hub.close();
  }
});

test("建群：已有文件可以做成初始提交，SPEC 自动提交；采纳结论也会提交 SPEC", async () => {
  const root = join(tmp("awg-hub-proj-"), "老项目");
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "src", "a.txt"), "旧文件\n");
  const adapter = new FakeAdapter();
  adapter.scripts.set("Sonnet", async (c) => {
    if (c.prompt.includes("conclude_discussion")) await c.tool("conclude_discussion", { conclusion: "就这么定。" });
    else c.say("嗯");
  });
  process.env.AIWG_WORKSPACES ??= tmp("awg-hub-ws-");
  const hub0 = new Hub({ dbPath: join(tmp("awg-hub-db-"), "hub.db"), adapters: [adapter], modelsFile: join(tmp("awg-hub-models-"), "m.json"), watchModels: false });
  await hub0.start();
  try {
    const info = await hub0.inspectDirectory(root);
    assert.deepEqual(info, { exists: true, gitAvailable: true, isGit: false, fileCount: 1, uncommitted: 0 });
    const g = await hub0.createGroup({ name: "老项目", rootDir: root, goal: "", dispatchMode: "manual", members: [draft("Sonnet", { roleIds: ["host"] })], hostIndex: 0, commitExisting: true });
    const tracked = execFileSync("git", ["-C", root, "ls-files"], { encoding: "utf8" });
    assert.match(tracked, /src\/a\.txt/);
    assert.match(tracked, /SPEC\.md/);
    assert.equal(execFileSync("git", ["-C", root, "status", "--porcelain"], { encoding: "utf8" }).trim(), "", "建群后工作区是干净的");
    assert.deepEqual(await hub0.inspectDirectory(root), { exists: true, gitAvailable: true, isGit: true, fileCount: 2, uncommitted: 0 });

    const snap = await hub0.getSnapshot(g.id);
    const d = await hub0.startDiscussion(g.id, { parentTopicId: snap.topics[0]!.id, question: "定不定？", memberIds: [snap.members[0]!.id], maxRounds: 1, order: "round" });
    await waitFor(() => (hub0 as unknown as { store: { getDiscussion(id: string): { status: string } } }).store.getDiscussion(d.id).status === "done", 10000, "讨论结束");
    await hub0.adoptConclusion(d.id);
    assert.match(execFileSync("git", ["-C", root, "log", "-1", "--format=%s"], { encoding: "utf8" }), /SPEC：采纳讨论结论/);
    assert.equal(execFileSync("git", ["-C", root, "status", "--porcelain"], { encoding: "utf8" }).trim(), "");
  } finally {
    await hub0.close();
  }
});

test("每家同时跑几个：默认 1，可调到 3，超出范围拒绝", async () => {
  process.env.AIWG_WORKSPACES ??= tmp("awg-hub-ws-");
  const hub = new Hub({ dbPath: join(tmp("awg-hub-db-"), "hub.db"), adapters: [new FakeAdapter()], modelsFile: join(tmp("awg-hub-models-"), "m.json"), watchModels: false });
  await hub.start();
  try {
    assert.equal((await hub.listProviders())[0]!.maxConcurrent, 1);
    await hub.setProviderConcurrency("fake", 3);
    assert.equal((await hub.listProviders())[0]!.maxConcurrent, 3);
    await assert.rejects(hub.setProviderConcurrency("fake", 4), /1–3/);
    await assert.rejects(hub.setProviderConcurrency("nope", 2), /没有接入方式/);
  } finally {
    await hub.close();
  }
});

test("不建仓库：不 git init，成员直接在项目目录里改，每轮结束列出改了哪些文件", async () => {
  const adapter = new FakeAdapter();
  adapter.scripts.set("Astra", async (c) => {
    c.write("src/new.txt", "新文件");
    // 和原内容长度不同：快照比的是大小和修改时间，同一毫秒里改的也认得出
    c.write("keep.txt", "改过了");
    rmSync(join(c.spec.cwd, "old.txt"));
    // 不建仓库时发 diff 卡没有意义：工具会告诉它改动已经在目录里了
    c.say(await c.tool("share_artifact", { type: "diff", title: "改动", path: "." }));
  });
  adapter.scripts.set("Neon", async (c) => c.say(`我在 ${c.spec.cwd}`));
  const root = join(tmp("awg-hub-proj-"), "plain");
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, "keep.txt"), "原样");
  writeFileSync(join(root, "old.txt"), "要删");
  const { hub, group, topicId, events } = await setup([draft("Astra", { roleIds: ["implementer"], permissionTier: "workspace" }), draft("Neon")], {
    adapter,
    rootDir: root,
    useGit: false,
  });
  try {
    assert.equal(existsSync(join(root, ".git")), false, "没有 git init");
    assert.equal(group.useGit, false);
    assert.match(readFileSync(join(root, "SPEC.md"), "utf8"), /做一个小工具/, "SPEC 照样生成");
    assert.ok(events.some((e) => e.kind === "system" && /不用 git 仓库/.test((e.payload as { text: string }).text)));

    await hub.sendMessage(group.id, topicId, "@Astra 改一下 @Neon 看一下");
    await waitFor(() => events.some((e) => e.kind === "artifact"), 10000, "改动清单卡");
    const card = events.find((e) => e.kind === "artifact")!;
    const p = card.payload as ArtifactPayload;
    assert.equal(p.type, "changes");
    assert.deepEqual(p.files, [
      { path: "keep.txt", change: "modified" },
      { path: "old.txt", change: "deleted" },
      { path: "src/new.txt", change: "added" },
    ]);
    // 改动直接在项目目录里，没有分支
    assert.equal(readFileSync(join(root, "src", "new.txt"), "utf8"), "新文件");
    assert.equal(existsSync(join(root, "old.txt")), false);
    assert.ok(!events.some((e) => e.kind === "artifact" && (e.payload as ArtifactPayload).type === "diff"));
    // 只读成员也直接在项目目录里（没有临时副本）
    assert.equal(adapter.log.starts.find((x) => x.name === "Neon")!.cwd, root);
    assert.equal(adapter.log.starts.find((x) => x.name === "Astra")!.cwd, root);
  } finally {
    await hub.close();
  }
});

test("附件：存进数据目录、文件名清理去重、成员的唤醒提示里有路径；只能打开附件目录里的文件", async () => {
  const adapter = new FakeAdapter();
  adapter.scripts.set("Astra", async (c) => c.say("收到"));
  const dbDir = tmp("awg-hub-db-");
  const { hub, group, topicId } = await setup([draft("Astra")], { adapter, dbPath: join(dbDir, "hub.db"), dispatchMode: "manual" });
  try {
    const bytes = (s: string) => new TextEncoder().encode(s);
    const ev = await hub.sendMessage(group.id, topicId, "@Astra 看看这两个文件", [
      { name: "..\\..\\evil:name?.txt", mime: "text/plain", data: bytes("hello") },
      { name: "evil_name_.txt", data: bytes("second") },
      { name: "CON", data: bytes("x") },
    ]);
    const atts = (ev.payload as MessagePayload).attachments!;
    assert.deepEqual(atts.map((a) => a.name), ["evil_name_.txt", "evil_name_ (2).txt", "_CON"]);
    for (const a of atts) {
      assert.ok(a.path.startsWith(join(dbDir, "attachments", group.id)), a.path);
      assert.ok(existsSync(a.path));
    }
    assert.equal(readFileSync(atts[0]!.path, "utf8"), "hello");
    assert.equal(atts[0]!.size, 5);

    await waitFor(() => adapter.promptsOf("Astra").length === 1, 8000, "Astra 被唤醒");
    const prompt = adapter.promptsOf("Astra")[0]!;
    assert.ok(prompt.includes(`附件：evil_name_.txt（5 B）${atts[0]!.path}`), prompt);

    // 只发附件也行；空消息不行
    const only = await hub.sendMessage(group.id, topicId, "", [{ name: "a.png", mime: "image/png", data: bytes("png") }]);
    assert.equal((only.payload as MessagePayload).text, "");
    await assert.rejects(hub.sendMessage(group.id, topicId, "  "), /不能为空/);
    // 超限
    const many = Array.from({ length: 11 }, (_, i) => ({ name: `f${i}.txt`, data: bytes("x") }));
    await assert.rejects(hub.sendMessage(group.id, topicId, "多", many), /最多带 10 个/);

    // 打开：附件目录外的路径一律拒绝；测试里没有 openPath
    await assert.rejects(hub.openAttachment(join(dbDir, "hub.db")), /只能打开群里上传的附件/);
    await assert.rejects(hub.openAttachment(join(dbDir, "attachments", "..", "hub.db")), /只能打开群里上传的附件/);
    await assert.rejects(hub.openAttachment(atts[0]!.path), /当前环境不能打开文件/);
  } finally {
    await hub.close();
  }
});
