import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, sep } from "node:path";
import {
  query,
  type CanUseTool,
  type Options,
  type PermissionResult,
  type Query,
  type SDKMessage,
  type SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { BaseSession, groupRules } from "../core/base-session.js";
import { DraftTracker } from "../core/draft.js";
import type { Effort, MemberSpec, ModelInfo, ProviderAdapter, SessionOptions } from "../core/types.js";

const GROUP_SERVER = "group_chat";
const GROUP_TOOL_PREFIX = `mcp__${GROUP_SERVER}__`;
/** 只读成员可以直接用的内置工具 */
const READ_TOOLS = new Set(["Read", "Glob", "Grep", "LS", "NotebookRead", "BashOutput", "TaskOutput"]);
const EDIT_TOOLS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);
/**
 * 成员自己的能力：开子代理、列待办、找工具、用技能。本身不改任何东西（子代理里的每个工具调用照样走权限判断），
 * 所以任何档位都直接放行。这个应用只是交流和旁观的窗口，不削成员的能力。
 */
const CAPABILITY_TOOLS = new Set(["Agent", "Task", "TodoWrite", "ToolSearch", "Skill"]);

const EFFORTS: Effort[] = ["low", "medium", "high", "xhigh", "max"];

let bundledExe: string | null | undefined;
/**
 * 打包成 exe 后，SDK 自带的 claude 可执行文件在 app.asar 里，子进程跑不了 asar 里的文件。
 * 打包时它被解到 app.asar.unpacked：这时把那个路径明确告诉 SDK。开发时返回 null，让 SDK 自己找。
 */
function bundledClaudeExecutable(): string | null {
  if (bundledExe !== undefined) return bundledExe;
  bundledExe = null;
  try {
    const pkg = createRequire(import.meta.url).resolve(`@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}/package.json`);
    const exe = join(dirname(pkg), process.platform === "win32" ? "claude.exe" : "claude");
    const marker = `app.asar${sep}`;
    if (exe.includes(marker)) {
      const unpacked = exe.replace(marker, `app.asar.unpacked${sep}`);
      if (existsSync(unpacked)) bundledExe = unpacked;
    }
  } catch {
    // 没有平台包：交给 SDK 自己处理
  }
  return bundledExe;
}
const exeOption = (): Pick<Options, "pathToClaudeCodeExecutable"> => {
  const exe = bundledClaudeExecutable();
  return exe ? { pathToClaudeCodeExecutable: exe } : {};
};

/** 推送式消息队列：streaming input 模式下，一个会话只调用一次 query()，之后每轮往这里推消息。 */
class InputQueue implements AsyncIterable<SDKUserMessage> {
  private items: SDKUserMessage[] = [];
  private wake: (() => void) | undefined;
  private closed = false;

  push(msg: SDKUserMessage): void {
    this.items.push(msg);
    this.wake?.();
  }

  close(): void {
    this.closed = true;
    this.wake?.();
  }

  async *[Symbol.asyncIterator](): AsyncIterator<SDKUserMessage> {
    for (;;) {
      const next = this.items.shift();
      if (next) {
        yield next;
        continue;
      }
      if (this.closed) return;
      await new Promise<void>((r) => (this.wake = r));
      this.wake = undefined;
    }
  }
}

function userMessage(text: string, priority?: "now" | "next"): SDKUserMessage {
  return {
    type: "user",
    message: { role: "user", content: text },
    parent_tool_use_id: null,
    origin: { kind: "human" },
    ...(priority ? { priority } : {}),
  } as SDKUserMessage;
}

/** 子进程不能继承「我正跑在 Claude Code 里」的环境变量，否则会被当成嵌套会话。 */
function childEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined) continue;
    if (k === "CLAUDECODE" || k.startsWith("CLAUDE_CODE_")) continue;
    env[k] = v;
  }
  env.CLAUDE_AGENT_SDK_CLIENT_APP = "ai-workgroup/0.0.1";
  return env;
}

export class ClaudeSession extends BaseSession {
  private input = new InputQueue();
  private q: Query | undefined;
  private pump: Promise<void> | undefined;
  private approvals = new Map<string, (r: PermissionResult) => void>();
  private interrupting = false;
  /** 主代理最后一次模型调用的输入 + 输出 */
  private lastContext = 0;
  /** 正在写的群消息：按内容块序号攒 post_message 的参数 */
  private drafts = new DraftTracker();
  private blockIds = new Map<number, string>();

