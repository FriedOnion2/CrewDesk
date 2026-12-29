// Codex 适配器：每个成员一个 `codex app-server` 子进程，走 JSON-RPC（stdio，一行一个 JSON）。
//
// 用到的协议方法（见 vendor/codex-protocol/ClientRequest.ts / ServerNotification.ts / ServerRequest.ts）：
//   客户端 → 服务端：initialize, initialized(通知), thread/start, thread/resume, turn/start, turn/interrupt, model/list
//   服务端 → 客户端通知：turn/started, turn/completed, item/started, item/completed, item/agentMessage/delta,
//     item/reasoning/summaryTextDelta, item/reasoning/summaryPartAdded,
//     thread/tokenUsage/updated, error, warning, configWarning, mcpServer/startupStatus/updated, model/rerouted,
//     serverRequest/resolved
//   服务端 → 客户端请求（审批）：item/commandExecution/requestApproval, item/fileChange/requestApproval,
//     item/permissions/requestApproval, mcpServer/elicitation/request, 以及旧版 execCommandApproval / applyPatchApproval
//
// Windows 上怎么拉起 codex 见 ./codex/spawn.ts。

import { readFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { BaseSession, groupRules } from "../core/base-session.js";
import type { AgentSession, Effort, MemberSpec, ModelInfo, ProviderAdapter, SessionOptions, Usage } from "../core/types.js";
import type { CliInfo } from "../shared/types.js";
import type {
  AskForApproval,
  ModelListResponse,
  RequestId,
  SandboxMode,
  ThreadItem,
  ThreadOverrides,
  ThreadStartResponse,
  TokenUsageBreakdown,
  Turn,
  TurnStartParams,
} from "./codex/protocol.js";
import { CodexRpc } from "./codex/rpc.js";
import { cleanModeOverrides, prepareCleanCodexHome } from "./codex/isolation.js";
import { readCapOverrides } from "./codex/context-cap.js";
import { codexCliInfo, findCodex, killTree, spawnCodex } from "./codex/spawn.js";

/** 群聊 MCP 在 codex 配置里的名字；工具调用的 server 等于它时 viaGroupMcp = true */
export const GROUP_MCP_NAME = "group_chat";
/** 群聊 MCP 的 Bearer 令牌通过这个环境变量交给子进程（mcp_servers.<name>.bearer_token_env_var） */
const TOKEN_ENV = "AIWG_GROUP_MCP_TOKEN";

const EFFORTS: readonly Effort[] = ["low", "medium", "high", "xhigh", "max", "ultra"];
const isEffort = (s: string): s is Effort => (EFFORTS as readonly string[]).includes(s);

export interface CodexAdapterOptions {
  /** 额外的 `-c key=value` 覆盖，原样追加到每个 app-server 的命令行 */
  extraConfig?: string[];
  /** 测试用：替换生成干净 CODEX_HOME 的函数（返回子进程环境变量，null 表示退回 -c 覆盖） */
  cleanHomeEnv?: () => Record<string, string> | null;
}

export class CodexAdapter implements ProviderAdapter {
  readonly id = "codex";
  readonly label = "Codex";

  constructor(private readonly opts: CodexAdapterOptions = {}) {}

  createSession(member: MemberSpec, opts?: SessionOptions): AgentSession {
    return new CodexSession(member, opts ?? {}, this.opts);
  }

  cliInfo(): Promise<CliInfo | null> {
    return codexCliInfo();
  }

  /** 优先用协议的 model/list（起一个临时 app-server，不建线程、不耗额度）；失败则读 model_catalog_json。 */
  async listModels(): Promise<ModelInfo[]> {
    // 每次刷新都重新找本机的 codex：你更新了它，刷新或重启后就换上新的
    await findCodex(true);
    const catalog = await readCatalog().catch(() => [] as ModelInfo[]);
    try {
      const models = await listModelsViaAppServer();
      if (models.length === 0 && catalog.length) return catalog;
      const ctx = new Map(catalog.map((m) => [m.id, m.contextWindow]));
      return models.map((m) => ({ ...m, contextWindow: m.contextWindow ?? ctx.get(m.id) }));
    } catch (e) {
      if (catalog.length) return catalog;
      throw e;
    }
  }
}

function tomlString(s: string): string {
  return JSON.stringify(s); // JSON 字符串转义是 TOML 基本字符串的子集
}

function baseArgs(extra: string[] = []): string[] {
  return [
    "app-server",
    // 用户配置里的 notify 钩子会在每轮结束时拉起桌面端的外部程序，群聊成员不需要
    "-c",
    "notify=[]",
    ...extra.flatMap((kv) => ["-c", kv]),
  ];
}

async function handshake(rpc: CodexRpc): Promise<void> {
  await rpc.request("initialize", {
    clientInfo: { name: "ai_workgroup", title: "AI Workgroup", version: "0.0.1" },
    capabilities: { experimentalApi: false, requestAttestation: false },
  });
  rpc.notify("initialized");
}

async function listModelsViaAppServer(): Promise<ModelInfo[]> {
  const child = spawnCodex(baseArgs(), { cwd: tmpdir() });
  const rpc = new CodexRpc(child);
  try {
    await withTimeout(handshake(rpc), 20_000, "codex app-server initialize 超时");
    const out: ModelInfo[] = [];
    let cursor: string | null = null;
    do {
      const page: ModelListResponse = await withTimeout(
        rpc.request<ModelListResponse>("model/list", { cursor, includeHidden: false }),
        20_000,
        "model/list 超时",
      );
      for (const m of page.data) {
        if (m.hidden) continue;
        const efforts = m.supportedReasoningEfforts.map((e) => e.reasoningEffort).filter(isEffort);
        out.push({
          id: m.id,
          label: m.displayName || m.id,
          efforts,
          defaultEffort: isEffort(m.defaultReasoningEffort) ? m.defaultReasoningEffort : undefined,
          inputs: m.inputModalities,
        });
      }
      cursor = page.nextCursor;
    } while (cursor);
    return out;
  } finally {
    child.stdin.end();
    killTree(child);
  }
}

/** 读 ~/.codex/config.toml 顶层的 model_catalog_json 指向的目录文件（只读） */
async function readCatalog(): Promise<ModelInfo[]> {
  const home = process.env.CODEX_HOME || join(homedir(), ".codex");
  const toml = await readFile(join(home, "config.toml"), "utf8");
  const top = toml.split(/^\s*\[/m)[0] ?? "";
  const m = /^\s*model_catalog_json\s*=\s*(?:'([^']*)'|"((?:[^"\\]|\\.)*)")/m.exec(top);
  if (!m) return [];
  const path = m[1] ?? JSON.parse(`"${m[2]}"`);
  const data = JSON.parse(await readFile(path, "utf8")) as {
    models?: {
      slug: string;
      display_name?: string;
      supported_reasoning_levels?: { effort: string }[];
      default_reasoning_level?: string;
      context_window?: number;
      input_modalities?: string[];
    }[];
  };
  return (data.models ?? []).map((x) => ({
    id: x.slug,
    label: x.display_name || x.slug,
    efforts: (x.supported_reasoning_levels ?? []).map((l) => l.effort).filter(isEffort),
    defaultEffort: x.default_reasoning_level && isEffort(x.default_reasoning_level) ? x.default_reasoning_level : undefined,
    contextWindow: x.context_window,
    inputs: x.input_modalities,
  }));
}

function withTimeout<T>(p: Promise<T>, ms: number, msg: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(msg)), ms);
    p.then(
      (v) => (clearTimeout(t), resolve(v)),
      (e) => (clearTimeout(t), reject(e)),
    );
  });
}

