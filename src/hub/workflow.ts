import { lstat, open, realpath } from "node:fs/promises";
import { createHash } from "node:crypto";
import { confined } from "./assets.js";
import { tablePlan, type Plan, type TableEngine } from "./table.js";

type Step =
  | { kind: "diff" | "changes"; left: string; right: string }
  | { kind: "index"; path: string }
  | { kind: "table"; plan: Plan };
const doc = /^[\p{L}\p{N}_()/-][\p{L}\p{N}_.()/-]{0,179}\.(?:md|txt)$/iu;
export function compileWorkflow(body: string): Step[] | undefined {
  if (body.length > 440 || /[\r\n@]/.test(body)) return;
  const explicit = body.startsWith("执行流程：");
  const parts = (explicit ? body.slice(5) : body).split("；");
  if (parts.length > 8 || (!explicit && parts.length !== 1)) return;
  const steps: Step[] = [];
  for (const part of parts) {
    const s = part.trim(),
      m = /^(?:请|帮我)?对比(?:任务引用|文档) (\S+) 和 (\S+)$/.exec(s),
      one = /^(?:请|帮我)?整理任务引用 (\S+)$/.exec(s);
    if (m && doc.test(m[1]!) && doc.test(m[2]!))
      steps.push({
        kind: s.includes("对比文档 ") ? "changes" : "diff",
        left: m[1]!,
        right: m[2]!,
      });
    else if (one && doc.test(one[1]!))
      steps.push({ kind: "index", path: one[1]! });
    else {
      const plan = explicit && tablePlan(s);
      if (!plan || plan.exportCSV || plan.scalar) return;
      steps.push({ kind: "table", plan });
    }
  }
  return steps;
}
type Ref = { id: number; lines: number[] };
function index(text: string) {
  const refs = new Map<number, number[]>();
  let count = 0;
  for (const [i, line] of text.split(/\r\n?|\n/).entries()) {
    for (const m of line.matchAll(/(?<![A-Za-z0-9])T-(\d+)(?![A-Za-z0-9])/g)) {
      const id = Number(m[1]);
      if (++count > 20000 || !Number.isSafeInteger(id))
        throw Error("引用过多或编号超限");
      const rows = refs.get(id) ?? [];
      if (rows.at(-1) !== i + 1) rows.push(i + 1);
      refs.set(id, rows);
    }
  }
  return [...refs]
    .sort(([a], [b]) => a - b)
    .map(([id, lines]) => ({ id, lines }));
}
function compare(left: Ref[], right: Ref[]) {
  const a = new Set(left.map((x) => x.id)),
    b = new Set(right.map((x) => x.id));
  return {
    added: [...b].filter((x) => !a.has(x)),
    removed: [...a].filter((x) => !b.has(x)),
    common: [...a].filter((x) => b.has(x)),
  };
}
async function identity(root: string, path: string) {
  const file = await confined(root, path),
    s = await lstat(file, { bigint: true });
  if (!s.isFile() || s.nlink !== 1n || s.size > 4194304n)
    throw Error("文件类型或大小不支持");
  return { file, key: [s.dev, s.ino, s.size, s.ctimeNs, s.mtimeNs].join(":") };
}
type Source = { version: string; refs: Ref[]; lines: string[] };
function changes(a: Source, b: Source) {
  const queues = new Map<string, number[]>(),
    matched = new Set<number>(),
    added: number[] = [],
    moved: [number, number][] = [];
  for (let i = a.lines.length - 1; i >= 0; i--) {
    const hash = a.lines[i]!;
    const queue = queues.get(hash) ?? [];
    queue.push(i + 1);
    queues.set(hash, queue);
  }
  for (const [i, hash] of b.lines.entries()) {
    const old = queues.get(hash)?.pop();
    if (old === undefined) added.push(i + 1);
    else {
      matched.add(old);
      if (old !== i + 1) moved.push([old, i + 1]);
    }
  }
  return {
    addedLines: added,
    removedLines: a.lines.map((_, i) => i + 1).filter((x) => !matched.has(x)),
    shifted: moved,
  };
}
function ranges(xs: number[]) {
  const r: string[] = [];
  for (let i = 0; i < xs.length; i++) {
    const x = xs[i]!;
    while (xs[i + 1] === xs[i]! + 1) i++;
    r.push(x === xs[i] ? String(x) : x + "–" + xs[i]);
  }
  return r.join("、") || "无";
}

