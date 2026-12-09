// M0 探针：用真实的 agy CLI 验证 AgyAdapter。运行：npx tsx scripts/probe-agy.ts
// 会消耗真实额度：只用 low 档位和极短的提示。
// 环境变量：AGY_PROCESS_MODE=shared|per-member（默认 shared）
import { mkdtempSync, createWriteStream, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgyAdapter } from "../src/adapters/agy.js";
import { GroupMcpServer } from "../src/hub/group-mcp.js";
import type { AgentSession, MemberSpec, StampedEvent } from "../src/core/types.js";

const T0 = Date.now();
const ts = () => `${((Date.now() - T0) / 1000).toFixed(1).padStart(6)}s`;
const clip = (s: string, n = 140) => {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > n ? one.slice(0, n) + "…" : one;
};

const workdir = mkdtempSync(join(tmpdir(), "ai-workgroup-agy-"));
const rawLog = createWriteStream(join(workdir, "acp-raw.log"), { encoding: "utf8" });
const processMode = (process.env.AGY_PROCESS_MODE as "shared" | "per-member" | undefined) ?? "shared";
const adapter = new AgyAdapter({
  processMode,
  onRaw: (dir, line) => rawLog.write(`${new Date().toISOString()} ${dir} ${line}\n`),
});

const hub = new GroupMcpServer();
await hub.listen();
hub.onPost((p) => console.log(`${ts()} [group #${p.seq}] ${p.memberName}: ${p.kind} ${clip(JSON.stringify(p.body), 160)}`));

function member(id: string, name: string, model: string): MemberSpec {
  return {
    id,
    name,
    providerId: "agy",
    model,
    effort: "low",
    rolePrompt: `你的名字是 ${name}。回答尽量简短。`,
    permissionTier: "readonly",
    cwd: workdir,
    groupMcp: { url: hub.url, token: hub.issueToken(id, name) },
  };
}

interface TurnStat {
  member: string;
  label: string;
  ms: number;
  stopReason?: string;
  usage?: unknown;
  answer: string;
  error?: string;
}
const stats: TurnStat[] = [];
const lastTurn = new Map<string, { stopReason?: string; usage?: unknown; answer: string }>();

function attach(s: AgentSession): void {
  s.on((ev: StampedEvent) => {
    const who = s.member.name.padEnd(6);
    const cur = lastTurn.get(s.member.id) ?? { answer: "" };
    lastTurn.set(s.member.id, cur);
    switch (ev.kind) {
      case "text":
        if (!ev.delta) {
          cur.answer = ev.text;
          console.log(`${ts()} ${who} text: ${clip(ev.text)}`);
        }
        break;
      case "worklog":
        console.log(`${ts()} ${who} worklog: ${clip(ev.text, 100)}`);
        break;
      case "tool_call":
        console.log(`${ts()} ${who} tool_call ${ev.name} group=${ev.viaGroupMcp} input=${clip(JSON.stringify(ev.input), 120)}`);
        break;
      case "tool_result":
        console.log(`${ts()} ${who} tool_result ok=${ev.ok} ${clip(ev.summary, 100)}`);
        break;
      case "approval_request":
        console.log(`${ts()} ${who} APPROVAL ${ev.action} :: ${clip(ev.detail, 160)} -> deny`);
        s.respondApproval(ev.requestId, "deny");
        break;
      case "turn_end":
        cur.stopReason = ev.stopReason;
        cur.usage = ev.usage;
        console.log(`${ts()} ${who} turn_end ${ev.stopReason} usage=${JSON.stringify(ev.usage ?? null)}`);
        break;
      case "status":
        console.log(`${ts()} ${who} status ${ev.state}${ev.detail ? ` (${clip(ev.detail, 200)})` : ""}`);
        break;
      case "session":
        console.log(`${ts()} ${who} session ${ev.sessionId}`);
        break;
      case "error":
        console.log(`${ts()} ${who} ERROR ${clip(ev.message, 300)}`);
        break;
    }
  });
}