function permissionMapping(tier: MemberSpec["permissionTier"]): { sandbox: SandboxMode; approvalPolicy: AskForApproval } {
  switch (tier) {
    case "readonly":
      return { sandbox: "read-only", approvalPolicy: "never" };
    case "workspace":
      return { sandbox: "workspace-write", approvalPolicy: "never" };
    case "exec":
      return { sandbox: "workspace-write", approvalPolicy: "on-request" };
  }
}

const clip = (s: string, n = 200) => (s.length > n ? `${s.slice(0, n)}…` : s);

const ZERO: TokenUsageBreakdown = { totalTokens: 0, inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0 };
const USAGE_KEYS = Object.keys(ZERO) as (keyof TokenUsageBreakdown)[];
function diff(a: TokenUsageBreakdown, b: TokenUsageBreakdown): TokenUsageBreakdown {
  const out = { ...ZERO };
  for (const k of USAGE_KEYS) out[k] = (a[k] ?? 0) - (b[k] ?? 0);
  return out;
}

interface PendingApproval {
  rpcId: RequestId;
  method: string;
  params: any;
}

class CodexSession extends BaseSession {
  systemRole?: string;
  private rpc: CodexRpc | undefined;
  private child: ReturnType<typeof spawnCodex> | undefined;
  private threadId: string | undefined;
  private turnId: string | undefined;
  private turnStarting: Promise<unknown> | undefined;
  private approvals = new Map<string, PendingApproval>();
  private disposing = false;
  private exited: Promise<void> | undefined;

