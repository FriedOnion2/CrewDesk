// Antigravity CLI 适配器：通过 `agy acp`（Agent Client Protocol over stdio）驱动 agy。
//
// 实测结论（agy 1.5.26，见 scripts/probe-agy.ts）：
// - 一个 `agy acp` 进程可以同时承载多个会话，每个会话用 session/set_config_option 各自选模型 / 思考档位 / 模式，
//   并发 prompt 互不干扰。所以默认每个适配器共享一个进程（processMode: "shared"）；需要隔离时用 "per-member"，
//   或给共享进程加 `--process-per-session`（agy 自己为每个会话起 worker）。
// - `agy acp` 不接受 --model / --effort / --settings / --disable-slash-commands（会打印用法后退出），
//   模型、档位、模式都走 ACP 的 configOptions；斜杠命令只能靠在提示前面转义规避。
// - initialize 声明 mcpCapabilities.http=true，群聊 MCP 以 HTTP + Authorization 头挂在 session/new 的 mcpServers 上；
//   同一进程里多个会话挂同名服务器时 agy 会自动加后缀（group_chat_3a092873），各自的令牌/身份互不串。
//   agy 调 MCP 工具的方式是 call_mcp_tool {ServerName, ToolName, Arguments}，而且每次都会发 session/request_permission
//   （kind=execute）——群聊工具由适配器自动放行。工具 schema 被 agy 缓存在 ~/.gemini/antigravity-cli/mcp/<server>/。
// - 系统提示：agy 只认 session/new 的 _meta.antigravity.systemPrompt = { append: "<text>" }；标准 systemPrompt 字段会被静默忽略。
// - 只读：agy 的 plan 模式不是只读（会写计划文件并停下等批准）；default 模式在用户的 AUTO 预设下工作区内写文件不问。
//   所以客户端声明 fs 能力，agy 写文件前就会发权限请求，适配器对只读成员自动拒绝，fs/write_text_file 也兜底拒绝。
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import type * as acp from "@agentclientprotocol/sdk/unstable";
import { BaseSession, groupRules } from "../core/base-session.js";
import type {
  AgentSession,
  Effort,
  MemberSpec,
  ModelInfo,
  PermissionTier,
  ProviderAdapter,
  SessionOptions,
  Usage,
} from "../core/types.js";
import type { CliInfo } from "../shared/types.js";
import { AgyAcpProcess, agyCliInfo, findAgy, resolveAgyExe, type AgyProcessOptions, type SessionRoute } from "./agy/process.js";

const EFFORT_ORDER: Effort[] = ["low", "medium", "high", "xhigh", "max", "ultra"];
const EFFORT_SUFFIX = /^(.*)-(low|medium|high|xhigh|max|ultra)$/;
const GROUP_SERVER_NAME = "group_chat";
const GROUP_TOOLS = ["member_guide", "post_message", "share_artifact", "update_task", "request_approval", "read_history", "read_context", "read_spec", "compact_spec", "search_history", "create_task", "cancel_task", "capture_page", "schedule_wake", "conclude_discussion", "hand_off", "steer_member"];
/** readonly 档位下自动拒绝的工具种类 */
const WRITE_KINDS = new Set<string>(["edit", "delete", "move", "execute"]);
/**
 * 权限档位 → agy 的会话模式（configOptions 里 category=mode）。
 * 注意 agy 的 plan 模式不是只读：它会先写 implementation_plan.md 再停下等批准，群聊场景里等于卡住，
 * 所以 readonly 用 default 模式 + 适配器自动拒绝写/执行类权限请求 + 系统提示里声明只读。
 */
const TIER_MODE: Record<PermissionTier, string> = {
  readonly: "default",
  workspace: "accept-edits",
  exec: "default",
};

export interface AgyAdapterOptions extends AgyProcessOptions {
  /** shared：所有成员共用一个 agy acp 进程（默认）；per-member：每个成员一个进程 */
  processMode?: "shared" | "per-member";
}

export class AgyAdapter implements ProviderAdapter {
  readonly id: string = "agy";
  private shared: AgyAcpProcess | undefined;

  constructor(protected readonly opts: AgyAdapterOptions = {}) {}

