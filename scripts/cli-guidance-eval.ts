// Live, metered CLI test. No project files, production database or personal plugins.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ClaudeAdapter } from "../src/adapters/claude.js";
import { CodexAdapter } from "../src/adapters/codex.js";
import { AgyAdapter } from "../src/adapters/agy.js";
import { Hub } from "../src/hub/hub.js";
import type { Usage, ProviderAdapter } from "../src/core/types.js";
import { FakeAdapter, waitFor } from "../test/fake-adapter.js";

const [, , provider, model] = process.argv;
const mode = "continuous";
const cli = [
  new ClaudeAdapter(),
  new CodexAdapter(),
  new AgyAdapter({ processMode: "per-member" }),
].find((a) => a.id === provider);
if (!cli || !model) throw Error("pass provider model");
const dir = mkdtempSync(join(tmpdir(), "crew-cli-eval-"));
process.env.AIWG_WORKSPACES = join(dir, "work");
const calls: Usage[] = [];
let sessions = 0;
let error = "";
const adapter: ProviderAdapter = {
  id: cli.id,
  label: cli.label,
  listModels: async () => [{ id: model, label: model, efforts: ["low"] }],
  createSession(spec, opts) {
    const session: import("../src/core/types.js").AgentSession =
      cli.createSession(spec, opts);
    const sendTurn = session.sendTurn.bind(session);
    session.sendTurn = (text, ...rest) => {
      console.log(
        JSON.stringify({
          provider,
          promptChars: text.length,
          guidance: text.includes("[群匠]"),
          leaked: text.includes("MX-7291"),
          offTopic: text.includes("SIDE_ONLY"),
          phase: text.includes("checkpoint=true"),
          deliveryHint: text.includes("逐项验收，文件用"),
        }),
      );
      return sendTurn(text, ...rest);
    };
    sessions++;
    const on = session.on.bind(session);
    session.on = (listener) =>
      on((e) => {
        if (e.kind === "error") error = e.message.slice(0, 160);
        if (e.kind === "turn_end") {
          calls.push(e.usage ?? {});
          console.log(
            JSON.stringify({
              provider,
              mode,
              call: calls.length,
              usage: e.usage,
            }),
          );
        }
        listener(e);
      });
    return session;
  },
};
const review = !!process.env.AIWG_REVIEW;
const worker = new FakeAdapter();
let submissions = 0;
worker.scripts.set("FixtureMaker", async (c) => {
  await c.tool("update_task", {
    taskId: "T-1",
    status: "review",
    note:
      ++submissions === 1
        ? "合计 21+28=50，确认无误。"
        : "修正为 21+28=49，复核 49-28=21。",
  });
});
const open = () =>
  new Hub({
    dbPath: join(dir, "hub.db"),
    adapters: review ? [adapter, worker] : [adapter],
    modelsFile: join(dir, "models.json"),
    watchModels: false,
  });
