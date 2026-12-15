// 主持人插话：steer_member 往别的成员正在跑的这一轮里塞一句话
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hub } from "../src/hub/hub.js";
import type { GroupEvent, MemberDraft, MessagePayload, SystemPayload } from "../src/shared/types.js";
import { FakeAdapter, waitFor } from "./fake-adapter.js";

const tmp = (p: string) => mkdtempSync(join(tmpdir(), p));
const draft = (name: string, extra: Partial<MemberDraft> = {}): MemberDraft => ({ providerId: "fake", name, model: "fake-1", effort: "low", roleIds: ["implementer"], roleExtra: "", permissionTier: "readonly", ...extra });

async function setup(adapter: FakeAdapter) {
  process.env.AIWG_WORKSPACES ??= tmp("awg-steer-ws-");
  const hub = new Hub({ dbPath: join(tmp("awg-steer-db-"), "hub.db"), adapters: [adapter], modelsFile: join(tmp("awg-steer-m-"), "m.json"), watchModels: false, maxConcurrentPerProvider: 3 });
  await hub.start();
  const events: GroupEvent[] = [];
  hub.onUpdate((u) => {
    if (u.type === "event") events.push(u.event);
    if (u.type === "event_patch") {
      const i = events.findIndex((e) => e.id === u.event.id);
      if (i >= 0) events[i] = u.event;
    }
  });
  const root = join(tmp("awg-steer-proj-"), "proj");
  const group = await hub.createGroup({ name: "steer", rootDir: root, goal: "", dispatchMode: "auto", members: [draft("Opus", { roleIds: ["host"] }), draft("Sol")], hostIndex: 0, useGit: false });
  await hub.updateGroup(group.id, { hostCollect: false });
  const snap = await hub.getSnapshot(group.id);
  const topicId = snap.topics[0]!.id;
  const idOf = (name: string) => snap.members.find((m) => m.name === name)!.id;
  return { hub, group, topicId, events, idOf };
}

test("主持人插话：成员正在干活时塞进它这一轮，不额外排一轮", async () => {
  const adapter = new FakeAdapter();
  let seen: string[] = [];
  let result = "";
  adapter.scripts.set("Sol", async (c) => {
    if (c.prompt.includes("干个长活")) {
      await waitFor(() => c.steered.length > 0, 8000, "收到插话");
      seen = [...c.steered];
    }
    c.say("好");
  });
  adapter.scripts.set("Opus", async (c) => {
    if (c.prompt.includes("改用方案 B")) result = await c.tool("steer_member", { to: "Sol", text: "改用方案 B，别动登录页" });
    else c.say("收到");
  });
  const { hub, group, topicId, events, idOf } = await setup(adapter);
  try {
    await hub.sendMessage(group.id, topicId, "@Sol 干个长活");
    await waitFor(() => adapter.promptsOf("Sol").length === 1, 8000, "Sol 开工");
    await hub.sendMessage(group.id, topicId, "@Opus 让 Sol 改用方案 B");
    await waitFor(() => seen.length === 1, 8000, "插话送达");
    assert.match(seen[0]!, /主持人 Opus 插话（群消息 #\d+）：改用方案 B，别动登录页/);
    await waitFor(() => result !== "", 8000, "主持人拿到结果");
    assert.match(result, /已插进 Sol 正在跑的这一轮/);
    const ev = events.find((e) => e.kind === "message" && e.memberId === idOf("Opus") && (e.payload as MessagePayload).text.includes("方案 B"))!;
    const p = ev.payload as MessagePayload;
    assert.equal(p.steered, true);
    assert.equal(ev.topicId, topicId);
    await waitFor(() => hub.store.getMemberState(idOf("Sol")).turns === 1, 8000, "Sol 这一轮跑完");
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(adapter.promptsOf("Sol").length, 1, "插进去的话不额外排一轮");
    assert.match(String(((hub.store.getEvent(ev.id)!.payload as MessagePayload).delivery ?? {})[idOf("Sol")]), /^(done|replied)$/, "回执跟着这一轮收尾");
  } finally {
    await hub.close();
  }
});

test("主持人插话：对方没在干活时按普通 @ 叫醒；非主持人不能用；对方在主持人不在的私聊里干活时不往里插", async () => {
  const adapter = new FakeAdapter();
  const results: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let solSteered = 0;
  adapter.scripts.set("Sol", async (c) => {
    if (c.prompt.includes("试试插话")) results.push(await c.tool("steer_member", { to: "Opus", text: "你好" }));
    if (c.prompt.includes("私聊长活")) {
      await gate;
      solSteered += c.steered.length;
    }
    c.say("好");
  });
  adapter.scripts.set("Opus", async (c) => {
    if (c.prompt.includes("提醒 Sol 看日志")) results.push(await c.tool("steer_member", { to: "Sol", text: "看一眼日志" }));
    else if (c.prompt.includes("提醒 Sol 私聊")) results.push(await c.tool("steer_member", { to: "Sol", text: "私聊那边先停一下" }));
    else c.say("收到");
  });
  const { hub, group, topicId, events, idOf } = await setup(adapter);
  try {
    // 对方空闲：按普通 @ 发出并叫醒
    await hub.sendMessage(group.id, topicId, "@Opus 提醒 Sol 看日志");
    await waitFor(() => results.length === 1, 8000, "主持人调用");
    assert.match(results[0]!, /Sol 现在没在干活，已按普通 @ 发出/);
    await waitFor(() => adapter.promptsOf("Sol").some((x) => x.includes("看一眼日志")), 8000, "按普通 @ 叫醒 Sol");

    // 不是主持人
    await hub.sendMessage(group.id, topicId, "@Sol 试试插话");
    await waitFor(() => results.length === 2, 8000, "Sol 调用");
    assert.match(results[1]!, /只有主持人能插话/);

    // 对方在主持人不在的私聊里干活：不插进去，排在它这一轮之后
    const dm = await hub.createTopic(group.id, "Sol 私聊", [idOf("Sol")]);
    await hub.sendMessage(group.id, dm.id, "@Sol 私聊长活");
    await waitFor(() => adapter.promptsOf("Sol").some((x) => x.includes("私聊长活")), 8000, "Sol 在私聊开工");
    await hub.sendMessage(group.id, topicId, "@Opus 提醒 Sol 私聊");
    await waitFor(() => results.length === 3, 8000, "主持人第二次调用");
    assert.match(results[2]!, /正在你不在的话题「Sol 私聊」里干活，不能往那里插话，已按普通 @ 发出/);
    release();
    await waitFor(() => adapter.promptsOf("Sol").some((x) => x.includes("私聊那边先停一下")), 8000, "私聊这轮后再叫醒");
    assert.equal(solSteered, 0);
    assert.ok(!events.some((e) => e.topicId === dm.id && e.memberId === idOf("Opus")), "没往私聊里发");
    assert.ok(!events.some((e) => e.kind === "system" && /插了话/.test((e.payload as SystemPayload).text)));
  } finally {
    release();
    await hub.close();
  }
});
