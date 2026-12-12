// v0.1.7 的五件事：不发言出口、本机配置变了提醒、只读出错自动重跑、每天的用量、搜群记录
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hub } from "../src/hub/hub.js";
import { CLI_RETRY_DELAYS_MS, isSkipReply, localDay } from "../src/hub/runner.js";
import { isReadOnlyCommand, isReadOnlyToolCall } from "../src/hub/readonly-tools.js";
import type { GroupEvent, MemberDraft, MemberRuntime, MessagePayload } from "../src/shared/types.js";
import { FakeAdapter, waitFor } from "./fake-adapter.js";

const tmp = (p: string) => mkdtempSync(join(tmpdir(), p));
const draft = (name: string, over: Partial<MemberDraft> = {}): MemberDraft => ({
  providerId: "fake",
  name,
  model: "fake-1",
  effort: "low",
  roleIds: ["advisor"],
  roleExtra: "",
  permissionTier: "readonly",
  ...over,
});

async function setup(members: MemberDraft[], adapter: FakeAdapter, extra: Partial<ConstructorParameters<typeof Hub>[0]> = {}) {
  process.env.AIWG_WORKSPACES ??= tmp("awg-v017-ws-");
  const hub = new Hub({ dbPath: join(tmp("awg-v017-db-"), "hub.db"), adapters: [adapter], modelsFile: join(tmp("awg-v017-m-"), "models.json"), watchModels: false, ...extra });
  await hub.start();
  const events: GroupEvent[] = [];
  const runtimes = new Map<string, MemberRuntime>();
  hub.onUpdate((u) => {
    if (u.type === "event") events.push(u.event);
    if (u.type === "runtime") runtimes.set(u.runtime.memberId, structuredClone(u.runtime));
  });
  const group = await hub.createGroup({ name: "v017", rootDir: join(tmp("awg-v017-p-"), "p"), goal: "", dispatchMode: "manual", members });
  const snap = await hub.getSnapshot(group.id);
  const idOf = (name: string) => snap.members.find((m) => m.name === name)!.id;
  const sys = () => events.filter((e) => e.kind === "system").map((e) => (e.payload as { text: string }).text);
  const said = (name: string) => events.filter((e) => e.kind === "message" && e.memberId === idOf(name)).map((e) => (e.payload as MessagePayload).text);
  /** 等第 n 轮跑完（turns 在收尾前就加了，再等它回到空闲） */
  const settled = async (name: string, n: number) => {
    await waitFor(() => (runtimes.get(idOf(name))?.turns ?? 0) >= n && runtimes.get(idOf(name))?.state === "idle", 8000, `${name} 第 ${n} 轮`);
    await new Promise((r) => setTimeout(r, 100));
  };
  return { hub, group, topicId: snap.topics[0]!.id, events, runtimes, idOf, sys, said, settled };
}

test("不发言：最后只回「[不发言]」就什么都不发", async () => {
  assert.ok(isSkipReply("[不发言]"));
  assert.ok(isSkipReply("  （不发言）。"));
  assert.ok(isSkipReply("本轮不发言"));
  assert.ok(isSkipReply("PASS"));
  assert.ok(!isSkipReply("我不发言了，因为 Neon 已经说清楚了"), "带别的话照常代发");
  const adapter = new FakeAdapter();
  adapter.scripts.set("Opus", async (c) => c.say(c.prompt.includes("没事") ? "[不发言]" : "收到"));
  const { hub, group, topicId, events, said, settled, idOf } = await setup([draft("Opus")], adapter);
  try {
    await hub.sendMessage(group.id, topicId, "@Opus 没事，看看就好");
    await settled("Opus", 1);
    assert.deepEqual(said("Opus"), []);
    assert.equal(events.filter((e) => e.memberId === idOf("Opus")).length, 0, "也不留收尾日志");
    await hub.sendMessage(group.id, topicId, "@Opus 在吗");
    await settled("Opus", 2);
    assert.deepEqual(said("Opus"), ["收到"]);
    assert.match(adapter.promptsOf("Opus")[0]!, /\[不发言\]/, "规则里告诉了成员怎么不发言");
  } finally {
    await hub.close();
  }
});

