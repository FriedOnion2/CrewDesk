// 一个成员的运行器：排队串行跑每次唤醒，管它的 CLI 会话、工作目录、这一轮的文字和兜底发言。
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentSession, MemberSpec, ProviderAdapter, StampedEvent } from "../core/types.js";
import type { EventPayload, Group, GroupEvent, Member, MemberRuntime, Task, Topic } from "../shared/types.js";
import { buildDigest, buildWakePrompt } from "./context.js";
import type { MemberState, Store } from "./store.js";
import { diffSnapshots, openReadonlyWorkspace, openWriterWorkspace, snapshotDir, type ReadonlyWorkspace, type WriterWorkspace } from "./workspace.js";

/** 一次唤醒请求 */
export interface WakeRequest {
  topicId: string;
  /** 写进提示里的「这次叫你」 */
  reason: string;
  /** 跳数链的根（人类消息 id） */
  rootId: number | null;
  /** 这一轮的跳数 */
  hops: number;
  /** 触发这次唤醒的事件，用来去重 */
  triggerEventId: number | null;
  /** 这次唤醒跑完（或被取消）时调用；讨论模式靠它一轮一轮往下走 */
  onDone?: () => void;
  /** 安静的一轮（比如问主持人「有没有共识」）：没调用 post_message 时回答只进工作日志，不代发 */
  quiet?: boolean;
}

interface TurnCtx {
  req: WakeRequest;
  posted: boolean;
  /** 这一轮里已经完整的回答（按顺序） */
  finals: string[];
  /** 正在流式输出的那一段 */
  live: string;
  toolEvents: Map<string, number>;
  timedOut: boolean;
}

/** 运行器需要 Hub 提供的东西 */
export interface RunnerHost {
  readonly store: Store;
  readonly mcpUrl: string;
  adapterFor(providerId: string): ProviderAdapter | undefined;
  group(groupId: string): Group;
  topic(topicId: string): Topic | undefined;
  /** 拼好的角色卡 */
  roleCard(member: Member): string;
  nameOf(memberId: string | null): string;
  appendEvent(e: Omit<GroupEvent, "id" | "createdAt">): GroupEvent;
  patchEvent(id: number, payload: EventPayload): GroupEvent;
  /** 成员发言（包括兜底代发）之后按 @ 唤醒别人 */
  routeMessage(event: GroupEvent, explicitMentions: string[]): void;
  registerCliApproval(eventId: number, runner: MemberRunner, requestId: string): void;
  /** 同一接入方式的并发上限：拿到名额才能开跑，返回释放函数 */
  acquireSlot(providerId: string): Promise<() => void>;
  /** 把写代码成员的改动提交并发一张 diff 卡 */
  createDiffCard(runner: MemberRunner, title: string, note: string | undefined): Promise<GroupEvent | null>;
  emitRuntime(runner: MemberRunner): void;
  emitStream(groupId: string, topicId: string, memberId: string, text: string | null): void;
}

const STREAM_THROTTLE_MS = 120;

function isWriter(m: Member): boolean {
  return m.permissionTier !== "readonly";
}

/** 写代码成员的分支名 */
export function branchFor(m: Member): string {
  const slug = m.name.replace(/[^\p{L}\p{N}_-]+/gu, "-").replace(/^-+|-+$/g, "") || "member";
  return `aiwg/${slug}-${m.id.slice(0, 6)}`;
}

export class MemberRunner {
  member: Member;
  readonly token: string;
  readonly runtime: MemberRuntime;
  private state: MemberState;
  session: AgentSession | undefined;
  private sessionKey: string | undefined;
  private queue: WakeRequest[] = [];
  private running = false;
  private disposed = false;
  turn: TurnCtx | undefined;
  private ro: ReadonlyWorkspace | undefined;
  rw: WriterWorkspace | undefined;
  /** 不建仓库的群：写代码成员这一轮开始前项目目录的快照，结束时比一比就知道改了什么 */
  private dirBefore: Map<string, string> | null = null;
  private streamTimer: NodeJS.Timeout | undefined;
  private turnTimer: NodeJS.Timeout | undefined;
  /** 「立即生效」时把被打断的这一轮重新排到队首 */
  private requeueCurrent = false;

