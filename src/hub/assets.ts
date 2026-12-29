import { createHash } from "node:crypto";
import { lstat, readdir, open, realpath } from "node:fs/promises";
import { join, resolve, relative, isAbsolute, extname } from "node:path";
import type { Task } from "../shared/types.js";
import type { Store } from "./store.js";

type Stamp = NonNullable<Task["fileChecks"]>[number];
const skip =
  /^(?:\.|node_modules$|__pycache__$|\.?env(?:\.|$)|credentials(?:\.|$)|id_rsa|.*\.(?:pem|key|pfx|p12)$)/i;
function safe(s: string) {
  const path = s.trim().replaceAll("\\", "/").replace(/^\.\//, "");
  if (
    !path ||
    path.length > 480 ||
    path
      .split("/")
      .some(
        (x) =>
          !x ||
          skip.test(x) ||
          /[\x00-\x1F<>:"|?*]|[ .]$/.test(x) ||
          /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(x),
      )
  )
    throw Error("仅支持项目内普通文件，请写明确相对路径");
  return path;
}
export function assetTerms(text: string, name: string) {
  const value = text.trim();
  const ask = value.startsWith("@" + name + " ")
    ? value.slice(name.length + 2).trimStart()
    : value;
  const list =
    /^(?:查成果|查文件|assets)\s*[:：]\s*([^。；;！!？?\n]{1,600})(?=[。；;！!？?\n]|$)/i.exec(
      ask,
    )?.[1];
  if (!list) return [];
  const items = list.split(/[、，,]/).map((s) => s.trim());
  return items.length <= 6 && items.every((s) => /\.[a-z0-9]{1,10}$/i.test(s))
    ? items
    : [];
}
export function declarations(text: string) {
  const out: { path: string; input: boolean; expected?: string }[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*@(output|input)\b\s*(.*)$/i.exec(line);
    const plain =
      /^\s*(?:必须存在|必须提交|须提交|须有)\s*[\x60"]?([^\s，、。；\x60"]+\.[a-z0-9]{1,10})[\x60"]?[。]?\s*$/i.exec(
        line,
      );
    if (!m && !plain) continue;
    const value = m ? m[2]! : plain![1]!;
    const [path, expected, ...extra] = value.split(/\s+sha256=/i);
    if (
      extra.length ||
      (expected !== undefined && !/^[a-f0-9]{64}$/i.test(expected))
    )
      throw Error("SHA-256 应为 64 位十六进制");
    out.push({
      path: safe(path!),
      input: m?.[1]?.toLowerCase() === "input",
      expected: expected?.toLowerCase(),
    });
  }
  if (out.length > 32) throw Error("每卡最多声明 32 个文件");
  return out;
}
export async function confined(root: string, path: string) {
  let file = root;
  for (const part of safe(path).split("/")) {
    file = join(file, part);
    const stat = await lstat(file);
    if (stat.isSymbolicLink()) throw Error("不能使用链接");
  }
  const rel = relative(root, await realpath(file));
  if (isAbsolute(rel) || rel.startsWith("..")) throw Error("超出项目目录");
  return file;
}
export async function stamp(
  root: string,
  d: { path: string; input: boolean; expected?: string },
): Promise<Stamp> {
  try {
    const file = await confined(root, d.path);
    const meta = await lstat(file);
    if (!meta.isFile() || meta.nlink !== 1) throw Error("须为独立普通文件");
    const h = await open(file, "r");
    try {
      const s = await h.stat();
      if (!s.size) throw Error("空文件");
      if (s.ino !== meta.ino || s.dev !== meta.dev) throw Error("文件已替换");
      const bytes = async (start: number, n: number) => {
        const b = Buffer.alloc(n);
        const { bytesRead } = await h.read(b, 0, n, start);
        return b.subarray(0, bytesRead);
      };
      const head = await bytes(0, 1024),
        tail = await bytes(Math.max(0, s.size - 1024), 1024);
      const ext = extname(file).toLowerCase();
      if (
        ext === ".pdf" &&
        (!head.subarray(0, 5).equals(Buffer.from("%PDF-")) ||
          !tail.includes("%%EOF"))
      )
        throw Error("PDF 文件头或结尾无效");
      if (
        ext === ".png" &&
        (!head.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")) ||
          head.toString("ascii", 12, 16) !== "IHDR" ||
          !tail
            .subarray(-12)
            .equals(Buffer.from("0000000049454e44ae426082", "hex")))
      )
        throw Error("PNG 文件头或结尾无效");
      if (
        [".docx", ".xlsx", ".pptx", ".zip"].includes(ext) &&
        head.readUInt32LE(0) !== 0x04034b50
      )
        throw Error("ZIP 容器头无效");
      if ([".docx", ".xlsx", ".pptx", ".zip"].includes(ext)) {
        const end = await bytes(Math.max(0, s.size - 65557), 65557);
        let valid = false;
        for (let i = end.length - 22; i >= 0; i--) {
          if (
            end.readUInt32LE(i) !== 0x06054b50 ||
            i + 22 + end.readUInt16LE(i + 20) !== end.length
          )
            continue;
          const offset = end.readUInt32LE(i + 16),
            length = end.readUInt32LE(i + 12);
          if (offset === 0xffffffff || length === 0xffffffff) {
            valid = i >= 20 && end.readUInt32LE(i - 20) === 0x07064b50;
          } else if (
            length >= 46 &&
            offset + length <= s.size - end.length + i
          ) {
            valid = (await bytes(offset, 4)).readUInt32LE(0) === 0x02014b50;
          }
          if (valid) break;
        }
        if (!valid) throw Error("ZIP 中央目录缺失或文件被截断");
      }
      if (
        [".csv", ".tsv"].includes(ext) &&
        (!head.toString().trim() ||
          /^\s*<(?:!doctype html|html)/i.test(head.toString()))
      )
        throw Error("表格为空或内容为网页");
      const hash = createHash("sha256");
      for await (const chunk of h.createReadStream({
        start: 0,
        autoClose: false,
        highWaterMark: 1024 * 1024,
      }))
        hash.update(chunk);
      const sha256 = hash.digest("hex");
      const after = await lstat(file);
      if (
        after.ctimeMs !== s.ctimeMs ||
        after.size !== s.size ||
        after.ino !== s.ino
      )
        throw Error("检查期间文件发生变化");
      if (d.expected && sha256 !== d.expected) throw Error("指定版本不符");
      return {
        path: d.path,
        input: d.input,
        sha256,
        size: s.size,
        mtime: s.mtimeMs,
      };
    } finally {
      await h.close();
    }
  } catch (e) {
    throw Error(
      d.path +
        " · " +
        ((e as NodeJS.ErrnoException).code ?? (e as Error).message),
    );
  }
}
export async function checkFiles(
  dir: string,
  acceptance: string,
  previous?: Stamp[],
) {
  const defs = declarations(acceptance);
  if (!defs.length && !previous?.length) return [];
  const root = await realpath(dir);
  const rows: Stamp[] = [];
  // One bounded pass reports independent failures together, in declaration order.
  const failures: string[] = [];
  let cursor = 0;
  const next = async () => {
    while (cursor < defs.length) {
      const i = cursor++;
      try {
        const row = await stamp(root, defs[i]!);
        if (
          previous &&
          !previous.some(
            (p) =>
              p.path === row.path &&
              p.input === row.input &&
              p.sha256 === row.sha256,
          )
        )
          throw Error(row.path + " · 文件版本已改变，请退回后重新提交");
        rows[i] = row;
      } catch (error) {
        failures[i] = (error as Error).message;
      }
    }
  };
  await Promise.all([next(), next()]);
  const problems = failures.filter(Boolean);
  if (problems.length)
    throw Error(
      problems.slice(0, 8).join("\n") +
        (problems.length > 8
          ? "\n另有 " + (problems.length - 8) + " 项异常"
          : ""),
    );
  if (previous && previous.length !== rows.length)
    throw Error("文件清单已变化，请重新提交");
  for (const row of rows) {
    const now = await lstat(await confined(root, row.path));
    if (now.size !== row.size || now.mtimeMs !== row.mtime)
      throw Error(row.path + " · 文件在验收期间发生变化");
  }
  return rows;
}
export async function checkParents(store: Store, root: string, task: Task) {
  const seen = new Set<string>();
  const parents: Task[] = [];
  const versions: Record<string, string> = {};
  const visit = (row: Task) => {
    for (const id of row.dependsOn ?? []) {
      const p = store.getTask(id);
      if (
        !p ||
        p.groupId !== task.groupId ||
        p.cancelled ||
        p.status !== "done"
      )
        throw Error("前置任务尚未完成");
      const digest = createHash("sha256")
        .update(
          JSON.stringify(p.fileChecks?.map((f) => [f.path, f.sha256])) ?? "",
        )
        .digest("hex");
      if (row.parentVersions?.[id] && row.parentVersions[id] !== digest)
        throw Error(p.code + " 前置成果已换版，请重新验收");
      if (row === task && p.fileChecks?.length) versions[id] = digest;
      if (seen.has(id)) continue;
      seen.add(id);
      parents.push(p);
      if (p.parentVersions) visit(p);
    }
  };
  visit(task);
  for (const p of parents) {
    if (!p || p.cancelled || p.status !== "done")
      throw Error("前置任务尚未完成");
    if (p.fileChecks?.length) {
      try {
        await checkFiles(root, p.acceptance, p.fileChecks);
      } catch (e) {
        if (p.topicId !== task.topicId)
          throw Error("前置任务 " + p.code + " 文件已失效");
        throw e;
      }
    }
  }
  for (const p of parents)
    if (p && JSON.stringify(store.getTask(p.id)) !== JSON.stringify(p))
      throw Error("前置任务已变化");
  return versions;
}
type Entry = { path: string; size: number; mtime: number };
export async function scan(dir: string) {
  const root = await realpath(dir);
  const rows: Entry[] = [];
  let visited = 0;
  async function walk(prefix: string) {
    const files = await readdir(join(root, prefix), { withFileTypes: true });
    if ((visited += files.length) > 60000)
      throw Error("项目过大，请用明确路径验收");
    for (const f of files) {
      if (f.isSymbolicLink() || skip.test(f.name)) continue;
      const path = prefix + f.name;
      if (f.isDirectory()) await walk(path + "/");
      else if (f.isFile()) {
        const s = await lstat(join(root, path));
        if (s.isFile() && s.nlink === 1)
          rows.push({ path, size: s.size, mtime: s.mtimeMs });
      }
    }
  }
  await walk("");
  return rows;
}
const pending = new Map<string, Promise<Entry[]>>();
// Share only the synchronous index refresh for callers awaiting the very same
// scan. Visibility, task versions and acceptance checks remain caller-specific.
const indexed = new WeakMap<Entry[], WeakMap<Store, Set<string>>>();
function refreshIndex(store: Store, groupId: string, files: Entry[]) {
  let stores = indexed.get(files);
  if (!stores) indexed.set(files, (stores = new WeakMap()));
  let groups = stores.get(store);
  if (!groups) stores.set(store, (groups = new Set()));
  if (groups.has(groupId)) return;
  const db = store.db;
  db.exec("SAVEPOINT refresh_files");
  try {
    const put = db.prepare(
      "INSERT INTO project_files(group_id,path,basename,bytes,mtime) VALUES (?,?,?,?,?)",
    );
    const old = new Map(
      (
        db
          .prepare(
            "SELECT path,bytes AS size,mtime FROM project_files WHERE group_id=?",
          )
          .all(groupId) as Entry[]
      ).map((f) => [f.path, f]),
    );
    const remove = db.prepare(
      "DELETE FROM project_files WHERE group_id=? AND path=?",
    );
    for (const f of files) {
      const prior = old.get(f.path);
      old.delete(f.path);
      if (prior?.size === f.size && prior.mtime === f.mtime) continue;
      if (prior) remove.run(groupId, f.path);
      put.run(
        groupId,
        f.path,
        f.path.split("/").pop()!.toLowerCase(),
        f.size,
        f.mtime,
      );
    }
    for (const path of old.keys()) remove.run(groupId, path);
    db.exec("RELEASE refresh_files");
  } catch (e) {
    db.exec("ROLLBACK TO refresh_files; RELEASE refresh_files");
    throw e;
  }
  groups.add(groupId);
}
export async function lookupAssets(
  store: Store,
  groupId: string,
  topicId: string,
  queries: string[],
  valid: () => boolean,
) {
  const dir = store.getGroup(groupId)!.rootDir;
  const terms = queries.map(safe);
  let job = pending.get(dir);
  if (!job) {
    job = scan(dir).finally(() => pending.delete(dir));
    pending.set(dir, job);
  }
  const files = await job;
  if (!valid() || store.getGroup(groupId)?.rootDir !== dir)
    throw Error("项目已切换");
  const db = store.db;
  refreshIndex(store, groupId, files);
  const tasks = store
    .listTasks(groupId)
    .filter(
      (t) => t.topicId === topicId && !t.cancelled && t.fileChecks?.length,
    )
    .sort((a, b) => b.updatedAt - a.updatedAt);
  const history = db.prepare(
    "SELECT digest,recorded,task_id FROM project_versions WHERE group_id=? AND topic_id=? AND path=? ORDER BY id DESC LIMIT 3",
  );
  const versions = (path: string) =>
    history.all(groupId, topicId, path).map((v) => ({
      sha256: v.digest,
      at: v.recorded,
      source: store.getTask(String(v.task_id))?.code,
    }));
  const checked = new Map<string, string>();
  const results = [];
  for (const query of terms) {
    const rows = db
      .prepare(
        "SELECT path,bytes AS size,mtime FROM project_files WHERE group_id=? AND basename=? ORDER BY path",
      )
      .all(groupId, query.split("/").pop()!.toLowerCase()) as Entry[];
    const exact = rows.filter((f) => f.path === query);
    const matches = query.includes("/") && exact.length ? exact : rows;
    const state = !matches.length
      ? "missing"
      : matches.length > 1
        ? "ambiguous"
        : query.includes("/") && !exact.length
          ? "candidate"
          : "found";
    const items = [];
    for (const f of matches.slice(0, 5)) {
      const source = tasks.find((t) =>
        t.fileChecks!.some((x) => !x.input && x.path === f.path),
      );
      const recorded = source?.fileChecks?.find(
        (x) => !x.input && x.path === f.path,
      );
      let status = "unverified";
      if (source && checked.has(source.id)) status = checked.get(source.id)!;
      else if (recorded && source) {
        try {
          await checkFiles(dir, source.acceptance, source.fileChecks);
          await checkParents(store, dir, source);
          status = source.status === "done" ? "verified" : "pending";
        } catch {
          status = "stale";
        }
        checked.set(source.id, status);
      }
      const prior = versions(f.path);
      if (!recorded && prior.length) status = "superseded";
      items.push({
        path: f.path,
        versions: prior.length ? prior : undefined,
        bytes: f.size,
        modified: f.mtime,
        status,
        source: source?.code,
        sha256: recorded?.sha256,
        inputs: source?.fileChecks
          ?.filter((x) => x.input)
          .map((x) => x.path)
          .slice(0, 5),
        dependsOn: source?.dependsOn?.map((id) => store.getTask(id)?.code),
      });
    }
    results.push({
      query,
      state,
      count: matches.length,
      items,
      previous:
        !exact.length && versions(query).length ? versions(query) : undefined,
    });
  }
  if (!valid() || store.getGroup(groupId)?.rootDir !== dir)
    throw Error("项目已切换");
  return results;
}
