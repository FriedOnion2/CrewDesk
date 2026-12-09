// 流式显示：从半截 JSON 里读出正在写的群消息、打字气泡里该放什么、整条链路（想 → 写群消息 → 发出）
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DraftTracker, draftFieldOf, partialStringField } from "../src/core/draft.js";
import { Hub } from "../src/hub/hub.js";
import { streamView } from "../src/hub/runner.js";
import type { GroupEvent, MemberDraft, MemberRuntime, MessagePayload, StreamView } from "../src/shared/types.js";
import { FakeAdapter, waitFor } from "./fake-adapter.js";

test("从没写完的 JSON 里读出正文", () => {
  const f = (s: string) => partialStringField(s, "text");
  assert.equal(f(""), undefined);
  assert.equal(f("{"), undefined);
  assert.equal(f('{"te'), undefined, "键还没写完");
  assert.equal(f('{"text"'), undefined);
  assert.equal(f('{"text": '), undefined, "值还没开始");
  assert.equal(f('{"text": "'), "");
  assert.equal(f('{"text": "你好，'), "你好，");
  assert.equal(f('{"text": "第一行\\n第二'), "第一行\n第二", "转义照常解");
  assert.equal(f('{"text": "引号\\"和反斜杠\\\\'), '引号"和反斜杠\\');
  assert.equal(f('{"text": "半个转义\\'), "半个转义", "转义写了一半先不显示");
  assert.equal(f('{"text": "\\u4f60\\u59'), "你", "\\u 写了一半先不显示");
  assert.equal(f('{"text": "完整", "mentions": ["Astra"]}'), "完整");
  // 正文前面有别的参数，里面还套着同名的字段，不能被骗
  assert.equal(f('{"mentions": ["text", {"text": "假的"}], "note": "a,b}", "text": "真的'), "真的");
  assert.equal(f('{"mentions": ["Astra"'), undefined, "正文还没出现");
  assert.equal(f('{"text": 42}'), undefined, "不是字符串");
  assert.equal(partialStringField('{"conclusion": "共识：先轮询', "conclusion"), "共识：先轮询");
});

test("哪些工具要边写边显示；正文变了才报", () => {
  assert.equal(draftFieldOf("post_message"), "text");
  assert.equal(draftFieldOf("mcp__group__post_message"), "text");
  assert.equal(draftFieldOf("mcp__group__conclude_discussion"), "conclusion");
  assert.equal(draftFieldOf("update_task"), undefined);
  assert.equal(draftFieldOf("Bash"), undefined);

  const d = new DraftTracker();
  d.start("a", "mcp__group__post_message");
  d.start("b", "Bash");
  assert.equal(d.push("b", '{"command": "ls"}'), undefined, "不是群聊工具不管");
  assert.equal(d.push("a", '{"te'), undefined);
  assert.equal(d.push("a", 'xt": "'), "");
  assert.equal(d.push("a", "大家"), "大家");
  assert.equal(d.push("a", '"'), undefined, "正文没变（只是引号闭合了）");
  assert.equal(d.push("a", ', "mentions": []}'), undefined);
});

test("打字气泡里只把会发进群的当正文", () => {
  const base = { finals: [] as string[], live: "", posted: false, thinking: "" };
  // 还没开始：显示打字的点
  assert.deepEqual(streamView(base), { text: "", mode: "reply" });
  // 正在想
  assert.deepEqual(streamView({ ...base, thinking: "  先看看 SPEC  " }), { text: "", mode: "reply", thinking: "先看看 SPEC" });
  // 还没发过言：最后一段可能被代发，是正文；前面那段是过程话
  assert.deepEqual(streamView({ ...base, finals: ["我先看看文件"], live: "看完了，结论是" }), { text: "看完了，结论是", mode: "reply", process: "我先看看文件" });
  // 正在写群消息：正文是它，之前那段回答是过程话
  assert.deepEqual(streamView({ ...base, finals: ["我先看看文件"], draft: { callId: "c1", text: "@Astra 接口" } }), {
    text: "@Astra 接口",
    mode: "post",
    process: "我先看看文件",
  });
  // 已经用 post_message 发过言：后面的回答不会代发，只算过程话
  assert.deepEqual(streamView({ ...base, posted: true, live: "发好了" }), { text: "", mode: "reply", process: "发好了" });
  // 很长的思考只带最后一小段
  const v = streamView({ ...base, thinking: "想".repeat(5000) });
  assert.ok(v.thinking!.length < 700 && v.thinking!.startsWith("…"));
});