  // 用量：thread/tokenUsage/updated 给的是线程累计 total 和最近一次模型调用 last。
  // 服务端会重放旧值（中断时、resume 后），重放的 total 不变，所以按 total 的增量累计这一轮的用量。
  private prevTotal: TokenUsageBreakdown | undefined;
  private turnUsageAcc: TokenUsageBreakdown = { ...ZERO };
  /** 最近一次模型调用的 total ≈ 当前上下文；窗口由 app-server 报 */
  private lastContext = 0;
  private contextWindow = 0;
  private turnSawModelItem = false;
  private turnError: string | undefined;

  constructor(
    member: MemberSpec,
    private readonly opts: SessionOptions,
    private readonly adapterOpts: CodexAdapterOptions,
  ) {
    super(member);
  }

  async start(): Promise<void> {
    if (this.rpc) return;
    const m = this.member;
    this.emit({ kind: "status", state: "starting" });

    // 干净模式优先用群成员专用的 CODEX_HOME（连你的 ~/.codex/AGENTS.md 都不读）；
    // 做不到（比如你用 OpenAI 账号登录）时退回到用 -c 关掉插件和其他 MCP 服务器。
    // 注意：两种模式的会话存在不同的 home 里，成员切换「继承个人设置」后要开新会话。
    const cleanHome = m.inheritPersonalSetup ? null : (this.adapterOpts.cleanHomeEnv ?? prepareCleanCodexHome)();
    if (!m.inheritPersonalSetup && !cleanHome) {
      this.emit({ kind: "worklog", text: "干净模式退回到部分隔离：插件和 MCP 已关，但仍会读你的 ~/.codex/AGENTS.md" });
    }
    const args = baseArgs([
      `mcp_servers.${GROUP_MCP_NAME}.url=${tomlString(m.groupMcp.url)}`,
      `mcp_servers.${GROUP_MCP_NAME}.bearer_token_env_var=${tomlString(TOKEN_ENV)}`,
      // 群聊工具是我们自己的服务，调用不需要再走 codex 的工具审批
      `mcp_servers.${GROUP_MCP_NAME}.default_tools_approval_mode="approve"`,
      ...(m.inheritPersonalSetup || cleanHome ? [] : cleanModeOverrides(GROUP_MCP_NAME)),
      // 群设的上下文上限：只往小调，免得单次请求超过长上下文计价线
      ...(await readCapOverrides(m.model, m.contextCap)),
      ...(this.adapterOpts.extraConfig ?? []),
    ]);
    // Codex 桌面版可以在群匠运行时更新，旧版 WindowsApps 路径会随即失效。
    // 每次启动成员都重新问系统当前安装路径，避免复用上次启动时缓存的 exe。
    await findCodex(true).catch(() => undefined); // 找不到时 spawnCodex 会照旧报错
    const child = spawnCodex(args, { cwd: m.cwd, env: { ...m.env, ...cleanHome, [TOKEN_ENV]: m.groupMcp.token } });
    this.child = child;
    this.exited = new Promise((r) => child.once("exit", () => r()));
    const rpc = new CodexRpc(child);
    this.rpc = rpc;
    rpc.onNotification = (method, params) => this.onNotification(method, params);
    rpc.onServerRequest = (id, method, params) => this.onServerRequest(id, method, params);
    rpc.onClose = (err) => {
      if (this.disposing) return;
      this.emit({ kind: "error", message: err.message });
      this.emit({ kind: "status", state: "error", detail: err.message });
    };

    try {
      await withTimeout(handshake(rpc), 30_000, "codex app-server initialize 超时");
      const { sandbox, approvalPolicy } = permissionMapping(m.permissionTier);
      const overrides: ThreadOverrides = {
        model: m.model,
        cwd: m.cwd,
        sandbox,
        approvalPolicy,
        developerInstructions: groupRules(m),
        config: { model_reasoning_effort: m.effort },
      };
      let res: ThreadStartResponse;
      if (this.opts.resumeSessionId) {
        res = await rpc.request<ThreadStartResponse>("thread/resume", {
          threadId: this.opts.resumeSessionId,
          excludeTurns: true,
          ...overrides,
        });
      } else {
        res = await rpc.request<ThreadStartResponse>("thread/start", overrides);
        this.prevTotal = { ...ZERO };
      }
      this.systemRole=m.rolePrompt;
      this.threadId = res.thread.id;
      this.emit({ kind: "session", sessionId: res.thread.id });
      this.emit({ kind: "status", state: "idle", detail: `${res.model} / ${res.reasoningEffort ?? m.effort}` });
    } catch (e) {
      await this.dispose();
      this.emit({ kind: "status", state: "error", detail: e instanceof Error ? e.message : String(e) });
      throw e;
    }
  }

