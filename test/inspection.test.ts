import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { checkFiles } from "../src/hub/assets.js";
import {
  inspectProject,
  auditIntent,
  findings,
  recommendation,
} from "../src/hub/inspect.js";
import { Hub } from "../src/hub/hub.js";
import { FakeAdapter, waitFor } from "./fake-adapter.js";

test("bulk checks keep order, reject truncated archives and ignore unsafe entries", async () => {
  const dir = mkdtempSync(join(tmpdir(), "crew-files-"));
  try {
    writeFileSync(join(dir, "a.xlsx"), Buffer.from([80, 75, 3, 4, 1]));
    writeFileSync(join(dir, ".env"), "secret");
    writeFileSync(join(dir, "b.csv"), "");
    await assert.rejects(
      checkFiles(dir, "@output b.csv\n@output a.xlsx"),
      /b.csv.*空文件\na.xlsx.*中央目录/,
    );
    const report = await inspectProject(dir);
    assert.equal(report.rows.length, 2);
    assert.ok(report.rows.every((r) => !!r.error));
    await assert.rejects(
      inspectProject(dir, () => false),
      /取消/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test("strict file intent, grounded local advice", () => {
  for (const s of [
    "@A 检查项目文件完整性",
    "检查项目文件完整性并改正",
    "复查 T-1 的交付文件并提交",
    "删除文件",
    "检查项目文件完整性\n发布",
  ])
    assert.equal(auditIntent(s), undefined);
  assert.equal(auditIntent("检查项目文件完整性")?.project, true);
  const f = findings(2, ["ENOENT"]);
  assert.equal(recommendation({ next: "review", input: 1, output: 2 }, f), "");
  assert.match(
    recommendation({ next: "restore", input: 1, output: 2 }, f),
    /补齐/,
  );
});
test("queued mutation goes to owner before review, then independent acceptance", async () => {
  const dir = mkdtempSync(join(tmpdir(), "crew-review-"));
  process.env.AIWG_WORKSPACES = join(dir, "work");
  const adapter = new FakeAdapter();
  let jobs = 0,
    reviews = 0;
  const h = new Hub({
    dbPath: join(dir, "hub.db"),
    modelsFile: join(dir, "models.json"),
    watchModels: false,
    adapters: [adapter],
  });
  try {
    await h.start();
    const g = await h.createGroup({
      name: "review",
      rootDir: join(dir, "project"),
      goal: "test",
      dispatchMode: "auto",
      useGit: false,
      members: ["Maker", "Check"].map((name, i) => ({
        name,
        model: "fake-1",
        providerId: "fake",
        roleIds: [i ? "reviewer" : "advisor"],
        roleExtra: "",
        permissionTier: "readonly",
        effort: "low",
        inheritPersonalSetup: false,
      })),
    });
    const snap = await h.getSnapshot(g.id),
      topicId = snap.topics[0]!.id,
      ownerId = snap.members[0]!.id,
      reviewerId = snap.members[1]!.id;
    const file = join(g.rootDir, "out.csv");
    writeFileSync(file, "a\n1");
    adapter.scripts.set("Maker", async (c) => {
      jobs++;
      if (jobs === 2) writeFileSync(file, "a\n3");
      await c.tool("update_task", {
        taskId: "T-1",
        status: "done",
        note: "ready",
      });
    });
    adapter.scripts.set("Check", async (c) => {
      reviews++;
      await c.tool("update_task", {
        taskId: "T-1",
        status: "done",
        note: "checked",
      });
    });
    await h.pauseMember(reviewerId, true);
    const t = await h.createTask(g.id, {
      topicId,
      title: "deliver",
      ownerId,
      reviewerId,
      acceptance: "@output out.csv",
      scopeGlobs: [],
    });
    await waitFor(
      () => h.store.getTask(t.id)?.status === "review",
      8000,
      "submitted",
    );
    writeFileSync(file, "a\n2");
    await h.pauseMember(reviewerId, false);
    await waitFor(
      () => h.store.getTask(t.id)?.status === "done",
      10000,
      "accepted",
    );
    assert.equal(jobs, 2);
    assert.equal(reviews, 1);
    assert.equal(h.store.getTask(t.id)?.reviewRounds, 1);
    writeFileSync(file, "a\n4");
    await h.sendMessage(g.id, topicId, "复查 T-1 的交付文件");
    const last = h.store
      .listEvents(g.id, { topicId, kinds: ["system"] })
      .at(-1)!;
    assert.match(JSON.stringify(last.payload), /文件版本已改变/);
    assert.equal(h.store.getTask(t.id)?.status, "done");
  } finally {
    await h.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
