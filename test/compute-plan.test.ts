import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  readFileSync,
  writeFileSync,
  existsSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Hub } from "../src/hub/hub.js";
import { FakeAdapter, waitFor } from "./fake-adapter.js";
import { orderSteps } from "../src/hub/compute-plan.js";

const a = {
  id: "pack",
  script: "pack.cjs",
  inputs: ["raw.bin"],
  outputs: ["data.gz"],
};
const b = {
  id: "unpack",
  script: "unpack.cjs",
  inputs: ["data.gz"],
  outputs: ["copy.bin"],
};
test("按产物自动编排，拒绝循环、歧义路径和重复输出", () => {
  const other = {
    id: "unused",
    script: "other.cjs",
    inputs: [],
    outputs: ["other.bin"],
  };
  assert.deepEqual(
    orderSteps({ steps: [other, b, a] }, "copy.bin").map((x) => x.id),
    ["pack", "unpack"],
  );
  assert.throws(() => orderSteps({ steps: [other] }, "missing"));
  assert.deepEqual(
    orderSteps({ steps: [b, a] }).map((x) => x.id),
    ["pack", "unpack"],
  );
  for (const steps of [
    [a, { ...b, outputs: ["raw.bin"] }],
    [a, { ...b, outputs: ["data.gz"] }],
    [{ ...a, script: "../x.cjs" }],
    [{ ...a, needs: ["missing"] }],
    [a, { ...b, outputs: ["RAW.bin"] }],
  ]) {
    assert.throws(() => orderSteps({ steps }));
  }
});
test("真实进程：审批、故障续跑、缓存损坏与输入版本变化", async () => {
  const dir = mkdtempSync(join(tmpdir(), "crew-plan-"));
  process.env.AIWG_WORKSPACES = join(dir, "ws");
  let permit = false,
    approved = 0,
    change = false;
  const root = join(dir, "project"),
    file = (s: string) => join(root, s);
  const opts = {
    dbPath: join(dir, "db"),
    modelsFile: join(dir, "m.json"),
    adapters: [new FakeAdapter()],
    watchModels: false,
    confirmBackground: async (details: string) => {
      assert.ok(details.includes("pack.cjs"));
      approved++;
      if (change) writeFileSync(file("pack.cjs"), "throw Error()");
      return permit;
    },
  };
  let h = new Hub(opts);
  try {
    await h.start();
    const g = await h.createGroup({
      name: "test",
      rootDir: root,
      goal: "test",
      dispatchMode: "manual",
      useGit: false,
      hostIndex: 0,
      members: [
        {
          name: "A",
          roleIds: ["host"],
          providerId: "fake",
          model: "fake-1",
          roleExtra: "",
          permissionTier: "workspace",
          effort: "low",
          inheritPersonalSetup: false,
        },
      ],
    });
    const t = (await h.getSnapshot(g.id)).topics[0]!.id;
    const send = () => h.sendMessage(g.id, t, "执行计算计划 plan.json");
    const raw = Buffer.from(Array.from({ length: 65536 }, (_, i) => i % 251));
    const pack =
      "const fs=require('node:fs');fs.writeFileSync('data.gz',require('node:zlib').gzipSync(fs.readFileSync('raw.bin')))";
    const unpack =
      "const fs=require('node:fs');fs.writeFileSync('copy.bin',require('node:zlib').gunzipSync(fs.readFileSync('data.gz')))";
    writeFileSync(file("raw.bin"), raw);
    writeFileSync(file("pack.cjs"), pack);
    writeFileSync(file("unpack.cjs"), "process.exit(9)");
    writeFileSync(file("plan.json"), JSON.stringify({ steps: [b, a] }));
    await Promise.all([send(),send()]);
    assert.equal(approved,1,"simultaneous requests must show a single approval");
    assert.equal((await h.backgroundJobs(g.id)).length, 0);
    opts.adapters[0]!.scripts.set("A", async (c) => {
      await c.tool("schedule_wake", { plan: "plan.json", minutes: 5 });
      c.say("申请完成");
    });
    await h.sendMessage(g.id, t, "@A 申请计算计划");
    await waitFor(
      () => h.store.listTurnLogs(g.id).length > 0,
      8000,
      "member approval",
    );
    assert.equal(approved, 2);
    assert.equal((await h.backgroundJobs(g.id)).length, 0);
    permit = true;
    change = true;
    await send();
    assert.equal((await h.backgroundJobs(g.id)).length, 0);
    change = false;
    writeFileSync(file("pack.cjs"), pack);
    async function run(status = "success", restart = false) {
      const before = (await h.backgroundJobs(g.id))[0]?.id;
      await send();
      const job = (await h.backgroundJobs(g.id))[0]!;
      assert.notEqual(job?.id, before);
      if (restart) {
        await h.close();
        h = new Hub(opts);
        await h.start();
      }
      await waitFor(
        () =>
          !!h.store
            .getSetting<{ id: string; ended: number }[]>("backgroundJobs.v1")
            ?.find((j) => j.id === job.id)?.ended,
        20000,
        "worker",
      );
      const result = (await h.backgroundJobs(g.id))[0]!;
      assert.equal(
        result.status,
        status,
        await h.backgroundLog(g.id, result.id),
      );
      const out = result.note!.slice("计算目录 ".length);
      assert.equal(
        existsSync(join(out, "complete.json")),
        status === "success",
      );
      const progress = JSON.parse(
        readFileSync(join(out, "progress.json"), "utf8"),
      );
      return { out, states: progress.map((x: { status: string }) => x.status) };
    }
    const failed = await run("failed");
    assert.deepEqual(failed.states, ["success", "failed"]);
    writeFileSync(file("unpack.cjs"), unpack);
    const resumed = await run("success", true);
    assert.deepEqual(resumed.states, ["reused", "success"]);
    assert.deepEqual(
      readFileSync(join(resumed.out, "unpack.work", "copy.bin")),
      raw,
    );
    assert.deepEqual((await run()).states, ["reused", "reused"]);
    const last = (await h.backgroundJobs(g.id))[0]!.note!.slice(
      "计算目录 ".length,
    );
    writeFileSync(join(last, "pack.work", "data.gz"), "corrupt");
    assert.deepEqual((await run()).states, ["success", "reused"]);
    raw[0] = 19;
    writeFileSync(file("raw.bin"), raw);
    const changed = await run();
    assert.deepEqual(changed.states, ["success", "success"]);
    assert.deepEqual(
      readFileSync(join(changed.out, "unpack.work", "copy.bin")),
      raw,
    );
    assert.equal(approved, 8);
    assert.ok(!existsSync(file("data.gz")));
  } finally {
    await h.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
