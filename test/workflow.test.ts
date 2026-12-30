import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TableEngine } from "../src/hub/table.js";
import { Workflows, compileWorkflow } from "../src/hub/workflow.js";
import { Hub } from "../src/hub/hub.js";
import { FakeAdapter, waitFor } from "./fake-adapter.js";

test("文档版本、重复行和并发复用按群隔离", async () => {
  const root = mkdtempSync(join(tmpdir(), "flow-"));
  try {
    const w = new Workflows(new TableEngine());
    writeFileSync(join(root, "a.md"), "T-1 T-1\r\nx\r\nx\r\nT-3");
    writeFileSync(join(root, "b.md"), "x\nT-1 T-1\nT-2\n");
    const plan = compileWorkflow(
      "执行流程：对比文档 a.md 和 b.md；对比任务引用 a.md 和 b.md；整理任务引用 a.md",
    )!;
    const run = (scope = "g") => w.run(scope, root, plan);
    const [a, b] = await Promise.all([run(), run()]);
    assert.equal(a.json, b.json);
    for(const [id,label] of [[1,"共有"],[2,"新增"],[3,"消失"],[4,"无"]])assert.ok((await w.reference("g",root,"对比任务引用 a.md 和 b.md，查 T-"+id+"，请回答"))?.includes("分类为"+label));
    assert.equal(w.reads, 2);
    const { results: r, sources } = JSON.parse(a.json);
    assert.deepEqual(r[0].removedLines, [3, 4]);
    assert.deepEqual(r[0].addedLines, [3]);
    assert.deepEqual(r[0].shifted, [
      [2, 1],
      [1, 2],
    ]);
    assert.deepEqual(r[1].common, [1]);
    assert.deepEqual(r[1].added, [2]);
    assert.deepEqual(r[1].removed, [3]);
    assert.deepEqual(sources["a.md"].refs[0].lines, [1]);
    await run("g2");
    assert.equal(w.reads, 4);
    writeFileSync(join(root, "b.md"), "x\nT-1 T-1\nT-4\n");
    assert.deepEqual(JSON.parse((await run()).json).results[1].added, [4]);
    assert.equal(w.reads, 5);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
test("拒绝含外部命令、隐含步骤或过长的计划", () => {
  for (const s of [
    "执行流程：运行 node x.js",
    "整理任务引用 ../a.md",
    "执行流程：整理任务引用 a.md；删除 b.md",
    "执行流程：" + Array(9).fill("整理任务引用 a.md").join("；"),
    "执行流程：整理任务引用 a.md\n处理",
  ]) {
    assert.equal(compileWorkflow(s), undefined);
  }
});
test("多步流程生成两份附件，失败保留上一次成功计划，重跑只重算变化的输入", async () => {
  const dir = mkdtempSync(join(tmpdir(), "crew-calc-"));
  process.env.AIWG_WORKSPACES = join(dir, "work");
  const a = new FakeAdapter(),
    h = new Hub({
      dbPath: join(dir, "h.db"),
      modelsFile: join(dir, "m.json"),
      watchModels: false,
      adapters: [a],
    });
  try {
    await h.start();
    const g = await h.createGroup({
      name: "test",
      rootDir: join(dir, "project"),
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
          permissionTier: "readonly",
          effort: "low",
          inheritPersonalSetup: false,
        },
      ],
    });
    const topicId = (await h.getSnapshot(g.id)).topics[0]!.id;
    const send = async (q: string) => {
      const ev = await h.sendMessage(g.id, topicId, q);
      const reply = h.store
        .listEvents(g.id, { topicId, kinds: ["system"] })
        .at(-1)!;
      assert.ok(reply.id > ev.id);
      return (reply.payload as { attachments?: { path: string }[] })
        .attachments;
    };
    const replay = "重跑上次流程";
    assert.equal(await send(replay), undefined);
    writeFileSync(join(g.rootDir, "a.md"), "T-3");
    writeFileSync(join(g.rootDir, "x.csv"), "v\n1\n2");
    const files = await send(
      "执行流程：整理任务引用 a.md；统计 x.csv 的 v 总和",
    );
    assert.equal(files?.length, 2);
    const read = (p: string) =>
      JSON.parse(readFileSync(p, "utf8")).results[1].values[0][0];
    assert.equal(read(files![0]!.path), "3");
    assert.equal(
      await send("执行流程：整理任务引用 a.md；整理任务引用 bad.md"),
      undefined,
    );
    writeFileSync(join(g.rootDir, "x.csv"), "v\n1\n3");
    assert.equal(read((await send(replay))![0]!.path), "4");
    assert.equal(h.workflows.reads, 1);
    assert.equal(a.log.starts.length, 0);
    const query="对比任务引用 a.md 和 a.md，查 T-3";
    await send(query);
    a.scripts.set("A",async c=>{assert.ok(c.prompt.includes("引用分类为共有"));c.say("无")});
    await h.sendMessage(g.id,topicId,"@A "+query+"，只答分类。");
    await waitFor(()=>h.store.listTurnLogs(g.id).length>0,6000,"result");
    assert.ok(h.store.listEvents(g.id,{topicId,kinds:["system"]}).some(e=>(e.payload as {text:string}).text.includes("成员回答与本轮文件快照不一致")));
  } finally {
    await h.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
