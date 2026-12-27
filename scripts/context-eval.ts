/** Offline fixtures only. Run with a local OpenAI-compatible llama-server on port 19457. */
import { Store } from "../src/hub/store.js";
import { restoreTaskMemory } from "../src/hub/task-memory.js";
import { contextView } from "../src/adapters/api/context-view.js";
import { toOpenAIMessages } from "../src/adapters/api/openai-wire.js";
import type { NeutralMessage } from "../src/adapters/api/neutral.js";
import type { Task } from "../src/shared/types.js";

const db = new Store(":memory:");
const task: Task = { id: "a", code: "T-7", title: "打包交付", status: "doing", topicId: "main", groupId: "g",
  ownerId: "worker", createdAt: 1, updatedAt: 1, acceptance: "复核编号", scopeGlobs: [], assignedBy: null, proposed: false };
const base = { topicId: "main", groupId: "g", rootId: null, hops: 0 };
const log: {mode:string; total:number; correct:boolean}[] = [];
async function ask(scenario: string, mode: string, history: NeutralMessage[], expected: string) {
  const messages = toOpenAIMessages("你是复核员。仅输出指定的值，无法确定就答 UNKNOWN。", history);
  const res = await fetch("http://127.0.0.1:19457/v1/chat/completions", {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(120000), headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model: "qwen", messages, max_tokens: 32, temperature: 0, seed: 12, cache_prompt: false }),
  });
  if (!res.ok) throw Error(await res.text());
  const data = await res.json();
  const answer = data.choices[0].message.content.trim();
  const row = { scenario, mode, expected, answer, correct: answer === expected,
    input: data.usage.prompt_tokens, output: data.usage.completion_tokens, total: data.usage.total_tokens };
  log.push(row);
  console.log(JSON.stringify(row));
}

for (const [scenario, distinct] of [["repeat",1],["mixed",5],["unique",12]] as const) {
  const history: NeutralMessage[] = [{ role: "user", turnStart: true, text: "核对多次清单读取。最终以最后一次为准。" }];
  for (let i = 0; i < 12; i++) {
    const id = "read_" + i, rev = i % distinct;
    const content = Array.from({ length: 56 }, (_, j) => "part-" + (j + rev) + " | units=" + (j * 31 + rev)).join("\n") +
      "\n最终批号 BK" + (387 + rev);
    history.push({ role: "assistant", text: "", toolCalls: [{ id, name: "read_file", input: { path: "batch.tsv" } }] },
      { role: "tool", results: [{ id, name: "read_file", content, isError: false }] });
  }
  history.push({ role: "user", text: "只输出最后一次读取的最终批号。" });
  const expected = "BK" + (387 + 11 % distinct);
  await ask(scenario, "baseline", history, expected);
  await ask(scenario, "candidate", contextView(history, 30000).messages, expected);
}

db.appendEvent({ ...base, memberId: null, kind: "message", payload: { text: "T-7 原验收口令 GREEN31", mentions: [] } });
db.appendEvent({ ...base, memberId: null, kind: "message", payload: { text: "T-7 最新验收口令改为 BLUE84，原口令作废。", mentions: [] } });
db.appendEvent({ ...base, memberId: "worker", kind: "task_update", payload: { taskId: "T-7", status: "doing", note: "已完成分片 1 到 48，下一片从 49 开始。" } });
db.appendEvent({ ...base, memberId: "worker", kind: "artifact", payload: { type: "file", title: "清单", path: "output/pack-917.tsv", taskRef: task.id } });
for (let i = 0; i < 320; i++) db.appendEvent({ ...base, memberId: "helper", kind: "message", payload: { text: "T-70 进度 " + i, mentions: [] } });
const recent = db.listEvents("g", { topicId: "main", limit: 10 }).map(e => (e.payload as {text:string}).text).join("\n");
const memory = restoreTaskMemory(db, task, new Set());
for (const [q,expected] of [["最新验收口令","BLUE84"],["下一片的数字","49"],["清单相对路径","output/pack-917.tsv"]]) {
  for (const mode of ["baseline","candidate"]) {
    const text = (mode === "candidate" ? memory + "\n" : "") + recent + "\n继续 T-7，只输出" + q + "。";
    await ask(q!, mode, [{ role: "user", text, turnStart: true }], expected!);
  }
}
db.close();
for (const mode of ["baseline","candidate"]) {
  const rows = log.filter(r=>r.mode===mode);
  console.log(JSON.stringify({mode,total:rows.reduce((n,r)=>n+r.total,0),correct:rows.filter(r=>r.correct).length}));
}
