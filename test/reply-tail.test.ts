// SPEC #4：用 post_message 说过话以后，最后的回答不再像「又回了一次」
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hub } from "../src/hub/hub.js";
import { sameReply } from "../src/hub/runner.js";
import { buildUnits } from "../src/renderer/src/components/event-units.js";
import type { GroupEvent, MemberDraft, WorklogPayload } from "../src/shared/types.js";
import { FakeAdapter, waitFor } from "./fake-adapter.js";

const tmp = (p: string) => mkdtempSync(join(tmpdir(), p));

test("最后的回答和发过的话算不算重复", () => {
  assert.equal(sameReply("在。我是 Astra，模型 gpt-6.2-astra。@Opus", "在。我是 Astra，模型 gpt-6.2-astra。"), true, "只差 @ 和标点");
  assert.equal(sameReply("在。我是 Astra，模型 gpt-6.2-astra。", "在！我是Astra，模型gpt-6.2-astra"), true);
  assert.equal(sameReply("登录页做完了，表单校验和记住我都加上了，测试全过。", "登录页做完了，表单校验和记住我都加上了，测试都过了。"), true, "改动不到 20%");
  assert.equal(sameReply("长长的汇报：改了 a.ts、b.ts，补了测试。", "改了 a.ts、b.ts"), true, "一方包含另一方");
  assert.equal(sameReply("我来做，@Neon 帮我看接口", "好的"), false);
  assert.equal(sameReply("登录页做完了", "下一步我去改同步模块，预计两轮"), false);
  assert.equal(sameReply("随便", "  @Opus  。"), true, "只剩 @ 和标点的回答没有内容");
});

test("收尾的日志跟到自己的发言后面，不另起一块", () => {
  let id = 0;
  const ev = (memberId: string | null, kind: GroupEvent["kind"], payload: object, rootId = 1): GroupEvent =>
    ({ id: ++id, groupId: "g", topicId: "t", memberId, kind, payload, rootId, hops: 1, createdAt: 1000 + id }) as GroupEvent;
  const events = [
    ev(null, "message", { text: "点名", mentions: [] }),
    ev("astra", "tool_call", { name: "Read", input: {}, callId: "c1" }),
    ev("astra", "message", { text: "在", mentions: [] }),
    ev("opus", "message", { text: "收到", mentions: [] }),
    ev("astra", "worklog", { text: "在（最后的回答）", tail: true }),
    ev("neon", "worklog", { text: "普通日志" }),
  ];
  const units = buildUnits(events);
  const shape = (us: typeof units) =>
    us.map((u) =>
      u.t === "ev" ? `${u.ev.memberId ?? "me"}:${u.ev.kind}${u.notes ? `+note(${u.notes.length})` : ""}` : u.t === "act" ? `${u.memberId}:act(${u.events.length})` : "stream",
    );
  // SPEC P1-4b：挂在她那条发言下面做收尾备注，不单独成一条「过程」，也不排到别人的消息后面
  assert.deepEqual(shape(units), ["me:message", "astra:act(1)", "astra:message+note(1)", "opus:message", "neon:act(1)"]);
  // 这一轮只有过程、没有发言：并进那条过程
  const quiet = buildUnits([events[0]!, events[1]!, events[3]!, events[4]!]);
  assert.deepEqual(shape(quiet), ["me:message", "astra:act(2)", "opus:message"]);
  // 别的消息链里的收尾日志不往这里并
  const other = buildUnits([...events, ev("astra", "worklog", { text: "别的链", tail: true }, 99)]);
  assert.equal(other.at(-1)!.t, "act");
});

test("post_message 之后：最后回答重复就丢掉，不重复就记成收尾日志", async () => {
  process.env.AIWG_WORKSPACES ??= tmp("awg-tail-ws-");
  const adapter = new FakeAdapter();
  adapter.scripts.set("Astra", async (c) => {
    if (c.prompt.includes("点名")) {
      await c.tool("post_message", { text: "在。我是 Astra @Opus" });
      c.say("在。我是 Astra");
    } else {
      await c.tool("post_message", { text: "登录页做完了" });
      c.say("下一步去改同步模块");
    }
  });
  const draft = (name: string): MemberDraft => ({ providerId: "fake", name, model: "fake-1", effort: "low", roleIds: ["advisor"], roleExtra: "", permissionTier: "readonly" });
  const hub = new Hub({ dbPath: join(tmp("awg-tail-db-"), "hub.db"), adapters: [adapter], modelsFile: join(tmp("awg-tail-m-"), "models.json"), watchModels: false });
  await hub.start();
  const events: GroupEvent[] = [];
  let idleTurns = 0;
  hub.onUpdate((u) => {
    if (u.type === "event") events.push(u.event);
    if (u.type === "runtime" && u.runtime.state === "idle") idleTurns = u.runtime.turns;
  });
  try {
    const group = await hub.createGroup({ name: "收尾", rootDir: join(tmp("awg-tail-p-"), "p"), goal: "", dispatchMode: "manual", members: [draft("Astra")] });
    const topicId = (await hub.getSnapshot(group.id)).topics[0]!.id;
    const worklogs = () => events.filter((e) => e.kind === "worklog").map((e) => e.payload as WorklogPayload);
    const settled = async (n: number) => {
      await waitFor(() => adapter.promptsOf("Astra").length >= n, 8000, `第 ${n} 轮`);
      await waitFor(() => idleTurns >= n, 8000, "跑完");
    };

    await hub.sendMessage(group.id, topicId, "@Astra 点名");
    await settled(1);
    assert.equal(worklogs().length, 0, "跟发过的话一样：什么都不记");
    assert.equal(events.filter((e) => e.kind === "message" && e.memberId).length, 1);

    await hub.sendMessage(group.id, topicId, "@Astra 进度？");
    await settled(2);
    assert.deepEqual(worklogs(), [{ text: "下一步去改同步模块", tail: true }], "不一样：只记一条收尾日志，不代发");
    assert.equal(events.filter((e) => e.kind === "message" && e.memberId).length, 2);
  } finally {
    await hub.close();
  }
});
