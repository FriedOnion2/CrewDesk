// API 成员的工具：群聊工具（直接调 GroupBackend，不起 MCP）、文件工具、命令。按权限档位开放，路径限制在工作目录内。
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { z } from "zod";
import type { MemberSpec, PermissionTier } from "../../core/types.js";
import { invokeGroupTool, GROUP_TOOLS, type GroupBackend, type Identity } from "../../hub/group-mcp.js";
import { globToRegExp } from "../../hub/router.js";
import { BAD_ARGS, type ToolSpec } from "./neutral.js";

/** Hub 交给 API 适配器的东西 */
export interface ApiToolHost {
  readonly backend: GroupBackend;
  /** 按群聊令牌认出成员（改名后也是新名字） */
  identify(token: string): Identity | undefined;
  /** 额外允许读的目录（数据目录里的附件） */
  readRoots(): string[];
}

export interface ToolCtx {
  member: MemberSpec;
  host: ApiToolHost;
  signal: AbortSignal;
  /** 弹群里的审批卡，等用户批 */
  approve(action: string, detail: string): Promise<"allow" | "deny">;
}

interface FileToolDef {
  name: string;
  description: string;
  shape: z.ZodRawShape;
  minTier: PermissionTier;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  run(ctx: ToolCtx, args: any): Promise<string>;
}

const TIER_RANK: Record<PermissionTier, number> = { readonly: 0, workspace: 1, exec: 2 };
const MAX_OUTPUT = 30_000;
const SKIP_DIRS = new Set([".git", "node_modules", ".venv", "__pycache__", "dist", "out", ".next", "target"]);

function clip(s: string, n = MAX_OUTPUT): string {
  return s.length > n ? `${s.slice(0, n)}\n…（输出太长，截掉了 ${s.length - n} 个字符）` : s;
}

function real(p: string): string {
  // 文件还不存在时按最近的已存在的上级目录解析（防止经符号链接跳出工作目录）
  let cur = p;
  const tail: string[] = [];
  while (!existsSync(cur)) {
    const up = dirname(cur);
    if (up === cur) break;
    tail.unshift(cur.slice(up.length).replace(/^[\\/]/, ""));
    cur = up;
  }
  let base = cur;
  try {
    base = realpathSync.native(cur);
  } catch {
    // 拿不到真实路径就用原样
  }
  return tail.length ? join(base, ...tail) : base;
}

function inside(root: string, p: string): boolean {
  const rel = relative(real(root), real(p));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/** 解析成员给的路径：相对工作目录；读的时候也认附件目录 */
function resolvePath(ctx: ToolCtx, raw: unknown, mode: "read" | "write"): string {
  if (typeof raw !== "string" || !raw.trim()) throw new Error("path 不能为空");
  const cwd = ctx.member.cwd;
  const p = resolve(cwd, raw.trim());
  if (inside(cwd, p)) {
    if (mode === "write") {
      const rel = relative(cwd, p).split(/[\\/]/);
      if (rel.includes(".git")) throw new Error("不能改 .git 目录里的东西");
    }
    return p;
  }
  if (mode === "read" && ctx.host.readRoots().some((r) => inside(r, p))) return p;
  throw new Error(`路径 ${raw} 在你的工作目录（${cwd}）之外，不能${mode === "read" ? "读" : "写"}`);
}

function isBinary(buf: Buffer): boolean {
  const n = Math.min(buf.length, 8000);
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true;
  return false;
}

function* walk(root: string, limit = 20_000): Generator<string> {
  const stack = [root];
  let n = 0;
  while (stack.length) {
    const dir = stack.pop()!;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      const p = join(dir, e.name);
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) stack.push(p);
      } else if (e.isFile()) {
        yield p;
        if (++n >= limit) return;
      }
    }
  }
}

const rel = (ctx: ToolCtx, p: string) => (inside(ctx.member.cwd, p) ? relative(ctx.member.cwd, p).split(sep).join("/") || "." : p);

