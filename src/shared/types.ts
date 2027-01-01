import type { AcpAgentInput, AcpTestResult } from "./acp-agents.js";
import { plural, tr } from "./i18n.js";
// 界面和 Hub 共用的数据类型。这里只放纯类型和纯数据，渲染进程也会引用，不能 import 任何 Node 模块。
import type { AgentState, Effort, ModelInfo, PermissionTier, Usage } from "../core/types.js";
import type { ApiDetectInput, ApiDetectResult, ApiProviderInput, ApiProviderMeta, ApiProviderUsage, ApiTestInput, ApiTestResult } from "./api-providers.js";

export type { AgentState, Effort, ModelInfo, PermissionTier, Usage };

/** 派活方式：我亲手派 / 主持人提议我确认 / 主持人直接派 */
export type DispatchMode = "manual" | "confirm" | "auto";

export interface Role {
  id: string;
  name: string;
  /** 角色定位：负责什么、怎么做 */
  prompt: string;
  /** 什么时候说话 */
  speakRule: string;
  suggestedTier: PermissionTier;
  builtin: boolean;
  /** 改内置预设时先复制一份，记下原版 id */
  copiedFrom?: string;
}

export type NotePriority = "P0" | "P1" | "P2" | "P3";

export interface PromptReceipt {
  topicId: string;
  at: number;
  status: "sending" | "completed" | "failed" | "interrupted";
  prompt: string;
  coreCount: number;
  specChars: number;
  specVersion: string;
  specStart?: number;
  omittedNotes: number;
  manualApproval: boolean;
}

export interface TeamNote {
  priority?: NotePriority;
  manualApproval?: boolean;
  id: string;
  kind: (typeof import("./team.js").NOTE_KINDS)[number];
  text: string;
  topicId?: string;
  source?: number;
  keyword?: string;
  updatedAt: number;
}

export interface UsageBucket {
  turns: number;
  unknown: number;
  input: number;
  output: number;
  cached: number;
  promptChars: number;
}

export interface UsageBreakdown {
  reasons: Record<string, UsageBucket>;
  tasks: Record<string, UsageBucket>;
}

/** 每轮一条的用量记录（v0.1.29 起） */
export interface TurnLog {
  contextTokens?: number;
  providerId?: string;
  approvalMs?: number;
  queueMs?: number;
  groupId: string;
  memberId: string;
  /** 这一轮算到哪个任务上；没有就是 null */
  taskId: string | null;
  /** 怎么算上的：wake 因这个任务被叫醒（派活、返工、验收）；update 这一轮改过它的状态；doing 手上只有这一个在做或在验收的任务（推断） */
  taskVia: "wake" | "update" | "doing" | null;
  /** 唤醒原因（REASONS 的键） */
  reason: string;
  startedAt: number;
  endedAt: number;
  outcome: "ok" | "failed" | "timeout" | "interrupted" | "retried";
  input: number;
  output: number;
  cached: number;
  /** 接入方式报了完整的输入和输出 */
  reported: boolean;
  promptChars: number;
  /** 这一轮调了几次工具 */
  tools: number;
}

/** 用量分析里按任务的一行 */
export interface TaskUsageRow extends UsageBucket {
  taskId: string;
  code: string;
  title: string;
  status: TaskStatus | "cancelled" | "deleted";
  /** 其中按「手上唯一在做的任务」推断算上的轮次 */
  guessed: number;
  /** 提交验收（标为待验收）的次数；多于 1 次说明返工过 */
  reviews: number;
  /** 参与过的成员名 */
  members: string[];
}

/** 用量分析（每轮记录汇总） */
export interface DataRecord {
  path:string; hash:string; at:number; source:"table"|"plot"|"input"|"output";
  task?:string; member?:string; previous?:string; repeat?:string; rows?:number;
}
export interface UsageReport {
  today?:{day:number;end:number;used:number;unknown:number};
  history?:DataRecord[];
  cliCosts?: {provider:string;turns:number;promptChars:number;input:number;cached:number;output:number;contexts:number;contextTokens:number|null}[];
  recent?: (UsageBucket & { tools: number; errors: number })[];
  /** 最早一条记录的时间；还没有记录时为 null */
  since: number | null;
  providers?: { label?: string; provider: string; turns: number; errors: number; approvalMs: number; queueMs: number; input: number; output: number }[];
  outcomes?: { failed: number; timeout: number; retried: number; interrupted: number; tools: number };
  total: UsageBucket;
  /** 没算到任何任务上的轮次 */
  untasked: UsageBucket;
  /** 按本机日期，新的在前，最多 30 天 */
  days: (UsageBucket & { day: string })[];
  tasks: TaskUsageRow[];
}

