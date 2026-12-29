// 单测用的假接入方式：会话按脚本行动，通过真的 HTTP 调群聊 MCP，和真成员走同一条路。
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { BaseSession } from "../src/core/base-session.js";
import type { MemberSpec, ModelInfo, ProviderAdapter, SessionOptions } from "../src/core/types.js";

export interface FakeCtx {
  reconnect():void;
  spec: MemberSpec;
  prompt: string;
  /** 一段完整的可见回答 */
  say(text: string): void;
  /** 流式片段 */
  stream(text: string): void;
  /** 正在想的片段（推理过程） */
  think(text: string): void;
  /** 正在写群消息：到目前为止的正文 */
  draft(callId: string, text: string): void;
  /** 调群聊 MCP 工具，返回工具结果文本 */
  tool(name: string, args: Record<string, unknown>): Promise<string>;
  /** 在自己的工作目录里写文件 */
  write(rel: string, content: string): void;
  /** CLI 自己的工具调用（不是群聊工具），比如 Read、shell */
  cli(name: string, input: Record<string, unknown>, ok?: boolean): void;
  /** CLI 自己的工具调用开始了、还没返回（比如跑着的长命令）；调返回的函数算返回 */
  cliOpen(name: string, input: Record<string, unknown>): () => void;
  /** CLI 自己的权限请求，等 Hub 批复 */
  cliApproval(action: string): Promise<"allow" | "deny">;
  /** 这一轮以出错结束（CLI 报错） */
  fail(message: string): void;
  /** 这一轮结束时报的上下文占用 */
  context(used: number, window?: number): void;
  /** 被打断时变成 true */
  readonly interrupted: boolean;
  /** 这一轮里收到的插话 */
  readonly steered: readonly string[];
}

export type Script = (ctx: FakeCtx) => Promise<void>;

export interface FakeLog {
  prompts: { name: string; prompt: string }[];
  uniqueSessions?: boolean;
  starts: { name: string; resume?: string; cwd: string; env?: Record<string, string>; contextCap?: number }[];
}

class FakeSession extends BaseSession {
  private client: Client | undefined;
  private approvals = new Map<string, (d: "allow" | "deny") => void>();
  private interrupted = false;
  private steers: string[] = [];
  private seq = 0;

  constructor(
    member: MemberSpec,
    private readonly opts: SessionOptions,
    private readonly scripts: Map<string, Script>,
    private readonly log: FakeLog,
  ) {
    super(member);
  }

  async start(): Promise<void> {
    this.log.starts.push({ name: this.member.name, resume: this.opts.resumeSessionId, cwd: this.member.cwd, env: this.member.env, contextCap: this.member.contextCap });
    this.emit({ kind: "session", sessionId: this.opts.resumeSessionId ?? (this.log.uniqueSessions ? "session-" + this.log.starts.length : `fake-${this.member.id}`) });
    this.emit({ kind: "status", state: "idle" });
  }

  private async mcp(): Promise<Client> {
    if (this.client) return this.client;
    const transport = new StreamableHTTPClientTransport(new URL(this.member.groupMcp.url), {
      requestInit: { headers: { Authorization: `Bearer ${this.member.groupMcp.token}` } },
    });
    const c = new Client({ name: "fake", version: "0" });
    await c.connect(transport);
    this.client = c;
    return c;
  }

