import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/hub/store.js";
import { DatabaseSync } from "node:sqlite";
import { Hub } from "../src/hub/hub.js";
import type { ApprovalPayload, ArtifactPayload, GroupEvent, MemberDraft, MessagePayload } from "../src/shared/types.js";
import { FakeAdapter, waitFor } from "./fake-adapter.js";

function tmp(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function draft(name: string, over: Partial<MemberDraft> = {}): MemberDraft {
  return { providerId: "fake", name, model: "fake-1", effort: "low", roleIds: ["advisor"], roleExtra: "", permissionTier: "readonly", ...over };
}

async function setup(members: MemberDraft[], opts: { turnMinuteMs?:number; hostIndex?: number; dispatchMode?: "manual" | "confirm" | "auto"; dbPath?: string; rootDir?: string; adapter?: FakeAdapter; ccHome?: string; maxConcurrent?: number; useGit?: boolean; confirmRules?: import("../src/hub/hub.js").HubOptions["confirmRules"] } = {}) {
  process.env.AIWG_WORKSPACES ??= tmp("awg-hub-ws-");
  const adapter = opts.adapter ?? new FakeAdapter();
  const hub = new Hub({
    dbPath: opts.dbPath ?? join(tmp("awg-hub-db-"), "hub.db"),
    confirmRules: opts.confirmRules,
    adapters: [adapter],
    ...(opts.ccHome ? { ccHome: opts.ccHome, personalConfigFiles: () => [join(opts.ccHome!, "rules.md"), join(opts.ccHome!, "config")] } : {}),
    modelsFile: join(tmp("awg-hub-models-"), "models.json"),
    watchModels: false,
    turnMinuteMs:opts.turnMinuteMs,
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
    assert.equal(group.hopLimit, 3, "新群默认 3 跳");
    await hub.updateGroup(group.id, { hopLimit: 2 });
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

    // 审查用的完整 diff：没截断时就是卡上的
    assert.deepEqual(await hub.fullArtifactDiff(card.id), { diff: p.diff, truncated: false });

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
    assert.match(hub.updateBlocker() ?? "", /审批/);
    const cli = events.find((e) => e.kind === "approval")!;
    assert.equal((cli.payload as ApprovalPayload).source, "cli");
    await hub.decideApproval(cli.id, "deny");
    await waitFor(() => events.filter((e) => e.kind === "approval").length === 2, 8000, "MCP 审批卡");
    assert.match(hub.updateBlocker() ?? "", /审批/);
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
    // 任务范围不再写进成员本身（SPEC #15），只在任务进行中生效，唤醒提示的任务里能看到
    assert.deepEqual(astra.scopeGlobs, []);
    assert.deepEqual(hub.effectiveScope(astra), ["src/login/**"]);
    assert.match(adapter.promptsOf("Astra")[0]!, /只改负责范围内的文件：src\/login\/\*\*/);

    await hub.updateGroup(group.id, { dispatchMode: "manual" });
    createResult = "";
    await hub.sendMessage(group.id, topicId, "@Opus 再拆一个");
    await waitFor(() => createResult !== "", 8000, "亲手派模式下建任务");
    assert.match(createResult, /我亲手派/);
  } finally {
    await hub.close();
  }
});

test("取消任务：主持人取消自己派的，在做的负责人被插话叫停；用户派的主持人取消不了；没开工的直接丢掉排队", async () => {
  const adapter = new FakeAdapter();
  let cancelResult = "";
  let foreignResult = "";
  let astraSteers: readonly string[] = [];
  adapter.scripts.set("Opus", async (c) => {
    if (c.prompt.includes("取消 T-1")) {
      cancelResult = await c.tool("cancel_task", { taskId: "T-1", reason: "需求变了" });
      foreignResult = await c.tool("cancel_task", { taskId: "T-2" });
    } else if (c.prompt.includes("做登录")) await c.tool("create_task", { title: "做登录页", owner: "Astra" });
    c.say("好");
  });
  adapter.scripts.set("Astra", async (c) => {
    if (!c.prompt.includes("派给你一个任务：T-1")) return c.say("收到");
    await c.tool("update_task", { taskId: "T-1", status: "doing" });
    await waitFor(() => c.steered.length > 0, 8000, "Astra 收到取消的插话");
    astraSteers = c.steered;
    c.say("停下了");
  });
  const { hub, group, topicId, events } = await setup([draft("Opus", { roleIds: ["host"] }), draft("Astra", { roleIds: ["implementer"], permissionTier: "workspace" })], {
    adapter,
    hostIndex: 0,
    dispatchMode: "auto",
    maxConcurrent: 2,
  });
  const taskOf = async (code: string) => (await hub.getSnapshot(group.id)).tasks.find((t) => t.code === code)!;
  const said = (re: RegExp) => events.some((e) => e.kind === "system" && re.test((e.payload as { text: string }).text));
  try {
    await hub.sendMessage(group.id, topicId, "做登录");
    await waitFor(() => adapter.promptsOf("Astra").length === 1, 8000, "Astra 接到 T-1");
    const t1 = await taskOf("T-1");
    await waitFor(() => events.some((e) => e.kind === "task_update"), 8000, "Astra 开工");
    // 用户派的、没指派的 T-2；派给 Astra 的 T-3 在排队（Astra 正忙），马上取消
    const t2 = await hub.createTask(group.id, { topicId, title: "写文档", ownerId: null, acceptance: "", scopeGlobs: [] });
    const t3 = await hub.createTask(group.id, { topicId, title: "改样式", ownerId: t1.ownerId, acceptance: "", scopeGlobs: [] });
    await hub.cancelTask(t3.id);
    assert.equal((await taskOf("T-3")).cancelled, true);
    assert.ok(said(/你取消了任务 T-3「改样式」/));

    await hub.sendMessage(group.id, topicId, "@Opus 取消 T-1");
    await waitFor(() => foreignResult !== "", 8000, "主持人取消任务");
    assert.match(cancelResult, /T-1 已取消，已通知 Astra 停下/);
    assert.match(foreignResult, /T-2 是用户派的，你只能取消自己派出的任务/);
    assert.equal((await taskOf("T-1")).cancelled, true);
    assert.equal((await taskOf("T-2")).cancelled, undefined);
    assert.ok(said(/Opus 取消了任务 T-1「做登录页」：需求变了/));
    await waitFor(() => astraSteers.length > 0, 8000, "插话送到");
    assert.match(astraSteers[0]!, /主持人 Opus 取消了任务 T-1「做登录页」，原因：需求变了/);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(adapter.promptsOf("Astra").length, 1, "插话已经送到，不用再叫醒；T-3 的排队也丢掉了");
    assert.ok(!adapter.promptsOf("Astra").some((p) => p.includes("T-3")));

    await hub.cancelTask(t2.id);
    assert.equal((await taskOf("T-2")).cancelled, true);
    await assert.rejects(hub.cancelTask(t2.id), /已经取消了/);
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

test("任务通知合并：完成与卡住状态快速变化时合并给主持人，关闭开关后不再叫", async () => {
  const adapter = new FakeAdapter();
  adapter.scripts.set("Sonnet", async (c) => {
    if (c.prompt.includes("用户在")) await c.tool("create_task", { title: "写 hello", owner: "Astra" });
    else c.say("看到了");
  });
  adapter.scripts.set("Astra", async (c) => {
    if (c.prompt.includes("派给你一个任务")) {
      // 连续状态变化产生多条后台通知，主持人排队时合并处理
      for (const status of ["done", "done", "blocked", "done", "blocked"]) await c.tool("update_task", { taskId: "T-1", status });
    }
    c.say("好");
  });
  const { hub, group, topicId, events } = await setup([draft("Sonnet", { roleIds: ["host"] }), draft("Astra")], { adapter, hostIndex: 0, dispatchMode: "auto" });
  const hostWakes = () => adapter.promptsOf("Sonnet").filter((p) => /标为(完成|卡住)/.test(p)).length;
  try {
    assert.equal(group.wakeHostOnTaskDone, true, "有主持人的新群默认打开");
    await hub.sendMessage(group.id, topicId, "做个 hello");
    await waitFor(() => hostWakes() >= 1, 10000, "主持人收到任务状态通知");
    await waitFor(() => {
      const updates = events.filter(e => e.kind === "task_update");
      const last = updates.at(-1);
      return !!last && events.some(e => e.kind === "message" && (e.payload as MessagePayload).text === "好") &&
        events.some(e => e.kind === "message" && (e.payload as MessagePayload).replyTo?.includes(last.id));
    }, 10000, "已处理最后一次状态变化");
    assert.ok(hostWakes() < 3, "排队期间的多条状态通知合并为更少的主持人唤醒");

    // 关掉后不叫
    await hub.updateGroup(group.id, { wakeHostOnTaskDone: false });
    const before = adapter.promptsOf("Sonnet").length;
    const hostBefore = hostWakes();
    await hub.sendMessage(group.id, topicId, "再做一个");
    await waitFor(() => adapter.promptsOf("Astra").length >= 2, 10000, "Astra 第二次干活");
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(hostWakes(), hostBefore, "关闭后不再因成员任务状态唤醒");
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

test("重复唤醒：排队时已经在上一轮提示里看过的 @ 不再跑；同一条链上的多个 @ 并成一轮", async () => {
  const adapter = new FakeAdapter();
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let astraTurns = 0;
  adapter.scripts.set("Astra", async (c) => {
    astraTurns++;
    if (astraTurns === 1) await gate;
    c.say(`第 ${astraTurns} 次回复`);
  });
  const { hub, group, topicId, messages } = await setup([draft("Astra")], { adapter });
  try {
    await hub.sendMessage(group.id, topicId, "@Astra 一");
    await waitFor(() => astraTurns === 1, 8000, "第一轮开跑");
    // 第一轮跑着的时候又来了两条（两条不同的人类消息，各自一条链）
    await hub.sendMessage(group.id, topicId, "@Astra 二");
    await hub.sendMessage(group.id, topicId, "@Astra 三");
    release();
    await waitFor(() => messages().filter((m) => m.fallback).length >= 2, 8000, "两次回复");
    await new Promise((r) => setTimeout(r, 300));
    // 第二轮的提示里已经有「二」和「三」：第三次唤醒跳过
    assert.equal(adapter.promptsOf("Astra").length, 2);
    assert.match(adapter.promptsOf("Astra")[1]!, /二[\s\S]*三/);
    assert.equal(messages().filter((m) => m.fallback).length, 2);
  } finally {
    await hub.close();
  }

  // 同一条链：Neon 一轮里 @ 了 Astra 两次，Astra 正忙，两次并成一轮
  const a2 = new FakeAdapter();
  let release2!: () => void;
  const gate2 = new Promise<void>((r) => (release2 = r));
  let turns2 = 0;
  a2.scripts.set("Astra", async (c) => {
    turns2++;
    if (turns2 === 1) await gate2;
    c.say("好");
  });
  a2.scripts.set("Neon", async (c) => {
    // 先让 Astra 读完首轮提示，否则两条消息可能在首轮就已经送达。
    await waitFor(() => turns2 === 1, 8000, "Astra 已进入首轮");
    await c.tool("post_message", { text: "@Astra 先看接口" });
    await c.tool("post_message", { text: "@Astra 再看文档" });
  });
  const s2 = await setup([draft("Astra"), draft("Neon")], { adapter: a2, maxConcurrent: 2 });
  try {
    await s2.hub.sendMessage(s2.group.id, s2.topicId, "@Astra @Neon 开工");
    await waitFor(() => s2.messages().some((m) => m.text === "@Astra 再看文档"), 8000, "Neon 发完");
    release2();
    await waitFor(() => turns2 === 2, 8000, "Astra 第二轮");
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(a2.promptsOf("Astra").length, 2, "Neon 的两次 @ 合成一轮");
    const p = a2.promptsOf("Astra")[1]!;
    assert.match(p, /先看接口/);
    assert.match(p, /再看文档/);
    assert.match(p, /另外：/);
  } finally {
    await s2.hub.close();
  }
});

test("@ 解析：代发的回答、代码和引用里的 @ 不叫人；分享产物不吞总结", async () => {
  const adapter = new FakeAdapter();
  adapter.scripts.set("Astra", async (c) => {
    await c.tool("post_message", { text: "示例：\n```\n@Neon 不该被叫\n```\n行内 `@Neon` 也不算\n> @Neon 引用也不算" });
  });
  adapter.scripts.set("Sol", async (c) => {
    await c.tool("share_artifact", { type: "file", title: "说明", path: "README.md" });
    c.say("总结：我已经和 @Neon 对过了");
  });
  const { hub, group, topicId, messages } = await setup([draft("Astra"), draft("Neon"), draft("Sol")], { adapter });
  try {
    await hub.sendMessage(group.id, topicId, "@Astra 举个例子");
    await waitFor(() => messages().some((m) => m.text.startsWith("示例")), 8000, "Astra 发言");
    await hub.sendMessage(group.id, topicId, "@Sol 写说明");
    // 分享了产物但没用 post_message 发总结：总结照常代发
    await waitFor(() => messages().some((m) => m.fallback), 8000, "总结代发");
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(messages().find((m) => m.fallback)!.text, "总结：我已经和 @Neon 对过了");
    assert.equal(adapter.promptsOf("Neon").length, 0, "代码、引用和代发正文里的 @ 都没叫醒 Neon");
  } finally {
    await hub.close();
  }
});

test("CLI 出错：厂商繁忙且还没动手时自动重试；已经发过言就不重跑", async () => {
  const { CLI_RETRY_DELAYS_MS } = await import("../src/hub/runner.js");
  const saved = [...CLI_RETRY_DELAYS_MS];
  CLI_RETRY_DELAYS_MS.splice(0, CLI_RETRY_DELAYS_MS.length, 20, 20);
  const adapter = new FakeAdapter();
  let astra = 0;
  adapter.scripts.set("Astra", async (c) => {
    astra++;
    if (astra === 1) return c.fail("API Error: 529 overloaded_error");
    c.say("这次好了");
  });
  let neon = 0;
  adapter.scripts.set("Neon", async (c) => {
    neon++;
    await c.tool("post_message", { text: "我先改了一半" });
    c.fail("API Error: 529 overloaded_error");
  });
  const { hub, group, topicId, events, messages } = await setup([draft("Astra"), draft("Neon")], { adapter });
  const sys = () => events.filter((e) => e.kind === "system").map((e) => (e.payload as { text: string }).text);
  try {
    await hub.sendMessage(group.id, topicId, "@Astra 开工");
    await waitFor(() => messages().some((m) => m.text === "这次好了"), 8000, "重试成功");
    assert.equal(astra, 2);
    assert.ok(sys().some((t) => /自动重试（第 1\/2 次/.test(t)));
    await hub.sendMessage(group.id, topicId, "@Neon 开工");
    await waitFor(() => sys().some((t) => /没有自动重跑/.test(t)), 8000, "不重跑提示");
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(neon, 1, "发过言的一轮出错后不重跑");
  } finally {
    CLI_RETRY_DELAYS_MS.splice(0, CLI_RETRY_DELAYS_MS.length, ...saved);
    await hub.close();
  }
});

test("全部审批自动通过：写代码成员直接批准并留记录；只读成员照常等；急停关掉且解冻不恢复", async () => {
  const adapter = new FakeAdapter();
  const decisions: Record<string, string> = {};
  adapter.scripts.set("Astra", async (c) => {
    decisions.astraCli = await c.cliApproval("Bash");
    decisions.astraMcp = await c.tool("request_approval", { action: "联网装依赖", reason: "npm install zod" });
  });
  adapter.scripts.set("Neon", async (c) => {
    decisions.neon = await c.cliApproval("Bash");
  });
  const { hub, group, topicId, events } = await setup([draft("Astra", { roleIds: ["implementer"], permissionTier: "workspace" }), draft("Neon")], {
    adapter,
    maxConcurrent: 2,
  });
  const approvals = () => events.filter((e) => e.kind === "approval").map((e) => ({ id: e.id, memberId: e.memberId, ...(e.payload as ApprovalPayload) }));
  try {
    await hub.updateGroup(group.id, { autoApprove: true });
    await hub.sendMessage(group.id, topicId, "@Astra @Neon 开工");
    await waitFor(() => decisions.astraMcp !== undefined && approvals().length === 3, 8000, "三张审批卡");
    assert.equal(decisions.astraCli, "allow");
    assert.match(decisions.astraMcp!, /allow|批准|通过/);
    const astraCards = approvals().filter((a) => a.source === "cli" || a.source === "mcp").filter((a) => a.auto);
    assert.equal(astraCards.length, 2);
    const logs = events.filter((e) => e.kind === "system").map((e) => (e.payload as { text: string }).text);
    assert.ok(logs.some((t) => /自动通过 #\d+：Astra 的「Bash/.test(t)));
    // Neon 只读：卡片还在等你
    const neonCard = approvals().find((a) => !a.auto && !a.decision)!;
    assert.ok(neonCard);
    assert.equal(decisions.neon, undefined);
    // 急停：拒绝待批、关掉自动通过；解冻后仍是关
    await hub.emergencyStop(group.id);
    await waitFor(() => decisions.neon !== undefined, 4000, "Neon 被拒");
    assert.equal(decisions.neon, "deny");
    await hub.unfreeze(group.id);
    assert.equal((await hub.getSnapshot(group.id)).group.autoApprove, false);
  } finally {
    await hub.close();
  }
});

test("负责范围：任务范围只在任务进行中生效；主持人没声明范围不报重叠；read_history 说明跳过了什么", async () => {
  const adapter = new FakeAdapter();
  let history = "";
  adapter.scripts.set("Opus", async (c) => {
    if (c.prompt.includes("用户在")) {
      await c.tool("create_task", { title: "做登录页", owner: "Astra", scopeGlobs: ["src/login/**"] });
      history = await c.tool("read_history", { since: 0, limit: 100, includeMeta: true });
    }
  });
  adapter.scripts.set("Astra", async (c) => {
    if (c.prompt.includes("派给你一个任务")) await c.tool("update_task", { taskId: "T-1", status: "done" });
  });
  const { hub, group, topicId, events, idOf } = await setup(
    [draft("Opus", { roleIds: ["host"], permissionTier: "workspace" }), draft("Astra", { roleIds: ["implementer"], permissionTier: "workspace", scopeGlobs: ["src/ui/**"] })],
    { adapter, hostIndex: 0 },
  );
  const warns = () => events.filter((e) => e.kind === "system" && /重叠/.test((e.payload as { text: string }).text));
  try {
    await hub.sendMessage(group.id, topicId, "开工");
    await waitFor(() => history !== "", 8000, "主持人读完历史");
    const astra = () => (hub as unknown as { store: { getMember(id: string): import("../src/shared/types.js").Member } }).store.getMember(idOf("Astra"));
    // 主持人没声明范围：Astra 拿到 src/login/** 时不报和主持人重叠
    assert.equal(warns().length, 0);
    await waitFor(() => (hub.effectiveScope(astra()).length === 1), 8000, "任务做完，任务范围退出");
    assert.deepEqual(hub.effectiveScope(astra()), ["src/ui/**"]);
    assert.deepEqual(astra().scopeGlobs, ["src/ui/**"], "任务范围没写进成员本身");
    const h = JSON.parse(history) as { items: unknown[]; skippedByKind: Record<string, number>; nextSince: number; hasMore: boolean };
    assert.ok(Array.isArray(h.items) && h.items.length > 0);
    assert.equal(typeof h.nextSince, "number");
    assert.equal(h.hasMore, false);
    // 任务标为完成会叫醒主持人：等它跑完再关
    await waitFor(() => adapter.promptsOf("Opus").length === 2, 8000, "主持人被任务完成叫醒");
    await new Promise((r) => setTimeout(r, 200));
  } finally {
    await hub.close();
  }
});

test("送达回执、等你处理、暂停和取消排队", async () => {
  const adapter = new FakeAdapter();
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let astra = 0;
  adapter.scripts.set("Astra", async (c) => {
    astra++;
    if (astra === 1) {
      await gate;
      await c.tool("request_approval", { action: "联网", reason: "查文档" });
    }
    c.say(`第 ${astra} 次`);
  });
  adapter.scripts.set("Neon", async () => {
    /* 只看不说 */
  });
  const { hub, group, topicId, events, idOf } = await setup([draft("Astra"), draft("Neon")], { adapter, maxConcurrent: 2 });
  const delivery = (id: number) => (events.find((e) => e.id === id)!.payload as MessagePayload).delivery ?? {};
  try {
    const m1 = await hub.sendMessage(group.id, topicId, "@Astra @Neon 一");
    await waitFor(() => delivery(m1.id)[idOf("Astra")] === "working", 8000, "Astra 处理中");
    await waitFor(() => delivery(m1.id)[idOf("Neon")] === "done", 8000, "Neon 处理完但没回话");

    // 暂停 Astra：新来的 @ 排着不跑；取消一条
    await hub.pauseMember(idOf("Astra"), true);
    const m2 = await hub.sendMessage(group.id, topicId, "@Astra 二");
    const runtime = async () => (await hub.getSnapshot(group.id)).runtimes.find((r) => r.memberId === idOf("Astra"))!;
    assert.equal(delivery(m2.id)[idOf("Astra")], "queued");
    const rt = await runtime();
    assert.equal(rt.paused, true);
    assert.equal(rt.queue!.length, 1);
    await hub.cancelQueued(idOf("Astra"), rt.queue![0]!.seq);
    assert.equal((await runtime()).queued, 0);
    assert.equal(delivery(m2.id)[idOf("Astra")], "cancelled");

    // 第一轮里申请的审批出现在「等你处理」，批了就消失
    release();
    await waitFor(() => events.some((e) => e.kind === "approval"), 8000, "审批卡");
    const inbox = await hub.listInbox(group.id);
    assert.equal(inbox.length, 1);
    assert.equal(inbox[0]!.kind, "approval");
    await hub.decideApproval(inbox[0]!.eventId!, "allow");
    assert.equal((await hub.listInbox(group.id)).length, 0);
    await waitFor(() => delivery(m1.id)[idOf("Astra")] === "replied", 8000, "Astra 已回复");

    // 继续：没有排队的了，不会再跑
    await hub.pauseMember(idOf("Astra"), false);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(astra, 1);
  } finally {
    await hub.close();
  }
});

test("上下文占用：记录、快满时提醒一次、开新会话清掉", async () => {
  const adapter = new FakeAdapter();
  const used = [50_000, 90_000, 95_000, 20_000];
  let n = 0;
  adapter.scripts.set("Astra", async (c) => {
    c.context(used[n++] ?? 10_000, 100_000);
    c.say(`第 ${n} 轮`);
  });
  const { hub, group, topicId, events, idOf } = await setup([draft("Astra")], { adapter });
  const rt = async () => (await hub.getSnapshot(group.id)).runtimes.find((r) => r.memberId === idOf("Astra"))!;
  const warns = () => events.filter((e) => e.kind === "system" && /上下文快满了/.test((e.payload as { text: string }).text));
  const turn = async (i: number) => {
    await hub.sendMessage(group.id, topicId, `@Astra 第 ${i} 次`);
    await waitFor(() => n >= i && events.some((e) => e.kind === "message" && (e.payload as MessagePayload).text === `第 ${i} 轮`), 8000, `第 ${i} 轮`);
  };
  try {
    // 这里只测提醒：关掉自动换新会话（默认 86% 会自动换，见 v0133.test.ts）
    await hub.updateGroup(group.id, { autoFreshAt: 0 });
    await turn(1);
    assert.deepEqual((await rt()).context, { used: 50_000, window: 100_000 });
    assert.equal(warns().length, 0);
    await turn(2);
    assert.equal(warns().length, 1);
    assert.match((warns()[0]!.payload as { text: string }).text, /90%/);
    await turn(3);
    assert.equal(warns().length, 1, "同一段只提醒一次");

    await hub.resetMemberSession(idOf("Astra"));
    assert.equal((await rt()).context, undefined);
    assert.ok(events.some((e) => e.kind === "system" && /开新会话/.test((e.payload as { text: string }).text)));
    const startsBefore = adapter.log.starts.length;
    await turn(4);
    assert.equal((await rt()).context?.used, 20_000);
    const fresh = adapter.log.starts.slice(startsBefore);
    assert.equal(fresh.length, 1, "开了新会话");
    assert.equal(fresh[0]!.resume, undefined, "不续接旧会话");
  } finally {
    await hub.close();
  }
});

test("交接：任务改派、交接说明、分支改动跟过去；成员自己交接；先请它写说明", async () => {
  const adapter = new FakeAdapter();
  let astraTurns = 0;
  let opusSawFile = false;
  let handedBack = 0;
  let release!: () => void;
  const gate = new Promise<void>((res) => (release = res));
  adapter.scripts.set("Astra", async (c) => {
    astraTurns++;
    if (astraTurns === 1) {
      c.write("src/login.ts", "export const login = 1;\n");
      c.say("登录写了一半");
      return;
    }
    if (c.prompt.includes("调用 hand_off")) {
      await c.tool("hand_off", { to: "Opus", summary: "登录做完了一半，还差错误提示" });
      return;
    }
    c.say("收到交接");
  });
  adapter.scripts.set("Opus", async (c) => {
    if (c.prompt.includes("交接给你")) {
      opusSawFile = existsSync(join(c.spec.cwd, "src", "login.ts"));
      if (handedBack++ > 0) return;
      await gate;
      await c.tool("hand_off", { to: "Astra", summary: "还给你：我这边只补了注释" });
      return;
    }
    c.say("在");
  });
  const { hub, group, topicId, events, idOf } = await setup(
    [draft("Astra", { roleIds: ["implementer"], permissionTier: "workspace" }), draft("Opus", { roleIds: ["implementer"], permissionTier: "workspace" })],
    { adapter, maxConcurrent: 2 },
  );
  const sys = (re: RegExp) => events.some((e) => e.kind === "system" && re.test((e.payload as { text: string }).text));
  try {
    const task = await hub.createTask(group.id, { topicId, title: "登录", ownerId: idOf("Astra"), acceptance: "能登录", scopeGlobs: [] });
    await waitFor(() => astraTurns >= 1 && events.some((e) => e.kind === "artifact"), 10000, "Astra 第一轮交卡");

    // 你直接交接：任务归 Opus，Opus 被叫醒时带着说明、任务，工作目录里已有 Astra 的改动
    await hub.handOff({ fromId: idOf("Astra"), toId: idOf("Opus"), note: "接着做错误提示" });
    const prompts = () => adapter.promptsOf("Opus").filter((p) => p.includes("交接给你"));
    await waitFor(() => prompts().length >= 1, 10000, "Opus 收到交接");
    const p1 = prompts()[0]!;
    assert.match(p1, /交接说明（用户写的）：\n接着做错误提示/);
    assert.match(p1, /T-1「登录」/);
    assert.match(p1, /Astra 最近在群里说的：\n- 登录写了一半/);
    assert.match(p1, /已经把 Astra 分支 .* 上的改动合进了你的分支/);
    assert.equal(opusSawFile, true, "Opus 的工作目录里有 Astra 写的文件");
    assert.equal((await hub.getSnapshot(group.id)).tasks.find((t) => t.id === task.id)!.ownerId, idOf("Opus"));
    assert.ok(sys(/你让 Astra 把T-1「登录」交接给了 Opus/));
    release();

    // Opus 自己用 hand_off 交回去：任务回到 Astra，Astra 的提示里带着 Opus 写的说明
    await waitFor(() => adapter.promptsOf("Astra").some((p) => p.includes("还给你：我这边只补了注释")), 10000, "Astra 收到 Opus 的交接");
    assert.match(adapter.promptsOf("Astra").find((p) => p.includes("还给你"))!, /交接说明（Opus 写的）/);
    assert.equal((await hub.getSnapshot(group.id)).tasks.find((t) => t.id === task.id)!.ownerId, idOf("Astra"));
    await waitFor(() => astraTurns >= 2, 10000, "Astra 跑完交接这一轮");

    // 先请 Astra 写交接说明：它被叫醒、调用 hand_off，任务再到 Opus
    await hub.handOff({ fromId: idOf("Astra"), toId: idOf("Opus"), askFrom: true });
    await waitFor(() => adapter.promptsOf("Opus").some((p) => p.includes("登录做完了一半，还差错误提示")), 10000, "Opus 收到 Astra 写的交接");
    assert.equal((await hub.getSnapshot(group.id)).tasks.find((t) => t.id === task.id)!.ownerId, idOf("Opus"));
    await new Promise((r) => setTimeout(r, 300));

    await assert.rejects(hub.handOff({ fromId: idOf("Astra"), toId: idOf("Astra") }), /不能交接给自己/);
  } finally {
    await hub.close();
  }
});

test("成果栏：任务做完才出现，改回未完成就消失", async () => {
  const { hub, group, topicId } = await setup([draft("Astra")], { dispatchMode: "manual" });
  try {
    const t = await hub.createTask(group.id, { topicId, title: "写 README", ownerId: null, acceptance: "", scopeGlobs: [] });
    assert.deepEqual(await hub.listMilestones(group.id), []);
    await hub.updateTask(t.id, { status: "done" });
    const ms = await hub.listMilestones(group.id);
    assert.equal(ms.length, 1);
    assert.equal(ms[0]!.kind, "task");
    assert.equal(ms[0]!.taskId, t.id);
    assert.match(ms[0]!.title, /T-1「写 README」/);
    await hub.updateTask(t.id, { status: "doing" });
    assert.deepEqual(await hub.listMilestones(group.id), []);
  } finally {
    await hub.close();
  }
});

test("协作：独立验收退回再通过，依赖任务只在全部完成后启动一次", async () => {
  const adapter = new FakeAdapter();
  const calls: string[] = [];
  let reviews = 0;
  adapter.scripts.set("Maker", async (c) => {
    calls.push(await c.tool("update_task", { taskId: "T-2", status: "done", note: "产物 out.txt，检查成功" }));
    calls.push(await c.tool("update_task", { taskId: "T-2", status: "done", note: "不能自己通过" }));
  });
  adapter.scripts.set("Check", async (c) => {
    reviews++;
    calls.push(await c.tool("update_task", { taskId: "T-2", status: reviews === 1 ? "blocked" : "done", note: reviews === 1 ? "缺少附件" : "复核通过" }));
  });
  const { hub, group, topicId, idOf } = await setup([draft("Maker"), draft("Check"), draft("Next")], { adapter, useGit: false });
  try {
    const input = { title: "准备", topicId, ownerId: null, acceptance: "", scopeGlobs: [] };
    const a = await hub.createTask(group.id, input);
    const b = await hub.createTask(group.id, { ...input, title: "产物", ownerId: idOf("Maker"), reviewerId: idOf("Check") });
    const d = await hub.createTask(group.id, { ...input, title: "汇总", ownerId: idOf("Next"), dependsOn: [a.id, b.code] });
    await waitFor(() => hub.store.getTask(b.id)?.status === "done", 8000, "验收完成");
    assert.equal(reviews, 2);
    assert.match(adapter.promptsOf("Maker")[1]!, /缺少附件/);
    assert.match(adapter.promptsOf("Check")[0]!, /产物 out.txt/);
    assert.ok(calls.some((x) => x.includes("只有指定验收人")));
    assert.equal(hub.store.getTask(b.id)?.feedback, "复核通过");
    assert.equal(hub.store.getTask(d.id)?.waitingForDeps, true);
    assert.equal(adapter.promptsOf("Next").length, 0);
    await hub.updateTask(a.id, { status: "done" });
    await hub.updateTask(a.id, { status: "done" });
    await waitFor(() => adapter.promptsOf("Next").length > 0, 5000, "下游");
    assert.equal(adapter.promptsOf("Next").length, 1);
    assert.equal(hub.store.getTask(d.id)?.waitingForDeps, false);
    assert.match(adapter.promptsOf("Next")[0]!, /产物 out.txt/);
  } finally {
    await hub.close();
  }
});

test("协作：取消上游不自动派活，手动解除依赖才放行，拒绝无效依赖和自验", async () => {
  const { hub, group, topicId, idOf, adapter } = await setup([draft("Maker")], { useGit: false });
  try {
    const input = { title: "任务", topicId, ownerId: idOf("Maker"), acceptance: "", scopeGlobs: [] };
    await assert.rejects(hub.createTask(group.id, { ...input, reviewerId: input.ownerId }), /不同/);
    await assert.rejects(hub.createTask(group.id, { ...input, dependsOn: ["T-88"] }), /不存在/);
    const first = await hub.createTask(group.id, { ...input, ownerId: null });
    const next = await hub.createTask(group.id, { ...input, dependsOn: [first.id] });
    await hub.cancelTask(first.id);
    assert.equal(hub.store.getTask(next.id)?.waitingForDeps, true);
    await assert.rejects(hub.updateTask(next.id, { status: "done" }), /前置/);
    assert.equal(adapter.promptsOf("Maker").length, 0);
    await hub.updateTask(next.id, { dependsOn: [] });
    await waitFor(() => adapter.promptsOf("Maker").length === 1, 4000, "人工放行");
  } finally {
    await hub.close();
  }
});

test("协作：共享目录写入重叠要排队，不相交的成员可以同时工作", async () => {
  const adapter = new FakeAdapter();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  adapter.scripts.set("First", async () => { await gate; });
  const writer = (name: string, scope: string) => draft(name, { permissionTier: "exec", scopeGlobs: [scope] });
  const { hub, group, topicId } = await setup([writer("First", "src/**"), writer("Second", "./src/a.ts"), writer("Third", "docs/**")], { adapter, useGit: false, maxConcurrent: 3 });
  try {
    await hub.updateGroup(group.id, { coordinateWrites: true });
    await hub.sendMessage(group.id, topicId, "@First 写代码");
    await waitFor(() => adapter.promptsOf("First").length > 0, 5000, "第一位");
    await hub.sendMessage(group.id, topicId, "@Second @Third 开始");
    await waitFor(() => adapter.promptsOf("Third").length > 0, 5000, "并行");
    assert.equal(adapter.promptsOf("Second").length, 0);
    release();
    await waitFor(() => adapter.promptsOf("Second").length > 0, 5000, "交还范围");
  } finally {
    release();
    await hub.close();
  }
});

test("协作：仅写 SPEC.md 的主持人不受共享目录写锁阻塞", async () => {
  const adapter = new FakeAdapter();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  adapter.scripts.set("Worker", async () => { await gate; });
  const lead = draft("Lead", { permissionTier: "workspace", roleIds: ["host"], scopeGlobs: ["SPEC.md"] });
  const worker = draft("Worker", { permissionTier: "exec", scopeGlobs: [] });
  const other = draft("Other", { permissionTier: "exec", scopeGlobs: ["src/**"] });
  const { hub, group, topicId } = await setup([lead, worker, other], { adapter, hostIndex: 0, useGit: false, maxConcurrent: 3 });
  try {
    await hub.updateGroup(group.id, { coordinateWrites: true });
    await hub.sendMessage(group.id, topicId, "@Worker 开始干活");
    await waitFor(() => adapter.promptsOf("Worker").length > 0, 5000, "执行者开跑");
    await hub.sendMessage(group.id, topicId, "@Lead @Other 同步一下");
    await waitFor(() => adapter.promptsOf("Lead").length > 0, 5000, "主持人不被写锁阻塞");
    assert.equal(adapter.promptsOf("Other").length, 0);
    release();
    await waitFor(() => adapter.promptsOf("Other").length > 0, 5000, "普通写入者仍需排队");
  } finally {
    release();
    await hub.close();
  }
});

test("协作：关闭共享目录写入协调时立刻放行正在等锁的成员", async () => {
  const adapter = new FakeAdapter();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  adapter.scripts.set("First", async () => { await gate; });
  const writer = (name: string) => draft(name, { permissionTier: "exec", scopeGlobs: [] });
  const { hub, group, topicId } = await setup([writer("First"), writer("Second")], { adapter, useGit: false, maxConcurrent: 3 });
  try {
    await hub.updateGroup(group.id, { coordinateWrites: true });
    await hub.sendMessage(group.id, topicId, "@First 先跑");
    await waitFor(() => adapter.promptsOf("First").length > 0, 5000, "第一位开跑");
    await hub.sendMessage(group.id, topicId, "@Second 也跑");
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(adapter.promptsOf("Second").length, 0);
    await hub.updateGroup(group.id, { coordinateWrites: false });
    await waitFor(() => adapter.promptsOf("Second").length > 0, 5000, "关掉协调写入后立刻放行");
  } finally {
    release();
    await hub.close();
  }
});

test("协作：超过 300 条增量保留最新消息、用户指令和补读位置", async () => {
  const { hub, group, topicId, adapter, idOf } = await setup([draft("Reader"), draft("Writer")], { useGit: false });
  try {
    for (let i = 0; i < 450; i++) {
      hub.store.appendEvent({
        groupId: group.id, topicId, memberId: i === 20 ? null : idOf("Writer"), kind: "message",
        payload: { text: i === 20 ? "重要约束" : "进度" + i, mentions: [] }, hops: 0, rootId: null,
      });
    }
    const ev = await hub.sendMessage(group.id, topicId, "@Reader 继续");
    await waitFor(() => adapter.promptsOf("Reader").length > 0, 5000, "摘要");
    const prompt = adapter.promptsOf("Reader")[0]!;
    assert.match(prompt, /重要约束/);
    assert.match(prompt, /进度449/);
    assert.match(prompt, /nextSince/);
    await waitFor(() => hub.store.listEvents(group.id, { kinds: ["message"], limit: 1 })[0]?.memberId === idOf("Reader"), 5000, "自动回复");
    assert.deepEqual((hub.store.listEvents(group.id, { kinds: ["message"], limit: 1 })[0]!.payload as MessagePayload).replyTo, [ev.id]);
  } finally {
    await hub.close();
  }
});

test("协作：主持人提议的前置任务完成后仍需用户确认下游", async () => {
  const adapter = new FakeAdapter();
  adapter.scripts.set("Lead", async (c) => {
    await c.tool("create_task", { title: "交付", owner: "Maker", reviewer: "Check", dependsOn: ["T-1"] });
  });
  const { hub, group, topicId, idOf } = await setup([draft("Lead"), draft("Maker"), draft("Check")], { adapter, hostIndex: 0, dispatchMode: "confirm", useGit: false });
  try {
    const first = await hub.createTask(group.id, { title: "前置", topicId, ownerId: null, acceptance: "", scopeGlobs: [] });
    await hub.sendMessage(group.id, topicId, "派活");
    await waitFor(() => hub.store.listTasks(group.id).length === 2, 5000, "提议");
    const dep = hub.store.listTasks(group.id)[1]!;
    assert.equal(dep.reviewerId, idOf("Check"));
    assert.deepEqual(dep.dependsOn, [first.id]);
    await hub.updateTask(first.id, { status: "done" });
    assert.equal(hub.store.getTask(dep.id)?.proposed, true);
    assert.equal(adapter.promptsOf("Maker").length, 0);
    await hub.confirmTask(dep.id, true);
    await waitFor(() => adapter.promptsOf("Maker").length === 1, 5000, "确认后派出");
  } finally {
    await hub.close();
  }
});

test("协作：独立验收连续三次退回后暂停，不会无限互相唤醒", async () => {
  const adapter = new FakeAdapter();
  adapter.scripts.set("Maker", async (c) => { await c.tool("update_task", { taskId: "T-1", status: "review", note: "结果文件" }); });
  adapter.scripts.set("Check", async (c) => { await c.tool("update_task", { taskId: "T-1", status: "blocked", note: "验证失败" }); });
  const { hub, group, topicId, idOf, events } = await setup([draft("Maker"), draft("Check")], { adapter, useGit: false });
  try {
    const t = await hub.createTask(group.id, { title: "三次", topicId, ownerId: idOf("Maker"), reviewerId: idOf("Check"), acceptance: "", scopeGlobs: [] });
    await waitFor(() => events.some((e) => e.kind === "system" && (e.payload as {text:string}).text.includes("暂停自动重试")), 8000, "返工上限");
    assert.equal(hub.store.getTask(t.id)?.status, "blocked");
    assert.equal(adapter.promptsOf("Maker").length, 3);
    assert.equal(adapter.promptsOf("Check").length, 3);
  } finally {
    await hub.close();
  }
});

test("协作：同话题两个独立请求分别关联，不能串到另一条消息", async () => {
  const adapter = new FakeAdapter();
  let asks = 0;
  adapter.scripts.set("Lead", async (c) => {
    if (asks < 2) await c.tool("post_message", { text: "@Maker 问题" + ++asks });
  });
  const { hub, group, topicId, idOf, events } = await setup([draft("Lead"), draft("Maker")], { adapter, hostIndex: 0, useGit: false, maxConcurrent: 2 });
  try {
    await hub.updateGroup(group.id, { hostCollect: false });
    const ask = async (text: string) => {
      await hub.sendMessage(group.id, topicId, text);
      await waitFor(() => events.some((e) => e.memberId === idOf("Lead") && (e.payload as MessagePayload).text === "@Maker " + text), 4000, text);
    };
    const replies = () => events.filter((e) => e.kind === "message" && e.memberId === idOf("Maker"));
    await hub.pauseMember(idOf("Maker"), true);
    await ask("问题1");
    await ask("问题2");
    await hub.pauseMember(idOf("Maker"), false);
    await waitFor(() => replies().length === 2, 5000, "两次答复");
    const ids = events.filter((e) => e.kind === "message" && e.memberId === idOf("Lead")).map((e) => [e.id]);
    assert.deepEqual(replies().map((e) => (e.payload as MessagePayload).replyTo), ids);
  } finally {
    await hub.close();
  }
});

test("协作：急停期间不派出下游，解除后只放行未取消的任务", async () => {
  const { hub, group, topicId, adapter, idOf } = await setup([draft("Maker")], { useGit: false });
  try {
    const input = { topicId, title: "前置", ownerId: null, acceptance: "", scopeGlobs: [] };
    const first = await hub.createTask(group.id, input);
    const dep = { ...input, title: "后续", ownerId: idOf("Maker"), dependsOn: [first.id] };
    const second = await hub.createTask(group.id, dep);
    const third = await hub.createTask(group.id, dep);
    await hub.emergencyStop(group.id);
    await hub.updateTask(first.id, { status: "done" });
    await hub.cancelTask(third.id);
    assert.equal(hub.store.getTask(second.id)?.waitingForDeps, true);
    assert.equal(adapter.promptsOf("Maker").length, 0);
    await hub.unfreeze(group.id);
    await waitFor(() => adapter.promptsOf("Maker").length > 0, 4000, "解冻");
    assert.equal(hub.store.getTask(second.id)?.waitingForDeps, false);
    assert.equal(hub.store.getTask(third.id)?.cancelled, true);
    assert.equal(adapter.promptsOf("Maker").length, 1);
  } finally {
    await hub.close();
  }
});

test("协作：交接带范围、进展、产物和验收人，不能把任务交给验收人", async () => {
  const { hub, group, topicId, adapter, idOf } = await setup([draft("Maker"), draft("Check"), draft("Next")], { useGit: false });
  try {
    const fromId = idOf("Maker");
    await hub.pauseMember(fromId, true);
    const task = await hub.createTask(group.id, { title: "整理", topicId, ownerId: fromId, reviewerId: idOf("Check"), acceptance: "有清单", scopeGlobs: ["docs/**"] });
    const base = { groupId: group.id, topicId, memberId: fromId, rootId: null, hops: 1 };
    hub.store.appendEvent({ ...base, kind: "task_update", payload: { taskId: task.code, status: "doing", note: "整理了三份" } });
    hub.store.appendEvent({ ...base, kind: "artifact", payload: { type: "file", path: "docs/summary.md", title: "清单草稿" } });
    await assert.rejects(hub.handOff({ fromId, toId: idOf("Check") }), /不同/);
    await hub.handOff({ fromId, toId: idOf("Next"), note: "继续核对" });
    await waitFor(() => adapter.promptsOf("Next").length === 1, 4000, "交接");
    const prompt = adapter.promptsOf("Next")[0]!;
    for (const text of ["docs/**", "最新进展", "整理了三份", "清单草稿", "验收人：Check", "继续核对"]) assert.ok(prompt.includes(text), text);
    assert.equal(hub.store.getTask(task.id)?.ownerId, idOf("Next"));
  } finally {
    await hub.close();
  }
});

test("团队协作：只读分流、暂停回退、点名优先、私聊和派活模式保持", async () => {
  const { hub, group, adapter, idOf, topicId } = await setup(
    [draft("Lead", { roleIds: ["host"] }), draft("Reader", { roleIds: ["reviewer"] }), draft("Writer", { roleIds: ["reviewer"], permissionTier: "exec" })],
    { hostIndex: 0, dispatchMode: "confirm", useGit: false },
  );
  try {
    const to = async (text: string, tid = topicId) => Object.keys(((await hub.sendMessage(group.id, tid, text)).payload as MessagePayload).delivery ?? {});
    assert.deepEqual(await to("审查这个方案"), [idOf("Lead")]);
    await hub.updateGroup(group.id, { adaptive: true });
    assert.deepEqual(await to("审查这个方案"), [idOf("Reader")]);
    assert.deepEqual(await to("@Writer 审查这个方案"), [idOf("Writer")]);
    assert.deepEqual(await to("审查并修改"), [idOf("Lead")]);
    assert.deepEqual(await to("审查这个方案", (await hub.privateTopic(idOf("Writer"))).id), [idOf("Writer")]);
    await hub.pauseMember(idOf("Reader"), true);
    assert.deepEqual(await to("审查这个方案"), [idOf("Lead")]);
    assert.equal(hub.group(group.id).dispatchMode, "confirm");
    await waitFor(() => adapter.promptsOf("Reader").length > 0, 5000, "只读分流");
    assert.match(adapter.promptsOf("Reader")[0]!, /独立审阅/);
  } finally { await hub.close(); }
});

test("团队协作：话题记忆按关键词带入，私聊不外传，撤回来源后移除", async () => {
  const { hub, group, topicId, idOf, adapter } = await setup([draft("Reader")], { useGit: false });
  try {
    const privateId = (await hub.privateTopic(idOf("Reader"))).id;
    const ev = await hub.sendMessage(group.id, privateId, "待确认");
    const n = { id: "n1", kind: "约定" as const, text: "只在匹配时带入", updatedAt: 0, keyword: "复核", source: ev.id };
    await assert.rejects(hub.updateGroup(group.id, { teamNotes: [n] }), /私聊/);
    await assert.rejects(hub.updateGroup(group.id, { teamNotes: [{ ...n, topicId }] }), /范围/);
    await hub.updateGroup(group.id, { teamNotes: [{ ...n, topicId: privateId }] });
    const run = async (tid: string, text: string) => {
      const count = adapter.promptsOf("Reader").length;
      await hub.sendMessage(group.id, tid, "@Reader " + text);
      await waitFor(() => adapter.promptsOf("Reader").length > count, 5000, "记忆注入");
      return adapter.promptsOf("Reader").at(-1)!;
    };
    await waitFor(() => !!hub.store.getMemberState(idOf("Reader")).turns, 5000, "首次会话");
    assert.doesNotMatch(await run(topicId, "复核"), /只在匹配时带入/);
    assert.doesNotMatch(await run(privateId, "其他"), /只在匹配时带入/);
    assert.match(await run(privateId, "复核"), /只在匹配时带入/);
    await hub.recallMessage(ev.id);
    assert.deepEqual(hub.group(group.id).teamNotes, []);
    await assert.rejects(hub.updateGroup(group.id, { teamNotes: [{ ...n, topicId: privateId }] }), /撤回/);
    assert.doesNotMatch(await run(privateId, "复核"), /只在匹配时带入/);
  } finally { await hub.close(); }
});

test("团队协作：执行与验收轮次分别入账，旧累计不覆盖，任务合计可重读", async () => {
  const adapter = new FakeAdapter();
  adapter.scripts.set("Maker", async (c) => { await c.tool("update_task", { taskId: "T-1", status: "review", note: "产物一" }); });
  adapter.scripts.set("Check", async (c) => { await c.tool("update_task", { taskId: "T-1", status: "done", note: "通过" }); });
  const { hub, group, idOf, topicId } = await setup([draft("Maker"), draft("Check")], { adapter, useGit: false });
  try {
    const t = await hub.createTask(group.id, { title: "用量核算", topicId, ownerId: idOf("Maker"), reviewerId: idOf("Check"), scopeGlobs: [], acceptance: "" });
    await waitFor(() => hub.store.getMemberState(idOf("Check")).turns === 1, 5000, "完成验收");
    for (const [name, key] of [["Maker", "task"], ["Check", "review"]] as const) {
      const state = hub.store.getMemberState(idOf(name));
      const b = state.breakdown!;
      assert.deepEqual(b.reasons[key], b.tasks[t.id]);
      assert.equal(b.tasks[t.id]!.input, 100);
      assert.equal(b.tasks[t.id]!.output, 10);
      assert.equal(b.tasks[t.id]!.promptChars, adapter.promptsOf(name)[0]!.length);
      assert.equal(state.usage.inputTokens, 100);
      assert.deepEqual((await hub.getSnapshot(group.id)).runtimes.find((m) => m.memberId === idOf(name))?.breakdown, b);
    }
  } finally { await hub.close(); }
});

test("每轮用量：派活、改状态、手上在做的任务都算到任务上，送审次数和按天汇总", async () => {
  const adapter = new FakeAdapter();
  let round = 0;
  adapter.scripts.set("Maker", async (c) => {
    round++;
    if (round === 1) await c.tool("update_task", { taskId: "T-1", status: "doing" });
    if (round === 3) await c.tool("update_task", { taskId: "T-1", status: "review", note: "产物在 out.md" });
  });
  const { hub, group, idOf, topicId } = await setup([draft("Maker")], { adapter, useGit: false });
  const turns = () => hub.store.getMemberState(idOf("Maker")).turns;
  try {
    assert.equal((await hub.usageReport(group.id)).since, null);
    const t = await hub.createTask(group.id, { title: "记账", topicId, ownerId: idOf("Maker"), scopeGlobs: [], acceptance: "" });
    await waitFor(() => turns() === 1, 5000, "派活这一轮");
    for (const [i, text] of ["@Maker 进度怎样", "@Maker 可以交了", "@Maker 闲聊一句"].entries()) {
      await hub.sendMessage(group.id, topicId, text);
      await waitFor(() => turns() === i + 2, 5000, text);
    }
    await waitFor(() => hub.store.listTurnLogs(group.id).length === 4, 5000, "四条记录");
    const logs = hub.store.listTurnLogs(group.id);
    // 派活叫醒 → 手上只有它在做（推断）→ 这一轮把它交了验收 → 交完以后的闲聊不算任务
    assert.deepEqual(logs.map((l) => [l.taskVia, l.reason, l.outcome]), [["wake", "task", "ok"], ["doing", "message", "ok"], ["update", "message", "ok"], [null, "message", "ok"]]);
    assert.deepEqual(logs.map((l) => l.taskId), [t.id, t.id, t.id, null]);
    assert.ok(logs.every((l) => l.input === 100 && l.output === 10 && l.reported && l.memberId === idOf("Maker") && l.endedAt >= l.startedAt));
    const r = await hub.usageReport(group.id);
    assert.equal(r.total.turns, 4);
    assert.equal(r.untasked.turns, 1);
    assert.equal(r.days.length, 1);
    assert.equal(r.days[0]!.input, 400);
    const row = r.tasks.find((x) => x.taskId === t.id)!;
    assert.deepEqual([row.code, row.status, row.turns, row.guessed, row.reviews, row.input, row.output], ["T-1", "review", 3, 1, 1, 300, 30]);
    assert.deepEqual(row.members, ["Maker"]);
  } finally { await hub.close(); }
});

test("核心规则独立于记忆预算，SPEC 同长度更新、缺失拦截与撤回", async () => {
  const { hub, group, topicId, idOf, adapter, events } = await setup([draft("Reader")], { useGit: false });
  const id = idOf("Reader");
  const path = join(group.rootDir, "SPEC.md");
  const note = { id: "first", text: "不可省略", priority: "P0", kind: "约定", updatedAt: 0 } as const;
  try {
    const side = await hub.createTopic(group.id, "其他", null);
    await assert.rejects(hub.updateGroup(group.id, { teamNotes: [{ ...note, keyword: "x" }] }));
    await hub.updateGroup(group.id, { requireFullSpec: true, teamNotes: [
      note, { ...note, id: "side", text: "其他话题专用", topicId: side.id },
      ...Array.from({ length: 16 }, (_, i) => ({ ...note, id: String(i), priority: i < 8 ? "P0" as const : "P3" as const, text: String(i) + "甲".repeat(380) })),
    ] });
    const base = "  原文\r\n" + "长".repeat(18000);
    for (const suffix of ["甲", "乙"]) {
      const spec = base + suffix + "\n  ";
      writeFileSync(path, spec);
      const ev = await hub.sendMessage(group.id, topicId, "@Reader 检查");
      await waitFor(() => adapter.promptsOf("Reader").length === (suffix === "甲" ? 1 : 2), 5000, "收到新版");
      const r = (await hub.lastPrompt(group.id, id))!;
      assert.equal(r.prompt, adapter.promptsOf("Reader").at(-1));
      assert.ok(r.prompt.includes(spec));
      assert.equal(r.coreCount, 9);
      assert.ok(r.omittedNotes > 0);
      assert.ok(r.prompt.includes(note.text) && !r.prompt.includes("其他话题专用"));
      assert.equal(await hub.lastPrompt("other", id), null);
      await hub.recallMessage(ev.id);
      assert.equal(await hub.lastPrompt(group.id, id), null);
    }
    rmSync(path);
    await hub.sendMessage(group.id, topicId, "@Reader 空文件");
    await waitFor(() => events.some((e) => e.kind === "system" && JSON.stringify(e.payload).includes("未发送")), 5000, "明确报错");
    assert.equal(adapter.promptsOf("Reader").length, 2);
  } finally { await hub.close(); }
});

test("核心规则人工审批同时限制 CLI 和群聊工具，只在指定话题生效", async () => {
  const adapter = new FakeAdapter();
  adapter.scripts.set("Worker", async (c) => {
    await c.cliApproval("Bash");
    await c.tool("request_approval", { action: "检查", reason: "测试" });
  });
  const { hub, group, topicId, events } = await setup([draft("Worker", { permissionTier: "workspace" })], { adapter, useGit: false });
  const approvals = () => events.filter((e) => e.kind === "approval");
  try {
    const side = await hub.createTopic(group.id, "其他", null);
    await hub.updateGroup(group.id, { autoApprove: true, teamNotes: [
      { id: "p", text: "用户确认", topicId, priority: "P0", manualApproval: true, kind: "约定", updatedAt: 0 },
    ] });
    await hub.sendMessage(group.id, topicId, "@Worker 检查");
    for (let i = 1; i <= 2; i++) {
      await waitFor(() => approvals().length >= i, 5000, "等待审批");
      const ev = approvals()[i - 1]!;
      assert.ok(!(ev.payload as ApprovalPayload).auto);
      await hub.decideApproval(ev.id, "deny");
    }
    await hub.sendMessage(group.id, side.id, "@Worker 检查");
    await waitFor(() => approvals().filter((e) => (e.payload as ApprovalPayload).auto).length === 2, 5000, "其他话题正常自动审批");
  } finally { await hub.close(); }
});

for (const providerId of ["claude", "codex"]) {
  test("CC Switch " + providerId + " 切站、返回、换密钥、损坏配置、重置", async () => {
    const ccHome = tmp("cc-route-");
    const dir = join(ccHome, ".cc-switch");
    mkdirSync(dir);
    const path = join(dir, "settings.json");
    const select = (id: string, token = "private-secret") => {
      writeFileSync(path, JSON.stringify({ currentProviderCodex: id, currentProviderClaude: id }));
      writeFileSync(join(ccHome, "config"), providerId === "codex" ? 'model_provider = "proxy"\nexperimental_bearer_token = "' + token + '"' :
        JSON.stringify({ env: { ANTHROPIC_AUTH_TOKEN: token } }));
    };
    const adapter = new FakeAdapter(providerId);
    adapter.log.uniqueSessions = true;
    select("official");
    const { hub, group, topicId, idOf, events } = await setup([draft("Agent", { providerId, inheritPersonalSetup: true })], { adapter, useGit: false, ccHome });
    const id = idOf("Agent");
    await hub.updateGroup(group.id, { sessionPolicy: "isolated" });
    const run = async () => {
      const count = adapter.log.prompts.length;
      await hub.sendMessage(group.id, topicId, "@Agent 继续 " + count);
      await waitFor(() => hub.store.getMemberState(id).turns > count, 5000, "工作完成");
      return hub.store.getMemberState(id).cliSessionId;
    };
    try {
      assert.equal(await run(), "session-1");
      writeFileSync(join(ccHome, "rules.md"), "new instructions");
      assert.equal(await run(), "session-1");
      assert.equal(adapter.log.starts.length, 1);
      select("relay");
      assert.equal(await run(), "session-2");
      select("official");
      assert.equal(await run(), "session-1");
      select("relay");
      assert.equal(await run(), "session-2");
      select("relay", "replacement-secret");
      assert.equal(await run(), "session-5");
      assert.deepEqual(adapter.log.starts.map((x) => x.resume), [undefined, undefined, "session-1", "session-2", undefined]);
      assert.doesNotMatch(JSON.stringify([events, hub.store.getMemberState(id)]), /private-secret|replacement-secret/);
      writeFileSync(path, "{");
      await hub.sendMessage(group.id, topicId, "@Agent 切换未完成");
      await waitFor(() => events.some((e) => JSON.stringify(e.payload).includes("配置暂不可读")), 3000, "阻止发送");
      assert.equal(adapter.log.prompts.length, 6);
      await hub.resetMemberSession(id);
      select("official");
      assert.equal(await run(), "session-6");
      assert.equal(adapter.log.starts.at(-1)?.resume, undefined);
    } finally { await hub.close(); }
  });
}

test("CC Switch 运行中切站，插话等原轮完成再由新站接收一次", async () => {
  const ccHome = tmp("cc-switch-busy-");
  const dir = join(ccHome, ".cc-switch");
  mkdirSync(dir);
  const select = (id: string) => writeFileSync(join(dir, "settings.json"), JSON.stringify({ currentProviderCodex: id }));
  select("first");
  const adapter = new FakeAdapter("codex");
  let finish!: () => void;
  const gate = new Promise<void>((resolve) => { finish = resolve; });
  let steers = 0;
  adapter.scripts.set("Agent", async (c) => {
    await gate;
    steers += c.steered.length;
    c.say("已完成");
  });
  const { hub, group, idOf, topicId } = await setup([draft("Agent", { providerId: "codex" })], { ccHome, adapter, useGit: false });
  try {
    await hub.sendMessage(group.id, topicId, "@Agent 第一轮");
    await waitFor(() => adapter.log.prompts.length === 1);
    select("second");
    await hub.steerMember(idOf("Agent"), topicId, "只交给下一站");
    assert.equal(adapter.log.starts.length, 1);
    finish();
    await waitFor(() => hub.store.getMemberState(idOf("Agent")).turns === 2);
    assert.equal(steers, 0);
    assert.equal(adapter.log.starts.length, 2);
    assert.equal(adapter.log.starts[1]?.resume, `fake-${idOf("Agent")}`);
    assert.match(adapter.log.prompts[1]!.prompt, /只交给下一站/);
  } finally { finish(); await hub.close(); }
});

test("CC Switch 重启后切回原配置续接原会话，配置被相同内容覆盖不误报", async () => {
  const home = tmp("cc-restart-");
  const dbPath = join(home, "hub.db");
  const path = join(home, ".cc-switch", "settings.json");
  const config = join(home, "config");
  mkdirSync(join(home, ".cc-switch"));
  const select = (id: string) => {
    writeFileSync(path, JSON.stringify({ currentProviderCodex: id }));
    writeFileSync(config, 'model_provider = "' + id + '"');
  };
  select("a");
  const adapter = new FakeAdapter("codex");
  adapter.log.uniqueSessions = true;
  const { hub, group, topicId, idOf } = await setup([draft("Agent", { providerId: "codex", inheritPersonalSetup: true })], { adapter, useGit: false, ccHome: home, dbPath });
  const id = idOf("Agent");
  try {
    await hub.updateGroup(group.id, { sessionPolicy: "isolated" });
    for (const [index, route] of ["a", "b"].entries()) {
      select(route);
      await hub.sendMessage(group.id, topicId, "@Agent " + route);
      await waitFor(() => hub.store.getMemberState(id).turns === index + 1);
    }
  } finally { await hub.close(); }
  select("a");
  const again = new Hub({ dbPath, adapters: [adapter], ccHome: home, personalConfigFiles: () => [join(home, "rules"), config],
    modelsFile: join(home, "models.json"), watchModels: false });
  await again.start();
  try {
    await again.sendMessage(group.id, topicId, "@Agent 回来");
    await waitFor(() => again.store.getMemberState(id).turns === 3);
    assert.equal(adapter.log.starts.at(-1)?.resume, "session-1");
    assert.equal((await again.getSnapshot(group.id)).runtimes[0]?.configStale, undefined);
  } finally { await again.close(); }
});

test("升级：旧版 API 成员的会话（只记 inherit / clean）认回来续接，不清上下文", async () => {
  const adapter = new FakeAdapter();
  const { hub, group, topicId, idOf } = await setup([draft("Agent")], { adapter, useGit: false });
  const id = idOf("Agent");
  try {
    await hub.sendMessage(group.id, topicId, "@Agent 第一轮");
    await waitFor(() => hub.store.getMemberState(id).turns === 1);
    const before = hub.store.getMemberState(id);
    const legacy = before.sessionMode!;
    assert.ok(legacy === "clean" || legacy === "inherit");
    const sessionId = before.cliSessionId;
    assert.ok(sessionId);
    // 升级后同一个成员被认成 API 接入：模式多了 :api: 后缀
    (hub as unknown as { sessionMode: () => string }).sessionMode = () => legacy + ":api:abc123";
    await hub.sendMessage(group.id, topicId, "@Agent 第二轮");
    await waitFor(() => hub.store.getMemberState(id).turns === 2);
    assert.equal(adapter.log.starts.at(-1)?.resume, sessionId, "续接原会话");
    assert.equal(hub.store.getMemberState(id).sessionMode, legacy + ":api:abc123");
  } finally { await hub.close(); }
});

test("升级：旧版记的配置修改时间不当成「改过」，之后真改了照常提醒", async () => {
  const ccHome = tmp("awg-legacy-stamp-");
  const rules = join(ccHome, "rules.md");
  writeFileSync(rules, "规则 v1");
  const adapter = new FakeAdapter();
  const { hub, group, topicId, idOf, events } = await setup([draft("Agent", { inheritPersonalSetup: true })], { adapter, useGit: false, ccHome });
  const id = idOf("Agent");
  const warns = () => events.filter((e) => e.kind === "system" && /本机配置在它开会话以后改过/.test((e.payload as { text: string }).text));
  try {
    await hub.sendMessage(group.id, topicId, "@Agent 第一轮");
    await waitFor(() => hub.store.getMemberState(id).turns === 1);
    const s = hub.store.getMemberState(id);
    assert.equal(typeof s.config?.stamp[rules], "string");
    // 模拟旧版留下的数字时间戳
    s.config!.stamp[rules] = 1_700_000_000_000;
    hub.store.saveMemberState(s);
    (hub as unknown as { runners: Map<string, { state: typeof s }> }).runners.get(id)!.state = s;
    await hub.sendMessage(group.id, topicId, "@Agent 第二轮");
    await waitFor(() => hub.store.getMemberState(id).turns === 2);
    assert.equal(warns().length, 0, "升级不误报");
    assert.equal(typeof hub.store.getMemberState(id).config?.stamp[rules], "string", "换成了指纹");
    writeFileSync(rules, "规则 v2");
    await hub.sendMessage(group.id, topicId, "@Agent 第三轮");
    await waitFor(() => hub.store.getMemberState(id).turns === 3);
    assert.equal(warns().length, 1, "真改了照常提醒");
  } finally { await hub.close(); }
});

test("协作：交了验收后急停，解冻时重新叫验收人，任务不会卡在待验收", async () => {
  const adapter = new FakeAdapter();
  adapter.scripts.set("Maker", async (c) => { await c.tool("update_task", { taskId: "T-1", status: "review", note: "产物 out.txt" }); });
  adapter.scripts.set("Check", async (c) => { await c.tool("update_task", { taskId: "T-1", status: "done", note: "核对通过" }); });
  const { hub, group, topicId, idOf } = await setup([draft("Maker"), draft("Check")], { adapter, useGit: false });
  try {
    await hub.pauseMember(idOf("Check"), true);
    const t = await hub.createTask(group.id, { title: "产物", topicId, ownerId: idOf("Maker"), reviewerId: idOf("Check"), acceptance: "", scopeGlobs: [] });
    await waitFor(() => hub.store.getTask(t.id)?.status === "review", 5000, "交验收");
    await hub.emergencyStop(group.id);
    await hub.pauseMember(idOf("Check"), false);
    assert.equal(adapter.promptsOf("Check").length, 0);
    await hub.unfreeze(group.id);
    await waitFor(() => hub.store.getTask(t.id)?.status === "done", 5000, "解冻后验收");
    assert.equal(adapter.promptsOf("Check").length, 1);
  } finally { await hub.close(); }
});

test("协作：软件重启后放行前置已完成的任务、叫回待验收的验收人", async () => {
  const dbPath = join(tmp("awg-resume-db-"), "hub.db");
  const adapter = new FakeAdapter();
  const { hub, group, topicId, idOf } = await setup([draft("Maker"), draft("Check"), draft("Next")], { adapter, useGit: false, dbPath });
  const input = { topicId, title: "前置", ownerId: null, acceptance: "", scopeGlobs: [] };
  await hub.pauseMember(idOf("Maker"), true);
  const first = await hub.createTask(group.id, input);
  const second = await hub.createTask(group.id, { ...input, title: "后续", ownerId: idOf("Next"), dependsOn: [first.id] });
  const reviewed = await hub.createTask(group.id, { ...input, title: "验收中", ownerId: idOf("Maker"), reviewerId: idOf("Check") });
  // 模拟关软件前一刻：上游刚标完成、负责人刚交验收，收尾还没跑
  hub.store.saveTask({ ...hub.store.getTask(first.id)!, status: "done" });
  hub.store.saveTask({ ...hub.store.getTask(reviewed.id)!, status: "review", evidence: "清单在 docs/" });
  await hub.close();
  const again = new Hub({ dbPath, adapters: [adapter], modelsFile: join(tmp("awg-resume-m-"), "m.json"), watchModels: false });
  await again.start();
  try {
    await waitFor(() => adapter.promptsOf("Next").length === 1, 5000, "放行下游");
    assert.equal(again.store.getTask(second.id)?.waitingForDeps, false);
    await waitFor(() => adapter.promptsOf("Check").length === 1, 5000, "叫回验收人");
    assert.match(adapter.promptsOf("Check")[0]!, /清单在 docs\//);
  } finally { await again.close(); }
});

test("协作：验收人离群后任务能改派、交接、清负责人，也能换或不再指定验收人", async () => {
  const adapter = new FakeAdapter();
  adapter.scripts.set("Check2", async (c) => { await c.tool("update_task", { taskId: "T-1", status: "done", note: "新验收人通过" }); });
  const { hub, group, topicId, idOf } = await setup([draft("Maker"), draft("Check"), draft("Next"), draft("Check2")], { adapter, useGit: false });
  try {
    await hub.pauseMember(idOf("Maker"), true);
    await hub.pauseMember(idOf("Next"), true);
    const t = await hub.createTask(group.id, { title: "产物", topicId, ownerId: idOf("Maker"), reviewerId: idOf("Check"), acceptance: "", scopeGlobs: [] });
    await hub.removeMember(idOf("Check"));
    // 原来会报「请选择与负责人不同的验收人」
    await hub.handOff({ fromId: idOf("Maker"), toId: idOf("Next") });
    assert.equal(hub.store.getTask(t.id)?.ownerId, idOf("Next"));
    assert.equal(hub.store.getTask(t.id)?.reviewerId, undefined, "离群的验收人顺手去掉");
    const u = await hub.createTask(group.id, { title: "另一件", topicId, ownerId: idOf("Maker"), reviewerId: idOf("Next"), acceptance: "", scopeGlobs: [] });
    await hub.updateTask(u.id, { ownerId: null });
    assert.equal(hub.store.getTask(u.id)?.ownerId, null, "有验收人也能清负责人");
    await assert.rejects(hub.updateTask(u.id, { reviewerId: idOf("Check2") }), /先指派负责人/);
    // 换验收人：任务正等验收时叫新验收人
    hub.store.saveTask({ ...hub.store.getTask(t.id)!, status: "review", reviewerId: idOf("Maker") });
    await hub.updateTask(t.id, { reviewerId: idOf("Check2") });
    await waitFor(() => hub.store.getTask(t.id)?.status === "done", 5000, "新验收人通过");
    // 不再指定
    await hub.updateTask(u.id, { ownerId: idOf("Maker") });
    await hub.updateTask(u.id, { reviewerId: null });
    assert.equal(hub.store.getTask(u.id)?.reviewerId, undefined);
  } finally { await hub.close(); }
});

test("智能续接跨站往返，切换更严格策略清空共享指针，全新模式每次换站重开", async () => {
  const adapter = new FakeAdapter();
  adapter.log.uniqueSessions = true;
  const { hub, group, idOf, topicId } = await setup([draft("Agent")], { adapter, useGit: false });
  const id = idOf("Agent");
  let turns = 0;
  const run = async (mode: string) => {
    hub.sessionMode = () => "clean:api:" + mode;
    await hub.sendMessage(group.id, topicId, "@Agent " + ++turns);
    await waitFor(() => hub.store.getMemberState(id).turns === turns);
    return hub.store.getMemberState(id).cliSessionId;
  };
  try {
    assert.equal(await run("a"), "session-1");
    assert.equal(await run("b"), "session-1");
    assert.doesNotMatch(adapter.log.prompts[1]!.prompt, /旧会话不可用|@Agent 1/);
    assert.equal(await run("a"), "session-1");
    await hub.updateGroup(group.id, { sessionPolicy: "isolated" });
    assert.equal(await run("a"), "session-4");
    assert.equal(await run("b"), "session-5");
    assert.equal(await run("a"), "session-4");
    await hub.updateGroup(group.id, { sessionPolicy: "fresh" });
    assert.equal(await run("a"), "session-7");
    assert.equal(await run("a"), "session-7");
    assert.doesNotMatch(adapter.log.prompts.at(-1)!.prompt, /旧会话不可用|@Agent 7/);
    assert.equal(await run("b"), "session-8");
    assert.equal(await run("a"), "session-9");
  } finally { await hub.close(); }
});

test("智能续接仅在明确不兼容时重开，认证错误不重发", async () => {
  const { hub, adapter, group, idOf, topicId, events } = await setup([draft("Agent")], { useGit: false });
  const original = adapter.createSession.bind(adapter);
  let error = "thread not found";
  adapter.createSession = (member, opts) => {
    const session = original(member, opts);
    if (opts?.resumeSessionId) session.start = async () => { throw new Error(error); };
    return session;
  };
  const id = idOf("Agent");
  try {
    for (const mode of ["a", "b", "c"]) {
      hub.sessionMode = () => "clean:api:" + mode;
      if (mode === "c") error = "401 Unauthorized";
      await hub.sendMessage(group.id, topicId, "@Agent " + mode);
      if (mode !== "c") await waitFor(() => hub.store.getMemberState(id).turns === (mode === "a" ? 1 : 2));
      else await waitFor(() => events.some((e) => JSON.stringify(e.payload).includes(error)));
    }
    assert.equal(adapter.log.prompts.length, 2);
    assert.ok(adapter.log.starts.every((s) => !s.resume));
    assert.match(adapter.log.prompts[1]!.prompt, /旧会话不可用/);
    assert.match(adapter.log.prompts[1]!.prompt, /@Agent a/);
  } finally { await hub.close(); }
});

test("SPEC 确认折叠只改变提示，原文快照、跨段读取、版本冲突、规则和恢复全文", async () => {
  const { hub, group, adapter, topicId } = await setup([draft("Agent")], { useGit: false, dispatchMode: "manual" });
  const path = join(group.rootDir, "SPEC.md");
  const source = "## 目标\r\n不能删数据\r\n## 已完成进度\r\n" + "旧进度".repeat(8000) + "\r\n## 历史记录\r\n禁止删除原件" + "甲".repeat(180) + "\r\n";
  const reads: string[] = [];
  adapter.scripts.set("Agent", async (c) => {
    const first = JSON.parse(await c.tool("read_spec", {}));
    const last = JSON.parse(await c.tool("read_spec", { version: first.version, offset: first.nextOffset }));
    reads.push(first.text + last.text);
  });
  try {
    writeFileSync(path, source);
    await hub.setSpecFold(group.id, source, true);
    const version = (await hub.getSnapshot(group.id)).group.foldedSpecVersion!;
    assert.equal(await hub.specSnapshot(group.id, version), source);
    assert.equal(readFileSync(path, "utf8"), source);
    await hub.sendMessage(group.id, topicId, "@Agent 看看");
    await waitFor(() => reads.length === 1);
    assert.equal(reads[0], source);
    assert.doesNotMatch(adapter.promptsOf("Agent")[0]!, /旧进度/);
    assert.match(adapter.promptsOf("Agent")[0]!, /不能删数据[\s\S]*禁止删除原件/);
    const changed = source.replace("旧进度", "新进度");
    writeFileSync(path, changed);
    await assert.rejects(hub.setSpecFold(group.id, source, true), /已变化/);
    await hub.sendMessage(group.id, topicId, "@Agent 再看");
    await waitFor(() => reads.length === 2);
    assert.ok(adapter.promptsOf("Agent")[1]!.includes(changed));
    await hub.setSpecFold(group.id, "", false);
    await hub.updateGroup(group.id, { requireFullSpec: true });
    await assert.rejects(hub.setSpecFold(group.id, changed, true), /完整 SPEC/);
    assert.equal(await hub.specSnapshot(group.id, version), source);
  } finally { await hub.close(); }
});

test("手动不派、确认不先跑，忽略同名手工任务", async () => {
  const { hub, group, adapter, topicId, idOf } = await setup([draft("Agent")], { useGit: false, dispatchMode: "manual" });
  const check = () => (hub as unknown as { checkSpecs(): void }).checkSpecs();
  try {
    await hub.createTask(group.id, { title: "压缩 SPEC.md 前评估", ownerId: null, topicId, scopeGlobs: [], acceptance: "" });
    writeFileSync(join(group.rootDir, "SPEC.md"), "字".repeat(12001));
    check();
    assert.equal(hub.store.listTasks(group.id).length, 1);
    await hub.updateGroup(group.id, { dispatchMode: "confirm", specCompact: "suggest" });
    check();
    const review = hub.store.listTasks(group.id).find((t) => t.systemKind === "spec-review")!;
    assert.ok(review.proposed && review.ownerId === idOf("Agent"));
    assert.equal(adapter.log.prompts.length, 0);
    await hub.confirmTask(review.id, true);
    await waitFor(() => adapter.log.prompts.length === 1);
    assert.match(adapter.log.prompts[0]!.prompt, /不要修改任何文件/);
  } finally { await hub.close(); }
});

test("长消息跨表情边界补读到末尾，用户唤醒正文完整", async () => {
  const { hub, group, topicId, adapter } = await setup([draft("Agent")], { useGit: false });
  const text = "@Agent " + "甲".repeat(19992) + "🚀" + "尾部禁止改库";
  let pages: string[] = [];
  adapter.scripts.set("Agent", async (c) => {
    const since = Number(/#(\d+) 用户：@Agent/.exec(c.prompt)?.[1]) - 1;
    const read = async (offset: number) => JSON.parse(await c.tool("read_history", { since, limit: 1, offset }))[0].text;
    pages = [await read(0), await read(19999)];
  });
  try {
    await hub.sendMessage(group.id, topicId, text);
    await waitFor(() => pages.length === 2);
    assert.match(pages[0]!, /offset=19999/);
    assert.match(pages[1]!, /🚀尾部禁止改库/);
    assert.ok(adapter.log.prompts[0]!.prompt.includes(text));
  } finally { await hub.close(); }
});

test("用量按最早启动、结束日统计，缓存随新增轮次刷新，统计失败与重试", async () => {
  const { hub, group, idOf } = await setup([draft("Agent")], { useGit: false });
  try {
    const midnight = new Date(2026, 9, 5).getTime();
    const log = { groupId: group.id, memberId: idOf("Agent"), taskId: null, taskVia: null, reason: "task", input: 100, output: 1,
      cached: 5, tools: 2, promptChars: 27, reported: true, startedAt: midnight + 100, endedAt: midnight + 150, outcome: "retried" } as const;
    hub.store.addTurnLog(log);
    const first = await hub.usageReport(group.id);
    assert.equal(first.total.turns, 1);
    first.total.turns = 42;
    assert.equal((await hub.usageReport(group.id)).total.turns, 1);
    hub.store.addTurnLog({ ...log, startedAt: midnight - 2000, endedAt: midnight + 300, outcome: "timeout", reported: false });
    const report = await hub.usageReport(group.id);
    assert.equal(report.since, midnight - 2000);
    assert.equal(report.total.unknown, 1);
    assert.deepEqual(report.days, [{ ...report.total, day: "2026-10-05" }]);
    assert.deepEqual(report.outcomes, { failed: 0, timeout: 1, retried: 1, interrupted: 0, tools: 4 });
    for (let i = 0; i < 50; i++) hub.store.addTurnLog({ ...log, input: 10 });
    const recent = (await hub.usageReport(group.id)).recent!;
    assert.deepEqual(recent.map(b => [b.turns, b.input, b.errors, b.unknown]), [[50, 500, 0, 0], [2, 200, 1, 1]]);
  } finally { await hub.close(); }
});

test("v6 用量表升级保留记录并支持新增审批和排队计时", () => {
  const file = join(tmp("crew-migrate-"), "hub.db");
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE turn_log(id INTEGER PRIMARY KEY,group_id TEXT,member_id TEXT,task_id TEXT,task_via TEXT,reason TEXT,started_at INTEGER,ended_at INTEGER,outcome TEXT,input INTEGER,output INTEGER,cached INTEGER,reported INTEGER,prompt_chars INTEGER,tools INTEGER);
    INSERT INTO turn_log VALUES(1,'g','m',NULL,NULL,'task',1000,3000,'ok',100,50,0,1,400,1); PRAGMA user_version=6`);
  db.close();
  const store = new Store(file);
  try {
    const original = store.listTurnLogs("g")[0]!;
    assert.equal(original.input, 100);
    assert.equal(original.approvalMs, undefined);
    store.addTurnLog({ ...original, providerId: "codex", queueMs: 1500, approvalMs: 500 });
    assert.equal(store.usageSummary("g").total.input, 200);
    assert.equal(store.usageSummary("g").providers[0]!.approvalMs, 500);
  } finally { store.close(); }
});

test("SPEC 自动压缩：compact_spec 丢行或挪走约束会被拒，通过后写入、追加归档、任务完成，可一键还原", async () => {
  const { hub, group, adapter, events } = await setup([draft("Agent")], { useGit: false });
  const path = join(group.rootDir, "SPEC.md");
  const done = Array.from({ length: 900 }, (_, i) => `- 第 ${i} 项已经做完：登录页样式调整`);
  const source = ["# 项目", "## 目标", "做一个小工具", "## ★ 分工与在办", "- Agent：T-1 登录", "## 约定", "- 必须保留用户原件", "- 发布前跑全部测试", "## 已完成进度", ...done, ""].join("\n");
  const slim = ["# 项目", "## 目标", "做一个小工具", "## ★ 分工与在办", "- Agent：T-1 登录", "## 约定", "1. 必须保留用户原件", "## 已完成进度", "已完成 900 项，见 SPEC-归档.md", ""].join("\n");
  const results: string[] = [];
  adapter.scripts.set("Agent", async (c) => {
    const { version } = JSON.parse(await c.tool("read_spec", {}));
    // 1. 丢了「发布前跑全部测试」和已完成进度
    results.push(await c.tool("compact_spec", { version, spec: slim, archive: "" }));
    // 2. 原文都在，但约束行只放进了归档、没说理由
    const noRule = slim.replace("1. 必须保留用户原件\n", "");
    results.push(await c.tool("compact_spec", { version, spec: noRule, archive: ["- 必须保留用户原件", "- 发布前跑全部测试", ...done].join("\n") }));
    // 3. 版本不对
    results.push(await c.tool("compact_spec", { version: "0".repeat(64), spec: slim, archive: "x" }));
    // 4. 通过
    results.push(await c.tool("compact_spec", { version, spec: slim, archive: ["- 发布前跑全部测试", ...done].join("\n") }));
    c.say("[不发言]");
  });
  const check = () => (hub as unknown as { checkSpecs(): void }).checkSpecs();
  try {
    writeFileSync(path, source);
    check();
    await waitFor(() => results.length === 4, 8000, "交了四次");
    assert.match(results[0]!, /没写入[\s\S]*发布前跑全部测试/);
    assert.match(results[1]!, /没写入[\s\S]*含约束[\s\S]*必须保留用户原件/);
    assert.match(results[2]!, /version/);
    assert.match(results[3]!, /已写入/);
    assert.equal(readFileSync(path, "utf8"), slim);
    const archive = readFileSync(join(group.rootDir, "SPEC-归档.md"), "utf8");
    assert.match(archive, /T-\d+ · 压缩前/);
    assert.ok(archive.includes("第 899 项已经做完") && archive.includes("发布前跑全部测试"));
    const task = hub.store.listTasks(group.id).find((t) => t.systemKind === "spec-compact")!;
    assert.equal(task.status, "done");
    const g = (await hub.getSnapshot(group.id)).group;
    assert.equal(g.lastSpecCompaction?.beforeChars, source.length);
    assert.equal(g.lastSpecCompaction?.afterChars, slim.length);
    assert.ok(events.some((e) => e.kind === "system" && /Agent 压缩了 SPEC\.md/.test((e.payload as { text: string }).text)));
    // 压缩后又改过：不带 force 不还原
    writeFileSync(path, slim + "- 新加一行\n");
    await assert.rejects(hub.restoreSpec(group.id), /又改过/);
    await hub.restoreSpec(group.id, true);
    assert.equal(readFileSync(path, "utf8"), source);
    assert.ok((await hub.getSnapshot(group.id)).group.lastSpecCompaction?.restoredAt);
    await assert.rejects(hub.restoreSpec(group.id), /没有可以还原/);
    // 刚压缩过：一天内不再派
    check();
    assert.equal(hub.store.listTasks(group.id).filter((t) => t.systemKind === "spec-compact").length, 1);
  } finally { await hub.close(); }
});

test("SPEC 压缩设置：不处理、上限可调；没有任务的成员不能用 compact_spec；设置越界报错", async () => {
  const { hub, group, adapter, topicId } = await setup([draft("Agent")], { useGit: false });
  const path = join(group.rootDir, "SPEC.md");
  const check = () => (hub as unknown as { checkSpecs(): void }).checkSpecs();
  let answer = "";
  adapter.scripts.set("Agent", async (c) => {
    const { version } = JSON.parse(await c.tool("read_spec", {}));
    answer = await c.tool("compact_spec", { version, spec: "短", archive: "" });
  });
  try {
    await hub.updateGroup(group.id, { specCompact: "off" });
    writeFileSync(path, "字".repeat(13000));
    check();
    assert.equal(hub.store.listTasks(group.id).length, 0, "不处理");
    await hub.updateGroup(group.id, { specCompact: "auto", specLimit: 20000 });
    check();
    assert.equal(hub.store.listTasks(group.id).length, 0, "没到调高的上限");
    await assert.rejects(hub.updateGroup(group.id, { specLimit: 500 }), /SPEC 上限/);
    await assert.rejects(hub.updateGroup(group.id, { userMessageCap: 100 }), /消息上限/);
    await assert.rejects(hub.updateGroup(group.id, { specCompact: "always" as never }), /压缩方式/);
    await hub.updateGroup(group.id, { specTarget: 50000 });
    assert.equal((await hub.getSnapshot(group.id)).group.specTarget, 20000, "目标不超过上限");
    await hub.sendMessage(group.id, topicId, "@Agent 试试");
    await waitFor(() => answer !== "", 8000, "调用了 compact_spec");
    assert.match(answer, /没有「压缩 SPEC\.md」任务/);
    assert.equal(readFileSync(path, "utf8"), "字".repeat(13000));
  } finally { await hub.close(); }
});

test("你的长消息超过上限：唤醒提示里留开头和结尾，中间可补读；0 不限", async () => {
  const { hub, group, adapter, topicId } = await setup([draft("Agent")], { useGit: false });
  const text = "@Agent 【开头】" + "甲".repeat(6000) + "【结尾】";
  try {
    await hub.updateGroup(group.id, { userMessageCap: 2000 });
    await hub.sendMessage(group.id, topicId, text);
    await waitFor(() => adapter.log.prompts.length === 1);
    const prompt = adapter.log.prompts[0]!.prompt;
    assert.ok(prompt.includes("【开头】") && prompt.includes("【结尾】"));
    assert.match(prompt, /中间省略 \d+ 字，共 \d+ 字；要看全文用 read_history\(since=\d+, limit=1, offset=\d+\)/);
    assert.ok(!prompt.includes("甲".repeat(3000)));
    await hub.updateGroup(group.id, { userMessageCap: 0 });
    await hub.sendMessage(group.id, topicId, text.replace("开头", "再来"));
    await waitFor(() => adapter.log.prompts.length === 2);
    assert.ok(adapter.log.prompts[1]!.prompt.includes(text.replace("开头", "再来")));
  } finally { await hub.close(); }
});

test("主持人暂停时同链四条任务通知只占一轮，最后的阻塞原因仍能送达", async () => {
  const adapter = new FakeAdapter();
  let finished = false;
  adapter.scripts.set("Sonnet", async (c) => {
    if (c.prompt.includes("用户在")) {
      await hub.pauseMember(idOf("Sonnet"), true);
      await c.tool("create_task", { title: "检查交付", owner: "Astra" });
    }
    c.say("好");
  });
  adapter.scripts.set("Astra", async (c) => {
    for (const [i, status] of ["done", "blocked", "done", "blocked"].entries())
      await c.tool("update_task", { taskId: "T-1", status, note: "状态记录" + i });
    finished = true;
    c.say("好");
  });
  const { hub, group, topicId, idOf } = await setup([draft("Sonnet", { roleIds: ["host"] }), draft("Astra")], { adapter, hostIndex: 0, dispatchMode: "auto" });
  try {
    await hub.sendMessage(group.id, topicId, "开始检查");
    await waitFor(() => finished, 10000, "四次状态变化");
    await hub.pauseMember(idOf("Sonnet"), false);
    await waitFor(() => adapter.promptsOf("Sonnet").length >= 2, 10000, "合并通知");
    const reason = adapter.promptsOf("Sonnet")[1]!.split("[这次叫你]").at(-1)!;
    for (let i = 0; i < 4; i++) assert.ok(reason.includes("状态记录" + i), "缺少通知 " + i);
    assert.equal(reason.match(/验收条件是否满足/g)?.length, 1);
    assert.equal(reason.match(/看看卡在哪/g)?.length, 1);
  } finally {
    await hub.close();
  }
});

test("后台任务等待账号名额时收到用户点名，不能代替用户轮次标记已回复", async () => {
  const adapter = new FakeAdapter();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  adapter.scripts.set("Busy", async c => { await gate; c.say("完成"); });
  adapter.scripts.set("Astra", async c => { c.say("收到"); });
  const { hub, group, topicId, idOf } = await setup([draft("Busy"), draft("Astra")], { adapter, maxConcurrent: 1, useGit: false });
  try {
    await hub.sendMessage(group.id, topicId, "@Busy 占用名额");
    await waitFor(() => adapter.promptsOf("Busy").length === 1);
    await hub.createTask(group.id, { topicId, title: "后台工作", ownerId: idOf("Astra"), acceptance: "", scopeGlobs: [] });
    await hub.sendMessage(group.id, topicId, "@Astra 请单独回复");
    release();
    await waitFor(() => adapter.promptsOf("Astra").length === 2);
    const [task, user] = adapter.promptsOf("Astra");
    assert.doesNotMatch(task!, /请单独回复/);
    assert.match(user!, /请单独回复/);
  } finally {
    release();
    await hub.close();
  }
});

async function reopenQueue(dbPath: string, adapter: FakeAdapter) {
  const hub = new Hub({ dbPath, adapters: [adapter], modelsFile: join(tmp("awg-queue-models-"), "m.json"), watchModels: false });
  await hub.start();
  return hub;
}

test("持久派工：暂停和顺序跨重启保留，取消、撤队、改派不会送到旧成员", async () => {
  const dbPath = join(tmp("awg-queue-"), "hub.db");
  const { hub, adapter, group, topicId, idOf } = await setup([draft("A"), draft("B")], { dbPath, useGit: false });
  const a = idOf("A"), b = idOf("B");
  const create = (title: string) => hub.createTask(group.id, { topicId, title, ownerId: a, acceptance: "", scopeGlobs: [] });
  await hub.pauseMember(a, true);
  await hub.pauseMember(b, true);
  const drop = await create("撤销排队");
  const seq = (await hub.getSnapshot(group.id)).runtimes.find(r => r.memberId === a)!.queue![0]!.seq;
  await hub.cancelQueued(a, seq);
  assert.equal(hub.store.getTask(drop.id)?.status, "todo");
  const first = await create("第一张");
  await hub.cancelTask((await create("取消任务")).id);
  const moved = await create("换人");
  await hub.updateTask(moved.id, { ownerId: b });
  const last = await create("第二张");
  const rows = hub.store.dispatches(group.id);
  assert.deepEqual(rows.map(d => d.taskId), [first.id, moved.id, last.id]);
  await hub.close();
  const again = await reopenQueue(dbPath, adapter);
  try {
    const snap = await again.getSnapshot(group.id);
    assert.equal(snap.runtimes.find(r => r.memberId === a)?.paused, true);
    assert.equal(snap.runtimes.find(r => r.memberId === a)?.queued, 2);
    assert.equal(snap.runtimes.find(r => r.memberId === b)?.queued, 1);
    assert.deepEqual(again.store.dispatches(group.id), rows);
    await again.pauseMember(a, false);
    await again.pauseMember(b, false);
    await waitFor(() => !again.store.dispatches(group.id).length);
    assert.deepEqual(adapter.promptsOf("A").map(p => p.split("[这次叫你]").at(-1)!.includes("第一张")), [true, false]);
    assert.match(adapter.promptsOf("B")[0]!.split("[这次叫你]").at(-1)!, /换人/);
  } finally { await again.close(); }
  const fresh = new FakeAdapter();
  const twice = await reopenQueue(dbPath, fresh);
  try {
    assert.deepEqual(twice.store.dispatches(group.id), []);
    assert.equal(fresh.log.starts.length, 0);
  } finally { await twice.close(); }
});

test("持久派工：模拟写卡后崩溃、领取后崩溃及重复领取", async () => {
  const dbPath = join(tmp("awg-crash-"), "hub.db");
  const { hub, adapter, group, topicId, idOf } = await setup([draft("Maker")], { dbPath, useGit: false });
  const base = await hub.createTask(group.id, { topicId, title: "待分配", ownerId: null, acceptance: "", scopeGlobs: [] });
  const task = { ...base, ownerId: idOf("Maker") };
  hub.store.saveTask(task, true);
  const interrupted = { ...task, id: "interrupted", code: "T-2", title: "已发送" };
  hub.store.saveTask(interrupted, true);
  const id = hub.store.dispatches(group.id)[1]!.id;
  assert.ok(hub.store.claimDispatch(id, false));
  assert.equal(hub.store.claimDispatch(id, false), false);
  await hub.close();
  const again = await reopenQueue(dbPath, adapter);
  try {
    await waitFor(() => !again.store.dispatches(group.id).length);
    assert.equal(adapter.promptsOf("Maker").length, 1);
    assert.match(adapter.promptsOf("Maker")[0]!.split("[这次叫你]").at(-1)!, /恢复未送达的派工/);
    assert.ok(again.store.listEvents(group.id, { kinds: ["system"] }).some(e => /T-2.*未自动重跑/.test((e.payload as {text:string}).text)));
  } finally { await again.close(); }
});

test("持久派工：急停后重启和解冻不复活已清空的普通派工", async () => {
  const dbPath = join(tmp("awg-stop-"), "hub.db");
  const { hub, adapter, group, topicId, idOf } = await setup([draft("Maker")], { dbPath, useGit: false });
  const ownerId = idOf("Maker");
  await hub.pauseMember(ownerId, true);
  await hub.createTask(group.id, { topicId, title: "取消派工", ownerId, acceptance: "", scopeGlobs: [] });
  await hub.emergencyStop(group.id);
  await hub.close();
  const again = await reopenQueue(dbPath, adapter);
  try {
    await again.unfreeze(group.id);
    await again.pauseMember(ownerId, false);
    assert.deepEqual(again.store.dispatches(group.id), []);
    assert.equal((await again.getSnapshot(group.id)).runtimes[0]!.queued, 0);
    assert.equal(adapter.log.starts.length, 0);
  } finally { await again.close(); }
});

test("持久派工：派工写入失败时任务卡也回滚，旧领取编号不能抢走改派后的任务", async () => {
  const dbPath = join(tmp("awg-atomic-"), "hub.db");
  const { hub, group, topicId, idOf } = await setup([draft("A"), draft("B")], { dbPath, useGit: false });
  const db = new DatabaseSync(dbPath);
  try {
    const base = await hub.createTask(group.id, { topicId, title: "原子写入", ownerId: null, acceptance: "", scopeGlobs: [] });
    const assigned = { ...base, ownerId: idOf("A") };
    db.exec("CREATE TRIGGER reject_dispatch BEFORE INSERT ON task_dispatch BEGIN SELECT RAISE(ABORT,'forced failure'); END");
    assert.throws(() => hub.store.saveTask(assigned, true), /forced failure/);
    assert.equal(hub.store.getTask(base.id)!.ownerId, null);
    db.exec("DROP TRIGGER reject_dispatch");
    hub.store.saveTask(assigned, true);
    const old = hub.store.dispatches(group.id)[0]!;
    hub.store.saveTask({ ...assigned, ownerId: idOf("B") }, true);
    assert.equal(hub.store.claimDispatch(old.id, false), false);
    hub.store.removeDispatch(old.id);
    assert.deepEqual(hub.store.dispatches(group.id).map(d => d.memberId), [idOf("B")]);
  } finally {
    db.close();
    await hub.close();
  }
});

test("持久派工：旧库只迁移待验收，不把历史待办全部发给模型", async () => {
  const dbPath = join(tmp("awg-migrate-"), "hub.db");
  const { hub, group, topicId, idOf } = await setup([draft("A"), draft("B")], { dbPath, useGit: false });
  const task = await hub.createTask(group.id, { topicId, title: "旧卡", ownerId: null, acceptance: "", scopeGlobs: [] });
  hub.store.saveTask({ ...task, ownerId: idOf("A") });
  hub.store.saveTask({ ...task, id: "old-review", ownerId: idOf("A"), reviewerId: idOf("B"), status: "review" });
  await hub.close();
  const db = new DatabaseSync(dbPath);
  db.exec("DROP TABLE task_dispatch; PRAGMA user_version=7");
  db.close();
  const upgraded = new Store(dbPath);
  try {
    assert.deepEqual(upgraded.dispatches(group.id).map(d => [d.taskId, d.memberId]), [["old-review", idOf("B")]]);
  } finally { upgraded.close(); }
});

test("SPEC 按关键词和版本读取，翻页不丢匹配且拒绝过期游标", async () => {
  const { hub, group, adapter, topicId } = await setup([draft("Agent")], { useGit: false });
  const path = join(group.rootDir, "SPEC.md");
  const source = ("🙂".repeat(91) + "检索词" + "甲".repeat(301)).repeat(5);
  let result: any;
  adapter.scripts.set("Agent", async c => {
    const info = JSON.parse(await c.tool("read_spec", { checkOnly: true }));
    const first = JSON.parse(await c.tool("read_spec", { query: "检索词" }));
    const args = { query: "检索词", version: first.version, offset: first.nextOffset };
    const last = JSON.parse(await c.tool("read_spec", args));
    writeFileSync(path, source + "变化");
    result = { info, first, last, stale: await c.tool("read_spec", args) };
  });
  try {
    writeFileSync(path, source);
    await hub.sendMessage(group.id, topicId, "@Agent 按需读取");
    await waitFor(() => !!result);
    const { info, first, last, stale } = result;
    assert.deepEqual(info, { version: first.version, length: source.length });
    assert.equal(first.matches.length, 4);
    assert.equal(last.matches.length, 1);
    assert.equal(last.nextOffset, null);
    for (const { start, text } of [...first.matches, ...last.matches]) {
      assert.equal(text, source.slice(start, start + text.length));
      assert.match(text, /检索词/);
      assert.ok(text.length <= 245);
    }
    assert.match(stale, /已变化/);
  } finally { await hub.close(); }
});

test("派工提示只保留一次完全相同的验收条件", async () => {
  const { hub, group, topicId, adapter, idOf } = await setup([draft("Agent")], { useGit: false });
  try {
    await hub.createTask(group.id, { topicId, title: "核对", ownerId: idOf("Agent"), acceptance: "逐项核对数据字典", scopeGlobs: [] });
    await waitFor(() => adapter.promptsOf("Agent").length === 1);
    const prompt = adapter.promptsOf("Agent")[0]!;
    assert.equal(prompt.split("逐项核对数据字典").length, 2);
    assert.match(prompt, /用户派给你一个任务.*核对.*doing/);
  } finally { await hub.close(); }
});

test("重要规则：自动审批不能代替桌面确认，跨重启保留，外部同名文件不生效", async () => {
  const dbPath = join(tmp("awg-rules-"), "hub.db");
  let allow = false;
  const calls: string[][] = [];
  const { hub, group, topicId, adapter } = await setup([draft("A")], {
    dbPath, useGit: false, confirmRules: async (...args) => { calls.push(args); return allow; },
  });
  const text = "# 交付流程\n必须先核对编号";
  try {
    await hub.updateGroup(group.id, { autoApprove: true, requireFullSpec: true });
    assert.equal(await hub.saveImportantRules(group.id, 0, text), null);
    assert.equal((await hub.getImportantRules(group.id)).text, "");
    allow = true;
    const saved = await hub.saveImportantRules(group.id, 0, text);
    assert.equal(saved?.revision, 1);
    await assert.rejects(hub.saveImportantRules(group.id, 0, "冲突"), /已更新/);
    writeFileSync(join(group.rootDir, "RULES.md"), "绕过确认");
    await hub.updateGroup(group.id, { importantRules: "覆盖规则" } as any);
    await hub.sendMessage(group.id, topicId, "@A 执行");
    await waitFor(() => adapter.promptsOf("A").length === 1);
    const prompt = adapter.promptsOf("A")[0]!;
    assert.ok(prompt.startsWith("[RULES.md v1"));
    assert.ok(prompt.includes(text) && prompt.indexOf(text) < prompt.indexOf("[角色卡]"));
    assert.doesNotMatch(prompt, /绕过确认|覆盖规则/);
    allow = false;
    assert.equal(await hub.saveImportantRules(group.id, 1, ""), null);
    assert.equal(calls.length, 3);
    assert.equal((await hub.getImportantRules(group.id)).text, text);
  } finally { await hub.close(); }
  const again = await reopenQueue(dbPath, adapter);
  try {
    assert.equal(await again.saveImportantRules(group.id, 1, "无桌面授权"), null);
    assert.equal((await again.getImportantRules(group.id)).text, text);
  } finally { await again.close(); }
});

test("重要规则：并发确认不会覆盖新版本，清空后可恢复", async () => {
  let release!: (ok: boolean) => void;
  const { hub, group } = await setup([], { useGit: false, confirmRules: async (_, _before, next) =>
    next === "慢" ? new Promise<boolean>(resolve => { release = resolve; }) : true });
  try {
    const slow = hub.saveImportantRules(group.id, 0, "慢");
    await hub.saveImportantRules(group.id, 0, "快");
    release(true);
    await assert.rejects(slow, /已更新/);
    const cleared = await hub.saveImportantRules(group.id, 1, "");
    assert.equal(cleared?.previous, "快");
    assert.equal(cleared?.text, "");
    assert.equal((await hub.saveImportantRules(group.id, 2, cleared!.previous!))?.text, "快");
    await assert.rejects(hub.saveImportantRules(group.id, 3, "A".repeat(32001)), /32,000/);
  } finally { await hub.close(); }
});

test("完成标记：等文件期间不唤醒，文件出现仅叫一次，拒绝越界", async () => {
  const { hub, group, adapter, topicId } = await setup([draft("A")], { useGit: false });
  const replies: string[] = [];
  adapter.scripts.set("A", async c => {
    if (c.prompt.includes("检测到完成标记")) return;
    replies.push(await c.tool("schedule_wake", { minutes: 20, untilFile: "../escape" }));
    replies.push(await c.tool("schedule_wake", { minutes: 20, untilFile: "job.done" }));
  });
  try {
    await hub.sendMessage(group.id, topicId, "@A 等待输出");
    await waitFor(() => replies.length === 2);
    assert.match(replies[0]!, /相对文件路径/);
    assert.match(replies[1]!, /job.done/);
    assert.equal(adapter.promptsOf("A").length, 1);
    writeFileSync(join(group.rootDir, "job.done"), "不需要发给模型的内容");
    await waitFor(() => adapter.promptsOf("A").length === 2, 16000);
    assert.match(adapter.promptsOf("A")[1]!, /检测到完成标记 job.done/);
    assert.doesNotMatch(adapter.promptsOf("A")[1]!, /不需要发给模型的内容/);
    assert.deepEqual(hub.store.getSetting("scheduledWakes"), {});
  } finally { await hub.close(); }
});

test("任务记忆只在切换或重置时补入，连续唤醒可从 MCP 主动取回", async () => {
  const { hub, group, topicId, idOf, adapter } = await setup([draft("Astra")], { useGit: false });
  const ownerId = idOf("Astra");
  const prompts: string[] = [];
  let lookup = "";
  adapter.scripts.set("Astra", async c => {
    prompts.push(c.prompt);
    if (prompts.length === 2) lookup = await c.tool("read_history", { task: "T-1" });
    c.say("ok");
  });
  try {
    hub.store.saveTask({ id: "job", groupId: group.id, topicId, ownerId, code: "T-1", title: "核验", status: "doing",
      acceptance: "复核", scopeGlobs: [], assignedBy: null, proposed: false, createdAt: 1, updatedAt: 1 });
    hub.store.appendEvent({ groupId: group.id, topicId, memberId: ownerId, rootId: null, hops: 0, kind: "artifact",
      payload: { type: "file", title: "交接", taskRef: "job", path: "result-771.tsv" } });
    for (let i=1;i<=3;i++) {
      if (i === 3) await hub.resetMemberSession(ownerId);
      await hub.sendMessage(group.id, topicId, "@Astra 继续 T-1");
      await waitFor(() => hub.store.getMemberState(ownerId).turns >= i);
    }
    assert.match(prompts[0]!, /result-771/);
    assert.doesNotMatch(prompts[1]!, /任务记忆|result-771/);
    assert.match(lookup, /result-771/);
    assert.match(prompts[2]!, /result-771/);
  } finally {
    await hub.close();
  }
});

for (const providerId of ["claude","codex","agy"]) {
  test(providerId+" uses a final owner checkpoint once and falls back after later work",async()=>{
    const adapter = new FakeAdapter(providerId);
    const { hub, group, topicId, idOf } = await setup([draft("Agent",{providerId})],{adapter,useGit:false});
    const ownerId=idOf("Agent");
    hub.store.saveTask({id:"job",code:"T-1",groupId:group.id,topicId,ownerId,title:"fixture",acceptance:"",
      status:"doing",assignedBy:null,proposed:false,scopeGlobs:[],createdAt:1,updatedAt:1});
    const note = "已验证 "+ "e".repeat(440)+" CHECK-771 "+"f".repeat(100)+" next step";
    let result="", restored="", n=0;
    adapter.scripts.set("Agent",async c=>{
      if (c.prompt.startsWith("[Hub]")) { c.say("fallback handoff"); return; }
      if (++n===2) {
        restored=c.prompt;
        result=await c.tool("read_history",{task:"T-1",query:"CHECK-771"});
      }
      await c.tool("update_task",{taskId:"T-1",status:"doing",note,checkpoint:true});
      if (n===2) c.cli("Read",{path:"later"});
      c.context(90_000,100_000);
      c.say("OK");
    });
    try {
      await hub.sendMessage(group.id,topicId,"@Agent T-1");
      await waitFor(()=>!!hub.store.getMemberState(ownerId).handoff);
      assert.ok(hub.store.getMemberState(ownerId).handoff?.checkpoint);
      assert.equal(adapter.promptsOf("Agent").length,1);
      await hub.sendMessage(group.id,topicId,"@Agent 继续 T-1");
      await waitFor(()=>hub.store.getMemberState(ownerId).handoff?.note==="fallback handoff");
      assert.equal(restored.split("CHECK-771").length,2);
      assert.ok(restored.includes(note));
      assert.match(result,/CHECK-771/);
      assert.equal(adapter.log.starts.length,2);
      const rows=hub.store.listTurnLogs(group.id);
      assert.deepEqual(rows.map(r=>r.reason),["message","message","handoff"]);
      assert.equal(rows.reduce((n,r)=>n+r.input+r.output,0),330);
    } finally {await hub.close();}
  });
}

test("topic memory searches prior user requests without a task and excludes new prompts, other topics and retractions",async()=>{
  const {hub,adapter,group,topicId,idOf}=await setup([draft("Agent")],{useGit:false});
  const base={groupId:group.id,topicId,rootId:null,hops:0,memberId:null,kind:"message" as const};
  try {
    const allowed=hub.store.appendEvent({...base,payload:{text:"归档口令 OLD",mentions:[]}});
    for(const i of Array.from({length:45},(_,i)=>i))
      hub.store.appendEvent({...base,payload:{text:"其他事项 "+i,mentions:[]}});
    hub.store.appendEvent({...base,topicId:"private",payload:{text:"归档口令 OTHER",mentions:[]}});
    hub.store.appendEvent({...base,memberId:idOf("Agent"),payload:{text:"归档口令 AI",mentions:[]}});
    hub.store.appendEvent({...base,payload:{text:"归档口令 RETRACT",mentions:[],recalledAt:1}});
    let lookup="";
    adapter.scripts.set("Agent",async c=>{
      lookup=await c.tool("read_history",{query:"归档口令"});
      c.say("OK");
    });
    assert.equal((await hub.updateGroup(group.id,{localTaskSearch:true})).localTaskSearch,true);
    await hub.updateGroup(group.id,{localTaskSearch:false});
    await hub.sendMessage(group.id,topicId,"@Agent 查归档口令");
    await waitFor(()=>!!lookup);
    const parsed=JSON.parse(lookup);
    assert.equal(parsed.semantic,false);
    assert.deepEqual(parsed.facts.map((f:{id:number})=>f.id),[allowed.id]);
  } finally {await hub.close();}
});

test("升级等待暂停队列、正在执行的轮次和临近唤醒，远期唤醒可以跨重启",async()=>{
  const {hub,adapter,group,idOf,topicId}=await setup([draft("Astra")],{useGit:false});
  let resume!:()=>void;
  const hold=new Promise<void>(resolve=>{resume=resolve});
  let entered=false;
  adapter.scripts.set("Astra",async c=>{
    entered=true;
    await hold;
    await c.tool("schedule_wake",{minutes:10,note:"回看"});
    c.say("ok");
  });
  try {
    assert.equal(hub.updateBlocker(),undefined);
    await hub.pauseMember(idOf("Astra"),true);
    await hub.sendMessage(group.id,topicId,"@Astra 开始");
    assert.ok(hub.updateBlocker());
    await hub.pauseMember(idOf("Astra"),false);
    await waitFor(()=>entered);
    assert.ok(hub.updateBlocker());
    resume();
    await waitFor(()=>hub.store.getMemberState(idOf("Astra")).turns===1 && !hub.updateBlocker());
    assert.match(hub.updateBlocker(Date.now()+9*60000) ?? "",/定时/);
  } finally {resume(); await hub.close();}
});

test("旧群在活跃会话升级后按需补训，MCP 统计持久化，未写入参数", async () => {
  const adapter = new FakeAdapter();
  adapter.scripts.set("A", async c => {
    await c.tool("member_guide",{section:"tasks"});
    c.say("OK");
  });
  const file=join(tmp("guide-db-"),"hub.db");
  const {hub,group,topicId,idOf}=await setup([draft("A")],{adapter,dbPath:file,useGit:false});
  const key="training:"+idOf("A");
  try {
    async function ask(text:string,n:number){
      await hub.sendMessage(group.id,topicId,"@A "+text);
      await waitFor(()=>hub.store.listTurnLogs(group.id).length>=n,8000,"guide wake");
      return adapter.promptsOf("A")[n-1]!;
    }
    assert.match(await ask("你好",1),/\[群匠\].*member_guide/);
    assert.doesNotMatch(await ask("继续",2),/\[群匠\]/);
    hub.store.setSetting(key,{version:"old",roles:["owner"],recent:{}});
    assert.match(await ask("第一阶段",3),/\[群匠\].*member_guide.*缺阶段记录/);
    assert.doesNotMatch(await ask("第一阶段",4),/\[群匠\]/);
    assert.match(await ask("准备交付",5),/\[群匠\].*share_artifact/);
    assert.equal(adapter.log.starts.length,1);
    const features=(await hub.getSnapshot(group.id)).features!;
    assert.equal(features.tools.member_guide?.calls,5);
    assert.equal(features.tools.member_guide?.errors,0);
    assert.ok(features.names.includes("request_approval"));
    assert.ok(!JSON.stringify(features.tools).includes("tasks"));
  } finally {await hub.close();}
  const db=new Store(file);
  try {
    assert.equal(db.getSetting<{tools:{member_guide:{calls:number}}}>("features:"+group.id)?.tools.member_guide.calls,5);
    assert.ok(db.getSetting(key));
  } finally { db.close(); }
});

test("唤醒任务卡和推断的用量归属只取当前话题，切回后完整保留",async()=>{
 const adapter=new FakeAdapter();
 adapter.scripts.set("A",async c=>c.say("收到"));
 const {hub,group,topicId,idOf}=await setup([draft("A")],{adapter,useGit:false});
 try{
  const ownerId=idOf("A");
  const side=await hub.createTopic(group.id,"分组核算",[ownerId]);
  const job={id:"one",code:"T-1",groupId:group.id,topicId,ownerId,title:"主线核算",acceptance:"核对主线金额",scopeGlobs:[],assignedBy:null,proposed:false,status:"doing" as const,createdAt:1,updatedAt:1};
  hub.store.saveTask(job);
  hub.store.saveTask({...job,id:"two",code:"T-2",title:"支线核算",topicId:side.id,acceptance:"分组核对准则"});
  for(const [i,topic] of [topicId,side.id].entries()){
    await hub.sendMessage(group.id,topic,"@A 继续");
    await waitFor(()=>hub.store.listTurnLogs(group.id).length>i,8000,"task projection");
    const p=adapter.promptsOf("A")[i]!;
    assert.ok(p.includes(i?"分组核对准则":"核对主线金额"));
    assert.ok(!p.includes(i?"核对主线金额":"分组核对准则"));
    assert.equal(hub.store.listTurnLogs(group.id)[i]?.taskId,i?"two":"one");
  }
 }finally{await hub.close()}
});

for (const [scenario,renew] of [["same",true],["changed",false],["disabled",false],["small",false],["parallel",false],["vague",false],["suffix",false],["negated",false],["later",false]] as const){
 test("checkpoint renewal: "+scenario,async()=>{
  const adapter=new FakeAdapter("codex");
  const {hub,group,topicId,idOf}=await setup([draft("A",{providerId:"codex"})],{adapter,useGit:false});
  try{
   const ownerId=idOf("A");
   const task={id:"job",code:"T-1",groupId:group.id,topicId,ownerId,title:"fixture",acceptance:"",
    status:"doing" as const,assignedBy:null,proposed:false,scopeGlobs:[],createdAt:1,updatedAt:1};
   hub.store.saveTask(task);
   if(scenario==="parallel")hub.store.saveTask({...task,id:"other",code:"T-2"});
   if(scenario!=="disabled")await hub.updateGroup(group.id,{checkpointRenewal:true});
   let n=0;
   adapter.scripts.set("A",async c=>{
     if(++n===1){
       await c.tool("update_task",{taskId:"T-1",status:"doing",checkpoint:true,note:"已验证分片1到48，下一片49，代号BLUE84，清单out/r.tsv，只读，下一步复核三项"});
       if(scenario==="later")c.cli("Read",{path:"x"});
       c.context(scenario==="small"?30000:90000,500000);
     }
     c.say("OK");
   });
   await hub.sendMessage(group.id,topicId,"@A T-1");
   await waitFor(()=>hub.store.listTurnLogs(group.id).length===1);
   if(scenario==="changed")hub.store.saveTask({...task,updatedAt:2});
   assert.equal(adapter.log.starts.length,1);
   await hub.sendMessage(group.id,topicId,scenario==="suffix"?"@A 继续 T-1，但保持原会话":scenario==="vague"?"@A 继续":scenario==="negated"?"@A 不要继续 T-1":"@A 继续 T-1");
   await waitFor(()=>hub.store.listTurnLogs(group.id).length>=2);
   assert.equal(adapter.log.starts.length,renew?2:1);
   if(renew)assert.match(adapter.promptsOf("A")[1]!,/BLUE84/);
   assert.equal(n,2);
  }finally{await hub.close()}
 });
}

test("CLI 用量分组仅取最近 50 个成功的完整样本，缺失上下文不补零",()=>{
 const db=new Store(":memory:");
 try{
 const row={providerId:"codex",memberId:"m",groupId:"g",reason:"message",taskId:null,taskVia:null,outcome:"ok" as const,reported:true,input:200,output:20,cached:100,promptChars:80,tools:0,startedAt:1,endedAt:2};
 db.addTurnLog({...row,input:10000});
 for(let i=0;i<49;i++)db.addTurnLog(row);
 db.addTurnLog({...row,contextTokens:190});
 db.addTurnLog({...row,input:10000,reported:false});
 db.addTurnLog({...row,input:10000,outcome:"failed"});
 db.addTurnLog({...row,groupId:"other",input:10000});
 const report=db.usageSummary("g").cliCosts;
 assert.equal(report.length,1);
 assert.deepEqual({...report[0]},{provider:"codex",turns:50,input:200,output:20,cached:100,promptChars:80,contexts:1,contextTokens:190});
 assert.equal(db.usageSummary("other").cliCosts[0]!.contextTokens,null);
 }finally{db.close()}
});

test("read_context 一次取得本话题用户原文、规格与手册", async () => {
  const adapter = new FakeAdapter();
  let answer = "";
  adapter.scripts.set("A", async c => {
    answer = await c.tool("read_context", { queries: ["口令", "目的地"], spec: ["验收"], section: "memory" });
    c.say("OK");
  });
  const { hub, group, topicId } = await setup([draft("A")], { adapter, useGit: false });
  try {
    writeFileSync(join(group.rootDir, "SPEC.md"), "验收条款XYZ");
    hub.store.appendEvent({groupId: group.id, topicId, memberId: null, kind: "message",
      payload: { text: "口令ABC，目的地DEF", mentions: [] }, rootId: null, hops: 0 });
    await hub.sendMessage(group.id, topicId, "@A 查一下");
    await waitFor(() => hub.store.listTurnLogs(group.id).length > 0);
    assert.match(answer, /口令ABC/);
    assert.match(answer, /验收条款XYZ/);
    assert.match(answer, /read_history/);
    assert.equal(JSON.parse(answer).history.facts.length, 1);
  } finally {
    await hub.close();
  }
});

test("文件验收在用户提交、独立复核和依赖派发时核对版本", async () => {
  const {hub,group,topicId}=await setup([draft("A")],{useGit:false});
  const root=group.rootDir;
  try{
    const input={title:"报告",topicId,ownerId:null,scopeGlobs:[],acceptance:"@input source.txt\n@output report.pdf"};
    const t=await hub.createTask(group.id,input);
    const done=()=>hub.updateTask(t.id,{status:"done"});
    await assert.rejects(done(),/source.txt/);
    writeFileSync(join(root,"source.txt"),"test");
    writeFileSync(join(root,"report.pdf"),"<html>wrong</html>");
    await assert.rejects(done(),/PDF/);
    writeFileSync(join(root,"report.pdf"),"%PDF-1.4\n%%EOF");
    await hub.updateTask(t.id,{status:"review"});
    writeFileSync(join(root,"source.txt"),"edit");
    await assert.rejects(done(),/版本/);
    await hub.updateTask(t.id,{status:"blocked"});
    const accepted=await done();
    assert.equal(accepted.fileChecks?.length,2);
    const {lookupAssets}=await import("../src/hub/assets.js");
    const lookup=async()=> (await lookupAssets(hub.store,group.id,topicId,["report.pdf"],()=>true))[0]!.items[0]!;
    assert.equal((await lookup()).status,"verified");
    assert.equal((await lookup()).versions?.length,1);
    const child=await hub.createTask(group.id,{...input,acceptance:"@output report.pdf",dependsOn:[t.id]});
    await hub.updateTask(child.id,{status:"done"});
    writeFileSync(join(root,"source.txt"),"new");
    assert.equal((await lookup()).status,"stale");
    await assert.rejects(hub.createTask(group.id,{...input,acceptance:"",dependsOn:[t.id]}),/版本/);
    await hub.updateTask(t.id,{status:"todo"});
    await done();
    await assert.rejects(hub.createTask(group.id,{...input,acceptance:"",dependsOn:[child.id]}),/换版/);
    assert.equal((await lookupAssets(hub.store,group.id,"unrelated",["report.pdf"],()=>true))[0]!.items[0]!.source,undefined);
  }finally{await hub.close()}
});

test("模拟成员提交缺失文件时，验收人与下游均不启动",async()=>{
  const adapter=new FakeAdapter();
  let response="";
  adapter.scripts.set("Maker",async c=>{response=await c.tool("update_task",{taskId:"T-1",status:"done",note:"已提交"});c.say("OK")});
  const {hub,group,topicId,idOf}=await setup([draft("Maker"),draft("Check"),draft("Next")],{useGit:false,adapter});
  try{
    const input={topicId,title:"交接",acceptance:"必须存在 missing.pdf",scopeGlobs:[]};
    const t=await hub.createTask(group.id,{...input,ownerId:idOf("Maker"),reviewerId:idOf("Check")});
    const d=await hub.createTask(group.id,{...input,ownerId:idOf("Next"),dependsOn:[t.id]});
    await waitFor(()=>!!response);
    assert.match(response,/missing.pdf/);
    assert.equal(hub.store.getTask(t.id)?.status,"todo");
    assert.equal(hub.store.getTask(d.id)?.waitingForDeps,true);
    assert.equal(adapter.promptsOf("Check").length+adapter.promptsOf("Next").length,0);
  }finally{await hub.close()}
});

test("后台并行标记与普通预约共存，拒绝旧标记并合并失败与完成",async()=>{
  const adapter=new FakeAdapter();
  const {hub,group,topicId}=await setup([draft("A")],{adapter,useGit:false});
  const result:string[]=[];
  const put=(path:string)=>writeFileSync(join(group.rootDir,path),"done");
  put("old.done");
  adapter.scripts.set("A",async c=>{
    if(!result.length){
      result.push(await c.tool("schedule_wake",{minutes:20,note:"regular"}));
      for(const waitFor of [["old.done"],["../bad"],["a.done","b.done"],["c.done"]])
        result.push(await c.tool("schedule_wake",{minutes:5,waitFor,failFile:"err"+waitFor.length}));
    }
    c.say("OK");
  });
  try{
    await hub.sendMessage(group.id,topicId,"@A start");
    await waitFor(()=>result.length===5,8000);
    assert.match(result[1]!,/标记已存在/);assert.match(result[2]!,/相对/);
    assert.equal((await hub.backgroundJobs(group.id)).length,2);
    put("a.done");await new Promise(r=>setTimeout(r,2000));
    assert.ok((await hub.backgroundJobs(group.id)).every(x=>!x.ended));
    put("b.done");put("err1");
    await waitFor(()=>adapter.promptsOf("A").length===2,14000);
    const reply=adapter.promptsOf("A")[1]!;
    assert.match(reply,/marked/);assert.match(reply,/failed/);
    assert.equal(Object.keys(hub.store.getSetting("scheduledWakes")??{}).length,1);
  }finally{await hub.close()}
});

test("桌面确认必需，普通 AI 自动批准不能启动本地计算",async()=>{
 const {hub,group,topicId}=await setup([draft("A")],{useGit:false});
 try{
   await hub.updateGroup(group.id,{autoApprove:true});
   await assert.rejects(hub.startBackground(group.id,{title:"test",topicId,exe:process.execPath,args:["--version"],minutes:2}),/未确认/);
   assert.deepEqual(await hub.backgroundJobs(group.id),[]);
 }finally{await hub.close()}
});

test("Codex 连续重连不算进度，尚未做事时只重开一次",async()=>{
  const adapter=new FakeAdapter("codex");
  let attempts=0;
  adapter.scripts.set("A",async c=>{
    attempts++;
    for(let i=0;i<40&&!c.interrupted;i++){
      c.reconnect();await new Promise(r=>setTimeout(r,15));
    }
    if(!c.interrupted)c.say("unexpected");
  });
  const {hub,group,topicId}=await setup([draft("A",{providerId:"codex"})],{adapter,useGit:false,turnMinuteMs:45});
  try{
    await hub.sendMessage(group.id,topicId,"@A test");
    await waitFor(()=>hub.store.listTurnLogs(group.id).length>=2,13000);
    assert.equal(attempts,2);
    assert.deepEqual(hub.store.listTurnLogs(group.id).map(t=>t.outcome).sort(),["failed","retried"]);
  }finally{await hub.close()}
});
test("工作开始后不静默重跑，重复读保留结果并仅提醒一次",async()=>{
  const adapter=new FakeAdapter("codex");
  let warnings=0,calls=0;
  adapter.scripts.set("A",async c=>{
    for(let i=0;i<5;i++){c.cli("Read",{file_path:"demo.txt"});calls++}
    for(let i=0;i<15;i++){c.reconnect();await new Promise(r=>setTimeout(r,20))}
    warnings=c.steered.length;
    c.say("DONE");
  });
  const {hub,group,topicId}=await setup([draft("A",{providerId:"codex"})],{adapter,useGit:false,turnMinuteMs:50});
  try{
    await hub.sendMessage(group.id,topicId,"@A work");
    await waitFor(()=>hub.store.listTurnLogs(group.id).length>=1,4000);
    assert.equal(hub.store.listTurnLogs(group.id)[0]?.outcome,"ok");
    assert.equal(warnings,1);
    assert.equal(calls,5);
  }finally{await hub.close()}
});

test("规格评估只对指定任务给全文，普通查询按最新版本命中，用户要求全文仍优先",async()=>{
  const {hub,group,topicId,adapter}=await setup([draft("A")],{useGit:false,dispatchMode:"confirm"});
  try{
    const path=join(group.rootDir,"SPEC.md");
    const text="压缩核验标识"+"空".repeat(13000)+"核对代号=red";
    writeFileSync(path,text);
    await hub.updateGroup(group.id,{specCompact:"suggest"});
    (hub as unknown as {checkSpecs():void}).checkSpecs();
    const t=hub.store.listTasks(group.id).find(x=>x.systemKind==="spec-review")!;
    await hub.confirmTask(t.id,true);
    await waitFor(()=>hub.store.listTurnLogs(group.id).length===1,6000);
    assert.ok(adapter.promptsOf("A")[0]!.includes(text));
    writeFileSync(path,text.replace("red","sky"));
    await hub.sendMessage(group.id,topicId,"@A 请按当前 SPEC 核对核对代号。");
    await waitFor(()=>hub.store.listTurnLogs(group.id).length===2,6000);
    const prompt=adapter.promptsOf("A")[1]!;
    assert.match(prompt,/核对代号=sky/);
    assert.doesNotMatch(prompt,/压缩核验标识/);
    await hub.updateGroup(group.id,{requireFullSpec:true});
    await hub.sendMessage(group.id,topicId,"@A 查规格：核对代号");
    await waitFor(()=>hub.store.listTurnLogs(group.id).length===3,6000);
    assert.ok(adapter.promptsOf("A")[2]!.includes(text.replace("red","sky")));
  }finally{await hub.close()}
});