/** 群 = 项目 */
export interface Group {
  graphEnabled?: boolean;
  skillRules?: import("./skills.js").SkillRule[];
  id: string;
  name: string;
  /** 项目目录（git 仓库） */
  rootDir: string;
  /** 建群时写的项目目标 */
  goal: string;
  hostMemberId: string | null;
  dispatchMode: DispatchMode;
  /** 每条人类消息最多引出几跳 AI 互相 @（新群默认 3；你的 @ 算第 1 跳） */
  hopLimit: number;
  /** 单轮超时（分钟）：连续这么久没动静就打断；一直在干活最多跑 TURN_HARD_CAP 倍 */
  turnTimeoutMin: number;
  /**
   * 成员把任务标为完成或卡住时叫醒主持人（每条消息链最多 3 次，防止来回循环）。
   * 旧数据没有这个字段，按关处理。
   */
  wakeHostOnTaskDone?: boolean;
  /**
   * 主持人 @ 了几位成员后，等它们都回复完（或最多等一阵），把回复一次交给主持人接着推进，
   * 成员不用再回头 @ 主持人。每条消息链最多自动叫回 MAX_HOST_COLLECT_WAKES 次。旧数据没有这个字段，按开处理。
   */
  hostCollect?: boolean;
  coordinateWrites?: boolean;
  adaptive?: boolean;
  compactDigest?: boolean;
  dailyTokens?: number;
  deferCheckins?: boolean;
  localTaskSearch?: boolean;
  /** Opt in to a fresh CLI session only at an explicit task checkpoint. */
  checkpointRenewal?: boolean;
  requireFullSpec?: boolean;
  foldedSpecVersion?: string;
  /**
   * SPEC.md 超长时怎么办：auto 派成员压缩（经 compact_spec 提交，Hub 检查后写入、旧文进 SPEC-归档.md、可一键还原）；
   * suggest 只派只读评估；off 不管。旧数据没有这个字段，按 auto 处理。
   */
  specCompact?: "auto" | "suggest" | "off";
  /** 超过多少字派压缩任务，不填按 DEFAULT_SPEC_LIMIT */
  specLimit?: number;
  /** 压缩目标字数，不填按 DEFAULT_SPEC_TARGET；压不到也不算失败 */
  specTarget?: number;
  /** 最近一次压缩：用来在界面上核对和一键还原 */
  lastSpecCompaction?: SpecCompaction;
  /** 你直接发、叫醒成员的消息在唤醒提示里最多放多少字，超出保留开头和结尾；0 不限。不填按 DEFAULT_USER_MESSAGE_CAP */
  userMessageCap?: number;
  sessionPolicy?: "smart" | "isolated" | "fresh";
  /** 群的工作时区（IANA 名字，如 Asia/Shanghai）：⏰ 约定和唤醒提示里的「现在」按它显示；不填用本机时区 */
  workTimeZone?: string;
  /**
   * 上下文占到窗口的百分之多少时自动换新会话：先让成员在旧会话里写一份交接摘要，下次唤醒开新会话并带上摘要。
   * 0 关闭；不填按 DEFAULT_AUTO_FRESH_AT
   */
  autoFreshAt?: number;
  /**
   * 上下文用到多少 token 时自动换新会话（和 autoFreshAt 哪个先到算哪个）：窗口很大的模型按百分比要滚到几十万才换，
   * 每一步都重读这么长的上下文最费 token。0 或不填关闭
   */
  autoFreshTokens?: number;
  /**
   * Codex 成员的上下文窗口上限（token）：启动时用 -c 把窗口和自动压缩压到这以内，只往小调。
   * 0 不限；不填按 DEFAULT_CODEX_CONTEXT_CAP（OpenAI 输入超过 272K 按长上下文价收）
   */
  codexContextCap?: number;
  teamNotes?: TeamNote[];
  /**
   * 用 git 管改动：成员在各自的分支上干活、交 diff 卡、你点合并。
   * false 时不建仓库：成员直接在项目目录里改，每轮结束列出改了哪些文件。旧数据没有这个字段，按 true 处理。
   */
  useGit?: boolean;
  /**
   * 全部审批自动通过（危险，默认关）：写代码成员的 CLI 权限请求和 request_approval 由 Hub 直接批准，
   * 每次在群里留记录。只读成员的请求仍然等你点。急停时自动关掉，解除冻结后不会恢复。
   */
  autoApprove?: boolean;
  /** 窗口不在前台时，有审批、待合并、任务完成或卡住等事就弹系统通知。旧数据没有这个字段，按开处理 */
  notify?: boolean;
  /**
   * 新建写代码成员的 worktree 时从项目目录复制过去的文件（没进 git 的 .env 一类），可以用 * 通配最后一段。
   * 不填按 [".env", ".env.*"]；文件里的 PORT= 会换成这位成员自己的端口
   */
  worktreeCopy?: string[];
  /** 新建 worktree 后在里面跑的准备命令（如 npm install），空就不跑 */
  worktreeSetup?: string;
  /** 急停后冻结：不再唤醒任何成员，直到你解除 */
  frozen: boolean;
  status: "active" | "archived";
  createdAt: number;
}

export interface Topic {
  id: string;
  groupId: string;
  name: string;
  /** null 表示全员 */
  memberIds: string[] | null;
  /** 讨论专用的话题：里面的发言不按 @ 唤醒，由讨论按轮次调度 */
  discussionId?: string;
  createdAt: number;
}

export type DiscussionStatus = "running" | "concluding" | "done" | "stopped";

/** 讨论模式：几个 AI 围着一个问题多轮讨论，主持人写结论卡，你采纳才写进 SPEC */
export interface Discussion {
  id: string;
  groupId: string;
  /** 讨论在这个独立话题里进行 */
  topicId: string;
  /** 讨论卡显示在哪个话题（发起时所在的话题） */
  parentTopicId: string;
  /** 讨论卡事件 id（进度和结论都更新在这张卡上） */
  cardEventId: number;
  /** 讨论结束时在讨论话题末尾也放一张同样的卡，在那里就能看到结论 */
  endCardEventId?: number;
  question: string;
  memberIds: string[];
  /** round：每轮每人依次说一次，后说的能看到前面的；free：每轮所有人同时说 */
  order: "round" | "free";
  maxRounds: number;
  /** 每轮结束后请主持人判断是否已有共识，有就提前收场写结论（没有主持人时不起作用） */
  earlyStop?: boolean;
  /** 已经进行到第几轮（从 1 开始；还没开始为 0） */
  round: number;
  status: DiscussionStatus;
  /** 主持人写的结论（共识、分歧、理由、建议的决议） */
  conclusion: string | null;
  adoptedAt: number | null;
  createdAt: number;
}

export interface DiscussionPayload {
  discussionId: string;
  /** 讨论话题 */
  topicId: string;
  order: "round" | "free";
  /** 有共识就提前收场 */
  earlyStop?: boolean;
  question: string;
  memberIds: string[];
  round: number;
  maxRounds: number;
  status: DiscussionStatus;
  conclusion: string | null;
  adoptedAt: number | null;
}

/** 群里的一个成员实例 */
export interface Member {
  id: string;
  groupId: string;
  providerId: string;
  name: string;
  model: string;
  effort: Effort;
  /** 可以同时担任几个角色；空表示完全手写 */
  roleIds: string[];
  /** 在角色上补充的话，或完全手写时的定位 */
  roleExtra: string;
  permissionTier: PermissionTier;
  inheritPersonalSetup: boolean;
  /** 成员换会话阈值，未设时跟随群设置，0 仅关闭绝对阈值 */
  contextLimit?: number;
  /** 写代码成员声明的负责范围（glob），只读成员为空 */
  scopeGlobs: string[];
  /** 已离群的成员保留记录，不再唤醒 */
  removed: boolean;
  /** 被切成主持人之前的角色：别人当上主持人、去掉主持人后什么都不剩时，变回这些 */
  previousRoleIds?: string[];
  createdAt: number;
}

