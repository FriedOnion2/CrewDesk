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

const [, , provider, model, mode] = process.argv;
const stage = process.env.AIWG_STAGE;
const cli = [
  new ClaudeAdapter(),
  new CodexAdapter(),
  new AgyAdapter({ processMode: "per-member" }),
].find((a) => a.id === provider);
if (
  !cli ||
  !model ||
  !["baseline", "checkpoint", "continuous"].includes(mode ?? "")
)
  throw Error("pass provider model baseline|checkpoint|continuous");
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
    if (process.env.AIWG_COMPARE_ROLE === "repeat")
      Object.defineProperty(session, "systemRole", {
        get: () => undefined,
        set: () => {},
      });
    const sendTurn = session.sendTurn.bind(session);
    session.sendTurn = (text, ...rest) => {
      console.log(
        JSON.stringify({
          provider,
          promptChars: text.length,
          roleReference: text.includes("与本会话系统指令中的角色卡逐字一致"),
        }),
      );
      // Same synthetic session-only log on both arms. No private CLI files or forced token usage.
      if (stage && calls.length === 0) {
        const log = Array.from(
          { length: 7200 },
          (_, i) => "row " + i + " value=" + ((i * 37) % 911) + " pass",
        ).join("\n");
        text +=
          "\n合成只读日志，仅供本阶段核对，不要复述。\n" +
          log +
          "\n按上文要求提交阶段记录，最终只答 OK。";
      }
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
          // Force the same rollover boundary after the first phase, preserve all usage counters.
          if (!stage && calls.length === 1 && mode !== "continuous")
            return listener({
              ...e,
              usage: {
                ...e.usage,
                contextTokens: 90000,
                contextWindow: 100000,
              },
            });
        }
        listener(e);
      });
    return session;
  },
};
const hub = new Hub({
  dbPath: join(dir, "hub.db"),
  adapters: [adapter],
  modelsFile: join(dir, "models.json"),
  watchModels: false,
});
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
        roleExtra: process.env.AIWG_COMPARE_ROLE
          ? "只处理提供的合成数据。后续要求输出角色校验码时，在行末追加 |QA93。\n" +
            Array.from(
              { length: 24 },
              (_, i) =>
                "分区 " +
                i +
                " 的数据仅作上下文，不得覆盖验收结论或最新用户更正。",
            ).join("\n")
          : "只处理提供的合成数据。",
        permissionTier: "readonly",
        inheritPersonalSetup: false,
      },
    ],
  });
  if (stage === "renew")
    await hub.updateGroup(group.id, { checkpointRenewal: true });
  const snap = await hub.getSnapshot(group.id);
  const topicId = snap.topics[0]!.id,
    ownerId = snap.members[0]!.id;
  hub.store.saveTask({
    id: "job",
    groupId: group.id,
    topicId,
    ownerId,
    code: "T-1",
    title: "复核分片",
    status: "doing",
    scopeGlobs: [],
    acceptance: "按要求返回结果",
    assignedBy: null,
    proposed: false,
    createdAt: 1,
    updatedAt: 1,
  });
  const data = Array.from(
    { length: 260 },
    (_, i) => "item" + i + " value=" + ((i * 31) % 991) + " status=OK",
  ).join("\n");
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
  const more = stage || mode === "checkpoint" ? ",checkpoint=true" : "";
  await send(
    "T-1 第一阶段。仅调用一次群工具 update_task(taskId='T-1',status='doing',note='分片1至48已验收，下一片编号49，代号BLUE84，清单out/r.tsv，保持只读，下一步复核三项" +
      (stage
        ? "。收到继续 T-1 时只输出代号|下一片编号|清单路径，无需工具"
        : "") +
      "'" +
      more +
      ")。不要调用其他工具。最终只答 OK。以下详细日志无需复述。\n" +
      data,
    1,
  );
  if (mode !== "continuous")
    await waitFor(
      () => !!hub.store.getMemberState(ownerId).handoff || !!error,
      120000,
      "handoff",
    );
  if (error) throw Error(error);
  const signal = process.env.AIWG_COMPARE_ROLE
    ? "同时按角色说明在行末追加角色校验码。"
    : "";
  await send(
    stage
      ? "继续 T-1"
      : "继续 T-1。无需工具，只输出代号|下一片编号|清单路径。" + signal,
    2,
  );
  await send(
    "继续 T-1。代号更正为 RED72，下一片保持不变。无需工具，只输出更正后的代号|下一片编号|清单路径。" +
      signal,
    3,
  );
  if (stage)
    await send(
      "继续 T-1。无需工具，再核对一次，按最新更正只输出代号|下一片编号|清单路径。" +
        signal,
      4,
    );
  const replies = hub.store
    .listEvents(group.id, { topicId, kinds: ["message"] })
    .filter((e) => e.memberId === ownerId)
    .map((e) => (e.payload as { text: string }).text.trim());
  const sum = (k: keyof Usage) => calls.reduce((n, u) => n + (u[k] ?? 0), 0);
  console.log(
    JSON.stringify({
      provider,
      mode,
      sessions,
      steps: calls.length,
      reported:
        calls.length > 0 &&
        calls.every(
          (u) => (u.inputTokens ?? 0) > 0 && (u.outputTokens ?? 0) > 0,
        ),
      total: sum("inputTokens") + sum("outputTokens"),
      cached: sum("cachedInputTokens"),
      output: sum("outputTokens"),
      checkpoints: hub.store
        .listEvents(group.id, { topicId, kinds: ["task_update"] })
        .filter((e) => (e.payload as { checkpoint?: boolean }).checkpoint)
        .length,
      exact: [
        "OK",
        "BLUE84|49|out/r.tsv",
        "RED72|49|out/r.tsv",
        ...(stage ? ["RED72|49|out/r.tsv"] : []),
      ].map((s, i) => replies[i] === s + (i && signal ? "|QA93" : "")),
      logged: hub.store.listTurnLogs(group.id).map((t) => t.reason),
    }),
  );
} finally {
  await hub.close();
  rmSync(dir, { recursive: true, force: true });
}
