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

const named = process.env.AIWG_EXEC_TEST === "named";
const old = process.env.AIWG_EXEC_TEST === "before";
const rows = JSON.parse(readFileSync(process.argv[4]!, "utf8")) as number[][];
if (
  !Array.isArray(rows) ||
  !rows.length ||
  rows.some(
    (r) =>
      r.length !== 2 ||
      !r.every((x) => Number.isSafeInteger(x) && x >= 0 && x <= 1e6),
  )
)
  throw Error("numeric fixture only");
const checked: boolean[] = [],
  strict: boolean[] = [];
const helper = `const fs=require('fs');
const data=fs.readFileSync('data.csv','utf8').trim().split('\\n').slice(1).map(r=>r.split(',').map(Number));
const values=data.map(x=>x[1]);
console.log(JSON.stringify({sum:values.reduce((a,b)=>a+b,0),max:Math.max(...values),count:values.length,firstGroup:data.filter(x=>x[0]===0).reduce((s,x)=>s+x[1],0)}));`;
let tools = 0;
try {
  await hub.start();
  const group = await hub.createGroup({
    name: "Numbers",
    rootDir: join(dir, "project"),
    goal: "核算更新后的数据",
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
        "仅处理脱敏数字。统计时优先用本轮已附的计算结果，否则项目提供现成只读脚本，在项目根目录直接运行 node compute.cjs 即可获得当前 sum、max、count、firstGroup。勿写文件或重写脚本。比较时只用题中给的数。",
      permissionTier: "readonly",
      inheritPersonalSetup: false,
    })),
  });
  const snap = await hub.getSnapshot(group.id),
    topicId = snap.topics[0]!.id;
  const script = join(group.rootDir, "compute.cjs");
  writeFileSync(script, helper);
  const decided = new Set<number>();
  const poll = setInterval(() => {
    for (const e of hub.store.listEvents(group.id, {
      topicId,
      kinds: ["approval"],
    })) {
      const v = e.payload as { decision?: string; detail?: string };
      if (v.decision || decided.has(e.id)) continue;
      decided.add(e.id);
      const detail = v.detail ?? "";
      let command = detail;
      try {
        command = JSON.parse(detail.slice(detail.indexOf("{"))).command ?? "";
      } catch {}
      const ok =
        (v as { action?: string }).action === "Bash" &&
        command === "node compute.cjs" &&
        readFileSync(script, "utf8") === helper;
      console.log(JSON.stringify({ approval: ok }));
      void hub.decideApproval(e.id, ok ? "allow" : "deny");
    }
  }, 200);
  poll.unref();
  try {
    for (let phase = 0; phase < 4; phase++) {
      const batch = rows.map(([g, x], i) => [
        g!,
        x! + (i % 7 === 0 ? phase : 0),
      ]);
      writeFileSync(
        join(group.rootDir, "data.csv"),
        "team,value\n" + batch.map((x) => x.join(",")).join("\n") + "\n",
      );
      const vals = batch.map((x) => x[1]!);
      const expected = [
        vals.reduce((a, b) => a + b, 0),
        Math.max(...vals),
        batch.filter((x) => x[0] === 0).reduce((s, x) => s + x[1]!, 0),
      ];
      const answers: string[] = [];
      for (let step = 0; step < 4; step++) {
        const review = step === 3;
        const ask = review
          ? "@South 本轮总和 " +
            answers[0] +
            "，最大值 " +
            answers[1] +
            "，0组总和 " +
            answers[2] +
            "。0组总和大于" +
            (phase % 2 ? "总和" : "最大值") +
            "则只答大，否则只答小。"
          : (named ? "@North " : "") +
            (process.env.AIWG_EXEC_FRESH ? "文件已更新，请按最新文件" : "") +
            [
              "统计 data.csv 的 value 总和，只输出数值。",
              "统计 data.csv 的 value 最大值，只输出数值。",
              "统计 data.csv 的 value 总和，条件 team=0，只输出数值。",
            ][step]!;
        const want = review
          ? expected[2]! > expected[phase % 2 ? 0 : 1]!
            ? "大"
            : "小"
          : String(expected[step]);
        const n = calls.length;
        const sent = await hub.sendMessage(group.id, topicId, ask);
        let answer = "";
        if (!old && !named && !review) {
          const ev = hub.store
            .listEvents(group.id, { topicId, kinds: ["system"] })
            .at(-1);
          if (!ev || ev.id <= sent.id || calls.length !== n)
            throw Error("missing local result");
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
        strict.push(answer === want);
        checked.push(answer.replace(/[，,。!！\s]/g, "") === want);
        console.log(
          JSON.stringify({
            phase,
            step,
            ok: checked.at(-1),
            strict: strict.at(-1),
            ...(!checked.at(-1) ? { answer: answer.slice(0, 80) } : {}),
          }),
        );
        answers.push(checked.at(-1) ? want : "缺失");
      }
    }
  } finally {
    clearInterval(poll);
  }
  tools = hub.store.listEvents(group.id, {
    topicId,
    kinds: ["tool_call"],
  }).length;
  const sum = (k: keyof Usage) => calls.reduce((n, c) => n + (c[k] ?? 0), 0);
  const total = sum("inputTokens") + sum("outputTokens"),
    cached = sum("cachedInputTokens");
  console.log(
    JSON.stringify({
      provider,
      old,
      named,
      total,
      cached,
      net: total - cached,
      turns: calls.length,
      tools,
      checks: checked,
      strict,
    }),
  );
  if (
    !checked.every(Boolean) ||
    calls.some((c) => !c.inputTokens) ||
    cached > total ||
    calls.length !== (old || named ? 16 : 4)
  )
    process.exitCode = 1;
} finally {
  await hub.close();
  rmSync(dir, { recursive: true, force: true });
}
