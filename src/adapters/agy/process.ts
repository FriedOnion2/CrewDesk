// 一个 `agy acp` 子进程 + 一条 ACP 连接。按 sessionId 把 session/update 和权限请求分发给各个会话。
import { spawn, execFile, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { delimiter, dirname, join } from "node:path";
import type { CliInfo } from "../../shared/types.js";
import { cliInfo, pickNewest, type CliCandidate, type Versioned } from "../cli-pick.js";
import { Readable, Writable } from "node:stream";
import * as acp from "@agentclientprotocol/sdk/unstable";

export interface AgyProcessOptions {
  /** agy 可执行文件；默认 AGY_PATH 环境变量 → %LOCALAPPDATA%\agy\bin\agy.exe → PATH 上的 agy */
  exe?: string;
  /** 额外的 `agy acp` 参数，例如 ["--process-per-session"] */
  extraArgs?: string[];
  /** 通用 ACP 智能体：完整的启动命令和参数（给了就不用 agy） */
  command?: string;
  args?: string[];
  /** 报错时怎么称呼这个进程，默认「agy acp」 */
  label?: string;
  /** 原始 ACP 流量 / stderr / 非 JSON 行的旁路（调试用） */
  onRaw?: (dir: "in" | "out" | "stderr" | "noise", line: string) => void;
}

/** 每个会话向进程注册的回调 */
export interface SessionRoute {
  onUpdate(update: acp.SessionUpdate): void;
  onPermission(req: acp.RequestPermissionRequest): Promise<acp.RequestPermissionResponse>;
  /** agy 在客户端声明 fs 能力后，写文件会先走 session/request_permission，批准后再调 fs/write_text_file */
  onWriteFile(req: acp.WriteTextFileRequest): Promise<void>;
  onProcessExit(message: string): void;
}

export function resolveAgyExe(explicit?: string): string {
  if (explicit) return explicit;
  if (process.env.AGY_PATH) return process.env.AGY_PATH;
  if (agyPicked) return agyPicked.pick.path;
  const local = process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "agy", "bin", "agy.exe") : undefined;
  if (local && existsSync(local)) return local;
  return process.platform === "win32" ? "agy.exe" : "agy";
}

let agyPicked: { pick: Versioned<CliCandidate>; all: Versioned<CliCandidate>[] } | undefined;
let agyFinding: Promise<{ pick: Versioned<CliCandidate>; all: Versioned<CliCandidate>[] } | null> | undefined;

/**
 * 本机所有的 agy（AGY_PATH、默认安装位置、PATH 上的）都读一遍版本，用最新的。fresh：重新找（启动时、点刷新时）。
 * 一份都没找到时返回 null，这时照旧用 PATH 上的 agy（跑不起来会报错）。
 */
export function findAgy(fresh = false): Promise<{ pick: Versioned<CliCandidate>; all: Versioned<CliCandidate>[] } | null> {
  if (fresh) agyFinding = undefined;
  agyFinding ??= (async () => {
    const exe = process.platform === "win32" ? "agy.exe" : "agy";
    const list: CliCandidate[] = process.env.AGY_PATH
      ? [{ path: process.env.AGY_PATH, how: "AGY_PATH" }]
      : [
          ...(process.env.LOCALAPPDATA ? [{ path: join(process.env.LOCALAPPDATA, "agy", "bin", exe), how: "默认安装位置" }] : []),
          ...(process.env.PATH ?? process.env.Path ?? "").split(delimiter).filter(Boolean).map((d) => ({ path: join(d, exe), how: `PATH：${d}` })),
        ];
    const r = await pickNewest(list);
    agyPicked = r ?? undefined;
    return r;
  })();
  return agyFinding;
}

export async function agyCliInfo(): Promise<CliInfo | null> {
  const r = await findAgy();
  return r ? cliInfo(r) : null;
}

/** 测试用 */
export function resetAgyCache(): void {
  agyPicked = undefined;
  agyFinding = undefined;
}

export class AgyAcpProcess {
  private child: ChildProcess | undefined;
  private conn: acp.ClientConnection | undefined;
  private routes = new Map<string, SessionRoute>();
  private stderrTail: string[] = [];
  private exited = false;
  private readyPromise: Promise<acp.InitializeResponse> | undefined;
  init: acp.InitializeResponse | undefined;
  /** 引用计数：共享进程在最后一个会话释放时才退出 */
  refs = 0;