  async sendTurn(prompt: string): Promise<void> {
    const done = this.beginTurn();
    this.interrupted = false;
    this.steers = [];
    this.emit({ kind: "status", state: "running" });
    this.log.prompts.push({ name: this.member.name, prompt });
    const self = this;
    let ctxUsed = 0;
    let ctxWindow: number | undefined;
    const ctx: FakeCtx = {
      reconnect:()=>this.emit({kind:"worklog",text:"Reconnecting... waiting for network",networkRetry:true}),
      context: (used, window) => {
        ctxUsed = used;
        ctxWindow = window;
      },
      spec: this.member,
      prompt,
      say: (text) => this.emit({ kind: "text", text, delta: false }),
      stream: (text) => this.emit({ kind: "text", text, delta: true }),
      think: (text) => this.emit({ kind: "thinking", text }),
      draft: (callId, text) => this.emit({ kind: "draft", callId, text }),
      tool: async (name, args) => {
        const r = (await (await this.mcp()).callTool({ name, arguments: args })) as { content: { text: string }[] };
        return r.content.map((c) => c.text).join("");
      },
      write: (rel, content) => {
        const p = join(this.member.cwd, rel);
        mkdirSync(dirname(p), { recursive: true });
        writeFileSync(p, content);
      },
      fail: (message) => this.emit({ kind: "error", message }),
      cli: (name, input, ok = true) => {
        const callId = `cli-${++this.seq}`;
        this.emit({ kind: "tool_call", callId, name, input, viaGroupMcp: false });
        this.emit({ kind: "tool_result", callId, ok, summary: "ok" });
      },
      cliOpen: (name, input) => {
        const callId = `cli-${++this.seq}`;
        this.emit({ kind: "tool_call", callId, name, input, viaGroupMcp: false });
        return () => this.emit({ kind: "tool_result", callId, ok: true, summary: "ok" });
      },
      cliApproval: (action) =>
        new Promise((resolve) => {
          const requestId = `req-${++this.seq}`;
          this.approvals.set(requestId, resolve);
          this.emit({ kind: "approval_request", requestId, action, detail: `想执行：${action}` });
        }),
      get interrupted() {
        return self.interrupted;
      },
      get steered() {
        return self.steers;
      },
    };
    const script = this.scripts.get(this.member.name) ?? (async (c: FakeCtx) => c.say(`${this.member.name} 收到`));
    void (async () => {
      try {
        await script(ctx);
      } catch (e) {
        this.emit({ kind: "worklog", text: `脚本出错：${e instanceof Error ? e.message : e}` });
      }
      if (!this.turnInFlight) return;
      this.emit({ kind: "turn_end", stopReason: this.interrupted ? "interrupted" : "end_turn", usage: { inputTokens: 100, outputTokens: 10, ...(ctxUsed ? { contextTokens: ctxUsed } : {}), ...(ctxWindow ? { contextWindow: ctxWindow } : {}) } });
      this.emit({ kind: "status", state: "idle" });
    })();
    return done;
  }

  async steer(text: string): Promise<void> {
    if (!this.turnInFlight) throw new Error("没有正在跑的一轮");
    this.steers.push(text);
  }

  async interrupt(): Promise<void> {
    this.interrupted = true;
    for (const r of this.approvals.values()) r("deny");
    this.approvals.clear();
  }

  respondApproval(requestId: string, decision: "allow" | "deny"): void {
    this.approvals.get(requestId)?.(decision);
    this.approvals.delete(requestId);
  }

  async dispose(): Promise<void> {
    await this.client?.close().catch(() => undefined);
    this.emit({ kind: "status", state: "stopped" });
  }
}

export class FakeAdapter implements ProviderAdapter {
  readonly scripts = new Map<string, Script>();
  readonly log: FakeLog = { prompts: [], starts: [] };

  constructor(
    readonly id = "fake",
    readonly label = "Fake",
  ) {}

  async listModels(): Promise<ModelInfo[]> {
    return [{ id: "fake-1", label: "Fake 1", efforts: ["low", "medium", "high"] }];
  }

  createSession(member: MemberSpec, opts: SessionOptions = {}): FakeSession {
    return new FakeSession(member, opts, this.scripts, this.log);
  }

  promptsOf(name: string): string[] {
    return this.log.prompts.filter((p) => p.name === name).map((p) => p.prompt);
  }
}

export async function waitFor(cond: () => boolean, ms = 8000, what = "条件"): Promise<void> {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > ms) throw new Error(`等待超时：${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}
