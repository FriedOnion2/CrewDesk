// v0.1.33：群的工作时区、上下文过阈值自动换新会话（带交接摘要）、知会不叫醒、主持人收回复不空叫、负责范围重叠提醒降噪
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hub, hm } from "../src/hub/hub.js";
import { clock, nowLine, utcOffset, validTimeZone, zoneLabel } from "../src/shared/time.js";
import type { GroupEvent, MemberDraft, MessagePayload, SystemPayload } from "../src/shared/types.js";
import { FakeAdapter, waitFor } from "./fake-adapter.js";

const tmp = (p: string) => mkdtempSync(join(tmpdir(), p));
const draft = (name: string, extra: Partial<MemberDraft> = {}): MemberDraft => ({ providerId: "fake", name, model: "fake-1", effort: "low", roleIds: ["implementer"], roleExtra: "", permissionTier: "readonly", ...extra });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function setup(members: MemberDraft[], adapter: FakeAdapter) {
  process.env.AIWG_WORKSPACES ??= tmp("awg-0133-ws-");
  const hub = new Hub({ dbPath: join(tmp("awg-0133-db-"), "hub.db"), adapters: [adapter], modelsFile: join(tmp("awg-0133-m-"), "m.json"), watchModels: false, maxConcurrentPerProvider: 3 });
  await hub.start();
  const events: GroupEvent[] = [];
  hub.onUpdate((u) => {
    if (u.type === "event") events.push(u.event);
    if (u.type === "event_patch") {
      const i = events.findIndex((e) => e.id === u.event.id);
      if (i >= 0) events[i] = u.event;
    }
  });
  const root = join(tmp("awg-0133-proj-"), "proj");
  const group = await hub.createGroup({ name: "v0133", rootDir: root, goal: "", dispatchMode: "auto", members, useGit: false });
  const snap = await hub.getSnapshot(group.id);
  const topicId = snap.topics[0]!.id;
  const idOf = (name: string) => snap.members.find((m) => m.name === name)!.id;
  const sysTexts = () => events.filter((e) => e.kind === "system").map((e) => (e.payload as SystemPayload).text);
  const messages = (name: string) => events.filter((e) => e.kind === "message" && e.memberId === idOf(name)).map((e) => e.payload as MessagePayload);
  return { hub, group, topicId, events, idOf, sysTexts, messages };
}

// ======================= 1. 工作时区 =======================

test("时区工具：按指定时区出钟点和偏移，跨天带日期，没设时区用本机", () => {
  // 2026-12-14 08:56:00 UTC = 北京 16:56 = 布里斯班 18:56
  const at = Date.UTC(2026, 11, 14, 8, 56);
  assert.equal(clock(at, "Asia/Shanghai", at), "16:56");
  assert.equal(clock(at, "Australia/Brisbane", at), "18:56");
  // 北京已经是 12-15 00:30，布里斯班「今天」的 now 也已是 12-15：同一天只写钟点；换个 now 就带日期
  const late = Date.UTC(2026, 11, 14, 16, 30);
  assert.equal(clock(late, "Asia/Shanghai", late), "00:30");
  assert.equal(clock(late, "Asia/Shanghai", at), "12/15 00:30");
  assert.equal(utcOffset(at, "Asia/Shanghai"), "+08:00");
  assert.equal(utcOffset(at, "Australia/Brisbane"), "+10:00");
  assert.equal(utcOffset(at, "America/New_York"), "-05:00");
  assert.equal(zoneLabel("Asia/Shanghai"), "北京时间");
  assert.equal(zoneLabel("Europe/Berlin"), "Europe/Berlin");
  assert.ok(validTimeZone("Asia/Shanghai"));
  assert.ok(!validTimeZone("Mars/Base"));
  // hm：设了时区带时区名，没设和以前一样只给本机钟点
  assert.match(hm(Date.now(), "Asia/Shanghai"), /^北京时间 \d\d:\d\d$/);
  assert.match(hm(Date.now()), /^\d\d:\d\d$/);
  // 唤醒提示里的「现在」：没设不给；设了写工作时区和本机两边
  assert.equal(nowLine(undefined, at), undefined);
  const line = nowLine("Asia/Shanghai", at)!;
  assert.match(line, /^北京时间 2026-12-14 16:56（UTC\+08:00）；/);
  assert.match(line, /一律用北京时间/);
});

