import { createHash } from "node:crypto";
import type { MessagePayload, Task } from "../shared/types.js";
import type { Store } from "./store.js";
import { taskEvidence } from "./task-memory.js";

export type Batch = { embeddings: number[][]; prompt_eval_count?: number };
type Embed = (texts: string[]) => Promise<number[][]>;

/** Opt in with a port only. Never follow redirects or fetch a missing model. */
const caches = new WeakMap<Store, Map<string, number[]>>();

export function localEmbedder(
  port = process.env.AIWG_BGE_PORT,
  store?: Store,
  report?: (tokens: number) => void,
  infer?: (input: string[]) => Promise<Batch>,
): Embed | undefined {
  if (!infer && (!port || !/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535)) return;
  const engine = infer ? "embedded" : port;
  async function ollama(input: string[]): Promise<Batch> {
    const res = await fetch("http://127.0.0.1:" + Number(port) + "/api/embed", {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(8000),
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: "bge-m3", input }),
    });
    if (!res.ok) throw Error("Local embedding unavailable");
    return res.json();
  }
  return async (input) => {
    const cache = store ? (caches.get(store) ?? new Map<string, number[]>()) : new Map<string, number[]>();
    if (store) caches.set(store, cache);
    const keys = input.map((text) => engine + ":" + createHash("sha256").update(text).digest("hex"));
    const missing = new Map<string, string>();
    const batch = new Map<string, number[]>();
    keys.forEach((key, i) => {
      const vector = cache.get(key);
      if (vector) batch.set(key, vector);
      else missing.set(key, input[i]!);
    });
    if (!missing.size) return keys.map((k) => batch.get(k)!);
    const { embeddings, prompt_eval_count } = await (infer ?? ollama)([...missing.values()]);
    report?.(prompt_eval_count ?? 0);
    const dimension = embeddings?.[0]?.length;
    if (
      !dimension ||
      embeddings.length !== missing.size ||
      !embeddings.every((row) => Array.isArray(row) && row.length === dimension && row.every(Number.isFinite))
    )
      throw Error("Invalid embedding batch");
    let i = 0;
    for (const key of missing.keys()) {
      const vector = embeddings[i++]!;
      batch.set(key, vector);
      cache.set(key, vector);
      if (cache.size > 256) cache.delete(cache.keys().next().value!);
    }
    return keys.map((k) => batch.get(k)!);
  };
}

function cosine(a: number[], b: number[]) {
  let dot = 0,
    aa = 0,
    bb = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i]!,
      y = b[i]!;
    dot += x * y;
    aa += x * x;
    bb += y * y;
  }
  return dot / Math.sqrt(aa * bb) || 0;
}

type TopicScope = { groupId: string; topicId: string; exclude: Set<number> };

function* evidence(store: Store, scope: Task | TopicScope, memberId: string) {
  if ("code" in scope) {
    yield* taskEvidence(store, scope, memberId);
    return;
  }
  for (const event of store.userSources(scope.groupId, scope.topicId)) {
    const m = event.payload as MessagePayload;
    if (m.recalledAt || scope.exclude.has(event.id) || m.delivery?.[memberId] === "queued" || !m.text?.trim()) continue;
    yield { id: event.id, kind: "message", text: m.text };
  }
}

// A lookup for 17 must not resolve to stage 317 or 170. Check later occurrences too.
function literalOffset(text: string, term: string): number {
  if (!term.length) return -1;
  const checkLeft = /^\d/.test(term),
    checkRight = /\d$/.test(term);
  for (let at = text.indexOf(term); at >= 0; at = text.indexOf(term, at + 1)) {
    if (checkLeft && /\d/.test(text[at - 1] ?? "")) continue;
    if (checkRight && /\d/.test(text[at + term.length] ?? "")) continue;
    return at;
  }
  return -1;
}

export async function searchTaskMemory(
  store: Store,
  task: Task | TopicScope,
  memberId: string,
  query: string,
  limit: number,
  embed?: Embed,
) {
  const terms = query.trim().toLowerCase().split(/\s+/).slice(0, 8);
  type Row = { id: number; kind: string; text: string; exact: boolean; score: number };
  const exactRows: Row[] = [];
  const candidates: Row[] = [];
  const patterns = new Map<string, number>();
  // Preserve the newest two versions of repetitive status notes. An explicit number or
  // other literal match always wins, even when it occurs far back in the history.
  for (const { id, kind, text } of evidence(store, task, memberId)) {
    const lower = text.toLowerCase();
    const hits = terms.map((t) => literalOffset(lower, t)).filter((i) => i >= 0);
    const exact = hits.length === terms.length;
    if (!exact && !hits.length && (!embed || candidates.length >= 32)) continue;
    const start = Math.max(0, (hits[0] ?? 0) - 110);
    const excerpt = (start ? "…" : "") + text.slice(start, start + 340) + (start + 340 < text.length ? "…" : "");
    const row = { id, kind, text: excerpt, exact, score: hits.length / terms.length };
    if (exact) {
      exactRows.push(row);
      if (exactRows.length >= Math.min(4, limit)) break;
      continue;
    }
    if (!hits.length) {
      const key = kind + ":" + excerpt.replace(/\d+/g, "#").replace(/\s+/g, " ");
      const seen = patterns.get(key) ?? 0;
      if (seen >= 2) continue;
      patterns.set(key, seen + 1);
    }
    if (candidates.length === 32 && row.score <= candidates[31]!.score) continue;
    candidates.push(row);
    if (row.score) candidates.sort((a, b) => b.score - a.score || b.id - a.id);
    if (candidates.length > 32) candidates.pop();
  }
  const rows = [...exactRows, ...candidates];
  let semantic = false;
  const runModel = embed && rows.length && !exactRows.length;
  if (runModel && embed) {
    try {
      const vectors = await embed([query, ...rows.map((r) => r.text)]);
      const scores = rows.map((_, i) => cosine(vectors[0]!, vectors[i + 1]!));
      rows.forEach((r, i) => {
        r.score += scores[i]! >= 0.45 ? scores[i]! : 0;
      });
      semantic = true;
    } catch {
      /* Local inference is optional. Keep lexical matches on timeout or error. */
    }
  }
  // Re-check live sources after asynchronous inference so a recall cannot leak from the batch.
  const valid = new Set<number>();
  if (runModel) {
    const ids = new Set(rows.map((r) => r.id));
    for (const e of evidence(store, task, memberId)) {
      if (ids.has(e.id)) valid.add(e.id);
      if (valid.size === ids.size) break;
    }
  }
  const facts = rows
    .filter((r) => r.score > 0 && (!runModel || valid.has(r.id)))
    .sort((a, b) => Number(b.exact) - Number(a.exact) || b.score - a.score || b.id - a.id)
    .slice(0, Math.min(limit, 4))
    .map(({ id, kind, text }) => ({ id, kind, text }));
  return { code: "code" in task ? task.code : undefined, semantic, facts };
}