  constructor(
    member: Member,
    token: string,
    private readonly host: RunnerHost,
  ) {
    this.member = member;
    this.token = token;
    this.state = host.store.getMemberState(member.id);
    this.runtime = {
      memberId: member.id,
      state: "stopped",
      queued: 0,
      cwd: null,
      branch: null,
      usage: this.state.usage,
      turns: this.state.turns,
      lastError: null,
    };
  }

  get busy(): boolean {
    return this.running;
  }

  // ---------- 唤醒与队列 ----------

  wake(req: WakeRequest): void {
    if (this.disposed || this.member.removed || this.host.group(this.member.groupId).frozen) {
      req.onDone?.();
      return;
    }
    const dup = req.triggerEventId !== null && this.queue.some((q) => q.triggerEventId === req.triggerEventId);
    if (dup || (req.triggerEventId !== null && this.turn?.req.triggerEventId === req.triggerEventId)) {
      req.onDone?.();
      return;
    }
    this.queue.push(req);
    this.updateRuntime();
    void this.pump();
  }

  private async pump(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      while (this.queue.length && !this.disposed && !this.host.group(this.member.groupId).frozen) {
        const req = this.queue.shift()!;
        this.updateRuntime();
        try {
          await this.runTurn(req);
        } finally {
          // 「立即生效」把这一轮重排到了队首：等重跑完再通知
          if (!req.onDone || this.queue[0]?.onDone !== req.onDone) req.onDone?.();
        }
      }
    } finally {
      this.running = false;
      // 冻结或销毁时还在排队的请求也算结束，别让等待的人一直等
      if (this.disposed || this.host.group(this.member.groupId).frozen) this.dropQueue(() => true);
      this.updateRuntime();
    }
  }

  /** 唤醒一次并等它跑完（或被取消） */
  wakeAndWait(req: Omit<WakeRequest, "onDone">): Promise<void> {
    return new Promise((resolve) => this.wake({ ...req, onDone: resolve }));
  }

  /** 丢掉排队中符合条件的请求，并通知在等它们的人 */
  dropQueue(match: (r: WakeRequest) => boolean): void {
    const dropped = this.queue.filter(match);
    if (!dropped.length) return;
    this.queue = this.queue.filter((r) => !match(r));
    for (const r of dropped) r.onDone?.();
    this.updateRuntime();
  }

  /** 插话：塞进正在跑的这一轮；没在跑或接入方式不支持时返回 false */
  async steer(text: string): Promise<boolean> {
    if (!this.turn || !this.session?.steer) return false;
    try {
      await this.session.steer(text);
      return true;
    } catch {
      return false;
    }
  }

  /** 正在跑的这一轮是不是在这个话题里 */
  isTurnIn(topicId: string): boolean {
    return this.turn?.req.topicId === topicId;
  }

  private updateRuntime(): void {
    this.runtime.queued = this.queue.length;
    if (!this.running && this.queue.length) this.runtime.state = "queued";
    else if (!this.running && this.runtime.state === "queued") this.runtime.state = this.session ? "idle" : "stopped";
    this.host.emitRuntime(this);
  }

  // ---------- 一轮 ----------

  private async runTurn(req: WakeRequest, retried = false): Promise<void> {
    // 同一个账号的额度是共享的：先排队拿名额
    this.runtime.state = "queued";
    this.host.emitRuntime(this);
    const release = await this.host.acquireSlot(this.member.providerId);
    try {
      if (this.disposed || this.host.group(this.member.groupId).frozen) return;
      await this.runTurnWithSlot(req, retried);
    } finally {
      release();
    }
  }

  private async runTurnWithSlot(req: WakeRequest, retried: boolean): Promise<void> {
    const m = this.member;
    const group = this.host.group(m.groupId);
    let resumed = false;
    try {
      const ws = await this.ensureWorkspace(group);
      this.dirBefore = group.useGit === false && isWriter(m) ? await snapshotDir(group.rootDir).catch(() => null) : null;
      resumed = await this.ensureSession(ws.cwd);
      const session = this.session!;

      // 已读位置按话题记：在 A 话题被叫醒，不该让 B 话题里没看过的消息被跳过
      const seen = this.state.lastSeenByTopic ? (this.state.lastSeenByTopic[req.topicId] ?? 0) : this.state.lastSeenEventId;
      const events = this.host.store.listEvents(m.groupId, { topicId: req.topicId, afterId: seen, limit: 300 });
      const latest = this.host.store.latestEventId(m.groupId);
      const tasks = this.host.store
        .listTasks(m.groupId)
        .filter((t: Task) => t.ownerId === m.id && t.status !== "done" && !t.proposed && !t.cancelled);
      const prompt = buildWakePrompt({
        member: m,
        roleCard: this.host.roleCard(m),
        spec: readSpec(group.rootDir),
        digest: buildDigest(events, m.id, (id) => this.host.nameOf(id)),
        tasks,
        reason: req.reason,
        topicName: this.host.topic(req.topicId)?.name ?? "主线",
        workspaceNote: ws.note,
      });
      this.state.lastSeenEventId = latest;
      this.state.lastSeenByTopic = { ...(this.state.lastSeenByTopic ?? {}), [req.topicId]: latest };
      this.saveState();

      this.turn = { req, posted: false, finals: [], live: "", toolEvents: new Map(), timedOut: false };
      this.runtime.lastError = null;
      const limitMs = Math.max(1, group.turnTimeoutMin) * 60_000;
      this.turnTimer = setTimeout(() => {
        if (!this.turn) return;
        this.turn.timedOut = true;
        this.system(`${m.name} 这一轮超过 ${group.turnTimeoutMin} 分钟，已自动打断`, "warn", req.topicId);
        void session.interrupt().catch(() => undefined);
      }, limitMs);
      await session.sendTurn(prompt);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      // 关软件、移出成员时会话被收掉：不算出错
      if (this.disposed) return;
      // 续接旧会话失败：丢掉旧会话 id，开新会话重来一次
      if (resumed && !retried) {
        this.clearTurn();
        this.state.cliSessionId = null;
        this.saveState();
        await this.disposeSession();
        this.system(`${m.name} 的旧会话续不上了，已开新会话（${msg}）`, "warn", req.topicId);
        return this.runTurnWithSlot(req, true);
      }
      this.runtime.lastError = msg;
      this.system(`${m.name} 出错：${msg}`, "error", req.topicId);
      // 会话可能已经坏了，下次唤醒时重建
      await this.disposeSession();
    } finally {
      if (this.turnTimer) clearTimeout(this.turnTimer);
      this.turnTimer = undefined;
      await this.finishTurn();
    }
  }

  private clearTurn(): void {
    if (this.turnTimer) clearTimeout(this.turnTimer);
    this.turnTimer = undefined;
    this.turn = undefined;
  }

  private async finishTurn(): Promise<void> {
    const t = this.turn;
    if (!t) return;
    this.turn = undefined;
    if (this.streamTimer) clearTimeout(this.streamTimer);
    this.streamTimer = undefined;
    const m = this.member;
    this.host.emitStream(m.groupId, t.req.topicId, m.id, null);

    const finals = [...t.finals, ...(t.live.trim() ? [t.live] : [])].filter((s) => s.trim());
    const last = finals.pop();
    for (const earlier of finals) this.appendOwn("worklog", { text: earlier }, t.req);
    if (last) {
      if (!t.posted && !t.req.quiet) {
        const ev = this.appendOwn("message", { text: last.trim(), mentions: [], fallback: true }, t.req);
        this.host.routeMessage(ev, []);
      } else {
        this.appendOwn("worklog", { text: last }, t.req);
      }
    }

    // 写代码的成员这一轮改了东西：提交到它的分支，发 diff 卡
    if (this.rw && isWriter(m) && !this.disposed) {
      try {
        if (await this.rw.isDirty()) {
          // 标题用改动的文件，比成员最后一句话（常常是「已完成」）更好认
          const files = await this.rw.changedFiles();
          const title = `${m.name} 的改动：${files.slice(0, 3).join("、")}${files.length > 3 ? ` 等 ${files.length} 个文件` : ""}`;
          await this.host.createDiffCard(this, title, last?.trim().slice(0, 300) || undefined);
        }
      } catch (e) {
        this.system(`${m.name} 的改动没能生成 diff 卡：${e instanceof Error ? e.message : e}`, "warn", t.req.topicId);
      }
    }

    // 不建仓库的群：列出写代码成员这一轮直接改了哪些文件
    const before = this.dirBefore;
    this.dirBefore = null;
    if (before && isWriter(m) && !this.disposed) {
      try {
        const group = this.host.group(m.groupId);
        const after = await snapshotDir(group.rootDir);
        const files = after ? diffSnapshots(before, after) : [];
        if (files.length) {
          this.host.appendEvent({
            groupId: m.groupId,
            topicId: t.req.topicId,
            memberId: m.id,
            kind: "artifact",
            payload: {
              type: "changes",
              title: `${m.name} 改了 ${files.length} 个文件`,
              path: group.rootDir,
              files,
              ...(last?.trim() ? { note: last.trim().slice(0, 300) } : {}),
            },
            rootId: t.req.rootId,
            hops: t.req.hops,
          });
        }
      } catch (e) {
        this.system(`没能列出 ${m.name} 改了哪些文件：${e instanceof Error ? e.message : e}`, "warn", t.req.topicId);
      }
    }

    if (this.requeueCurrent) {
      this.requeueCurrent = false;
      this.queue.unshift({ ...t.req, triggerEventId: null });
    }
  }

  private appendOwn(kind: "message" | "worklog", payload: EventPayload, req: WakeRequest): GroupEvent {
    return this.host.appendEvent({
      groupId: this.member.groupId,
      topicId: req.topicId,
      memberId: this.member.id,
      kind,
      payload,
      rootId: req.rootId,
      hops: req.hops,
    });
  }

  private system(text: string, level: "info" | "warn" | "error", topicId?: string): void {
    this.host.appendEvent({
      groupId: this.member.groupId,
      topicId: topicId ?? this.turn?.req.topicId ?? this.host.store.listTopics(this.member.groupId)[0]!.id,
      memberId: null,
      kind: "system",
      payload: { text, level },
      rootId: null,
      hops: 0,
    });
  }

  /** 成员通过群聊 MCP 发过言：这一轮结束时不再代发 */
  markPosted(): void {
    if (this.turn) this.turn.posted = true;
  }

  // ---------- 工作目录 ----------

  private async ensureWorkspace(group: Group): Promise<{ cwd: string; note: string }> {
    const m = this.member;
    if (group.useGit === false) {
      // 不建仓库：大家都在项目目录本身里工作
      this.runtime.cwd = group.rootDir;
      this.runtime.branch = null;
      const scope = m.scopeGlobs.length ? `只改负责范围内的文件：${m.scopeGlobs.join(", ")}。` : "";
      return {
        cwd: group.rootDir,
        note: isWriter(m)
          ? `这个群不用 git 仓库：你直接在项目目录里改文件，改动立刻生效，没有分支、diff 卡和合并这一步，也没法一键撤回，所以动手前想清楚。其他成员可能同时在改同一个目录，改之前先看一眼文件现状。${scope}这一轮结束时 Hub 会列出你改了哪些文件。`
          : "你是只读成员：工作目录就是项目目录本身（这个群不用 git 仓库），绝对不要修改、新建或删除任何文件。",
      };
    }
    if (isWriter(m)) {
      if (this.ro) {
        await this.ro.dispose();
        this.ro = undefined;
      }
      this.rw ??= await openWriterWorkspace(group.rootDir, m.id, branchFor(m));
      this.runtime.cwd = this.rw.cwd;
      this.runtime.branch = this.rw.branch;
      const scope = m.scopeGlobs.length ? `只改负责范围内的文件：${m.scopeGlobs.join(", ")}。` : "";
      return {
        cwd: this.rw.cwd,
        note: `你在自己的 git worktree 里工作（分支 ${this.rw.branch}），改动不会直接进主分支。${scope}这一轮结束时 Hub 会自动提交你的改动并发 diff 卡等用户合并。`,
      };
    }
    if (this.rw) {
      // 从写代码降为只读：worktree 收起来，分支保留
      await this.rw.commitAll(`${m.name}：降为只读前的改动`).catch(() => null);
      await this.rw.dispose();
      this.rw = undefined;
      this.runtime.branch = null;
    }
    this.ro ??= await openReadonlyWorkspace(group.rootDir, m.id);
    const cleaned = await this.ro.refresh();
    if (cleaned.length) {
      this.system(`${m.name} 是只读成员，上一轮在它的临时目录里写了 ${cleaned.length} 个文件，已清掉：${cleaned.slice(0, 8).join("、")}${cleaned.length > 8 ? " 等" : ""}`, "warn");
    }
    this.runtime.cwd = this.ro.cwd;
    return {
      cwd: this.ro.cwd,
      note: "你是只读成员：工作目录是项目最新提交的一份临时副本，不要修改文件（改了也会在下次被清掉）。主目录里还没提交的改动这里看不到。",
    };
  }

  // ---------- 会话 ----------

  /** 建好会话；返回是否在续接旧会话 */
  private async ensureSession(cwd: string): Promise<boolean> {
    const m = this.member;
    const key = [m.model, m.effort, m.permissionTier, m.inheritPersonalSetup, cwd].join("|");
    if (this.session && this.sessionKey === key) return false;
    await this.disposeSession();
    const adapter = this.host.adapterFor(m.providerId);
    if (!adapter) throw new Error(`没有找到接入方式「${m.providerId}」`);
    const spec: MemberSpec = {
      id: m.id,
      name: m.name,
      providerId: m.providerId,
      model: m.model,
      effort: m.effort,
      rolePrompt: this.host.roleCard(m),
      permissionTier: m.permissionTier,
      cwd,
      groupMcp: { url: this.host.mcpUrl, token: this.token },
      inheritPersonalSetup: m.inheritPersonalSetup,
    };
    const mode = m.inheritPersonalSetup ? "inherit" : "clean";
    const resumeId = this.state.sessionMode === mode && this.state.cliSessionId ? this.state.cliSessionId : undefined;
    const session = adapter.createSession(spec, resumeId ? { resumeSessionId: resumeId } : {});
    session.on((ev) => this.onAgentEvent(ev));
    this.session = session;
    this.sessionKey = key;
    try {
      await session.start();
    } catch (e) {
      await this.disposeSession();
      if (!resumeId) throw e;
      // 续接失败就开新会话
      this.state.cliSessionId = null;
      this.saveState();
      return this.ensureSession(cwd);
    }
    this.state.sessionMode = mode;
    this.saveState();
    return resumeId !== undefined;
  }

  private async disposeSession(): Promise<void> {
    const s = this.session;
    this.session = undefined;
    this.sessionKey = undefined;
    if (s) await s.dispose().catch(() => undefined);
    if (this.runtime.state !== "error") this.runtime.state = "stopped";
  }

  private onAgentEvent(ev: StampedEvent): void {
    const t = this.turn;
    const req = t?.req;
    switch (ev.kind) {
      case "status":
        this.runtime.state = ev.state;
        if (ev.state === "idle" && this.queue.length && !this.running) this.runtime.state = "queued";
        this.host.emitRuntime(this);
        break;
      case "session":
        this.state.cliSessionId = ev.sessionId;
        this.saveState();
        break;
      case "text":
        if (!t) break;
        if (ev.delta) t.live += ev.text;
        else {
          t.finals.push(ev.text);
          t.live = "";
        }
        this.scheduleStream();
        break;
      case "worklog":
        if (req && ev.text.trim()) this.appendOwn("worklog", { text: ev.text }, req);
        break;
      case "tool_call": {
        if (ev.viaGroupMcp || !req || !t) break;
        const e = this.host.appendEvent({
          groupId: this.member.groupId,
          topicId: req.topicId,
          memberId: this.member.id,
          kind: "tool_call",
          payload: { name: ev.name, input: ev.input, callId: ev.callId },
          rootId: req.rootId,
          hops: req.hops,
        });
        t.toolEvents.set(ev.callId, e.id);
        break;
      }
      case "tool_result": {
        const id = t?.toolEvents.get(ev.callId);
        if (id === undefined) break;
        const prev = this.host.store.getEvent(id);
        if (prev) this.host.patchEvent(id, { ...(prev.payload as object), ok: ev.ok, summary: ev.summary } as EventPayload);
        break;
      }
      case "approval_request": {
        const e = this.host.appendEvent({
          groupId: this.member.groupId,
          topicId: req?.topicId ?? this.host.store.listTopics(this.member.groupId)[0]!.id,
          memberId: this.member.id,
          kind: "approval",
          payload: { action: ev.action, detail: ev.detail, source: "cli" },
          rootId: req?.rootId ?? null,
          hops: req?.hops ?? 0,
        });
        this.host.registerCliApproval(e.id, this, ev.requestId);
        break;
      }
      case "turn_end": {
        const u = ev.usage;
        if (u) {
          const acc = this.state.usage;
          acc.inputTokens = (acc.inputTokens ?? 0) + (u.inputTokens ?? 0);
          acc.outputTokens = (acc.outputTokens ?? 0) + (u.outputTokens ?? 0);
          acc.cachedInputTokens = (acc.cachedInputTokens ?? 0) + (u.cachedInputTokens ?? 0);
        }
        this.state.turns += 1;
        this.runtime.usage = this.state.usage;
        this.runtime.turns = this.state.turns;
        this.saveState();
        this.host.emitRuntime(this);
        break;
      }
      case "error":
        this.runtime.lastError = ev.message;
        this.host.emitRuntime(this);
        break;
    }
  }

  private scheduleStream(): void {
    if (this.streamTimer) return;
    this.streamTimer = setTimeout(() => {
      this.streamTimer = undefined;
      const t = this.turn;
      if (!t) return;
      const text = [...t.finals, t.live].filter((s) => s.trim()).join("\n\n");
      this.host.emitStream(this.member.groupId, t.req.topicId, this.member.id, text);
    }, STREAM_THROTTLE_MS);
  }

  private saveState(): void {
    this.host.store.saveMemberState(this.state);
  }

  // ---------- 控制 ----------

  /** 配置改了：下次唤醒时按新配置重建会话（会话 id 保留，能续接就续接） */
  updateMember(m: Member, opts: { applyNow?: boolean } = {}): void {
    this.member = m;
    if (opts.applyNow && this.turn && this.session) {
      this.requeueCurrent = true;
      void this.session.interrupt().catch(() => undefined);
    }
    this.host.emitRuntime(this);
  }

  async interrupt(): Promise<void> {
    if (this.turn && this.session) await this.session.interrupt();
  }

  /** 急停：清空队列并打断正在跑的这一轮 */
  async stop(): Promise<void> {
    this.dropQueue(() => true);
    this.requeueCurrent = false;
    this.updateRuntime();
    await this.interrupt().catch(() => undefined);
  }

  /**
   * 结束会话。keepWriterWorktree：关软件时保留写代码成员的 worktree（里面可能有没提交的活）；
   * 离群或归档时先把改动提交到分支再收起 worktree。
   */
  async dispose(opts: { keepWriterWorktree: boolean }): Promise<void> {
    this.disposed = true;
    await this.stop();
    await this.disposeSession();
    if (this.ro) await this.ro.dispose().catch(() => undefined);
    this.ro = undefined;
    if (this.rw && !opts.keepWriterWorktree) {
      await this.rw.commitAll(`${this.member.name}：离开前的改动`).catch(() => null);
      await this.rw.dispose().catch(() => undefined);
      this.rw = undefined;
    }
  }

  /** 给 Hub 用：确保写代码成员的 worktree 已经打开（发 diff 卡前） */
  async writerWorkspace(): Promise<WriterWorkspace | undefined> {
    if (!isWriter(this.member) || this.host.group(this.member.groupId).useGit === false) return undefined;
    this.rw ??= await openWriterWorkspace(this.host.group(this.member.groupId).rootDir, this.member.id, branchFor(this.member));
    return this.rw;
  }
}

export function readSpec(rootDir: string): string {
  try {
    return readFileSync(join(rootDir, "SPEC.md"), "utf8");
  } catch {
    return "";
  }
}