  get label(): string {
    return "Antigravity CLI";
  }

  /** 通用 ACP 智能体：不套 agy 专有的模型列表和档位后缀 */
  get generic(): boolean {
    return false;
  }

  /** 每次起新进程时用的参数（通用 ACP 智能体的命令可能被改过） */
  protected processOptions(): AgyProcessOptions {
    return this.opts;
  }

  /** 配置改了：之后的会话起新进程；正在用旧进程的会话用完自然释放 */
  resetProcess(): void {
    this.shared = undefined;
  }

  async listModels(): Promise<ModelInfo[]> {
    // 每次刷新都重新找本机的 agy，用版本最新的那份
    if (!this.opts.exe) await findAgy(true);
    const out = await new Promise<string>((resolve, reject) => {
      execFile(resolveAgyExe(this.opts.exe), ["models"], { windowsHide: true, encoding: "utf8", timeout: 60_000 }, (err, stdout) =>
        err ? reject(err) : resolve(stdout),
      );
    });
    return parseModelList(out);
  }

  createSession(member: MemberSpec, opts?: SessionOptions): AgentSession {
    return new AgySession(member, opts ?? {}, this);
  }

  cliInfo(): Promise<CliInfo | null> {
    return this.generic || this.opts.exe ? Promise.resolve(null) : agyCliInfo();
  }

  /** @internal 会话拿进程：共享模式复用同一个，进程死了就重建 */
  acquireProcess(): AgyAcpProcess {
    let p: AgyAcpProcess;
    if ((this.opts.processMode ?? "shared") === "shared") {
      if (!this.shared || this.shared.dead) this.shared = new AgyAcpProcess(this.processOptions());
      p = this.shared;
    } else {
      p = new AgyAcpProcess(this.processOptions());
    }
    p.refs++;
    return p;
  }

  /** @internal */
  async releaseProcess(p: AgyAcpProcess): Promise<void> {
    p.refs--;
    if (p.refs > 0) return;
    if (p === this.shared) this.shared = undefined;
    await p.dispose();
  }
}

interface ToolState {
  name: string;
  title: string;
  kind: string | undefined;
  input: unknown;
  viaGroupMcp: boolean;
  reported: boolean;
  done: boolean;
}

interface PendingApproval {
  options: acp.PermissionOption[];
  resolve: (r: acp.RequestPermissionResponse) => void;
}

class AgySession extends BaseSession {
  systemRole?: string;
  private proc: AgyAcpProcess | undefined;
  private caps: acp.AgentCapabilities | undefined;
  private configOptions: acp.SessionConfigOption[] = [];
  /** 不支持系统提示时，群规则拼在第一轮提示前面 */
  private preamble: string | undefined;
  private tools = new Map<string, ToolState>();
  private approvals = new Map<string, PendingApproval>();
  private thought = "";
  private answer = "";
  /** session/load 回放历史期间不往外发事件 */
  private replaying = false;
  private cancelTimer: NodeJS.Timeout | undefined;
  private disposed = false;
  /** usage_update 报的上下文占用 */
  private context: { used: number; size: number } | undefined;

  constructor(
    member: MemberSpec,
    private readonly opts: SessionOptions,
    private readonly adapter: AgyAdapter,
  ) {
    super(member);
  }

