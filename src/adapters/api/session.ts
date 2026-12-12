import { compactSpecs } from "./neutral.js";
// API 成员的会话：应用自己跑工具循环（流式输出 → 工具调用 → 执行 → 回填结果），不经过任何 CLI。
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BaseSession, groupRules } from "../../core/base-session.js";
import { DraftTracker } from "../../core/draft.js";
import type { MemberSpec, SessionOptions } from "../../core/types.js";
import { API_DEFAULTS, type ApiProviderConfig } from "../../shared/api-providers.js";
import { describeApiError, isAbort, isContextOverflow, isRetryable, isToolRejection, retryAfterMs } from "./errors.js";
import type { NeutralMessage, StepResult, StepUsage, ToolResult, ToolSpec, WireClient } from "./neutral.js";
import { GROUP_TOOL_NAMES, runTool, toolSpecs, type ApiToolHost, type ToolCtx } from "./tools.js";

export const MAX_RETRIES = 3;
const MAX_RETRY_DELAY_MS = 30_000;
const KEEP_FULL_TOOL_RESULTS = 6;
const SHRUNK_RESULT_CHARS = 600;
const MAX_SAVED_MESSAGES = 400;

export interface ApiSessionDeps {
  config: () => ApiProviderConfig;
  wire: () => WireClient;
  secrets: () => string[];
  host: ApiToolHost;
  /** 会话记录放哪（续接用）；不给就不落盘 */
  sessionsDir?: string;
  /** 跑的时候发现这个模型不接受工具参数 */
  onToolsUnsupported?: (model: string) => void;
  /** 单测把重试等待缩短 */
  retryBaseMs?: number;
}

/** 粗估 token：ASCII 4 个字符算 1 个，其他（中文等）1 个字符算 1 个 */
export function estimateTokens(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) n += s.charCodeAt(i) < 128 ? 0.25 : 1;
  return Math.ceil(n);
}

function messageTokens(m: NeutralMessage): number {
  if (m.role === "user") return estimateTokens(m.text) + 4;
  if (m.role === "assistant") return estimateTokens(m.text) + m.toolCalls.reduce((n, c) => n + estimateTokens(JSON.stringify(c.input)) + 8, 4);
  return m.results.reduce((n, r) => n + estimateTokens(r.content) + 8, 0);
}

export function apiSystemPrompt(m: MemberSpec, chatOnly: boolean, tools: ToolSpec[]): string {
  const env = [`你的工作目录：${m.cwd}`, `操作系统：${process.platform}`, `现在是 ${new Date().toLocaleString("zh-CN", { hour12: false })}`];
  const how = chatOnly
    ? "【只聊天成员】你通过 API 接入，这个模型不支持工具调用：你不能读写文件，也不能调用 post_message 等群聊工具。直接写出你的回答，Hub 会把你这一轮最后的回答代发到群里；要 @ 谁就在回答里写 @名字。"
    : `你通过 API 直接接入这个群，上面说的群聊工具以函数调用的形式提供，另外还有：${tools
        .filter((t) => !GROUP_TOOL_NAMES.has(t.name))
        .map((t) => t.name)
        .join("、")}。文件路径都相对你的工作目录；一次可以调多个工具。`;
  return `${groupRules(m)}\n\n${how}\n${env.join("\n")}`;
}

export class ApiSession extends BaseSession {
  /** 这一轮有没有群聊工具：只聊天或运行中降级时没有，最后的回答代发时 @ 照常算 */
  hasGroupTools = true;
  private history: NeutralMessage[] = [];
  private steers: string[] = [];
  private turnCtrl: AbortController | undefined;
  private aborted = false;
  /** 第几次请求模型，用来给正在写的群消息编号 */
  private stepSeq = 0;
  private approvals = new Map<string, (d: "allow" | "deny") => void>();
  private forceCompact = false;

  constructor(
    member: MemberSpec,
    private readonly opts: SessionOptions,
    private readonly deps: ApiSessionDeps,
  ) {
    super(member);
  }

  private get file(): string | undefined {
    return this.deps.sessionsDir && this.sessionId ? join(this.deps.sessionsDir, `${this.sessionId.replace(/[^\w-]/g, "")}.json`) : undefined;
  }

  async start(): Promise<void> {
    this.emit({ kind: "status", state: "starting" });
    const resume = this.opts.resumeSessionId;
    if (resume) {
      this.sessionId = resume;
      const f = this.file;
      if (!f || !existsSync(f)) throw new Error("找不到这个会话的记录，开新会话");
      const saved = JSON.parse(readFileSync(f, "utf8")) as { history?: NeutralMessage[] };
      const h = Array.isArray(saved.history) ? saved.history : [];
      // 存的时候可能从一轮中间截断：从第一个完整的轮次开始
      const first = h.findIndex((x) => x.role === "user" && x.turnStart);
      this.history = first >= 0 ? h.slice(first) : [];
    }
    this.emit({ kind: "session", sessionId: resume ?? randomUUID() });
    this.emit({ kind: "status", state: "idle" });
  }