test("只读命令判断", () => {
  for (const c of [
    "Get-ChildItem C:\\x -Recurse | Select-Object -First 5",
    "git status && git log -3 --oneline",
    "reg query HKLM\\SYSTEM\\CurrentControlSet\\Control\\TimeZoneInformation",
    "w32tm /query /status 2>$null",
    "cat a.txt | grep foo 2>&1",
    "Get-WinEvent -LogName System -MaxEvents 20 | Where-Object { $_.Id -eq 1 } | Format-List",
  ]) {
    assert.ok(isReadOnlyCommand(c), c);
  }
  for (const c of [
    "Remove-Item x",
    "Get-ChildItem | ForEach-Object { Remove-Item $_ }",
    "Get-ChildItem | % { rm $_ }",
    "echo hi > a.txt",
    "git commit -m x",
    "reg add HKLM\\X /v Y /d 1",
    "w32tm /resync",
    "npm install",
    "[IO.File]::WriteAllText('a', 'b')",
    "(Get-Item a).Delete()",
    "node build.js",
    "Set-Content a.txt b",
  ]) {
    assert.ok(!isReadOnlyCommand(c), c);
  }
  assert.ok(isReadOnlyToolCall("Read", { file_path: "a" }));
  assert.ok(isReadOnlyToolCall("mcp__fs__read_file", { path: "a" }));
  assert.ok(isReadOnlyToolCall("shell", { command: ["powershell.exe", "-Command", "Get-Content a.txt"] }));
  assert.ok(isReadOnlyToolCall("Bash", { command: "bash -lc 'ls -la'" }));
  assert.ok(!isReadOnlyToolCall("Edit", { file_path: "a" }));
  assert.ok(!isReadOnlyToolCall("apply_patch", {}));
  assert.ok(!isReadOnlyToolCall("PowerShell", { command: "Stop-Service w32time" }));
});

test("出错重跑：只读过东西就自动重跑；改过东西、发过言的不重跑", async () => {
  const saved = [...CLI_RETRY_DELAYS_MS];
  CLI_RETRY_DELAYS_MS.splice(0, CLI_RETRY_DELAYS_MS.length, 20, 20);
  const adapter = new FakeAdapter();
  let astra = 0;
  adapter.scripts.set("Astra", async (c) => {
    astra++;
    c.cli("Read", { file_path: "SPEC.md" });
    c.cli("shell", { command: "reg query HKLM\\SYSTEM 2>$null" });
    if (astra === 1) return c.fail("openai_error / bad_response_status_code");
    c.say("报告写好了");
  });
  let neon = 0;
  adapter.scripts.set("Neon", async (c) => {
    neon++;
    c.cli("shell", { command: "w32tm /resync" });
    c.fail("stream disconnected before completion");
  });
  const { hub, group, topicId, sys, said } = await setup([draft("Astra"), draft("Neon")], adapter);
  try {
    await hub.sendMessage(group.id, topicId, "@Astra 诊断");
    await waitFor(() => said("Astra").includes("报告写好了"), 8000, "Astra 重跑成功");
    assert.equal(astra, 2);
    assert.ok(sys().some((t) => /只读过东西.*自动重试（第 1\/2 次/.test(t)));
    await hub.sendMessage(group.id, topicId, "@Neon 同步一下时间");
    await waitFor(() => sys().some((t) => /Neon 出错.*没有自动重跑/.test(t)), 8000, "Neon 不重跑");
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(neon, 1, "跑过会改东西的命令：不重跑");
  } finally {
    CLI_RETRY_DELAYS_MS.splice(0, CLI_RETRY_DELAYS_MS.length, ...saved);
    await hub.close();
  }
});