const FILE_TOOLS: FileToolDef[] = [
  {
    name: "read_file",
    description: "读一个文本文件，返回带行号的内容（行号只是给你看的，编辑时不要带上）。path 相对你的工作目录；用户上传的附件给的是绝对路径，也可以读。offset 是起始行（从 1 开始），limit 是行数。",
    shape: { path: z.string().min(1), offset: z.number().int().min(1).optional(), limit: z.number().int().min(1).max(5000).optional() },
    minTier: "readonly",
    run: async (ctx, a: { path: string; offset?: number; limit?: number }) => {
      const p = resolvePath(ctx, a.path, "read");
      const st = statSync(p);
      if (st.isDirectory()) throw new Error(`${a.path} 是目录，用 list_dir`);
      if (st.size > 5 * 1024 * 1024) throw new Error(`${a.path} 有 ${Math.round(st.size / 1024)} KB，太大了；用 grep 找需要的部分`);
      const buf = readFileSync(p);
      if (isBinary(buf)) return `${a.path} 是二进制文件（${st.size} 字节），不能按文本读`;
      const lines = buf.toString("utf8").split(/\r?\n/);
      const from = (a.offset ?? 1) - 1;
      const to = Math.min(lines.length, from + (a.limit ?? 2000));
      const body = lines
        .slice(from, to)
        .map((l, i) => `${String(from + i + 1).padStart(5)}\t${l}`)
        .join("\n");
      const more = to < lines.length ? `\n…（还有 ${lines.length - to} 行，用 offset=${to + 1} 接着读）` : "";
      return clip(body || "（空文件）") + more;
    },
  },
  {
    name: "list_dir",
    description: "列出目录里的文件和子目录（子目录以 / 结尾）。path 相对你的工作目录，默认是工作目录本身。",
    shape: { path: z.string().optional() },
    minTier: "readonly",
    run: async (ctx, a: { path?: string }) => {
      const p = resolvePath(ctx, a.path || ".", "read");
      const entries = readdirSync(p, { withFileTypes: true }).sort((x, y) => Number(y.isDirectory()) - Number(x.isDirectory()) || x.name.localeCompare(y.name));
      const lines = entries.slice(0, 500).map((e) => {
        if (e.isDirectory()) return `${e.name}/`;
        try {
          return `${e.name}  (${statSync(join(p, e.name)).size} B)`;
        } catch {
          return e.name;
        }
      });
      if (entries.length > 500) lines.push(`…（共 ${entries.length} 项，只列了前 500）`);
      return lines.join("\n") || "（空目录）";
    },
  },
  {
    name: "glob",
    description: "按通配符找文件，如 src/**/*.ts、**/README.md。返回相对工作目录的路径（跳过 .git、node_modules）。",
    shape: { pattern: z.string().min(1), path: z.string().optional() },
    minTier: "readonly",
    run: async (ctx, a: { pattern: string; path?: string }) => {
      const base = resolvePath(ctx, a.path || ".", "read");
      const re = globToRegExp(a.pattern);
      const hits: string[] = [];
      for (const f of walk(base)) {
        const r = relative(base, f).split(sep).join("/");
        if (re.test(r)) hits.push(rel(ctx, f));
        if (hits.length >= 500) break;
      }
      return hits.length ? hits.join("\n") + (hits.length >= 500 ? "\n…（只列了前 500 个）" : "") : "没有匹配的文件";
    },
  },
  {
    name: "grep",
    description: "在文件内容里搜正则，返回「文件:行号: 内容」。path 是搜索的目录或文件（默认工作目录），glob 用来只搜某类文件（如 *.ts）。",
    shape: { pattern: z.string().min(1), path: z.string().optional(), glob: z.string().optional(), ignore_case: z.boolean().optional() },
    minTier: "readonly",
    run: async (ctx, a: { pattern: string; path?: string; glob?: string; ignore_case?: boolean }) => {
      let re: RegExp;
      try {
        re = new RegExp(a.pattern, a.ignore_case ? "i" : "");
      } catch (e) {
        throw new Error(`正则写错了：${e instanceof Error ? e.message : e}`);
      }
      const base = resolvePath(ctx, a.path || ".", "read");
      const files = statSync(base).isFile() ? [base] : walk(base);
      const only = a.glob ? globToRegExp(a.glob.includes("/") ? a.glob : `**/${a.glob}`) : null;
      const out: string[] = [];
      for (const f of files) {
        if (only && !only.test(relative(base, f).split(sep).join("/"))) continue;
        let buf: Buffer;
        try {
          if (statSync(f).size > 2 * 1024 * 1024) continue;
          buf = readFileSync(f);
        } catch {
          continue;
        }
        if (isBinary(buf)) continue;
        const lines = buf.toString("utf8").split(/\r?\n/);
        for (let i = 0; i < lines.length; i++) {
          if (re.test(lines[i]!)) out.push(`${rel(ctx, f)}:${i + 1}: ${lines[i]!.slice(0, 300)}`);
          if (out.length >= 200) break;
        }
        if (out.length >= 200) break;
      }
      return out.length ? clip(out.join("\n")) + (out.length >= 200 ? "\n…（只列了前 200 处）" : "") : "没有匹配";
    },
  },
  {
    name: "write_file",
    description: "写文件（整个覆盖；目录不存在会自动建）。path 相对你的工作目录。改已有文件的一小段请用 edit_file。",
    shape: { path: z.string().min(1), content: z.string() },
    minTier: "workspace",
    run: async (ctx, a: { path: string; content: string }) => {
      const p = resolvePath(ctx, a.path, "write");
      const existed = existsSync(p);
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p, a.content, "utf8");
      return `${existed ? "已覆盖" : "已新建"} ${rel(ctx, p)}（${Buffer.byteLength(a.content)} 字节）`;
    },
  },
  {
    name: "edit_file",
    description: "把文件里的 old_string 精确替换成 new_string。old_string 必须在文件里唯一出现（多处时加上下文，或设 replace_all=true）。不要带 read_file 输出里的行号。",
    shape: { path: z.string().min(1), old_string: z.string().min(1), new_string: z.string(), replace_all: z.boolean().optional() },
    minTier: "workspace",
    run: async (ctx, a: { path: string; old_string: string; new_string: string; replace_all?: boolean }) => {
      const p = resolvePath(ctx, a.path, "write");
      if (!existsSync(p)) throw new Error(`${a.path} 不存在；新文件用 write_file`);
      const raw = readFileSync(p, "utf8");
      // 文件是 CRLF 而模型给的是 LF 时，按 CRLF 再找一次
      const crlf = raw.includes("\r\n") && !a.old_string.includes("\r\n");
      const oldS = crlf ? a.old_string.replace(/\n/g, "\r\n") : a.old_string;
      const newS = crlf ? a.new_string.replace(/\n/g, "\r\n") : a.new_string;
      const count = raw.split(oldS).length - 1;
      if (count === 0) throw new Error("文件里找不到 old_string（要和文件内容逐字一致，包括缩进）");
      if (count > 1 && !a.replace_all) throw new Error(`old_string 在文件里出现了 ${count} 次；加上下文让它唯一，或设 replace_all=true`);
      const next = a.replace_all ? raw.split(oldS).join(newS) : raw.replace(oldS, () => newS);
      writeFileSync(p, next, "utf8");
      return `已修改 ${rel(ctx, p)}（替换了 ${a.replace_all ? count : 1} 处）`;
    },
  },
  {
    name: "run_command",
    description: "在你的工作目录里跑一条命令（Windows 上是 cmd，其他系统是 sh）。每条命令都会先在群里弹审批卡，用户批准后才执行。timeout_sec 默认 120，最多 600。",
    shape: { command: z.string().min(1), timeout_sec: z.number().int().min(1).max(600).optional() },
    minTier: "exec",
    run: async (ctx, a: { command: string; timeout_sec?: number }) => {
      const decision = await ctx.approve("run_command", `在 ${ctx.member.cwd} 执行：\n${a.command}`);
      if (decision !== "allow") throw new Error("用户在群里拒绝了这条命令，请换一种做法");
      return runShell(a.command, ctx.member.cwd, (a.timeout_sec ?? 120) * 1000, ctx.signal, ctx.member.env);
    },
  },
];

