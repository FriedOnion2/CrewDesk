// v0.1.34：中英切换。界面和群里的通知跟着语言走；发给成员的提示、工具返回始终是中文。
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hub } from "../src/hub/hub.js";
import { mobilePage } from "../src/hub/remote-page.js";
import { getLang, plural, setLang, tr } from "../src/shared/i18n.js";
import { parseDiff } from "../src/shared/diff.js";
import { routeLabel, noteKindLabel } from "../src/shared/team.js";
import { nowLine, zoneLabel } from "../src/shared/time.js";
import type { GroupEvent, MemberDraft, SystemPayload } from "../src/shared/types.js";
import { FakeAdapter, waitFor } from "./fake-adapter.js";

const tmp = (p: string) => mkdtempSync(join(tmpdir(), p));
const draft = (name: string): MemberDraft => ({ providerId: "fake", name, model: "fake-1", effort: "low", roleIds: ["implementer"], roleExtra: "", permissionTier: "readonly" });

/** 在英文下跑一段，结束后切回中文（其他测试按默认中文写） */
async function inEnglish(fn: () => Promise<void> | void): Promise<void> {
  setLang("en");
  try {
    await fn();
  } finally {
    setLang("zh");
  }
}

test("i18n 基础：默认中文，切换后取英文；复数；时区名、分流名、记忆类型按语言显示", async () => {
  assert.equal(getLang(), "zh");
  assert.equal(tr("保存", "Save"), "保存");
  assert.equal(noteKindLabel("避坑"), "避坑");
  assert.equal(routeLabel("单人调研"), "单人调研");
  await inEnglish(() => {
    assert.equal(tr("保存", "Save"), "Save");
    assert.equal(plural(1, "file"), "1 file");
    assert.equal(plural(3, "file"), "3 files");
    assert.equal(zoneLabel("Asia/Shanghai"), "Beijing time");
    assert.equal(zoneLabel("Asia/Shanghai", true), "北京时间", "发给成员的固定中文");
    assert.equal(noteKindLabel("避坑"), "Pitfall");
    assert.equal(routeLabel("单人调研"), "Solo research");
    // 唤醒提示里的「现在」：英文界面下也是中文
    assert.match(nowLine("Asia/Shanghai", Date.UTC(2026, 11, 14, 8, 56))!, /^北京时间 2026-12-14 16:56/);
  });
});

test("diff 二进制文件：判断用 binary 标记，不依赖显示文字", async () => {
  const diff = "diff --git a/a.png b/a.png\nindex 1..2 100644\nBinary files a/a.png and b/a.png differ\n";
  const zh = parseDiff(diff, "a.png")[0]!;
  assert.equal(zh.binary, true);
  assert.equal(zh.tag, "二进制");
  await inEnglish(() => {
    const en = parseDiff(diff, "a.png")[0]!;
    assert.equal(en.binary, true);
    assert.equal(en.tag, "Binary");
  });
});

test("手机审批页：按当前语言出页面", async () => {
  assert.match(mobilePage(), /<html lang="zh/);
  await inEnglish(() => {
    const page = mobilePage();
    assert.match(page, /<html lang="en/);
    assert.doesNotMatch(page.replace(/<script[\s\S]*?<\/script>/g, ""), /[一-鿿]/, "页面骨架里没有中文");
  });
});

test("英文界面：群里的通知是英文；发给成员的提示和工具返回仍是中文", async () => {
  await inEnglish(async () => {
    process.env.AIWG_WORKSPACES ??= tmp("awg-0134-ws-");
    const adapter = new FakeAdapter();
    const replies: string[] = [];
    adapter.scripts.set("Sol", async (c) => {
      replies.push(await c.tool("schedule_wake", { minutes: 30, note: "check the server" }));
      c.say("[不发言]");
    });
    const hub = new Hub({ dbPath: join(tmp("awg-0134-db-"), "hub.db"), adapters: [adapter], modelsFile: join(tmp("awg-0134-m-"), "m.json"), watchModels: false, maxConcurrentPerProvider: 3 });
    await hub.start();
    const events: GroupEvent[] = [];
    hub.onUpdate((u) => { if (u.type === "event") events.push(u.event); });
    try {
      const group = await hub.createGroup({ name: "en", rootDir: join(tmp("awg-0134-proj-"), "proj"), goal: "", dispatchMode: "auto", members: [draft("Sol")], useGit: false });
      const topicId = (await hub.getSnapshot(group.id)).topics[0]!.id;
      const sys = () => events.filter((e) => e.kind === "system").map((e) => (e.payload as SystemPayload).text);

      await hub.updateGroup(group.id, { hopLimit: 2, workTimeZone: "Asia/Shanghai" });
      assert.ok(sys().includes("Hop limit for AI-to-AI mentions changed to 2"), sys().join("\n"));
      await assert.rejects(hub.updateGroup(group.id, { workTimeZone: "Mars/Base" }), (e: Error) => !/[一-鿿]/.test(e.message.replace(/「[^」]*」/g, "")));

      await hub.sendMessage(group.id, topicId, "@Sol hi");
      await waitFor(() => replies.length === 1, 8000, "schedule_wake");
      await waitFor(() => sys().some((t) => t.startsWith("⏰ Sol will be back in 30 minutes (at Beijing time ")), 3000, "英文 ⏰ 通知");
      // 工具返回给成员：中文
      assert.match(replies[0]!, /^好的，Hub 会在 北京时间 /);
      // 唤醒提示：规则、现在都还是中文
      const prompt = adapter.promptsOf("Sol")[0]!;
      assert.match(prompt, /\[规则\] SPEC\.md 和 P0 以本轮为准/);
      assert.match(prompt, /\[现在\] 北京时间 /);
    } finally {
      await hub.close();
    }
  });
});
