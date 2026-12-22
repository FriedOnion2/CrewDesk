// v0.1.43：上下文 token 上限换会话、任务完成并进主持人收回复、read_history 单页字数预算
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hub } from "../src/hub/hub.js";
import type { GroupEvent, MemberDraft, SystemPayload } from "../src/shared/types.js";
import { FakeAdapter, waitFor } from "./fake-adapter.js";

const tmp = (p: string) => mkdtempSync(join(tmpdir(), p));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const draft = (name: string, extra: Partial<MemberDraft> = {}): MemberDraft => ({ providerId: "fake", name, model: "fake-1", effort: "low", roleIds: ["implementer"], roleExtra: "", permissionTier: "readonly", ...extra });

async function setup(adapter: FakeAdapter, members: MemberDraft[], hostIndex?: number) {
  process.env.AIWG_WORKSPACES ??= tmp("awg-0143-ws-");
  const hub = new Hub({ dbPath: join(tmp("awg-0143-db-"), "hub.db"), adapters: [adapter], modelsFile: join(tmp("awg-0143-m-"), "m.json"), watchModels: false, maxConcurrentPerProvider: 3 });
  await hub.start();
  const events: GroupEvent[] = [];
  hub.onUpdate((u) => {
    if (u.type === "event") events.push(u.event);
  });
  const group = await hub.createGroup({ name: "g", rootDir: join(tmp("awg-0143-proj-"), "proj"), goal: "", dispatchMode: "auto", members, hostIndex, useGit: false });
  const topicId = (await hub.getSnapshot(group.id)).topics[0]!.id;
  const sysTexts = () => events.filter((e) => e.kind === "system").map((e) => (e.payload as SystemPayload).text);
  return { hub, group, topicId, events, sysTexts };
}

test("自动换新会话：默认不设 token 上限；设了以后没到百分比阈值也换；设回 0 就不换", async () => {
  const adapter = new FakeAdapter();
  let asked = 0;
  adapter.scripts.set("Sol", async (c) => {
    if (c.prompt.startsWith("[Hub]")) {
      asked++;
      c.say("交接：做到第二步");
      return;
    }
    c.context(300_000, 1_000_000);
    c.say("[不发言]");
  });
  const { hub, group, topicId, sysTexts } = await setup(adapter, [draft("Sol")]);
  try {
    await assert.rejects(hub.updateGroup(group.id, { autoFreshTokens: 10 }), /token 上限要在/);
    await hub.sendMessage(group.id, topicId, "@Sol 零");
    await waitFor(() => adapter.promptsOf("Sol").length === 1, 8000, "默认那一轮");
    await sleep(300);
    assert.equal(asked, 0, "默认不设上限，30% 不换");
    await hub.updateGroup(group.id, { autoFreshTokens: 250_000 });
    await hub.sendMessage(group.id, topicId, "@Sol 一");
    await waitFor(() => asked === 1, 8000, "收交接摘要");
    await waitFor(() => sysTexts().some((t) => /Sol 的上下文已到约 300k，超过群里设的 250k 上限/i.test(t)), 3000, "换会话说明");

    await hub.updateGroup(group.id, { autoFreshTokens: 0 });
    await hub.sendMessage(group.id, topicId, "@Sol 二");
    await waitFor(() => adapter.promptsOf("Sol").filter((p) => !p.startsWith("[Hub]")).length === 3, 8000, "第三轮");
    await sleep(300);
    assert.equal(asked, 1, "关掉上限后 30% 不换");
  } finally {
    await hub.close();
  }
});