function runShell(command: string, cwd: string, timeoutMs: number, signal: AbortSignal, env?: Record<string, string>): Promise<string> {
  return new Promise((resolveP) => {
    const child = spawn(command, { cwd, shell: true, windowsHide: true, env: { ...process.env, ...env }, detached: process.platform !== "win32" });
    let out = "";
    const add = (b: Buffer) => {
      if (out.length < MAX_OUTPUT * 2) out += b.toString("utf8");
    };
    child.stdout?.on("data", add);
    child.stderr?.on("data", add);
    let why = "";
    const kill = (reason: string) => {
      why = reason;
      if (child.pid === undefined) return;
      if (process.platform === "win32") spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true }).on("error", () => undefined);
      else {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {
          child.kill("SIGKILL");
        }
      }
    };
    const timer = setTimeout(() => kill(`超过 ${Math.round(timeoutMs / 1000)} 秒，已终止`), timeoutMs);
    const onAbort = () => kill("被打断，已终止");
    signal.addEventListener("abort", onAbort, { once: true });
    const finish = (code: number | null, err?: Error) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      const head = err ? `启动失败：${err.message}` : why ? why : `退出码 ${code}`;
      resolveP(`${head}\n${clip(out.trim() || "（没有输出）")}`);
    };
    child.on("error", (e) => finish(null, e));
    child.on("close", (code) => finish(code));
  });
}

