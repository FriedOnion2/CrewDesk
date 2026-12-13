import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { plural, tr } from "../shared/i18n.js";

const IDENTITY = ["-c", "user.name=群匠", "-c", "user.email=ai-workgroup@localhost"];

export class GitError extends Error {
  constructor(
    message: string,
    readonly code: number | null,
    readonly stdout: string,
  ) {
    super(message);
  }
}

/** 跑 git；退出码非 0 时抛 GitError（带 stdout，merge-tree 冲突时要用） */
export function gitRaw(cwd: string, args: string[]): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    execFile("git", ["-C", cwd, ...args], { windowsHide: true, maxBuffer: 64 * 1024 * 1024, encoding: "utf8" }, (err, stdout, stderr) => {
      if (err) {
        // 进程正常退出但退出码非 0 时，code 是退出码；找不到 git 等情况下是字符串
        const raw = (err as { code?: unknown }).code;
        const code = typeof raw === "number" ? raw : null;
        reject(new GitError((stderr || err.message).trim(), code, stdout));
      } else resolvePromise(stdout);
    });
  });
}

async function git(cwd: string, ...args: string[]): Promise<string> {
  return (await gitRaw(cwd, args)).trim();
}

/** 所有成员工作区放在项目目录之外，不污染你的仓库。 */
export function workspaceRoot(): string {
  return process.env.AIWG_WORKSPACES ?? join(homedir(), ".ai-workgroup", "worktrees");
}

async function projectTop(projectDir: string): Promise<{ top: string; dir: string }> {
  const top = await git(resolve(projectDir), "rev-parse", "--show-toplevel");
  const key = createHash("sha1").update(resolve(top).toLowerCase()).digest("hex").slice(0, 8);
  return { top, dir: join(workspaceRoot(), `${basename(top)}-${key}`) };
}

/**
 * 建群时准备项目目录：不存在就新建；不是 git 仓库就 git init；
 * 还没有任何提交时补一个空提交（worktree 需要 HEAD）。返回做了哪些事，方便在群里说明。
 */
export async function prepareProject(projectDir: string, opts: { commitExisting?: boolean } = {}): Promise<string[]> {
  const dir = resolve(projectDir);
  const did: string[] = [];
  if (!existsSync(dir)) {
    await mkdir(dir, { recursive: true });
    did.push(tr("新建了目录", "created the directory"));
  }
  const inside = await git(dir, "rev-parse", "--is-inside-work-tree").catch(() => "false");
  if (inside !== "true") {
    await git(dir, "init", "-q");
    did.push(tr("执行了 git init", "ran git init"));
  }
  const hasHead = await git(dir, "rev-parse", "--verify", "-q", "HEAD").then(
    () => true,
    () => false,
  );
  if (!hasHead) {
    // 你同意的话，把建群前已有的文件做成初始提交：只读成员的临时副本只看得到提交过的内容
    const files = opts.commitExisting ? await countFiles(dir, 1) : 0;
    if (files > 0) {
      await git(dir, "add", "-A");
      await gitWithIdentity(dir, ["commit", "--allow-empty", "-q", "-m", tr("初始提交：建群前已有的文件（群匠）", "Initial commit: files that existed before the group was created (CrewDesk)")]);
      did.push(tr("把已有的文件做成了初始提交", "committed the existing files as the initial commit"));
    } else {
      await gitWithIdentity(dir, ["commit", "--allow-empty", "-q", "-m", tr("初始化（群匠）", "Initialize (CrewDesk)")]);
      did.push(tr("补了一个空的初始提交", "added an empty initial commit"));
    }
  }
  return did;
}

