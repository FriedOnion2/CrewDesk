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
      evidence = text.includes("引用分类为");
      if(process.env.CREW_REFERENCE==="1")console.log(text.match(/引用分类为(消失|共有|无|新增)/)?.[0]??"missing");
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

const old = process.env.CREW_BASE === "1";
const [a, b] = JSON.parse(readFileSync(process.argv[4]!, "utf8")) as number[][];
if (
  !a ||
  !b ||
  [a, b].some(
    (v) =>
      v.length > 60 ||
      !v.every((x) => Number.isInteger(x) && x >= 1 && x <= 20),
  )
)
  throw Error("anonymous labels only");
const results: boolean[] = [];
try {
  await hub.start();
  const g = await hub.createGroup({
    name: "Review",
    rootDir: join(dir, "project"),
    goal: "任务编号变更追踪",
    dispatchMode: "manual",
    useGit: false,
    hostIndex: 0,
    members: ["North", "South"].map((name, i) => ({
      providerId: cli.id,
      model,
      name,
      effort: "low",
      roleIds: [i ? "advisor" : "host"],
      roleExtra: "只处理题内数字，不使用工具，不解释。",
      permissionTier: "readonly",
      inheritPersonalSetup: false,
    })),
  });
  const topicId = (await hub.getSnapshot(g.id)).topics[0]!.id;
  async function ask(q: string) {
    const n = calls.length,
      s = await hub.sendMessage(g.id, topicId, q);
    await waitFor(
      () => !!error || hub.store.listTurnLogs(g.id).length > n,
      150000,
      "CLI",
    );
    if (error) throw Error(error);
    const ev = hub.store
      .listEvents(g.id, { topicId, kinds: ["message"] })
      .filter((e) => e.memberId && e.id > s.id)
      .at(-1);
    return (ev?.payload as { text: string })?.text.trim() ?? "";
  }
  for (const [i, y] of [
    b,
    [...b, 21, 21],
    [...b.filter((x) => x !== b[0]), 22],
    b,
  ].entries()) {
    const show = (xs: number[]) => xs.map((x) => "T-" + x).join(" ");
    const fmt = (xs: number[]) =>
      [...new Set(xs)].sort((a, b) => a - b).join(",") || "-";
    const expected = [
      y.filter((x) => !a.includes(x)),
      a.filter((x) => !y.includes(x)),
      a.filter((x) => y.includes(x)),
    ]
      .map(fmt)
      .join("|");
    let reply = "";
    if (old)
      reply = await ask(
        "@North 第" +
          i +
          "轮，旧文 " +
          show(a) +
          "，新文 " +
          show(y) +
          "。只输出新增|消失|共有，各填去重升序数字，英文逗号分隔，不含T-，空集用-。",
      );
    else {
      writeFileSync(join(g.rootDir, "old.md"), show(a));
      writeFileSync(join(g.rootDir, "new.md"), show(y));
      const sent = await hub.sendMessage(
        g.id,
        topicId,
        i ? "重跑上次流程" : "对比任务引用 old.md 和 new.md",
      );
      const e = hub.store
        .listEvents(g.id, { topicId, kinds: ["system"] })
        .at(-1);
      if (!e || e.id <= sent.id) throw Error("no workflow");
      const path = (e.payload as { attachments: { path: string }[] })
        .attachments[0]!.path;
      const out = JSON.parse(readFileSync(path, "utf8")).results[0];
      reply = [out.added, out.removed, out.common]
        .map((xs: number[]) => xs.join(",") || "-")
        .join("|");
    }
    const id = i % 2 ? 21 : a[0]!;
    const answer = await ask(
      !old && process.env.CREW_REFERENCE === "1"
        ? "@South 对比任务引用 old.md 和 new.md，查 T-" +
            id +
            "，只答新增、消失、共有或无。"
        : "@South 第" +
            i +
            "轮，新增|消失|共有分别为 " +
            reply +
            " 。编号" +
            id +
            "属于哪一类？只答新增、消失、共有或无。",
    );
    const want =
      ["新增", "消失", "共有"][
        expected
          .split("|")
          .findIndex((xs) => xs.split(",").includes(String(id)))
      ] ?? "无";
    results.push(reply === expected, answer === want);
    console.log(JSON.stringify({ i, reply, expected, answer, want }));
  }
  const sum = (k: keyof Usage) => calls.reduce((n, c) => n + (c[k] ?? 0), 0);
  const total = sum("inputTokens") + sum("outputTokens"),
    net = total - sum("cachedInputTokens");
  console.log(
    JSON.stringify({
      old,
      provider,
      total,
      net,
      turns: calls.length,
      correct: results.filter(Boolean).length,
      tools: hub.store.listEvents(g.id, { topicId, kinds: ["tool_call"] })
        .length,
    }),
  );
  if (
    !results.every(Boolean) ||
    calls.length !== (old ? 8 : 4) ||
    calls.some((c) => !c.inputTokens)
  )
    process.exitCode = 1;
} finally {
  await hub.close();
  rmSync(dir, { recursive: true, force: true });
}