test("工作时区：设置要校验，空串清掉；⏰ 约定和回来时的提示按工作时区，唤醒提示带「现在」", async () => {
  const adapter = new FakeAdapter();
  let replies: string[] = [];
  adapter.scripts.set("Sol", async (c) => {
    if (/约个时间/.test(c.prompt)) replies.push(await c.tool("schedule_wake", { minutes: 30, note: "看服务器" }));
    c.say("[不发言]");
  });
  const { hub, group, topicId, sysTexts } = await setup([draft("Sol")], adapter);
  try {
    await assert.rejects(hub.updateGroup(group.id, { workTimeZone: "Mars/Base" }), /不是有效的时区名/);
    await hub.updateGroup(group.id, { workTimeZone: "Asia/Shanghai" });
    await hub.sendMessage(group.id, topicId, "@Sol 约个时间回来");
    await waitFor(() => replies.length === 1, 8000, "约回来");
    const prompt = adapter.promptsOf("Sol")[0]!;
    assert.match(prompt, /\[现在\] 北京时间 \d{4}-\d\d-\d\d \d\d:\d\d（UTC\+08:00）/);
    assert.match(replies[0]!, /^好的，Hub 会在 北京时间 (\d+\/\d+ )?\d\d:\d\d（30 分钟后）叫醒你/);
    await waitFor(() => sysTexts().some((t) => t.startsWith("⏰ Sol 约了 30 分钟后（北京时间 ")), 3000, "⏰ 通知按北京时间");
    await hub.cancelScheduledWake((await hub.getSnapshot(group.id)).members[0]!.id);
    await waitFor(() => sysTexts().some((t) => /你取消了 Sol 约好的 北京时间 /.test(t)), 3000, "取消通知按北京时间");

    // 清掉时区：提示里不再有「现在」
    await hub.updateGroup(group.id, { workTimeZone: "" });
    assert.equal((await hub.getSnapshot(group.id)).group.workTimeZone, undefined);
    replies = [];
    await hub.sendMessage(group.id, topicId, "@Sol 看一下");
    await waitFor(() => adapter.promptsOf("Sol").length === 2, 8000, "第二轮");
    assert.doesNotMatch(adapter.promptsOf("Sol")[1]!, /\[现在\]/);
  } finally {
    await hub.close();
  }
});

// ======================= 2. 上下文过阈值自动换新会话 =======================

test("自动换新会话：过 86%（默认）先在旧会话里收交接摘要（不发群），下次开新会话带上摘要和最近消息，跑完一轮就清掉", async () => {
  const adapter = new FakeAdapter();
  adapter.log.uniqueSessions = true;
  const asked: string[] = [];
  adapter.scripts.set("Sol", async (c) => {
    if (c.prompt.startsWith("[Hub] 你的上下文已用")) {
      asked.push(c.prompt);
      c.say("交接：正在跑 r.10b，PID 2735218，等它出图后核 MD5");
      return;
    }
    // 第一轮把上下文报到 90%，之后的轮报得很低
    c.context(adapter.promptsOf("Sol").length === 1 ? 900_000 : 50_000, 1_000_000);
    c.say("[不发言]");
  });
  const { hub, group, topicId, sysTexts, messages } = await setup([draft("Sol")], adapter);
  try {
    assert.equal((await hub.getSnapshot(group.id)).group.autoFreshAt, undefined, "不填按默认 86");
    await hub.sendMessage(group.id, topicId, "@Sol 第一件事");
    await waitFor(() => asked.length === 1, 8000, "收交接摘要");
    assert.match(asked[0]!, /已用 90%/);
    await waitFor(() => sysTexts().some((t) => /Sol 的上下文已用 90%.*超过 86%：先让它写交接摘要/.test(t)), 3000, "换会话说明");
    // 过了 86% 不再先发「快满了」提醒
    assert.ok(!sysTexts().some((t) => t.includes("上下文快满了")));
    // 交接摘要不发到群里
    await sleep(100);
    assert.ok(!messages("Sol").some((p) => p.text.includes("交接：")));

    const startsBefore = adapter.log.starts.filter((s) => s.name === "Sol").length;
    await hub.sendMessage(group.id, topicId, "@Sol 第二件事");
    await waitFor(() => adapter.promptsOf("Sol").filter((p) => !p.startsWith("[Hub]")).length === 2, 8000, "第二轮");
    const starts = adapter.log.starts.filter((s) => s.name === "Sol");
    assert.equal(starts.length, startsBefore + 1, "开了新会话");
    assert.equal(starts.at(-1)!.resume, undefined, "新会话不续接旧的");
    const second = adapter.promptsOf("Sol").filter((p) => !p.startsWith("[Hub]"))[1]!;
    assert.match(second, /\[交接摘要\][^\n]*\n交接：正在跑 r\.10b，PID 2735218/);
    assert.match(second, /上下文快满了（旧会话占 90%），Hub 给你开了新会话/);
    assert.match(second, /第一件事/, "补上了最近的话题消息");

    // 新会话正常跑完一轮：交接记录清掉，第三轮不再带
    await hub.sendMessage(group.id, topicId, "@Sol 第三件事");
    await waitFor(() => adapter.promptsOf("Sol").filter((p) => !p.startsWith("[Hub]")).length === 3, 8000, "第三轮");
    assert.doesNotMatch(adapter.promptsOf("Sol").filter((p) => !p.startsWith("[Hub]"))[2]!, /\[交接摘要\]/);
    assert.equal(asked.length, 1, "上下文低了就不再换");
  } finally {
    await hub.close();
  }
});