  constructor(
    member: MemberSpec,
    private readonly opts: SessionOptions = {},
  ) {
    super(member);
  }

  async start(): Promise<void> {
    this.emit({ kind: "status", state: "starting" });
    const m = this.member;
    const options: Options = {
      ...exeOption(),
      cwd: m.cwd,
      model: m.model,
      effort: EFFORTS.includes(m.effort) ? (m.effort as Options["effort"]) : "high",
      systemPrompt: { type: "preset", preset: "claude_code", append: groupRules(m) },
      mcpServers: {
        [GROUP_SERVER]: { type: "http", url: m.groupMcp.url, headers: { Authorization: `Bearer ${m.groupMcp.token}` } },
      },
      // 干净模式不读你的 ~/.claude 设置、CLAUDE.md 和其他 MCP 服务器；继承时全部加载
      strictMcpConfig: !m.inheritPersonalSetup,
      // 只读成员：就算你的个人设置放行了改文件，也挡住（deny 规则优先于放行规则）
      ...(m.permissionTier === "readonly" ? { disallowedTools: [...EDIT_TOOLS] } : {}),
      settingSources: m.inheritPersonalSetup ? ["user", "project", "local"] : [],
      permissionMode: m.permissionTier === "readonly" ? "default" : "acceptEdits",
      // 不用 allowedTools 放行群聊工具：那样会绕过 canUseTool。统一由 canUseTool 判断。
      canUseTool: this.canUseTool,
      // 逐字输出：界面上的打字气泡跟 Codex、agy 一样实时
      includePartialMessages: true,
      env: childEnv(),
      ...(this.opts.resumeSessionId ? { resume: this.opts.resumeSessionId } : {}),
    };
    this.q = query({ prompt: this.input, options });
    this.pump = this.consume(this.q);
    if (this.opts.resumeSessionId) this.emit({ kind: "session", sessionId: this.opts.resumeSessionId });
    this.emit({ kind: "status", state: "idle" });
  }

  async sendTurn(text: string): Promise<void> {
    if (!this.q) throw new Error("会话还没启动");
    const done = this.beginTurn();
    this.emit({ kind: "status", state: "running" });
    this.input.push(userMessage(text));
    return done;
  }

  /** 插话：把消息以最高优先级送进正在跑的这一轮 */
  async steer(text: string): Promise<void> {
    if (!this.q) throw new Error("会话还没启动");
    this.input.push(userMessage(text, "now"));
  }

  async interrupt(): Promise<void> {
    if (!this.turnInFlight) return;
    this.interrupting = true;
    await this.q?.interrupt();
  }

  respondApproval(requestId: string, decision: "allow" | "deny"): void {
    const resolve = this.approvals.get(requestId);
    if (!resolve) return;
    this.approvals.delete(requestId);
    resolve(decision === "allow" ? { behavior: "allow" } : { behavior: "deny", message: "用户在群里拒绝了这个操作" });
  }

  async dispose(): Promise<void> {
    for (const id of [...this.approvals.keys()]) this.respondApproval(id, "deny");
    this.input.close();
    this.q?.close();
    await this.pump?.catch(() => undefined);
    this.settleTurn(new Error("会话已关闭"));
    this.emit({ kind: "status", state: "stopped" });
  }

  /**
   * 只有 Claude Code 自己（含你的个人设置里的放行规则）判断「要问」时才会走到这里。
   * 权限档位只管改项目：只读成员不能改文件；其余能力（子代理、联网、你装的 MCP 比如电脑操作）都不削，
   * 要问的就变成群里的审批卡，跟你平时在 CLI 里被问一样。
   */
  private canUseTool: CanUseTool = async (toolName, input, { mcpServer, decisionReason }) => {
    if (mcpServer?.name === GROUP_SERVER || toolName.startsWith(GROUP_TOOL_PREFIX)) return { behavior: "allow" };
    if (READ_TOOLS.has(toolName) || CAPABILITY_TOOLS.has(toolName)) return { behavior: "allow" };
    const tier = this.member.permissionTier;
    if (tier === "readonly" && EDIT_TOOLS.has(toolName)) {
      return { behavior: "deny", message: "你在群里是只读成员，不能改项目文件；需要改的话在群里请写代码的成员来做。" };
    }
    if (tier === "workspace" && EDIT_TOOLS.has(toolName)) return { behavior: "allow" };
    // 其余（命令、联网、你装的 MCP 工具、越界写入）都变成群里的审批卡
    const requestId = randomUUID();
    const decided = new Promise<PermissionResult>((resolve) => this.approvals.set(requestId, resolve));
    this.emit({
      kind: "approval_request",
      requestId,
      action: toolName,
      detail: decisionReason ? `${decisionReason}\n${JSON.stringify(input)}` : JSON.stringify(input),
    });
    return decided;
  };

