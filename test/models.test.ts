import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentSession, ModelInfo, ProviderAdapter } from "../src/core/types.js";
import { membersOnMissingModels, mergeModels, ModelRegistry, ModelWatcher, type ModelListChange } from "../src/hub/models.js";

const found: ModelInfo[] = [
  { id: "gpt-6.2-astra", label: "Astra", efforts: ["low", "medium", "high", "xhigh"] },
  { id: "gpt-6.2-sol", label: "Sol", efforts: ["low", "medium", "high"] },
];

function fakeAdapter(id: string, models: () => Promise<ModelInfo[]>): ProviderAdapter {
  return {
    id,
    label: id,
    listModels: models,
    createSession: () => ({}) as AgentSession,
  };
}

test("手动模型追加在发现的后面，档位照抄同家", () => {
  const out = mergeModels(found, [{ id: "gpt-6.3-preview" }]);
  assert.deepEqual(
    out.map((m) => [m.id, m.source]),
    [
      ["gpt-6.2-astra", "discovered"],
      ["gpt-6.2-sol", "discovered"],
      ["gpt-6.3-preview", "manual"],
    ],
  );
  assert.deepEqual(out[2]!.efforts, ["low", "medium", "high", "xhigh"]);
  assert.equal(out[2]!.label, "gpt-6.3-preview");
});

test("同 id 时手动字段覆盖，没填的字段保留发现值", () => {
  const out = mergeModels(found, [{ id: "gpt-6.2-sol", label: "Sol（长上下文）", contextWindow: 1_000_000 }]);
  assert.equal(out.length, 2);
  assert.equal(out[1]!.label, "Sol（长上下文）");
  assert.equal(out[1]!.contextWindow, 1_000_000);
  assert.deepEqual(out[1]!.efforts, ["low", "medium", "high"]);
});

test("注册表按家存取，发现失败时仍列出手动模型", async () => {
  const file = join(mkdtempSync(join(tmpdir(), "awg-models-")), "models.json");
  const reg = new ModelRegistry(file);
  await reg.load();
  await reg.add("agy", { id: "gemini-4-flux", label: "Flux" });
  await reg.add("agy", { id: "gemini-4-flux", label: "Flux 2" });
  await reg.add("codex", { id: "gpt-6.3-preview" });

  const again = new ModelRegistry(file);
  await again.load();
  assert.deepEqual(again.manualFor("agy"), [{ id: "gemini-4-flux", label: "Flux 2" }]);

  const offline = await again.list(
    fakeAdapter("agy", async () => {
      throw new Error("agy 没装");
    }),
  );
  assert.equal(offline.discoveryError, "agy 没装");
  assert.deepEqual(
    offline.models.map((m) => [m.id, m.efforts]),
    [["gemini-4-flux", ["low", "medium", "high"]]],
  );

  await again.remove("codex", "gpt-6.3-preview");
  const codex = await again.list(fakeAdapter("codex", async () => found));
  assert.deepEqual(
    codex.models.map((m) => m.id),
    ["gpt-6.2-astra", "gpt-6.2-sol"],
  );
});

test("CLI 上新、下架模型时实时通知，失败时不把列表刷没", async () => {
  const reg = new ModelRegistry(join(mkdtempSync(join(tmpdir(), "awg-models-")), "models.json"));
  await reg.load();
  let live: ModelInfo[] = [...found];
  let fail = false;
  const adapter = fakeAdapter("codex", async () => {
    if (fail) throw new Error("离线");
    return live;
  });
  const changes: ModelListChange[] = [];
  const w = new ModelWatcher([adapter], reg, (c) => changes.push(c));

  await w.refresh();
  assert.equal(changes.length, 1, "第一次刷新总会通知");

  await w.refresh();
  assert.equal(changes.length, 1, "没变化不通知");

  live = [found[0]!, { id: "gpt-6.3-nova", label: "Nova", efforts: ["low", "high"] }];
  await w.refresh();
  assert.deepEqual([changes[1]!.added, changes[1]!.removed], [["gpt-6.3-nova"], ["gpt-6.2-sol"]]);

  fail = true;
  await w.refresh();
  assert.equal(changes[2]!.discoveryError, "离线");
  assert.deepEqual(changes[2]!.removed, []);
  assert.deepEqual(
    w.snapshot().get("codex")!.map((m) => m.id),
    ["gpt-6.2-astra", "gpt-6.3-nova"],
  );

  fail = false;
  await reg.add("codex", { id: "my-finetune" });
  await new Promise((r) => setImmediate(r));
  await w.refresh("codex");
  assert.ok(changes.some((c) => c.added.includes("my-finetune")), "手动加的模型立即出现");

  const stale = membersOnMissingModels(
    [
      { name: "Sol", providerId: "codex", model: "gpt-6.2-sol" },
      { name: "Astra", providerId: "codex", model: "gpt-6.2-astra" },
      { name: "Neon", providerId: "agy", model: "gemini-4-neon" },
    ],
    w.snapshot(),
  );
  assert.deepEqual(stale.map((m) => m.name), ["Sol"]);
});

test("Claude 的别名换成带版本号的 id，default 去掉，已有的不重复", async () => {
  const { versionedModels } = await import("../src/adapters/claude.js");
  const e = ["low"] as const;
  const out = versionedModels([
    { id: "default", label: "Default (recommended)", efforts: [...e] },
    { id: "opus", label: "Opus 5.5", efforts: [...e] },
    { id: "fable", label: "Fable 5.2", efforts: [...e] },
    { id: "sonnet", label: "Claude Sonnet 5.5", efforts: [...e] },
    { id: "claude-opus-5-5", label: "Opus 5.5", efforts: [...e] },
    { id: "claude-haiku-4-5-20251001", label: "Haiku 4.5", efforts: [...e] },
    { id: "mystery", label: "Something", efforts: [...e] },
  ]);
  assert.deepEqual(
    out.map((m) => m.id),
    ["claude-opus-5-5", "claude-fable-5-2", "claude-sonnet-5-5", "claude-haiku-4-5-20251001", "mystery"],
  );
});