test("自动换新会话：没到阈值不换；设成 0 关掉后只照旧提醒；阈值要在 30–95", async () => {
  const adapter = new FakeAdapter();
  let used = 800_000;
  let asked = 0;
  adapter.scripts.set("Sol", async (c) => {
    if (c.prompt.startsWith("[Hub]")) {
      asked++;
      c.say("交接");
      return;
    }
    c.context(used, 1_000_000);
    c.say("[不发言]");
  });
  const { hub, group, topicId, sysTexts } = await setup([draft("Sol")], adapter);
  try {
    await assert.rejects(hub.updateGroup(group.id, { autoFreshAt: 99 }), /阈值要在 30 到 95 之间/);
    // 这里只看百分比阈值：把 token 上限关掉
    await hub.updateGroup(group.id, { autoFreshTokens: 0 });
    await hub.sendMessage(group.id, topicId, "@Sol 一");
    await waitFor(() => adapter.promptsOf("Sol").length === 1, 8000, "第一轮");
    await sleep(200);
    assert.equal(asked, 0, "80% 没到 86%");

    await hub.updateGroup(group.id, { autoFreshAt: 0 });
    used = 950_000;
    await hub.sendMessage(group.id, topicId, "@Sol 二");
    await waitFor(() => sysTexts().some((t) => t.includes("Sol 的上下文快满了：已用 95%")), 8000, "照旧提醒");
    await sleep(200);
    assert.equal(asked, 0, "关掉后不换");
    assert.ok(!sysTexts().some((t) => t.includes("交接摘要")));
  } finally {
    await hub.close();
  }
});

test("自动换新会话：提醒线和阈值之间时，提醒里说到阈值会自动换", async () => {
  const adapter = new FakeAdapter();
  adapter.scripts.set("Sol", async (c) => {
    c.context(855_000, 1_000_000);
    c.say("[不发言]");
  });
  const { hub, group, topicId, sysTexts } = await setup([draft("Sol")], adapter);
  try {
    await hub.updateGroup(group.id, { autoFreshTokens: 0 });
    await hub.sendMessage(group.id, topicId, "@Sol 一");
    await waitFor(() => sysTexts().some((t) => t.includes("Sol 的上下文快满了")), 8000, "提醒");
    assert.ok(sysTexts().some((t) => t.includes("到 86% 时 Hub 会让它写交接摘要并自动换新会话")));
    void group;
  } finally {
    await hub.close();
  }
});

// ======================= 2b. 知会不叫醒 =======================

test("知会（cc）：正文写了 @ 也不叫醒，消息上记下 cc，下次醒来在增量里看到「知会」；mentions 里的照样叫醒", async () => {
  const adapter = new FakeAdapter();
  let neo = 0;
  adapter.scripts.set("Sol", async (c) => {
    if (/开工/.test(c.prompt)) {
      const r = await c.tool("post_message", { text: "@Mia 收到，结果已记下。@Neo 请复核", mentions: ["Neo"], cc: ["Mia", "Neo", "不存在的人"] });
      assert.match(r, /已知会 Mia（不叫醒）/);
    }
    c.say("[不发言]");
  });
  adapter.scripts.set("Neo", async (c) => {
    neo++;
    c.say("[不发言]");
  });
  const { hub, group, topicId, idOf, messages } = await setup([draft("Sol"), draft("Mia"), draft("Neo")], adapter);
  try {
    await hub.updateGroup(group.id, { hostCollect: false });
    await hub.sendMessage(group.id, topicId, "@Sol 开工");
    await waitFor(() => neo === 1, 8000, "Neo 被 mentions 叫醒");
    await sleep(300);
    assert.equal(adapter.promptsOf("Mia").length, 0, "知会的 Mia 没被叫醒");
    const post = messages("Sol").find((p) => p.text.includes("结果已记下"))!;
    assert.deepEqual(post.cc, ["Mia"], "写进 mentions 的 Neo 和不认识的名字不算知会");
    assert.ok(!post.mentions.includes("Mia"));
    assert.equal(post.delivery?.[idOf("Mia")], undefined);

    await hub.sendMessage(group.id, topicId, "@Mia 看下群里");
    await waitFor(() => adapter.promptsOf("Mia").length === 1, 8000, "Mia 醒来");
    assert.match(adapter.promptsOf("Mia")[0]!, /结果已记下[^\n]*\n {2}（知会 Mia，不用回复）/);
    assert.match(adapter.promptsOf("Mia")[0]!, /把名字写进 post_message 的 cc（知会，不叫醒）/);
  } finally {
    await hub.close();
  }
});