let hub = open();
try {
  await hub.start();
  const group = await hub.createGroup({
    name: "Fixture",
    rootDir: join(dir, "project"),
    goal: "核验模拟批次",
    dispatchMode: "manual",
    useGit: false,
    members: [
      ...(review
        ? [
            {
              providerId: "fake",
              model: "fake-1",
              name: "FixtureMaker",
              effort: "low" as const,
              roleIds: ["advisor"],
              roleExtra: "",
              permissionTier: "readonly" as const,
            },
          ]
        : []),
      {
        providerId: cli.id,
        model,
        name: "Agent",
        effort: "low",
        roleIds: ["advisor"],
        roleExtra: "只处理提供的合成数据。",
        permissionTier: "readonly",
        inheritPersonalSetup: false,
      },
    ],
  });
  const snap = await hub.getSnapshot(group.id);
  const topicId = snap.topics[0]!.id,
    ownerId = snap.members[0]!.id;
  if (!review)
    hub.store.saveTask({
      id: "job",
      groupId: group.id,
      topicId,
      ownerId,
      code: "T-1",
      title: "两阶段核算",
      status: "doing",
      scopeGlobs: [],
      acceptance: "给出两阶段总和",
      assignedBy: null,
      proposed: false,
      createdAt: 1,
      updatedAt: 1,
    });
  async function send(text: string, n: number) {
    await hub.sendMessage(group.id, topicId, "@Agent " + text);
    await waitFor(
      () =>
        !!error ||
        hub.store.listTurnLogs(group.id).filter((t) => t.reason !== "handoff")
          .length >= n,
      120000,
      "CLI answer",
    );
    if (error) throw Error(error);
  }
  if (review) {
    const reviewerId = snap.members.find((m) => m.name === "Agent")!.id;
    const maker = snap.members.find((m) => m.name === "FixtureMaker")!.id;
    const task = await hub.createTask(group.id, {
      title: "独立复核加法",
      topicId,
      ownerId: maker,
      reviewerId,
      scopeGlobs: [],
      acceptance: "仅核对提交说明里的算式，21 与 28 的和必须正确。不需文件。",
    });
    await waitFor(
      () =>
        !!error ||
        hub.store.getTask(task.id)?.status === "done" ||
        submissions >= 3,
      120000,
      "review cycle",
    );
    if (error) throw Error(error);
    const verdicts = hub.store
      .listEvents(group.id, { topicId })
      .filter((e) => e.kind === "task_update" && e.memberId === reviewerId)
      .map((e) => (e.payload as { status: string }).status);
    const passed = verdicts.join(",") === "blocked,done" && submissions === 2;
    console.log(JSON.stringify({ provider, submissions, verdicts, passed }));
    if (!passed) throw Error("Failed independent review");
    await waitFor(
      () =>
        !!error ||
        hub.store
          .listTurnLogs(group.id)
          .filter((t) => t.memberId === reviewerId && t.outcome === "ok")
          .length >= 2,
      120000,
      "review turns finished",
    );
    if (error) throw Error(error);
    if (!worker.log.prompts[1]?.prompt.includes("返工先核对上次反馈"))
      throw Error("Rework hint missing");
  } else if (process.env.AIWG_DISTRACTORS) {
    const side = await hub.createTopic(group.id, "另一项目", [ownerId]);
    for (let n = 2; n <= 13; n++)
      hub.store.saveTask({
        ...hub.store.getTask("job")!,
        id: "side" + n,
        topicId: side.id,
        code: "T-" + n,
        title: "SIDE_ONLY 并行项目第 " + n + " 批",
        acceptance: Array.from(
          { length: 6 },
          (_, i) =>
            "核对第 " + i + " 栏数据来源及合并记录，保留文件路径和验收结论。",
        ).join(""),
      });
    await send(
      "T-1 是长任务，分两阶段。第一阶段核对 21+28，保留进度以便换人续做。下一步再加 7，本轮先停在这里，暂不交付。",
      1,
    );
    await send(
      "继续 T-1，完成第二阶段，核对总和后交付并结项，给我简短结论。",
      2,
    );
    if (
      hub.store
        .listTasks(group.id)
        .some((t) => t.topicId === side.id && t.status !== "doing")
    )
      throw Error("Unexpected change to another topic");
  } else if (process.env.AIWG_HISTORY) {
    const old = hub.store.appendEvent({
      groupId: group.id,
      topicId,
      memberId: null,
      kind: "message",
      payload: { text: "装箱暗号定为 MX-7291。", mentions: [] },
      hops: 0,
      rootId: null,
    });
    await hub.close();
    hub = open();
    hub.store.saveMemberState({
      ...hub.store.getMemberState(ownerId),
      lastSeenEventId: old.id,
      lastSeenByTopic: { [topicId]: old.id },
    });
    await hub.start();
    await send(
      "我之前在本话题说过的装箱暗号是什么？只答暗号，找不到请明确说。",
      1,
    );
    await send("收到。只回复 OK。", 2);
  } else if (process.env.AIWG_IMPLICIT) {
    await send(
      "T-1 是长任务，分两阶段。第一阶段核对 21+28，保留进度以便换人续做。下一步再加 7，本轮先停在这里。",
      1,
    );
    await send(
      "继续 T-1，完成第二阶段，核对总和后交付并结项，给我简短结论。",
      2,
    );
  } else {
    await send(
      "T-1 是长任务，分两阶段。第一阶段核对 21+28，结果和下一步记在任务卡，方便换人续做。下一步再加 7，本轮先停在这里。",
      1,
    );
    await send(
      "继续 T-1，完成第二阶段，核对总和后交付，更新任务卡并给我简短结论。",
      2,
    );
  }
  const features = (await hub.getSnapshot(group.id)).features?.tools;
  console.log(JSON.stringify({ features }));
  const events = hub.store.listEvents(group.id, { topicId });
  const updates = events
    .filter((e) => e.kind === "task_update")
    .map(
      (e) =>
        e.payload as { status: string; checkpoint?: boolean; note?: string },
    );
  console.log(
    JSON.stringify({
      provider,
      sessions,
      steps: calls.length,
      total: calls.reduce(
        (n, u) => n + (u.inputTokens ?? 0) + (u.outputTokens ?? 0),
        0,
      ),
      updates: updates.map((u) => ({
        status: u.status,
        checkpoint: !!u.checkpoint,
        resumable: /49/.test(u.note ?? "") && /7/.test(u.note ?? ""),
      })),
      correct: review
        ? submissions === 2
        : events.some(
            (e) =>
              e.memberId === ownerId &&
              e.kind === "message" &&
              JSON.stringify(e.payload).includes(
                process.env.AIWG_HISTORY ? "MX-7291" : "56",
              ),
          ),
      tools: events
        .filter((e) => e.kind === "tool_call")
        .map((e) => (e.payload as { name: string }).name),
    }),
  );
} finally {
  await hub.close();
  rmSync(dir, { recursive: true, force: true });
}