/** 成员的运行时状态（不入库） */
export interface MemberRuntime {
  warmTopicId?:string;
  memberId: string;
  state: AgentState | "queued";
  /** 排队等待的唤醒数 */
  queued: number;
  /** 排队中的唤醒（按顺序），可以逐条取消 */
  queue?: QueuedWake[];
  /** 你暂停了它：排队的留着，但不开新的一轮，直到你继续 */
  paused?: boolean;
  /** 上一轮结束时的上下文占用（token）和模型窗口；接入方式不报时没有 */
  context?: { used: number; estimated?: boolean; window?: number };
  /** 当前工作目录：只读成员的一次性 worktree，或写代码成员的 worktree */
  cwd: string | null;
  branch: string | null;
  /** 写代码成员自己的端口段起点（共 PORT_BLOCK 个），起 dev server 用，避免和别的成员撞端口 */
  portBase?: number;
  /** 成员用 schedule_wake 约好的回来时间（毫秒时间戳）和要回来做什么 */
  wakeAt?: number;
  wakeNote?: string;
  breakdown?: UsageBreakdown;
  /** 累计用量 */
  usage: Usage;
  turns: number;
  /** 某一天（本机日期 YYYY-MM-DD）的用量；界面上 day 不是今天就当 0 */
  today?: { day: string; usage: Usage; turns: number };
  /** 继承的本机配置在开会话之后改过的文件（~ 开头）：要开新会话才生效 */
  configStale?: string[];
  ccRoute?: string;
  lastError: string | null;
}

/** 手机远程审批的状态 */
export interface RemoteStatus {
  enabled: boolean;
  /** 手机扫这个（本机每个局域网地址一个；第一个最常用） */
  urls: string[];
  /** 几点自动关（毫秒时间戳），关着时为 0 */
  expiresAt: number;
  port: number;
}

export interface HandOffInput {
  fromId: string;
  toId: string;
  /** 不给就是它手上所有没做完的任务 */
  taskIds?: string[];
  /** 你写的交接说明（askFrom 时不用） */
  note?: string;
  /** 先叫上一位自己写交接说明，它调用 hand_off 时才真正交接 */
  askFrom?: boolean;
}

export interface QueuedWake {
  /** 这次唤醒的编号（取消时用） */
  seq: number;
  topicId: string;
  /** 为什么叫醒它（第一行） */
  reason: string;
  kind: "message" | "task" | "host_task" | "host_collect" | "scheduled" | "discussion" | "resume" | "other";
  /** 合并进来的触发消息数 */
  triggers: number;
}

export type EventKind = "message" | "worklog" | "tool_call" | "task_update" | "artifact" | "approval" | "system" | "discussion";

export interface MessagePayload {
  text: string;
  /** Hub 解析出的 @ 目标名字（成员名、接入方式名或「所有人」），不是 id */
  mentions: string[];
  /** 知会的成员名：让它们知道但不叫醒，下次醒来在增量里看到 */
  cc?: string[];
  /** 实际触发本轮的消息，合并唤醒时可以有多条。 */
  replyTo?: number[];
  /** 成员这一轮没调用 post_message，Hub 用它的最终回答代发 */
  fallback?: boolean;
  /** 你在成员干活时插的话（已塞进它正在跑的这一轮） */
  steered?: boolean;
  /** 你给自己之前发的哪条消息追加的补充 */
  appendTo?: number;
  /** 你撤回了这条消息（毫秒时间戳）：成员那边只看到「已撤回」，原文只留给你重新编辑 */
  recalledAt?: number;
  /** 你随消息上传的附件：已复制到数据目录，成员按路径自己读 */
  attachments?: Attachment[];
  /** 成员 @ 了你（要你拍板、回答或动手）：进「等你处理」 */
  toUser?: boolean;
  /** 你在「等你处理」里点了知道了，或之后在这个话题里回了话 */
  userAckAt?: number;
  /** 成员 @你 时给的选项（2~4 个），界面上是按钮 */
  options?: string[];
  /** 你怎么回的（点的选项或直接写的话） */
  userReply?: string;
  /**
   * 送达状态（成员 id → 状态）：这条消息叫醒的每个成员现在到哪一步了。
   * queued 排队中；working 已经在它这一轮的提示里、正在处理；replied 处理完并在群里回了话；
   * done 处理完但没公开回话；failed 那一轮出错或被打断；suppressed 跳数用完没叫醒；cancelled 你取消了或急停清掉了排队。
   */
  delivery?: Record<string, DeliveryState>;
}

export type DeliveryState = "queued" | "working" | "replied" | "done" | "failed" | "suppressed" | "deferred" | "cancelled";

/** 存好的附件 */
export interface Attachment {
  name: string;
  /** 绝对路径（在数据目录的 attachments 下） */
  path: string;
  size: number;
  mime?: string;
}

/** 界面上传的附件：文件内容经 IPC 传给 Hub */
export interface AttachmentUpload {
  name: string;
  mime?: string;
  data: Uint8Array;
}

/** 附件上限：一条消息最多几个、单个多大、一共多大 */
export const ATTACHMENT_LIMITS = { count: 10, fileBytes: 50 * 1024 * 1024, totalBytes: 100 * 1024 * 1024 };
export interface WorklogPayload {
  text: string;
  /** 一轮收尾时没发到群里的最后回答（这一轮已经用 post_message 说过话了）：界面把它并回这一轮的发言下面 */
  tail?: boolean;
}
export interface ToolCallPayload {
  name: string;
  input: unknown;
  callId: string;
  ok?: boolean;
  summary?: string;
}
export interface TaskUpdatePayload {
  checkpoint?: boolean;
  taskId: string;
  status: TaskStatus;
  note?: string;
  /** 「等你处理」里的通知点过知道了 */
  userAckAt?: number;
}
/** 改动清单卡的标题：不说「某某改了」，因为快照比对分不出是谁写的（老卡也按这个显示） */
export function changesTitle(p: Pick<ArtifactPayload, "files">): string {
  const n = p.files?.length ?? 0;
  return tr(`这一轮期间项目目录有 ${n} 个文件变化`, `${plural(n, "file")} changed in the project folder this turn`);
}

export interface ArtifactPayload {
  /** Task that dispatched the turn publishing this artifact. */
  taskRef?: string;
  /** changes：不建仓库的群里，成员这一轮直接改了目录里的哪些文件 */
  type: "file" | "diff" | "image" | "changes";
  title: string;
  path: string;
  note?: string;
  /** diff 类型：完整 diff 文本（可能被截断） */
  diff?: string;
  /** diff 类型：成员的分支与改动统计 */
  branch?: string;
  stat?: string;
  /** diff 类型：试合并结果 */
  mergeCheck?: "clean" | "conflict" | "unknown";
  conflictFiles?: string[];
  mergedAt?: number;
  mergeError?: string;
  /** diff 类型：同一分支后来又交了新卡（新卡的 diff 已包含这张的改动），这张不用再合并 */
  supersededBy?: number;
  /** changes 类型：改动的文件（相对项目目录） */
  files?: { path: string; change: "added" | "modified" | "deleted" }[];
  /**
   * changes 类型：这些变化是怎么认定的。workspace-window：比较这一轮开始和结束时项目目录的快照，
   * 期间其他成员、你自己或别的程序改的也会算进来，不代表一定是这位成员写的（SPEC #12）。
   */
  attribution?: "workspace-window";
  /** diff 类型：随另一张卡一起合并进来（合并的是整条分支） */
  mergedWith?: number;
  /** diff 类型：撤回合并时要反做的提交（合并提交，或「重新合并」时的那个提交）；老卡没有，不能撤回 */
  mergeCommit?: string;
  /** mergeCommit 是普通提交（重新合并产生的），不是合并提交 */
  mergeCommitPlain?: boolean;
  /** diff 类型：你撤回了这次合并（加了一个反向提交，不改写历史） */
  revertedAt?: number;
  revertCommit?: string;
}

