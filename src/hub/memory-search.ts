import { createHash } from "node:crypto";
import type { MessagePayload, Task } from "../shared/types.js";
import type { Store } from "./store.js";
import { taskEvidence } from "./task-memory.js";

export type Batch = { embeddings: number[][]; prompt_eval_count?: number };
type Embed = (texts: string[]) => Promise<number[][]>;

/** Opt in with a port only. Never follow redirects or fetch a missing model. */
const caches = new WeakMap<Store, Map<string, number[]>>();

export async function ollamaIdentity(port: string) {
  if (!/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535) return;
  try {
    const res = await fetch("http://127.0.0.1:" + Number(port) + "/api/tags", {
      redirect: "error",
      signal: AbortSignal.timeout(1500),
    });
    if (!res.ok) return;
    const { models } = (await res.json()) as { models: { name: string; digest: string }[] };
    const digest = models.find((x) => x.name === "bge-m3:latest" || x.name === "bge-m3")?.digest;
    if (digest && /^[a-f0-9]{64}$/.test(digest)) return "ollama-v1-" + digest;
  } catch {
    /* Older local endpoints still support direct queries. */
  }
}

export function localEmbedder(
  port = process.env.AIWG_BGE_PORT,
  store?: Store,
  report?: (tokens: number) => void,
  infer?: (input: string[]) => Promise<Batch>,
  identity?: string | (() => string | undefined),
): Embed | undefined {
  if (!infer && (!port || !/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535)) return;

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
    const engine = (typeof identity === "function" ? identity() : identity) ?? (infer ? "embedded" : port);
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

export function cosine(a: number[], b: number[]) {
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

type TopicScope = { groupId: string; topicId: string; exclude: Set<number>; before?:number };

function* evidence(store: Store, scope: Task | TopicScope, memberId: string) {
  if ("code" in scope) {
    yield* taskEvidence(store, scope, memberId);
    return;
  }
  for (const event of store.userSources(scope.groupId, scope.topicId)) {
    const m = event.payload as MessagePayload;
    if ((scope.before!==undefined && event.id>=scope.before) || m.recalledAt || scope.exclude.has(event.id) || m.delivery?.[memberId] === "queued" || !m.text?.trim()) continue;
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

interface RetrievalOptions {
  /** Only persist vectors for a known, versioned encoder. */
  engine?: string | (() => Promise<string | undefined>);
  active?: () => boolean;
  report?: (stats: { indexed: number; reused: number; semantic: boolean; weak: boolean; failed: boolean }) => void;
}

type Source = { id: number; kind: string; text: string };
type Match = Source & { exact: boolean; score: number };
function* chunks(text: string) {
  for (let start = 0; start < text.length; ) {
    let end = Math.min(text.length, start + 340);
    if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1]!)) end--;
    yield (start ? "…" : "") + text.slice(start, end) + (end < text.length ? "…" : "");
    if (end === text.length) return;
    start = end - 48;
    if (/[\uDC00-\uDFFF]/.test(text[start]!)) start--;
  }
}

export async function searchTaskMemory(
  store: Store,
  task: Task | TopicScope,
  memberId: string,
  query: string,
  limit: number,
  embed?: Embed,
  options: RetrievalOptions = {},
) {
  const terms = query.trim().toLowerCase().split(/\s+/).slice(0, 8);
  const sources = new Map<number, Source>();
  const matches = new Map<number, Match>();
  const patterns = new Map<string, number>();
  let exactCount = 0;
  for (const source of evidence(store, task, memberId)) {
    const { id, kind, text } = source;
    const lower = text.toLowerCase();
    const hits = terms.map((t) => literalOffset(lower, t)).filter((i) => i >= 0);
    if (hits.length) {
      const exact = hits.length === terms.length;
      const start = Math.max(0, hits[0]! - 110);
      const excerpt = (start ? "…" : "") + text.slice(start, start + 340) + (start + 340 < text.length ? "…" : "");
      matches.set(id, { id, kind, text: excerpt, exact, score: hits.length / terms.length });
      if (exact && ++exactCount >= Math.min(limit, 4)) break;
    }
    if (!embed || exactCount) continue;
    if (!hits.length && text.length <= 340) {
      const key = kind + ":" + text.replace(/^(doing · )?阶段\s*\d+\s*/, "$1阶段 # ").replace(/\s+/g, " ");
      const seen = patterns.get(key) ?? 0;
      if (seen >= 2) continue;
      patterns.set(key, seen + 1);
    }
    sources.set(id, source);
  }
  let semantic = false,
    indexed = 0,
    reused = 0;
  const scores = new Map<number, { text: string; score: number }>();
  if (embed && sources.size && !exactCount) {
    const active = () => !options.active || options.active();
    try {
      const engine = typeof options.engine === "function" ? await options.engine() : options.engine;
      if (!active()) throw Error("Search cancelled");
      const read =
        engine &&
        store.db.prepare("SELECT vector FROM memory_vectors WHERE group_id=? AND event_id=? AND engine=? AND chunk=?");
      const save =
        engine &&
        store.db.prepare(
          "INSERT OR REPLACE INTO memory_vectors(group_id,event_id,engine,chunk,vector) VALUES (?,?,?,?,?)",
        );
      const pending: { id: number; key: string; text: string }[] = [];
      let q: number[] | undefined;
      function score(id: number, text: string, v: number[]) {
        if (!q || v.length !== q.length || !v.length || !v.every(Number.isFinite)) throw Error("Incompatible vector");
        const sim = cosine(q, v);
        if (sim > (scores.get(id)?.score ?? 0)) scores.set(id, { score: sim, text });
      }
      const cached: { id: number; text: string; vector: number[] }[] = [];
      const flush = async () => {
        if (!active()) throw Error("Search cancelled");
        const texts = pending.map((p) => p.text);
        const vectors = await embed!(q ? texts : [query, ...texts]);
        if (!active()) throw Error("Search cancelled");
        if (!q) q = vectors.shift();
        if (!q?.length || !q.every(Number.isFinite) || vectors.length !== pending.length)
          throw Error("Invalid embedding");
        for (const row of cached.splice(0)) score(row.id, row.text, row.vector);
        for (const [i, row] of pending.entries()) {
          score(row.id, row.text, vectors[i]!);
        }
        if (save && engine && pending.length) {
          // Re-read only affected events after each await. A recall invalidates the entire event.
          store.db.exec("SAVEPOINT memory_batch");
          try {
            for (const [i, row] of pending.entries()) {
              const e = store.getEvent(row.id);
              if (!e || e.groupId !== task.groupId || e.topicId !== task.topicId) continue;
              const p = e.payload as {
                recalledAt?: number;
                supersededBy?: unknown;
                delivery?: Record<string, string>;
                text?: string;
                note?: string;
                status?: string;
              };
              const source = sources.get(row.id)!;
              if (e.kind === "message" && source.text !== ("code" in task ? "用户历史消息：" : "") + p.text) continue;
              if (e.kind === "task_update" && source.text !== p.status + " · " + p.note) continue;
              if (p.recalledAt || p.supersededBy || p.delivery?.[memberId] === "queued") continue;
              save.run(task.groupId, row.id, engine, row.key, Buffer.from(Float32Array.from(vectors[i]!).buffer));
              indexed++;
            }
            store.db.exec("RELEASE memory_batch");
          } catch (err) {
            store.db.exec("ROLLBACK TO memory_batch; RELEASE memory_batch");
            throw err;
          }
        }
        pending.length = 0;
      };
      for (const { id, text } of sources.values()) {
        for (const part of chunks(text)) {
          const key = createHash("sha256").update(part).digest("hex");
          const data = read && read.get(task.groupId, id, engine!, key)?.vector;
          if (data instanceof Uint8Array && data.length > 0 && data.length % 4 === 0) {
            const vector = Array.from(new Float32Array(Uint8Array.from(data).buffer));
            if (q) score(id, part, vector);
            else cached.push({ id, text: part, vector });
            reused++;
          } else pending.push({ id, key, text: part });
          if (pending.length >= 31 || (!q && cached.length >= 64)) await flush();
        }
      }
      if (pending.length || !q) await flush();
      semantic = active();
    } catch {
      /* retain lexical evidence on any model failure */
    }
    const live = new Map([...evidence(store, task, memberId)].map((e) => [e.id, e.text]));
    for (const [id, source] of sources) {
      if (live.get(id) !== source.text) {
        matches.delete(id);
        scores.delete(id);
        continue;
      }
      const best = scores.get(id);
      if (!semantic || !best || best.score < 0.45) continue;
      const literal = matches.get(id);
      matches.set(id, {
        id,
        kind: source.kind,
        exact: false,
        text: literal?.text ?? best.text,
        score: (literal?.score ?? 0) + best.score,
      });
    }
  }
  const ranked = [...matches.values()].sort(
    (a, b) => Number(b.exact) - Number(a.exact) || b.score - a.score || b.id - a.id,
  );
  const top = ranked[0]?.score ?? 0;
  const weak = semantic && !!top && top < 0.6 && top - (ranked[1]?.score ?? 0) < 0.05;
  options.report?.({
    indexed,
    reused,
    semantic,
    weak,
    failed: !!embed && sources.size > 0 && !exactCount && !semantic,
  });
  const facts = ranked.slice(0, Math.min(limit, 4)).map(({ id, kind, text }) => ({ id, kind, text }));
  return {
    code: "code" in task ? task.code : undefined,
    semantic,
    facts,
    ...(weak ? { warning: "候选相似度接近，可能均不相关。请按编号核对，不足时明确说没有可靠依据。" } : {}),
  };
}