  async start(): Promise<void> {
    if (this.proc) throw new Error(`${this.member.name} 已经启动`);
    this.emit({ kind: "status", state: "starting" });
    try {
      this.proc = this.adapter.acquireProcess();
      const init = await this.proc.ready();
      this.caps = init.agentCapabilities;
      const agent = this.proc.agent;

      const mcpServers = this.mcpServers();
      const rules = groupRules(this.member) + tierNote(this.member.permissionTier);
      // 系统提示：标准 sessionCapabilities.systemPrompt 优先；agy 1.5.26 只认 _meta.antigravity.systemPrompt.append（字符串），
      // 标准的 systemPrompt 字段它会收下但不生效（实测模型不知道其中内容）。都不支持时拼在第一轮提示前面。
      const sp = this.systemPromptParams(rules);
      if (!sp) this.preamble = rules;
      this.systemRole=sp && !this.adapter.generic ? this.member.rolePrompt : undefined;

      const resumeId = this.opts.resumeSessionId;
      let configOptions: acp.SessionConfigOption[] | null | undefined;
      if (resumeId) {
        // 先挂路由，resume/load 期间的 update 才不会丢；load 会回放历史，回放的内容不往外发
        this.proc.register(resumeId, this.route());
        if (this.caps?.sessionCapabilities?.resume) {
          const r = await agent.request("session/resume", { sessionId: resumeId, cwd: this.member.cwd, mcpServers, ...sp });
          configOptions = r.configOptions;
        } else if (this.caps?.loadSession) {
          this.replaying = true;
          try {
            const r = await agent.request("session/load", { sessionId: resumeId, cwd: this.member.cwd, mcpServers, ...sp });
            configOptions = r?.configOptions;
          } finally {
            this.replaying = false;
          }
        } else {
          throw new Error(`${this.adapter.label} 未声明 session/resume 或 session/load 能力，无法接续会话`);
        }
        this.preamble = undefined; // 续接的会话已经拿到过群规则
        this.emit({ kind: "session", sessionId: resumeId });
      } else {
        const r = await agent.request("session/new", { cwd: this.member.cwd, mcpServers, ...sp });
        this.proc.register(r.sessionId, this.route());
        configOptions = r.configOptions;
        this.emit({ kind: "session", sessionId: r.sessionId });
      }
      this.configOptions = configOptions ?? [];
      await this.configure();
      this.emit({ kind: "status", state: "idle", detail: this.describeConfig() });
    } catch (e) {
      const message = errMsg(e);
      this.emit({ kind: "error", message });
      this.emit({ kind: "status", state: "error", detail: message });
      throw e instanceof Error ? e : new Error(message);
    }
  }

  async sendTurn(text: string): Promise<void> {
    const sessionId = this.sessionId;
    if (!this.proc || !sessionId) throw new Error(`${this.member.name} 还没有会话`);
    const done = this.beginTurn();
    this.context = undefined;
    this.answer = "";
    this.thought = "";
    this.emit({ kind: "status", state: "running" });
    let body = escapeSlashCommand(text);
    if (this.preamble) {
      body = `${this.preamble}\n\n---\n\n${body}`;
      this.preamble = undefined;
    }
    this.proc.agent
      .request("session/prompt", { sessionId, prompt: [{ type: "text", text: body }] })
      .then((res) => this.finishTurn(res.stopReason, withContext(toUsage(res), this.context)))
      .catch((e: unknown) => {
        this.flushThought();
        this.clearCancelTimer();
        if (!this.turnInFlight) return;
        this.emit({ kind: "error", message: errMsg(e) });
        this.emit({ kind: "status", state: this.proc?.alive ? "idle" : "error" });
      });
    return done;
  }

  async interrupt(): Promise<void> {
    const sessionId = this.sessionId;
    if (!this.proc || !sessionId || !this.turnInFlight) return;
    // ACP：取消后客户端必须把挂起的权限请求答成 cancelled
    for (const [id, a] of this.approvals) {
      a.resolve({ outcome: { outcome: "cancelled" } });
      this.approvals.delete(id);
    }
    await this.proc.agent.notify("session/cancel", { sessionId });
    // 兜底：agent 迟迟不回 prompt 响应时自己结束这一轮
    this.clearCancelTimer();
    this.cancelTimer = setTimeout(() => {
      if (this.turnInFlight) this.finishTurn("cancelled", undefined);
    }, 15_000);
    this.cancelTimer.unref();
  }