/** 每位写代码成员分到的端口个数 */
export const PORT_BLOCK = 10;
/** 主持人 @ 成员后自动把回复交回给主持人，每条消息链最多几次（防止没人发话时一直转下去） */
/** SPEC 超过这么多字派压缩任务（可按群改） */
export const DEFAULT_SPEC_LIMIT = 12_000;
/** 压缩 SPEC 的目标字数（可按群改） */
export const DEFAULT_SPEC_TARGET = 8_000;
/** 你直接发的消息在唤醒提示里默认最多放多少字 */
export const DEFAULT_USER_MESSAGE_CAP = 30_000;
/** 上下文占到窗口的百分之多少时自动换新会话（可按群改，0 关闭） */
export const DEFAULT_AUTO_FRESH_AT = 86;
/** 上下文用到多少 token 时自动换新会话：默认不设（只按百分比），按群打开；团队预设建的群会带上自己的值 */
export const DEFAULT_AUTO_FRESH_TOKENS = 0;
/** Codex 成员默认的上下文上限：OpenAI 一次请求输入超过 272K token 时整次按长上下文价收 */
export const DEFAULT_CODEX_CONTEXT_CAP = 272_000;

export function specLimits(g: Pick<Group, "specLimit" | "specTarget">): { limit: number; target: number } {
  const limit = g.specLimit ?? DEFAULT_SPEC_LIMIT;
  return { limit, target: Math.min(limit, g.specTarget ?? DEFAULT_SPEC_TARGET) };
}

export interface SpecCompaction {
  at: number;
  memberId: string;
  taskCode: string;
  /** 压缩前、后的内容指纹 */
  before: string;
  after: string;
  beforeChars: number;
  afterChars: number;
  /** 这次挪进 SPEC-归档.md 的字数 */
  archivedChars: number;
  /** 成员说明已失效、挪进归档的约束行 */
  rulesMoved?: string[];
  reason?: string;
  restoredAt?: number;
}
export const MAX_HOST_COLLECT_WAKES = 6;
/** schedule_wake 最远能约多久以后（分钟） */
export const MAX_SCHEDULE_WAKE_MIN = 720;
/** 你没发话的情况下，一位成员最多连续自己约几次回来 */
export const MAX_SELF_WAKES = 24;
export interface ApprovalPayload {
  action: string;
  detail: string;
  /** cli：CLI 自己的权限请求；mcp：成员调用 request_approval */
  source: "cli" | "mcp";
  decision?: "allow" | "deny";
  decidedAt?: number;
  /** 单行摘要（去掉凭据，最多 80 字）：给其他成员看、写进自动通过记录；老卡没有 */
  safeSummary?: string;
  /** 群开了「全部自动通过」时由 Hub 批的 */
  auto?: boolean;
}
export interface SystemPayload {
  attachments?: Attachment[];
  text: string;
  level?: "info" | "warn" | "error";
  /**
   * 例行记录，群里默认不单独占一行：auto-approve 是自动通过的审计（权限卡上已经写了「自动通过」），
   * schedule 是成员约回来时间（成员卡上有），挂在 memberId 那位成员的发言块里
   */
  fold?: "auto-approve" | "schedule";
  memberId?: string;
  /** 「等你处理」里的通知点过知道了 */
  userAckAt?: number;
  /** 跳数用完没叫醒的提示：界面上给「现在叫醒」按钮；done 是已经叫过（或补叫过）的成员 */
  wake?: { eventId: number; memberIds: string[]; done?: string[] };
}

export type EventPayload =
  | MessagePayload
  | WorklogPayload
  | ToolCallPayload
  | TaskUpdatePayload
  | ArtifactPayload
  | ApprovalPayload
  | SystemPayload
  | DiscussionPayload;

/** 一切都是事件，聊天流是其中一种视图 */
export interface GroupEvent {
  id: number;
  groupId: string;
  topicId: string;
  /** null 表示你（人类）或系统，看 kind：message 是你，system 是系统 */
  memberId: string | null;
  kind: EventKind;
  payload: EventPayload;
  /** 引出这条事件的人类消息 id（@ 跳数链的根） */
  rootId: number | null;
  /** 这条事件在跳数链上的跳数：人类消息 0，被它唤醒的成员发言 1，再被 @ 的 2…… */
  hops: number;
  createdAt: number;
}

export type TaskStatus = "todo" | "doing" | "blocked" | "review" | "done";

export interface Task {
  parentVersions?: Record<string,string>;
  fileChecks?: { path: string; input: boolean; size: number; mtime: number; sha256: string }[];
  systemKind?: "spec-review" | "spec-compact";
  id: string;
  groupId: string;
  topicId: string;
  /** 群内短编号，如 T-3 */
  code: string;
  title: string;
  ownerId: string | null;
  status: TaskStatus;
  dependsOn?: string[];
  waitingForDeps?: boolean;
  reviewerId?: string;
  reviewRounds?: number;
  evidence?: string;
  feedback?: string;
  acceptance: string;
  scopeGlobs: string[];
  /** null 表示你派的 */
  assignedBy: string | null;
  /** confirm 模式下主持人提议、等你确认的任务 */
  proposed: boolean;
  /** 被撤回的提议任务，或被你 / 主持人取消的任务：界面上不再显示 */
  cancelled?: boolean;
  createdAt: number;
  updatedAt: number;
}

/** 名片夹：只存配置，拉进群时生成新实例 */
export interface Card {
  id: string;
  name: string;
  providerId: string;
  model: string;
  effort: Effort;
  roleIds: string[];
  roleExtra: string;
  permissionTier: PermissionTier;
  inheritPersonalSetup: boolean;
}

/** 三家 CLI 用的是本机哪一份：装了好几份时挑版本最新的 */
export interface CliInfo {
  path: string;
  version: string | null;
  /** 从哪儿找到的：PATH、npm、桌面版、环境变量… */
  how: string;
  /** 本机找到但没用的其他几份 */
  others: { path: string; version: string | null; how: string }[];
}

