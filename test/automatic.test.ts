import { test } from "node:test";
import assert from "node:assert/strict";
import { directLookup, taskStatus, rankFields } from "../src/hub/automatic.js";
import { specVersion } from "../src/hub/runner.js";
import { planRoute } from "../src/shared/team.js";
import type {
  Group,
  Topic,
  Member,
  MemberRuntime,
  Task,
} from "../src/shared/types.js";
test("自动取值只识别独立的规格问题，不吃掉后续动作或覆盖更正", () => {
  const s = "地点=校门\n日期=周三";
  const ask = (q: string, v = s) => directLookup(q, v, specVersion(v));
  assert.match(ask("规格书里的日期是什么？")!, /周三/);
  assert.match(
    ask("请按当前 SPEC 核对日期、地点。只要原值，用 | 分隔。")!,
    /周三\|校门/,
  );
  for (const q of [
    "@A SPEC 日期",
    "把 SPEC 日期改为周四",
    "SPEC 日期，顺便更新文档",
    "SPEC 日期、时间",
    "SPEC 日期\n继续",
    "SPEC 日期。比较两者",
    "SPEC 日期；重新审核",
    "日期是什么",
  ])
    assert.equal(ask(q), undefined);
  for (const v of [
    s + "\n日期=周五",
    s + "\n日期以新通知为准",
    "~~~\n" + s + "\n~~~",
    s + "\n<!-- old -->",
  ])
    assert.equal(ask("SPEC 日期", v), undefined);
});
test("任务卡进度只读且限定提供的任务", () => {
  const t = { code: "T-2", status: "doing" } as Task;
  assert.match(taskStatus("查一下任务 T-2 的进度？", [t])!, /进行中/);
  assert.match(taskStatus("T-2 状态", [{ ...t, cancelled: true }])!, /取消/);
  for (const q of ["T-1 状态", "T-2 状态，继续", "@A T-2 状态", "T-2 设为完成"])
    assert.equal(taskStatus(q, [t]), undefined);
});
test("本地向量仅为查证请求选取候选资料，修改与重复键不注入", async () => {
  const s = "截止日期=明天\n项目编号=private";
  const result = (q: string, src = s) =>
    rankFields(q, src, specVersion(src), async (texts) =>
      texts.map((t) =>
        /修改|更改/.test(t)
          ? [0, 1, 0]
          : /查询|时间|日期/.test(t)
            ? [1, 0, 0]
            : [0, 0, 1],
      ),
    );
  const r = await result("截止时间？");
  assert.match(r, /明天/);
  assert.doesNotMatch(r, /private/);
  assert.equal(await result("修改时间"), "");
  assert.equal(await result("截止时间？", s + "\n截止日期=下周"), "");
});
test("仅自适应公开话题的同配置只读成员优先复用空闲会话", () => {
  const g = { adaptive: true, hostMemberId: "H" } as Group,
    t = { id: "T" } as Topic;
  const m = (id: string) =>
    ({
      id,
      roleIds: ["advisor"],
      permissionTier: "readonly",
      providerId: "codex",
      model: "m",
    }) as Member;
  const rt = {
    memberId: "B",
    warmTopicId: "T",
    state: "idle",
    queued: 0,
  } as MemberRuntime;
  const pick = (
    diff: Partial<MemberRuntime> = {},
    other: Partial<Member> = {},
    q = "这是什么",
  ) =>
    planRoute(g, t, [m("H"), m("A"), { ...m("B"), ...other }], q, new Set(), [
      { ...rt, ...diff },
    ])?.memberId;
  assert.equal(pick(), "B");
  assert.equal(pick({ warmTopicId: "X" }), "A");
  assert.equal(pick({ queued: 1 }), "A");
  assert.equal(pick({ state: "working" as MemberRuntime["state"] }), "A");
  assert.equal(pick({}, { model: "other" }), "A");
  assert.equal(pick({}, { roleExtra: "独立审核" }), "A");
  assert.equal(pick({}, { permissionTier: "exec" }), "A");
  assert.equal(pick({}, {}, "@A 这是什么"), undefined);
});

import { Hub } from "../src/hub/hub.js";
import { FakeAdapter, waitFor } from "./fake-adapter.js";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
test("Hub 不唤醒取值，点名、重要规则、修改和歧义保留模型，连续请求复用本人成员会话", async () => {
  const dir = mkdtempSync(join(tmpdir(), "crew-auto-"));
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
    const group = await hub.createGroup({
      name: "Fixture",
      rootDir: join(dir, "project"),
      goal: "test",
      dispatchMode: "manual",
      useGit: false,
      hostIndex: 0,
      members: [
        {
          name: "Alice",
          model: "fake-1",
          providerId: "fake",
          roleIds: ["host"],
          roleExtra: "",
          permissionTier: "readonly",
          effort: "low",
          inheritPersonalSetup: false,
        },
      ],
    });
    const topic = (await hub.getSnapshot(group.id)).topics[0]!.id;
    const ask = (s: string) => hub.sendMessage(group.id, topic, s);
    const spec = join(group.rootDir, "SPEC.md");
    writeFileSync(spec, "日期=周五");
    await ask("规格书里的日期是什么？");
    assert.match(
      JSON.stringify(
        hub.store
          .listEvents(group.id, { topicId: topic, kinds: ["system"] })
          .at(-1),
      ),
      /周五/,
    );
    assert.equal(adapter.log.starts.length, 0);
    let i = 0;
    const check = async (s: string) => {
      await ask(s);
      i++;
      await waitFor(
        () => hub.store.listTurnLogs(group.id).length === i,
        10000,
        "expected model turn",
      );
    };
    await check("@Alice 规格书里的日期是什么？");
    await check("规格书里的日期是什么？顺便更新文档");
    writeFileSync(spec, "日期=周一\n日期=周二");
    await check("规格书里的日期是什么？");
    writeFileSync(spec, "日期=周五");
    hub.store.setSetting("importantRules:" + group.id, {
      revision: 1,
      text: "所有回答先核对",
      updatedAt: Date.now(),
    });
    await check("规格书里的日期是什么？");
    assert.equal(adapter.log.starts.length, 1);
    assert.equal(adapter.log.prompts.length, 4);
  } finally {
    await hub.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
