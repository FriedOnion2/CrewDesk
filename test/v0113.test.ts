// v0.1.13：桌面通知、撤回合并、成员端口与新 worktree 准备、清理工作区、截本机网页
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hub, isLocalUrl } from "../src/hub/hub.js";
import { rewritePort } from "../src/hub/workspace.js";
import { collectMilestones } from "../src/shared/milestones.js";
import type { ArtifactPayload, GroupEvent, HubUpdate, MemberDraft } from "../src/shared/types.js";
import { FakeAdapter, waitFor } from "./fake-adapter.js";

function tmp(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function draft(name: string, over: Partial<MemberDraft> = {}): MemberDraft {
  return { providerId: "fake", name, model: "fake-1", effort: "low", roleIds: ["implementer"], roleExtra: "", permissionTier: "workspace", ...over };
}

async function setup(members: MemberDraft[], adapter: FakeAdapter, extra: Partial<ConstructorParameters<typeof Hub>[0]> = {}) {
  process.env.AIWG_WORKSPACES ??= tmp("awg-0113-ws-");
  const hub = new Hub({ dbPath: join(tmp("awg-0113-db-"), "hub.db"), adapters: [adapter], modelsFile: join(tmp("awg-0113-m-"), "m.json"), watchModels: false, maxConcurrentPerProvider: 2, ...extra });
  await hub.start();
  const events: GroupEvent[] = [];
  const updates: HubUpdate[] = [];
  hub.onUpdate((u) => {
    updates.push(u);
    if (u.type === "event") events.push(u.event);
    if (u.type === "event_patch") {
      const i = events.findIndex((e) => e.id === u.event.id);
      if (i >= 0) events[i] = u.event;
    }
  });
  const root = join(tmp("awg-0113-proj-"), "proj");
  const group = await hub.createGroup({ name: "新功能群", rootDir: root, goal: "", dispatchMode: "auto", members });
  const snap = await hub.getSnapshot(group.id);
  const topicId = snap.topics[0]!.id;
  const idOf = (name: string) => snap.members.find((m) => m.name === name)!.id;
  const sysTexts = () => events.filter((e) => e.kind === "system").map((e) => (e.payload as { text: string }).text);
  return { hub, group, topicId, events, updates, root, idOf, sysTexts };
}

test("工具函数：本机地址判断、.env 里的 PORT 改写", () => {
  for (const u of ["http://localhost:5173/", "http://127.0.0.1:3000", "http://app.localhost/x", "http://[::1]:8080/"]) assert.ok(isLocalUrl(u), u);
  for (const u of ["https://example.com", "http://192.168.1.2:3000", "http://localhost.evil.com/"]) assert.ok(!isLocalUrl(u), u);
  assert.equal(rewritePort("A=1\nPORT=3000\nexport PORT='3000' # 注释\nVITE_PORT=1\n", 20010), "A=1\nPORT=20010\nexport PORT='20010' # 注释\nVITE_PORT=1\n");
  assert.equal(rewritePort("NO_PORT=1\n", 20010), "NO_PORT=1\n");
});

test("合并后能撤回、再重新合并；撤回的卡不进成果；diff 卡发桌面通知", async () => {
  const adapter = new FakeAdapter();
  adapter.scripts.set("Astra", async (c) => {
    c.write("src/hello.txt", "hello\n");
    c.say("写好了");
  });
  const { hub, group, topicId, events, updates, root } = await setup([draft("Astra")], adapter);
  try {
    await hub.sendMessage(group.id, topicId, "@Astra 写个 hello");
    await waitFor(() => events.some((e) => e.kind === "artifact"), 10000, "diff 卡");
    const card = events.find((e) => e.kind === "artifact")!;
    assert.ok(updates.some((u) => u.type === "notify" && u.eventId === card.id && /等你合并/.test(u.title)), "diff 卡发通知");

    await hub.mergeArtifact(card.id);
    const file = join(root, "src", "hello.txt");
    assert.ok(existsSync(file));
    assert.ok(((await hub.getSnapshot(group.id)).events.find((e) => e.id === card.id)!.payload as ArtifactPayload).mergeCommit, "记下了合并提交");

    const undone = await hub.undoMerge(card.id);
    const up = undone.payload as ArtifactPayload;
    assert.ok(up.revertedAt && up.revertCommit);
    assert.equal(existsSync(file), false, "撤回后文件没了");
    assert.equal(collectMilestones({ events: [undone], tasks: [], discussions: [] }).length, 0, "撤回的合并不算成果");

    const redone = await hub.redoMerge(card.id);
    const rp = redone.payload as ArtifactPayload;
    assert.equal(rp.revertedAt, undefined);
    assert.equal(rp.mergeCommitPlain, true);
    assert.equal(readFileSync(file, "utf8").replace(/\r/g, ""), "hello\n", "重新合并后文件回来了");
    // 重新合并后还能再撤回一次（这回反做的是普通提交）
    await hub.undoMerge(card.id);
    assert.equal(existsSync(file), false);
  } finally {
    await hub.close();
  }
});

test("写代码成员有自己的端口段；新 worktree 复制 .env（PORT 换掉、不提交）并跑准备命令", async () => {
  const adapter = new FakeAdapter();
  adapter.scripts.set("Astra", async (c) => {
    c.write("src/a.txt", "a\n");
    c.say("好了");
  });
  adapter.scripts.set("Neon", async (c) => c.say("看过了"));
  const { hub, group, topicId, events, root, idOf, sysTexts } = await setup([draft("Astra"), draft("Neon", { roleIds: ["advisor"], permissionTier: "readonly" })], adapter);
  try {
    writeFileSync(join(root, ".env"), "API=dev\nPORT=3000\n");
    const node = JSON.stringify(process.execPath);
    await hub.updateGroup(group.id, { worktreeSetup: `${node} -e "require('fs').writeFileSync('setup-ok.txt', String(process.env.AIWG_PORT_BASE))"` });
    await hub.sendMessage(group.id, topicId, "@Astra @Neon 开工");
    await waitFor(() => events.some((e) => e.kind === "artifact"), 15000, "diff 卡");
    await waitFor(() => adapter.promptsOf("Neon").length > 0, 8000, "Neon 被叫醒");

    const snap = await hub.getSnapshot(group.id);
    const base = snap.runtimes.find((r) => r.memberId === idOf("Astra"))!.portBase!;
    assert.ok(base >= 20000 && base % 10 === 0, `端口段 ${base}`);
    assert.equal(snap.runtimes.find((r) => r.memberId === idOf("Neon"))!.portBase, undefined, "只读成员没有端口段");

    const start = adapter.log.starts.find((s) => s.name === "Astra")!;
    assert.equal(start.env?.PORT, String(base));
    assert.equal(start.env?.AIWG_PORTS, `${base}-${base + 9}`);
    assert.match(adapter.promptsOf("Astra")[0]!, new RegExp(`端口段是 ${base}`));

    assert.equal(readFileSync(join(start.cwd, ".env"), "utf8"), `API=dev\nPORT=${base}\n`, ".env 复制过去了，PORT 换成成员的");
    assert.equal(readFileSync(join(start.cwd, "setup-ok.txt"), "utf8"), String(base), "准备命令在 worktree 里跑了，拿得到端口");
    assert.ok(sysTexts().some((t) => /Astra 的新工作区准备好了/.test(t) && /\.env/.test(t)));

    const diff = (events.find((e) => e.kind === "artifact")!.payload as ArtifactPayload).diff ?? "";
    assert.ok(!/\.env/.test(diff), "复制来的 .env 不进成员的提交");
    assert.match(diff, /src\/a\.txt/);
  } finally {
    await hub.close();
  }
});

test("清理工作区：没合并的留着，合并后再清就删掉，下次叫醒重新建", async () => {
  const adapter = new FakeAdapter();
  let n = 0;
  adapter.scripts.set("Astra", async (c) => {
    n++;
    c.write(`src/f${n}.txt`, `${n}\n`);
    c.say(`第 ${n} 次`);
  });
  const { hub, group, topicId, events, sysTexts } = await setup([draft("Astra")], adapter);
  const cards = () => events.filter((e) => e.kind === "artifact");
  try {
    await hub.sendMessage(group.id, topicId, "@Astra 改一处");
    await waitFor(() => cards().length === 1, 10000, "diff 卡");
    const cwd = adapter.log.starts.find((s) => s.name === "Astra")!.cwd;

    const first = await hub.cleanupWorktrees(group.id);
    assert.equal(first.removed.length, 0);
    assert.match(first.kept[0]!.reason, /没合并的提交/);
    assert.ok(existsSync(cwd));

    await hub.mergeArtifact(cards()[0]!.id);
    const second = await hub.cleanupWorktrees(group.id);
    assert.deepEqual(
      second.removed.map((x) => x.who),
      ["Astra"],
    );
    assert.equal(existsSync(cwd), false, "worktree 删掉了");
    assert.ok(sysTexts().some((t) => /清掉了 1 个用完的工作区/.test(t)));

    await hub.sendMessage(group.id, topicId, "@Astra 再改一处");
    await waitFor(() => cards().length === 2, 10000, "第二张 diff 卡");
    assert.ok(existsSync(cwd), "叫醒时重新建了 worktree");
    assert.match((cards()[1]!.payload as ArtifactPayload).diff ?? "", /f2\.txt/);
  } finally {
    await hub.close();
  }
});

test("成员用 capture_page 截本机网页：发图片卡、只认本机地址", async () => {
  const adapter = new FakeAdapter();
  const results: string[] = [];
  const asked: string[] = [];
  adapter.scripts.set("Lumen", async (c) => {
    results.push(await c.tool("capture_page", { url: "https://example.com/" }));
    results.push(await c.tool("capture_page", { url: "http://localhost:5173/", title: "首页" }));
    c.say("看过了");
  });
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
  const { hub, group, topicId, events } = await setup([draft("Lumen", { roleIds: ["ui-qa"], permissionTier: "readonly" })], adapter, {
    capturePage: async (url) => {
      asked.push(url);
      return png;
    },
  });
  try {
    await hub.sendMessage(group.id, topicId, "@Lumen 看看首页");
    await waitFor(() => results.length === 2, 10000, "两次截图");
    assert.match(results[0]!, /只能截本机/);
    assert.deepEqual(asked, ["http://localhost:5173/"]);
    const card = events.find((e) => e.kind === "artifact")!;
    const p = card.payload as ArtifactPayload;
    assert.equal(p.type, "image");
    assert.equal(p.title, "首页");
    assert.deepEqual(new Uint8Array(readFileSync(p.path)), png);
    assert.ok(results[1]!.includes(p.path), "告诉成员图片文件在哪");

    // 你在界面上截：拿到附件，名字里带地址
    const up = await hub.capturePage("http://localhost:5173/");
    assert.match(up.name, /^网页截图 localhost-5173 /);
    await assert.rejects(hub.capturePage("file:///C:/x"), /http/);
  } finally {
    await hub.close();
  }
});

test("桌面通知：审批等一会儿还没批才通知；群里关掉通知就不发", async () => {
  const adapter = new FakeAdapter();
  adapter.scripts.set("Sol", async (c) => {
    await c.cliApproval("rm -rf build");
    c.say("完事");
  });
  const { hub, group, topicId, events, updates } = await setup([draft("Sol", { permissionTier: "exec" })], adapter);
  const notes = () => updates.filter((u): u is Extract<HubUpdate, { type: "notify" }> => u.type === "notify");
  try {
    await hub.sendMessage(group.id, topicId, "@Sol 清一下");
    await waitFor(() => events.some((e) => e.kind === "approval"), 8000, "审批卡");
    assert.equal(notes().length, 0, "刚弹出来先不通知");
    await waitFor(() => notes().some((n) => /请求批准/.test(n.title)), 4000, "审批通知");
    const ap = events.find((e) => e.kind === "approval")!;
    assert.equal(notes()[0]!.eventId, ap.id);
    assert.match(notes()[0]!.title, /^新功能群 · Sol/);

    await hub.updateGroup(group.id, { notify: false });
    await hub.decideApproval(ap.id, "deny");
    await hub.sendMessage(group.id, topicId, "@Sol 再来");
    await waitFor(() => events.filter((e) => e.kind === "approval").length === 2, 8000, "第二张审批卡");
    await new Promise((r) => setTimeout(r, 1800));
    assert.equal(notes().length, 1, "关了通知后不再发");
  } finally {
    await hub.close();
  }
});