  constructor(private readonly opts: AgyProcessOptions = {}) {}

  get label(): string {
    return this.opts.label ?? "agy acp";
  }

  get agent(): acp.ClientContext {
    if (!this.conn) throw new Error(`${this.label} 尚未启动`);
    return this.conn.agent;
  }

  get alive(): boolean {
    return !!this.child && !this.exited;
  }

  /** 启动失败或已退出：共享模式下需要换一个新进程 */
  get dead(): boolean {
    return this.exited || this.bootFailed;
  }

  private bootFailed = false;

  ready(): Promise<acp.InitializeResponse> {
    this.readyPromise ??= this.boot().catch((e: unknown) => {
      this.bootFailed = true;
      void this.dispose(0);
      throw e;
    });
    return this.readyPromise;
  }

  private async boot(): Promise<acp.InitializeResponse> {
    const generic = !!this.opts.command;
    const exe = generic ? this.opts.command! : resolveAgyExe(this.opts.exe);
    // 注意：`agy acp` 不接受 --model/--settings/--disable-slash-commands（会打印用法并退出），这些都走 ACP 会话层设置
    const args = generic ? (this.opts.args ?? []) : ["acp", ...(this.opts.extraArgs ?? [])];
    const child = generic ? spawnCommand(exe, args) : spawn(exe, args, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true, env: process.env });
    this.child = child;
    const spawned = new Promise<void>((resolve, reject) => {
      child.once("spawn", () => resolve());
      child.once("error", (e) => reject(new Error(`无法启动 ${exe}: ${e.message}`)));
    });
    child.stderr!.setEncoding("utf8");
    child.stderr!.on("data", (d: string) => {
      for (const line of d.split(/\r?\n/)) {
        if (!line.trim()) continue;
        this.stderrTail.push(line);
        if (this.stderrTail.length > 20) this.stderrTail.shift();
        this.opts.onRaw?.("stderr", line);
      }
    });
    child.once("exit", (code, signal) => {
      this.exited = true;
      const msg = `${this.label} 退出 (code=${code}, signal=${signal})${this.stderrTail.length ? `: ${this.stderrTail.slice(-3).join(" | ")}` : ""}`;
      for (const r of this.routes.values()) r.onProcessExit(msg);
      this.routes.clear();
      this.conn?.close(new Error(msg));
    });
    await spawned;

    const input = filterJsonLines(Readable.toWeb(child.stdout!) as ReadableStream<Uint8Array>, this.opts.onRaw);
    const output = tapLines(Writable.toWeb(child.stdin!) as WritableStream<Uint8Array>, this.opts.onRaw);
    const stream = acp.ndJsonStream(output, input);

    const app = acp
      .client({ name: "ai-workgroup" })
      .onNotification("session/update", ({ params }) => {
        this.routes.get(params.sessionId)?.onUpdate(params.update);
      })
      .onRequest("session/request_permission", async ({ params }) => {
        const r = this.routes.get(params.sessionId);
        if (!r) return { outcome: { outcome: "cancelled" } };
        return r.onPermission(params);
      })
      .onRequest("fs/read_text_file", async ({ params }) => {
        if (!this.routes.has(params.sessionId)) throw acp.RequestError.resourceNotFound(params.path);
        const text = await readFile(params.path, "utf8");
        if (params.line == null && params.limit == null) return { content: text };
        const lines = text.split("\n");
        const start = Math.max(0, (params.line ?? 1) - 1);
        return { content: lines.slice(start, params.limit != null ? start + params.limit : undefined).join("\n") };
      })
      .onRequest("fs/write_text_file", async ({ params }) => {
        const r = this.routes.get(params.sessionId);
        if (!r) throw acp.RequestError.resourceNotFound(params.path);
        await r.onWriteFile(params);
        await mkdir(dirname(params.path), { recursive: true });
        await writeFile(params.path, params.content, "utf8");
        return {};
      });
    this.conn = app.connect(stream);

