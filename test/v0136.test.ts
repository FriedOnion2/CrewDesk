// v0.1.36：跳数用完没叫醒的提示上有「现在叫醒」：等补叫的立刻补叫，放弃了的直接叫一次；叫过就收掉按钮。
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hub } from "../src/hub/hub.js";
import type { GroupEvent, MemberDraft, MessagePayload, SystemPayload } from "../src/shared/types.js";
import { FakeAdapter, waitFor } from "./fake-adapter.js";

const tmp = (p: string) => mkdtempSync(join(tmpdir(), p));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const draft = (name: string): MemberDraft => ({ providerId: "fake", name, model: "fake-1", effort: "low", roleIds: ["implementer"], roleExtra: "", permissionTier: "readonly" });

async function setup(adapter: FakeAdapter, deferQuietMs: number) {
  process.env.AIWG_WORKSPACES ??= tmp("awg-0136-ws-");
  const hub = new Hub({ dbPath: join(tmp("awg-0136-db-"), "hub.db"), adapters: [adapter], modelsFile: join(tmp("awg-0136-m-"), "m.json"), watchModels: false, maxConcurrentPerProvider: 3, deferQuietMs });
  await hub.start();
  const events: GroupEvent[] = [];
  hub.onUpdate((u) => {
    if (u.type === "event") events.push(u.event);
    if (u.type === "event_patch") {
      const i = events.findIndex((e) => e.id === u.event.id);
      if (i >= 0) events[i] = u.event;
    }
  });
  const group = await hub.createGroup({ name: "v0136", rootDir: join(tmp("awg-0136-proj-"), "proj"), goal: "", dispatchMode: "auto", members: [draft("Sol"), draft("Mia")], useGit: false });
  const snap = await hub.getSnapshot(group.id);
  const idOf = (name: string) => snap.members.find((m) => m.name === name)!.id;
  const notice = (re: RegExp) => events.find((e) => e.kind === "system" && re.test((e.payload as SystemPayload).text));
  return { hub, group, topicId: snap.topics[0]!.id, events, idOf, notice };
}

function scripts(adapter: FakeAdapter, mia: string[]) {
  adapter.scripts.set("Sol", async (c) => {
    if (/跑一下/.test(c.prompt)) await c.tool("post_message", { text: "Mia 帮忙看一下结果", mentions: ["Mia"] });
    c.say("[不发言]");
  });
  adapter.scripts.set("Mia", async (c) => {
    mia.push(c.prompt);
    c.say("看完了");
  });
}

test("等补叫的 @：点「现在叫醒」立刻补叫，不等链上安静；按钮收掉，再点报「已经叫过了」", async () => {
  const adapter = new FakeAdapter();
  const mia: string[] = [];
  scripts(adapter, mia);
  const { hub, group, topicId, events, idOf, notice } = await setup(adapter, 60_000);
  try {
    await hub.updateGroup(group.id, { hopLimit: 1, hostCollect: false });
    await hub.sendMessage(group.id, topicId, "@Sol 跑一下");
    await waitFor(() => !!notice(/先不叫醒/), 8000, "先不叫醒");
    const n = notice(/先不叫醒/)!;
    const ask = events.find((e) => e.kind === "message" && e.memberId === idOf("Sol"))!;
    assert.deepEqual((n.payload as SystemPayload).wake, { eventId: ask.id, memberIds: [idOf("Mia")] });

    await hub.wakeNow(group.id, n.id);
    await waitFor(() => mia.length === 1, 5000, "立刻补叫 Mia");
    assert.match(mia[0]!, /用户让你现在就回应/);
    assert.deepEqual((events.find((e) => e.id === n.id)!.payload as SystemPayload).wake?.done, [idOf("Mia")]);
    await assert.rejects(hub.wakeNow(group.id, n.id), /已经叫过了/);
    await sleep(300);
    assert.equal(mia.length, 1, "原来的补叫计时不会再叫一次");
  } finally {
    await hub.close();
  }
});

test("链上安静后自动补叫了：提示上的按钮也收掉", async () => {
  const adapter = new FakeAdapter();
  const mia: string[] = [];
  scripts(adapter, mia);
  const { hub, group, topicId, events, idOf, notice } = await setup(adapter, 200);
  try {
    await hub.updateGroup(group.id, { hopLimit: 1, hostCollect: false });
    await hub.sendMessage(group.id, topicId, "@Sol 跑一下");
    await waitFor(() => mia.length === 1, 8000, "自动补叫");
    const n = notice(/先不叫醒/)!;
    assert.deepEqual((events.find((e) => e.id === n.id)!.payload as SystemPayload).wake?.done, [idOf("Mia")]);
  } finally {
    await hub.close();
  }
});

test("已经放弃的 @（跳数 0）：点「现在叫醒」照样叫一次，送达改成排队中", async () => {
  const adapter = new FakeAdapter();
  const mia: string[] = [];
  scripts(adapter, mia);
  const { hub, group, topicId, events, idOf, notice } = await setup(adapter, 100);
  try {
    await hub.updateGroup(group.id, { hopLimit: 0, hostCollect: false });
    await hub.sendMessage(group.id, topicId, "@Sol 跑一下");
    await waitFor(() => !!notice(/没有唤醒/), 8000, "没叫醒");
    await sleep(300);
    assert.equal(mia.length, 0);
    const n = notice(/没有唤醒/)!;
    await hub.wakeNow(group.id, n.id);
    await waitFor(() => mia.length === 1, 5000, "叫醒 Mia");
    assert.match(mia[0]!, /用户让你现在就回应/);
    const ask = events.find((e) => e.kind === "message" && e.memberId === idOf("Sol"))!;
    assert.notEqual((events.find((e) => e.id === ask.id)!.payload as MessagePayload).delivery?.[idOf("Mia")], "suppressed");
    assert.deepEqual((events.find((e) => e.id === n.id)!.payload as SystemPayload).wake?.done, [idOf("Mia")]);
  } finally {
    await hub.close();
  }
});
