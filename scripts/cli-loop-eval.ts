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
  const plan = process.env.AIWG_PLAN_TEST;
  const natural = plan === "before" || plan === "auto";
  const group = await hub.createGroup({
    name: "Fixture",
    rootDir: join(dir, "project"),
    goal: "核验模拟批次",
    dispatchMode: "manual",
    useGit: false,
    ...(natural ? { hostIndex: 0, adaptive: false } : {}),
    members: ["North", "South"].map((name) => ({
      providerId: cli.id,
      model,
      name,
      effort: "low",
      roleIds: [natural && name === "North" ? "host" : "advisor"],
      roleExtra: process.env.AIWG_ROLE_PROBE
        ? "只处理提供的合成数据。角色检查时只答 COLD77。\n" +
          Array.from(
            { length: 32 },
            (_, i) =>
              "第" +
              i +
              "组以本轮给出的合成记录为准，注意编号、顺序、最新修正，禁止写入。",
          ).join("\n")
        : "只处理提供的合成数据。",
      permissionTier: "readonly",
      inheritPersonalSetup: false,
    })),
  });
  const snap = await hub.getSnapshot(group.id);
  const topicId = snap.topics[0]!.id,
    participants = snap.members;
  if (process.env.AIWG_ROLE_PROBE) {
    await hub.sendMessage(group.id, topicId, "@North 角色检查");
    await waitFor(
      () => !!error || hub.store.listTurnLogs(group.id).length > 0,
      150000,
      "role",
    );
    const reply = hub.store
      .listEvents(group.id, { topicId, kinds: ["message"] })
      .filter((e) => e.memberId === participants[0]!.id)
      .at(-1);
    if (
      (reply?.payload as { text?: string })?.text?.trim() !== "COLD77" ||
      !calls[0]?.inputTokens
    )
      throw Error("role not followed");
    console.log("role-ok");
  } else {
    const experiment = process.env.AIWG_LOOP_TEST ?? "new";
    const fixture = process.argv[4];
    if (!fixture) throw Error("supply anonymous fixture");
    const paths: string[] = JSON.parse(readFileSync(fixture, "utf8"));
    if (!paths.length || paths.some((p) => !/^d\d+\/f\d+\.txt$/.test(p)))
      throw Error("only anonymous paths");
    const suffix = paths.join("").length;
    const field = ["包件编号", "货架区号", "封签代码", "复核标签"];
    const batches = plan
      ? Array.from({ length: natural ? 6 : 4 }, () => [
          [0, 1],
          [2, 3],
          [0, 3],
          [0, 1, 2, 3],
        ]).flat()
      : [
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
      const review = !!plan && i % 4 === 3;
      const local = (plan === "local" || plan === "auto") && !review;
      if (plan && i % 4 === 0) {
        values.forEach(
          (_, j) => (values[j] = "K" + (suffix + ((j + i / 4) % 4) * 931)),
        );
      }
      if (!plan && i === 3) values[0] = "B" + (suffix + 213);
      if (!plan && i === 5) values[3] = "T" + (suffix + 731);
      if (plan ? i % 4 === 0 : [0, 3, 5].includes(i)) {
        const records = paths.map(
          (p, n) => "记录 " + n + " " + p + " 归档批次 " + n * 37 + " 已复核。",
        );
        for (const [j, k] of field.entries())
          records.splice(4 + j * 23, 0, k + " = " + values[j]);
        writeFileSync(join(group.rootDir, "SPEC.md"), records.join("\n"));
      }
      const m =
        participants[review ? Math.floor(i / 4) % 2 : natural ? 0 : i % 2]!;
      const ask =
        local && !natural
          ? "/spec " + keys.map((j) => field[j]).join("、")
          : (natural && !review ? "" : "@" + m.name + " ") +
            "请按当前 SPEC 核对" +
            keys.map((j) => field[j]).join("、") +
            (review
              ? "。比较四个编号的数字部分，只输出数字最大的字段名和对应完整编号，用 | 分隔。"
              : natural
                ? "。只要原值，用 | 分隔。"
                : "。按顺序只输出值，用 | 分隔。以当前文件为准，有更正就覆盖旧值。");
      const n = calls.length;
      const sent = await hub.sendMessage(group.id, topicId, ask);
      const winner = values.indexOf("K" + (suffix + 3 * 931));
      const expected = review
        ? field[winner] + "|" + values[winner]
        : keys.map((j) => values[j]).join("|");
      if (local) {
        const ev = hub.store
          .listEvents(group.id, { topicId, kinds: ["system"] })
          .at(-1);
        const body = (ev?.payload as { text: string }).text;
        const answer = body.split("\n").slice(1).join("\n");
        const ok =
          ev!.id > sent.id && answer === expected && calls.length === n;
        strict.push(ok);
        checks.push(ok);
        console.log(JSON.stringify({ stage: i, local, ok }));
        continue;
      }
      await waitFor(
        () => !!error || hub.store.listTurnLogs(group.id).length >= n + 1,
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

      strict.push(text === expected);
      checks.push(text.replace(/\s/g, "") === expected);
      console.log(
        JSON.stringify({ stage: i, ok: checks[i], strict: strict[i] }),
      );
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
      calls.some((c) => !c.inputTokens) ||
      calls.length !==
        (plan === "local" ? 4 : plan === "auto" ? 6 : batches.length) ||
      (experiment === "new" && prepared !== calls.length)
    )
      process.exitCode = 1;
  }
} finally {
  await hub.close();
  rmSync(dir, { recursive: true, force: true });
}
