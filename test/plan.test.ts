import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import {
  localSpec,
  planInputs,
  parentOutputs,
  fieldBatch,
} from "../src/hub/plan.js";
import { specVersion } from "../src/hub/runner.js";
import { Hub } from "../src/hub/hub.js";
import { FakeAdapter, waitFor } from "./fake-adapter.js";
import type { Task } from "../src/shared/types.js";
test("local fields are ordered, bounded and fail closed", () => {
  const read = (source: string, command = "/spec 日期、编号") =>
    localSpec(command, source, specVersion(source));
  assert.match(read("编号=Q\r\n日期：昨天")!, /L2,L1\]\n昨天\|Q$/);
  assert.match(read("编号=Q\r\n日期：今天")!, /今天/);
  for (const v of [
    "",
    "日期=Y\n日期=X",
    "日期=\n",
    "日期=K|J",
    "日期=L\u0000",
    "日期=" + "K".repeat(121),
  ])
    assert.equal(read("编号:Z\n" + v), undefined);
  assert.equal(read("日期=Y", "/spec 日期\n日期"), undefined);
  assert.equal(
    read("日期=Y", "/spec " + Array(17).fill("日期").join(",")),
    undefined,
  );
  const s = "X=1",
    h = specVersion(s);
  fieldBatch(s, h, ["X"])![0]!.value = "2";
  assert.equal(fieldBatch(s, h, ["X"])![0]!.value, "1");
});
test("only explicit leading sources are planned", () => {
  const q = "@A 查成果：f.csv\n查历史：验收\n查规格：日期\n比较";
  assert.deepEqual(planInputs(q, "A"), {
    files: "查成果：f.csv",
    history: "查历史：验收",
    spec: "查规格：日期",
  });
  assert.equal(planInputs(q, "B").spec, q);
  assert.equal(
    planInputs("比较\n查成果：f.csv", "A").files,
    "比较\n查成果：f.csv",
  );
});
test("only direct visible completed dependency outputs enter a handoff", () => {
  const t = {
    id: "a",
    code: "T-1",
    groupId: "G",
    topicId: "T",
    status: "done",
    fileChecks: [
      { input: true, path: "private" },
      { input: false, path: "final", size: 1, sha256: "a".repeat(64) },
    ],
  } as Task;
  const child = { ...t, id: "b", dependsOn: ["a"] };
  const block = parentOutputs(child, [t]);
  assert.match(block, /final/);
  assert.doesNotMatch(block, /private/);
  for (const diff of [
    { id: "x" },
    { groupId: "x" },
    { topicId: "x" },
    { cancelled: true },
    { proposed: true },
    { status: "doing" as const },
  ])
    assert.equal(parentOutputs(child, [{ ...t, ...diff }]), "");
});
test("real Hub local path does not wake members, joint preflight and MCP see current versions", async () => {
  const dir = mkdtempSync(join(tmpdir(), "crew-plan-"));
  process.env.AIWG_WORKSPACES = join(dir, "work");
  const adapter = new FakeAdapter();
  const hub = new Hub({
    dbPath: join(dir, "hub.db"),
    modelsFile: join(dir, "models.json"),
    watchModels: false,
    adapters: [adapter],
  });
  try {
    await hub.start();
    const g = await hub.createGroup({
      name: "test",
      rootDir: join(dir, "project"),
      goal: "test",
      dispatchMode: "manual",
      useGit: false,
      members: [
        {
          effort: "low",
          roleExtra: "",
          providerId: "fake",
          model: "fake-1",
          name: "Blue",
          roleIds: ["advisor"],
          permissionTier: "readonly",
          inheritPersonalSetup: false,
        },
      ],
    });
    const topic = (await hub.getSnapshot(g.id)).topics[0]!.id;
    const send = (s: string) => hub.sendMessage(g.id, topic, s);
    const file = join(g.rootDir, "SPEC.md");
    writeFileSync(file, "日期=昨天");
    await send("/spec 日期");
    await send("/查规格 日期、编号");
    assert.equal(adapter.log.prompts.length, 0);
    const messages = hub.store
      .listEvents(g.id, { topicId: topic, kinds: ["system"] })
      .map((e) => JSON.stringify(e.payload));
    assert.match(messages.at(-2)!, /昨天/);
    assert.match(messages.at(-1)!, /warn/);
    writeFileSync(file, "日期=今天");
    writeFileSync(join(g.rootDir, "a.csv"), "col\n1");
    let prompt = "",
      reply = "";
    adapter.scripts.set("Blue", async (c) => {
      prompt = c.prompt;
      reply = await c.tool("read_spec", { fields: ["日期"] });
      c.say("ok");
    });
    await send("@Blue 查成果：a.csv\n查规格：日期\n核对");
    await waitFor(() => !!reply, 10000, "query");
    assert.match(prompt, /规格原文/);
    assert.match(prompt, /成果查询/);
    assert.equal(JSON.parse(reply).rows[0].value, "今天");
  } finally {
    await hub.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
