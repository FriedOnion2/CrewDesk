// Live, metered CLI test. No project files, production database or personal plugins.
import { writeFileSync, readFileSync, mkdtempSync, rmSync } from "node:fs";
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
      evidence = text.includes("[规格原文]");
      console.log(
        JSON.stringify({
          provider,
          promptChars: text.length,
          guidance: text.includes("[群匠]"),
          evidence,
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
    members: ["North", "South"].map((name) => ({
      providerId: cli.id,
      model,
      name,
      effort: "low",
      roleIds: ["advisor"],
      roleExtra: "只处理提供的合成数据。",
      permissionTier: "readonly",
      inheritPersonalSetup: false,
    })),
  });
  const snap = await hub.getSnapshot(group.id);
  const topicId = snap.topics[0]!.id,
    participants = snap.members;
  const experiment = process.env.AIWG_LOOP_TEST ?? "new";
  const fixture = process.argv[4];
  if (!fixture) throw Error("supply anonymous fixture");
  const paths: string[] = JSON.parse(readFileSync(fixture, "utf8"));
  if (!paths.length || paths.some((p) => !/^d\d+\/f\d+\.txt$/.test(p)))
    throw Error("only anonymous paths");
  const suffix = paths.join("").length;
  const field = ["包件编号", "货架区号", "封签代码", "复核标签"];
  const batches = [
    [0, 1],
    [0, 1],
    [2, 3],
    [0, 1],
    [2, 3],
    [0, 3],
    [1, 2],
    [0, 1, 2, 3],
  ];
  const checks: boolean[] = [];
  const strict: boolean[] = [];
  let prepared = 0;
  const values = field.map((_, i) => "K" + (suffix + i * 931));
  for (const [i, keys] of batches.entries()) {
    if (i === 3) values[0] = "B" + (suffix + 213);
    if (i === 5) values[3] = "T" + (suffix + 731);
    if ([0, 3, 5].includes(i)) {
      const records = paths.map(
        (p, n) => "记录 " + n + " " + p + " 归档批次 " + n * 37 + " 已复核。",
      );
      for (const [j, k] of field.entries())
        records.splice(4 + j * 23, 0, k + " = " + values[j]);
      writeFileSync(join(group.rootDir, "SPEC.md"), records.join("\n"));
    }
    const m = participants[i % 2]!;
    const ask =
      "@" +
      m.name +
      " 请按当前 SPEC 核对" +
      keys.map((j) => field[j]).join("、") +
      "。按顺序只输出值，用 | 分隔。以当前文件为准，有更正就覆盖旧值。";
    await hub.sendMessage(group.id, topicId, ask);
    await waitFor(
      () => !!error || hub.store.listTurnLogs(group.id).length >= i + 1,
      150000,
      "CLI turn",
    );
    if (error) throw Error(error);
    if (evidence) prepared++;
    const reply = hub.store
      .listEvents(group.id, { topicId, kinds: ["message"] })
      .filter((e) => e.memberId === m.id)
      .at(-1);
    const text =
      (reply?.payload as { text: string } | undefined)?.text?.trim() ?? "";
    const expected = keys.map((j) => values[j]).join("|");
    strict.push(text === expected);
    checks.push(text.replace(/\s/g, "") === expected);
    console.log(JSON.stringify({ stage: i, ok: checks[i], strict: strict[i] }));
  }
  const tools = (await hub.getSnapshot(group.id)).features?.tools;
  const sum = (key: keyof Usage) =>
    calls.reduce((n, u) => n + (u[key] ?? 0), 0);
  const total = sum("inputTokens") + sum("outputTokens");
  const cached = sum("cachedInputTokens");
  console.log(
    JSON.stringify({
      provider,
      experiment,
      tools,
      prepared,
      checks,
      strict,
      total,
      cached,
      net: total - cached,
      turns: calls.length,
    }),
  );
  if (
    !checks.every(Boolean) ||
    !total ||
    cached > total ||
    calls.length !== 8 ||
    (experiment === "new" && prepared !== 8)
  )
    process.exitCode = 1;
} finally {
  await hub.close();
  rmSync(dir, { recursive: true, force: true });
}