  async sendTurn(text: string): Promise<void> {
    if (!this.rpc || !this.threadId) throw new Error(`${this.member.name} 还没有 start()`);
    const done = this.beginTurn();
    this.turnId = undefined;
    this.turnError = undefined;
    this.turnUsageAcc = { ...ZERO };
    this.turnSawModelItem = false;
    this.emit({ kind: "status", state: "running" });
    const params: TurnStartParams = {
      threadId: this.threadId,
      input: [{ type: "text", text, text_elements: [] }],
      effort: this.member.effort,
    };
    const starting = this.rpc.request<{ turn: Turn }>("turn/start", params);
    this.turnStarting = starting;
    starting.then(
      (r) => {
        this.turnId ??= r.turn.id;
      },
      (e: unknown) => {
        this.emit({ kind: "status", state: "idle" });
        this.emit({ kind: "error", message: e instanceof Error ? e.message : String(e) });
      },
    );
    return done;
  }

  /** 把消息塞进正在跑的这一轮（turn/steer，要带上当前 turnId） */
  async steer(text: string): Promise<void> {
    if (!this.rpc || !this.threadId || !this.turnInFlight) throw new Error(`${this.member.name} 当前没有正在跑的一轮`);
    if (!this.turnId) await this.turnStarting?.catch(() => {});
    if (!this.turnId) throw new Error(`${this.member.name} 这一轮还没开始`);
    await this.rpc.request("turn/steer", {
      threadId: this.threadId,
      expectedTurnId: this.turnId,
      input: [{ type: "text", text, text_elements: [] }],
    });
  }

  async interrupt(): Promise<void> {
    if (!this.rpc || !this.threadId || !this.turnInFlight) return;
    if (!this.turnId) await this.turnStarting?.catch(() => {});
    if (!this.turnId || !this.turnInFlight) return;
    await this.rpc.request("turn/interrupt", { threadId: this.threadId, turnId: this.turnId });
    // 真正结束以 turn/completed（status=interrupted）为准，sendTurn 的 promise 在那时 resolve
  }

