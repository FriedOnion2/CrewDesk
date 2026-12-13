// v0.1.14：主持人 @ 的成员回复完后自动交回主持人；成员用 schedule_wake 约时间回来
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hub } from "../src/hub/hub.js";
import type { GroupEvent, MemberDraft, MemberRuntime, MessagePayload } from "../src/shared/types.js";
import { FakeAdapter, waitFor } from "./fake-adapter.js";

function tmp(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function draft(name: string, over: Partial<MemberDraft> = {}): MemberDraft {
  return { providerId: "fake", name, model: "fake-1", effort: "low", roleIds: ["implementer"], roleExtra: "", permissionTier: "readonly", ...over };
}

async function setup(members: MemberDraft[], adapter: FakeAdapter, dbPath = join(tmp("awg-0114-db-"), "hub.db"), hostIndex?: number, extra: { turnMinuteMs?: number } = {}) {
  process.env.AIWG_WORKSPACES ??= tmp("awg-0114-ws-");
  const hub = new Hub({ dbPath, adapters: [adapter], modelsFile: join(tmp("awg-0114-m-"), "m.json"), watchModels: false, maxConcurrentPerProvider: 3, ...extra });
  await hub.start();
  const events: GroupEvent[] = [];
  const runtimes = new Map<string, MemberRuntime>();
  hub.onUpdate((u) => {
    if (u.type === "event") events.push(u.event);
    if (u.type === "event_patch") {
      const i = events.findIndex((e) => e.id === u.event.id);
      if (i >= 0) events[i] = u.event;
    }
    if (u.type === "runtime") runtimes.set(u.runtime.memberId, u.runtime);
  });
  const root = join(tmp("awg-0114-proj-"), "proj");
  const group = await hub.createGroup({ name: "收回复群", rootDir: root, goal: "", dispatchMode: "auto", members, useGit: false, ...(hostIndex !== undefined ? { hostIndex } : {}) });
  const snap = await hub.getSnapshot(group.id);
  const topicId = snap.topics[0]!.id;
  const idOf = (name: string) => snap.members.find((m) => m.name === name)!.id;
  const sysTexts = () => events.filter((e) => e.kind === "system").map((e) => (e.payload as { text: string }).text);
  const msgsOf = (name: string | null) => events.filter((e) => e.kind === "message" && e.memberId === (name === null ? null : idOf(name)));
  return { hub, group, topicId, events, runtimes, idOf, sysTexts, msgsOf };
}

test("主持人 @ 了两位成员：两人都回完后主持人被叫回一次，带上两条回复", async () => {
  const adapter = new FakeAdapter();
  let hostTurns = 0;
  adapter.scripts.set("Lead", async (c) => {
    hostTurns++;
    if (hostTurns === 1) await c.tool("post_message", { text: "请两位评审方案", mentions: ["Sol", "Astra"] });
    else c.say("[不发言]");
  });
  adapter.scripts.set("Sol", async (c) => c.say("Sol：方案可以"));
  adapter.scripts.set("Astra", async (c) => {
    await new Promise((r) => setTimeout(r, 300));
    c.say("Astra：第 3 步要改");
  });
  const { hub, group, topicId, msgsOf } = await setup([draft("Lead", { roleIds: ["host"] }), draft("Sol"), draft("Astra")], adapter, undefined, 0);
  try {
    await hub.sendMessage(group.id, topicId, "开始吧");
    await waitFor(() => hostTurns >= 2, 10000, "主持人被叫回");
    const replies = [...msgsOf("Sol"), ...msgsOf("Astra")].map((e) => e.id);
    assert.equal(replies.length, 2);
    const prompts = adapter.promptsOf("Lead");
    const back = prompts[1]!;
    assert.match(back, /回复了/);
    for (const id of replies) assert.ok(back.includes(`#${id}`), `叫回主持人的原因里有 #${id}`);
    // 主持人这轮 [不发言]：不会再转下去
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(hostTurns, 2, "只叫回一次");
    const ask = msgsOf("Lead")[0]!;
    const d = (ask.payload as MessagePayload).delivery ?? {};
    assert.ok(Object.values(d).every((s) => s === "replied"), JSON.stringify(d));
  } finally {
    await hub.close();
  }
});

test("成员回复时自己 @ 了主持人：主持人只醒一次，不重复叫", async () => {
  const adapter = new FakeAdapter();
  let hostTurns = 0;
  adapter.scripts.set("Lead", async (c) => {
    hostTurns++;
    if (hostTurns === 1) await c.tool("post_message", { text: "Sol 看一下", mentions: ["Sol"] });
    else c.say("[不发言]");
  });
  adapter.scripts.set("Sol", async (c) => {
    await c.tool("post_message", { text: "看完了，有问题", mentions: ["Lead"] });
  });
  const { hub, group, topicId } = await setup([draft("Lead", { roleIds: ["host"] }), draft("Sol")], adapter, undefined, 0);
  try {
    await hub.sendMessage(group.id, topicId, "开始吧");
    await waitFor(() => hostTurns >= 2, 10000, "主持人被 @ 叫醒");
    await new Promise((r) => setTimeout(r, 800));
    assert.equal(hostTurns, 2, "@ 已经叫醒过，收回复不再叫");
  } finally {
    await hub.close();
  }
});

test("关掉「把回复交回主持人」后，成员回复不叫醒主持人", async () => {
  const adapter = new FakeAdapter();
  let hostTurns = 0;
  adapter.scripts.set("Lead", async (c) => {
    hostTurns++;
    await c.tool("post_message", { text: "Sol 看一下", mentions: ["Sol"] });
  });
  let solDone = false;
  adapter.scripts.set("Sol", async (c) => {
    c.say("看完了");
    solDone = true;
  });
  const { hub, group, topicId, sysTexts } = await setup([draft("Lead", { roleIds: ["host"] }), draft("Sol")], adapter, undefined, 0);
  try {
    await hub.updateGroup(group.id, { hostCollect: false });
    assert.ok(sysTexts().some((t) => /不再自动叫回主持人/.test(t)));
    await hub.sendMessage(group.id, topicId, "开始吧");
    await waitFor(() => solDone, 10000, "Sol 回复");
    await new Promise((r) => setTimeout(r, 600));
    assert.equal(hostTurns, 1);
  } finally {
    await hub.close();
  }
});

test("schedule_wake：约好时间、群里有记录、到点叫醒、可以取消，急停清掉", async () => {
  const adapter = new FakeAdapter();
  const results: string[] = [];
  let turns = 0;
  adapter.scripts.set("Sol", async (c) => {
    turns++;
    if (turns === 1) results.push(await c.tool("schedule_wake", { minutes: 40, note: "看服务器下载跑完没有" }));
    c.say(turns === 1 ? "下载开始了，40 分钟后回来看" : "回来看了：下载完成");
  });
  const { hub, group, topicId, runtimes, idOf, sysTexts } = await setup([draft("Sol")], adapter);
  try {
    await hub.sendMessage(group.id, topicId, "@Sol 开始下载");
    await waitFor(() => turns === 1 && results.length === 1, 10000, "约好时间");
    assert.match(results[0]!, /叫醒你/);
    assert.ok(sysTexts().some((t) => /Sol 约了 40 分钟后.*看服务器下载跑完没有/.test(t)));
    const sol = idOf("Sol");
    const rt = runtimes.get(sol)!;
    assert.ok(rt.wakeAt && rt.wakeAt > Date.now() + 39 * 60_000, "成员卡上显示回来时间");
    assert.equal(rt.wakeNote, "看服务器下载跑完没有");
    assert.ok(hub.store.getSetting<Record<string, unknown>>("scheduledWakes")?.[sol], "存下来了，重启接着算");

    // 到点（直接触发定时器的回调）
    (hub as unknown as { fireScheduledWake(id: string): void }).fireScheduledWake(sol);
    await waitFor(() => turns === 2, 10000, "到点叫醒");
    assert.match(adapter.promptsOf("Sol")[1]!, /到了你 .* 约的回来时间：看服务器下载跑完没有/);
    assert.equal(runtimes.get(sol)!.wakeAt, undefined, "叫醒后清掉");

    // 再约一次，你手动取消
    await new Promise((r) => setTimeout(r, 200));
    (hub as unknown as { memberScheduleWake(who: { memberId: string }, a: { minutes: number; note?: string }): string }).memberScheduleWake({ memberId: sol }, { minutes: 5 });
    assert.ok(runtimes.get(sol)!.wakeAt);
    await hub.cancelScheduledWake(sol);
    assert.equal(runtimes.get(sol)!.wakeAt, undefined);
    assert.ok(sysTexts().some((t) => /你取消了 Sol 约好的/.test(t)));

    // 急停清掉约定
    (hub as unknown as { memberScheduleWake(who: { memberId: string }, a: { minutes: number }): string }).memberScheduleWake({ memberId: sol }, { minutes: 5 });
    await hub.emergencyStop(group.id);
    assert.equal(runtimes.get(sol)!.wakeAt, undefined);
    assert.ok(sysTexts().some((t) => /取消了 1 个约好的回来时间/.test(t)));
    assert.equal(hub.store.getSetting<Record<string, unknown>>("scheduledWakes")?.[sol], undefined);
    assert.throws(() => (hub as unknown as { memberScheduleWake(who: { memberId: string }, a: { minutes: number }): string }).memberScheduleWake({ memberId: sol }, { minutes: 5 }), /冻结/);
  } finally {
    await hub.close();
  }
});

test("schedule_wake：参数检查，你没发话时自己约的次数有上限", async () => {
  const adapter = new FakeAdapter();
  const { hub, idOf } = await setup([draft("Sol")], adapter);
  const sched = (minutes: number) =>
    (hub as unknown as { memberScheduleWake(who: { memberId: string }, a: { minutes: number }): string }).memberScheduleWake({ memberId: idOf("Sol") }, { minutes });
  try {
    assert.throws(() => sched(721), /720/);
    assert.throws(() => sched(-1), /0–720/);
    assert.match(sched(0), /没有约好/);
    for (let i = 0; i < 24; i++) sched(10);
    assert.throws(() => sched(10), /先停下来等用户/);
  } finally {
    await hub.close();
  }
});

test("schedule_wake：软件关着时到点的，重启后几秒内叫醒", async () => {
  const adapter = new FakeAdapter();
  let turns = 0;
  adapter.scripts.set("Sol", async (c) => {
    turns++;
    c.say("回来了");
  });
  const dbPath = join(tmp("awg-0114-db-"), "hub.db");
  const first = await setup([draft("Sol")], adapter, dbPath);
  const sol = first.idOf("Sol");
  (first.hub as unknown as { memberScheduleWake(who: { memberId: string }, a: { minutes: number; note?: string }): string }).memberScheduleWake({ memberId: sol }, { minutes: 30, note: "看结果" });
  const saved = first.hub.store.getSetting<Record<string, { at: number }>>("scheduledWakes")!;
  first.hub.store.setSetting("scheduledWakes", { [sol]: { ...saved[sol]!, at: Date.now() - 60_000 } });
  await first.hub.close();

  const hub = new Hub({ dbPath, adapters: [adapter], modelsFile: join(tmp("awg-0114-m-"), "m.json"), watchModels: false });
  await hub.start();
  try {
    await waitFor(() => turns === 1, 10000, "重启后叫醒");
    assert.match(adapter.promptsOf("Sol")[0]!, /看结果/);
  } finally {
    await hub.close();
  }
});

test("追加：成员还在干这条时直接塞进它这一轮；干完的重新叫醒，带上补充", async () => {
  const adapter = new FakeAdapter();
  let seen: string[] = [];
  let solTurns = 0;
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  adapter.scripts.set("Sol", async (c) => {
    solTurns++;
    if (solTurns === 1) {
      await waitFor(() => c.steered.length > 0, 8000, "收到追加");
      seen = [...c.steered];
      await gate;
    }
    c.say(`Sol 第 ${solTurns} 轮`);
  });
  adapter.scripts.set("Astra", async (c) => c.say("Astra 看完了"));
  const { hub, group, topicId, events, idOf } = await setup([draft("Sol"), draft("Astra")], adapter);
  try {
    const orig = await hub.sendMessage(group.id, topicId, "@Sol @Astra 看一下下载脚本");
    // Astra 很快干完；Sol 还在干
    await waitFor(() => ((events.find((e) => e.id === orig.id)?.payload as MessagePayload).delivery ?? {})[idOf("Astra")] === "replied", 8000, "Astra 回完");
    const add = await hub.appendToMessage(orig.id, "服务器是公司的，别装东西");
    const p = add.payload as MessagePayload;
    assert.equal(p.appendTo, orig.id);
    assert.equal(p.delivery?.[idOf("Sol")], "working", "Sol 在干：塞进这一轮");
    assert.equal(p.delivery?.[idOf("Astra")], "queued", "Astra 干完了：重新叫醒");
    await waitFor(() => seen.length > 0, 8000, "Sol 收到");
    assert.match(seen[0]!, new RegExp(`给 #${orig.id} 追加了补充.*别装东西`));
    await waitFor(() => adapter.promptsOf("Astra").length === 2, 8000, "Astra 被叫醒");
    assert.match(adapter.promptsOf("Astra")[1]!, new RegExp(`追加了补充（#${add.id}）`));
    release();
    // Sol 这一轮结束：追加的那条也记成处理完
    await waitFor(() => ((events.find((e) => e.id === add.id)?.payload as MessagePayload).delivery ?? {})[idOf("Sol")] === "replied", 8000, "追加送达状态");
    assert.equal(solTurns, 1, "塞进去的不会再单独叫醒 Sol");
    await assert.rejects(hub.appendToMessage(events.find((e) => e.memberId === idOf("Astra") && e.kind === "message")!.id, "x"), /只能给你自己发的/);
  } finally {
    await hub.close();
  }
});

test("追加可以只发给选中的人；正文里 @ 的人也叫上；一个都不选会被拒", async () => {
  const adapter = new FakeAdapter();
  const { hub, group, topicId, events, idOf } = await setup([draft("Sol"), draft("Astra"), draft("Neon")], adapter);
  try {
    const orig = await hub.sendMessage(group.id, topicId, "@Sol @Astra 看一下下载脚本");
    const done = (id: number, who: string) => ((events.find((e) => e.id === id)?.payload as MessagePayload).delivery ?? {})[idOf(who)] === "replied";
    await waitFor(() => done(orig.id, "Sol") && done(orig.id, "Astra"), 8000, "两人回完");
    const add = await hub.appendToMessage(orig.id, "只要 Astra 再看一眼，顺便 @Neon 也看看", [], [idOf("Astra")]);
    const d = (add.payload as MessagePayload).delivery ?? {};
    assert.deepEqual(Object.keys(d).sort(), [idOf("Astra"), idOf("Neon")].sort(), "只发给 Astra 和正文 @ 的 Neon");
    await waitFor(() => adapter.promptsOf("Neon").length === 1 && adapter.promptsOf("Astra").length === 2, 8000, "两人被叫醒");
    assert.equal(adapter.promptsOf("Sol").length, 1, "Sol 没被叫");
    assert.match(adapter.promptsOf("Neon")[0]!, new RegExp(`这是对 #${orig.id} 的补充`));
    await assert.rejects(hub.appendToMessage(orig.id, "谁都不发", [], []), /至少选一个/);
  } finally {
    await hub.close();
  }
});

test("先发一句「我去查」、又干了活，最后的回答是结果：代发到群里；发完就收尾的仍并成收尾日志", async () => {
  const adapter = new FakeAdapter();
  adapter.scripts.set("Sol", async (c) => {
    await c.tool("post_message", { text: "在连服务器看显卡" });
    c.cli("PowerShell", { command: "nvidia-smi" });
    c.say("两块显卡基本空着：0 号 3%，1 号 0%");
  });
  adapter.scripts.set("Astra", async (c) => {
    c.cli("Read", { file_path: "a.txt" });
    await c.tool("post_message", { text: "看完了，没问题" });
    c.say("收工。");
  });
  const { hub, group, topicId, events, msgsOf, idOf } = await setup([draft("Sol"), draft("Astra")], adapter);
  try {
    const ask = await hub.sendMessage(group.id, topicId, "@Sol @Astra 看一下");
    const st = (who: string) => ((events.find((e) => e.id === ask.id)?.payload as MessagePayload).delivery ?? {})[idOf(who)];
    await waitFor(() => st("Sol") === "replied" && st("Astra") === "replied", 8000, "两人跑完");
    const sol = msgsOf("Sol").map((e) => (e.payload as MessagePayload).text);
    assert.deepEqual(sol, ["在连服务器看显卡", "两块显卡基本空着：0 号 3%，1 号 0%"], "结果代发了");
    const astra = msgsOf("Astra").map((e) => (e.payload as MessagePayload).text);
    assert.deepEqual(astra, ["看完了，没问题"], "发完就收尾：不重复发");
    assert.ok(events.some((e) => e.kind === "worklog" && e.memberId === idOf("Astra") && (e.payload as { tail?: boolean }).tail));
  } finally {
    await hub.close();
  }
});

test("撤回：排队的不再跑，正在干的收到「别再按它做」，成员提示里只剩「已撤回」，搜不到原文", async () => {
  const adapter = new FakeAdapter();
  let steered: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let solTurns = 0;
  adapter.scripts.set("Sol", async (c) => {
    solTurns++;
    if (solTurns === 1) {
      await waitFor(() => c.steered.length > 0, 8000, "收到撤回");
      steered = [...c.steered];
      await gate;
    }
    c.say("好的");
  });
  let neonTurns = 0;
  adapter.scripts.set("Neon", async (c) => {
    neonTurns++;
    c.say("Neon 收到");
  });
  const { hub, group, topicId, events, idOf, sysTexts } = await setup([draft("Sol"), draft("Neon")], adapter);
  try {
    // 先让 Neon 忙着，第二条消息就会在它那里排队
    const busy = await hub.sendMessage(group.id, topicId, "@Sol 删掉服务器上的旧数据");
    await waitFor(() => adapter.promptsOf("Sol").length === 1, 8000, "Sol 开干");
    const rec = await hub.recallMessage(busy.id);
    assert.ok((rec.payload as MessagePayload).recalledAt);
    await waitFor(() => steered.length > 0, 8000, "Sol 收到撤回");
    assert.match(steered[0]!, new RegExp(`撤回了 #${busy.id}.*别再按它做`));
    assert.ok(sysTexts().some((t) => new RegExp(`你撤回了 #${busy.id}：已通知 Sol`).test(t)));
    await assert.rejects(hub.recallMessage(busy.id), /已经撤回/);
    await assert.rejects(hub.appendToMessage(busy.id, "补充"), /已经撤回/);
    release();
    await waitFor(() => solTurns === 1 && ((events.find((e) => e.id === busy.id)?.payload as MessagePayload).delivery ?? {})[idOf("Sol")] === "replied", 8000, "Sol 跑完");

    // Neon 先被叫去干活；第二条 @Neon 在它那儿排队，撤回后就不跑了
    let hold!: () => void;
    const neonGate = new Promise<void>((r) => (hold = r));
    adapter.scripts.set("Neon", async (c) => {
      neonTurns++;
      if (neonTurns === 1) await neonGate;
      c.say("Neon 收到");
    });
    await hub.sendMessage(group.id, topicId, "@Neon 先看 A");
    await waitFor(() => neonTurns === 1, 8000, "Neon 开干");
    const queued = await hub.sendMessage(group.id, topicId, "@Neon 再看 B（这句要撤回）");
    await hub.recallMessage(queued.id);
    assert.equal(((events.find((e) => e.id === queued.id)?.payload as MessagePayload).delivery ?? {})[idOf("Neon")], "cancelled");
    assert.ok(sysTexts().some((t) => /1 个排队的唤醒不再跑/.test(t)));
    hold();
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(neonTurns, 1, "撤回的那次没跑");

    // 之后谁拿提示，都只看到「已撤回」，搜也搜不到原文
    await hub.sendMessage(group.id, topicId, "@Sol 现在看一下进度");
    await waitFor(() => solTurns === 2, 8000, "Sol 第二轮");
    const p2 = adapter.promptsOf("Sol")[1]!;
    assert.ok(!p2.includes("再看 B"), "原文不再给成员看");
    assert.match(p2, new RegExp(`#${queued.id} 用户：（这条已撤回，别按它做）`));
    const found = await hub.searchEvents(group.id, "旧数据");
    assert.equal(found.length, 0);
  } finally {
    await hub.close();
  }
});

test("私聊：成员卡上点「私聊」建一个只有它的话题，再点还是那个；不 @ 也只叫它", async () => {
  const adapter = new FakeAdapter();
  adapter.scripts.set("Sol", async (c) => c.say("Sol 收到"));
  adapter.scripts.set("Neon", async (c) => c.say("Neon 收到"));
  const { hub, group, idOf } = await setup([draft("Sol"), draft("Neon")], adapter);
  try {
    const t = await hub.privateTopic(idOf("Neon"));
    assert.equal(t.name, "和 Neon");
    assert.deepEqual(t.memberIds, [idOf("Neon")]);
    assert.equal((await hub.privateTopic(idOf("Neon"))).id, t.id, "再点不重复建");
    await hub.sendMessage(group.id, t.id, "帮我看下这个函数");
    await waitFor(() => adapter.promptsOf("Neon").length === 1, 8000, "Neon 被叫");
    assert.match(adapter.promptsOf("Neon")[0]!, /跟你私聊/);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(adapter.promptsOf("Sol").length, 0, "Sol 没被叫");
  } finally {
    await hub.close();
  }
});

test("话题拉人：拉进来的成员 @ 它时先看到话题之前的记录；私聊拉人后不再免 @；全员和讨论话题不能拉", async () => {
  const adapter = new FakeAdapter();
  adapter.scripts.set("Sol", async (c) => c.say("Sol 收到"));
  adapter.scripts.set("Neon", async (c) => c.say("Neon 收到"));
  const { hub, group, topicId, idOf, sysTexts } = await setup([draft("Sol"), draft("Neon")], adapter);
  try {
    const t = await hub.privateTopic(idOf("Neon"));
    await hub.sendMessage(group.id, t.id, "接口文档在 docs/api.md 第三节");
    await waitFor(() => adapter.promptsOf("Neon").length === 1, 8000, "Neon 回");
    const next = await hub.addTopicMembers(t.id, [idOf("Sol"), idOf("Neon")]);
    assert.deepEqual(next.memberIds, [idOf("Neon"), idOf("Sol")]);
    assert.ok(sysTexts().some((s) => /把 Sol 拉进了话题「和 Neon」.*不再是私聊/.test(s)));
    await assert.rejects(hub.addTopicMembers(t.id, [idOf("Sol")]), /已经在这个话题里/);
    await assert.rejects(hub.addTopicMembers(topicId, [idOf("Sol")]), /全员/);

    // 不再免 @：没主持人时不叫人
    await hub.sendMessage(group.id, t.id, "随口说一句");
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(adapter.promptsOf("Neon").length, 1);
    assert.equal(adapter.promptsOf("Sol").length, 0);

    await hub.sendMessage(group.id, t.id, "@Sol 你也看一下");
    await waitFor(() => adapter.promptsOf("Sol").length === 1, 8000, "Sol 被叫");
    assert.match(adapter.promptsOf("Sol")[0]!, /docs\/api\.md 第三节/, "看到拉进来之前的记录");
  } finally {
    await hub.close();
  }
});

test("search_history：成员按关键词搜它在的话题；私聊和没拉它的话题搜不到；可按发言人筛", async () => {
  const adapter = new FakeAdapter();
  const results: string[] = [];
  adapter.scripts.set("Sol", async (c) => {
    if (c.prompt.includes("开始查")) {
      results.push(await c.tool("search_history", { query: "数据库 端口" }));
      results.push(await c.tool("search_history", { query: "数据库", from: "用户" }));
      results.push(await c.tool("search_history", { query: "数据库", from: "不存在的人" }));
      results.push(await c.tool("search_history", { query: "根本没有这个词" }));
    }
    c.say("好");
  });
  adapter.scripts.set("Neon", async (c) => c.say("Neon：数据库端口我记得是 5433"));
  const { hub, group, topicId, idOf } = await setup([draft("Sol"), draft("Neon")], adapter);
  try {
    const a = await hub.sendMessage(group.id, topicId, "约定：数据库端口用 5432");
    const priv = await hub.privateTopic(idOf("Neon"));
    await hub.sendMessage(group.id, priv.id, "私下说：数据库端口其实改成 6000 了");
    await waitFor(() => adapter.promptsOf("Neon").length === 1, 8000, "Neon 回");
    await hub.sendMessage(group.id, topicId, "@Sol 开始查");
    await waitFor(() => results.length === 4, 8000, "Sol 搜完");
    const all = JSON.parse(results[0]!) as { id: number; topic: string; text: string }[];
    assert.deepEqual(all.map((x) => x.id), [a.id], "只搜到主线那条，私聊里的（6000、Neon 的回复）不给看");
    assert.equal(all[0]!.topic, "主线");
    assert.match(all[0]!.text, new RegExp(`#${a.id} 用户：约定：数据库端口用 5432`));
    assert.deepEqual((JSON.parse(results[1]!) as { id: number }[]).map((x) => x.id), [a.id]);
    assert.match(results[2]!, /没有叫「不存在的人」的成员/);
    assert.match(results[3]!, /没搜到/);
  } finally {
    await hub.close();
  }
});

test("SPEC：成员直接改 SPEC.md 后界面几秒内拿到新内容；超长仍逐字保留", async () => {
  const { writeFileSync, readFileSync } = await import("node:fs");
  const adapter = new FakeAdapter();
  adapter.scripts.set("Sol", async (c) => c.say("好"));
  const { hub, group } = await setup([draft("Sol")], adapter);
  const specs: string[] = [];
  hub.onUpdate((u) => {
    if (u.type === "spec" && u.groupId === group.id) specs.push(u.spec);
  });
  try {
    await new Promise((r) => setTimeout(r, 3500)); // 先让它记下现在的样子
    const path = join(group.rootDir, "SPEC.md");
    writeFileSync(path, readFileSync(path, "utf8") + "\n## 新加的一节\n- 第一行\n");
    await waitFor(() => specs.some((s) => s.includes("新加的一节")), 8000, "界面收到新 SPEC");
  } finally {
    await hub.close();
  }
  const { specForPrompt } = await import("../src/hub/context.js");
  const long = Array.from({ length: 900 }, (_, i) => `- 第 ${i} 行：一些说明文字`).join("\n");
  const out = specForPrompt(long);
  assert.equal(out, long);
  assert.equal(specForPrompt("短的"), "短的");
});

test("SPEC 超过上限：自动派「压缩 SPEC.md」先给主持人；同一时间只派一个，做完一天内不再派", async () => {
  const { writeFileSync, readFileSync } = await import("node:fs");
  const adapter = new FakeAdapter();
  adapter.scripts.set("Sol", async (c) => c.say("[不发言]"));
  adapter.scripts.set("Mia", async (c) => c.say("[不发言]"));
  // 压缩要懂项目，先给主持人
  const { hub, group, idOf, sysTexts } = await setup([draft("Sol", { roleIds: ["host"] }), draft("Mia", { permissionTier: "workspace" })], adapter, undefined, 0);
  const path = join(group.rootDir, "SPEC.md");
  const long = Array.from({ length: 700 }, (_, i) => `- 第 ${i} 条：一些已经过时的进度说明`).join("\n");
  const compactTasks = () => (hub as unknown as { store: { listTasks(id: string): import("../src/shared/types.js").Task[] } }).store.listTasks(group.id).filter((t) => t.title === "压缩 SPEC.md");
  try {
    writeFileSync(path, readFileSync(path, "utf8") + "\n" + long + "\n");
    await waitFor(() => compactTasks().length === 1, 8000, "派了压缩任务");
    const t = compactTasks()[0]!;
    assert.equal(t.ownerId, idOf("Sol"));
    assert.equal(t.systemKind, "spec-compact");
    assert.ok(t.acceptance.includes("8,000 字左右") && t.acceptance.includes("compact_spec"));
    assert.ok(sysTexts().some((x) => x.includes("超过 12,000 字") && x.includes("Sol")));
    await waitFor(() => adapter.promptsOf("Sol").some((x) => x.includes("压缩 SPEC.md")), 5000, "叫醒了 Sol");
    // 还没做完时 SPEC 又变长：不再派第二个
    writeFileSync(path, readFileSync(path, "utf8") + "- 再加一行\n");
    await new Promise((r) => setTimeout(r, 4000));
    assert.equal(compactTasks().length, 1);
    // 做完了但还是超长：一天内不再派
    await hub.updateTask(t.id, { status: "done" });
    writeFileSync(path, readFileSync(path, "utf8") + "- 又加一行\n");
    await new Promise((r) => setTimeout(r, 4000));
    assert.equal(compactTasks().length, 1);
  } finally {
    await hub.close();
  }
});

test("长消息：叫醒你的给全文；别人的截短，read_history 能读到全文", async () => {
  const adapter = new FakeAdapter();
  const longSol = "Sol 的长评审：" + "乙".repeat(1500) + "【Sol 结尾】";
  const longUser = "@Mia 这是给你的长说明：" + "丙".repeat(1500) + "【用户结尾】";
  const prompts: string[] = [];
  let history = "";
  adapter.scripts.set("Sol", async (c) => {
    await c.tool("post_message", { text: longSol });
  });
  adapter.scripts.set("Mia", async (c) => {
    prompts.push(c.prompt);
    const m = /read_history\(since=(\d+), limit=1\)/.exec(c.prompt);
    if (m) history = await c.tool("read_history", { since: Number(m[1]), limit: 1 });
    c.say("[不发言]");
  });
  const { hub, group, topicId } = await setup([draft("Sol", { roleIds: ["host"] }), draft("Mia")], adapter, undefined, 0);
  try {
    await hub.sendMessage(group.id, topicId, "@Sol 写一段长评审");
    await new Promise((r) => setTimeout(r, 1500));
    await hub.sendMessage(group.id, topicId, longUser);
    await waitFor(() => prompts.length === 1, 8000, "叫醒 Mia");
    assert.ok(prompts[0]!.includes("【用户结尾】"), "叫醒它的消息给全文");
    assert.ok(!prompts[0]!.includes("【Sol 结尾】"), "别人的长消息在提示里截短");
    await waitFor(() => history.length > 0, 5000, "读 read_history");
    assert.ok(history.includes("【Sol 结尾】"), "read_history 给全文");
  } finally {
    await hub.close();
  }
});

test("一轮时限：等你批准的时间不算在内，批完接着算；一直没人批，等到上限才打断", async () => {
  const adapter = new FakeAdapter();
  const decisions: string[] = [];
  let finished = 0;
  adapter.scripts.set("Sol", async (c) => {
    decisions.push(await c.cliApproval("rm build"));
    if (!c.interrupted) {
      await new Promise((r) => setTimeout(r, 150));
      finished++;
      c.say("删完了");
    }
  });
  // 「一分钟」= 20ms：一轮时限 20 分钟 = 400ms，等批准最多多等 120 分钟 = 2400ms
  const { hub, group, topicId, events, sysTexts } = await setup([draft("Sol", { permissionTier: "workspace" })], adapter, undefined, undefined, { turnMinuteMs: 20 });
  const approvals = () => events.filter((e) => e.kind === "approval");
  try {
    await hub.sendMessage(group.id, topicId, "@Sol 删掉 build");
    await waitFor(() => approvals().length === 1, 5000, "第一张审批卡");
    await new Promise((r) => setTimeout(r, 900));
    assert.ok(!sysTexts().some((t) => t.includes("已自动打断") || t.includes("已打断这一轮")), "等批准的时候不打断");
    await hub.decideApproval(approvals()[0]!.id, "allow");
    await waitFor(() => finished === 1, 5000, "批完接着干完");
    assert.deepEqual(decisions, ["allow"]);
    await waitFor(() => hub.store.listTurnLogs(group.id).length === 1);
    const metrics = (await hub.usageReport(group.id)).providers![0]!;
    assert.equal(metrics.provider, "fake");
    assert.ok(metrics.approvalMs >= 850 && metrics.queueMs >= 0);
    assert.ok(!sysTexts().some((t) => t.includes("已自动打断")));

    // 第二次一直没人批：等到上限才打断，并说明是在等批准
    await hub.sendMessage(group.id, topicId, "@Sol 再删一次");
    await waitFor(() => approvals().length === 2, 5000, "第二张审批卡");
    await new Promise((r) => setTimeout(r, 1200));
    assert.ok(!sysTexts().some((t) => t.includes("已打断这一轮")), "还没到等批准的上限");
    await waitFor(() => sysTexts().some((t) => /Sol 等你批准等了 \d+ 分钟没人处理，已打断这一轮/.test(t)), 6000, "等批准到上限后打断");
    await waitFor(() => decisions.length === 2, 3000, "第二轮结束");
    assert.equal(decisions[1], "deny");
    assert.equal(finished, 1);
  } finally {
    await hub.close();
  }
});

test("压缩 SPEC：一轮超时没做完，自动再叫一次；还不行就提醒你，不再叫", async () => {
  const { writeFileSync, readFileSync } = await import("node:fs");
  const adapter = new FakeAdapter();
  const prompts: string[] = [];
  adapter.scripts.set("Mia", async (c) => {
    prompts.push(c.prompt);
    while (!c.interrupted) await new Promise((r) => setTimeout(r, 20));
  });
  const { hub, group, sysTexts } = await setup([draft("Mia", { permissionTier: "workspace" })], adapter, undefined, undefined, { turnMinuteMs: 20 });
  const path = join(group.rootDir, "SPEC.md");
  try {
    writeFileSync(path, readFileSync(path, "utf8") + "\n" + "- 一些已经过时的进度说明\n".repeat(1000));
    await waitFor(() => prompts.length === 1, 8000, "派了压缩任务");
    assert.match(prompts[0]!, /read_spec[\s\S]*compact_spec/);
    await waitFor(() => sysTexts().some((t) => t.includes("Mia 这一轮超时被打断") && t.includes("再叫 Mia 接着做一次")), 5000, "超时后再叫一次");
    await waitFor(() => prompts.length === 2, 5000, "第二轮");
    assert.match(prompts[1]!, /上次没压完[\s\S]*compact_spec/);
    assert.ok(prompts.every((prompt) => !prompt.includes("直接用改文件的工具")));
    await waitFor(() => sysTexts().some((t) => /T-\d+「压缩 SPEC\.md」还没做完（Mia 这一轮超时被打断）/.test(t)), 5000, "第二次超时只提醒");
    await new Promise((r) => setTimeout(r, 800));
    assert.equal(prompts.length, 2);
  } finally {
    await hub.close();
  }
});

test("压缩 SPEC：任务还挂着、负责人闲着（比如软件重启过），再叫它一次，只叫一次", async () => {
  const { writeFileSync, readFileSync } = await import("node:fs");
  const adapter = new FakeAdapter();
  const prompts: string[] = [];
  adapter.scripts.set("Mia", async (c) => {
    prompts.push(c.prompt);
    c.say("[不发言]");
  });
  const { hub, group, sysTexts } = await setup([draft("Mia", { permissionTier: "workspace" })], adapter);
  const path = join(group.rootDir, "SPEC.md");
  try {
    writeFileSync(path, readFileSync(path, "utf8") + "\n" + "- 一些已经过时的进度说明\n".repeat(1000));
    await waitFor(() => prompts.length === 1, 8000, "派了压缩任务");
    await new Promise((r) => setTimeout(r, 500));
    writeFileSync(path, readFileSync(path, "utf8") + "- 再加一行\n");
    await waitFor(() => sysTexts().some((t) => t.includes("SPEC.md 还是超过 12,000 字") && t.includes("再叫 Mia 接着做一次")), 8000, "再叫一次");
    await waitFor(() => prompts.length === 2, 5000, "第二轮");
    writeFileSync(path, readFileSync(path, "utf8") + "- 又加一行\n");
    await new Promise((r) => setTimeout(r, 4000));
    assert.equal(prompts.length, 2, "每次运行只自动再叫一次");
  } finally {
    await hub.close();
  }
});

test("@你：成员 @用户 的话进「等你处理」并提醒；你在话题里回话或点知道了就消掉", async () => {
  const adapter = new FakeAdapter();
  let turns = 0;
  adapter.scripts.set("Sol", async (c) => {
    turns++;
    if (turns === 1) await c.tool("post_message", { text: "这一步要你定：保留旧接口吗？", mentions: ["用户"] });
    else if (turns === 2) c.say("@用户 另外 token 要存几天？");
    else c.say("[不发言]");
  });
  const { hub, group, topicId, events } = await setup([draft("Sol")], adapter);
  const notes: string[] = [];
  hub.onUpdate((u) => {
    if (u.type === "notify") notes.push(u.title);
  });
  try {
    await hub.sendMessage(group.id, topicId, "@Sol 开始吧");
    await waitFor(() => events.some((e) => e.kind === "message" && (e.payload as MessagePayload).toUser), 5000, "第一条 @你");
    const first = events.find((e) => e.kind === "message" && (e.payload as MessagePayload).toUser)!;
    assert.ok(notes.some((t) => t.includes("Sol @了你")), "弹了提醒");
    let inbox = await hub.listInbox(group.id);
    assert.deepEqual(inbox.filter((i) => i.kind === "mention").map((i) => i.eventId), [first.id]);

    // 你在这个话题里回话：之前 @你 的算看过了
    await hub.sendMessage(group.id, topicId, "@Sol 保留");
    await waitFor(() => events.filter((e) => e.kind === "message" && (e.payload as MessagePayload).toUser).length === 2, 5000, "代发的回答里 @用户 也算");
    inbox = await hub.listInbox(group.id);
    const mentions = inbox.filter((i) => i.kind === "mention");
    assert.equal(mentions.length, 1, "第一条已消掉，只剩第二条");
    assert.notEqual(mentions[0]!.eventId, first.id);

    // 点知道了
    await hub.ackInbox(group.id, [mentions[0]!.eventId!]);
    assert.equal((await hub.listInbox(group.id)).filter((i) => i.kind === "mention").length, 0);
  } finally {
    await hub.close();
  }
  const { mentionsUser } = await import("../src/hub/hub.js");
  assert.equal(mentionsUser("请 @用户 看一下"), true);
  assert.equal(mentionsUser("写成 `@用户` 就行"), false, "代码里的不算");
  assert.equal(mentionsUser("发到 a@user.com"), false);
  assert.equal(mentionsUser("没提", ["用户"]), true);
});

test("@你 带选项：点选项就在原话题回一句 @ 回成员并叫醒它；成员看到用户选了什么", async () => {
  const adapter = new FakeAdapter();
  let turns = 0;
  let seen = "";
  adapter.scripts.set("Sol", async (c) => {
    turns++;
    if (turns === 1) await c.tool("post_message", { text: "同步用哪种？", options: ["轮询（推荐）", "推送"] });
    else {
      seen = c.prompt;
      c.say("好，按轮询做");
    }
  });
  const { hub, group, topicId, events } = await setup([draft("Sol")], adapter);
  try {
    await hub.sendMessage(group.id, topicId, "@Sol 开始吧");
    await waitFor(() => events.some((e) => e.kind === "message" && (e.payload as MessagePayload).options), 5000, "带选项的消息");
    const ask = events.find((e) => e.kind === "message" && (e.payload as MessagePayload).options)!;
    assert.equal((ask.payload as MessagePayload).toUser, true, "给了选项就算 @你");
    const item = (await hub.listInbox(group.id)).find((i) => i.kind === "mention")!;
    assert.deepEqual(item.options, ["轮询（推荐）", "推送"]);

    const sent = await hub.answerUser(ask.id, "选 1：轮询（推荐）");
    assert.match((sent.payload as MessagePayload).text, new RegExp(`^@Sol 回 #${ask.id}：选 1`));
    await waitFor(() => turns >= 2, 5000, "Sol 被叫醒");
    assert.match(seen, /选 1：轮询/);
    const cur = events.find((e) => e.id === ask.id)!.payload as MessagePayload;
    assert.equal(cur.userReply, "选 1：轮询（推荐）");
    assert.equal((await hub.listInbox(group.id)).filter((i) => i.kind === "mention").length, 0);
    await assert.rejects(hub.answerUser(sent.id, "x"), /不是成员 @你/);
  } finally {
    await hub.close();
  }
});

test("@你：回一条只消一条——点回复只消那条；直接回话只消最近一条", async () => {
  const adapter = new FakeAdapter();
  let turns = 0;
  adapter.scripts.set("Sol", async (c) => {
    turns++;
    if (turns === 1) {
      await c.tool("post_message", { text: "问题一：要不要先跑？", mentions: ["用户"] });
      await c.tool("post_message", { text: "问题二：版本用哪个？", mentions: ["用户"] });
      await c.tool("post_message", { text: "问题三：要备份吗？", mentions: ["用户"] });
    } else c.say("[不发言]");
  });
  const { hub, group, topicId, events } = await setup([draft("Sol")], adapter);
  const asks = () => events.filter((e) => e.kind === "message" && (e.payload as MessagePayload).toUser);
  const pending = async () => (await hub.listInbox(group.id)).filter((i) => i.kind === "mention").map((i) => i.eventId).sort();
  try {
    await hub.sendMessage(group.id, topicId, "@Sol 开始吧");
    await waitFor(() => asks().length === 3, 5000, "三个问题");
    const [q1, q2, q3] = asks().map((e) => e.id);
    await hub.answerUser(q1!, "先跑");
    assert.deepEqual(await pending(), [q2, q3], "回了问题一，二和三还在");
    await hub.sendMessage(group.id, topicId, "备份一下");
    assert.deepEqual(await pending(), [q2], "直接回话只消最近一条");
  } finally {
    await hub.close();
  }
});

test("主持人 @ 的成员没回话、你中途又跟主持人说过话：不再多叫主持人一轮", async () => {
  const adapter = new FakeAdapter();
  let hostTurns = 0;
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  adapter.scripts.set("Lead", async (c) => {
    hostTurns++;
    if (hostTurns === 1) await c.tool("post_message", { text: "Sol 看一下日志", mentions: ["Sol"] });
    else c.say("[不发言]");
  });
  adapter.scripts.set("Sol", async (c) => {
    await gate;
    c.say("[不发言]");
  });
  const { hub, group, topicId } = await setup([draft("Lead", { roleIds: ["host"] }), draft("Sol")], adapter, undefined, 0);
  try {
    await hub.sendMessage(group.id, topicId, "开始吧");
    await waitFor(() => adapter.promptsOf("Sol").length === 1, 5000, "Sol 开工");
    await hub.sendMessage(group.id, topicId, "顺便说一下，今天先不发版");
    await waitFor(() => hostTurns === 2, 5000, "主持人看到插话");
    release();
    await new Promise((r) => setTimeout(r, 800));
    assert.equal(hostTurns, 2, "Sol 没回话、主持人已经看过：不再叫回");
  } finally {
    release();
    await hub.close();
  }
});
