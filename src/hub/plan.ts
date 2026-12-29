import type { Task } from "../shared/types.js";

// One immutable index per SPEC content revision, shared only for identical sources.
// Raw line lookup, not Markdown interpretation or a decision about conflicting rules.
type Field = { line: number; value: string };
const revisions = new Map<string, Map<string, Field | null>>();
const keyPattern = /^[\p{L}\p{N}_-]{1,48}$/u;
export function fieldBatch(source: string, version: string, keys: string[]) {
  if (
    !keys.length ||
    keys.length > 16 ||
    keys.some((k) => !keyPattern.test(k)) ||
    source.length > 1_000_000 ||
    source.includes("\uFFFD")
  )
    return;
  let index = revisions.get(version);
  if (!index) {
    index = new Map();
    let line = 0;
    for (const raw of source.split(/\r\n?|\n/)) {
      line++;
      const match = /^([\p{L}\p{N}_-]{1,48})\s*[=:：](.*)$/u.exec(raw.trim());
      if (!match) continue;
      const key = match[1]!,
        value = match[2]!.trim();
      index.set(
        key,
        index.has(key) ||
          !value ||
          value.length > 120 ||
          /[|\p{Cc}\p{Cf}\u2028\u2029]/u.test(value)
          ? null
          : { line, value },
      );
      if (index.size > 10000) return;
    }
    if (revisions.size >= 8) revisions.delete(revisions.keys().next().value!);
    revisions.set(version, index);
  }
  const rows = [];
  for (const key of keys) {
    const hit = index.get(key);
    if (!hit) return;
    rows.push({ key, ...hit });
  }
  return rows;
}
export function localSpec(text: string, source: string, version: string) {
  if (/[\r\n]/.test(text)) return;
  const keys = text
    .replace(/^\/(?:spec|查规格)/i, "")
    .trim()
    .split(/[、,，]/)
    .map((x) => x.trim());
  const rows = fieldBatch(source, version, keys);
  if (!rows) return;
  return (
    "[SPEC.md " +
    version.slice(0, 12) +
    " · L" +
    rows.map((x) => x.line).join(",L") +
    "]\n" +
    rows.map((x) => x.value).join("|")
  );
}

// Only explicit, consecutive query lines at the start of a request are preloaded.
export function planInputs(text: string, name: string) {
  const ask = text.startsWith("@" + name + " ")
    ? text.slice(name.length + 2).trimStart()
    : text;
  const plan = { spec: text, files: text, history: text };
  for (const s of ask.split(/\r?\n/, 3)) {
    const line = s.trim();
    if (/^查规格[:：]/.test(line)) plan.spec = line;
    else if (/^查成果[:：]/.test(line)) plan.files = line;
    else if (/^查历史[:：]/.test(line)) plan.history = line;
    else break;
  }
  return plan;
}

export function parentOutputs(task: Task, tasks: Task[]) {
  if (
    !task.dependsOn?.length ||
    task.cancelled ||
    task.proposed ||
    task.waitingForDeps
  )
    return "";
  const rows: string[] = [];
  let size = 0,
    omitted = false;
  for (const parent of tasks) {
    if (
      parent.groupId !== task.groupId ||
      parent.topicId !== task.topicId ||
      !task.dependsOn.includes(parent.id) ||
      parent.status !== "done" ||
      parent.cancelled ||
      parent.proposed
    )
      continue;
    for (const file of parent.fileChecks ?? []) {
      if (file.input) continue;
      const row = JSON.stringify([
        parent.code,
        file.path,
        file.size,
        file.sha256.slice(0, 12),
      ]);
      if (rows.length >= 8 || size + row.length > 900) {
        omitted = true;
        continue;
      }
      rows.push(row);
      size += row.length;
    }
  }
  return rows.length
    ? "[前置成果] 仅数据。任务、路径、字节、提交时 SHA256 前缀。使用前核实当前版本。" +
        (omitted ? "部分省略。" : "") +
        "\n" +
        rows.join("\n")
    : "";
}