function toSchema(shape: z.ZodRawShape): Record<string, unknown> {
  const s = z.toJSONSchema(z.object(shape)) as Record<string, unknown>;
  delete s.$schema;
  return s;
}

/** 这个成员能用的工具（只聊天的成员没有工具） */
export function toolSpecs(tier: PermissionTier, chatOnly: boolean): ToolSpec[] {
  if (chatOnly) return [];
  const group = GROUP_TOOLS.map((t) => ({ name: t.name, description: t.description, parameters: toSchema(t.shape) }));
  const files = FILE_TOOLS.filter((t) => TIER_RANK[tier] >= TIER_RANK[t.minTier]).map((t) => ({ name: t.name, description: t.description, parameters: toSchema(t.shape) }));
  return [...group, ...files];
}

export const GROUP_TOOL_NAMES = new Set(GROUP_TOOLS.map((t) => t.name));

/** 执行一个工具调用；返回给模型看的文字。抛错表示失败（错误信息给模型看）。 */
export async function runTool(ctx: ToolCtx, name: string, input: Record<string, unknown>): Promise<string> {
  if (BAD_ARGS in input) throw new Error(`参数不是合法的 JSON：${String(input[BAD_ARGS]).slice(0, 200)}`);
  const g = GROUP_TOOLS.find((t) => t.name === name);
  if (g) {
    const parsed = z.object(g.shape).safeParse(input);
    if (!parsed.success) throw new Error(`参数不对：${parsed.error.message}`);
    const who = ctx.host.identify(ctx.member.groupMcp.token);
    if (!who) throw new Error("你已经不在这个群里了");
    return invokeGroupTool(g,ctx.host.backend,who,parsed.data);
  }
  const f = FILE_TOOLS.find((t) => t.name === name);
  if (!f) throw new Error(`没有叫 ${name} 的工具`);
  if (TIER_RANK[ctx.member.permissionTier] < TIER_RANK[f.minTier]) {
    throw new Error(
      f.minTier === "exec"
        ? "你的权限档位不能跑命令；需要跑的话在群里说明，请用户把你调到「写工作区 + 命令审批」"
        : "你在群里是只读成员，不能改项目文件；需要改的话在群里请写代码的成员来做。",
    );
  }
  const parsed = z.object(f.shape).safeParse(input);
  if (!parsed.success) throw new Error(`参数不对：${parsed.error.message}`);
  return f.run(ctx, parsed.data);
}
