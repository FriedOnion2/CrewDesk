// v0.1.32：agy 用量含缓存、跳数用完的 @ 稍后补叫一次、按没动静算超时、余额不足暂停同配置成员、例行系统记录折叠
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { toUsage } from "../src/adapters/agy.js";
import { Hub } from "../src/hub/hub.js";
import { QUOTA_ERROR } from "../src/hub/runner.js";
import type { GroupEvent, MemberDraft, MemberRuntime, MessagePayload, SystemPayload } from "../src/shared/types.js";
import { FakeAdapter, waitFor } from "./fake-adapter.js";

const tmp = (p: string) => mkdtempSync(join(tmpdir(), p));
const draft = (name: string, extra: Partial<MemberDraft> = {}): MemberDraft => ({ providerId: "fake", name, model: "fake-1", effort: "low", roleIds: ["implementer"], roleExtra: "", permissionTier: "readonly", ...extra });

async function setup(members: MemberDraft[], adapter: FakeAdapter, extra: { turnMinuteMs?: number; deferQuietMs?: number } = {}) {
  process.env.AIWG_WORKSPACES ??= tmp("awg-0132-ws-");
  const hub = new Hub({ dbPath: join(tmp("awg-0132-db-"), "hub.db"), adapters: [adapter], modelsFile: join(tmp("awg-0132-m-"), "m.json"), watchModels: false, maxConcurrentPerProvider: 3, ...extra });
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
  const root = join(tmp("awg-0132-proj-"), "proj");
  const group = await hub.createGroup({ name: "v0132", rootDir: root, goal: "", dispatchMode: "auto", members, useGit: false });
  const snap = await hub.getSnapshot(group.id);
  const topicId = snap.topics[0]!.id;
  const idOf = (name: string) => snap.members.find((m) => m.name === name)!.id;
  const sys = () => events.filter((e) => e.kind === "system").map((e) => e.payload as SystemPayload);
  const sysTexts = () => sys().map((p) => p.text);
  return { hub, group, topicId, events, runtimes, idOf, sys, sysTexts };
}

test("agy 用量：缓存读不算在 inputTokens 里时补回去，算在里面的不重复加", () => {
  // agy 实际报的样子：缓存读是输入的几十倍
  assert.deepEqual(toUsage({ usage: { inputTokens: 6474, outputTokens: 900, cachedReadTokens: 329449, totalTokens: 336823 } }), {
    inputTokens: 335923,
    outputTokens: 900,
    cachedInputTokens: 329449,
  });
  // 总数对得上「输入 + 缓存 + 输出」：也是不含的
  assert.equal(toUsage({ usage: { inputTokens: 5000, outputTokens: 100, cachedReadTokens: 3000, totalTokens: 8100 } })!.inputTokens, 8000);
  // 已经含缓存（总数 = 输入 + 输出）：不动
  assert.equal(toUsage({ usage: { inputTokens: 5000, outputTokens: 100, cachedReadTokens: 3000, totalTokens: 5100 } })!.inputTokens, 5000);
  assert.equal(toUsage({ usage: { inputTokens: 5000, outputTokens: 100, totalTokens: 5100 } })!.inputTokens, 5000);
  assert.equal(toUsage({}), undefined);
});

test("跳数用完的 @：先记「稍后补叫」，链上安静后补叫一次；同一条链同一个人不再补第二次", async () => {
  const adapter = new FakeAdapter();
  const prompts: Record<string, string[]> = { Sol: [], Mia: [] };
  adapter.scripts.set("Sol", async (c) => {
    prompts.Sol!.push(c.prompt);
    if (prompts.Sol!.length === 1) await c.tool("post_message", { text: "Mia 帮忙看一下结果", mentions: ["Mia"] });
    else await c.tool("post_message", { text: "谢谢 Mia", mentions: ["Mia"] });
  });
  adapter.scripts.set("Mia", async (c) => {
    prompts.Mia!.push(c.prompt);
    await c.tool("post_message", { text: "看完了，没问题", mentions: ["Sol"] });
  });
  const { hub, group, topicId, events, idOf, sysTexts } = await setup([draft("Sol"), draft("Mia")], adapter, { deferQuietMs: 300 });
  try {
    await hub.updateGroup(group.id, { hopLimit: 1, hostCollect: false });
    await hub.sendMessage(group.id, topicId, "@Sol 跑一下");
    await waitFor(() => sysTexts().some((t) => /Sol @ 了 Mia，.*先不叫醒；链上安静 \d+ 秒后补叫一次/.test(t)), 8000, "先不叫醒");
    const ask = events.find((e) => e.kind === "message" && e.memberId === idOf("Sol"))!;
    assert.equal((ask.payload as MessagePayload).delivery?.[idOf("Mia")], "deferred");
    assert.equal(prompts.Mia!.length, 0);
    // 安静 300ms 后补叫 Mia；Mia 回 @Sol 还能叫醒（补叫后这条链还剩 1 跳）
    await waitFor(() => prompts.Mia!.length === 1, 5000, "补叫 Mia");
    assert.match(prompts.Mia![0]!, /补叫你一次/);
    await waitFor(() => prompts.Sol!.length === 2, 5000, "Mia 的回复叫醒 Sol");
    // Sol 再 @Mia：同一条链已经补叫过，不再补
    await waitFor(() => sysTexts().some((t) => /而且已经补叫过一次，没有唤醒/.test(t)), 5000, "不再补叫");
    await new Promise((r) => setTimeout(r, 700));
    assert.equal(prompts.Mia!.length, 1);
    const st = (events.find((e) => e.id === ask.id)!.payload as MessagePayload).delivery?.[idOf("Mia")];
    assert.ok(st === "replied" || st === "done", `补叫后送达状态往下走：${st}`);
  } finally {
    await hub.close();
  }
});