export interface ProviderView {
  id: string;
  label: string;
  models: ModelInfo[];
  /** 这家同时最多跑几个成员（同一账号额度共享）：1–3，默认 1 */
  maxConcurrent: number;
  discoveryError?: string;
  /** 已刷新过至少一次 */
  loaded: boolean;
  /** 导入的 API 接入（OpenAI / Anthropic 兼容）才有；三家 CLI 没有 */
  api?: ApiProviderMeta;
  /** 自定义 ACP 智能体才有：启动命令 */
  acp?: { command: string; args: string[]; models: string[] };
  /** 三家 CLI 才有：用的是本机哪一份、什么版本 */
  cli?: CliInfo;
}

/** 新建或拉人时填的成员配置 */
export interface MemberDraft {
  providerId: string;
  name: string;
  model: string;
  effort: Effort;
  roleIds: string[];
  roleExtra: string;
  permissionTier: PermissionTier;
  inheritPersonalSetup?: boolean;
  /** 成员独立的上下文换会话上限，未设时跟随群设置 */
  contextLimit?: number;
  scopeGlobs?: string[];
}

export interface CreateGroupInput {
  name: string;
  rootDir: string;
  goal: string;
  dispatchMode: DispatchMode;
  members: MemberDraft[];
  /** 成员草稿里的第几个当主持人（可选） */
  hostIndex?: number;
  /** 建群时就设好的 token 上限换会话（团队预设带来的） */
  autoFreshTokens?: number;
  /** 目录不是 git 仓库但已经有文件时：把现有文件做成初始提交（只读成员才看得到它们） */
  commitExisting?: boolean;
  /** 不传或 true：不是仓库就 git init；false：不建仓库，成员直接改目录（目录已经是仓库时也不用它的分支） */
  useGit?: boolean;
}

/** 建群前看一眼选的目录 */
export interface DirectoryInfo {
  exists: boolean;
  /** 本机装没装 git：没装时只能选「不建仓库」 */
  gitAvailable: boolean;
  isGit: boolean;
  /** 目录里的文件数（不含 .git；数到 1000 为止） */
  fileCount: number;
  /** 是 git 仓库时：没提交的改动数（只读成员看不到这些） */
  uncommitted: number;
}

/** 「等你处理」里的一项：等你批的审批、等你确认的派活、等你合并的 diff 卡、等你采纳的讨论结论 */
export interface InboxItem {
  /** mention：成员 @ 了你；notice：任务完成或卡住、出错之类的通知 */
  kind: "approval" | "task" | "diff" | "conclusion" | "mention" | "notice";
  /** 列表里的唯一键 */
  key: string;
  topicId: string;
  memberId: string | null;
  createdAt: number;
  title: string;
  detail?: string;
  eventId?: number;
  taskId?: string;
  discussionId?: string;
  /** diff 卡：试合并有冲突 */
  conflict?: boolean;
  /** @你：成员给的选项 */
  options?: string[];
}

/** 「成果」栏里的一项：做完的任务、合并的改动、直接改好的文件（不建仓库的群）、采纳的讨论结论 */
export interface Milestone {
  kind: "task" | "merge" | "changes" | "conclusion";
  /** 列表里的唯一键 */
  key: string;
  topicId: string;
  /** 谁做的：任务的负责人、交改动的成员；讨论结论是 null */
  memberId: string | null;
  /** 落地的时间：任务完成、合并、改好、采纳 */
  at: number;
  title: string;
  detail?: string;
  eventId?: number;
  taskId?: string;
  discussionId?: string;
}

/** 文件区里的一项：成员分享的产物、改动清单、diff 卡，或你上传的附件 */
export interface GroupFileItem {
  eventId: number;
  source: "artifact" | "attachment";
  /** 产物的类型；附件没有 */
  type?: ArtifactPayload["type"];
  title: string;
  /** 绝对路径（改动清单是项目目录） */
  path: string;
  /** 谁分享的；你上传的附件为 null */
  memberId: string | null;
  topicId: string;
  createdAt: number;
  note?: string;
  /** 改动清单：改了哪些文件（相对项目目录） */
  files?: ArtifactPayload["files"];
  size?: number;
  /** diff 卡：分支和改动统计 */
  branch?: string;
  stat?: string;
}

/** 项目目录里的一项（只列一层，展开时再列下一层） */
export interface DirEntry {
  name: string;
  /** 相对项目目录，用 / 分隔 */
  path: string;
  dir: boolean;
  size: number;
  mtime: number;
  /** .git、node_modules 之类：照常列出但标灰 */
  dimmed?: boolean;
}

/** 文件预览：文本、图片直接给内容，其余只给大小 */
export interface FilePreview {
  /** 真实的绝对路径 */
  path: string;
  size: number;
  mtime?: number;
  kind: "text" | "image" | "binary" | "too_big" | "dir";
  text?: string;
  /** 文本太长，只给了开头 */
  truncated?: boolean;
  dataUrl?: string;
}

export interface FeatureUsage {
  since:number;
  tools:Record<string,{calls:number;errors:number;last:number}>;
}

export interface GroupSnapshot {
  features?: FeatureUsage & {names:string[]};
  group: Group;
  topics: Topic[];
  members: Member[];
  runtimes: MemberRuntime[];
  tasks: Task[];
  discussions: Discussion[];
  /** 每个话题最近的事件（按 id 升序） */
  events: GroupEvent[];
  /** SPEC.md 的内容（没有时为空串） */
  spec: string;
}

/** 打字气泡里显示的东西 */
export interface StreamView {
  /**
   * 会发进群的正文：mode 为 "post" 时是成员正在写的群消息；为 "reply" 时是这一段回答，
   * 成员这一轮不调用 post_message 的话它会被代发。空串表示还没开始写（显示打字的点）。
   */
  text: string;
  mode: "post" | "reply";
  /** 不会发进群的过程话（灰色），只给最近一段 */
  process?: string;
  /** 正在想的内容，只给最后一小段 */
  thinking?: string;
}

