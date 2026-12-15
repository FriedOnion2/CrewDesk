// Codex 上下文上限：只往小调，免得单次请求输入超过 272K 按长上下文价收；按群设置，只传给 Codex 成员。
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { capOverrides, codexLimits } from "../src/adapters/codex/context-cap.js";
import { Hub } from "../src/hub/hub.js";
import { DEFAULT_CODEX_CONTEXT_CAP, type MemberDraft } from "../src/shared/types.js";
import { FakeAdapter, waitFor } from "./fake-adapter.js";

const tmp = (p: string) => mkdtempSync(join(tmpdir(), p));

const catalog = JSON.stringify({
  models: [
    { slug: "gpt-6.3-astra", context_window: 271_999, auto_compact_token_limit: 244_799 },
    { slug: "big", context_window: 1_050_000, auto_compact_token_limit: 945_000 },
  ],
});

test("窗口和压缩阈值：你配置里写的优先，其次模型表；模型为空时用配置里的默认模型", () => {
  const toml = 'model = "big"\nmodel_catalog_json = \'C:\\x\\cat.json\'\n[model_providers.custom]\nmodel_context_window = 5\n';
  assert.deepEqual(codexLimits(toml, catalog, ""), { window: 1_050_000, compact: 945_000 });
  assert.deepEqual(codexLimits(toml, catalog, "gpt-6.3-astra"), { window: 271_999, compact: 244_799 });
  assert.deepEqual(codexLimits("model_context_window = 300_000\n" + toml, catalog, "big"), { window: 300_000, compact: 945_000 });
  assert.deepEqual(codexLimits("", undefined, "x"), {});
  assert.deepEqual(codexLimits("", "{oops", "big"), {});
});

test("只往小调：窗口不超过上限不加覆盖；超过或不知道时压到上限，压缩在 90%，你设得更低的压缩阈值保留", () => {
  assert.deepEqual(capOverrides({ window: 271_999, compact: 244_799 }, 272_000), [], "现在的模型表已经在 272K 以内");
  assert.deepEqual(capOverrides({ window: 1_050_000, compact: 945_000 }, 272_000), ["model_context_window=272000", "model_auto_compact_token_limit=244800"]);
  assert.deepEqual(capOverrides({}, 272_000), ["model_context_window=272000", "model_auto_compact_token_limit=244800"], "官方登录时模型表不报窗口");
  assert.deepEqual(capOverrides({ window: 1_050_000, compact: 200_000 }, 272_000), ["model_context_window=272000"]);
  assert.deepEqual(capOverrides({ window: 1_050_000 }, 0), [], "0 是不限制");
  assert.deepEqual(capOverrides({ window: 1_050_000 }, undefined), []);
});

test("群设置：默认 272K 只传给 Codex 成员；改了下次叫醒重启会话带上新值；0 不限制；范围外报错", async () => {
  process.env.AIWG_WORKSPACES ??= tmp("awg-cap-ws-");
  const codex = new FakeAdapter("codex", "Codex");
  const other = new FakeAdapter();
  for (const a of [codex, other]) a.scripts.set(a === codex ? "Sol" : "Mia", async (c) => c.say("[不发言]"));
  const draft = (providerId: string, name: string): MemberDraft => ({ providerId, name, model: "fake-1", effort: "low", roleIds: ["implementer"], roleExtra: "", permissionTier: "readonly" });
  const hub = new Hub({ dbPath: join(tmp("awg-cap-db-"), "hub.db"), adapters: [codex, other], modelsFile: join(tmp("awg-cap-m-"), "m.json"), watchModels: false, maxConcurrentPerProvider: 3 });
  await hub.start();
  try {
    const group = await hub.createGroup({ name: "cap", rootDir: join(tmp("awg-cap-proj-"), "proj"), goal: "", dispatchMode: "auto", members: [draft("codex", "Sol"), draft("fake", "Mia")], useGit: false });
    const topicId = (await hub.getSnapshot(group.id)).topics[0]!.id;
    assert.equal((await hub.getSnapshot(group.id)).group.codexContextCap, undefined, "不填按默认");

    await hub.sendMessage(group.id, topicId, "@Sol @Mia 看一下");
    await waitFor(() => codex.log.starts.length === 1 && other.log.starts.length === 1, 5000, "两人都启动");
    assert.equal(codex.log.starts[0]!.contextCap, DEFAULT_CODEX_CONTEXT_CAP);
    assert.equal(other.log.starts[0]!.contextCap, undefined, "别的接入方式不传");

    await assert.rejects(hub.updateGroup(group.id, { codexContextCap: 10 }), /32000|32,000/);
    await hub.updateGroup(group.id, { codexContextCap: 200_000 });
    await new Promise((r) => setTimeout(r, 500)); // 等这轮收尾
    await hub.sendMessage(group.id, topicId, "@Sol @Mia 再看一下");
    await waitFor(() => codex.log.starts.length === 2, 5000, "Sol 换上新上限重启");
    assert.equal(codex.log.starts[1]!.contextCap, 200_000);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(other.log.starts.length, 1, "改 Codex 上限不重启别的成员");

    await hub.updateGroup(group.id, { codexContextCap: 0 });
    assert.equal((await hub.getSnapshot(group.id)).group.codexContextCap, 0);
  } finally {
    await hub.close();
  }
});
