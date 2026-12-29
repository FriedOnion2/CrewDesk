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

const old = process.env.AIWG_AUDIT === "before";
const fixture = JSON.parse(readFileSync(process.argv[4]!, "utf8")) as [
  number,
  number,
  string | null,
][];
if (
  fixture.length < 16 ||
  fixture.some(
    ([i, n, s]) =>
      !Number.isSafeInteger(i) ||
      !Number.isSafeInteger(n) ||
      (s !== null && !/^[a-f0-9]{64}$/.test(s)),
  )
)
  throw Error("Expected anonymous audit rows");
const checked: boolean[] = [],
  strict: boolean[] = [];
let blocked = 0;
try {
  await hub.start();
  const group = await hub.createGroup({
    name: "Audit",
    rootDir: join(dir, "project"),
    goal: "按本轮清单复核交付",
    dispatchMode: "manual",
    useGit: false,
    hostIndex: 0,
    members: ["North", "South"].map((name, i) => ({
      providerId: cli.id,
      model,
      name,
      effort: "low",
      roleIds: [i ? "advisor" : "host"],
      roleExtra:
        "只做合成清单验收。任务文件状态以本轮 SPEC.md 中同名记录为准，可用 read_spec，不用命令。按用户指定格式直接作答。",
      permissionTier: "readonly",
      inheritPersonalSetup: false,
    })),
  });
  const snap = await hub.getSnapshot(group.id),
    topicId = snap.topics[0]!.id;
  const tasks = await Promise.all(
    ["a", "b"].map((f) =>
      hub.createTask(group.id, {
        title: "交付 " + f,
        topicId,
        acceptance: "@output " + f + ".csv",
        scopeGlobs: [],
        ownerId: null,
      }),
    ),
  );
  const body = (i: number, j: number) =>
    "id,bytes,state\n" +
    fixture
      .filter(([n]) => n % 2 === i)
      .map(([n, b, h]) => [n, b, h ? "ok" : "issue"].join(","))
      .join("\n") +
    "\n" +
    (100000 + j) +
    ",1,ok\n";
  const write = (i: number, j: number) =>
    writeFileSync(
      join(group.rootDir, i ? "b.csv" : "a.csv"),
      j < 0 ? "" : body(i, j),
    );
  for (let phase = 0; phase < 8; phase++) {
    const i = phase % 2;
    if (phase === 0) {
      write(0, -1);
      write(1, 0);
    }
    if (phase === 1) write(0, 0);
    if (phase === 2 || phase === 5) write(i, phase);
    if (phase === 3 || phase === 6) write(1 - i, 0);
    if (phase === 4) write(1, -1);
    if (phase === 7) write(1, 0);
    const flags: boolean[] = [];
    for (const [j, t] of tasks.entries()) {
      const file = join(group.rootDir, j ? "b.csv" : "a.csv");
      const exact = readFileSync(file, "utf8") === body(j, 0);
      let ok = true;
      try {
        await hub.updateTask(t.id, { status: "done" });
      } catch {
        ok = false;
        blocked++;
      }
      if (ok !== exact) throw Error("acceptance mismatch");
      flags.push(ok);
    }
    const values = flags.map((x) => (x ? "通过" : "异常"));
    const lines = tasks.map((t, j) => t.code + " 交付文件=" + values[j]);
    writeFileSync(
      join(group.rootDir, "SPEC.md"),
      "本轮记录 " +
        phase +
        "\n" +
        lines.join("\n") +
        "\n源清单记录=" +
        fixture.length +
        "\n源异常=" +
        fixture.filter((r) => !r[2]).length,
    );
    for (let step = 0; step < 3; step++) {
      const review = step === 2;
      const ask = review
        ? "@South 请按当前 SPEC 核对T-1 交付文件、T-2 交付文件、源异常。任一交付文件异常或源异常大于零只答退回，否则只答放行。"
        : "请复查 " + tasks[step]!.code + " 的交付文件，只回复通过或异常。";
      const expected = review
        ? flags.every(Boolean) && fixture.every((r) => r[2])
          ? "放行"
          : "退回"
        : values[step]!;
      const n = calls.length;
      const sent = await hub.sendMessage(group.id, topicId, ask);
      let answer = "";
      if (!old && !review) {
        const ev = hub.store
          .listEvents(group.id, { topicId, kinds: ["system"] })
          .at(-1);
        if (!ev || ev.id <= sent.id || calls.length !== n)
          throw Error("expected local result");
        answer = (ev.payload as { text: string }).text.trim();
      } else {
        await waitFor(
          () => !!error || hub.store.listTurnLogs(group.id).length > n,
          150000,
          "CLI turn",
        );
        if (error) throw Error(error);
        const e = hub.store
          .listEvents(group.id, { topicId, kinds: ["message"] })
          .filter((e) => e.memberId && e.id > sent.id)
          .at(-1);
        answer = (e?.payload as { text: string })?.text.trim() ?? "";
      }
      strict.push(answer === expected);
      checked.push(answer.replace(/[。.!！\s]/g, "") === expected);
      console.log(
        JSON.stringify({
          phase,
          step,
          ok: checked.at(-1),
          strict: strict.at(-1),
          ...(!checked.at(-1) ? { answer: answer.slice(0, 60) } : {}),
        }),
      );
    }
  }
  const sum = (k: keyof Usage) => calls.reduce((n, c) => n + (c[k] ?? 0), 0);
  const total = sum("inputTokens") + sum("outputTokens"),
    cached = sum("cachedInputTokens");
  console.log(
    JSON.stringify({
      provider,
      old,
      blocked,
      total,
      cached,
      net: total - cached,
      turns: calls.length,
      checks: checked,
      strict,
    }),
  );
  if (
    !checked.every(Boolean) ||
    calls.some((c) => !c.inputTokens) ||
    cached > total ||
    calls.length !== (old ? 24 : 8)
  )
    process.exitCode = 1;
} finally {
  await hub.close();
  rmSync(dir, { recursive: true, force: true });
}