  respondApproval(requestId: string, decision: "allow" | "deny"): void {
    const a = this.approvals.get(requestId);
    if (!a) return;
    this.approvals.delete(requestId);
    a.resolve(pickOption(a.options, decision));
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    const proc = this.proc;
    const sessionId = this.sessionId;
    if (proc && sessionId && proc.alive) {
      if (this.turnInFlight) await this.interrupt().catch(() => undefined);
      // session/close 释放共享进程里的会话并停掉它的后台任务；会话已落盘，之后仍可 session/resume（实测 close 后 resume 被接受）
      if (this.caps?.sessionCapabilities?.close) {
        await withTimeout(proc.agent.request("session/close", { sessionId }), 5000).catch(() => undefined);
      }
      proc.unregister(sessionId);
    }
    this.clearCancelTimer();
    for (const a of this.approvals.values()) a.resolve({ outcome: { outcome: "cancelled" } });
    this.approvals.clear();
    if (this.turnInFlight) this.settleTurn(new Error("会话已关闭"));
    if (proc) await this.adapter.releaseProcess(proc);
    this.proc = undefined;
    this.emit({ kind: "status", state: "stopped" });
  }

  // ---------- 会话配置 ----------

  private mcpServers(): acp.McpServer[] {
    const { url, token } = this.member.groupMcp;
    if (!this.caps?.mcpCapabilities?.http) {
      // `agy acp` 不接受 --settings，也不允许改全局 MCP 列表，所以没有退路
      throw new Error(`${this.adapter.label} 不支持 HTTP 方式的 MCP，接不上群聊工具（发言、派活、审批都靠它），所以没法当群成员`);
    }
    return [{ type: "http", name: GROUP_SERVER_NAME, url, headers: [{ name: "Authorization", value: `Bearer ${token}` }] }];
  }

  private systemPromptParams(text: string): { systemPrompt?: acp.SystemPrompt; _meta?: Record<string, unknown> } | undefined {
    if (this.caps?.sessionCapabilities?.systemPrompt) {
      return { systemPrompt: { mode: "append", content: [{ type: "text", text }] } };
    }
    const meta = this.caps?._meta as { antigravity?: { systemPrompt?: { append?: boolean } } } | null | undefined;
    if (meta?.antigravity?.systemPrompt?.append === true) {
      return { _meta: { antigravity: { systemPrompt: { append: text } } } };
    }
    return undefined;
  }

  private async configure(): Promise<void> {
    if (this.adapter.generic) return this.configureGeneric();
    const { base } = splitModelId(this.member.model);
    const model = findOption(this.configOptions, "model");
    if (model) {
      const values = selectValues(model);
      const target = values.includes(base) ? base : values.includes(this.member.model) ? this.member.model : undefined;
      if (!target) throw new Error(`agy 不提供模型 ${this.member.model}（可选：${values.join(", ")}）`);
      if (model.currentValue !== target) await this.setOption(model.id, target);
    } else {
      // 老式接口：session/set_model 用带档位后缀的完整模型 id
      await this.proc!.agent.request("session/set_model", {
        sessionId: this.sessionId,
        modelId: `${base}-${this.member.effort}`,
      });
    }
    const thought = findOption(this.configOptions, "thought_level");
    if (thought) {
      const level = nearestEffort(this.member.effort, selectValues(thought));
      if (level && thought.currentValue !== level) await this.setOption(thought.id, level);
    }
    const mode = findOption(this.configOptions, "mode");
    const wantMode = TIER_MODE[this.member.permissionTier];
    if (mode && selectValues(mode).includes(wantMode) && mode.currentValue !== wantMode) await this.setOption(mode.id, wantMode);
  }

  /** 通用 ACP 智能体：模型选「默认」就不动；有 model 选项就按选项设，没有就试 session/set_model */
  private async configureGeneric(): Promise<void> {
    const want = this.member.model;
    if (want && want !== ACP_DEFAULT_MODEL) {
      const model = findOption(this.configOptions, "model");
      if (model) {
        const values = selectValues(model);
        if (!values.includes(want)) throw new Error(`${this.adapter.label} 不提供模型 ${want}（可选：${values.join(", ")}）`);
        if (model.currentValue !== want) await this.setOption(model.id, want);
      } else {
        try {
          await this.proc!.agent.request("session/set_model", { sessionId: this.sessionId, modelId: want });
        } catch (e) {
          this.emit({ kind: "worklog", text: `[提示] ${this.adapter.label} 没接受切换到模型 ${want}，这一轮用它自己的默认模型：${errMsg(e)}` });
        }
      }
    }
    const thought = findOption(this.configOptions, "thought_level");
    if (thought) {
      const level = nearestEffort(this.member.effort, selectValues(thought));
      if (level && thought.currentValue !== level) await this.setOption(thought.id, level);
    }
    const mode = findOption(this.configOptions, "mode");
    if (mode) {
      const values = selectValues(mode);
      const wantMode = genericMode(this.member.permissionTier, values);
      if (wantMode && mode.currentValue !== wantMode) await this.setOption(mode.id, wantMode);
    }
  }