/** Hub 推给界面的实时更新 */
export type HubUpdate =
  | { type: "event"; event: GroupEvent }
  /** 已有事件的内容变了（审批结果、工具调用结果、合并状态） */
  | { type: "event_patch"; event: GroupEvent }
  /** 成员正在打字；view 为 null 表示这一轮结束、清掉打字气泡 */
  | { type: "stream"; groupId: string; topicId: string; memberId: string; view: StreamView | null }
  | { type: "runtime"; groupId: string; runtime: MemberRuntime }
  | { type:"features";groupId:string;features:FeatureUsage }
  | { type: "group"; group: Group }
  | { type: "member"; member: Member }
  | { type: "topic"; topic: Topic }
  | { type: "task"; task: Task }
  | { type: "discussion"; discussion: Discussion }
  /** SPEC.md 被 Hub 改过（比如采纳了讨论结论） */
  | { type: "spec"; groupId: string; spec: string }
  | { type: "providers"; providers: ProviderView[] }
  | { type: "roles"; roles: Role[] }
  | { type: "cards"; cards: Card[] }
  /** 手机审批的状态变了（比如到时间自动关了） */
  | { type: "remote"; status: RemoteStatus }
  /** 值得叫你回来看的事：主进程在窗口不在前台时弹系统通知，点通知跳到 eventId（界面不处理） */
  | { type: "notify"; groupId: string; topicId: string | null; eventId: number | null; title: string; body: string; mention?: boolean };

/** 点系统通知后让界面跳过去 */
export interface OpenTarget {
  groupId: string;
  topicId: string | null;
  eventId: number | null;
}

export interface ImportantRules {
  revision: number;
  text: string;
  updatedAt: number;
  previous?: string;
}

export const RULES_MAX_CHARS = 32_000;

/**
 * 界面能调用的全部 Hub 方法。主进程用 ipcMain.handle 暴露，渲染进程经 preload 的 window.aiwg.call 调用。
 * 所有方法都返回 Promise（IPC 本来就是异步）。
 */
export interface BackgroundInput {
  topicId:string; memberId?:string; title:string; exe:string; args:string[]; minutes:number; note?:string;
}
export interface BackgroundJob {
  id:string; groupId:string; topicId:string; memberId?:string; title:string; note?:string;
  started:number; deadline:number; ended?:number; code?:number|null;
  status:"running"|"stopping"|"success"|"failed"|"cancelled"|"timeout"|"unknown"|"marked";
  watch?:string[]; failFile?:string; notified?:boolean; logBytes?:number;
}
export interface HubApi {
  scanSkills(): Promise<import("./skills.js").SkillInfo[]>;
  topicResearch(groupId:string,topicId:string,input:string,refresh?:boolean):Promise<import("./research.js").ResearchResult>;
  projectGraph(groupId:string, action:import("./graph.js").GraphAction, query?:string):Promise<import("./graph.js").GraphResult|null>;
  assignSkill(groupId:string, id:string, rule:import("./skills.js").SkillRule|null): Promise<void>;
  startBackground(groupId:string,input:BackgroundInput):Promise<string>;
  backgroundJobs(groupId:string):Promise<BackgroundJob[]>;
  stopBackground(groupId:string,id:string):Promise<void>;
  backgroundLog(groupId:string,id:string):Promise<string>;
  getImportantRules(groupId: string): Promise<ImportantRules>;
  saveImportantRules(groupId: string, revision: number, text: string): Promise<ImportantRules | null>;
  pickPanels():Promise<string[]>;
  saveFigure(f:import("./figure.js").FigureExport):Promise<boolean>;
  volcano(groupId:string,path:string,fold:number,alpha:number,strict?:boolean):Promise<import("./figure.js").Volcano>;
  exportImportantRules(groupId: string): Promise<boolean>;
  // 群
  listGroups(): Promise<Group[]>;
  createGroup(input: CreateGroupInput): Promise<Group>;
  getSnapshot(groupId: string): Promise<GroupSnapshot>;
  lastPrompt(groupId: string, memberId: string): Promise<PromptReceipt | null>;
  /** 用量分析：每轮记录按任务、按天汇总 */
  setSpecFold(groupId: string, expected: string, enabled: boolean): Promise<void>;
  specSnapshot(groupId: string, version: string): Promise<string>;
  /** 把 SPEC.md 还原到最近一次压缩前；压缩后又改过时要 force */
  restoreSpec(groupId: string, force?: boolean): Promise<void>;
  usageReport(groupId: string): Promise<UsageReport>;
  /** 往前翻历史：某话题里 id 小于 beforeId 的最多 limit 条 */
  loadEarlier(groupId: string, topicId: string, beforeId: number, limit?: number): Promise<GroupEvent[]>;
  /** 搜群记录：按关键词（或 #序号）和发言人找，新的在前 */
  searchEvents(groupId: string, query: string, opts?: { memberId?: string | null; limit?: number }): Promise<GroupEvent[]>;
  updateGroup(
    groupId: string,
    patch: Partial<
      Pick<Group, "name" | "goal" | "dispatchMode" | "hostMemberId" | "hopLimit" | "turnTimeoutMin" | "wakeHostOnTaskDone" | "hostCollect" | "coordinateWrites" | "adaptive" | "compactDigest" | "dailyTokens" | "deferCheckins" | "localTaskSearch" | "checkpointRenewal" | "sessionPolicy" | "requireFullSpec" | "specCompact" | "specLimit" | "specTarget" | "userMessageCap" | "teamNotes" | "autoApprove" | "notify" | "worktreeCopy" | "worktreeSetup" | "workTimeZone" | "autoFreshAt" | "autoFreshTokens" | "codexContextCap">
    >,
  ): Promise<Group>;
  archiveGroup(groupId: string): Promise<void>;
  /** 清理用完的 worktree：没人用了的、或已经合并干净且成员闲着的（分支都留着）；有没提交改动的一律不动 */
  cleanupWorktrees(groupId: string): Promise<WorktreeCleanup>;
  /** 选择项目目录（弹系统对话框），取消时返回 null */
  pickDirectory(): Promise<string | null>;
  /** 建群向导选完目录后调用：是不是 git 仓库、有没有文件 */
  inspectDirectory(dir: string): Promise<DirectoryInfo>;