test("整条链路：想 → 写群消息（边写边推）→ 发出后气泡清掉正在写的那条", async () => {
  const tmp = (p: string) => mkdtempSync(join(tmpdir(), p));
  process.env.AIWG_WORKSPACES ??= tmp("awg-stream-ws-");
  const adapter = new FakeAdapter();
  const pause = () => new Promise((r) => setTimeout(r, 200)); // 比推送节流（120ms）久，每一步都能推出去
  adapter.scripts.set("Opus", async (c) => {
    c.think("先看看大家说到哪了");
    await pause();
    c.say("我先看一下 SPEC");
    await pause();
    c.draft("call-1", "@Astra 接口按");
    await pause();
    c.draft("call-1", "@Astra 接口按增量游标设计");
    await pause();
    await c.tool("post_message", { text: "@Astra 接口按增量游标设计", mentions: ["Astra"] });
    await pause();
    c.stream("发好了");
    await pause();
  });
  adapter.scripts.set("Astra", async (c) => c.say("收到"));
  const draft = (name: string): MemberDraft => ({ providerId: "fake", name, model: "fake-1", effort: "low", roleIds: ["advisor"], roleExtra: "", permissionTier: "readonly" });
  const hub = new Hub({ dbPath: join(tmp("awg-stream-db-"), "hub.db"), adapters: [adapter], modelsFile: join(tmp("awg-stream-m-"), "models.json"), watchModels: false });
  await hub.start();
  const views: (StreamView | null)[] = [];
  const events: GroupEvent[] = [];
  const runtimes = new Map<string, MemberRuntime>();
  try {
    const group = await hub.createGroup({ name: "stream", rootDir: join(tmp("awg-stream-p-"), "p"), goal: "", dispatchMode: "manual", members: [draft("Opus"), draft("Astra")] });
    const snap = await hub.getSnapshot(group.id);
    const opus = snap.members.find((m) => m.name === "Opus")!.id;
    hub.onUpdate((u) => {
      if (u.type === "stream" && u.memberId === opus) views.push(u.view ? structuredClone(u.view) : null);
      if (u.type === "event") events.push(u.event);
      if (u.type === "runtime") runtimes.set(u.runtime.memberId, structuredClone(u.runtime));
    });
    await hub.sendMessage(group.id, snap.topics[0]!.id, "@Opus 看看接口");
    await waitFor(() => views.at(-1) === null && (runtimes.get(opus)?.turns ?? 0) >= 1, 8000, "Opus 这一轮结束");

    const live = views.filter((v): v is StreamView => v !== null);
    assert.ok(live.some((v) => v.thinking === "先看看大家说到哪了" && !v.text), "先显示正在想");
    assert.ok(live.some((v) => v.mode === "reply" && v.text === "我先看一下 SPEC" && !v.thinking), "开始说话后思考清掉");
    assert.ok(live.some((v) => v.mode === "post" && v.text === "@Astra 接口按" && v.process === "我先看一下 SPEC"), "群消息写到一半就推出来，之前那句算过程话");
    assert.ok(live.some((v) => v.mode === "post" && v.text === "@Astra 接口按增量游标设计"));
    const afterPost = live.slice(live.findLastIndex((v) => v.mode === "post") + 1);
    assert.ok(afterPost.length > 0 && afterPost.every((v) => v.mode === "reply" && v.text === ""), "发出去后气泡里不再有正在写的那条，也不再把回答当正文");
    assert.ok(afterPost.some((v) => v.process === "发好了"), "发言后的回答只算过程话");
    assert.equal(views.at(-1), null, "这一轮结束清掉气泡");

    const msgs = events.filter((e) => e.kind === "message" && e.memberId === opus).map((e) => (e.payload as MessagePayload).text);
    assert.deepEqual(msgs, ["@Astra 接口按增量游标设计"], "群里只有真正发出去的那条");
  } finally {
    await hub.close();
  }
});

test("API 接入：两种协议都把工具参数一段段交出来，群消息能边写边显示", async () => {
  const { FakeLlm } = await import("./fake-llm.js");
  const { OpenAIWire } = await import("../src/adapters/api/openai-wire.js");
  const { AnthropicWire } = await import("../src/adapters/api/anthropic-wire.js");
  const llm = new FakeLlm({ key: "k", models: "both" });
  await llm.listen();
  try {
    const wires = [new OpenAIWire({ baseUrl: `${llm.base}/v1`, apiKey: "k" }), new AnthropicWire({ baseUrl: llm.base, apiKey: "k" })];
    for (const wire of wires) {
      llm.script.push({ tools: [{ name: "post_message", args: { text: "@Astra 接口按增量游标设计，下个里程碑换推送", mentions: ["Astra"] } }] });
      const drafts: string[] = [];
      const tracker = new DraftTracker();
      const r = await wire.step(
        { model: "m", system: "s", messages: [{ role: "user", text: "hi" }], tools: [{ name: "post_message", description: "d", parameters: { type: "object", properties: {} } }], maxOutputTokens: 100, signal: new AbortController().signal },
        {
          onText: () => undefined,
          onToolStart: (key, name) => tracker.start(key, name),
          onToolArgs: (key, chunk) => {
            const t = tracker.push(key, chunk);
            if (t !== undefined) drafts.push(t);
          },
        },
      );
      assert.equal(r.toolCalls[0]?.name, "post_message", wire.constructor.name);
      assert.ok(drafts.length >= 2, `${wire.constructor.name}：至少推了半截和完整两次（${JSON.stringify(drafts)}）`);
      assert.ok(drafts[0]!.length < drafts.at(-1)!.length, "先是半截");
      assert.equal(drafts.at(-1), "@Astra 接口按增量游标设计，下个里程碑换推送");
    }
  } finally {
    await llm.close();
  }
});
