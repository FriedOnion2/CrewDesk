// 统一的成员与事件模型。三家 CLI 的适配器都把各自协议翻译成这里的 AgentEvent。

export type Effort = "low" | "medium" | "high" | "xhigh" | "max" | "ultra";

/** 权限档位：只读 / 写自己的工作区 / 执行命令（白名单外需审批） */
export type PermissionTier = "readonly" | "workspace" | "exec";

export interface ModelInfo {
  id: string;
  label: string;
  efforts: Effort[];
  defaultEffort?: Effort;
  contextWindow?: number;
  inputs?: string[];
  /** discovered：CLI 自己报出来的；manual：你在成员卡里手动加的 */
  source?: "discovered" | "manual";
}

/** 群里的一个成员：某个接入方式下的一个实例。同一接入方式可以有任意多个。 */
export interface MemberSpec {
  id: string;
  name: string;
  providerId: string;
  model: string;
  effort: Effort;
  /** 拼好的角色卡（预设定位 + 你的补充），作为系统提示的追加部分 */
  rolePrompt: string;
  permissionTier: PermissionTier;
  /** 成员的工作目录：只读成员用项目主目录，写代码的成员用自己的 worktree */
  cwd: string;
  /** 群聊 MCP 的地址与这个成员的身份令牌 */
  groupMcp: { url: string; token: string };
  /**
   * 是否继承你在这家 CLI 里的个人设置（全局说明文件、插件、其他 MCP 服务器）。
   * 默认 false，即「干净模式」：只挂群聊 MCP，省 token，行为也更可预期。
   */
  inheritPersonalSetup?: boolean;
}

export type AgentState = "starting" | "idle" | "running" | "stopped" | "error";

export type AgentEvent =
  | { kind: "status"; state: AgentState; detail?: string }
  | { kind: "session"; sessionId: string }
  /** 模型的可见回答；delta 为 true 时是流式片段 */
  | { kind: "text"; text: string; delta: boolean }
  /** 推理摘要、进度说明等，界面里折叠成工作日志 */
  | { kind: "worklog"; text: string }
  | { kind: "tool_call"; callId: string; name: string; input: unknown; viaGroupMcp: boolean }
  | { kind: "tool_result"; callId: string; ok: boolean; summary: string }
  /** CLI 自己的权限请求，Hub 把它变成群里的审批卡；用 respondApproval 回复 */
  | { kind: "approval_request"; requestId: string; action: string; detail: string }
  | { kind: "turn_end"; stopReason: string; usage?: Usage }
  | { kind: "error"; message: string };

export interface Usage {
  inputTokens?: number;
  outputTokens?: number;
  cachedInputTokens?: number;
}

export type StampedEvent = AgentEvent & { memberId: string; ts: number };

export type Listener = (ev: StampedEvent) => void;

export interface AgentSession {
  readonly member: MemberSpec;
  readonly sessionId: string | undefined;
  readonly state: AgentState;
  /** 启动子进程、建立会话（resume 时接上旧会话） */
  start(): Promise<void>;
  /** 发一轮消息；这一轮结束（turn_end）时 resolve */
  sendTurn(text: string): Promise<void>;
  /** 把消息送进正在跑的这一轮；不支持的接入方式抛错 */
  steer?(text: string): Promise<void>;
  /** 中断正在跑的这一轮，会话保留 */
  interrupt(): Promise<void>;
  respondApproval(requestId: string, decision: "allow" | "deny"): void;
  /** 结束会话并杀掉子进程 */
  dispose(): Promise<void>;
  on(listener: Listener): () => void;
}

export interface SessionOptions {
  resumeSessionId?: string;
}

export interface ProviderAdapter {
  readonly id: string;
  readonly label: string;
  listModels(): Promise<ModelInfo[]>;
  createSession(member: MemberSpec, opts?: SessionOptions): AgentSession;
}