export class Workflows {
  private cache = new Map<string, Promise<Source>>();
  async reference(scope: string, dir: string, ask: string) {
    const m = /^对比任务引用 (\S+) 和 (\S+)[，,]查 T-(\d+)(?:[，,。]|$)/u.exec(
      ask,
    );
    if (!m || !Number.isSafeInteger(Number(m[3]))) return;
    const steps = compileWorkflow("对比任务引用 " + m[1] + " 和 " + m[2]);
    if (steps?.length !== 1 || steps[0]?.kind !== "diff") return;
    const r = await this.run(scope, dir, steps);
    const data = JSON.parse(r.json),
      id = Number(m[3]);
    const pair = [m[1]!, m[2]!].map((path) => {
      const d = data.sources[path];
      return {
        version: d.version.slice(0, 12),
        lines: (d.refs as Ref[]).find((x) => x.id === id)?.lines ?? [],
      };
    });
    const [left, right] = pair.map((x) => x.lines.length > 0);
    const label = left ? (right ? "共有" : "消失") : right ? "新增" : "无";
    return (
      "[本地流程] 当前两文档 T-" +
      id +
      " 引用分类为" +
      label +
      "，仅代表编号出现情况。旧、新版本及行号（各前8行）" +
      JSON.stringify(pair.map((x) => ({ ...x, lines: x.lines.slice(0, 8) })))
    );
  }
  reads = 0;
  constructor(private tables: TableEngine) {}
  async run(scope: string, dir: string, steps: Step[]) {
    const root = await realpath(dir);
    const paths = new Set(
      steps.flatMap((s) =>
        s.kind === "table"
          ? [s.plan.path]
          : s.kind === "index"
            ? [s.path]
            : [s.left, s.right],
      ),
    );
    const inputs = new Map<string, Awaited<ReturnType<typeof identity>>>();
    for (const p of paths) inputs.set(p, await identity(root, p));
    const docs = new Map<string, Source>();
    const read = async (p: string) => {
      if (docs.has(p)) return docs.get(p)!;
      const { file, key } = inputs.get(p)!;
      const k = JSON.stringify([scope, file, key]);
      let job = this.cache.get(k);
      if (!job) {
        if (this.cache.size >= 8)
          this.cache.delete(this.cache.keys().next().value!);
        job = (async () => {
          const fd = await open(file, "r");
          try {
            const s = await fd.stat({ bigint: true });
            if ([s.dev, s.ino, s.size, s.ctimeNs, s.mtimeNs].join(":") !== key)
              throw Error("文件变化");
            this.reads++;
            const bytes = await fd.readFile();
            if (bytes.length !== Number(s.size) || bytes.includes(0))
              throw Error("非文本或文件变化");
            const text = new TextDecoder("utf8", { fatal: true }).decode(bytes);
            const raw = text.split(/\r\n?|\n/);
            if (raw.at(-1) === "") raw.pop();
            if (raw.length > 50000) throw Error("行数过多");
            return {
              version: createHash("sha256").update(bytes).digest("hex"),
              refs: index(text),
              lines: raw.map((s) =>
                createHash("sha256").update(s).digest("hex"),
              ),
            };
          } finally {
            await fd.close();
          }
        })();
        this.cache.set(k, job);
      }
      try {
        const out = await job;
        docs.set(p, out);
        return out;
      } catch (e) {
        this.cache.delete(k);
        throw e;
      }
    };
    const results: unknown[] = [],
      summary: string[] = [];
    const lines = [
      "# 执行结果",
      "",
      "引用变化仅表示文档中出现或不再出现该编号，不代表任务状态。",
      "",
    ];
    const ids = (xs: number[]) => xs.map((x) => "T-" + x).join("、") || "无";
    for (const [i, s] of steps.entries()) {
      lines.push("## 步骤 " + (i + 1), "");
      if (s.kind === "table") {
        const r = await this.tables.run(scope, root, s.plan);
        results.push({ ...s, ...r });
        summary.push("统计 " + r.values.length + " 组");
        lines.push(
          "来源 SHA256 " + r.version,
          "",
          "    " + JSON.stringify([r.columns, ...r.values]),
          "",
        );
      } else if (s.kind === "index") {
        const d = await read(s.path);
        results.push({ ...s, ids: d.refs.map((x) => x.id) });
        summary.push("索引 " + d.refs.length + " 个编号");
        lines.push(ids(d.refs.map((x) => x.id)), "");
      } else {
        const left = await read(s.left),
          right = await read(s.right);
        if (s.kind === "changes") {
          const delta = changes(left, right);
          results.push({ ...s, ...delta });
          summary.push(
            "新增 " +
              delta.addedLines.length +
              " 行，移除 " +
              delta.removedLines.length +
              " 行",
          );
          lines.push(
            "旧文 " + s.left + " → 新文 " + s.right,
            "",
            "按完整行内容匹配，重复行按出现顺序配对。行号位移含插入导致的顺延。",
            "",
            "新文新增行 " + ranges(delta.addedLines),
            "",
            "旧文移除行 " + ranges(delta.removedLines),
            "",
            "位置变化 " + delta.shifted.length + " 行，见 JSON。",
            "",
          );
          continue;
        }
        const d = compare(left.refs, right.refs);
        results.push({ ...s, ...d });
        summary.push(
          "新增 " +
            d.added.length +
            "，消失 " +
            d.removed.length +
            "，共有 " +
            d.common.length,
        );
        lines.push(
          "旧文 " + s.left + " → 新文 " + s.right,
          "",
          "新增 " + ids(d.added),
          "",
          "消失 " + ids(d.removed),
          "",
          "共有 " + ids(d.common),
          "",
        );
      }
    }
    for (const [p, d] of docs) {
      lines.push(
        "## " + p.replace(/_/g, "\\_"),
        "",
        "SHA256 " + d.version,
        "",
        ...d.refs.map((x) => "- T-" + x.id + " 行 " + x.lines.join(", ")),
        "",
      );
    }
    const json = JSON.stringify({
        schema: 1,
        results,
        sources: Object.fromEntries(
          [...docs].map(([p, { version, refs }]) => [p, { version, refs }]),
        ),
      }),
      md = lines.join("\n");
    if (Buffer.byteLength(json) + Buffer.byteLength(md) > 4194304)
      throw Error("输出过大");
    for (const [p, s] of inputs) {
      const now = await identity(root, p);
      if (now.key !== s.key || now.file !== s.file)
        throw Error("输入变化，请重试");
    }
    return { json, md, summary: summary.join("；") };
  }
}