    this.init = await this.conn.agent.request("initialize", {
      protocolVersion: acp.PROTOCOL_VERSION,
      // 声明 fs 能力：实测这样 agy 写文件前一定会发 session/request_permission（否则 AUTO 预设下工作区内写入直接放行，
      // 只读成员拦不住）。终端仍由 agy 自己执行，权限同样走 session/request_permission。
      clientCapabilities: { fs: { readTextFile: true, writeTextFile: true }, terminal: false },
      clientInfo: { name: "ai-workgroup", version: "0.0.1" },
    });
    return this.init;
  }

  register(sessionId: string, route: SessionRoute): void {
    this.routes.set(sessionId, route);
  }

  unregister(sessionId: string): void {
    this.routes.delete(sessionId);
  }

  /** 关连接、关 stdin，等进程自己退出；超时则连同子进程树一起杀掉（Windows 上 agy 可能带 worker/daemon 子进程） */
  async dispose(graceMs = 1500): Promise<void> {
    const child = this.child;
    this.conn?.close();
    if (!child || this.exited) return;
    const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
    try {
      child.stdin?.end();
    } catch {
      // ignore
    }
    const timer = new Promise<"timeout">((resolve) => setTimeout(() => resolve("timeout"), graceMs).unref());
    if ((await Promise.race([exited, timer])) === "timeout") {
      await killTree(child);
      await Promise.race([exited, new Promise((r) => setTimeout(r, 3000).unref())]);
    }
  }
}

/**
 * 启动用户填的命令。Windows 上 npx、gemini 这类多半是 .cmd 包装脚本，不经 shell 起不来，
 * 所以没写扩展名或是 .cmd/.bat 时走 cmd.exe，参数逐个加引号。
 */
export function spawnCommand(command: string, args: string[]): ChildProcess {
  const opts = { stdio: ["pipe", "pipe", "pipe"] as "pipe"[], windowsHide: true, env: process.env };
  if (process.platform === "win32" && !/\.(exe|com)$/i.test(command)) {
    const line = [command, ...args].map(quoteWinArg).join(" ");
    return spawn(line, [], { ...opts, shell: true });
  }
  return spawn(command, args, opts);
}

/** cmd.exe 的引号规则：有空格或特殊字符时整体加双引号，内部双引号写两遍 */
export function quoteWinArg(a: string): string {
  if (a === "") return '""';
  if (!/[\s"&|<>^%()!,;]/.test(a)) return a;
  return `"${a.replace(/"/g, '""')}"`;
}

function killTree(child: ChildProcess): Promise<void> {
  if (child.pid === undefined) return Promise.resolve();
  if (process.platform === "win32") {
    return new Promise((resolve) => {
      execFile("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true }, () => resolve());
    });
  }
  child.kill("SIGTERM");
  return Promise.resolve();
}

/** 只把以 `{` 开头的行交给 ACP 解析；其他 stdout 噪声丢给 onRaw，避免 SDK 回写 parse error */
function filterJsonLines(
  input: ReadableStream<Uint8Array>,
  onRaw: AgyProcessOptions["onRaw"],
): ReadableStream<Uint8Array> {
  const dec = new TextDecoder();
  const enc = new TextEncoder();
  let buf = "";
  const flushLine = (line: string, controller: TransformStreamDefaultController<Uint8Array>) => {
    const t = line.trim();
    if (!t) return;
    if (t.startsWith("{")) {
      onRaw?.("in", t);
      controller.enqueue(enc.encode(t + "\n"));
    } else onRaw?.("noise", t);
  };
  return input.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        buf += dec.decode(chunk, { stream: true });
        let i: number;
        while ((i = buf.indexOf("\n")) >= 0) {
          flushLine(buf.slice(0, i), controller);
          buf = buf.slice(i + 1);
        }
      },
      flush(controller) {
        buf += dec.decode();
        flushLine(buf, controller);
      },
    }),
  );
}

function tapLines(output: WritableStream<Uint8Array>, onRaw: AgyProcessOptions["onRaw"]): WritableStream<Uint8Array> {
  if (!onRaw) return output;
  const dec = new TextDecoder();
  const writer = output.getWriter();
  return new WritableStream<Uint8Array>({
    async write(chunk) {
      onRaw("out", dec.decode(chunk).trim());
      await writer.write(chunk);
    },
    async close() {
      await writer.close();
    },
    async abort(reason) {
      await writer.abort(reason);
    },
  });
}