test("跳数上限设成 0：只有你的 @ 能叫醒人，也不补叫", async () => {
  const adapter = new FakeAdapter();
  let mia = 0;
  adapter.scripts.set("Sol", async (c) => {
    await c.tool("post_message", { text: "Mia 看下", mentions: ["Mia"] });
  });
  adapter.scripts.set("Mia", async (c) => {
    mia++;
    c.say("收到");
  });
  const { hub, group, topicId, sysTexts } = await setup([draft("Sol"), draft("Mia")], adapter, { deferQuietMs: 100 });
  try {
    await hub.updateGroup(group.id, { hopLimit: 0, hostCollect: false });
    await hub.sendMessage(group.id, topicId, "@Sol 跑一下");
    await waitFor(() => sysTexts().some((t) => /Sol @ 了 Mia，但.*0 跳上限，没有唤醒/.test(t)), 8000, "没叫醒");
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(mia, 0);
    assert.ok(!sysTexts().some((t) => t.includes("补叫")));
  } finally {
    await hub.close();
  }
});

test("单轮超时按没动静算：一直有动静或长命令跑着不打断，没动静才打断，一直干活到 3 倍封顶", async () => {
  const adapter = new FakeAdapter();
  let mode = "busy";
  const done: string[] = [];
  adapter.scripts.set("Sol", async (c) => {
    const m = mode;
    const until = (ms: number) => Date.now() + ms;
    if (m === "busy") {
      // 900ms 里每 100ms 调一次工具：超过 400ms 时限，但一直有动静
      for (const end = until(900); Date.now() < end && !c.interrupted; ) {
        c.cli("Read", { file: "a" });
        await new Promise((r) => setTimeout(r, 100));
      }
    } else if (m === "long") {
      // 一条命令跑 800ms 才返回：跑着不算没动静
      const close = c.cliOpen("shell", { command: "make bench" });
      await new Promise((r) => setTimeout(r, 800));
      close();
    } else if (m === "silent") {
      await new Promise((r) => setTimeout(r, 1500));
    } else {
      for (const end = until(4000); Date.now() < end && !c.interrupted; ) {
        c.cli("Read", { file: "a" });
        await new Promise((r) => setTimeout(r, 60));
      }
    }
    if (!c.interrupted) {
      done.push(m);
      c.say(`${m} 完成`);
    }
  });
  // 「一分钟」= 20ms：时限 20 分钟 = 400ms，总上限 3 倍 = 1200ms
  const { hub, group, topicId, sysTexts } = await setup([draft("Sol")], adapter, { turnMinuteMs: 20 });
  const turnsDone = () => hub.store.listTurnLogs(group.id).length;
  try {
    await hub.sendMessage(group.id, topicId, "@Sol 一直干活");
    await waitFor(() => turnsDone() === 1, 5000, "第一轮");
    mode = "long";
    await hub.sendMessage(group.id, topicId, "@Sol 跑长命令");
    await waitFor(() => turnsDone() === 2, 5000, "第二轮");
    assert.deepEqual(done, ["busy", "long"]);
    assert.ok(!sysTexts().some((t) => t.includes("已自动打断")));

    mode = "silent";
    await hub.sendMessage(group.id, topicId, "@Sol 发呆");
    await waitFor(() => sysTexts().some((t) => /Sol 这一轮已经 \d+ 分钟没有动静（没出字也没调工具），超过时限 20 分钟，已自动打断/.test(t)), 5000, "没动静打断");
    await waitFor(() => turnsDone() === 3, 5000, "第三轮结束");

    mode = "forever";
    await hub.sendMessage(group.id, topicId, "@Sol 停不下来");
    await waitFor(() => sysTexts().some((t) => /Sol 这一轮已经干了 \d+ 分钟（上限是时限 20 分钟的 3 倍），已自动打断/.test(t)), 6000, "封顶打断");
    await waitFor(() => turnsDone() === 4, 5000, "第四轮结束");
    assert.deepEqual(done, ["busy", "long"]);
  } finally {
    await hub.close();
  }
});

