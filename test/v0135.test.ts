// v0.1.35：成员分清私聊和主线。唤醒提示写明谁看得到；post_message 可以发到主线；回执写清发到哪；@ 了不在话题里的成员会提醒。
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hub } from "../src/hub/hub.js";
import { topicScope } from "../src/hub/context.js";
import type { GroupEvent, MemberDraft, MessagePayload, SystemPayload } from "../src/shared/types.js";
import { FakeAdapter, waitFor } from "./fake-adapter.js";

const tmp = (p: string) => mkdtempSync(join(tmpdir(), p));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const draft = (name: string): MemberDraft => ({ providerId: "fake", name, model: "fake-1", effort: "low", roleIds: ["implementer"], roleExtra: "", permissionTier: "readonly" });

async function setup(members: MemberDraft[], adapter: FakeAdapter) {
  process.env.AIWG_WORKSPACES ??= tmp("awg-0135-ws-");
  const hub = new Hub({ dbPath: join(tmp("awg-0135-db-"), "hub.db"), adapters: [adapter], modelsFile: join(tmp("awg-0135-m-"), "m.json"), watchModels: false, maxConcurrentPerProvider: 3 });
  await hub.start();
  const events: GroupEvent[] = [];
  hub.onUpdate((u) => { if (u.type === "event") events.push(u.event); });
  const group = await hub.createGroup({ name: "v0135", rootDir: join(tmp("awg-0135-proj-"), "proj"), goal: "", dispatchMode: "auto", members, useGit: false });
  const snap = await hub.getSnapshot(group.id);
  const mainId = snap.topics[0]!.id;
  const idOf = (name: string) => snap.members.find((m) => m.name === name)!.id;
  const sys = (topicId?: string) => events.filter((e) => e.kind === "system" && (!topicId || e.topicId === topicId)).map((e) => (e.payload as SystemPayload).text);
  const posts = (name: string) => events.filter((e) => e.kind === "message" && e.memberId === idOf(name));
  await hub.updateGroup(group.id, { hostCollect: false });
  return { hub, group, mainId, idOf, sys, posts };
}

test("话题说明：主线不写；私聊写明只有用户看得到、怎么发主线；限定话题列出看得到的成员", () => {
  const nameOf = (id: string) => ({ a: "Opus", b: "Sol" })[id] ?? id;
  assert.equal(topicScope({ name: "主线", memberIds: null }, "a", nameOf), undefined);
  const dm = topicScope({ name: "和 Opus", memberIds: ["a"] }, "a", nameOf)!;
  assert.match(dm, /私聊「和 Opus」里：只有用户和你看得到/);
  assert.match(dm, /topic:"主线"/);
  const shared = topicScope({ name: "跑前评审", memberIds: ["a", "b"] }, "a", nameOf)!;
  assert.match(shared, /只有用户和 Sol 看得到/);
  assert.equal(topicScope({ name: "讨论：x", memberIds: ["a", "b"], discussionId: "d" }, "a", nameOf), undefined, "讨论话题有自己的说明");
});

test("私聊里叫醒：提示写明是私聊；默认回在私聊，回执说只有用户看得到；@ 别人没叫醒会提醒成员和用户", async () => {
  const adapter = new FakeAdapter();
  const replies: string[] = [];
  adapter.scripts.set("Opus", async (c) => {
    replies.push(await c.tool("post_message", { text: "@Sol 开工改 r.13", mentions: ["Sol"] }));
    c.say("[不发言]");
  });
  adapter.scripts.set("Sol", async (c) => c.say("[不发言]"));
  const { hub, idOf, sys, posts } = await setup([draft("Opus"), draft("Sol")], adapter);
  try {
    const dm = await hub.privateTopic(idOf("Opus"));
    await hub.sendMessage(dm.groupId, dm.id, "进度怎样");
    await waitFor(() => replies.length === 1, 8000, "Opus 回话");
    assert.match(adapter.promptsOf("Opus")[0]!, /\[话题\] 你现在在和用户的私聊「和 Opus」里：只有用户和你看得到/);
    assert.match(replies[0]!, /^已发到私聊「和 Opus」（只有用户看得到）（#\d+）。注意：Sol 不在这个话题里，看不到这条，也没被叫醒；要叫它们就用 topic:"主线" 再发一条$/);
    assert.equal(posts("Opus")[0]!.topicId, dm.id);
    assert.ok(sys(dm.id).includes("Sol 不在「和 Opus」里，Opus 的 @ 没有叫醒它们"), sys(dm.id).join("\n"));
    await sleep(300);
    assert.equal(adapter.promptsOf("Sol").length, 0);
  } finally {
    await hub.close();
  }
});

test("私聊里用 topic:\"主线\"：发到主线、@ 能叫醒人，私聊里留一句去向；不在的话题和不存在的话题报错", async () => {
  const adapter = new FakeAdapter();
  const replies: string[] = [];
  const errors: string[] = [];
  adapter.scripts.set("Opus", async (c) => {
    replies.push(await c.tool("post_message", { text: "@Sol r.13 我改完了，你接着跑", mentions: ["Sol"], topic: "主线" }));
    for (const topic of ["Sol 的小组", "不存在"]) errors.push(await c.tool("post_message", { text: "x", topic }).catch((e: Error) => e.message));
    c.say("[不发言]");
  });
  let sol = "";
  adapter.scripts.set("Sol", async (c) => {
    sol = c.prompt;
    c.say("[不发言]");
  });
  const { hub, group, mainId, idOf, sys, posts } = await setup([draft("Opus"), draft("Sol")], adapter);
  try {
    await hub.createTopic(group.id, "Sol 的小组", [idOf("Sol")]);
    const dm = await hub.privateTopic(idOf("Opus"));
    await hub.sendMessage(group.id, dm.id, "回主线发");
    await waitFor(() => !!sol && errors.length === 2, 8000, "Sol 在主线被叫醒、Opus 拿到回执");
    const post = posts("Opus")[0]!;
    assert.equal(post.topicId, mainId);
    assert.equal((post.payload as MessagePayload).replyTo, undefined, "触发消息在私聊里，不挂回复");
    assert.match(replies[0]!, /^已发到「主线」（全员都看得到）（#\d+）$/);
    assert.ok(sys(dm.id).some((t) => t === `Opus 把消息发到了「主线」（#${post.id}）`));
    assert.match(sol, /r\.13 我改完了/);
    await waitFor(() => errors.length === 2, 3000, "错误回执");
    assert.match(errors[0]!, /你不在「Sol 的小组」里/);
    assert.match(errors[1]!, /没有叫「不存在」的话题/);
  } finally {
    await hub.close();
  }
});

test("主线里叫醒：提示里没有话题说明，回执写全员看得到", async () => {
  const adapter = new FakeAdapter();
  const replies: string[] = [];
  adapter.scripts.set("Opus", async (c) => {
    replies.push(await c.tool("post_message", { text: "收到" }));
    c.say("[不发言]");
  });
  const { hub, group, mainId } = await setup([draft("Opus")], adapter);
  try {
    await hub.sendMessage(group.id, mainId, "@Opus 在吗");
    await waitFor(() => replies.length === 1, 8000, "回话");
    assert.doesNotMatch(adapter.promptsOf("Opus")[0]!, /\[话题\]/);
    assert.match(replies[0]!, /^已发到「主线」（全员都看得到）（#\d+）$/);
  } finally {
    await hub.close();
  }
});
