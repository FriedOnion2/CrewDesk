// Live, metered CLI test. No project files, production database or personal plugins.
import {
  mkdirSync,
  writeFileSync,
  readFileSync,
  mkdtempSync,
  rmSync,
} from "node:fs";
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
      evidence = text.includes("[成果查询]");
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
  const experiment = process.env.AIWG_ASSET_TEST ?? "new";
  const fixture = process.argv[4];
  if (!fixture) throw Error("supply anonymous fixture");
  const paths: string[] = JSON.parse(readFileSync(fixture, "utf8"));
  if (!paths.length || paths.some((p) => !/^d\d+\/f\d+\.txt$/.test(p)))
    throw Error("only anonymous paths");
  const index = new Map<string, string[]>();
  for (const p of paths) {
    const f = p.split("/")[1]!;
    index.set(f, [...(index.get(f) ?? []), p]);
    mkdirSync(join(group.rootDir, p.split("/")[0]!), { recursive: true });
    writeFileSync(join(group.rootDir, p), "fixture");
  }
  const one = [...index].find(([, v]) => v.length === 1)!;
  const two = [...index].find(([, v]) => v.length === 2)!;
  const qs = [one[0], two[0], "f99999999.txt"];
  const expected = one[1][0] + "|2|0";
  writeFileSync(
    join(group.rootDir, "SPEC.md"),
    "项目文件清单（每行一个文件）\n" + paths.join("\n"),
  );
  await hub.sendMessage(
    group.id,
    topicId,
    "@Agent 查成果：" +
      qs.join("、") +
      "。按顺序只输出第一项的完整相对路径、第二项同名文件数、第三项同名文件数，用 | 分隔。缺项计0。若未附查询结果，用 read_spec 按文件名查清单。",
  );
  await waitFor(
    () => !!error || hub.store.listTurnLogs(group.id).length >= 1,
    150000,
  );
  if (error) throw Error(error);
  const tools = (await hub.getSnapshot(group.id)).features?.tools;
  const replies = hub.store
    .listEvents(group.id, { topicId, kinds: ["message"] })
    .filter((e) => e.memberId === ownerId)
    .map((e) => (e.payload as { text: string }).text.trim());
  const exact = replies.length === 1 && replies[0] === expected;
  const values =
    replies.length === 1 && replies[0]?.replace(/\s/g, "") === expected;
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
      evidence,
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
    (experiment === "new" && !evidence) ||
    (experiment === "control" && evidence)
  )
    process.exitCode = 1;
} finally {
  await hub.close();
  rmSync(dir, { recursive: true, force: true });
}