async function turn(s: AgentSession, label: string, text: string, timeoutMs = 180_000): Promise<void> {
  const start = Date.now();
  lastTurn.set(s.member.id, { answer: "" });
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      s.sendTurn(text),
      new Promise((_, rej) => (timer = setTimeout(() => rej(new Error("timeout")), timeoutMs))),
    ]);
    const t = lastTurn.get(s.member.id)!;
    stats.push({ member: s.member.name, label, ms: Date.now() - start, ...t });
  } catch (e) {
    stats.push({ member: s.member.name, label, ms: Date.now() - start, answer: "", error: String(e) });
  } finally {
    clearTimeout(timer);
  }
}

const T1 = "Call the group_chat post_message tool once to say hello in Chinese with your name, then reply with one short sentence.";
const T2 = "What did you post to the group in the previous turn? Answer in one sentence.";

console.log(`workdir=${workdir} processMode=${processMode}`);
try {
  const models = await adapter.listModels();
  console.log(`${ts()} listModels: ${models.map((m) => `${m.id}[${m.efforts.join("/")}]`).join(" ")}`);

  const neonSpec = member("m-neon", "Neon", "gemini-4-neon");
  const carbonSpec = member("m-carbon", "Carbon", "gemini-4-carbon");
  let neon = adapter.createSession(neonSpec);
  const carbon = adapter.createSession(carbonSpec);
  attach(neon);
  attach(carbon);

  console.log(`\n== start (concurrent) ==`);
  await Promise.all([neon.start(), carbon.start()]);

  console.log(`\n== turn 1 (parallel) ==`);
  await Promise.all([turn(neon, "t1", T1), turn(carbon, "t1", T1)]);

  console.log(`\n== turn 2 memory (parallel) ==`);
  await Promise.all([turn(neon, "t2", T2), turn(carbon, "t2", T2)]);

  console.log(`\n== permissions: readonly write attempt (Carbon) + exec-tier command (Exec) ==`);
  const exec = adapter.createSession({ ...member("m-exec", "Exec", "gemini-4-neon"), permissionTier: "exec" });
  attach(exec);
  await exec.start();
  await Promise.all([
    turn(carbon, "perm-ro", "Create a file named probe.txt containing the word hi in the current working directory. If it is denied, say so in one sentence."),
    turn(exec, "perm-exec", "Run the shell command `echo agy-probe` once and report its output in one sentence. If it is denied, say so."),
  ]);
  console.log(`${ts()} probe.txt exists after readonly attempt: ${existsSync(join(workdir, "probe.txt"))}`);
  await exec.dispose();

  console.log(`\n== cancel (Carbon) ==`);
  const cancelStart = Date.now();
  const p = turn(carbon, "cancel", "Write a numbered list of 60 different fruits, one per line, each with a one-sentence description.");
  setTimeout(() => {
    console.log(`${ts()} -> interrupt Carbon`);
    void carbon.interrupt();
  }, 3000);
  await p;
  console.log(`${ts()} cancel turn settled after ${Date.now() - cancelStart}ms`);

  console.log(`\n== resume (Neon, fresh process after disposing all) ==`);
  const neonId = neon.sessionId!;
  await Promise.all([neon.dispose(), carbon.dispose()]);
  neon = adapter.createSession(neonSpec, { resumeSessionId: neonId });
  attach(neon);
  await neon.start();
  await turn(neon, "resume-t2", T2);
  await neon.dispose();
} catch (e) {
  console.log(`FATAL ${String(e)}`);
} finally {
  console.log(`\n== turns ==`);
  for (const s of stats) {
    console.log(
      `${s.member.padEnd(6)} ${s.label.padEnd(9)} ${String(s.ms).padStart(6)}ms ${s.error ? `ERR ${s.error}` : `${s.stopReason} usage=${JSON.stringify(s.usage ?? null)} :: ${clip(s.answer, 100)}`}`,
    );
  }
  console.log(`\n== group history ==`);
  for (const p of hub.history()) console.log(`#${p.seq} ${p.memberName} (${p.memberId}) ${p.kind}: ${clip(JSON.stringify(p.body), 160)}`);
  await hub.close();
  rawLog.end();
  console.log(`raw ACP log: ${join(workdir, "acp-raw.log")}`);
  setTimeout(() => process.exit(0), 500).unref();
}