  async sendTurn(text: string, specSpan?: { start: number; length: number }): Promise<void> {
    const done = this.beginTurn();
    this.aborted = false;
    this.steers = [];
    this.turnCtrl = new AbortController();
    this.emit({ kind: "status", state: "running" });
    void this.runTurn(text, specSpan);
    return done;
  }

  async steer(text: string): Promise<void> {
    if (!this.turnInFlight) throw new Error("没有正在跑的一轮");
    this.steers.push(text);
  }

  async interrupt(): Promise<void> {
    if (!this.turnInFlight) return;
    this.aborted = true;
    this.turnCtrl?.abort();
    for (const id of [...this.approvals.keys()]) this.respondApproval(id, "deny");
  }

  respondApproval(requestId: string, decision: "allow" | "deny"): void {
    const r = this.approvals.get(requestId);
    if (!r) return;
    this.approvals.delete(requestId);
    r(decision);
  }

  async dispose(): Promise<void> {
    this.aborted = true;
    this.turnCtrl?.abort();
    for (const id of [...this.approvals.keys()]) this.respondApproval(id, "deny");
    this.save();
    this.settleTurn(new Error("会话已关闭"));
    this.emit({ kind: "status", state: "stopped" });
  }

  // ---------------- 一轮 ----------------

  private async runTurn(text: string, specSpan?: { start: number; length: number }): Promise<void> {
    const cfg = this.deps.config();
    const m = this.member;
    const chatOnly = cfg.toolSupport[m.model] === "no";
    let tools = toolSpecs(m.permissionTier, chatOnly);
    this.hasGroupTools = tools.length > 0;
    const system = apiSystemPrompt(m, chatOnly, tools);
    const maxSteps = Math.max(1, cfg.maxSteps || API_DEFAULTS.maxSteps);
    const usage: StepUsage = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 };
    let lastContext = 0;
    const contextWindow = cfg.models.find((x) => x.id === m.model)?.contextWindow;
    const signal = this.turnCtrl!.signal;
    const ctx: ToolCtx = { member: m, host: this.deps.host, signal, approve: (action, detail) => this.approve(action, detail) };
    let stopReason = "end_turn";
    this.history.push({ role: "user", text, turnStart: true, specSpan });
    try {
      for (let step = 0; ; step++) {
        if (this.aborted) {
          stopReason = "interrupted";
          break;
        }
        if (step >= maxSteps) {
          this.emit({ kind: "worklog", text: `这一轮已经走了 ${maxSteps} 步（每轮上限），先停下；需要的话再叫它继续` });
          stopReason = "max_steps";
          break;
        }
        this.flushSteers();
        const r = await this.request(system, tools, signal, (t) => {
          tools = t;
          this.hasGroupTools = t.length > 0;
        });
        if (!r) {
          stopReason = "interrupted";
          break;
        }
        usage.inputTokens += r.usage.inputTokens;
        usage.outputTokens += r.usage.outputTokens;
        usage.cachedInputTokens += r.usage.cachedInputTokens;
        if (r.usage.inputTokens) lastContext = r.usage.inputTokens + r.usage.outputTokens;
        this.history.push({ role: "assistant", text: r.text, toolCalls: r.toolCalls });
        if (r.text) this.emit({ kind: "text", text: r.text, delta: false });
        if (!r.toolCalls.length) {
          // 插话在最后一步之后才到：再跑一步让它看到
          if (this.steers.length && !this.aborted) continue;
          stopReason = r.stop === "max_tokens" ? "max_tokens" : r.rawStop || "end_turn";
          if (r.stop === "max_tokens") this.emit({ kind: "worklog", text: "回答达到了最大输出长度，被截断了" });
          break;
        }
        const results: ToolResult[] = [];
        for (const call of r.toolCalls) {
          if (this.aborted) {
            results.push({ id: call.id, name: call.name, content: "用户打断了这一轮，没有执行", isError: true });
            continue;
          }
          this.emit({ kind: "tool_call", callId: call.id, name: call.name, input: call.input, viaGroupMcp: GROUP_TOOL_NAMES.has(call.name) });
          let content: string;
          let ok = true;
          try {
            content = await runTool(ctx, call.name, call.input);
          } catch (e) {
            ok = false;
            content = e instanceof Error ? e.message : String(e);
          }
          this.emit({ kind: "tool_result", callId: call.id, ok, summary: content.slice(0, 500) });
          results.push({ id: call.id, name: call.name, content, isError: !ok });
        }
        this.history.push({ role: "tool", results });
        this.save();
      }
    } catch (e) {
      this.repairHistory();
      this.save();
      const message = e instanceof Error ? e.message : String(e);
      this.emit({ kind: "error", message });
      this.emit({ kind: "status", state: "idle" });
      return;
    }
    this.repairHistory();
    this.save();
    this.emit({ kind: "turn_end", stopReason, usage: { ...usage, ...(lastContext ? { contextTokens: lastContext } : {}), ...(contextWindow ? { contextWindow } : {}) } });
    this.emit({ kind: "status", state: "idle" });
  }

  private flushSteers(): void {
    if (!this.steers.length) return;
    const text = this.steers.splice(0).join("\n\n");
    this.history.push({ role: "user", text });
  }

  /** 发一步请求：限流、网络错误有限次重试；上下文超长先截断再试；不接受工具就改成只聊天。被打断返回 null。 */
  private async request(system: string, tools: ToolSpec[], signal: AbortSignal, setTools: (t: ToolSpec[]) => void): Promise<StepResult | null> {
    const cfg = this.deps.config();
    const model = this.member.model;
    let overflowRetried = false;
    for (let attempt = 0; ; ) {
      const messages = this.fitContext(system, tools, cfg);
      let emitted = false;
      let reasoning = "";
      const drafts = new DraftTracker();
      const step = ++this.stepSeq;
      try {
        const r = await this.deps.wire().step(
          {
            model,
            system,
            messages,
            tools,
            maxOutputTokens: cfg.kind === "anthropic" ? cfg.maxOutputTokens || API_DEFAULTS.maxOutputTokens : cfg.maxOutputTokens,
            signal,
          },
          {
            onText: (d) => {
              emitted = true;
              this.emit({ kind: "text", text: d, delta: true });
            },
            onReasoning: (d) => {
              reasoning += d;
              this.emit({ kind: "thinking", text: d });
            },
            onToolStart: (key, name) => {
              if (GROUP_TOOL_NAMES.has(name)) drafts.start(key, name);
            },
            onToolArgs: (key, chunk) => {
              const text = drafts.push(key, chunk);
              if (text !== undefined) this.emit({ kind: "draft", callId: `step${step}-${key}`, text });
            },
          },
        );
        if (reasoning.trim()) this.emit({ kind: "worklog", text: reasoning.trim() });
        return r;
      } catch (e) {
        if (this.aborted || signal.aborted || isAbort(e)) return null;
        // 流到一半断了：清掉打字气泡里的半截回答再重来
        if (emitted) this.emit({ kind: "text", text: "", delta: false });
        if (tools.length && isToolRejection(e)) {
          this.emit({ kind: "worklog", text: `${model} 不接受工具参数（${describeApiError(e, this.deps.secrets())}），这一轮起改为只聊天` });
          tools = [];
          setTools(tools);
          this.deps.onToolsUnsupported?.(model);
          continue;
        }
        if (isContextOverflow(e) && !overflowRetried) {
          overflowRetried = true;
          this.forceCompact = true;
          this.emit({ kind: "worklog", text: "厂商说上下文太长了，截短历史后重试" });
          continue;
        }
        if (isRetryable(e) && attempt < MAX_RETRIES) {
          attempt++;
          const base = this.deps.retryBaseMs ?? 1000;
          const wait = Math.min(MAX_RETRY_DELAY_MS, retryAfterMs(e) ?? base * 2 ** (attempt - 1));
          this.emit({
            kind: "worklog",
            text: `请求失败（${describeApiError(e, this.deps.secrets())}），${(wait / 1000).toFixed(wait < 1000 ? 1 : 0)} 秒后第 ${attempt}/${MAX_RETRIES} 次重试`,
          });
          this.emit({ kind: "status", state: "running", detail: `第 ${attempt}/${MAX_RETRIES} 次重试` });
          if (!(await sleep(wait, signal))) return null;
          continue;
        }
        throw new Error(describeApiError(e, this.deps.secrets()));
      }
    }
  }

  /**
   * 上下文管理：估算超过模型窗口的 80%（减去输出预留）时，先把较早的工具结果截短，
   * 还不够就按轮丢掉最早的对话（每次唤醒的提示本身带着群聊摘要，丢掉旧轮次不会丢掉群里的事）。
   */
  private fitContext(system: string, tools: ToolSpec[], cfg: ApiProviderConfig): NeutralMessage[] {
    const window = cfg.models.find((x) => x.id === this.member.model)?.contextWindow ?? API_DEFAULTS.contextWindow;
    const reserve = cfg.maxOutputTokens || API_DEFAULTS.maxOutputTokens;
    let budget = Math.floor(window * 0.8) - reserve - estimateTokens(system) - estimateTokens(JSON.stringify(tools));
    if (this.forceCompact) budget = Math.floor(budget / 2);
    this.forceCompact = false;
    budget = Math.max(budget, 2000);
    const view = compactSpecs(this.history);
    const total = () => view.reduce((n, msg) => n + messageTokens(msg), 0);
    if (total() <= budget) return view;

    let shrunk = 0;
    const toolIdx = this.history.flatMap((msg, i) => (msg.role === "tool" ? [i] : []));
    for (const i of toolIdx.slice(0, Math.max(0, toolIdx.length - KEEP_FULL_TOOL_RESULTS))) {
      const msg = this.history[i] as Extract<NeutralMessage, { role: "tool" }>;
      for (const r of msg.results) {
        if (r.content.length > SHRUNK_RESULT_CHARS) {
          r.content = `${r.content.slice(0, SHRUNK_RESULT_CHARS)}\n…（为节省上下文，后面截掉了）`;
          shrunk++;
        }
      }
    }
    let dropped = 0;
    while (total() > budget) {
      const starts = this.history.flatMap((msg, i) => (msg.role === "user" && msg.turnStart && i > 0 ? [i] : []));
      // 至少留下当前这一轮
      const cut = starts.find((i) => i > 0);
      if (cut === undefined || cut >= this.lastTurnStart()) break;
      this.history.splice(0, cut);
      if (view !== this.history) view.splice(0, cut);
      dropped++;
    }
    if (dropped) {
      const first = this.history[0];
      if (first?.role === "user") {
        const notice = "（更早的对话已省略以节省上下文）\n\n";
        this.history[0] = { ...first, text: notice + first.text,
          specSpan: first.specSpan && { ...first.specSpan, start: first.specSpan.start + notice.length } };
      }
    }
    // 当前这一轮本身就太长：把这一轮里较早的工具结果也截短
    if (total() > budget) {
      const cur = this.lastTurnStart();
      const own = this.history.flatMap((msg, i) => (msg.role === "tool" && i > cur ? [i] : []));
      for (const i of own.slice(0, Math.max(0, own.length - 2))) {
        for (const r of (this.history[i] as Extract<NeutralMessage, { role: "tool" }>).results) {
          if (r.content.length > 2000) {
            r.content = `${r.content.slice(0, 2000)}\n…（为节省上下文，后面截掉了）`;
            shrunk++;
          }
        }
      }
    }
    if (dropped || shrunk) {
      this.emit({
        kind: "worklog",
        text: `上下文快满了：${[dropped ? `省略了更早的 ${dropped} 轮对话` : "", shrunk ? `截短了 ${shrunk} 个工具结果` : ""].filter(Boolean).join("，")}`,
      });
    }
    return compactSpecs(this.history);
  }

  private lastTurnStart(): number {
    for (let i = this.history.length - 1; i >= 0; i--) {
      const msg = this.history[i]!;
      if (msg.role === "user" && msg.turnStart) return i;
    }
    return 0;
  }

  /** 中途出错或打断后，补齐没有结果的工具调用，保证下次请求的历史是合法的 */
  private repairHistory(): void {
    const last = this.history[this.history.length - 1];
    if (last?.role === "assistant" && last.toolCalls.length) {
      this.history.push({
        role: "tool",
        results: last.toolCalls.map((c) => ({ id: c.id, name: c.name, content: "这一轮中断了，没有执行", isError: true })),
      });
    }
  }

  private approve(action: string, detail: string): Promise<"allow" | "deny"> {
    if (this.aborted) return Promise.resolve("deny");
    const requestId = randomUUID();
    const p = new Promise<"allow" | "deny">((resolve) => this.approvals.set(requestId, resolve));
    this.emit({ kind: "approval_request", requestId, action, detail });
    return p;
  }

  private save(): void {
    const f = this.file;
    if (!f) return;
    try {
      mkdirSync(this.deps.sessionsDir!, { recursive: true });
      writeFileSync(f, JSON.stringify({ model: this.member.model, savedAt: Date.now(), history: this.history.slice(-MAX_SAVED_MESSAGES) }));
    } catch {
      // 存不下就算了：只影响重启后续接
    }
  }
}

function sleep(ms: number, signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve(false);
    const t = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve(true);
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      resolve(false);
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}