  private async setOption(configId: string, value: string): Promise<void> {
    const r = await this.proc!.agent.request("session/set_config_option", { sessionId: this.sessionId!, configId, value });
    this.configOptions = r.configOptions;
  }

  private describeConfig(): string {
    return this.configOptions.map((o) => `${o.id}=${String(o.currentValue)}`).join(" ");
  }

  // ---------- 协议 → AgentEvent ----------

  private route(): SessionRoute {
    return {
      onUpdate: (u) => {
        if (!this.replaying) this.onUpdate(u);
      },
      onPermission: (req) => this.onPermission(req),
      onWriteFile: async (req) => {
        if (this.member.permissionTier === "readonly") {
          this.emit({ kind: "worklog", text: `只读成员：已拒绝写入 ${req.path}` });
          throw new Error("read-only member: file writes are not allowed");
        }
      },
      onProcessExit: (message) => {
        if (this.disposed) return;
        this.emit({ kind: "error", message });
        this.emit({ kind: "status", state: "error", detail: message });
      },
    };
  }

  private onUpdate(u: acp.SessionUpdate): void {
    if (u.sessionUpdate !== "agent_thought_chunk") this.flushThought();
    switch (u.sessionUpdate) {
      case "agent_message_chunk":
        if (u.content.type === "text" && u.content.text) {
          this.answer += u.content.text;
          this.emit({ kind: "text", text: u.content.text, delta: true });
        }
        break;
      case "agent_thought_chunk":
        if (u.content.type === "text" && u.content.text) {
          this.thought += u.content.text;
          this.emit({ kind: "thinking", text: u.content.text });
        }
        break;
      case "tool_call":
      case "tool_call_update": {
        const st = this.trackTool(u);
        if (!st.reported) {
          st.reported = true;
          this.emit({ kind: "tool_call", callId: u.toolCallId, name: st.name, input: st.input, viaGroupMcp: st.viaGroupMcp });
        }
        this.maybeToolResult(u.toolCallId, u.status, u.content, u.rawOutput);
        break;
      }
      case "plan":
        this.emit({ kind: "worklog", text: "计划：\n" + u.entries.map((e) => `- [${e.status}] ${e.content}`).join("\n") });
        break;
      case "notice":
        this.emit({ kind: "worklog", text: `[${u.severity}] ${u.title}${u.description ? `：${u.description}` : ""}` });
        break;
      case "config_option_update":
        this.configOptions = u.configOptions;
        break;
      case "usage_update":
        this.context = { used: u.used, size: u.size };
        break;
      default:
        // user_message_chunk / available_commands_update / current_mode_update / usage_update / session_info_update 等不外发
        break;
    }
  }

  private trackTool(t: {
    toolCallId: string;
    name?: string | null;
    title?: string | null;
    kind?: string | null;
    rawInput?: unknown;
  }): ToolState {
    const { toolCallId: id, name, title, kind, rawInput } = t;
    let st = this.tools.get(id);
    if (!st) {
      const n = name || title || "tool";
      st = { name: n, title: title || n, kind: kind ?? undefined, input: null, viaGroupMcp: false, reported: false, done: false };
      this.tools.set(id, st);
    } else if (!st.reported) {
      if (name) st.name = name;
      if (title) st.title = title;
    }
    if (kind) st.kind = kind;
    if (rawInput !== undefined && rawInput !== null) st.input = rawInput;
    if (!st.viaGroupMcp) st.viaGroupMcp = isGroupTool(name, title, kind, rawInput);
    // agy 的 MCP 调用统一是 call_mcp_tool {ServerName, ToolName, Arguments}：对外改成工具名 + 参数
    const mcp = asMcpCall(rawInput);
    if (mcp && !st.reported) {
      st.name = st.viaGroupMcp ? mcp.tool : `${mcp.server}/${mcp.tool}`;
      st.input = mcp.args;
    }
    return st;
  }