  respondApproval(requestId: string, decision: "allow" | "deny"): void {
    const p = this.approvals.get(requestId);
    if (!p || !this.rpc) return;
    this.approvals.delete(requestId);
    const allow = decision === "allow";
    switch (p.method) {
      case "item/commandExecution/requestApproval":
      case "item/fileChange/requestApproval":
        this.rpc.respond(p.rpcId, { decision: allow ? "accept" : "decline" });
        break;
      case "item/permissions/requestApproval": {
        const req = p.params?.permissions ?? {};
        const granted: Record<string, unknown> = {};
        if (allow && req.network) granted.network = req.network;
        if (allow && req.fileSystem) granted.fileSystem = req.fileSystem;
        this.rpc.respond(p.rpcId, { permissions: granted, scope: "turn" });
        break;
      }
      case "mcpServer/elicitation/request":
        this.rpc.respond(p.rpcId, { action: allow ? "accept" : "decline", content: allow ? {} : null, _meta: null });
        break;
      case "execCommandApproval":
      case "applyPatchApproval":
        this.rpc.respond(p.rpcId, { decision: allow ? "approved" : { denied: { rejection: "用户在群里拒绝了" } } });
        break;
    }
  }

  async dispose(): Promise<void> {
    if (this.disposing) return;
    this.disposing = true;
    this.approvals.clear();
    if (this.turnInFlight) this.settleTurn(new Error(`${this.member.name} 的会话已结束`));
    const child = this.child;
    if (child && child.exitCode === null && child.signalCode === null) {
      // 先关 stdin 让 app-server 正常退出（会落盘会话、关掉它拉起的 MCP 子进程），超时再按进程树强杀
      child.stdin.end();
      const exited = await Promise.race([this.exited!.then(() => true), sleep(3000).then(() => false)]);
      if (!exited) {
        killTree(child);
        await Promise.race([this.exited, sleep(2000)]);
      }
    }
    this.emit({ kind: "status", state: "stopped" });
  }

  // ---------------- 服务端 → 客户端 ----------------

  private onNotification(method: string, p: any): void {
    if (p && typeof p.threadId === "string" && this.threadId && p.threadId !== this.threadId) return;
    switch (method) {
      case "turn/started":
        this.turnId = p.turn.id;
        break;
      case "item/agentMessage/delta":
        this.turnSawModelItem = true;
        this.emit({ kind: "text", text: p.delta, delta: true });
        break;
      // 推理摘要边想边显示；想完 item/completed 时照常记一条完整的工作日志
      case "item/reasoning/summaryTextDelta":
        if (p.delta) this.emit({ kind: "thinking", text: p.delta });
        break;
      case "item/reasoning/summaryPartAdded":
        this.emit({ kind: "thinking", text: "\n\n" });
        break;
      case "item/started":
        if (p.item?.type !== "userMessage") this.turnSawModelItem = true;
        this.onItemStarted(p.item as ThreadItem);
        break;
      case "item/completed":
        this.onItemCompleted(p.item as ThreadItem);
        break;
      case "thread/tokenUsage/updated": {
        const { total, last, modelContextWindow } = p.tokenUsage as { total: TokenUsageBreakdown; last: TokenUsageBreakdown; modelContextWindow?: number | null };
        if (last?.totalTokens) this.lastContext = last.totalTokens;
        if (modelContextWindow) this.contextWindow = modelContextWindow;
        const prev = this.prevTotal;
        // resume 后第一次收到时不知道旧的 total：只有本轮模型已经产出过东西，这条才是真实的一次调用而不是重放
        const delta = prev ? diff(total, prev) : this.turnInFlight && this.turnSawModelItem ? last : ZERO;
        this.prevTotal = total;
        if (this.turnInFlight) for (const k of USAGE_KEYS) this.turnUsageAcc[k] += Math.max(0, delta[k] ?? 0);
        break;
      }
      case "turn/completed":
        this.onTurnCompleted(p.turn as Turn);
        break;
      case "error": {
        const msg = [p.error?.message, p.error?.additionalDetails].filter(Boolean).join(" — ");
        if (p.willRetry) this.emit({ kind: "worklog", text: `出错，正在重试：${msg}`,
          networkRetry: this.turnInFlight && !this.turnSawModelItem && (!p.turnId || p.turnId===this.turnId) &&
            /reconnecting|waiting for network|connection failed|error sending request|ECONNRESET|ETIMEDOUT/i.test(msg) });
        else if (this.turnInFlight) this.turnError = msg; // 等 turn/completed 再报，避免这一轮还没结束就放行下一轮
        else this.emit({ kind: "error", message: msg });
        break;
      }
      case "serverRequest/resolved":
        // 例如这一轮被中断，挂着的审批由服务端作废
        for (const [k, v] of this.approvals) if (v.rpcId === p.requestId) this.approvals.delete(k);
        break;
      case "mcpServer/startupStatus/updated":
        if (p.name === GROUP_MCP_NAME && (p.status === "ready" || p.status === "failed")) {
          this.emit({ kind: "worklog", text: `群聊 MCP ${p.status}${p.error ? `：${p.error}` : ""}` });
        }
        break;
      case "model/rerouted":
        this.emit({ kind: "worklog", text: `模型被改路由：${p.fromModel} → ${p.toModel}（${p.reason}）` });
        break;
      case "warning":
        this.emit({ kind: "worklog", text: `警告：${p.message}` });
        break;
      case "configWarning":
        this.emit({ kind: "worklog", text: `配置警告：${p.summary}${p.details ? ` ${p.details}` : ""}` });
        break;
    }
  }