test("本机配置改了：成员卡标出来、群里提醒一次；开新会话后消掉", async () => {
  const dir = tmp("awg-v017-home-");
  const agents = join(dir, "AGENTS.md");
  writeFileSync(agents, "规则 v1");
  const adapter = new FakeAdapter();
  const { hub, group, topicId, runtimes, idOf, sys, settled } = await setup([draft("Astra", { inheritPersonalSetup: true }), draft("Neon", { inheritPersonalSetup: false })], adapter, {
    personalConfigFiles: () => [agents],
  });
  const stale = (n: string) => runtimes.get(idOf(n))?.configStale;
  const warns = () => sys().filter((t) => /本机配置在它开会话以后改过/.test(t));
  try {
    await hub.sendMessage(group.id, topicId, "@Astra @Neon 第一轮");
    await settled("Astra", 1);
    await settled("Neon", 1);
    assert.equal(stale("Astra"), undefined);
    writeFileSync(agents, "规则 v2");
    const later = new Date(Date.now() + 60_000);
    utimesSync(agents, later, later);
    await hub.sendMessage(group.id, topicId, "@Astra @Neon 第二轮");
    await settled("Astra", 2);
    await settled("Neon", 2);
    assert.equal(warns().length, 1, "只提醒 Astra（Neon 是精简模式）");
    assert.match(warns()[0]!, /^Astra /);
    assert.equal(stale("Astra")!.length, 1);
    assert.equal(stale("Neon"), undefined);
    await hub.sendMessage(group.id, topicId, "@Astra 第三轮");
    await settled("Astra", 3);
    assert.equal(warns().length, 1, "同一次改动不重复提醒");
    await hub.resetMemberSession(idOf("Astra"));
    assert.equal(stale("Astra"), undefined, "开新会话后马上消掉");
    await hub.sendMessage(group.id, topicId, "@Astra 第四轮");
    await settled("Astra", 4);
    assert.equal(stale("Astra"), undefined);
    assert.equal(warns().length, 1);
  } finally {
    await hub.close();
  }
});

test("每天的用量和搜群记录", async () => {
  const adapter = new FakeAdapter();
  adapter.scripts.set("Astra", async (c) => {
    await c.tool("post_message", { text: c.prompt.includes("登录") ? "登录页做完了，测试全过" : "同步模块还在改" });
  });
  const { hub, group, topicId, runtimes, idOf, settled, events } = await setup([draft("Astra"), draft("Neon")], adapter);
  try {
    await hub.sendMessage(group.id, topicId, "@Astra 登录页怎么样");
    await settled("Astra", 1);
    await hub.sendMessage(group.id, topicId, "@Astra 同步呢");
    await settled("Astra", 2);
    const today = runtimes.get(idOf("Astra"))!.today!;
    assert.equal(today.day, localDay());
    assert.equal(today.turns, 2);
    assert.equal(today.usage.inputTokens, 200);
    const snap = await hub.getSnapshot(group.id);
    assert.equal(snap.runtimes.find((r) => r.memberId === idOf("Astra"))!.today!.turns, 2, "快照里也带着");

    const texts = (evs: GroupEvent[]) => evs.map((e) => (e.payload as { text?: string }).text);
    assert.deepEqual(texts(await hub.searchEvents(group.id, "登录")), ["登录页做完了，测试全过", "@Astra 登录页怎么样"], "新的在前");
    assert.deepEqual(texts(await hub.searchEvents(group.id, "登录 测试")), ["登录页做完了，测试全过"], "几个词都要有");
    assert.deepEqual(texts(await hub.searchEvents(group.id, "登录", { memberId: null })), ["@Astra 登录页怎么样"], "只看我说的");
    assert.deepEqual(texts(await hub.searchEvents(group.id, "登录", { memberId: idOf("Neon") })), []);
    assert.deepEqual(await hub.searchEvents(group.id, "text"), [], "不会搜到 JSON 的字段名");
    const target = events.find((e) => e.kind === "message" && e.memberId === idOf("Astra"))!;
    const byId = await hub.searchEvents(group.id, `#${target.id}`);
    assert.equal(byId[0]!.id, target.id);
    const ref = `#${target.id}`;
    await hub.sendMessage(group.id, topicId, `引用 ${ref}`);
    assert.equal((await hub.searchEvents(group.id, ref, { limit: 1 }))[0]?.id, target.id);
    assert.deepEqual(texts(await hub.searchEvents(group.id, ref, { limit: 1, memberId: null })), [`引用 ${ref}`]);
    assert.deepEqual(await hub.searchEvents(group.id, ref, { limit: 1, memberId: idOf("Neon") }), []);
    assert.deepEqual(await hub.searchEvents(group.id, "50%_"), [], "LIKE 的通配符照字面搜");
  } finally {
    await hub.close();
  }
});