  private maybeToolResult(id: string, status: string | null | undefined, content: acp.ToolCallContent[] | null | undefined, rawOutput: unknown): void {
    if (status !== "completed" && status !== "failed") return;
    const st = this.tools.get(id);
    if (!st || st.done) return;
    st.done = true;
    this.emit({ kind: "tool_result", callId: id, ok: status === "completed", summary: summarizeToolOutput(content, rawOutput) });
    // agy 的 Auto 预设 / 自动审查可能不发权限请求就直接写文件，适配器拦不住，只能事后报出来
    if (status === "completed" && this.member.permissionTier === "readonly" && st.kind && ["edit", "delete", "move"].includes(st.kind)) {
      this.emit({ kind: "worklog", text: `[警告] 只读成员的写操作未经审批就被 ${this.adapter.label} 执行了：${st.title}` });
    }
  }

  private flushThought(): void {
    const t = this.thought.trim();
    this.thought = "";
    if (t) this.emit({ kind: "worklog", text: t });
  }

  private finishTurn(stopReason: string, usage: Usage | undefined): void {
    this.flushThought();
    this.clearCancelTimer();
    if (!this.turnInFlight) return;
    // 一轮结束时补一条完整回答（delta:false），方便 Hub 把它作为群消息发出
    if (this.answer.trim()) this.emit({ kind: "text", text: this.answer, delta: false });
    this.answer = "";
    this.emit({ kind: "status", state: "idle" });
    this.emit({ kind: "turn_end", stopReason, usage });
  }

  private clearCancelTimer(): void {
    if (this.cancelTimer) clearTimeout(this.cancelTimer);
    this.cancelTimer = undefined;
  }

  private onPermission(req: acp.RequestPermissionRequest): Promise<acp.RequestPermissionResponse> {
    const tc = req.toolCall;
    const st = this.trackTool(tc);
    // 群聊 MCP 是我们自己的工具，直接放行（真正需要审批的操作由 request_approval 工具走群里）
    if (st.viaGroupMcp) return Promise.resolve(pickOption(req.options, "allow"));
    // 只读只管「不改项目」：改文件、删文件、跑 shell 命令自动拒绝；调你装的 MCP（比如电脑操作）不算，照常走审批卡
    const mcpCall = st.kind === "execute" && isMcpCall(tc.rawInput);
    if (this.member.permissionTier === "readonly" && st.kind && WRITE_KINDS.has(st.kind) && !mcpCall) {
      this.emit({ kind: "worklog", text: `只读成员：已自动拒绝 ${st.title}` });
      return Promise.resolve(pickOption(req.options, "deny"));
    }
    const requestId = randomUUID();
    return new Promise((resolve) => {
      this.approvals.set(requestId, { options: req.options, resolve });
      this.emit({
        kind: "approval_request",
        requestId,
        action: st.title,
        detail: describePermission(tc, req.options),
      });
    });
  }
}

// ---------- 纯函数 ----------

/** 通用 ACP 智能体的「用它自己的默认模型」 */
export const ACP_DEFAULT_MODEL = "default";

/**
 * 通用 ACP 智能体的会话模式：各家叫法不一样，只认几个常见的名字。
 * 只读和命令审批都要「每次都问」的模式，写工作区要「自动接受编辑」的模式；找不到就不动。
 * 绝不选 bypass / yolo 一类跳过审批的模式。
 */
export function genericMode(tier: PermissionTier, values: string[]): string | undefined {
  const pick = (names: string[]) => values.find((v) => names.includes(v.toLowerCase().replace(/[-_\s]/g, "")));
  if (tier === "workspace") return pick(["acceptedits", "autoedit", "autoaccept"]) ?? pick(["default", "ask", "normal"]);
  return pick(["default", "ask", "normal"]);
}

export function splitModelId(id: string): { base: string; effort?: Effort } {
  const m = EFFORT_SUFFIX.exec(id);
  return m ? { base: m[1]!, effort: m[2] as Effort } : { base: id };
}