  private async consume(q: Query): Promise<void> {
    try {
      for await (const msg of q) this.translate(msg);
    } catch (e) {
      this.emit({ kind: "error", message: e instanceof Error ? e.message : String(e) });
      this.emit({ kind: "status", state: "error" });
    }
  }

  private translate(msg: SDKMessage): void {
    const sid = (msg as { session_id?: string }).session_id;
    if (sid && sid !== this.sessionId) this.emit({ kind: "session", sessionId: sid });

    switch (msg.type) {
      case "stream_event": {
        // 只转发主会话的文字增量；子代理的输出不进群
        if (msg.parent_tool_use_id !== null) return;
        const ev = msg.event;
        if (ev.type === "message_start") {
          this.drafts.clear();
          this.blockIds.clear();
        } else if (ev.type === "content_block_start" && ev.content_block.type === "tool_use") {
          const b = ev.content_block;
          this.blockIds.set(ev.index, b.id);
          if (b.name.startsWith(GROUP_TOOL_PREFIX)) this.drafts.start(b.id, b.name);
        } else if (ev.type === "content_block_delta") {
          const d = ev.delta;
          if (d.type === "text_delta" && d.text) this.emit({ kind: "text", text: d.text, delta: true });
          else if (d.type === "thinking_delta" && d.thinking) this.emit({ kind: "thinking", text: d.thinking });
          else if (d.type === "input_json_delta") {
            const id = this.blockIds.get(ev.index);
            const text = id ? this.drafts.push(id, d.partial_json) : undefined;
            if (id && text !== undefined) this.emit({ kind: "draft", callId: id, text });
          }
        }
        return;
      }
      case "assistant": {
        // 子代理的输出不是成员的回答：文字进工作日志，工具调用照常显示（带上「子代理」），让你看得到过程
        const sub = msg.parent_tool_use_id !== null;
        const u = msg.message.usage;
        // 主代理最后一次调用的输入 + 输出 ≈ 这一轮结束时的上下文
        if (!sub && u) this.lastContext = u.input_tokens + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + u.output_tokens;
        for (const block of msg.message.content) {
          if (block.type === "text" && block.text) {
            if (sub) this.emit({ kind: "worklog", text: `子代理：${block.text}` });
            else this.emit({ kind: "text", text: block.text, delta: false });
          } else if (block.type === "thinking" && block.thinking) this.emit({ kind: "worklog", text: block.thinking });
          else if (block.type === "tool_use")
            this.emit({
              kind: "tool_call",
              callId: block.id,
              name: sub ? `子代理·${block.name}` : block.name,
              input: block.input,
              viaGroupMcp: block.name.startsWith(GROUP_TOOL_PREFIX),
            });
        }
        return;
      }
      case "user": {
        const content = msg.message.content;
        if (!Array.isArray(content)) return;
        for (const block of content) {
          if (block.type !== "tool_result") continue;
          const text =
            typeof block.content === "string"
              ? block.content
              : (block.content ?? []).map((c) => ("text" in c ? c.text : `[${c.type}]`)).join("");
          this.emit({ kind: "tool_result", callId: block.tool_use_id, ok: !block.is_error, summary: text.slice(0, 500) });
        }
        return;
      }
      case "result": {
        // 我们主动打断时 SDK 报 error_during_execution，这里还原成 interrupted
        const interrupted = this.interrupting && msg.subtype !== "success";
        this.interrupting = false;
        if (msg.subtype !== "success" && !interrupted) this.emit({ kind: "worklog", text: `这一轮异常结束：${msg.subtype}` });
        this.emit({
          kind: "turn_end",
          stopReason: interrupted ? "interrupted" : msg.subtype === "success" ? (msg.stop_reason ?? "end_turn") : msg.subtype,
          usage: {
            // Anthropic 的 input_tokens 不含缓存命中和写缓存的部分；Codex、agy 报的输入都含缓存，这里统一成「总输入」
            inputTokens: msg.usage.input_tokens + (msg.usage.cache_read_input_tokens ?? 0) + (msg.usage.cache_creation_input_tokens ?? 0),
            outputTokens: msg.usage.output_tokens,
            cachedInputTokens: msg.usage.cache_read_input_tokens,
            ...(this.lastContext ? { contextTokens: this.lastContext } : {}),
            ...contextWindowOf(msg.modelUsage, this.member.model),
          },
        });
        this.emit({ kind: "status", state: "idle" });
        return;
      }
      default:
        return;
    }
  }
}

