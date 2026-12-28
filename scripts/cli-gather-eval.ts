// Live, metered CLI test. No project files, production database or personal plugins.
import { mkdtempSync, rmSync } from "node:fs";
import { ModelPack } from "../src/main/model-pack.js";
import { homedir, tmpdir } from "node:os";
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
let evidence = false;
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
      evidence = text.includes("MX-3920");
      console.log(
        JSON.stringify({
          provider,
          promptChars: text.length,
          guidance: text.includes("[群匠]"),
          evidence: text.includes("MX-3920"),
        }),
      );
      return sendTurn(text, ...rest);
    };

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
const open = (withModel = false) =>
  new Hub({
    dbPath: join(dir, "hub.db"),
    adapters: [adapter],
    bge: withModel
      ? new ModelPack(join(homedir(), ".ai-workgroup")).runtime
      : undefined,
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
  const seed = (text: string) =>
    hub.store.appendEvent({
      groupId: group.id,
      topicId,
      memberId: null,
      kind: "message",
      payload: { text, mentions: [] },
      hops: 0,
      rootId: null,
    });
  for (const text of [
    "装箱暗号为 MX-7291",
    "收货地点为 ZONE-8",
    "验收口令为 QA-52",
    "更正：装箱暗号改为 MX-3920，之前的作废。",
  ])
    seed(text);
  for (let i = 0; i < 48; i++)
    seed("批次 " + i + " 已归档，纸质登记表放在资料柜。");
  const old = hub.store.latestEventId(group.id);
  await hub.close();
  hub = open(true);
  hub.store.saveMemberState({
    ...hub.store.getMemberState(ownerId),
    lastSeenEventId: old,
    lastSeenByTopic: { [topicId]: old },
  });
  await hub.start();
  await hub.updateGroup(group.id, { localTaskSearch: true });
  const experiment = process.env.AIWG_GATHER ?? "auto";
  const ask =
    (experiment === "batch" || experiment === "natural"
      ? experiment === "batch"
        ? "请分项核对"
        : "请查询历史中的"
      : "查历史：") +
    (experiment === "semantic"
      ? "装箱用的秘密代号、送货地址、验收时的密码"
      : "装箱暗号、收货地点、验收口令") +
    "。按最新更正，只输出三项值，用 | 分隔，不要解释。";
  await hub.sendMessage(
    group.id,
    topicId,
    "@Agent " +
      ask +
      (experiment === "batch"
        ? "请只调用一次 read_context 批量查询三项。"
        : ""),
  );
  await waitFor(
    () => !!error || hub.store.listTurnLogs(group.id).length >= 1,
    150000,
    "CLI result",
  );
  if (error) throw Error(error);
  const vectors = (
    hub.store.db.prepare("select count(*) n from memory_vectors").get() as {
      n: number;
    }
  ).n;
  console.log(JSON.stringify({ vectors }));
  if (experiment === "semantic" && !vectors) process.exitCode = 1;
  const tools = (await hub.getSnapshot(group.id)).features?.tools;
  const replies = hub.store
    .listEvents(group.id, { topicId, kinds: ["message"] })
    .filter((e) => e.memberId === ownerId)
    .map((e) => (e.payload as { text: string }).text.trim());
  const exact = replies.length === 1 && replies[0] === "MX-3920|ZONE-8|QA-52";
  const values =
    replies.length === 1 &&
    replies[0]?.replace(/\s/g, "") === "MX-3920|ZONE-8|QA-52";
  console.log(
    JSON.stringify({
      values,
      format: replies.map((text) =>
        text.replace(/[A-Za-z0-9\u4e00-\u9fff]/gu, "x").slice(0, 60),
      ),
    }),
  );
  const sum = (key: keyof Usage) =>
    calls.reduce((n, u) => n + (u[key] ?? 0), 0);
  const total = sum("inputTokens") + sum("outputTokens");
  const cached = sum("cachedInputTokens");
  console.log(
    JSON.stringify({
      provider,
      experiment,
      tools,
      exact,
      total,
      cached,
      net: total - cached,
    }),
  );
  if (
    !values ||
    !total ||
    cached > total ||
    (["auto", "semantic"].includes(experiment) && !evidence) ||
    (experiment === "control" && evidence) ||
    (experiment === "batch" && tools?.read_context?.calls !== 1)
  )
    process.exitCode = 1;
} finally {
  await hub.close();
  rmSync(dir, { recursive: true, force: true });
}
