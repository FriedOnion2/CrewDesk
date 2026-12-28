// Live, metered CLI test. No project files, production database or personal plugins.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ClaudeAdapter } from "../src/adapters/claude.js";
import { CodexAdapter } from "../src/adapters/codex.js";
import { AgyAdapter } from "../src/adapters/agy.js";
import { Hub } from "../src/hub/hub.js";
import type { Usage, ProviderAdapter } from "../src/core/types.js";
import { waitFor } from "../test/fake-adapter.js";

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
const open = () =>
  new Hub({
    dbPath: join(dir, "hub.db"),
    adapters: [adapter],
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
  if (process.env.AIWG_HISTORY) {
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
      correct: events.some(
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
