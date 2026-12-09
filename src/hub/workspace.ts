import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { mkdir, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join, relative, resolve } from "node:path";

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
    did.push("新建了目录");
  }
  const inside = await git(dir, "rev-parse", "--is-inside-work-tree").catch(() => "false");
  if (inside !== "true") {
    await git(dir, "init", "-q");
    did.push("执行了 git init");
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
      await gitWithIdentity(dir, ["commit", "--allow-empty", "-q", "-m", "初始提交：建群前已有的文件（群匠）"]);
      did.push("把已有的文件做成了初始提交");
    } else {
      await gitWithIdentity(dir, ["commit", "--allow-empty", "-q", "-m", "初始化（群匠）"]);
      did.push("补了一个空的初始提交");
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
        // SPEC.md 由 Hub 自己维护，不算成员的改动
        if (rel === "SPEC.md") continue;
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
    .map((l) => resolve(l.slice(9)).toLowerCase());
  if (!registered.includes(resolve(cwd).toLowerCase())) {
    await git(top, "worktree", "prune");
    const branchExists = await git(top, "rev-parse", "--verify", "-q", `refs/heads/${branch}`).then(
      () => true,
      () => false,
    );
    if (branchExists) await git(top, "worktree", "add", "--force", cwd, branch);
    else await git(top, "worktree", "add", "-b", branch, cwd, "HEAD");
  }

  const isDirty = async () => (await git(cwd, "status", "--porcelain")).length > 0;
  return {
    cwd,
    branch,
    isDirty,
    async changedFiles() {
      const out = await gitRaw(cwd, ["status", "--porcelain", "-z", "--untracked-files=all"]);
      return out
        .split("\0")
        .map((e) => e.replace(/^.{0,2} /, ""))
        .filter(Boolean);
    },
    async commitAll(message) {
      if (!(await isDirty())) return null;
      await git(cwd, "add", "-A");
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

/** 把成员分支合并进项目当前分支（--no-ff，留下一次合并提交） */
export async function mergeBranch(projectDir: string, branch: string, message: string): Promise<void> {
  try {
    await gitWithIdentity(projectDir, ["merge", "--no-ff", "-q", "-m", message, branch]);
  } catch (e) {
    // 合并失败时退回原样，不把半合并状态留在你的仓库里
    await git(projectDir, "merge", "--abort").catch(() => undefined);
    throw e;
  }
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