  private onItemStarted(item: ThreadItem): void {
    const it = item as any;
    switch (item.type) {
      case "commandExecution":
        this.emit({ kind: "tool_call", callId: it.id, name: "shell", input: { command: it.command, cwd: it.cwd }, viaGroupMcp: false });
        break;
      case "fileChange":
        this.emit({
          kind: "tool_call",
          callId: it.id,
          name: "apply_patch",
          input: { files: (it.changes ?? []).map((c: { path: string }) => c.path) },
          viaGroupMcp: false,
        });
        break;
      case "mcpToolCall":
        this.emit({
          kind: "tool_call",
          callId: it.id,
          name: `${it.server}.${it.tool}`,
          input: it.arguments,
          viaGroupMcp: it.server === GROUP_MCP_NAME,
        });
        break;
      case "dynamicToolCall":
        this.emit({ kind: "tool_call", callId: it.id, name: it.tool, input: it.arguments, viaGroupMcp: false });
        break;
      case "webSearch":
        this.emit({ kind: "tool_call", callId: it.id, name: "web_search", input: { query: it.query }, viaGroupMcp: false });
        break;
    }
  }

  private onItemCompleted(item: ThreadItem): void {
    const it = item as any;
    switch (item.type) {
      case "agentMessage":
        this.emit({ kind: "text", text: it.text, delta: false });
        break;
      case "reasoning": {
        const text = (it.summary as string[]).join("\n").trim();
        if (text) this.emit({ kind: "worklog", text });
        break;
      }
      case "plan":
        if (it.text) this.emit({ kind: "worklog", text: it.text });
        break;
      case "commandExecution":
        this.emit({
          kind: "tool_result",
          callId: it.id,
          ok: it.status === "completed" && (it.exitCode ?? 0) === 0,
          summary: clip(`${it.status}${it.exitCode != null ? ` exit=${it.exitCode}` : ""} ${(it.aggregatedOutput ?? "").trim()}`),
        });
        break;
      case "fileChange":
        this.emit({ kind: "tool_result", callId: it.id, ok: it.status === "completed", summary: `${it.status} ${it.changes?.length ?? 0} 个文件` });
        break;
      case "mcpToolCall": {
        const firstText = (it.result?.content ?? []).find((c: any) => c?.type === "text")?.text as string | undefined;
        this.emit({
          kind: "tool_result",
          callId: it.id,
          ok: it.status === "completed" && !it.error,
          summary: clip(it.error?.message ?? firstText ?? it.status),
        });
        break;
      }
      case "dynamicToolCall":
        this.emit({ kind: "tool_result", callId: it.id, ok: it.success === true, summary: String(it.status) });
        break;
      case "webSearch":
        this.emit({ kind: "tool_result", callId: it.id, ok: true, summary: clip(String(it.query ?? "")) });
        break;
    }
  }

