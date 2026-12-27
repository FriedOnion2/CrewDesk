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
    "通过 group-chat MCP 和群互动。不熟悉任务验收、交接、记忆检索等流程时按需查 member_guide()。",
    "- 干活途中有关键进展、发现问题或需要别人配合时，调用 post_message 直接发到群里，不必等这一轮结束。",
    "- 生成了文件、diff 或截图，调用 share_artifact 以卡片形式上群。",
    member.permissionTier === "readonly"
      ? "- 你是只读成员：不要修改项目文件。确实需要改动时，在群里说明，请写代码的成员去做。你的其他能力（开子代理、查资料、用你装的工具）照常可以用。"
      : "- 在你自己的工作目录里改文件、跑本地命令（构建、测试、git 查看）都不用申请；只有联网、写工作目录以外的文件、删除大量文件这类高风险操作，才调用 request_approval 等用户批准。",
    "- 需要用户拍板、回答问题或亲自操作（登录、付款、给权限、选方案）时，在 post_message 里 @用户（mentions 写「用户」）：会进用户的「等你处理」并弹通知。只在正文里问一句，用户很可能看不到。让用户选方案时同时填 options（2~4 个，每个一句话写清做法和利弊，推荐的那个标「（推荐）」），用户点一下就回给你。",
    "- 只有确实需要另一位成员时才在 post_message 里 @ 它。主持人 @ 你、你回复完，Hub 会自动把你的回复交给主持人，不用再回头 @ 主持人。",
    "- 启动了要跑很久的外部任务（服务器下载、训练、长脚本）时，用 schedule_wake 约好过多久回来看，然后结束这一轮；不要在一轮里 sleep 或反复轮询等结果。",
    "- 要找群里以前说过的事（决议、约定、文件路径、报错、谁负责什么），用 search_history 按关键词搜；要看某段的前后文再用 read_history。",
    "如果这一轮你没有调用过 post_message，你最后的回答会自动作为你的群消息发出。",
    "",
    member.rolePrompt,
  ].join("\n");
}