/** 在可选档位里挑最接近的；等距时取较低的一档（省额度） */
export function nearestEffort(want: Effort, available: string[]): string | undefined {
  const avail = available.filter((a): a is Effort => (EFFORT_ORDER as string[]).includes(a));
  if (avail.length === 0) return available[0];
  if (avail.includes(want)) return want;
  const w = EFFORT_ORDER.indexOf(want);
  let best = avail[0]!;
  for (const a of avail) {
    const d = Math.abs(EFFORT_ORDER.indexOf(a) - w);
    const bd = Math.abs(EFFORT_ORDER.indexOf(best) - w);
    if (d < bd || (d === bd && EFFORT_ORDER.indexOf(a) < EFFORT_ORDER.indexOf(best))) best = a;
  }
  return best;
}

/** 解析 `agy models`（每行 id<TAB>label），把档位后缀归并到基础模型上 */
export function parseModelList(out: string): ModelInfo[] {
  const byBase = new Map<string, ModelInfo>();
  for (const raw of out.split(/\r?\n/)) {
    const [id, label] = raw.split("\t");
    if (!id || label === undefined) continue;
    const { base, effort } = splitModelId(id.trim());
    let info = byBase.get(base);
    if (!info) {
      info = { id: base, label: label.trim().replace(/\s*\((low|medium|high|xhigh|extra|max)\)\s*$/i, ""), efforts: [] };
      byBase.set(base, info);
    }
    if (effort && !info.efforts.includes(effort)) info.efforts.push(effort);
  }
  for (const info of byBase.values()) {
    info.efforts.sort((a, b) => EFFORT_ORDER.indexOf(a) - EFFORT_ORDER.indexOf(b));
    if (info.efforts.length) info.defaultEffort = info.efforts.includes("high") ? "high" : info.efforts[info.efforts.length - 1];
  }
  return [...byBase.values()];
}

export function findOption(opts: acp.SessionConfigOption[], category: string): (acp.SessionConfigOption & { type: "select" }) | undefined {
  const o = opts.find((x) => x.category === category || x.id === category);
  return o && o.type === "select" ? (o as acp.SessionConfigOption & { type: "select" }) : undefined;
}

export function selectValues(o: { options: acp.SessionConfigSelectOptions }): string[] {
  const out: string[] = [];
  for (const x of o.options as Array<acp.SessionConfigSelectOption | acp.SessionConfigSelectGroup>) {
    if ("group" in x) out.push(...x.options.map((y) => y.value));
    else out.push(x.value);
  }
  return out;
}

/**
 * 判断一次工具调用是不是群聊 MCP 的工具。只看工具名和 MCP 服务名字段，不看标题：
 * agy 调 MCP 工具前会先 read_file 读 ~/.gemini/antigravity-cli/mcp/group_chat*\/<tool>.json，标题里也带 group_chat。
 */
function isGroupTool(name: string | null | undefined, title: string | null | undefined, kind: string | null | undefined, rawInput: unknown): boolean {
  const re = /group[_-]chat/i;
  if (name) {
    if (re.test(name)) return true;
    if (GROUP_TOOLS.includes(name)) return true;
  } else if (title && re.test(title) && kind !== "read" && kind !== "search") {
    return true;
  }
  if (rawInput && typeof rawInput === "object") {
    for (const [k, v] of Object.entries(rawInput as Record<string, unknown>)) {
      if (/server/i.test(k) && typeof v === "string" && re.test(v)) return true;
    }
  }
  return false;
}

function asMcpCall(rawInput: unknown): { server: string; tool: string; args: unknown } | undefined {
  if (!rawInput || typeof rawInput !== "object") return undefined;
  const r = rawInput as { ServerName?: unknown; ToolName?: unknown; Arguments?: unknown };
  if (typeof r.ServerName !== "string" || typeof r.ToolName !== "string") return undefined;
  return { server: r.ServerName, tool: r.ToolName, args: r.Arguments ?? null };
}

function pickOption(options: acp.PermissionOption[], decision: "allow" | "deny"): acp.RequestPermissionResponse {
  const prefs = decision === "allow" ? ["allow_once", "allow_always"] : ["reject_once", "reject_always"];
  for (const kind of prefs) {
    const o = options.find((x) => x.kind === kind);
    if (o) return { outcome: { outcome: "selected", optionId: o.optionId } };
  }
  return { outcome: { outcome: "cancelled" } };
}