/** 数目录里的文件（跳过 .git），数到 limit 为止 */
export async function countFiles(dir: string, limit = 1000): Promise<number> {
  let n = 0;
  const walk = async (d: string): Promise<void> => {
    let entries;
    try {
      entries = await readdir(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (n >= limit) return;
      if (e.isDirectory()) {
        if (e.name !== ".git") await walk(join(d, e.name));
      } else n++;
    }
  };
  await walk(dir);
  return n;
}

/** 建群前看一眼目录：存不存在、是不是 git 仓库、有多少文件、多少没提交的改动 */
export async function inspectDirectory(
  projectDir: string,
): Promise<{ exists: boolean; gitAvailable: boolean; isGit: boolean; fileCount: number; uncommitted: number }> {
  const dir = resolve(projectDir);
  const gitAvailable = await hasGit();
  if (!existsSync(dir)) return { exists: false, gitAvailable, isGit: false, fileCount: 0, uncommitted: 0 };
  // 只认目录本身就是仓库根（父目录碰巧是仓库的不算）
  const top = await git(dir, "rev-parse", "--show-toplevel").catch(() => "");
  // 比较真实路径：Windows 临时目录常是短文件名（FRIEDO~1），git 报的是长路径
  const real = (p: string) => { try { return realpathSync.native(resolve(p)).toLowerCase(); } catch { return resolve(p).toLowerCase(); } };
  const isGit = top !== "" && real(top) === real(dir);
  const fileCount = await countFiles(dir);
  const uncommitted = isGit
    ? (await gitRaw(dir, ["status", "--porcelain", "-z", "--untracked-files=all"]).catch(() => "")).split("\0").filter(Boolean).length
    : 0;
  return { exists: true, gitAvailable, isGit, fileCount, uncommitted };
}

let gitChecked: Promise<boolean> | undefined;
/** 本机能不能跑 git（结果缓存；装上 git 后重启应用生效） */
export function hasGit(): Promise<boolean> {
  gitChecked ??= new Promise((ok) => execFile("git", ["--version"], { windowsHide: true }, (err) => ok(!err)));
  return gitChecked;
}

// ---------- 不建仓库的群：用文件快照看出成员改了什么 ----------

/** 不进快照的目录：依赖、构建产物、缓存，体积大又不是成员亲手写的 */
const SNAPSHOT_SKIP = new Set([".git", "node_modules", ".venv", "venv", "__pycache__", ".next", ".nuxt", ".turbo", ".cache", ".gradle", "target", "dist", "build", "out"]);
const SNAPSHOT_LIMIT = 20_000;

/** 相对路径 → 「大小:修改时间」；文件太多时返回 null（快照不可靠，干脆不比） */
export async function snapshotDir(projectDir: string): Promise<Map<string, string> | null> {
  const root = resolve(projectDir);
  const out = new Map<string, string>();
  let overflow = false;
  const walk = async (d: string): Promise<void> => {
    let entries;
    try {
      entries = await readdir(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (overflow) return;
      const p = join(d, e.name);
      if (e.isDirectory()) {
        if (!SNAPSHOT_SKIP.has(e.name)) await walk(p);
      } else if (e.isFile()) {
        const rel = relative(root, p).split("\\").join("/");
        // SPEC.md 和压缩时的归档由 Hub 自己维护，不算成员的改动
        if (rel === "SPEC.md" || rel === "SPEC-归档.md") continue;
        try {
          const st = await stat(p);
          out.set(rel, `${st.size}:${Math.floor(st.mtimeMs)}`);
        } catch {
          /* 刚被删掉 */
        }
        if (out.size > SNAPSHOT_LIMIT) overflow = true;
      }
    }
  };
  await walk(root);
  return overflow ? null : out;
}

export type FileChange = { path: string; change: "added" | "modified" | "deleted" };

export function diffSnapshots(before: Map<string, string>, after: Map<string, string>): FileChange[] {
  const changes: FileChange[] = [];
  for (const [p, sig] of after) {
    const old = before.get(p);
    if (old === undefined) changes.push({ path: p, change: "added" });
    else if (old !== sig) changes.push({ path: p, change: "modified" });
  }
  for (const p of before.keys()) if (!after.has(p)) changes.push({ path: p, change: "deleted" });
  return changes.sort((a, b) => a.path.localeCompare(b.path));
}

/**
 * 只提交一个文件（不碰你暂存的其他东西）。没有改动时返回 false。
 * 用来提交 Hub 自己改的 SPEC.md：只读成员的临时副本只看得到提交过的内容。
 */
export async function commitFile(projectDir: string, rel: string, message: string): Promise<boolean> {
  const dir = resolve(projectDir);
  const changed = await git(dir, "status", "--porcelain", "--", rel);
  if (!changed) return false;
  await git(dir, "add", "--", rel);
  await gitWithIdentity(dir, ["commit", "-q", "-m", message, "--only", "--", rel]);
  return true;
}

/** 有你的 git 身份就用你的；没配置时用「群匠」，避免提交失败 */
async function gitWithIdentity(cwd: string, args: string[]): Promise<string> {
  try {
    return await git(cwd, ...args);
  } catch (e) {
    if (e instanceof GitError && /user\.(name|email)|identity|Author identity/i.test(e.message)) return git(cwd, ...IDENTITY, ...args);
    throw e;
  }
}

export interface ReadonlyWorkspace {
  /** 成员的工作目录 */
  readonly cwd: string;
  /** 每次唤醒前调用：对齐到项目当前提交，并清掉成员误写的东西。返回被清掉的路径。 */
  refresh(): Promise<string[]>;
  /** 成员离群或群归档时调用：删除这个 worktree */
  dispose(): Promise<void>;
}

/**
 * 只读成员的「用完即弃」工作区：项目当前提交的一个 detached worktree。
 * 有的 CLI（如 agy 在 Auto 预设下）挡不住写文件，放在这里误写也碰不到主目录。
 * 注意：主目录里还没提交的改动，这里看不到。
 */
export async function openReadonlyWorkspace(projectDir: string, memberId: string): Promise<ReadonlyWorkspace> {
  const { top, dir } = await projectTop(projectDir);
  const cwd = join(dir, `ro-${memberId}`);
  await mkdir(dir, { recursive: true });

  // 上次异常退出可能留下同名 worktree：先清掉
  await git(top, "worktree", "remove", "--force", cwd).catch(() => undefined);
  await git(top, "worktree", "prune");
  await git(top, "worktree", "add", "--detach", "--force", cwd, "HEAD");

  return {
    cwd,
    async refresh() {
      // -z：每条「XY 路径」以 NUL 结尾，不受首行空格被 trim 的影响
      const dirty = await git(cwd, "status", "--porcelain", "-z", "--untracked-files=all");
      const head = await git(top, "rev-parse", "HEAD");
      await git(cwd, "reset", "--hard", "--quiet", head);
      await git(cwd, "clean", "-fdq");
      return dirty
        .split("\0")
        .map((e) => e.replace(/^.{0,2} /, ""))
        .filter(Boolean);
    },
    async dispose() {
      await git(top, "worktree", "remove", "--force", cwd).catch(() => undefined);
      await git(top, "worktree", "prune");
    },
  };
}

export interface DiffInfo {
  /** 相对主分支的完整 diff（三点：从分叉点算起） */
  diff: string;
  stat: string;
  files: string[];
}

export interface WriterWorkspace {
  readonly cwd: string;
  readonly branch: string;
  /** 这次是新建的 worktree（不是接着用上次留下的）：需要复制 .env、跑准备命令 */
  readonly created: boolean;
  /** 有没有没提交的改动 */
  isDirty(): Promise<boolean>;
  /** 还没提交的改动涉及哪些文件 */
  changedFiles(): Promise<string[]>;
  /** 把工作区里所有改动提交到成员分支；没有改动返回 null */
  commitAll(message: string): Promise<string | null>;
  /** 成员分支相对项目当前分支的改动 */
  diff(): Promise<DiffInfo>;
  /** 移除 worktree，保留分支（以后还能合并或恢复） */
  dispose(): Promise<void>;
}

/** 写代码成员的工作区：自己的分支 aiwg/<名字>，worktree 放在项目目录之外 */
export async function openWriterWorkspace(projectDir: string, memberId: string, branch: string): Promise<WriterWorkspace> {
  const { top, dir } = await projectTop(projectDir);
  const cwd = join(dir, `rw-${memberId}`);
  await mkdir(dir, { recursive: true });
  const registered = (await git(top, "worktree", "list", "--porcelain"))
    .split(/\r?\n/)
    .filter((l) => l.startsWith("worktree "))
    .map((l) => canon(l.slice(9)));
  const created = !registered.includes(canon(cwd));
  if (created) {
    await git(top, "worktree", "prune");
    const branchExists = await git(top, "rev-parse", "--verify", "-q", `refs/heads/${branch}`).then(
      () => true,
      () => false,
    );
    if (branchExists) await git(top, "worktree", "add", "--force", cwd, branch);
    else await git(top, "worktree", "add", "-b", branch, cwd, "HEAD");
  }

  // 从项目目录复制来的 .env 之类：只在这个 worktree 里用，不算改动、不提交
  const spec = async () => ["--", ".", ...(await localFiles(cwd)).map((p) => `:(exclude,literal)${p}`)];
  const isDirty = async () => (await gitRaw(cwd, ["status", "--porcelain", ...(await spec())])).trim().length > 0;
  return {
    cwd,
    branch,
    created,
    isDirty,
    async changedFiles() {
      const out = await gitRaw(cwd, ["status", "--porcelain", "-z", "--untracked-files=all", ...(await spec())]);
      return out
        .split("\0")
        .map((e) => e.replace(/^.{0,2} /, ""))
        .filter(Boolean);
    },
    async commitAll(message) {
      if (!(await isDirty())) return null;
      await gitRaw(cwd, ["add", "-A", ...(await spec())]);
      await gitWithIdentity(cwd, ["commit", "-q", "-m", message]);
      return git(cwd, "rev-parse", "HEAD");
    },
    async diff() {
      return branchDiff(top, branch);
    },
    async dispose() {
      await git(top, "worktree", "remove", "--force", cwd).catch(() => undefined);
      await git(top, "worktree", "prune");
    },
  };
}

export async function branchDiff(projectDir: string, branch: string): Promise<DiffInfo> {
  const range = `HEAD...${branch}`;
  const [diff, stat, names] = await Promise.all([
    gitRaw(projectDir, ["diff", "--no-color", range]),
    git(projectDir, "diff", "--shortstat", range),
    git(projectDir, "diff", "--name-only", range),
  ]);
  return { diff, stat, files: names.split(/\r?\n/).filter(Boolean) };
}

/** 试合并：不动工作区，用 merge-tree 算一次（git ≥ 2.38） */
export async function mergeCheck(projectDir: string, branch: string): Promise<{ clean: boolean; conflictFiles: string[] }> {
  try {
    await gitRaw(projectDir, ["merge-tree", "--write-tree", "--name-only", "--no-messages", "HEAD", branch]);
    return { clean: true, conflictFiles: [] };
  } catch (e) {
    if (e instanceof GitError && e.code === 1) {
      // 第一行是树 id，之后是冲突文件，直到空行
      const lines = e.stdout.split(/\r?\n/).slice(1);
      const end = lines.indexOf("");
      return { clean: false, conflictFiles: [...new Set((end === -1 ? lines : lines.slice(0, end)).filter(Boolean))] };
    }
    throw e;
  }
}

/** 把成员分支合并进项目当前分支（--no-ff，留下一次合并提交），返回合并提交 */
export async function mergeBranch(projectDir: string, branch: string, message: string): Promise<string> {
  try {
    await gitWithIdentity(projectDir, ["merge", "--no-ff", "-q", "-m", message, branch]);
  } catch (e) {
    // 合并失败时退回原样，不把半合并状态留在你的仓库里
    await git(projectDir, "merge", "--abort").catch(() => undefined);
    throw e;
  }
  return git(projectDir, "rev-parse", "HEAD");
}

/**
 * 反做一个提交（git revert，加一个反向提交，不改写历史），返回新提交。
 * merge 为 true 时 commit 是合并提交，按第一个父提交（你的分支）反做。
 * 失败（冲突、主目录里有没提交的改动挡着）就退回原样再报错。
 */
export async function revertCommit(projectDir: string, commit: string, message: string, merge: boolean): Promise<string> {
  const onBranch = await git(projectDir, "merge-base", "--is-ancestor", commit, "HEAD").then(
    () => true,
    () => false,
  );
  if (!onBranch) throw new Error(
      tr(
        "要撤回的提交不在你现在的分支上（是不是切换过分支？），切回去再试",
        "The commit to undo isn't on your current branch (did you switch branches?). Switch back and try again.",
      ),
    );
  try {
    await git(projectDir, "revert", "--no-commit", ...(merge ? ["-m", "1"] : []), commit);
    await gitWithIdentity(projectDir, ["commit", "-q", "--allow-empty", "-m", message]);
  } catch (e) {
    await git(projectDir, "revert", "--abort").catch(() => undefined);
    const msg = e instanceof Error ? e.message : String(e);
    if (/would be overwritten|local changes|uncommitted|not uptodate/i.test(msg)) throw new Error(tr("项目目录里有没提交的改动挡着，先提交或收起再撤回", "Uncommitted changes in the project folder are in the way. Commit or stash them, then undo the merge."));
    if (/conflict/i.test(msg)) throw new Error(tr("撤回时有冲突（后来又改过这些地方），已退回原样，没有改动你的仓库", "Undoing hit conflicts (these places were changed again later). Rolled back; your repository was not changed."));
    throw e;
  }
  return git(projectDir, "rev-parse", "HEAD");
}

// ---------- 新 worktree 的准备与清理 ----------

/** 把 a/b/.env.* 这种写法展开成项目目录里真有的文件（只在最后一段认 *） */
async function expandCopyList(root: string, patterns: string[]): Promise<string[]> {
  const out = new Set<string>();
  for (const raw of patterns) {
    const p = raw.trim().replace(/\\/g, "/");
    if (!p || p.startsWith("/") || /^[A-Za-z]:/.test(p) || p.split("/").includes("..")) continue;
    const slash = p.lastIndexOf("/");
    const dir = slash === -1 ? "" : p.slice(0, slash);
    const base = p.slice(slash + 1);
    if (!base.includes("*")) {
      if (await isFile(join(root, p))) out.add(p);
      continue;
    }
    const re = new RegExp(`^${base.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`);
    let entries;
    try {
      entries = await readdir(join(root, dir), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) if (e.isFile() && re.test(e.name)) out.add(dir ? `${dir}/${e.name}` : e.name);
  }
  return [...out].sort();
}

async function isFile(p: string): Promise<boolean> {
  try {
    return (await stat(p)).isFile();
  } catch {
    return false;
  }
}

/** 记着哪些文件是复制进 worktree 的（放在这个 worktree 自己的 git 目录里，删 worktree 时一起没了） */
async function localListPath(cwd: string): Promise<string | null> {
  const gitDir = await git(cwd, "rev-parse", "--absolute-git-dir").catch(() => "");
  return gitDir ? join(gitDir, "aiwg-local-files") : null;
}

export async function localFiles(cwd: string): Promise<string[]> {
  const p = await localListPath(cwd);
  if (!p) return [];
  try {
    return (await readFile(p, "utf8")).split(/\r?\n/).filter(Boolean);
  } catch {
    return [];
  }
}

async function addLocalFiles(cwd: string, files: string[]): Promise<void> {
  const p = await localListPath(cwd);
  if (!p) return;
  const all = new Set([...(await localFiles(cwd)), ...files]);
  await writeFile(p, [...all].join("\n") + "\n");
}

/** .env 一类文件里的 PORT= 换成成员自己的端口（没有这一行就不加） */
export function rewritePort(text: string, port: number): string {
  return text.replace(/^(\s*(?:export\s+)?PORT\s*=\s*)(["']?)\d*\2(\s*(?:#.*)?)$/gm, `$1$2${port}$2$3`);
}

export interface WorktreeSetupResult {
  copied: string[];
  /** 其中 PORT= 被换成成员端口的文件 */
  portRewritten: string[];
  /** 跑了准备命令才有 */
  script?: { ok: boolean; output: string };
}

/**
 * 新 worktree 缺的东西补上：从项目目录复制没进 git 的文件（已经有的不覆盖；.env 类文件里的 PORT 换成成员的），
 * 再在 worktree 里跑一遍准备命令（如 npm install），最多等 timeoutMs。
 */
export async function setupWorktree(
  projectDir: string,
  cwd: string,
  opts: { copy: string[]; port?: number; script?: string; env?: Record<string, string>; timeoutMs?: number },
): Promise<WorktreeSetupResult> {
  const root = resolve(projectDir);
  const copied: string[] = [];
  const portRewritten: string[] = [];
  for (const rel of await expandCopyList(root, opts.copy)) {
    const to = join(cwd, rel);
    if (existsSync(to)) continue;
    await mkdir(dirname(to), { recursive: true });
    const data = await readFile(join(root, rel));
    const isEnv = /(^|\/)\.env(\.|$)/.test(rel);
    if (isEnv && opts.port !== undefined) {
      const text = data.toString("utf8");
      const next = rewritePort(text, opts.port);
      if (next !== text) portRewritten.push(rel);
      await writeFile(to, next);
    } else await writeFile(to, data);
    copied.push(rel);
  }
  if (copied.length) await addLocalFiles(cwd, copied);
  const script = opts.script?.trim();
  if (!script) return { copied, portRewritten };
  return { copied, portRewritten, script: await runScript(script, cwd, opts.env ?? {}, opts.timeoutMs ?? 10 * 60_000) };
}

/** 在 cwd 里用系统 shell 跑一行命令，留最后 4000 字输出 */
function runScript(command: string, cwd: string, env: Record<string, string>, timeoutMs: number): Promise<{ ok: boolean; output: string }> {
  return new Promise((done) => {
    let out = "";
    const keep = (d: Buffer | string) => {
      out = (out + d.toString()).slice(-4000);
    };
    const child = spawn(command, { cwd, shell: true, windowsHide: true, env: { ...process.env, ...env } });
    const timer = setTimeout(() => {
      const min = Math.round(timeoutMs / 60_000);
      keep(tr(`\n（${min} 分钟还没跑完，停掉了）`, `\n(Still running after ${plural(min, "minute")}; stopped)`));
      if (process.platform === "win32" && child.pid) spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true }).on("error", () => undefined);
      else child.kill("SIGKILL");
    }, timeoutMs);
    timer.unref();
    child.stdout?.on("data", keep);
    child.stderr?.on("data", keep);
    child.on("error", (e) => {
      clearTimeout(timer);
      done({ ok: false, output: e.message });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      done({ ok: code === 0, output: out.trim() });
    });
  });
}

export interface ProjectWorktree {
  path: string;
  /** ro-<成员 id> 或 rw-<成员 id> */
  kind: "ro" | "rw";
  memberId: string;
  branch: string | null;
}

/** 比较路径用：展开 Windows 短文件名（FRIEDO~1）、统一大小写 */
export function canon(p: string): string {
  let r = resolve(p);
  try {
    r = realpathSync.native(r);
  } catch {
    /* 不存在就按字面比 */
  }
  return process.platform === "win32" ? r.toLowerCase() : r;
}

/** 群匠给这个项目建的 worktree（放在项目目录之外的那些） */
export async function listProjectWorktrees(projectDir: string): Promise<ProjectWorktree[]> {
  const { top, dir } = await projectTop(projectDir);
  const out: ProjectWorktree[] = [];
  let cur: { path?: string; branch?: string } = {};
  const flush = () => {
    if (cur.path) {
      const p = resolve(cur.path);
      const m = /^(ro|rw)-(.+)$/.exec(basename(p));
      if (m && canon(dirname(p)) === canon(dir)) {
        out.push({ path: p, kind: m[1] as "ro" | "rw", memberId: m[2]!, branch: cur.branch?.replace(/^refs\/heads\//, "") ?? null });
      }
    }
    cur = {};
  };
  for (const line of (await git(top, "worktree", "list", "--porcelain")).split(/\r?\n/)) {
    if (line.startsWith("worktree ")) {
      flush();
      cur.path = line.slice(9);
    } else if (line.startsWith("branch ")) cur.branch = line.slice(7);
  }
  flush();
  return out;
}

/** worktree 能不能放心删：有没提交的改动、或分支上有还没进主分支的提交，就返回原因 */
export async function worktreeBusyReason(projectDir: string, wt: ProjectWorktree): Promise<string | null> {
  if (!existsSync(wt.path)) return null;
  const skip = (await localFiles(wt.path)).map((p) => `:(exclude,literal)${p}`);
  const dirty = await gitRaw(wt.path, ["status", "--porcelain", "-z", "--untracked-files=all", "--", ".", ...skip]).catch(() => "");
  if (wt.kind === "rw" && dirty.split("\0").some(Boolean)) return tr("有没提交的改动", "Has uncommitted changes");
  if (wt.kind === "rw" && wt.branch) {
    const ahead = Number(await git(resolve(projectDir), "rev-list", "--count", `HEAD..${wt.branch}`).catch(() => "1"));
    if (ahead > 0) return tr(`分支 ${wt.branch} 上还有 ${ahead} 个没合并的提交`, `Branch ${wt.branch} has ${plural(ahead, "unmerged commit")}`);
  }
  return null;
}

/** 删掉一个 worktree（分支留着） */
export async function removeWorktree(projectDir: string, path: string): Promise<void> {
  const { top } = await projectTop(projectDir);
  await git(top, "worktree", "remove", "--force", path);
  await git(top, "worktree", "prune").catch(() => undefined);
}

/**
 * 把另一条分支合进某个 worktree 当前的分支（交接时把上一位的改动带过来）。
 * 有冲突就退回原样，返回冲突文件。
 */
export async function mergeIntoWorktree(cwd: string, branch: string, message: string): Promise<{ ok: true; already: boolean } | { ok: false; conflicts: string[]; error: string }> {
  const before = await git(cwd, "rev-parse", "HEAD");
  try {
    await gitWithIdentity(cwd, ["merge", "--no-ff", "--no-edit", "-q", "-m", message, branch]);
    return { ok: true, already: (await git(cwd, "rev-parse", "HEAD")) === before };
  } catch (e) {
    const conflicts = (await git(cwd, "diff", "--name-only", "--diff-filter=U").catch(() => ""))
      .split(/\r?\n/)
      .filter(Boolean);
    await git(cwd, "merge", "--abort").catch(() => undefined);
    return { ok: false, conflicts, error: e instanceof Error ? e.message : String(e) };
  }
}

export async function currentBranch(projectDir: string): Promise<string> {
  return git(projectDir, "rev-parse", "--abbrev-ref", "HEAD");
}