  // 聊天
  sendMessage(groupId: string, topicId: string, text: string, attachments?: AttachmentUpload[]): Promise<GroupEvent>;
  /** 用系统默认程序打开附件（reveal 为 true 时在文件夹里显示）；只认数据目录里的附件 */
  openAttachment(path: string, reveal?: boolean): Promise<void>;
  /** 截取应用窗口（只截这个窗口，不截桌面），返回一张 PNG，由你决定要不要作为附件发出去 */
  captureWindow(): Promise<AttachmentUpload>;
  /** 在预览窗口里打开一个网页（本机 dev server 之类），已经开着就换地址 */
  openPreview(url: string): Promise<void>;
  /** 截一张网页：预览窗口开着这个地址就截它（保留你点过的状态），否则在后台打开再截 */
  capturePage(url: string): Promise<AttachmentUpload>;
  /** 等你处理的事：审批、派活提议、待合并的 diff 卡、待采纳的讨论结论（新的在前） */
  listInbox(groupId: string): Promise<InboxItem[]>;
  /** 「成果」栏：这个群已经落地的东西，新的在前 */
  listMilestones(groupId: string): Promise<Milestone[]>;
  // 文件区（只读：项目目录、成员工作区、群附件）
  listGroupFiles(groupId: string): Promise<GroupFileItem[]>;
  listProjectDir(groupId: string, relPath: string): Promise<DirEntry[]>;
  previewGroupFile(groupId: string, path: string): Promise<FilePreview>;
  openGroupFile(groupId: string, path: string, reveal?: boolean): Promise<void>;
  /** 群消息里提到的路径解析成真实路径（不存在的是 null）；memberId 是发言的成员，先按它的工作目录找 */
  resolveMentionedPaths(groupId: string, memberId: string | null, paths: string[]): Promise<(string | null)[]>;
  createTopic(groupId: string, name: string, memberIds: string[] | null): Promise<Topic>;
  /** 把成员拉进一个只有部分成员的话题：它们下次在这个话题被叫醒时会先看到之前的记录 */
  addTopicMembers(topicId: string, memberIds: string[]): Promise<Topic>;
  /** 和一个成员私聊：找到只有它的话题，没有就建一个「和 名字」 */
  privateTopic(memberId: string): Promise<Topic>;

  // 成员
  addMember(groupId: string, draft: MemberDraft): Promise<Member>;
  /**
   * 改成员配置。改角色时如果新角色的建议权限比现在高，需要 confirmEscalation=true 才会生效（角色和提权一起），
   * 否则什么都不改，返回原样的成员和 needsConfirm=true；界面问过你之后带 confirmEscalation 再调一次。
   */
  updateMember(
    memberId: string,
    patch: Partial<Pick<Member, "name" | "model" | "effort" | "roleIds" | "roleExtra" | "permissionTier" | "inheritPersonalSetup" | "scopeGlobs" | "contextLimit">>,
    opts?: { confirmEscalation?: boolean; applyNow?: boolean },
  ): Promise<{ member: Member; needsConfirm: boolean }>;
  removeMember(memberId: string): Promise<void>;
  interruptMember(memberId: string): Promise<void>;
  /** 跳数用完没叫醒的提示上点「现在叫醒」 */
  wakeNow(groupId: string, noticeId: number): Promise<void>;
  /** 暂停 / 继续：暂停时排队的唤醒留着，不开新的一轮（正在跑的这一轮不受影响） */
  pauseMember(memberId: string, paused: boolean): Promise<void>;
  /** 取消一条排队中的唤醒 */
  cancelQueued(memberId: string, seq: number): Promise<void>;
  /**
   * 交接：把一个成员手上的任务交给另一个成员，带上交接说明和它最近的发言；
   * 都写代码时，下一位开跑前把上一位分支上的改动合进它的分支。askFrom：先叫上一位自己写交接说明。
   */
  handOff(input: HandOffInput): Promise<void>;

  // 手机远程审批（局域网）
  getRemoteStatus(): Promise<RemoteStatus>;
  /** 开：换新链接，hours 小时后自动关（默认 8）；关：链接立刻失效 */
  setRemoteEnabled(enabled: boolean, hours?: number): Promise<RemoteStatus>;
  /** 换链接：旧链接立刻失效 */
  rotateRemoteLink(): Promise<RemoteStatus>;
  /** 开新会话：丢掉之前的对话（上下文清空），下次叫醒时靠群聊记录接上。正在跑时先打断 */
  resetMemberSession(memberId: string): Promise<void>;
  /**
   * 插话：成员正在这个话题里干活时，把这句话塞进它正在跑的这一轮（Claude、Codex 支持）。
   * 没在干活、在别的话题干活、或接入方式不支持时，按普通 @ 排队。消息都会发到群里。
   */
  steerMember(memberId: string, topicId: string, text: string): Promise<GroupEvent>;
  /** 给你发过的一条消息追加补充：还在干的成员直接塞进它这一轮，处理完或还在排队的重新叫醒（排队的会和原来那次合并） */
  appendToMessage(eventId: number, text: string, attachments?: AttachmentUpload[], to?: string[]): Promise<GroupEvent>;
  /** 回成员 @你 的那条：在原话题里替你发一句并 @ 回它（text 是选的选项或你写的话） */
  answerUser(eventId: number, text: string): Promise<GroupEvent>;
  /** 「等你处理」里的 @你 和通知：点知道了（eventIds 为空时把这个群的都标成已读） */
  ackInbox(groupId: string, eventIds?: number[]): Promise<void>;
  /** 撤回你发的一条消息：排队等它的成员不再跑，正在按它干活的成员收到「别再按它做」 */
  recallMessage(eventId: number): Promise<GroupEvent>;
  /** 预览拼好的角色卡 */
  previewRoleCard(roleIds: string[], roleExtra: string, memberName: string): Promise<string>;

  // 护栏与审批
  emergencyStop(groupId: string): Promise<void>;
  unfreeze(groupId: string): Promise<void>;
  decideApproval(eventId: number, decision: "allow" | "deny"): Promise<void>;

  // 任务与产物
  createTask(groupId: string, input: { topicId: string; title: string; ownerId: string | null; acceptance: string; scopeGlobs: string[]; dependsOn?: string[]; reviewerId?: string }): Promise<Task>;
  /** reviewerId：换验收人；null 表示不再指定（之后由你直接验收） */
  updateTask(taskId: string, patch: Partial<Pick<Task, "title" | "ownerId" | "status" | "acceptance" | "scopeGlobs" | "dependsOn">> & { reviewerId?: string | null }): Promise<Task>;
  /** confirm 模式下确认或撤回主持人提议的任务 */
  confirmTask(taskId: string, accept: boolean): Promise<void>;
  /** 取消一个没做完的任务：负责人在做的话会收到通知停下 */
  cancelTask(taskId: string, reason?: string): Promise<void>;
  /** 取消成员用 schedule_wake 约好的回来时间 */
  cancelScheduledWake(memberId: string): Promise<void>;
  /** 合并 diff 卡（只有你点才会合并） */
  mergeArtifact(eventId: number): Promise<GroupEvent>;
  /** 撤回一次合并：加一个反向提交（git revert），不改写历史 */
  undoMerge(eventId: number): Promise<GroupEvent>;
  /** 撤回之后再合并回来（反做那个反向提交） */
  redoMerge(eventId: number): Promise<GroupEvent>;
  /** 重新试合并 */
  recheckArtifact(eventId: number): Promise<GroupEvent>;
  /** 审查用的完整 diff：卡上的被截断、又还没合并时，从成员分支重新取（最多 2 MB）；否则就是卡上的 */
  fullArtifactDiff(eventId: number): Promise<{ diff: string; truncated: boolean }>;

