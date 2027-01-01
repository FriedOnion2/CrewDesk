import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  writeFileSync,
  readFileSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TableEngine, tablePlan, tableCSV } from "../src/hub/table.js";
import { ReadLoop } from "../src/hub/loop.js";
import { Hub } from "../src/hub/hub.js";
import { FakeAdapter, waitFor } from "./fake-adapter.js";

test("并发聚合只读一次，更正、换群、改筛选分别核对", async () => {
  const dir = mkdtempSync(join(tmpdir(), "crew-csv-"));
  try {
    const e = new TableEngine(),
      file = join(dir, "data.csv");
    writeFileSync(
      file,
      '\uFEFFteam,value,x\r\n"A,1",0.1,"x\ny"\r\nB,0.2,foo\r\n',
    );
    const go = (q: string) => e.run("a", dir, tablePlan(q)!);
    const [s, g] = await Promise.all([
      go("统计 data.csv 的 value 总和"),
      go("汇总 data.csv，按 team 分组，统计 value，导出CSV"),
    ]);
    assert.equal(e.reads, 1);
    assert.equal(s.values[0]![0], "0.3");
    assert.equal(g.values[0]![0], "A,1");
    assert.equal(
      (await go("统计 data.csv 的 value 总和，条件 team=B")).values[0]![0],
      "0.2",
    );
    assert.equal(e.reads, 1);
    writeFileSync(
      file,
      '\uFEFFteam,value,x\r\n"A,1",0.1,"x\ny"\r\nB,0.4,foo\r\n',
    );
    const r = await go("统计 data.csv 的 value 平均值");
    assert.equal(r.values[0]![0], "0.25");
    assert.notEqual(r.version, g.version);
    assert.equal(e.reads, 2);
    await e.run("b", dir, tablePlan("统计 data.csv 的 value 最大值")!);
    assert.equal(e.reads, 3);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test("拒绝隐式命令、路径越界、重复列名、缺失值和不完整表格", async () => {
  for (const q of [
    "统计 ../a.csv 的 x 总和",
    "统计 .env/a.csv 的 x 总和",
    "统计 a.csv 的 x 总和并上传",
    "统计 a.csv 的 x 总和\n删除",
    "@A 统计 a.csv 的 x 总和",
  ])
    assert.equal(tablePlan(q), undefined);
  const dir = mkdtempSync(join(tmpdir(), "crew-table-"));
  try {
    const e = new TableEngine(),
      file = join(dir, "a.csv"),
      p = tablePlan("统计 a.csv 的 x 总和")!;
    for (const text of [
      "x,x\n1,2",
      "x,y\n,2",
      "x,y\n1",
      "x\nInfinity",
      "x\n2x",
    ]) {
      writeFileSync(file, text);
      await assert.rejects(e.run("x", dir, p));
    }
    symlinkSync(dir, join(dir, "loop"), "junction");
    await assert.rejects(e.run("x", dir, { ...p, path: "loop/a.csv" }), /链接/);
    writeFileSync(join(dir, "a.tsv"), "k\tx\n=1+1\t-1.25");
    const r = await e.run("x", dir, tablePlan("统计 a.tsv 按 k 分组 x 统计")!);
    assert.ok(tableCSV(r).includes("'=1+1"));
    assert.ok(tableCSV(r).includes('"-1.25"'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test("相同失败和脚本重复写入仅提示一次，不推断不同参数", () => {
  const l = new ReadLoop();
  assert.equal(
    l.executionHint("shell", { command: "a" }, false, "failed"),
    undefined,
  );
  assert.equal(
    l.executionHint("shell", { command: "b" }, false, "failed"),
    undefined,
  );
  assert.ok(l.executionHint("shell", { command: "a" }, false, "failed"));
  assert.equal(
    l.executionHint("shell", { command: "a" }, false, "failed"),
    undefined,
  );
  const x = new ReadLoop();
  for (const content of ["a", "b"])
    assert.equal(
      x.executionHint("Write", { file_path: "run.py", content }, true, ""),
      undefined,
    );
  assert.ok(
    x.executionHint("Write", { file_path: "run.py", content: "b" }, true, ""),
  );
});
test("真实 Hub 生成独立附件，点名时预取与 MCP 复算一致，输入保留", async () => {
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
    const file = join(g.rootDir, "data.csv"),
      raw = "team,value\na,1\na,2";
    writeFileSync(file, raw);
    const q = "汇总 data.csv，按 team 分组，统计 value";
    await h.sendMessage(g.id, topicId, q + "，导出CSV");
    const last = h.store
      .listEvents(g.id, { topicId, kinds: ["system"] })
      .at(-1)!;
    const path = (last.payload as { attachments: { path: string }[] })
      .attachments[0]!.path;
    assert.match(readFileSync(path, "utf8"), /"a","2","3","1.5"/);
    assert.equal(a.log.starts.length, 0);
    writeFileSync(join(g.rootDir,"d.tsv"),"logFC\tFDR\tdirection\n1\t0.01\tNS");
    const audit="核对火山图 d.tsv |log2FC|>1 padj<0.05";
    await h.sendMessage(g.id,topicId,audit);
    const local=h.store.listEvents(g.id,{topicId,kinds:["system"]}).at(-1)!;
    assert.match(JSON.stringify(local.payload),/direction不符/);
    await h.sendMessage(g.id,topicId,audit.replace("d.tsv","missing.tsv"));
    assert.equal(a.log.starts.length,0);
    let ok = false;
    a.scripts.set("A", async (c) => {
      const r = JSON.parse(await c.tool("read_context", { table: q }));
      ok = c.prompt.includes(JSON.stringify(r.table));
      c.say("ok");
    });
    await h.sendMessage(g.id, topicId, "@A " + q + "。请解释。");
    await waitFor(() => h.store.listTurnLogs(g.id).length > 0, 8000, "result");
    assert.ok(ok);
    assert.equal(h.tables.reads, 2);
    assert.equal(readFileSync(file, "utf8"), raw);
  } finally {
    await h.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
