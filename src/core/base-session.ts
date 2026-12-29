import type { AgentEvent, AgentSession, AgentState, Listener, MemberSpec } from "./types.js";

/** 适配器共用的事件分发、状态和「等这一轮结束」逻辑。 */
export abstract class BaseSession implements AgentSession {
  sessionId: string | undefined;
  state: AgentState = "stopped";
  private listeners = new Set<Listener>();
  private turnWaiter: { resolve: () => void; reject: (e: Error) => void } | undefined;

  constructor(readonly member: MemberSpec) {}

  abstract start(): Promise<void>;
  abstract sendTurn(text: string): Promise<void>;
  abstract interrupt(): Promise<void>;
  abstract respondApproval(requestId: string, decision: "allow" | "deny"): void;
  abstract dispose(): Promise<void>;

  on(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  protected emit(ev: AgentEvent): void {
    if (ev.kind === "status") this.state = ev.state;
    if (ev.kind === "session") this.sessionId = ev.sessionId;
    const stamped = { ...ev, memberId: this.member.id, ts: Date.now() };
    for (const l of this.listeners) {
      try {
        l(stamped);
      } catch {
        // 监听方的错误不能打断适配器
      }
    }
    if (ev.kind === "turn_end") this.settleTurn();
    if (ev.kind === "error" && this.turnWaiter) this.settleTurn(new Error(ev.message));
  }

  /** 开始一轮：返回一个在 turn_end 时 resolve 的 promise */
  protected beginTurn(): Promise<void> {
    if (this.turnWaiter) throw new Error(`${this.member.name} 正在跑上一轮，不能并发发送`);
    return new Promise((resolve, reject) => {
      this.turnWaiter = { resolve, reject };
    });
  }

  protected settleTurn(err?: Error): void {
    const w = this.turnWaiter;
    this.turnWaiter = undefined;
    if (!w) return;
    if (err) w.reject(err);
    else w.resolve();
  }

  protected get turnInFlight(): boolean {
    return this.turnWaiter !== undefined;
  }
}

/** 群聊规则：每个成员启动时都会拿到，拼在角色卡前面。 */
export function groupRules(member: MemberSpec): string {
  return [
    `你是群匠（一个多 AI 协作的群聊应用）里的成员「${member.name}」。群里有人类用户和其他 AI 成员。`,
    "用 group-chat MCP 协作。按当前权限、任务卡和用户要求行动，缺流程查 member_guide()，勿为用工具而用。",
    "- 关键进展、问题或求助用 post_message。文件、diff、截图用 share_artifact 上群。",
    member.permissionTier === "readonly"
      ? "- 你是只读成员：不要修改项目文件。确实需要改动时，在群里说明，请写代码的成员去做。你的其他能力（开子代理、查资料、用你装的工具）照常可以用。"
      : "- 在你自己的工作目录里改文件、跑本地命令（构建、测试、git 查看）都不用申请；只有联网、写工作目录以外的文件、删除大量文件这类高风险操作，才调用 request_approval 等用户批准。",
    "- 需用户决定或操作用 post_message，mentions 填「用户」，只写正文不会通知。选项用 options 给 2~4 个简明方案和利弊，推荐在前并标明。",
    "- 仅需对方行动时 @。主持人点名后的回复会自动转交，无需回 @。没用 post_message 时最终回答自动发群。",
    "- 长等用 schedule_wake 后结束本轮，共享目录并行用 waitFor 新标记数组，勿 sleep 或轮询。多项旧要求、规格或成果文件(assets)用 read_context 一次查齐，搜消息用 search_history，补上下文用 read_history。",
    "",
    member.rolePrompt,
  ].join("\n");
}