test("余额或额度不够：不重试，暂停用同一份配置的成员并只说一次；继续之后排队的照常跑", async () => {
  assert.ok(QUOTA_ERROR.test("unexpected status 403 Forbidden: token quota is not enough, token remain quota: ＄0.002808"));
  assert.ok(QUOTA_ERROR.test("insufficient_quota: You exceeded your current quota"));
  assert.ok(QUOTA_ERROR.test("Your credit balance is too low to access the Anthropic API"));
  assert.ok(QUOTA_ERROR.test("账户余额不足"));
  assert.ok(!QUOTA_ERROR.test("429 Too Many Requests: rate limit"));
  assert.ok(!QUOTA_ERROR.test("RESOURCE_EXHAUSTED: Quota exceeded for quota metric 'requests per minute'"));

  const adapter = new FakeAdapter();
  let broke = true;
  const runs: Record<string, number> = { Sol: 0, Mia: 0 };
  for (const name of ["Sol", "Mia"]) {
    adapter.scripts.set(name, async (c) => {
      runs[name]!++;
      if (broke) c.fail("unexpected status 403 Forbidden: token quota is not enough, token remain quota: ＄0.000230, need quota: ＄0.007208");
      else c.say(`${name} 好了`);
    });
  }
  const { hub, group, topicId, runtimes, idOf, sys } = await setup([draft("Sol"), draft("Mia")], adapter);
  try {
    await hub.sendMessage(group.id, topicId, "@Sol 干活");
    await waitFor(() => sys().some((p) => p.text.includes("余额或额度不够")), 8000, "余额不足提示");
    const note = sys().find((p) => p.text.includes("余额或额度不够"))!;
    assert.equal(note.level, "error");
    assert.match(note.text, /已暂停 (Sol、Mia|Mia、Sol)/);
    await waitFor(() => !!runtimes.get(idOf("Sol"))?.paused && !!runtimes.get(idOf("Mia"))?.paused, 3000, "两人都暂停");
    assert.ok(!sys().some((p) => p.text.includes("自动重试")));
    assert.equal(runs.Sol, 1);

    // 暂停期间 @Mia：排着不跑
    await hub.sendMessage(group.id, topicId, "@Mia 也看看");
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(runs.Mia, 0);
    assert.equal(sys().filter((p) => p.text.includes("余额或额度不够")).length, 1);

    // 充值后继续：排队的照常跑
    broke = false;
    await hub.pauseMember(idOf("Mia"), false);
    await waitFor(() => runs.Mia === 1, 5000, "Mia 继续");
  } finally {
    await hub.close();
  }
});

test("自动通过和约回来时间的系统记录带折叠标记和成员", async () => {
  const adapter = new FakeAdapter();
  let turns = 0;
  adapter.scripts.set("Sol", async (c) => {
    turns++;
    await c.cliApproval("Bash");
    await c.tool("schedule_wake", { minutes: 30, note: "看跑完没有" });
    c.say("约好了");
  });
  const { hub, group, topicId, idOf, sys } = await setup([draft("Sol", { permissionTier: "workspace" })], adapter);
  try {
    await hub.updateGroup(group.id, { autoApprove: true });
    await hub.sendMessage(group.id, topicId, "@Sol 开工");
    await waitFor(() => sys().some((p) => p.text.startsWith("⏰")), 8000, "约好时间");
    const auto = sys().find((p) => /^自动通过 #\d+：Sol 的「Bash/.test(p.text))!;
    assert.equal(auto.fold, "auto-approve");
    assert.equal(auto.memberId, idOf("Sol"));
    const wake = sys().find((p) => p.text.startsWith("⏰"))!;
    assert.equal(wake.fold, "schedule");
    assert.equal(wake.memberId, idOf("Sol"));
    // 其他系统消息不折叠
    assert.ok(sys().filter((p) => !p.text.startsWith("⏰") && !p.text.startsWith("自动通过")).every((p) => !p.fold));
    assert.equal(turns, 1);
  } finally {
    await hub.close();
  }
});