test("任务完成并进主持人收回复：主持人 @ 的成员在这一轮里标了完成，只叫主持人一次", async () => {
  const adapter = new FakeAdapter();
  adapter.scripts.set("Opus", async (c) => {
    if (c.prompt.includes("安排一下")) {
      await c.tool("create_task", { title: "写 hello", owner: "Sol" });
      await c.tool("post_message", { text: "@Sol 把 T-1 做了，做完说一声", mentions: ["Sol"] });
    } else c.say("[不发言]");
  });
  adapter.scripts.set("Sol", async (c) => {
    if (c.prompt.includes("做完说一声")) {
      await c.tool("update_task", { taskId: "T-1", status: "done", note: "已写好" });
      c.say("T-1 做完了");
    } else c.say("[不发言]");
  });
  const { hub, group, topicId } = await setup(adapter, [draft("Opus", { roleIds: ["host"] }), draft("Sol")], 0);
  const about = () => adapter.promptsOf("Opus").filter((p) => p.includes("标为完成"));
  try {
    await hub.sendMessage(group.id, topicId, "@Opus 安排一下");
    await waitFor(() => about().length >= 1, 10000, "主持人收到完成回报");
    await sleep(800);
    assert.equal(about().length, 1, "完成回报和回复并成一次");
    assert.match(about()[0]!, /回复了：#\d+/);
    assert.match(about()[0]!, /Sol 把任务 T-1「写 hello」标为完成：已写好/);
  } finally {
    await hub.close();
  }
});

test("read_history：一页有字数预算，超出的不返回并告诉它怎么接着读", async () => {
  const adapter = new FakeAdapter();
  let latest: { id: number; text: string }[] = [];
  let paged: { items: { id: number; text: string }[]; nextSince: number; hasMore: boolean; note?: string } | undefined;
  adapter.scripts.set("Sol", async (c) => {
    if (c.prompt.includes("翻记录")) {
      latest = JSON.parse(await c.tool("read_history", { limit: 20 }));
      paged = JSON.parse(await c.tool("read_history", { since: 0, limit: 20, includeMeta: true }));
    }
    c.say("[不发言]");
  });
  const { hub, group, topicId } = await setup(adapter, [draft("Sol"), draft("Neon")]);
  try {
    for (let i = 0; i < 5; i++) await hub.sendMessage(group.id, topicId, `@Neon 长消息 ${i} ${"字".repeat(19_000)}`);
    await hub.sendMessage(group.id, topicId, "@Sol 翻记录");
    await waitFor(() => paged !== undefined, 10000, "读完");
    const chars = (items: { text: string }[]) => items.reduce((n, it) => n + it.text.length, 0);
    assert.ok(chars(latest) < 62_000, `最近一页 ${chars(latest)} 字`);
    assert.match(latest.at(-1)!.text, /更早的 \d+ 条没返回/);
    assert.ok(latest.some((it) => it.text.includes("翻记录")), "留下的是最新的");
    assert.ok(chars(paged!.items) < 62_000);
    assert.equal(paged!.hasMore, true);
    assert.equal(paged!.nextSince, paged!.items.at(-1)!.id, "游标停在返回的最后一条");
    assert.match(paged!.note!, /接着读/);
  } finally {
    await hub.close();
  }
});

test("建群时带上预设的 token 上限；不带就不设", async () => {
  const adapter = new FakeAdapter();
  const hub = new Hub({ dbPath: join(tmp("awg-0143-db-"), "hub.db"), adapters: [adapter], modelsFile: join(tmp("awg-0143-m-"), "m.json"), watchModels: false });
  await hub.start();
  try {
    const a = await hub.createGroup({ name: "a", rootDir: join(tmp("awg-0143-proj-"), "a"), goal: "", dispatchMode: "manual", members: [draft("Sol")], useGit: false, autoFreshTokens: 250_000 });
    const b = await hub.createGroup({ name: "b", rootDir: join(tmp("awg-0143-proj-"), "b"), goal: "", dispatchMode: "manual", members: [draft("Sol")], useGit: false });
    assert.equal((await hub.getSnapshot(a.id)).group.autoFreshTokens, 250_000);
    assert.equal((await hub.getSnapshot(b.id)).group.autoFreshTokens, undefined);
  } finally {
    await hub.close();
  }
});

test("成员上下文上限：下调后先交接再工作，其他成员不受影响，可恢复跟随群设置", async () => {
  const adapter = new FakeAdapter();
  const order: string[] = [];
  adapter.scripts.set("Sol", async (c) => {
    if (c.prompt.startsWith("[Hub]")) {
      order.push("摘要");
      c.say("交接标记XYZ");
    } else {
      order.push(c.prompt.includes("交接标记XYZ") ? "续接" : "普通");
      c.context(order.length === 1 ? 180_000 : 70_000, 1_000_000);
      c.say("[不发言]");
    }
  });
  const { hub, group, topicId } = await setup(adapter, [draft("Sol"), draft("Bob")]);
  try {
    const members = async () => (await hub.getSnapshot(group.id)).members;
    const id = (await members()).find((m) => m.name === "Sol")!.id;
    for (const n of [49_999, 2_000_001, NaN, 50_000.5]) {
      await assert.rejects(hub.updateMember(id, { contextLimit: n }), /上下文上限/);
    }
    await hub.sendMessage(group.id, topicId, "@Sol 第一轮");
    await waitFor(() => order.length === 1, 8000, "第一轮");
    await sleep(300);
    await hub.updateMember(id, { contextLimit: 100_000 });
    assert.equal((await members()).find((m) => m.name === "Bob")?.contextLimit, undefined);
    await hub.sendMessage(group.id, topicId, "@Sol 第二轮");
    await waitFor(() => order.length >= 3, 8000, "先交接再续接");
    assert.deepEqual(order, ["普通", "摘要", "续接"]);
    await hub.updateMember(id, { contextLimit: 0 });
    await hub.updateGroup(group.id, { autoFreshTokens: 50_000 });
    await hub.sendMessage(group.id, topicId, "@Sol 第三轮");
    await waitFor(() => order.length >= 4, 8000, "关闭成员阈值");
    await sleep(300);
    assert.equal(order.length, 4);
    await hub.updateMember(id, { contextLimit: undefined });
    assert.equal((await members()).find((m) => m.id === id)?.contextLimit, undefined);
    await hub.sendMessage(group.id, topicId, "@Sol 第四轮");
    await waitFor(() => order.length >= 6, 8000, "恢复群上限");
    assert.equal(order.at(-1), "摘要");
  } finally {
    await hub.close();
  }
});

test("未报告上下文的接入也能按估算交接，实测值优先", async () => {
  const adapter = new FakeAdapter();
  let turns = 0, summaries = 0;
  adapter.scripts.set("Neon", async (c) => {
    if (c.prompt.startsWith("[Hub]")) {
      summaries++;
      c.say("已交接");
      return;
    }
    turns++;
    if (turns === 2) c.context(12_345, 200_000);
    c.say(turns === 3 ? "字".repeat(39_000) : "[不发言]");
  });
  const { hub, group, topicId } = await setup(adapter, [draft("Neon")]);
  try {
    const snapshot = () => hub.getSnapshot(group.id);
    const member = (await snapshot()).members[0]!;
    await hub.updateMember(member.id, { contextLimit: 50_000 });
    for (let i = 1; i <= 3; i++) {
      await hub.sendMessage(group.id, topicId, "@Neon 第" + i + "轮");
      await waitFor(() => turns === i, 8000, "执行任务");
      await sleep(200);
      const ctx = (await snapshot()).runtimes[0]?.context;
      if (i === 1) assert.ok(ctx?.estimated && ctx.used > 0);
      if (i === 2) assert.deepEqual(ctx, { used: 12_345, window: 200_000 });
    }
    await waitFor(() => summaries === 1, 8000, "估算达到阈值");
    assert.equal((await snapshot()).runtimes[0]?.context, undefined);
  } finally {
    await hub.close();
  }
});