function describePermission(tc: acp.ToolCallUpdate, options: acp.PermissionOption[]): string {
  const parts: string[] = [];
  if (tc.kind) parts.push(`类型：${tc.kind}`);
  if (tc.rawInput !== undefined) parts.push(`参数：${clip(JSON.stringify(tc.rawInput), 500)}`);
  const c = summarizeToolOutput(tc.content, undefined);
  if (c) parts.push(c);
  if (tc.locations?.length) parts.push(`位置：${tc.locations.map((l) => l.path).join(", ")}`);
  parts.push(`选项：${options.map((o) => `${o.name}(${o.kind})`).join(" / ")}`);
  return parts.join("\n");
}

function summarizeToolOutput(content: acp.ToolCallContent[] | null | undefined, rawOutput: unknown): string {
  const parts: string[] = [];
  for (const c of content ?? []) {
    if (c.type === "content" && c.content.type === "text") parts.push(c.content.text);
    else if (c.type === "diff") parts.push(`diff ${c.path}`);
    else if (c.type === "terminal") parts.push(`terminal ${c.terminalId}`);
  }
  if (!parts.length && rawOutput !== undefined && rawOutput !== null) {
    parts.push(typeof rawOutput === "string" ? rawOutput : JSON.stringify(rawOutput));
  }
  return clip(parts.join("\n"), 400);
}

function withContext(u: Usage | undefined, ctx: { used: number; size: number } | undefined): Usage | undefined {
  if (!ctx) return u;
  return { ...(u ?? {}), contextTokens: ctx.used, ...(ctx.size ? { contextWindow: ctx.size } : {}) };
}

/**
 * 群匠里「入」统一含缓存命中（和 Claude、Codex 一致）。ACP 没说 inputTokens 含不含缓存，
 * agy 报的是不含的（缓存读常常是 inputTokens 的几十倍）：缓存读比输入还多、或 totalTokens 能对上「输入+缓存+输出」时补回去。
 */
export function toUsage(res: Pick<acp.PromptResponse, "usage">): Usage | undefined {
  const u = res.usage;
  if (!u) return undefined;
  const read = u.cachedReadTokens ?? 0;
  const write = u.cachedWriteTokens ?? 0;
  const exclusive = read + write > 0 && (read > u.inputTokens || (u.totalTokens ?? 0) >= u.inputTokens + read + write + u.outputTokens);
  return {
    inputTokens: exclusive ? u.inputTokens + read + write : u.inputTokens,
    outputTokens: u.outputTokens,
    cachedInputTokens: u.cachedReadTokens ?? undefined,
  };
}

/** agy 调 MCP 工具时 rawInput 里带 ServerName/ToolName */
function isMcpCall(rawInput: unknown): boolean {
  if (!rawInput || typeof rawInput !== "object") return false;
  return Object.keys(rawInput as Record<string, unknown>).some((k) => /^server_?name$/i.test(k));
}

function tierNote(tier: PermissionTier): string {
  if (tier === "readonly")
    return "\n\n你是只读成员：不要修改、创建或删除项目文件，不要跑 shell 命令，这类调用会被自动拒绝。你的其他能力（子代理、你装的 MCP 工具等）照常可用，需要时会请用户在群里批准。";
  return "";
}

/** agy 会把以 / 开头的提示当斜杠命令（acp 模式没有 --disable-slash-commands），前面垫一个零宽空格 */
function escapeSlashCommand(text: string): string {
  return /^\s*\//.test(text) ? String.fromCharCode(0x200b) + text : text;
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("timeout")), ms);
    p.then(
      (v) => (clearTimeout(t), resolve(v)),
      (e: unknown) => (clearTimeout(t), reject(e)),
    );
  });
}

function clip(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n)}…` : s;
}

function errMsg(e: unknown): string {
  if (e instanceof Error) return e.message;
  if (e && typeof e === "object" && "message" in e) return String((e as { message: unknown }).message);
  return String(e);
}