  private onTurnCompleted(turn: Turn): void {
    if (!this.turnInFlight) return;
    this.turnId = undefined;
    this.turnStarting = undefined;
    this.approvals.clear();
    const usage = this.turnUsage();
    const err = this.turnError ?? (turn.status === "failed" ? turn.error?.message ?? "这一轮失败了" : undefined);
    this.emit({ kind: "status", state: "idle" });
    if (err) this.emit({ kind: "error", message: err }); // 会让 sendTurn reject
    this.emit({ kind: "turn_end", stopReason: turn.status, usage });
  }

  private turnUsage(): Usage | undefined {
    const u = this.turnUsageAcc;
    if (u.totalTokens === 0) return undefined; // 这一轮没有新的模型调用（例如刚开始就被中断）
    return {
      inputTokens: u.inputTokens,
      outputTokens: u.outputTokens,
      cachedInputTokens: u.cachedInputTokens,
      ...(this.lastContext ? { contextTokens: this.lastContext } : {}),
      ...(this.contextWindow ? { contextWindow: this.contextWindow } : {}),
    };
  }

  private onServerRequest(id: RequestId, method: string, p: any): void {
    const rpc = this.rpc!;
    const requestId = `${this.member.id}:${String(id)}`;
    const ask = (action: string, detail: string) => {
      this.approvals.set(requestId, { rpcId: id, method, params: p });
      this.emit({ kind: "approval_request", requestId, action, detail });
    };
    switch (method) {
      case "item/commandExecution/requestApproval": {
        const net = p.networkApprovalContext;
        const action = net ? "联网" : "执行命令";
        const lines = [
          p.command ? `命令：${p.command}` : "",
          p.cwd ? `目录：${p.cwd}` : "",
          net ? `网络：${JSON.stringify(net)}` : "",
          p.reason ? `原因：${p.reason}` : "",
        ];
        ask(action, lines.filter(Boolean).join("\n"));
        break;
      }
      case "item/fileChange/requestApproval":
        ask("修改文件", [p.reason ? `原因：${p.reason}` : "", p.grantRoot ? `申请写入：${p.grantRoot}` : ""].filter(Boolean).join("\n") || "应用补丁");
        break;
      case "item/permissions/requestApproval":
        ask("提升权限", `${p.reason ?? ""}\n${JSON.stringify(p.permissions)}`.trim());
        break;
      case "mcpServer/elicitation/request":
        ask(`MCP ${p.serverName} 请求确认`, `${p.message ?? ""}${p.url ? `\n${p.url}` : ""}`);
        break;
      case "execCommandApproval":
        ask("执行命令", `命令：${(p.command ?? []).join(" ")}\n目录：${p.cwd}${p.reason ? `\n原因：${p.reason}` : ""}`);
        break;
      case "applyPatchApproval":
        ask("修改文件", `文件：${Object.keys(p.fileChanges ?? {}).join(", ")}${p.reason ? `\n原因：${p.reason}` : ""}`);
        break;
      case "item/tool/requestUserInput":
        // 群聊里没有对应的交互，给空答案让模型自己继续
        this.emit({ kind: "worklog", text: `模型想问：${(p.questions ?? []).map((q: any) => q.question).join(" / ")}（已跳过）` });
        rpc.respond(id, { answers: {} });
        break;
      default:
        rpc.respondError(id, -32601, `ai-workgroup 不支持 ${method}`);
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