  // 讨论模式
  /** 发起讨论：新开一个讨论话题，在 parentTopicId 里放一张讨论卡；轮数 1–10 */
  startDiscussion(
    groupId: string,
    input: { parentTopicId: string; question: string; memberIds: string[]; maxRounds: number; order: "round" | "free"; earlyStop?: boolean },
  ): Promise<Discussion>;
  /** 叫停：打断正在说的成员，不再进行后面的轮次 */
  stopDiscussion(discussionId: string): Promise<void>;
  /** 采纳结论：追加到 SPEC.md 的「决议」一节 */
  adoptConclusion(discussionId: string): Promise<void>;

  // 接入方式与模型
  listProviders(): Promise<ProviderView[]>;
  refreshModels(providerId?: string): Promise<void>;
  addManualModel(providerId: string, model: { id: string; label?: string }): Promise<void>;
  removeManualModel(providerId: string, modelId: string): Promise<void>;
  /** 这家同时最多跑几个成员：1–3 */
  setProviderConcurrency(providerId: string, n: number): Promise<void>;

  // 导入的 API 接入（应用自己调厂商 API，不经过本机 CLI）
  /** 识别：只查免费的模型列表（GET /models），按响应形状判断格式 */
  detectApiProvider(input: ApiDetectInput): Promise<ApiDetectResult>;
  /** 测试连接：发一条极短的真实请求（会消耗少量额度），顺便看支不支持工具调用 */
  testApiProvider(input: ApiTestInput): Promise<ApiTestResult>;
  /** 新建（不带 id）或编辑；编辑时 apiKey 不填表示沿用 */
  saveApiProvider(input: ApiProviderInput): Promise<ProviderView>;
  /** 删除。还有成员在用且没带 force 时不删，返回谁在用 */
  deleteApiProvider(providerId: string, force?: boolean): Promise<ApiProviderUsage>;

  // 自定义 ACP 智能体（任何支持 Agent Client Protocol 的命令行工具）
  /** 测试启动：起进程、握手、开个空会话读能力，然后关掉；不发提示、不花额度 */
  testAcpAgent(input: Pick<AcpAgentInput, "name" | "command" | "args">): Promise<AcpTestResult>;
  /** 新建（不带 id）或编辑 */
  saveAcpAgent(input: AcpAgentInput): Promise<ProviderView>;
  /** 删除。还有成员在用且没带 force 时不删，返回谁在用 */
  deleteAcpAgent(providerId: string, force?: boolean): Promise<ApiProviderUsage>;

  // 角色库与名片夹
  listRoles(): Promise<Role[]>;
  saveRole(role: Omit<Role, "builtin" | "id"> & { id?: string }): Promise<Role>;
  deleteRole(roleId: string): Promise<void>;
  listCards(): Promise<Card[]>;
  saveCard(card: Omit<Card, "id"> & { id?: string }): Promise<Card>;
  deleteCard(cardId: string): Promise<void>;
}

export type HubMethod = keyof HubApi;

/** preload 暴露在 window.aiwg 上的对象 */
/** 外观：跟随系统、日间、夜间 */
export type ThemeMode = "system" | "light" | "dark";
export const THEME_MODES: ThemeMode[] = ["system", "light", "dark"];

/** 启动时的更新提示：群匠新版本、本机 Claude Code 太旧 */
export interface MemoryState {
  busy:boolean;percent:number;message:string;engine:string;reuse:boolean;online:boolean;
  chunks:number; searches:number; semantic:number; weak:number; reused:number; fallback:number;
}

export type InstallState =
  | { phase: "idle" }
  | { phase: "downloading"; version: string; percent: number }
  | { phase: "waiting" | "installing" | "error"; version: string; message: string };

export type ReleaseCheck =
  | { status: "newer" | "current" | "ahead"; latest: string; url: string }
  | { status: "error"; reason: "network" | "limit" | "unavailable"; url: string };

export interface UpdateNotice {
  id: string;
  text: string;
  /** 点了用浏览器打开（只放行群匠的 GitHub 发布页） */
  action?: { label: string; url: string };
  /** 让你复制到终端运行的命令 */
  command?: string;
}

export interface AiwgBridge {
  call<M extends HubMethod>(method: M, ...args: Parameters<HubApi[M]>): ReturnType<HubApi[M]>;
  onUpdate(listener: (u: HubUpdate) => void): () => void;
  getTheme(): Promise<ThemeMode>;
  setTheme(mode: ThemeMode): Promise<void>;
  /** 界面语言（主进程记在 ui.json 里，Hub 的群通知跟着它） */
  getLang(): Promise<import("./i18n.js").Lang>;
  setLang(lang: import("./i18n.js").Lang): Promise<void>;
  modelPack(groupId:string, action:"status"|"install"|"test"|"cancel"): Promise<MemoryState>;
  installUpdate(version: string): Promise<void>;
  cancelUpdate(): Promise<void>;
  getInstallState(): Promise<InstallState>;
  onInstallState(listener: (state: InstallState) => void): () => void;
  appVersion(): Promise<string>;
  checkRelease(): Promise<ReleaseCheck>;
  checkUpdates(): Promise<UpdateNotice[]>;
  openReleasePage(url: string): Promise<void>;
  /** 点了系统通知：跳到对应的群和消息 */
  onOpen(listener: (t: OpenTarget) => void): () => void;
}

/** 清理 worktree 的结果 */
export interface WorktreeCleanup {
  removed: { path: string; who: string }[];
  kept: { path: string; who: string; reason: string }[];
}

export const PERMISSION_ORDER: PermissionTier[] = ["readonly", "workspace", "exec"];
// 界面进程按所选语言；主进程加载时总是中文（成员提示里用的就是这一份），Hub 在群里说的话要在用的时候 tr
export const PERMISSION_LABEL: Record<PermissionTier, string> = {
  readonly: tr("只读", "Read-only"),
  workspace: tr("写工作区", "Workspace write"),
  exec: tr("写工作区 + 命令审批", "Workspace write + approved commands"),
};
export const DISPATCH_LABEL: Record<DispatchMode, string> = {
  manual: tr("我亲手派", "I assign"),
  confirm: tr("主持人提议，我确认", "Host proposes, I confirm"),
  auto: tr("主持人直接派", "Host assigns"),
};
