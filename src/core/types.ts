// 统一的成员与事件模型。三家 CLI 的适配器都把各自协议翻译成这里的 AgentEvent。
import type { CliInfo } from "../shared/types.js";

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
  /** 加给 CLI 进程的环境变量（它跑的命令也继承），比如成员自己的端口 PORT；接入方式做不到按成员设时忽略 */
  env?: Record<string, string>;
  /** 上下文窗口上限（token）：接入方式能设时把窗口和自动压缩压到这以内，只往小调；不填不限 */
  contextCap?: number;
}

export type AgentState = "starting" | "idle" | "running" | "stopped" | "error";

export type AgentEvent =
  | { kind: "status"; state: AgentState; detail?: string }
  | { kind: "session"; sessionId: string }
  /** 模型的可见回答；delta 为 true 时是流式片段 */
  | { kind: "text"; text: string; delta: boolean }
  /** 推理摘要、进度说明等，界面里折叠成工作日志 */
  | { kind: "worklog"; text: string; networkRetry?: boolean }
  /** 正在想：推理过程的流式片段，只在打字气泡里实时显示；想完后照常再发一条完整的 worklog */
  | { kind: "thinking"; text: string }
  /** 正在写群消息：post_message 等群聊工具的正文写到哪了（每次给到目前为止的完整正文） */
  | { kind: "draft"; callId: string; text: string }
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
  /** 这一轮结束时上下文里有多少 token（最后一次模型调用的输入 + 输出） */
  contextTokens?: number;
  /** 模型的上下文窗口（接入方式知道的话） */
  contextWindow?: number;
}

export type StampedEvent = AgentEvent & { memberId: string; ts: number };

export type Listener = (ev: StampedEvent) => void;

export interface AgentSession {
  /** Exact role already bound to the provider's current system instructions. */
  readonly systemRole?: string;
  readonly member: MemberSpec;
  readonly sessionId: string | undefined;
  readonly state: AgentState;
  /** 启动子进程、建立会话（resume 时接上旧会话） */
  start(): Promise<void>;
  /** 发一轮消息；这一轮结束（turn_end）时 resolve */
  sendTurn(text: string, specSpan?: { start: number; length: number }, taskSpan?: {start:number;length:number}): Promise<void>;
  /** 把消息送进正在跑的这一轮；不支持的接入方式抛错 */
  steer?(text: string): Promise<void>;
  /** 中断正在跑的这一轮，会话保留 */
  interrupt(): Promise<void>;
  respondApproval(requestId: string, decision: "allow" | "deny"): void;
  /**
   * 这一轮有没有群聊工具（post_message 等）。CLI 成员总是有；API 成员选了只聊天、
   * 或者模型不接受工具参数而在运行中降级时没有。没实现就当有。
   */
  readonly hasGroupTools?: boolean;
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
  /** 本机 CLI 用的是哪一份（三家 CLI 才有）；在 listModels 之后调，读的是那次找到的结果 */
  cliInfo?(): Promise<CliInfo | null>;
  createSession(member: MemberSpec, opts?: SessionOptions): AgentSession;
}