// ======================= 2c. 主持人收回复不空叫 =======================

test("主持人 @ 的成员都正常处理完、谁也没回话：不再叫主持人一轮「都处理完了，没有发言」", async () => {
  const adapter = new FakeAdapter();
  adapter.scripts.set("Sol", async (c) => {
    // 只在第一轮 @ Mia（之后的提示里还带着「开工」那条用户消息）
    if (adapter.promptsOf("Sol").length === 1) await c.tool("post_message", { text: "@Mia 收下，判据按你说的改", mentions: ["Mia"] });
    c.say("[不发言]");
  });
  adapter.scripts.set("Mia", async (c) => c.say("[不发言]"));
  const { hub, group, topicId, idOf, events } = await setup([draft("Sol"), draft("Mia")], adapter);
  try {
    await hub.updateGroup(group.id, { hostMemberId: idOf("Sol"), hostCollect: true });
    await hub.sendMessage(group.id, topicId, "@Sol 开工");
    await waitFor(() => adapter.promptsOf("Mia").length === 1, 8000, "Mia 醒来");
    const ask = () => events.find((e) => e.kind === "message" && e.memberId === idOf("Sol"))!.payload as MessagePayload;
    await waitFor(() => ask().delivery?.[idOf("Mia")] === "done", 5000, "Mia 处理完");
    await sleep(500);
    assert.equal(adapter.promptsOf("Sol").length, 1, "主持人没被空叫");
  } finally {
    await hub.close();
  }
});

test("主持人收回复：成员回了话照样交回主持人", async () => {
  const adapter = new FakeAdapter();
  adapter.scripts.set("Sol", async (c) => {
    if (adapter.promptsOf("Sol").length === 1) await c.tool("post_message", { text: "@Mia 查一下日志", mentions: ["Mia"] });
    c.say("[不发言]");
  });
  adapter.scripts.set("Mia", async (c) => c.say("日志里没有报错"));
  const { hub, group, topicId, idOf } = await setup([draft("Sol"), draft("Mia")], adapter);
  try {
    await hub.updateGroup(group.id, { hostMemberId: idOf("Sol"), hostCollect: true });
    await hub.sendMessage(group.id, topicId, "@Sol 开工");
    await waitFor(() => adapter.promptsOf("Sol").length >= 2, 8000, "交回主持人");
    assert.match(adapter.promptsOf("Sol")[1]!, /Mia 回复了/);
    await sleep(300);
    assert.equal(adapter.promptsOf("Sol").length, 2, "只交回一次");
  } finally {
    await hub.close();
  }
});

// ======================= 3. 负责范围重叠提醒 =======================

test("负责范围重叠：没声明范围（整个仓库）的成员不参与比较；两个进行中任务的范围重叠才提醒", async () => {
  const adapter = new FakeAdapter();
  const writer = { permissionTier: "workspace" as const };
  const { hub, group, topicId, idOf, sysTexts } = await setup([draft("Sol", writer), draft("Mia", writer), draft("Neo", writer)], adapter);
  try {
    await hub.updateGroup(group.id, { hostMemberId: null });
    await hub.createTask(group.id, { topicId, title: "改 a", ownerId: idOf("Sol"), acceptance: "", scopeGlobs: ["src/a/**"] });
    await sleep(100);
    assert.ok(!sysTexts().some((t) => t.includes("重叠")), "Mia、Neo 是整个仓库，不提醒");
    await hub.createTask(group.id, { topicId, title: "改 b", ownerId: idOf("Mia"), acceptance: "", scopeGlobs: ["src/b/**"] });
    await sleep(100);
    assert.ok(!sysTexts().some((t) => t.includes("重叠")), "范围不重叠");
    await hub.createTask(group.id, { topicId, title: "改 a 里一个文件", ownerId: idOf("Neo"), acceptance: "", scopeGlobs: ["src/a/x.ts"] });
    await waitFor(() => sysTexts().some((t) => t.includes("重叠")), 3000, "重叠提醒");
    const warn = sysTexts().find((t) => t.includes("重叠"))!;
    assert.equal(warn, "Neo 的负责范围（src/a/x.ts）可能和 Sol（src/a/**） 重叠，合并时留意冲突");
    assert.ok(!warn.includes("整个仓库"));
  } finally {
    await hub.close();
  }
});