/** SDK 的 modelUsage 里带每个模型的上下文窗口：优先成员选的模型，否则取最大的 */
function contextWindowOf(modelUsage: Record<string, { contextWindow?: number }> | undefined, model: string): { contextWindow?: number } {
  const entries = Object.entries(modelUsage ?? {});
  const hit = entries.find(([k]) => k === model || k.startsWith(model))?.[1]?.contextWindow;
  const w = hit ?? Math.max(0, ...entries.map(([, v]) => v.contextWindow ?? 0));
  return w ? { contextWindow: w } : {};
}

export class ClaudeAdapter implements ProviderAdapter {
  readonly id = "claude";
  readonly label = "Claude Code";

  async listModels(): Promise<ModelInfo[]> {
    try {
      return await listModelsViaSdk();
    } catch {
      return FALLBACK_MODELS;
    }
  }

  createSession(member: MemberSpec, opts?: SessionOptions): ClaudeSession {
    return new ClaudeSession(member, opts);
  }
}

/** 起一个不发消息的空会话，问 Claude Code 当前账号能用哪些模型，问完就关。 */
async function listModelsViaSdk(): Promise<ModelInfo[]> {
  const input = new InputQueue();
  const q = query({
    prompt: input,
    options: { ...exeOption(), settingSources: [], strictMcpConfig: true, env: childEnv(), cwd: process.cwd() },
  });
  try {
    const timeout = new Promise<never>((_, reject) => setTimeout(() => reject(new Error("supportedModels 超时")), 30_000).unref());
    const models = await Promise.race([q.supportedModels(), timeout]);
    return versionedModels(
      models.map((m) => ({
        id: m.value,
        label: m.displayName,
        efforts: m.supportedEffortLevels?.length ? m.supportedEffortLevels : m.supportsEffort === false ? [] : EFFORTS,
      })),
    );
  } finally {
    input.close();
    for await (const _ of q) {
      // 读完剩余消息，让子进程正常退出
    }
  }
}

/**
 * 只列带版本号的模型：Claude Code 把最新一代报成别名（opus、sonnet…，标签是「Opus 5.5」），
 * 这里按标签换成版本号 id（claude-opus-5-5），这样成员用的模型不会在 Claude 升级时悄悄变掉。
 * 「default」去掉；换不出版本号的别名原样保留。
 */
export function versionedModels(models: ModelInfo[]): ModelInfo[] {
  const out: ModelInfo[] = [];
  const seen = new Set<string>();
  for (const m of models) {
    if (m.id === "default") continue;
    let id = m.id;
    if (!id.startsWith("claude-")) {
      const v = /^(?:claude\s+)?([a-z]+)\s+(\d+(?:\.\d+)?)$/i.exec(m.label.trim());
      if (v && v[1]!.toLowerCase() === id.toLowerCase()) id = `claude-${v[1]!.toLowerCase()}-${v[2]!.replace(".", "-")}`;
    }
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ ...m, id });
  }
  return out;
}

/** 离线或 SDK 出错时的兜底表 */
const FALLBACK_MODELS: ModelInfo[] = (() => {
    return [
      { id: "claude-opus-5-5", label: "Claude Opus 5.5", efforts: EFFORTS, defaultEffort: "medium", contextWindow: 1_000_000 },
      { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", efforts: EFFORTS, defaultEffort: "high", contextWindow: 1_000_000 },
      { id: "claude-haiku-5-5", label: "Claude Haiku 5.5", efforts: EFFORTS, defaultEffort: "medium", contextWindow: 1_000_000 },
      { id: "claude-fable-5-2", label: "Claude Fable 5.2", efforts: EFFORTS, defaultEffort: "high", contextWindow: 1_000_000 },
    ];
})();
