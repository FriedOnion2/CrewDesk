import { TeamGraphs } from "./graph.js";
import { graphText, type GraphAction } from "../shared/graph.js";
import { applies } from "../shared/skills.js";
import { TeamResearch } from "./research.js";
import { researchText } from "../shared/research.js";
import { verifyToolSkill, readSkill, scanSkills, validateSkill } from "./skills.js";
import type { SkillRule } from "../shared/skills.js";
import {requestPlan} from "./compute-plan.js";
import {Background} from "./background.js";
import type {BackgroundInput, BackgroundJob} from "../shared/types.js";
import { NOTE_KINDS, PRIORITIES, coreRules, planRoute } from "../shared/team.js";
// Hub：群、成员、事件流的总管。界面只跟它说话（HubApi），成员经群聊 MCP 跟它说话（GroupBackend）。
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { groupRules } from "../core/base-session.js";
import type { PermissionTier, ProviderAdapter } from "../core/types.js";
import { tr } from "../shared/i18n.js";
import { BUILTIN_ROLES, composeRoleCard, sameRoleIds, suggestedTierOf, withRoleIds } from "../shared/roles.js";
import {
  PERMISSION_LABEL,
  PERMISSION_ORDER,
  PORT_BLOCK,
  MAX_HOST_COLLECT_WAKES,
  MAX_SCHEDULE_WAKE_MIN,
  MAX_SELF_WAKES,
  specLimits,
  type SpecCompaction,
  DISPATCH_LABEL,
  ATTACHMENT_LIMITS,
  type Attachment,
  type AttachmentUpload,
  RULES_MAX_CHARS,
  type ImportantRules,
  type ApprovalPayload,
  type ArtifactPayload,
  type Card,
  type CreateGroupInput,
  type DeliveryState,
  type DirectoryInfo,
  type DirEntry,
  type FilePreview,
  type GroupFileItem,
  type HandOffInput,
  type RemoteStatus,
  type InboxItem,
  type Milestone,
  type Discussion,
  type DiscussionPayload,
  type EventPayload,
  type Group,
  type GroupEvent,
  type GroupSnapshot,
  type TaskUsageRow,
  type TurnLog,
  type UsageBucket,
  type UsageReport,
  type HubApi,
  type HubUpdate,
  type Member,
  type MemberDraft,
  type MessagePayload,
  type SystemPayload,
  type TaskUpdatePayload,
  type ProviderView,
  type Role,
  type Task,
  type Topic,
  type StreamView,
  type WorktreeCleanup,
  type DispatchMode,
} from "../shared/types.js";
import { approvalSummary } from "./approval-summary.js";
import { RemoteServer, type RemoteBackend, type RemoteItem } from "./remote.js";
import { gzipSync, gunzipSync } from "node:zlib";
import { checkSpecCompaction, specPreview } from "../shared/spec.js";
import { digestLine, FULL_EVENT_CHARS } from "./context.js";
import { listDir, previewFile, resolveAllowed, resolveMentioned } from "./files.js";
import { recordUse, startUsage } from "./guidance.js";
import { GROUP_TOOLS, GroupMcpServer, type ArtifactArgs, type CreateTaskArgs, type GroupBackend, type Identity } from "./group-mcp.js";
import { ModelRegistry, ModelWatcher } from "./models.js";
import { decideWakes, inScope, type BodyMentions, mentionTargets, parseMentions, scopesOverlap, WriteCoordinator } from "./router.js";
import { HANDOFF_MAX_CHARS, branchFor, MemberRunner, portEnv, triggersOf, readSpec, specVersion, type RunnerHost, type WakeRequest } from "./runner.js";
import { Store } from "./store.js";
import { markerParts, markerReady } from "./marker.js";
import {checkFiles,checkParents,declarations,lookupAssets} from "./assets.js";
import { collectHistory } from "./context-batch.js";
import { localEmbedder, searchTaskMemory, ollamaIdentity } from "./memory-search.js";
import { taskMemory } from "./task-memory.js";
import {Workflows,compileWorkflow} from "./workflow.js";
import {dayWindow,overlap,recordData} from "./stewardship.js";
import {TableEngine,tableCSV,tablePlan,type Plan} from "./table.js";
import {inspectProject,auditSummary,auditIntent,findings,recommendation} from "./inspect.js";
import type {Findings,Advice} from "../main/local-triage.js";
import { directLookup, taskStatus, rankFields } from "./automatic.js";
import { fieldBatch, localSpec } from "./plan.js";
import { searchSharedSpec } from "./loop.js";
import { ccRoute, personalConfigFiles } from "./personal-config.js";
import { matchesTerms, searchIdOf, searchTerms } from "../shared/search.js";
import { collectMilestones } from "../shared/milestones.js";
import { ApiProviderStore, type SecretBox } from "./api-providers.js";
import { ApiAdapter, detectFormats, sdkBaseUrl, testConnection } from "../adapters/api/index.js";
import { AcpAdapter, probeAcpAgent } from "../adapters/acp.js";
import { clock, validTimeZone, zoneLabel } from "../shared/time.js";
import { ACP_PROVIDER_PREFIX, isAcpProviderId, type AcpAgentConfig, type AcpAgentInput, type AcpTestResult } from "../shared/acp-agents.js";
import {
  API_DEFAULTS,
  API_PROVIDER_PREFIX,
  cleanBaseUrl,
  isApiProviderId,
  sameApiRoot,
  keyHint,
  type ApiDetectInput,
  type ApiDetectResult,
  type ApiProviderConfig,
  type ApiProviderInput,
  type ApiProviderMeta,
  type ApiProviderUsage,
  type ApiTestInput,
  type ApiTestResult,
} from "../shared/api-providers.js";
import {
  branchDiff,
  gitRaw,
  mergeIntoWorktree,
  commitFile,
  hasGit,
  inspectDirectory,
  listProjectWorktrees,
  mergeBranch,
  mergeCheck,
  prepareProject,
  removeWorktree,
  revertCommit,
  setupWorktree,
  workspaceRoot,
  worktreeBusyReason,
} from "./workspace.js";

export interface HubOptions {
  prioritize?:(facts:Findings)=>Promise<Advice|undefined>;
  bge?: ReturnType<typeof import("./bge-worker.js").bundledBge>;
  dbPath: string;
  adapters: ProviderAdapter[];
  /** 手动模型表的位置，默认 ~/.ai-workgroup/models.json */
  modelsFile?: string;
  pickDirectory?: () => Promise<string | null>;
  confirmResearch?:(details:string)=>Promise<boolean>;
  researchTransport?:typeof import("./research.js").runReach;
  confirmBackground?:(details:string)=>Promise<boolean>;
  confirmRules?: (group: string, before: string, after: string) => Promise<boolean>;
  pickPanels?:()=>Promise<string[]>;
  saveFigure?:(f:import("../shared/figure.js").FigureExport,verify:()=>Promise<void>)=>Promise<boolean>;
  exportRules?: (text: string) => Promise<boolean>;
  /** 用系统程序打开文件，或在文件夹里显示（Electron 的 shell）；不给就不能从界面打开附件 */
  openPath?: (path: string, reveal: boolean) => Promise<void>;
  /** 截取应用窗口的画面（PNG）；不给就不能截图 */
  captureWindow?: () => Promise<Uint8Array>;
  /** 在预览窗口里打开网页；不给就没有预览 */
  openPreview?: (url: string) => Promise<void>;
  /** 截一张网页（PNG）：预览窗口开着这个地址就截它，否则在后台打开再截；不给就不能截网页 */
  capturePage?: (url: string) => Promise<Uint8Array>;
  /** 定时刷新模型列表（默认开；单测关掉） */
  watchModels?: boolean;
  /** 每个接入方式同时跑几个成员（同一账号额度共享），默认 2 */
  maxConcurrentPerProvider?: number;
  /** 导入的 API Key 的加解密器（Electron safeStorage）；不给就不能导入 API 接入 */
  secrets?: SecretBox;
  /** 单测：API 接入用的 fetch 和重试间隔 */
  apiFetch?: typeof fetch;
  apiRetryBaseMs?: number;
  /** 手机审批监听的地址（默认 0.0.0.0；测试用 127.0.0.1） */
  remoteHost?: string;
  /** 测试用：ACP「测试启动」的超时 */
  acpProbeTimeoutMs?: number;
  /** 测试用：继承模式下成员会读哪些本机配置文件（默认按接入方式找 ~/.codex、~/.claude） */
  personalConfigFiles?: (providerId: string) => string[];
  ccHome?: string;
  /** 测试用：跳数用完的 @ 等多久补叫（默认 DEFER_QUIET_MS） */
  deferQuietMs?: number;
  /** 测试用：一轮时限里的「一分钟」有多长（默认 60 秒） */
  turnMinuteMs?: number;
}

/** 等你批准最多不计时多久（分钟）：超过就算这一轮超时 */
const APPROVAL_WAIT_MAX_MIN = 120;

/** 简单的计数信号量：先到先得 */
class Slots {
  private used = 0;
  private waiters: (() => void)[] = [];
  /** limit 每次现取：你在界面上调大后，排队的成员马上能开跑 */
  constructor(private readonly limit: () => number) {}
  acquire(): Promise<() => void> {
    return new Promise((resolve) => {
      const grant = () => {
        this.used++;
        let released = false;
        resolve(() => {
          if (released) return;
          released = true;
          this.used--;
          this.poke();
        });
      };
      this.waiters.push(grant);
      this.poke();
    });
  }
  /** 名额有空就放排队的进来 */
  poke(): void {
    while (this.waiters.length && this.used < this.limit()) this.waiters.shift()!();
  }
}

const MIN_CONCURRENT = 1;
const MAX_CONCURRENT = 3;
/** 每条消息链里，成员完成或卡住任务最多叫醒主持人几次 */
const MAX_HOST_TASK_WAKES = 3;

/** 主持人 @ 了成员后最多等多久就把已有的回复交给它（有人一直没回时） */
const COLLECT_MAX_WAIT_MS = 30 * 60_000;
/** 跳数用完的 @ 等链上安静多久再补叫 */
export const DEFER_QUIET_MS = 90_000;
/** 「等你处理」里成员 @ 你的留几天、通知留几小时 */
const INBOX_MENTION_DAYS = 7;
const INBOX_NOTICE_HOURS = 24;

/** 成员的话里 @ 了你：mentions 里写了「用户」，或正文里有「@用户」（代码里的不算） */
export function mentionsUser(text: string, explicit: string[] = []): boolean {
  if (explicit.some((m) => /^@?(用户|你|user|me)$/i.test(m.trim()))) return true;
  const plain = text.replace(/```[\s\S]*?```/g, " ").replace(/`[^`\n]*`/g, " ");
  return /(^|[^\w@])@(用户|user)(?![\w])/i.test(plain);
}
/** 多久看一眼各群的 SPEC.md 变没变 */
const SPEC_POLL_MS = 3_000;
/** SPEC 超长时自动派的压缩任务标题（也用来认出之前派过的） */
export const SPEC_COMPACT_TITLE = "压缩 SPEC.md";
const SPEC_REVIEW = "只读评估 SPEC.md 能否缩短。只建议折叠已完成进度或历史记录，列出章节、关键规则和风险。不要修改任何文件。用 update_task 标 done 并写建议，用户在「协作 → 上下文」核对后自行启用折叠。";
/** 压缩后挪出去的原文放这里（项目根目录） */
export const SPEC_ARCHIVE = "SPEC-归档.md";
const fmtN = (n: number) => `${n.toLocaleString("en-US")} 字`;
/** 英文界面上的字数 */
const fmtNEn = (n: number) => `${n.toLocaleString("en-US")} chars`;
// DISPATCH_LABEL / PERMISSION_LABEL 在主进程加载时就定成了中文；Hub 在群里说的话要按当前语言，英文版放这里，用的时候 tr
const DISPATCH_EN: Record<DispatchMode, string> = { manual: "I assign", confirm: "Host proposes, I confirm", auto: "Host assigns" };
const PERMISSION_EN: Record<PermissionTier, string> = { readonly: "Read-only", workspace: "Workspace write", exec: "Workspace write + approved commands" };
/** 内置角色的英文名（库里存的是中文名） */
const ROLE_EN: Record<string, string> = {
  host: "Host", architect: "Architect", implementer: "Implementer", reviewer: "Reviewer", tester: "Tester",
  researcher: "Researcher", "ui-qa": "UI QA", writer: "Writer", "devils-advocate": "Devil's advocate", advisor: "Advisor",
};
function specCompactAcceptance(size: number, target: number): string {
  return `SPEC.md 现在 ${fmtN(size)}，压到 ${fmtN(target)}左右（压不到也行，尽量短）。` +
    "保留：目标、仍然有效的决议和约定（带来源 #编号）、用户确认过的事、分工与在办、关键路径和验收标准。已完成的进度、过时内容和大段细节挪出去。" +
    "做法：先调用 read_spec 读全文拿到 version，再调用 compact_spec 一次提交 version、新的 SPEC 全文（spec）和挪出去的原文（archive）。" +
    "不要用改文件的工具或命令行直接改 SPEC.md。Hub 会检查：原文每一行都要在新 SPEC 或 archive 里找得到（可以改写，但原句要进 archive）；" +
    "含「必须、禁止、不要、验收、约定、规则」一类字眼的行和 ★ 标题要留在新 SPEC 里，确实已失效要挪走时在 reason 里说明。检查不过会告诉你缺了哪些行，改好再交。" +
    "提交成功后任务自动标完成，不用再调用 update_task。";
}
/** 上一个压缩任务建了不到这么久，就不再派新的（压完还超长也不会连着派） */
const SPEC_COMPACT_COOLDOWN_MS = 24 * 3600_000;

interface DeferredWake {
  groupId: string;
  memberId: string;
  topicId: string;
  rootId: number;
  eventIds: number[];
  authors: string[];
  timer: NodeJS.Timeout;
  /** 群里那条「先不叫醒」的提示：补叫了就把上面的「现在叫醒」按钮收掉 */
  noticeIds: number[];
}

/** read_history 一页最多返回多少字（至少返回一条） */
const HISTORY_PAGE_CHARS = 60_000;

interface ReplyCollect {
  hostId: string;
  groupId: string;
  topicId: string;
  /** 主持人那条 @ 人的消息 */
  askId: number;
  rootId: number;
  hops: number;
  /** 被叫醒、要等它回的成员 */
  waiting: string[];
  /** 这些成员之后在群里发的消息 */
  replies: number[];
  /** 被等的成员在这期间把任务标成完成：不单独叫主持人，和回复一起交回 */
  taskNotes: string[];
  timer: NodeJS.Timeout;
}

/** 存在设置里的定时回来（重启后接着算） */
interface ScheduledWake {
  deferred?:boolean;
  untilFile?: string;
  memberId: string;
  topicId: string;
  at: number;
  note: string;
  setAt: number;
}

const SNAPSHOT_EVENTS_PER_TOPIC = 200;
const MAX_DIFF_CHARS = 200_000;
/** 交接时带上上一位最近几条发言 */
const HANDOFF_RECENT = 5;
/** 「审查改动」里一次取的完整 diff 上限 */
const FULL_DIFF_CHARS = 2_000_000;
/** 审批卡出来多久还没人批才发通知（自动通过的转眼就批了，不用叫你） */
const APPROVAL_NOTIFY_DELAY_MS = 1500;
/** 写代码成员的端口段从这里开始，每人 PORT_BLOCK 个 */
const PORT_START = 20000;
/** 新 worktree 默认从项目目录复制的文件 */
const DEFAULT_WORKTREE_COPY = [".env", ".env.*"];

export class Hub implements HubApi, RunnerHost {
  readonly store: Store;
  private readonly recalls = new Map<string,{ searches:number; semantic:number; weak:number; reused:number; fallback:number }>();
  memoryStats(groupId:string){
    const rows=this.store.db.prepare("SELECT count(*) n FROM memory_vectors WHERE group_id=?").get(groupId);
    return {chunks:Number(rows?.n??0),...(this.recalls.get(groupId)??{searches:0,semantic:0,weak:0,reused:0,fallback:0})};
  }
  private readonly mcp: GroupMcpServer;
  private readonly remote: RemoteServer;
  private readonly adapters = new Map<string, ProviderAdapter>();
  private readonly registry: ModelRegistry;
  private readonly watcher: ModelWatcher;
  private readonly providerViews = new Map<string, ProviderView>();
  private readonly runners = new Map<string, MemberRunner>();
  private readonly listeners = new Set<(u: HubUpdate) => void>();
  private readonly cliApprovals = new Map<number, { runner: MemberRunner; requestId: string }>();
  private readonly mcpApprovals = new Map<number, (d: "allow" | "deny") => void>();
  /** 还没批的请求是哪位成员哪一轮发的：批完告诉它接着计时 */
  private readonly approvalTurns = new Map<number, { runner: MemberRunner; token: object | undefined }>();
  /** 每条消息链（rootId）因为任务完成或卡住叫醒过主持人几次 */
  private readonly hostTaskWakes = new Map<number, number>();
  /** 主持人 @ 了成员、正等它们回复的那几条（键是主持人那条消息的 id） */
  private readonly collects = new Map<number, ReplyCollect>();
  /** 每条消息链已经自动把回复交回主持人几次 */
  private readonly hostCollectWakes = new Map<number, number>();
  /** 跳数用完没叫醒的 @：链上安静一会儿后补叫一次（键是「成员:消息链」） */
  private readonly deferredWakes = new Map<string, DeferredWake>();
  /** 已经补叫过的「成员:消息链」：同一条链同一个人只补一次，防止 AI 之间来回客套刷屏 */
  private readonly deferredDone = new Set<string>();
  /** schedule_wake 约好的定时器（每位成员最多一个） */
  private readonly wakeTimers = new Map<string, NodeJS.Timeout>();
  /** 你没发话以来，每位成员自己约了几次回来 */
  private readonly selfWakes = new Map<string, number>();
  /** 正在请主持人判断「有没有共识」的讨论 */
  private readonly consensusChecks = new Set<string>();
  /** 模型观察者看的接入方式：导入、删除 API 接入时就地增删 */
  private readonly watched: ProviderAdapter[] = [];
  private readonly apiStore: ApiProviderStore;

  private readonly research:TeamResearch;
  private readonly graphs:TeamGraphs;
  private readonly background:Background;
  constructor(private readonly opts: HubOptions) {
    this.store = new Store(opts.dbPath);
    this.research=new TeamResearch(this.store,opts.researchTransport);
    this.graphs=new TeamGraphs(join(dirname(resolve(opts.dbPath)),"team-graphs"));
    this.background=new Background(this.store,join(dirname(resolve(opts.dbPath)),"jobs"),
      j=>this.system(j.groupId,j.topicId,"[后台] "+j.title+" · "+j.status+(j.code!=null?" · exit "+j.code:""),["failed","timeout","unknown"].includes(j.status)?"warn":"info"),
      (jobs,done)=>this.backgroundWake(jobs,done));
    // 成员经群聊 MCP 调用的工具：和界面的同名方法（updateTask/createTask）含义不同，单独包一层
    const backend: GroupBackend = {
      research:async(who,input)=>{
        const runner=this.runnerOf(who),turn=runner.turn;
        if(!turn)throw Error("当前没有活动任务");
        const {groupId,id}=runner.member,topicId=turn.req.topicId;
        const rule=this.group(groupId).skillRules?.find(r=>r.name==="agent-reach");
        if(!rule)throw Error("请先给成员分配 Agent-Reach");
        const allowed=async()=>{
          await verifyToolSkill(rule,"agent-reach");
          if(this.closed||runner.turn!==turn)return false;
          const group=this.group(groupId),topic=this.topic(topicId),m=this.store.getMember(id);
          return !!(group.status==="active"&&!group.frozen&&m&&!m.removed&&m.groupId===groupId&&
            topic?.groupId===groupId&&(!topic.memberIds||topic.memberIds.includes(id))&&
            group.skillRules?.some(s=>s.id===rule.id&&s.name===rule.name&&s.hash===rule.hash&&applies(s,m)));
        };
        const result=await this.research.read(groupId,topicId,input,allowed,async detail=>{
          const context=[this.group(groupId).name,this.topic(topicId)?.name,runner.member.name]
            .map(x=>String(x).replace(/[\r\n]/g," ").slice(0,48)).join(" / ");
          return await this.opts.confirmResearch?.(detail+"\n\n"+context)??false;
        });
        if(!await allowed())throw Error("调研权限已变化");
        return researchText(result);
      },
      graph:async(who,query)=>{
        const runner=this.runnerOf(who), turn=runner.turn, root=runner.runtime.cwd;
        const {groupId,id}=runner.member;
        const group=this.group(groupId);
        const rule=group.skillRules?.find(s=>s.name==="graphify");
        const valid=()=>{
          if(this.closed||!rule||!turn||runner.turn!==turn||!root||root!==runner.runtime.cwd)return false;
          const g=this.group(groupId), m=this.store.getMember(id), t=this.topic(turn.req.topicId);
          return !!(g.graphEnabled&&g.status==="active"&&!g.frozen&&g.rootDir===group.rootDir&&
            m&&!m.removed&&m.groupId===groupId&&t?.groupId===groupId&&(!t.memberIds||t.memberIds.includes(id))&&
            g.skillRules?.some(s=>s.id===rule.id&&s.hash===rule.hash&&s.name==="graphify"&&applies(s,m)));
        };
        if(!rule||!root||!valid())throw Error("本群未启用图谱或当前成员未获分配");
        await verifyToolSkill(rule,"graphify");
        const result=await this.graphs.run(groupId,root,query,valid);
        await verifyToolSkill(rule,"graphify");
        if(!valid())throw Error("图谱授权已变化");
        return graphText(result);
      },
      readSkill: (who,name,page) => readSkill(()=>{
        const runner=this.runnerOf(who);
        if (!runner.turn) throw Error("当前没有活动任务");
        const member=this.member(who.memberId);
        return {member,rules:this.group(member.groupId).skillRules};
      },name,page),
      readScope:who=>{
        const turn=this.runnerOf(who).turn;
        if(!turn)return undefined;
        const {revision}=this.store.db.prepare("SELECT total_changes() AS revision").get() as {revision:number};
        return {turn,revision};
      },
      onFeature: (who,name,ok) => {
        const groupId=this.runnerOf(who).member.groupId;
        const features=recordUse(this.store,groupId,name,ok);
        this.emit({type:"features",groupId,features});
      },
      postMessage: (who, text, mentions, options, replyTo, cc, topic) => this.memberPost(who, text, mentions, options, replyTo, cc, topic),
      shareArtifact: (who, args) => this.memberShareArtifact(who, args),
      updateTask: (who, args) => this.memberUpdateTask(who, args),
      requestApproval: (who, args) => this.memberRequestApproval(who, args),
      readSpec: async (who, offset, version, query, checkOnly, fields) => {
        const group = this.group(this.runnerOf(who).member.groupId);
        const source = readSpec(group.rootDir);
        const hash = specVersion(source);
        if (fields) {
          const rows=fieldBatch(source,hash,fields);
          if(!rows) throw Error("未找到唯一的单行字段，请用 query 核对完整上下文");
          return {version:hash,rows};
        }
        if (checkOnly) return { version: hash, length: source.length };
        if (offset && version !== hash) throw new Error("SPEC 已变化或缺少版本，请从头读取");
        if (query !== undefined) return { version: hash, ...searchSharedSpec(source, hash, query, offset) };
        let end = offset + FULL_EVENT_CHARS;
        if (end < source.length && /[\uD800-\uDBFF]/.test(source[end - 1]!)) end--;
        return { version: hash, text: source.slice(offset, end), nextOffset: end < source.length ? end : null };
      },
      compactSpec: (who, args) => this.memberCompactSpec(who, args),
      table:async(who,query)=>{
        const r=this.runnerOf(who),turn=r.turn,topicId=turn?.req.topicId,root=r.runtime.cwd;
        const {groupId,id}=r.member;
        const valid=()=>{
          const t=topicId?this.topic(topicId):undefined;
          return !!turn&&r.turn===turn&&!!root&&root===r.runtime.cwd&&t?.groupId===groupId&&(!t.memberIds||t.memberIds.includes(id))&&this.store.getMember(id)?.removed===false;
        };
        const plan=tablePlan(query);
        if(!root||!valid()||!plan||plan.exportCSV)throw Error("仅支持当前工作区只读统计，请核对语法");
        const result=await this.tables.run(groupId,root,plan);
        if(!valid())throw Error("会话已变化");
        if(JSON.stringify(result).length>8000)throw Error("请先用条件缩小范围");
        const notice=this.observeTable(groupId,topicId!,id,root,plan,result);
        return notice?{...result,notice}:result;
      },
      assets:(who,paths)=>{
        const r=this.runnerOf(who), turn=r.turn, topicId=turn?.req.topicId;
        if(!turn||!topicId)throw Error("当前话题不可用");
        const {groupId,id}=r.member;
        const valid=()=>{
          const t=this.topic(topicId),m=this.store.getMember(id);
          return r.turn===turn&&!!m&&!m.removed&&t?.groupId===groupId&&(!t.memberIds||t.memberIds.includes(id));
        };
        if(!valid())throw Error("话题已切换");
        return lookupAssets(this.store,groupId,topicId,paths,valid);
      },
      historyBatch:(who,queries)=>{
        const r=this.runnerOf(who), turn=r.turn;
        if(!turn)throw Error("当前话题不可用");
        return this.historyBatch(r.member,turn.req.topicId,triggersOf(turn.req),queries,()=>r.turn===turn);
      },
      readHistory: (who, since, limit, includeMeta, offset, task, query) => this.memberReadHistory(who, since, limit, includeMeta, offset, task, query),
      searchHistory: (who, query, opts) => this.memberSearchHistory(who, query, opts),
      createTask: (who, args) => this.memberCreateTask(who, args),
      cancelTask: (who, args) => this.memberCancelTask(who, args),
      capturePage: (who, args) => this.memberCapturePage(who, args),
      scheduleWake: async (who, args) => this.memberScheduleWake(who, args),
      concludeDiscussion: (who, conclusion) => this.memberConcludeDiscussion(who, conclusion),
      handOff: (who, args) => this.memberHandOff(who, args),
      steerMember: (who, args) => this.memberSteer(who, args),
    };
    this.mcp = new GroupMcpServer(backend);
    this.remote = new RemoteServer(this.remoteBackend(), () => this.emit({ type: "remote", status: this.remoteStatus() }));
    for (const a of opts.adapters) {
      this.adapters.set(a.id, a);
      this.watched.push(a);
      this.providerViews.set(a.id, { id: a.id, label: a.label, models: [], loaded: false, maxConcurrent: this.concurrency(a.id) });
    }
    this.apiStore = new ApiProviderStore(this.store, join(this.dataDir(), "api-keys.json"), opts.secrets);
    for (const c of this.apiStore.list()) this.registerApiAdapter(c);
    for (const c of this.acpConfigs()) this.registerAcpAdapter(c);
    this.registry = new ModelRegistry(opts.modelsFile);
    this.watcher = new ModelWatcher(this.watched, this.registry, (c) => {
      const v = this.providerViews.get(c.providerId);
      if (!v) return;
      v.models = c.models;
      v.discoveryError = c.discoveryError;
      v.loaded = true;
      this.emit({ type: "providers", providers: [...this.providerViews.values()] });
    });
  }

  async start(): Promise<void> {
    await this.mcp.listen();
    await this.registry.load();
    for (const g of this.store.listGroups()) {
      if (g.status !== "active") continue;
      startUsage(this.store,g.id);
      // 只迁移旧系统生成的完整模板，避免仍在任务列表的旧写入指令进入下一轮。
      for (const task of this.store.listTasks(g.id)) {
        if (!task.systemKind && !task.cancelled && task.status !== "done" && task.title === SPEC_COMPACT_TITLE &&
          task.assignedBy === null && task.scopeGlobs?.join(",") === "SPEC.md,SPEC-归档.md" &&
          task.acceptance?.startsWith("SPEC.md 现在 ") && task.acceptance.endsWith("做完用 update_task 标 done，note 写压缩前后的字数。") &&
          task.acceptance.includes("直接用改文件的工具（Write、Edit 一类）")) {
          const auto = (g.specCompact ?? "auto") === "auto";
          this.store.saveTask({ ...task, systemKind: auto ? "spec-compact" : "spec-review", scopeGlobs: [],
            acceptance: auto ? specCompactAcceptance(readSpec(g.rootDir).length, specLimits(g).target) : SPEC_REVIEW, proposed: g.dispatchMode !== "auto" });
        }
      }
      // 软件重启时急停状态保留，你解除之前不会自动跑
      for (const m of this.store.listMembers(g.id)) if (!m.removed) this.attachRunner(m);
      // 上次关软件时还没讨论完的：轮次是在内存里推进的，接不上了，标为已叫停
      for (const d of this.store.listDiscussions(g.id)) {
        if (d.status !== "running" && d.status !== "concluding") continue;
        this.saveDiscussion({ ...d, status: "stopped" });
        this.system(g.id, d.parentTopicId, tr(`讨论「${clip(d.question, 40)}」在软件关闭时还没结束，已标为叫停；需要的话可以重新发起`, `Discussion "${clip(d.question, 40)}" hadn't finished when the app closed, so it was marked as stopped. Start it again if you still need it`), "warn");
      }
    }
    // 上次约好的回来时间接着算（过了点的几秒后叫）
    this.background.start();
    for (const w of Object.values(this.loadScheduledWakes())) {
      const r = this.runners.get(w.memberId);
      if (r && this.store.getGroup(r.member.groupId)?.status === "active") this.armScheduledWake(w);
      else this.saveScheduledWake(w.memberId, null);
    }
    // 上次关软件时可能有任务刚做完 / 刚交验收，还没来得及放行下游或叫验收人
    for (const g of this.store.listGroups()) this.resumeTaskFlow(g.id);
    if (this.opts.watchModels !== false) void this.watcher.start().then(() => this.refreshCli(), () => undefined);
    // 成员直接改 SPEC.md（不经过 Hub）：每隔几秒看一眼文件变没变，变了就推给界面
    this.specTimer = setInterval(() => this.checkSpecs(), SPEC_POLL_MS);
    this.specTimer.unref?.();
  }

  /** 各群 SPEC.md 最近一次内容指纹 */
  private specSeen = new Map<string, string>();
  private specTimer: ReturnType<typeof setInterval> | undefined;
  /** 各群 SPEC.md 上次检查长度时的内容指纹（每个版本只看一次） */
  private specSized = new Map<string, string>();
  /** 没人能接压缩任务时已经提醒过的群（本次运行只提醒一次） */
  private specCompactWarned = new Set<string>();
  /** 本次运行已经自动再叫过一次的压缩任务 */
  private specCompactRetried = new Set<string>();

  /** 这一版 SPEC 需不需要（继续）处理超长：超过上限、没关掉、没要求全文、没确认折叠 */
  private specNeedsWork(g: Group, spec: string): boolean {
    const mode = g.specCompact ?? "auto";
    return mode !== "off" && spec.length > specLimits(g).limit && !g.frozen && g.dispatchMode !== "manual" && !g.requireFullSpec && g.foldedSpecVersion !== specVersion(spec);
  }

  /**
   * SPEC 超过上限：auto 派「压缩 SPEC.md」（成员经 compact_spec 提交，Hub 检查后写入），suggest 只派只读评估。
   * 同一时间只有一个；上一个建了不到一天不再派。确认派活的群先等你确认。
   */
  private maybeCompactSpec(g: Group, spec: string): void {
    if (!this.specNeedsWork(g, spec)) return;
    const { limit, target } = specLimits(g);
    const auto = (g.specCompact ?? "auto") === "auto";
    const now = Date.now();
    const prev = this.store.listTasks(g.id).filter((t) => t.systemKind === "spec-review" || t.systemKind === "spec-compact");
    const open = prev.find((t) => !t.cancelled && t.status !== "done");
    if (open) {
      // 上次没做完（超时、出错、软件关了）：负责人闲着就再叫它一次
      const r = open.ownerId ? this.runners.get(open.ownerId) : undefined;
      if (r && !open.proposed && (open.status === "todo" || open.status === "doing")) {
        if (r.busy || r.paused) { this.specSized.delete(g.id); return; }
        this.retrySpecCompact(open, tr(`SPEC.md 还是超过 ${fmtN(limit)}`, `SPEC.md is still over ${fmtNEn(limit)}`));
      }
      return;
    }
    if (prev.some((t) => now - t.createdAt < SPEC_COMPACT_COOLDOWN_MS)) return;
    const available = this.store.listMembers(g.id).filter((m) => !m.removed && this.runners.has(m.id) && !this.runners.get(m.id)!.paused);
    // 压缩要懂项目，先找主持人；只读评估先找只读成员
    const owner = auto
      ? available.find((m) => m.id === g.hostMemberId) ?? available.find((m) => m.permissionTier === "readonly") ?? available[0]
      : available.find((m) => m.permissionTier === "readonly") ?? available.find((m) => m.id === g.hostMemberId) ?? available[0];
    const topicId = this.mainTopic(g.id).id;
    const size = fmtN(spec.length);
    if (!owner) {
      this.specSized.delete(g.id);
      if (this.specCompactWarned.has(g.id)) return;
      this.specCompactWarned.add(g.id);
      this.system(g.id, topicId, tr(`SPEC.md 有 ${size}，超过 ${fmtN(limit)}，但群里没有空闲可用的成员${auto ? "压缩" : "评估"}；默认唤醒只提供读取入口，只有显式要求时才自动带上全文`, `SPEC.md is ${fmtNEn(spec.length)}, over the ${fmtNEn(limit)} limit, but no member in the group is free to ${auto ? "compact" : "review"} it. Wakes provide a read path by default and include the full text only when explicitly requested.`), "warn");
      return;
    }
    const task: Task = {
      id: randomUUID(),
      groupId: g.id,
      topicId,
      code: this.nextTaskCode(g.id),
      title: SPEC_COMPACT_TITLE,
      systemKind: auto ? "spec-compact" : "spec-review",
      ownerId: owner.id,
      status: "todo",
      acceptance: auto ? specCompactAcceptance(spec.length, target) : SPEC_REVIEW,
      scopeGlobs: [],
      assignedBy: null,
      proposed: g.dispatchMode === "confirm",
      createdAt: now,
      updatedAt: now,
    };
    this.store.saveTask(task, true);
    this.emit({ type: "task", task });
    if (task.proposed) {
      this.system(g.id, topicId, tr(`SPEC.md 有 ${size}，超过 ${fmtN(limit)}，${task.code}「${SPEC_COMPACT_TITLE}」${auto ? "" : "（只读评估）"}等待你确认`, `SPEC.md is ${fmtNEn(spec.length)}, over the ${fmtNEn(limit)} limit. ${task.code} "${SPEC_COMPACT_TITLE}"${auto ? "" : " (read-only review)"} is waiting for your confirmation`));
      return;
    }
    const ev = this.system(g.id, topicId, tr(`SPEC.md 有 ${size}，超过 ${fmtN(limit)}，已派 ${task.code}「${SPEC_COMPACT_TITLE}」${auto ? "" : "（只读评估）"}给 ${owner.name}`, `SPEC.md is ${fmtNEn(spec.length)}, over the ${fmtNEn(limit)} limit. Assigned ${task.code} "${SPEC_COMPACT_TITLE}"${auto ? "" : " (read-only review)"} to ${owner.name}`));
    this.wakeTaskOwner(task, "SPEC.md 太长，需要压缩或评估；默认按需读取，不会自动注入全文", ev.id, 1);
  }

  /** 自动建的压缩任务再叫负责人一次；每次运行每个任务最多一次。返回叫没叫 */
  private retrySpecCompact(t: Task, why: string): boolean {
    const g = this.group(t.groupId);
    if ((t.systemKind !== "spec-review" && t.systemKind !== "spec-compact") || this.specCompactRetried.has(t.id)) return false;
    if (!this.specNeedsWork(g, readSpec(g.rootDir))) return false;
    const r = t.ownerId ? this.runners.get(t.ownerId) : undefined;
    if (!r || r.paused || r.hasTaskWake(t.id)) return false;
    this.specCompactRetried.add(t.id);
    this.store.queueDispatch(t, r.member.id, false);
    const ev = this.system(t.groupId, t.topicId, tr(`${why}，${t.code}「${t.title}」还没做完，再叫 ${r.member.name} 接着做一次`, `${why}. ${t.code} "${t.title}" isn't finished yet, so ${r.member.name} is being woken to continue once more`));
    this.wakeTaskOwner(t, t.systemKind === "spec-compact"
      ? "上次没压完，接着做：先 read_spec 拿最新 version，再用 compact_spec 一次提交，不要直接改文件"
      : "请按最新 SPEC 继续只读评估，禁止修改文件", ev.id, 1);
    return true;
  }

  /** 成员经 compact_spec 交上来的压缩稿：检查不丢东西后写入 SPEC.md，挪出去的原文追加进归档，旧版存快照可还原 */
  private async memberCompactSpec(who: Identity, args: { version: string; spec: string; archive: string; reason?: string }): Promise<string> {
    const r = this.runnerOf(who);
    const m = r.member;
    const g = this.group(m.groupId);
    const task = this.store.listTasks(g.id).find((t) => t.systemKind === "spec-compact" && t.ownerId === m.id && !t.cancelled && !t.proposed && (t.status === "todo" || t.status === "doing"));
    if (!task) throw new Error("你手上没有「压缩 SPEC.md」任务，不能用 compact_spec");
    if (g.frozen) throw new Error("群已冻结，先别改 SPEC");
    const source = readSpec(g.rootDir);
    const version = specVersion(source);
    if (args.version !== version) throw new Error("SPEC.md 已经变了（或 version 不对），先用 read_spec 重新读全文拿新的 version 再交");
    const next = args.spec.replace(/\r\n/g, "\n");
    const archive = args.archive.replace(/\r\n/g, "\n").trim();
    if (!next.trim()) throw new Error("新的 SPEC 是空的");
    if (next.length >= source.length) throw new Error(`新的 SPEC 有 ${fmtN(next.length)}，没比原来（${fmtN(source.length)}）短`);
    const check = checkSpecCompaction(source, next, archive);
    const list = (lines: string[]) => lines.slice(0, 12).map((l) => `- ${l.slice(0, 160)}`).join("\n") + (lines.length > 12 ? `\n…共 ${lines.length} 行` : "");
    if (check.lost.length) throw new Error(`没写入。下面这些原文在新 SPEC 和 archive 里都找不到（可以改写，但原句要放进 archive）：\n${list(check.lost)}`);
    const reason = args.reason?.trim();
    if (check.rulesMoved.length && !reason) throw new Error(`没写入。下面这些含约束字眼或 ★ 标题的行只放进了 archive，成员以后就看不到了。仍有效的请留在 SPEC 里；确实已失效的，在 reason 里说明再交：\n${list(check.rulesMoved)}`);
    const packed = gzipSync(source);
    if (gunzipSync(packed).toString("utf8") !== source) throw new Error("没法保存原文快照，没写入");
    this.store.setSetting(`spec:${g.id}:${version}`, packed.toString("base64"));
    if (readSpec(g.rootDir) !== source) throw new Error("SPEC.md 刚被别人改了，没写入，请重新 read_spec 再交");
    const archivePath = join(g.rootDir, SPEC_ARCHIVE);
    if (archive) {
      const head = existsSync(archivePath) ? readFileSync(archivePath, "utf8").replace(/\s*$/, "\n\n") : "# SPEC 归档\n\n群匠压缩 SPEC.md 时挪出来的原文，按时间往下排。不会自动发给成员，需要时直接读这个文件。\n\n";
      writeFileSync(archivePath, `${head}## ${new Date().toLocaleString("zh-CN", { hour12: false })} · ${task.code} · 压缩前 ${fmtN(source.length)}\n\n${archive}\n`);
    }
    writeFileSync(join(g.rootDir, "SPEC.md"), next);
    if (g.useGit !== false) {
      if (archive) await commitFile(g.rootDir, SPEC_ARCHIVE, tr(`SPEC 归档：${task.code} 压缩时挪出的原文（群匠）`, `SPEC archive: original text moved out by ${task.code}'s compaction (CrewDesk)`)).catch(() => false);
      await commitFile(g.rootDir, "SPEC.md", tr(`SPEC：${task.code} 压缩 ${source.length} → ${next.length} 字（群匠）`, `SPEC: ${task.code} compacted ${source.length} → ${next.length} chars (CrewDesk)`)).catch(() => false);
    }
    const record: SpecCompaction = {
      at: Date.now(), memberId: m.id, taskCode: task.code, before: version, after: specVersion(next),
      beforeChars: source.length, afterChars: next.length, archivedChars: archive.length,
      ...(check.rulesMoved.length ? { rulesMoved: check.rulesMoved, reason } : {}),
    };
    const latest = { ...this.group(g.id), lastSpecCompaction: record };
    this.store.saveGroup(latest);
    this.emit({ type: "group", group: latest });
    this.specSized.delete(g.id);
    const note = `压缩 ${fmtN(source.length)} → ${fmtN(next.length)}，${fmtN(archive.length)}原文挪进 ${SPEC_ARCHIVE}`;
    try {
      await this.memberUpdateTask(who, { taskId: task.id, status: "done", note });
    } catch {
      // SPEC 已经写进去了，任务状态没跟上也别让成员重交
      const done: Task = { ...task, status: "done", updatedAt: Date.now() };
      this.store.saveTask(done);
      this.emit({ type: "task", task: done });
    }
    const still = next.length > specLimits(g).limit ? `还是超过 ${fmtN(specLimits(g).limit)}，一天后再看。` : "";
    const moved = check.rulesMoved.length ? `其中 ${check.rulesMoved.length} 行含约束的内容按 ${m.name} 的说明挪进了归档（${clip(reason!, 80)}），请核对。` : "";
    const noteEn = `${fmtNEn(source.length)} → ${fmtNEn(next.length)}, ${fmtNEn(archive.length)} of original text moved to ${SPEC_ARCHIVE}`;
    const stillEn = next.length > specLimits(g).limit ? ` It's still over ${fmtNEn(specLimits(g).limit)}; will check again in a day.` : "";
    const movedEn = check.rulesMoved.length ? ` ${check.rulesMoved.length} line(s) with rules were moved to the archive per ${m.name}'s explanation (${clip(reason!, 80)}). Please check them.` : "";
    this.system(g.id, task.topicId, tr(`${m.name} 压缩了 SPEC.md：${note}。${moved}${still}不满意可以在「协作 → 上下文」一键还原。`, `${m.name} compacted SPEC.md: ${noteEn}.${movedEn}${stillEn} Not happy with it? Restore it with one click in Collaboration → Context.`), check.rulesMoved.length ? "warn" : "info");
    return `已写入：${note}。任务 ${task.code} 已标完成，这一轮可以结束了。`;
  }

  turnLimits(g: Group): { turnMs: number; approvalWaitMaxMs: number } {
    const minute = this.opts.turnMinuteMs ?? 60_000;
    return { turnMs: Math.max(1, g.turnTimeoutMin) * minute, approvalWaitMaxMs: APPROVAL_WAIT_MAX_MIN * minute };
  }

  /** 为任务叫醒的一轮超时或出错、任务还没做完：自动建的压缩任务再叫一次，别的任务在群里提醒你 */
  taskTurnAborted(m: Member, taskId: string, why: "timeout" | "error"): void {
    const t = this.store.getTask(taskId);
    if (!t || t.ownerId !== m.id || t.cancelled || t.proposed || (t.status !== "todo" && t.status !== "doing")) return;
    if (this.group(t.groupId).frozen) return;
    const what = why === "timeout" ? "超时被打断" : "出错停了";
    const whatEn = why === "timeout" ? "was interrupted after timing out" : "stopped with an error";
    if ((t.systemKind === "spec-review" || t.systemKind === "spec-compact") && this.retrySpecCompact(t, tr(`${m.name} 这一轮${what}`, `${m.name}'s turn ${whatEn}`))) return;
    this.system(t.groupId, t.topicId, tr(`${t.code}「${t.title}」还没做完（${m.name} 这一轮${what}），任务还标着${t.status === "doing" ? "进行中" : "待办"}。要它接着做，@ 它说一声`, `${t.code} "${t.title}" isn't finished (${m.name}'s turn ${whatEn}); the task is still marked ${t.status === "doing" ? "in progress" : "to do"}. @ it if you want it to continue`), "warn");
  }

  private checkSpecs(): void {
    for (const g of this.store.listGroups()) {
      if (g.status !== "active") continue;
      const spec = readSpec(g.rootDir);
      const sig = specVersion(spec);
      if (this.specSized.get(g.id) !== sig) {
        this.specSized.set(g.id, sig);
        this.maybeCompactSpec(g, spec);
      }
      if (this.specSeen.get(g.id) === sig) continue;
      this.specSeen.set(g.id, sig);
      this.emit({ type: "spec", groupId: g.id, spec });
    }
  }

  /** Check all groups synchronously, immediately before committing an app update. */
  updateBlocker(now = Date.now()): string | undefined {
    if(this.background.active)return tr("等待后台计算或结果通知","Waiting for background jobs");
    if (this.approvalTurns.size || this.cliApprovals.size || this.mcpApprovals.size)
      return tr("等待审批完成", "Waiting for approvals");
    for (const r of this.runners.values()) {
      if (r.busy || r.runtime.queued) return tr("等待所有成员和队列空闲", "Waiting for members and queues");
    }
    if (this.collects.size || this.deferredWakes.size || this.consensusChecks.size)
      return tr("等待协作和补叫完成", "Waiting for collaboration to finish");
    for (const g of this.store.listGroups()) {
      if (g.status !== "active") continue;
      if (this.store.dispatches(g.id).length) return tr("等待任务派发完成", "Waiting for task dispatch");
      if (this.store.listDiscussions(g.id).some(d => d.status === "running" || d.status === "concluding"))
        return tr("等待讨论结束", "Waiting for discussions");
    }
    for (const wake of Object.values(this.loadScheduledWakes())) {
      if (this.wakeTimers.has(wake.memberId) && wake.at <= now + 90_000)
        return tr("等待即将到点的定时任务", "Waiting for an imminent scheduled wake");
    }
    return undefined;
  }

  private closed=false;
  async close(): Promise<void> {
    this.closed=true;
    this.research.close();
    this.graphs.close();
    this.background.close();
    for (const r of this.runners.values()) r.prepareShutdown();
    this.watcher.stop();
    this.opts.bge?.close();
    if (this.specTimer) clearInterval(this.specTimer);
    for (const t of this.wakeTimers.values()) clearTimeout(t);
    this.wakeTimers.clear();
    for (const c of this.collects.values()) clearTimeout(c.timer);
    this.collects.clear();
    for (const d of this.deferredWakes.values()) clearTimeout(d.timer);
    this.deferredWakes.clear();
    await this.remote.stop();
    for (const r of this.runners.values()) await r.dispose({ keepWriterWorktree: true });
    this.runners.clear();
    for (const resolve of this.mcpApprovals.values()) resolve("deny");
    this.approvalTurns.clear();
    await this.mcp.close();
    this.store.close();
  }

  onUpdate(l: (u: HubUpdate) => void): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }

  private emit(u: HubUpdate): void {
    for (const l of this.listeners) {
      try {
        l(u);
      } catch {
        // 界面那边的错误不影响 Hub
      }
    }
  }

  // ======================= RunnerHost =======================

  get mcpUrl(): string {
    return this.mcp.url;
  }

  adapterFor(providerId: string): ProviderAdapter | undefined {
    return this.adapters.get(providerId);
  }

  group(groupId: string): Group {
    const g = this.store.getGroup(groupId);
    if (!g) throw new Error(tr(`群 ${groupId} 不存在`, `Group ${groupId} doesn't exist`));
    return g;
  }

  topic(topicId: string): Topic | undefined {
    return this.store.getTopic(topicId);
  }

  /** 按选的顺序；已经删掉的自定义角色跳过 */
  private rolesByIds(ids: string[]): Role[] {
    const custom = this.store.listCustomRoles();
    return ids.map((id) => BUILTIN_ROLES.find((r) => r.id === id) ?? custom.find((r) => r.id === id)).filter((r): r is Role => !!r);
  }

  private roleNames(ids: string[], blank = "手写角色"): string {
    const names = this.rolesByIds(ids).map((r) => r.name);
    return names.length ? names.join("、") : blank;
  }

  /** 英文界面上的角色名：内置角色换成英文名，自定义角色照旧 */
  private roleNamesEn(ids: string[], blank = "custom role"): string {
    const names = this.rolesByIds(ids).map((r) => (r.builtin && ROLE_EN[r.id]) || r.name);
    return names.length ? names.join(", ") : blank;
  }

  roleCard(m: Member): string {
    return composeRoleCard(this.rolesByIds(m.roleIds), m.roleExtra, m.name);
  }

  nameOf(memberId: string | null): string {
    if (memberId === null) return "用户";
    return this.runners.get(memberId)?.member.name ?? this.store.getMember(memberId)?.name ?? "（已离开的成员）";
  }

  /** 英文界面上的名字：用户写作 you，已离开的成员单独标出 */
  private enName(memberId: string | null): string {
    if (memberId === null) return "you";
    return this.runners.get(memberId)?.member.name ?? this.store.getMember(memberId)?.name ?? "(a member who left)";
  }

  appendEvent(e: Omit<GroupEvent, "id" | "createdAt">): GroupEvent {
    const ev = this.store.appendEvent(e);
    this.emit({ type: "event", event: ev });
    this.maybeNotify(ev);
    return ev;
  }

  // ---------- 系统通知 ----------

  /** 值得叫你回来看的事：发一条 notify 更新，主进程在窗口不在前台时弹系统通知 */
  private notify(ev: Pick<GroupEvent, "id" | "groupId" | "topicId">, title: string, body: string, mention = false): void {
    const g = this.store.getGroup(ev.groupId);
    if (!g || g.notify === false || g.status !== "active") return;
    this.emit({ type: "notify", groupId: g.id, topicId: ev.topicId, eventId: ev.id, title: `${g.name} · ${title}`, body: clip(body, 140), ...(mention ? { mention: true } : {}) });
  }

  private maybeNotify(ev: GroupEvent): void {
    const who = () => this.nameOf(ev.memberId);
    switch (ev.kind) {
      case "approval": {
        const p = ev.payload as ApprovalPayload;
        if (p.decision) return;
        // 开了自动通过的话转眼就批了：等一会儿还没人批才叫你
        setTimeout(() => {
          try {
            const cur = this.store.getEvent(ev.id);
            if (cur && !(cur.payload as ApprovalPayload).decision) this.notify(ev, tr(`${who()} 请求批准`, `${this.enName(ev.memberId)} is asking for approval`), p.safeSummary ?? tr(`${p.action}：${p.detail}`, `${p.action}: ${p.detail}`));
          } catch {
            /* Hub 已经关了 */
          }
        }, APPROVAL_NOTIFY_DELAY_MS).unref();
        return;
      }
      case "artifact": {
        const p = ev.payload as ArtifactPayload;
        if (p.type === "diff" && !p.mergedAt) this.notify(ev, tr(`${who()} 交了改动，等你合并`, `${this.enName(ev.memberId)} submitted changes for you to merge`), p.title);
        return;
      }
      case "task_update": {
        const p = ev.payload as { taskId: string; status: string; note?: string };
        if (!ev.memberId || (p.status !== "done" && p.status !== "blocked")) return;
        const t = this.findTask(ev.groupId, p.taskId);
        this.notify(ev, tr(`${who()} 把 ${p.taskId} 标为${p.status === "done" ? "完成" : "卡住"}`, `${this.enName(ev.memberId)} marked ${p.taskId} as ${p.status === "done" ? "done" : "blocked"}`), p.note ?? t?.title ?? "");
        return;
      }
      case "system": {
        const p = ev.payload as { text: string; level?: string };
        if (p.level === "error") this.notify(ev, tr("出了问题", "Something went wrong"), p.text);
        return;
      }
      default:
        return;
    }
  }

  patchEvent(id: number, payload: EventPayload): GroupEvent {
    const ev = this.store.updateEventPayload(id, payload);
    this.emit({ type: "event_patch", event: ev });
    return ev;
  }

  markDelivery(eventIds: Iterable<number>, memberId: string, state: "working" | "replied" | "done" | "failed" | "cancelled"): void {
    for (const id of eventIds) {
      const ev = this.store.getEvent(id);
      if (!ev || ev.kind !== "message") continue;
      const p = ev.payload as MessagePayload;
      const cur = p.delivery?.[memberId];
      // 只改在跟踪这位成员的消息；已经处理完的不退回去
      if (!cur || cur === "suppressed" || cur === state) continue;
      if ((state === "working" || state === "cancelled") && (cur === "replied" || cur === "done")) continue;
      this.patchEvent(id, { ...p, delivery: { ...p.delivery, [memberId]: state } });
      if (this.collects.has(id)) this.checkCollect(id);
    }
  }

  // ======================= 主持人收回复 =======================

  /** 主持人 @ 了成员：记下来，等它们都回完把回复交回主持人（成员不用再 @ 主持人） */
  private startCollect(group: Group, event: GroupEvent, woken: string[], rootId: number): void {
    if (group.hostCollect === false) return;
    const waiting = woken.filter((id) => id !== group.hostMemberId);
    if (!waiting.length) return;
    const timer = setTimeout(() => this.finishCollect(event.id, true), COLLECT_MAX_WAIT_MS);
    timer.unref?.();
    this.collects.set(event.id, {
      hostId: group.hostMemberId!,
      groupId: group.id,
      topicId: event.topicId,
      askId: event.id,
      rootId,
      hops: event.hops,
      waiting,
      replies: [],
      taskNotes: [],
      timer,
    });
  }

  /** 只归入实际触发本轮的请求，避免同一成员在同话题的并行问题串话。 */
  private noteReply(event: GroupEvent): void {
    for (const id of (event.payload as MessagePayload).replyTo ?? []) {
      const c = this.collects.get(id);
      if (c && c.groupId === event.groupId && c.topicId === event.topicId && event.id > c.askId && c.waiting.includes(event.memberId!)) c.replies.push(event.id);
    }
  }

  /** 被等的成员都处理完了（回了话、做完没说话、出错或被取消）就交回主持人 */
  private checkCollect(askId: number): void {
    const c = this.collects.get(askId);
    if (!c) return;
    const p = this.store.getEvent(askId)?.payload as MessagePayload | undefined;
    const settled = (s: DeliveryState | undefined) => s === "replied" || s === "done" || s === "failed" || s === "cancelled";
    if (c.waiting.every((id) => settled(p?.delivery?.[id]))) this.finishCollect(askId, false);
  }

  private finishCollect(askId: number, timedOut: boolean): void {
    const c = this.collects.get(askId);
    if (!c) return;
    this.collects.delete(askId);
    clearTimeout(c.timer);
    const g = this.store.getGroup(c.groupId);
    if (!g || g.status !== "active" || g.frozen || g.hostCollect === false || g.hostMemberId !== c.hostId) return;
    const host = this.runners.get(c.hostId);
    if (!host) return;
    const unseen = c.replies.filter((id) => !host.hasReceived(id));
    const tasksDone = c.taskNotes.length > 0;
    if (c.replies.length && !unseen.length && !tasksDone) return;
    // 没人回话、主持人在这个话题里后来又被叫醒过（比如你插了话）：它已经看到了，不再多叫一轮
    if (!c.replies.length && !tasksDone && host.sawTopicAfter(c.topicId, askId)) return;
    // 都正常处理完、谁也没回话（多半是「收到」一类知会）：没有新东西要主持人看，不叫它
    const asked = (this.store.getEvent(askId)?.payload as MessagePayload | undefined)?.delivery;
    if (!c.replies.length && !tasksDone && !timedOut && c.waiting.every((id) => asked?.[id] === "done")) return;
    const used = this.hostCollectWakes.get(c.rootId) ?? 0;
    const merging = host.hasQueuedHostNotification(c.topicId, c.rootId);
    if (!merging && used >= MAX_HOST_COLLECT_WAKES) {
      this.system(g.id, c.topicId, tr(`成员回复了主持人 #${askId}，但这条消息链已经自动叫回主持人 ${MAX_HOST_COLLECT_WAKES} 次，先停在这里；你说句话它就接着推进`, `Members replied to the host's #${askId}, but this thread has already woken the host automatically ${MAX_HOST_COLLECT_WAKES} times, so it stops here. Say something and the host will pick it up`));
      return;
    }
    if (!merging) this.hostCollectWakes.set(c.rootId, used + 1);
    const p = this.store.getEvent(askId)?.payload as MessagePayload | undefined;
    const state = (id: string) => p?.delivery?.[id];
    const names = (ids: string[]) => ids.map((id) => this.nameOf(id)).join("、");
    const pending = c.waiting.filter((id) => !["replied", "done", "failed", "cancelled"].includes(state(id) ?? ""));
    const failed = c.waiting.filter((id) => state(id) === "failed" || state(id) === "cancelled");
    const parts = [
      unseen.length ? `你在 #${askId} @ 的 ${names(c.waiting)} 回复了：${unseen.map((id) => `#${id}`).join("、")}` : c.replies.length ? `你在 #${askId} @ 的 ${names(c.waiting)} 都处理完了（回复你已经看过）` : `你在 #${askId} @ 的 ${names(c.waiting)} 都处理完了，没有发言`,
      ...c.taskNotes,
      ...(failed.length ? [`${names(failed)} 那一轮出错或被取消了`] : []),
      ...(timedOut && pending.length ? [`${names(pending)} 过了 ${COLLECT_MAX_WAIT_MS / 60_000} 分钟还没回，先把已有的交给你`] : []),
    ];
    host.wake({
      kind: "host_collect",
      topicId: c.topicId,
      reason: `${parts.join("；")}。`,
      hostGuidance: ["看完接着推进（采纳哪些意见、下一步派给谁、要不要向用户汇报）；要等服务器之类的外部任务就用 schedule_wake 约个时间回来看。确实没什么要做的就回「[不发言]」。"],
      rootId: c.rootId,
      hops: c.hops,
      triggerEventId: unseen[unseen.length - 1] ?? askId,
      triggerIds: unseen.length ? unseen : [askId],
    });
  }

  // ======================= 定时回来看 =======================

  private backgroundWake(jobs:BackgroundJob[],done:()=>void){
    const first=jobs[0]!, r=this.runners.get(first.memberId!),topic=this.store.getTopic(first.topicId),g=this.store.getGroup(first.groupId);
    if(this.closed)return false;
    if(!r||r.member.removed||r.member.groupId!==first.groupId||!g||g.status!=="active"||!topic||topic.groupId!==g.id||topic.memberIds&&!topic.memberIds.includes(r.member.id)){
      done();return true;
    }
    if(g.frozen){done();return true}
    if(r.busy||r.paused||r.runtime.queued)return false;
    const summary=jobs.map(j=>({id:j.id.slice(0,8),title:j.title,status:j.status,exit:j.code,note:j.note||undefined}));
    r.wake({kind:"scheduled",topicId:first.topicId,reason:"[后台结果] "+JSON.stringify(summary)+"\n按原计划继续，退出码和标记不能替代成果验收。不要重复执行。",rootId:null,hops:0,triggerEventId:null,onDone:()=>{if(!this.closed)done()}});
    return true;
  }

  private readonly approvingPlans=new Set<string>();
  private async compute(groupId:string,topicId:string,file:string,minutes:number,memberId?:string,active:()=>boolean=()=>true,target?:string){
    const root=this.group(groupId).rootDir;
    const valid=()=>{
      if(this.closed||!active())return false;
      const g=this.store.getGroup(groupId),t=this.store.getTopic(topicId);
      return g?.rootDir===root&&g.status==="active"&&!g.frozen&&t?.groupId===groupId&&!t.discussionId&&(!t.memberIds||!!memberId&&t.memberIds.includes(memberId));
    };
    const key=JSON.stringify([groupId,topicId,process.platform==="win32"?file.toLowerCase():file]);
    if(this.approvingPlans.has(key))throw Error("同一计划正在核对或等待审批，请勿重复提交");
    this.approvingPlans.add(key);
    let out;
    try{
      out=await requestPlan({root,file,target,minutes,groupId,topicId,memberId,valid,dir:join(dirname(resolve(this.opts.dbPath)),"compute"),background:this.background,confirm:this.opts.confirmBackground});
    }finally{this.approvingPlans.delete(key)}
    const text="[计算计划] "+file+" · "+out.id.slice(0,8)+"，运行目录 "+out.run+"。完成后核对 complete.json 及成果。";
    this.system(groupId,topicId,text);return text;
  }
  async startBackground(groupId:string,input:BackgroundInput){
    const g=this.group(groupId);
    const {topicId,memberId,exe,args,minutes}=input;
    const title=input.title.trim(),note=input.note?.trim();
    const valid=()=>{
      const topic=this.store.getTopic(topicId),current=this.store.getGroup(groupId);
      return !this.closed&&current?.rootDir===g.rootDir&&current.status==="active"&&!current.frozen&&topic?.groupId===g.id&&
        (!memberId||this.runners.get(memberId)?.member.groupId===g.id&&(!topic.memberIds||topic.memberIds.includes(memberId)));
    };
    if(!valid()||!title||title.length>100||(note?.length??0)>300||!Array.isArray(args)||args.some(a=>typeof a!=="string"||a.includes("\0"))||
      JSON.stringify(args).length>4000||typeof exe!=="string"||/[\r\n\0]/.test(exe)||!Number.isInteger(minutes)||minutes<1||minutes>10080)
      throw Error("请检查后台任务、目录、参数和时限");
    const details=JSON.stringify({project:g.rootDir,exe,args,minutes,notify:memberId?this.nameOf(memberId):null},null,2);
    if(!await this.opts.confirmBackground?.(details))throw Error("未确认，未启动后台任务");
    if(!valid())throw Error("群或话题已切换");
    return this.background.launch(groupId,g.rootDir,{topicId,memberId,exe,args,minutes,title,note});
  }
  async backgroundJobs(groupId:string){return this.background.list(groupId)}
  async stopBackground(groupId:string,id:string){
    if(!id)throw Error("缺少任务编号");
    this.background.cancel(groupId,id);
  }
  async backgroundLog(groupId:string,id:string){return this.background.log(groupId,id)}

  private loadScheduledWakes(): Record<string, ScheduledWake> {
    return this.store.getSetting<Record<string, ScheduledWake>>("scheduledWakes") ?? {};
  }

  private saveScheduledWake(memberId: string, w: ScheduledWake | null): void {
    const all = this.loadScheduledWakes();
    if (w) all[memberId] = w;
    else delete all[memberId];
    this.store.setSetting("scheduledWakes", all);
  }

  /** 定好时间叫醒成员；已经过了点的（比如软件关着时到点了）几秒后就叫 */
  private armScheduledWake(w: ScheduledWake, checking = false): void {
    clearTimeout(this.wakeTimers.get(w.memberId));
    const delay = Math.max(3_000, w.at - Date.now());
    const t = setTimeout(() => {
      if (!w.untilFile || Date.now() >= w.at) return this.fireScheduledWake(w.memberId);
      const member = this.runners.get(w.memberId)?.member;
      if (!member) return;
      void markerReady(this.group(member.groupId).rootDir, w.untilFile).then(ready => {
        // A cancellation, replacement, freeze or shutdown invalidates outstanding checks.
        if (this.wakeTimers.get(w.memberId) !== t) return;
        if (ready || Date.now() >= w.at) this.fireScheduledWake(w.memberId, ready);
        else this.armScheduledWake(w, true);
      });
    }, w.untilFile ? Math.min(delay, 10_000) : delay);
    t.unref?.();
    this.wakeTimers.set(w.memberId, t);
    if (checking) return;
    const r = this.runners.get(w.memberId);
    if (r) {
      r.runtime.wakeAt = w.at;
      r.runtime.wakeNote = w.note;
      this.emitRuntime(r);
    }
  }

  private clearScheduledWake(memberId: string): ScheduledWake | undefined {
    clearTimeout(this.wakeTimers.get(memberId));
    this.wakeTimers.delete(memberId);
    const had = this.loadScheduledWakes()[memberId];
    if (had) this.saveScheduledWake(memberId, null);
    const r = this.runners.get(memberId);
    if (r && r.runtime.wakeAt !== undefined) {
      r.runtime.wakeAt = undefined;
      r.runtime.wakeNote = undefined;
      this.emitRuntime(r);
    }
    return had;
  }

  private fireScheduledWake(memberId: string, ready = false): void {
    const pending=this.loadScheduledWakes()[memberId];
    const owner=this.runners.get(memberId)?.member;
    const group=owner&&this.store.getGroup(owner.groupId);
    if(pending&&!pending.untilFile&&group?.dailyTokens&&group.deferCheckins&&!group.frozen&&group.status==="active"){
      const {used,end}=this.daily(group);
      if(used>=group.dailyTokens){
        const next={...pending,at:end,deferred:true};
        this.saveScheduledWake(memberId,next);
        this.armScheduledWake(next);
        return;
      }
    }
    const w = this.clearScheduledWake(memberId);
    const r = this.runners.get(memberId);
    if (!w || !r) return;
    const g = this.store.getGroup(r.member.groupId);
    if (!g || g.status !== "active" || g.frozen) return;
    const topicId = this.store.getTopic(w.topicId) ? w.topicId : this.mainTopic(g.id).id;
    r.wake({
      kind: "scheduled",
      topicId,
      reason: w.untilFile
        ? `${ready ? "检测到完成标记" : "等待标记已到截止时间，请检查"} ${w.untilFile}。原计划：${w.note}。先核对实际产物和运行状态，不能仅凭标记判断成功。`
        : `到了你 ${hm(w.setAt, g.workTimeZone, true)} 约的回来时间：${w.note}。看看情况（比如服务器上的任务跑完没有、结果对不对），接着推进或向大家汇报；还没好就再用 schedule_wake 约下一次，别在这一轮里反复轮询等待。`,
      rootId: null,
      hops: 0,
      triggerEventId: null,
    });
  }

  private memberScheduleWake(who: Identity, args: { plan?:string;minutes: number; note?: string; untilFile?: string;waitFor?:string[];failFile?:string }): string|Promise<string> {
    const r = this.runnerOf(who);
    const m = r.member;
    const minutes = Number(args.minutes);
    if (!Number.isFinite(minutes) || minutes < 0) throw new Error("minutes 要是 0–720 的数字");
    if(args.failFile&&!args.waitFor||args.waitFor&&(minutes<1||args.untilFile))throw Error("waitFor 需要独立时限，不能与 untilFile 组合");
    if(args.plan!==undefined){
      const g=this.group(m.groupId),turn=r.turn,topicId=turn?.req.topicId;
      if(!topicId||g.useGit!==false||m.permissionTier==="readonly"||args.waitFor||args.failFile||args.note||args.untilFile)throw Error("计划只支持共享工作区的可写成员，单独填写 plan 和 minutes");
      return this.compute(g.id,topicId,args.plan,minutes,m.id,()=>r.turn===turn&&r.member.permissionTier!=="readonly"&&!r.member.removed);
    }
    if (minutes === 0) {
      const had = this.clearScheduledWake(m.id);
      if (had) this.system(m.groupId, r.turn?.req.topicId, tr(`${m.name} 取消了约好的 ${hm(had.at, this.group(m.groupId).workTimeZone)} 回来`, `${m.name} cancelled the check-in scheduled for ${hm(had.at, this.group(m.groupId).workTimeZone)}`));
      return had ? "已取消约好的回来时间" : "你没有约好的回来时间";
    }
    if (minutes > MAX_SCHEDULE_WAKE_MIN) throw new Error(`最多约 ${MAX_SCHEDULE_WAKE_MIN} 分钟以后`);
    const g = this.group(m.groupId);
    if (g.frozen) throw new Error("群已急停冻结，不能约回来时间");
    const streak = this.selfWakes.get(m.id) ?? 0;
    if (streak >= MAX_SELF_WAKES) throw new Error(`用户没发话以来你已经自己约了 ${MAX_SELF_WAKES} 次，先停下来等用户；把现状和要用户决定的事发到群里`);
    const note = (args.note ?? "").trim().slice(0, 200) || "回来看看进展";
    const now = Date.now();
    const at = now + Math.max(1, Math.round(minutes)) * 60_000;
    if(args.waitFor){
      const turn=r.turn,topicId=turn?.req.topicId;
      if(!topicId||g.useGit!==false)throw Error("waitFor 只支持共享目录中的当前话题");
      return this.background.watch(g.id,topicId,m.id,g.rootDir,args.waitFor,args.failFile,minutes,note,()=>{
        const topic=this.store.getTopic(topicId);
        return !this.closed&&r.turn===turn&&!this.group(g.id).frozen&&topic?.groupId===g.id&&(!topic.memberIds||topic.memberIds.includes(m.id));
      }).then(id=>{
        this.selfWakes.set(m.id,(this.selfWakes.get(m.id)??0)+1);
        return "后台监听 "+id.slice(0,8)+" 已登记；结束本轮，全部标记出现、失败或到期后通知。";
      });
    }
    const replaced = this.loadScheduledWakes()[m.id];
    if (args.untilFile) {
      if (g.useGit !== false) throw new Error("untilFile 仅适用于共享目录，请改用普通定时唤醒");
      markerParts(args.untilFile);
    }
    const w: ScheduledWake = { untilFile: args.untilFile, memberId: m.id, topicId: r.turn?.req.topicId ?? this.mainTopic(g.id).id, at, note, setAt: now };
    this.selfWakes.set(m.id, streak + 1);
    this.saveScheduledWake(m.id, w);
    this.armScheduledWake(w);
    const mins = Math.round(minutes);
    this.system(g.id, w.topicId, tr(`⏰ ${m.name} 约了 ${Math.round(minutes)} 分钟后（${hm(at, g.workTimeZone)}）回来：${note}${replaced ? `（替换了原来 ${hm(replaced.at, g.workTimeZone)} 的约定）` : ""}`, `⏰ ${m.name} will be back in ${mins} ${mins === 1 ? "minute" : "minutes"} (at ${hm(at, g.workTimeZone)}): ${note}${replaced ? ` (replaces the check-in at ${hm(replaced.at, g.workTimeZone)})` : ""}`), "info", { fold: "schedule", memberId: m.id });
    if (w.untilFile) return `Hub 检测到 ${w.untilFile} 后叫醒你，最迟 ${hm(at, g.workTimeZone, true)}。请结束本轮。`;
    return `好的，Hub 会在 ${hm(at, g.workTimeZone, true)}（${Math.round(minutes)} 分钟后）叫醒你。现在可以结束这一轮了，不用在这一轮里等着。`;
  }

  async cancelScheduledWake(memberId: string): Promise<void> {
    const m = this.member(memberId);
    const had = this.clearScheduledWake(memberId);
    if (had) this.system(m.groupId, undefined, tr(`你取消了 ${m.name} 约好的 ${hm(had.at, this.group(m.groupId).workTimeZone)} 回来`, `You cancelled ${m.name}'s check-in scheduled for ${hm(had.at, this.group(m.groupId).workTimeZone)}`));
  }

  registerCliApproval(eventId: number, runner: MemberRunner, requestId: string): void {
    this.cliApprovals.set(eventId, { runner, requestId });
    this.approvalTurns.set(eventId, { runner, token: runner.approvalOpened() });
    void this.maybeAutoApprove(eventId, runner.member);
  }

  /**
   * 群开了「全部自动通过」：先记一条审计，再批准。只读成员不放行（命令可能间接写文件），照常等你点；
   * 记录写不进去就不放行。
   */
  private async maybeAutoApprove(eventId: number, m: Member): Promise<void> {
    const g = this.group(m.groupId);
    if (!g.autoApprove || g.frozen || m.permissionTier === "readonly") return;
    const ev = this.store.getEvent(eventId);
    if (!ev || ev.kind !== "approval") return;
    if (coreRules(g.teamNotes, ev.topicId).some((n) => n.manualApproval)) return;
    const p = ev.payload as ApprovalPayload;
    if (p.decision) return;
    try {
      const what = p.safeSummary ?? approvalSummary(p.action, p.source === "mcp" ? "" : p.detail);
      this.system(g.id, ev.topicId, tr(`自动通过 #${eventId}：${m.name} 的「${p.safeSummary ?? approvalSummary(p.action, p.source === "mcp" ? "" : p.detail)}」`, `Auto-approved #${eventId}: ${m.name}'s "${what}"`), "info", { fold: "auto-approve", memberId: m.id });
    } catch {
      return;
    }
    this.patchEvent(eventId, { ...p, auto: true });
    await this.decideApproval(eventId, "allow");
  }

  private readonly slots = new Map<string, Slots>();
  readonly writes = new WriteCoordinator();

  acquireSlot(providerId: string): Promise<() => void> {
    let s = this.slots.get(providerId);
    if (!s) {
      s = new Slots(() => this.concurrency(providerId));
      this.slots.set(providerId, s);
    }
    return s.acquire();
  }

  /** 这家同时最多跑几个成员：你在界面上设的，没设过时默认 1 */
  private concurrency(providerId: string): number {
    const set = this.store.getSetting<Record<string, number>>("concurrency")?.[providerId];
    const n = set ?? this.opts.maxConcurrentPerProvider ?? 1;
    return Math.max(MIN_CONCURRENT, Math.min(MAX_CONCURRENT, Math.round(n)));
  }

  emitRuntime(runner: MemberRunner): void {
    this.emit({ type: "runtime", groupId: runner.member.groupId, runtime: { ...runner.runtime } });
  }

  emitStream(groupId: string, topicId: string, memberId: string, view: StreamView | null): void {
    this.emit({ type: "stream", groupId, topicId, memberId, view });
  }

  /** 一条发言之后按 @ 唤醒（人类消息和成员发言共用） */
  routeMessage(event: GroupEvent, explicitMentions: string[], body: BodyMentions = "all"): void {
    if (event.kind !== "message") return;
    const group = this.group(event.groupId);
    const topic = this.store.getTopic(event.topicId);
    if (!topic) return;
    const members = this.store.listMembers(group.id);
    const labels = new Map([...this.adapters.values()].map((a) => [a.id, a.label]));
    const targets = mentionTargets(members, labels);
    const p = event.payload as MessagePayload;
    // 知会的成员（cc）：正文里写了 @ 也不叫醒，下次醒来在增量里看到
    const ccIds = new Set((p.cc ?? []).flatMap((n) => members.filter((m) => m.name === n).map((m) => m.id)));
    const mentioned = parseMentions(p.text, targets, explicitMentions, body)
      .map((t) => (ccIds.size ? { ...t, memberIds: t.memberIds.filter((id) => !ccIds.has(id)) } : t))
      .filter((t) => !ccIds.size || t.memberIds.length);
    const names = mentioned.map((t) => t.name);
    // 给了选项就是在等你选：没写 @用户 也算
    const toUser = event.memberId !== null && !p.toUser && (mentionsUser(p.text, explicitMentions) || !!p.options?.length);
    if (names.join("|") !== p.mentions.join("|") || toUser) this.patchEvent(event.id, { ...p, mentions: names, ...(toUser ? { toUser: true } : {}) });
    if (toUser) this.notify(event, tr(`${this.nameOf(event.memberId)} @了你`, `${this.enName(event.memberId)} mentioned you`), p.text, true);
    if (event.memberId === null) this.ackUserMentions(event, p.text, mentioned.filter((t) => t.memberIds.length === 1).map((t) => t.memberIds[0]!));
    // 你发话了：成员自己约回来的次数重新算
    if (event.memberId === null) for (const m of members) this.selfWakes.delete(m.id);
    else this.noteReply(event);
    if (group.frozen) return;
    // 讨论话题里由 Hub 按轮次叫人，@ 不唤醒；你在里面插的话下一轮大家都会看到
    if (topic.discussionId) return;

    const decision = decideWakes({
      authorId: event.memberId,
      hops: event.hops,
      hopLimit: group.hopLimit,
      mentioned,
      topic,
      members,
      hostMemberId: group.hostMemberId,
    });
    const plan = event.memberId === null && !mentioned.length && !p.appendTo && !p.attachments?.length && group.adaptive
      ? planRoute(group, topic, members, p.text, new Set(members.filter((m) => this.runners.get(m.id)?.runtime.paused).map((m) => m.id)), Array.from(this.runners.values(),r=>r.runtime))
      : undefined;
    if (plan && decision.wake.length === 1 && decision.wake[0] === group.hostMemberId) decision.wake = [plan.memberId];
    const author = this.nameOf(event.memberId);
    const rootId = event.rootId ?? event.id;
    // 送达状态：叫醒的记「排队中」，跳数用完的记「没叫醒」
    // 跳数用完的 @ 不直接丢：同一条链同一个人还没补叫过的，等链上安静了补叫一次
    const deferred = group.hopLimit > 0 ? decision.suppressed.filter((id) => !this.deferredDone.has(`${id}:${rootId}`)) : [];
    const dropped = decision.suppressed.filter((id) => !deferred.includes(id));
    if (decision.wake.length || decision.suppressed.length) {
      const cur = (this.store.getEvent(event.id)?.payload as MessagePayload | undefined) ?? p;
      const delivery: Record<string, DeliveryState> = { ...(cur.delivery ?? {}) };
      for (const id of decision.wake) delivery[id] = "queued";
      for (const id of deferred) delivery[id] = "deferred";
      for (const id of dropped) delivery[id] = "suppressed";
      this.patchEvent(event.id, { ...cur, delivery });
    }
    for (const id of decision.wake) {
      const directlyMentioned = mentioned.some((t) => t.memberIds.includes(id));
      const reason = plan ? `用户在 #${event.id} 发来请求。协作方式：${plan.label}。${plan.instruction}` :
        event.memberId === null
          ? directlyMentioned
            ? `用户在 #${event.id} 里 @ 了你，请回应`
            : id !== group.hostMemberId || topic.memberIds?.length === 1
            ? `用户在 #${event.id} 跟你私聊（这个话题只有你），请回应`
            : `用户在 #${event.id} 发了消息但没有 @ 具体的人；你是主持人，请决定怎么处理`
          : `${author} 在 #${event.id} 里 @ 了你，请回应（这是 AI 之间的第 ${decision.hops} 跳，最多 ${group.hopLimit} 跳）`;
      this.runners.get(id)?.wake({
        kind: "message", topicId: event.topicId, reason, rootId, hops: decision.hops, triggerEventId: event.id,
        userDirected: event.memberId === null && (directlyMentioned || topic.memberIds?.length === 1),
      });
    }
    if (event.memberId && event.memberId === group.hostMemberId && decision.wake.length) this.startCollect(group, event, decision.wake, rootId);
    if (deferred.length) {
      const who = deferred.map((id) => this.nameOf(id)).join("、");
      const whoEn = deferred.map((id) => this.enName(id)).join(", ");
      const notice = this.system(group.id, event.topicId, tr(`${author} @ 了 ${who}，这条消息链的 AI 互相 @ 已达 ${group.hopLimit} 跳上限，先不叫醒；链上安静 ${Math.round(DEFER_QUIET_MS / 1000)} 秒后补叫一次`, `${this.enName(event.memberId)} mentioned ${whoEn}, but AI-to-AI mentions in this thread have hit the hop limit (${group.hopLimit}), so they weren't woken. They'll be re-woken once after the thread is quiet for ${Math.round(DEFER_QUIET_MS / 1000)} seconds`), "info", { wake: { eventId: event.id, memberIds: deferred } });
      for (const id of deferred) this.deferWake(group, event, id, rootId, notice.id);
    }
    if (dropped.length) {
      const who = dropped.map((id) => this.nameOf(id)).join("、");
      const whoEn = dropped.map((id) => this.enName(id)).join(", ");
      this.system(group.id, event.topicId, tr(`${author} @ 了 ${who}，但这条消息链的 AI 互相 @ 已达 ${group.hopLimit} 跳上限，${group.hopLimit > 0 ? "而且已经补叫过一次，" : ""}没有唤醒；它们下次醒来时会看到`, `${this.enName(event.memberId)} mentioned ${whoEn}, but AI-to-AI mentions in this thread have hit the hop limit (${group.hopLimit})${group.hopLimit > 0 ? " and they were already re-woken once" : ""}, so they weren't woken. They'll see it the next time they wake`), "info", { wake: { eventId: event.id, memberIds: dropped } });
    }
  }

  /** 记下一条被跳数挡住的 @；同一个人同一条链再有新的就并进去、重新计时 */
  private deferWake(group: Group, event: GroupEvent, memberId: string, rootId: number, noticeId: number): void {
    const key = `${memberId}:${rootId}`;
    const cur = this.deferredWakes.get(key);
    if (cur) clearTimeout(cur.timer);
    const d: DeferredWake = cur ?? { groupId: group.id, memberId, topicId: event.topicId, rootId, eventIds: [], authors: [], timer: undefined!, noticeIds: [] };
    if (!d.eventIds.includes(event.id)) d.eventIds.push(event.id);
    if (!d.noticeIds.includes(noticeId)) d.noticeIds.push(noticeId);
    const author = this.nameOf(event.memberId);
    if (!d.authors.includes(author)) d.authors.push(author);
    d.timer = setTimeout(() => this.fireDeferredWake(key), this.opts.deferQuietMs ?? DEFER_QUIET_MS);
    d.timer.unref?.();
    this.deferredWakes.set(key, d);
  }

  private fireDeferredWake(key: string, byUser = false): void {
    const d = this.deferredWakes.get(key);
    if (!d) return;
    clearTimeout(d.timer);
    this.deferredWakes.delete(key);
    for (const id of d.noticeIds) this.markWakeDone(id, d.memberId);
    const g = this.store.getGroup(d.groupId);
    const runner = this.runners.get(d.memberId);
    const setState = (state: DeliveryState, ids = d.eventIds) => {
      for (const id of ids) {
        const ev = this.store.getEvent(id);
        const p = ev?.payload as MessagePayload | undefined;
        if (!ev || ev.kind !== "message" || p?.delivery?.[d.memberId] !== "deferred") continue;
        this.patchEvent(id, { ...p, delivery: { ...p.delivery, [d.memberId]: state } });
      }
    };
    if (!g || g.status !== "active" || g.frozen || !runner || runner.member.removed) {
      setState("suppressed");
      return;
    }
    this.deferredDone.add(key);
    // 这期间它因为别的事醒过、已经在提示里看到了这些消息：不用再补叫
    const unseen = d.eventIds.filter((id) => !runner.hasReceived(id));
    setState("done", d.eventIds.filter((id) => !unseen.includes(id)));
    if (!unseen.length) return;
    d.eventIds = unseen;
    setState("queued");
    const ids = d.eventIds.map((id) => `#${id}`).join("、");
    // 补叫这一跳之后这条链就到顶了：它可以回话、可以 @ 一次人，再往下的 AI 互相 @ 不会再叫醒
    runner.wake({
      kind: "message",
      topicId: d.topicId,
      reason: `${d.authors.join("、")} 在 ${ids} 里 @ 了你；当时这条消息链的 AI 互相 @ 已达 ${g.hopLimit} 跳上限没有叫醒你，${byUser ? "用户让你现在就回应" : "现在链上安静了，补叫你一次，请回应"}（这条链在你之后只剩 1 跳）`,
      rootId: d.rootId,
      hops: Math.max(0, g.hopLimit - 1),
      triggerEventId: d.eventIds.at(-1)!,
      triggerIds: [...d.eventIds],
    });
  }

  async createDiffCard(runner: MemberRunner, title: string, note: string | undefined): Promise<GroupEvent | null> {
    const m = runner.member;
    const ws = await runner.writerWorkspace();
    if (!ws) throw new Error("只有写代码的成员才能发 diff 卡");
    const group = this.group(m.groupId);
    await ws.commitAll(`${m.name}：${title}`);
    const info = await ws.diff();
    if (info.files.length === 0) return null;
    const check = await mergeCheck(group.rootDir, ws.branch).catch(() => undefined);
    // 用这一轮开始时的范围：成员可能在这一轮里先把任务标成 done，再出 diff 卡
    const scope = runner.turnScope ?? this.effectiveScope(m);
    const outside = scope.length ? info.files.filter((f) => !inScope(f, scope)) : [];
    const notes = [
      ...(note ? [note] : []),
      ...(outside.length ? [tr(`注意：改动超出了 ${m.name} 声明的负责范围：${outside.join("、")}`, `Note: the changes go outside ${m.name}'s declared scope: ${outside.join(", ")}`)] : []),
    ];
    const req = runner.turn?.req;
    const older = this.openDiffCards(m.groupId, ws.branch);
    const payload: ArtifactPayload = {
      type: "diff",
      title,
      path: ws.branch,
      ...(notes.length ? { note: notes.join("\n") } : {}),
      diff: info.diff.length > MAX_DIFF_CHARS ? `${info.diff.slice(0, MAX_DIFF_CHARS)}\n…（diff 太长，已截断）` : info.diff,
      branch: ws.branch,
      stat: info.stat,
      mergeCheck: check ? (check.clean ? "clean" : "conflict") : "unknown",
      ...(check && !check.clean ? { conflictFiles: check.conflictFiles } : {}),
    };
    const card = this.appendEvent({
      groupId: m.groupId,
      topicId: req?.topicId ?? this.mainTopic(m.groupId).id,
      memberId: m.id,
      kind: "artifact",
      payload,
      rootId: req?.rootId ?? null,
      hops: req?.hops ?? 1,
    });
    // 分支的 diff 是累积的：新卡已包含旧卡的改动，旧卡不必再合并
    for (const old of older) this.patchEvent(old.id, { ...(old.payload as ArtifactPayload), supersededBy: card.id });
    return card;
  }

  /** 这个分支上还没合并、也没被取代的 diff 卡 */
  private openDiffCards(groupId: string, branch: string): GroupEvent[] {
    return this.store.listEvents(groupId, { kinds: ["artifact"] }).filter((e) => {
      const p = e.payload as ArtifactPayload;
      return p.type === "diff" && p.branch === branch && !p.mergedAt && !p.supersededBy;
    });
  }

  // ======================= 内部工具 =======================

  private mainTopic(groupId: string): Topic {
    const t = this.store.listTopics(groupId)[0];
    if (!t) throw new Error(tr("群里没有话题", "The group has no topics"));
    return t;
  }

  private system(groupId: string, topicId: string | undefined, text: string, level: "info" | "warn" | "error" = "info", fold?: Pick<SystemPayload, "fold" | "memberId" | "wake">): GroupEvent {
    return this.appendEvent({
      groupId,
      topicId: topicId ?? this.mainTopic(groupId).id,
      memberId: null,
      kind: "system",
      payload: { text, level, ...fold },
      rootId: null,
      hops: 0,
    });
  }

  private attachRunner(m: Member): MemberRunner {
    const existing = this.runners.get(m.id);
    if (existing) return existing;
    const token = this.mcp.issueToken(m.id, m.name);
    const r = new MemberRunner(m, token, this);
    this.runners.set(m.id, r);
    if (this.store.getSetting<boolean>("memberPaused:" + m.id)) r.setPaused(true);
    r.init();
    const w = this.loadScheduledWakes()[m.id];
    if (w) {
      r.runtime.wakeAt = w.at;
      r.runtime.wakeNote = w.note;
    }
    return r;
  }

  private runnerOf(who: Identity): MemberRunner {
    const r = this.runners.get(who.memberId);
    if (!r) throw new Error("你已经不在这个群里了");
    return r;
  }

  private member(memberId: string): Member {
    const m = this.store.getMember(memberId);
    if (!m) throw new Error(tr(`成员 ${memberId} 不存在`, `Member ${memberId} doesn't exist`));
    return m;
  }

  private findMemberByName(groupId: string, name: string): Member | undefined {
    const n = name.replace(/^@/, "").trim().toLowerCase();
    return this.store.listMembers(groupId).find((m) => !m.removed && m.name.toLowerCase() === n);
  }

  private findTask(groupId: string, idOrCode: string, tasks = this.store.listTasks(groupId)): Task | undefined {
    const key = idOrCode.trim().toLowerCase();
    return tasks.find((t) => t.id.toLowerCase() === key || t.code.toLowerCase() === key);
  }

  private checkName(groupId: string, name: string, exceptId?: string): void {
    const n = name.trim();
    if (!n) throw new Error(tr("名字不能为空", "Name can't be empty"));
    if (/[\s@]/.test(n)) throw new Error(tr("名字里不能有空格或 @", "Names can't contain spaces or @"));
    if (this.store.listMembers(groupId).some((m) => !m.removed && m.id !== exceptId && m.name.toLowerCase() === n.toLowerCase())) {
      throw new Error(tr(`群里已经有叫「${n}」的成员了`, `There's already a member named "${n}" in the group`));
    }
  }

  private newMember(groupId: string, d: MemberDraft): Member {
    this.checkName(groupId, d.name);
    if (!this.adapters.has(d.providerId)) throw new Error(tr(`没有接入方式「${d.providerId}」`, `No provider "${d.providerId}"`));
    if (!d.model.trim()) throw new Error(tr(`${d.name} 还没选模型`, `${d.name} has no model selected`));
    return {
      id: randomUUID(),
      groupId,
      providerId: d.providerId,
      name: d.name.trim(),
      model: d.model.trim(),
      effort: d.effort,
      roleIds: [...new Set(withRoleIds(d).roleIds)],
      roleExtra: d.roleExtra,
      permissionTier: d.permissionTier,
      // 默认带上你的插件、MCP 和技能：成员的能力不削；想省 token 再关
      inheritPersonalSetup: d.inheritPersonalSetup ?? true,
      contextLimit: d.contextLimit,
      scopeGlobs: d.scopeGlobs ?? [],
      removed: false,
      createdAt: Date.now(),
    };
  }

  private describeMember(m: Member): string {
    const provider = this.adapters.get(m.providerId)?.label ?? m.providerId;
    const role = this.roleNames(m.roleIds);
    return tr(`${m.name}（${provider} · ${m.model} · ${m.effort}，${role}，${PERMISSION_LABEL[m.permissionTier]}）`,
      `${m.name} (${provider} · ${m.model} · ${m.effort}, ${this.roleNamesEn(m.roleIds)}, ${PERMISSION_EN[m.permissionTier]})`);
  }

  /**
   * 成员现在的负责范围：手工设的基础范围，加上它手上还没做完的任务的范围。
   * 任务做完或取消后，任务范围自动退出（SPEC #15：以前是永久并进成员）。基础范围为空表示整个仓库。
   */
  effectiveScope(m: Member): string[] {
    const fromTasks = this.store
      .listTasks(m.groupId)
      .filter((t) => t.ownerId === m.id && !t.cancelled && !t.proposed && !t.waitingForDeps && t.status !== "done")
      .flatMap((t) => t.scopeGlobs);
    if (!fromTasks.length) return m.scopeGlobs;
    return [...new Set([...m.scopeGlobs, ...fromTasks])];
  }

  private warnScopeOverlap(groupId: string, m: Member, scope: string[], topicId?: string): void {
    if (m.permissionTier === "readonly") return;
    // 主持人没声明范围、手上也没有带范围的任务：只是「未声明」，不和谁自动比（SPEC #9）
    // 没声明范围（默认整个仓库）只是「未声明」，不和谁比；只在双方都有明确范围（手工设的或进行中任务的）且重叠时提醒
    if (scope.length === 0) return;
    const others = this.store
      .listMembers(groupId)
      .filter((o) => !o.removed && o.id !== m.id && o.permissionTier !== "readonly")
      .map((o) => ({ o, s: this.effectiveScope(o) }))
      .filter(({ s }) => s.length > 0 && scopesOverlap(scope, s));
    if (others.length) {
      this.system(
        groupId,
        topicId,
        tr(`${m.name} 的负责范围（${scope.join(", ")}）可能和 ${others.map(({ o, s }) => `${o.name}（${s.join(", ")}）`).join("、")} 重叠，合并时留意冲突`,
          `${m.name}'s scope (${scope.join(", ")}) may overlap with ${others.map(({ o, s }) => `${o.name} (${s.join(", ")})`).join("; ")}. Watch for conflicts when merging`),
        "warn",
      );
    }
  }

  // ======================= HubApi：群 =======================

  async listGroups(): Promise<Group[]> {
    return this.store.listGroups().filter((g) => g.status === "active");
  }

  async createGroup(input: CreateGroupInput): Promise<Group> {
    const name = input.name.trim();
    if (!name) throw new Error(tr("群名不能为空", "Group name can't be empty"));
    if (!input.rootDir.trim()) throw new Error(tr("请选择项目目录", "Choose a project folder"));
    const rootDir = resolve(input.rootDir.trim());
    const clash = this.store.listGroups().find((g) => g.status === "active" && resolve(g.rootDir).toLowerCase() === rootDir.toLowerCase());
    if (clash) throw new Error(tr(`这个目录已经属于群「${clash.name}」：一个目录同一时间只能属于一个进行中的群，想分开讨论请在群里开话题`, `This folder already belongs to the group "${clash.name}". A folder can belong to only one active group at a time; to discuss things separately, open a topic in that group`));
    const names = input.members.map((d) => d.name.trim().toLowerCase());
    if (new Set(names).size !== names.length) throw new Error(tr("成员名字有重复", "Member names must be unique"));

    const useGit = input.useGit ?? true;
    if (useGit && !(await hasGit())) throw new Error(tr("这台电脑上找不到 git：可以先装 git，或者建群时选「不建仓库」", "git isn't installed on this computer. Install git first, or choose \"No repository\" when creating the group"));
    let did: string[] = [];
    if (useGit) did = await prepareProject(rootDir, { commitExisting: input.commitExisting });
    else if (!existsSync(rootDir)) {
      mkdirSync(rootDir, { recursive: true });
      did = [tr("新建了目录", "created the directory")];
    }
    const group: Group = {
      id: randomUUID(),
      name,
      rootDir,
      goal: input.goal.trim(),
      hostMemberId: null,
      dispatchMode: input.dispatchMode,
      ...(input.autoFreshTokens ? { autoFreshTokens: Math.max(50_000, Math.min(2_000_000, Math.round(input.autoFreshTokens))) } : {}),
      hopLimit: 3,
      turnTimeoutMin: 20,
      wakeHostOnTaskDone: false,
      useGit,
      frozen: false,
      status: "active",
      createdAt: Date.now(),
    };
    const members = input.members.map((d) => this.newMember(group.id, d));
    const host = input.hostIndex !== undefined ? members[input.hostIndex] : undefined;
    group.hostMemberId = host?.id ?? null;
    // 有主持人的新群默认在任务完成或卡住时叫醒主持人跟进（SPEC #6）；旧群不变
    group.wakeHostOnTaskDone = group.hostMemberId !== null;
    this.store.saveGroup(group);
    const topic = this.store.saveTopic({ id: randomUUID(), groupId: group.id, name: "主线", memberIds: null, createdAt: Date.now() });
    for (const m of members) {
      this.store.saveMember(m);
      this.attachRunner(m);
    }

    const specPath = join(rootDir, "SPEC.md");
    let specNote = "";
    if (!existsSync(specPath)) {
      writeFileSync(specPath, initialSpec(name, group.goal), "utf8");
      if (!useGit) specNote = tr("已在项目根目录生成初版 SPEC.md。默认唤醒只提供读取入口，成员按任务需要调用 read_spec。", "Created a first SPEC.md in the project root. Wakes provide a read path by default, and members use read_spec when the task needs it.");
      else {
        const committed = await commitFile(rootDir, "SPEC.md", tr("SPEC：建群时生成（群匠）", "SPEC: created with the group (CrewDesk)")).catch(() => false);
        specNote = committed
          ? tr("已在项目根目录生成初版 SPEC.md 并提交（只改了这一个文件）。它的内容每次唤醒成员都会注入。", "Created a first SPEC.md in the project root and committed it (only that one file). Its content is included every time a member is woken.")
          : tr("已在项目根目录生成初版 SPEC.md，但没能提交（只读成员的临时副本里看不到这个文件；它的内容每次唤醒仍会注入）。", "Created a first SPEC.md in the project root but couldn't commit it (read-only members' temporary copies won't have the file; its content is still included every time a member is woken).");
      }
    }
    this.system(
      group.id,
      topic.id,
      [
        tr(`群「${name}」建好了，项目目录：${rootDir}`, `Group "${name}" is ready. Project folder: ${rootDir}`),
        ...(useGit
          ? did.length
            ? [tr(`为了让成员能用 worktree 工作，Hub ${did.join("、")}。`, `So members can work in worktrees, Hub ${did.join(", ")}.`)]
            : []
          : [
              tr(`${did.length ? `Hub ${did.join("、")}。` : ""}这个群不用 git 仓库：成员直接在项目目录里改文件，没有分支和合并这一步，改动无法一键撤回；每轮结束会列出改了哪些文件。`,
                `${did.length ? `Hub ${did.join(", ")}. ` : ""}This group doesn't use a git repository: members edit files directly in the project folder, with no branches or merging, and changes can't be undone with one click. Each turn ends with a list of the files that changed.`),
            ]),
        ...(specNote ? [specNote] : []),
        tr(`成员：${members.map((m) => this.describeMember(m)).join("；") || "还没有"}`, `Members: ${members.map((m) => this.describeMember(m)).join("; ") || "none yet"}`),
        tr(`派活方式：${DISPATCH_LABEL[group.dispatchMode]}${host ? `；主持人：${host.name}` : ""}`, `Dispatch mode: ${DISPATCH_EN[group.dispatchMode]}${host ? `; host: ${host.name}` : ""}`),
      ].join("\n"),
    );
    this.emit({ type: "group", group });
    return group;
  }

  async getSnapshot(groupId: string): Promise<GroupSnapshot> {
    const group = this.group(groupId);
    const topics = this.store.listTopics(groupId);
    const events = topics
      .flatMap((t) => this.store.listEvents(groupId, { topicId: t.id, limit: SNAPSHOT_EVENTS_PER_TOPIC }))
      .sort((a, b) => a.id - b.id);
    const members = this.store.listMembers(groupId);
    const spec = readSpec(group.rootDir);
    this.specSeen.set(groupId, specVersion(spec));
    return {
      group,
      features:{...startUsage(this.store,groupId),names:GROUP_TOOLS.map(t=>t.name)},
      topics,
      members,
      runtimes: members.flatMap((m) => {
        const r = this.runners.get(m.id);
        return r ? [{ ...r.runtime }] : [];
      }),
      tasks: this.store.listTasks(groupId),
      discussions: this.store.listDiscussions(groupId),
      events,
      spec,
    };
  }

  async loadEarlier(groupId: string, topicId: string, beforeId: number, limit = 100): Promise<GroupEvent[]> {
    return this.store.listEvents(groupId, { topicId, beforeId, limit });
  }

  async searchEvents(groupId: string, query: string, opts: { memberId?: string | null; limit?: number } = {}): Promise<GroupEvent[]> {
    this.group(groupId);
    const limit = Math.min(Math.max(1, opts.limit ?? 50), 200);
    const id = searchIdOf(query);
    const byId = id !== null ? this.store.getEvent(id) : undefined;
    const direct = byId && byId.groupId === groupId && (opts.memberId === undefined || byId.memberId === opts.memberId);
    // 跳转只要第一条。编号未命中或成员不匹配时，仍按原逻辑搜正文。
    if (direct && limit === 1) return [byId];
    const terms = searchTerms(query);
    const hits = terms.length ? this.store.searchEvents(groupId, terms, { memberId: opts.memberId, limit, match: (e) => matchesTerms(e, terms) }) : [];
    // 搜「#275」：那一条排最前（成员筛选照样生效）
    if (direct) {
      return [byId, ...hits.filter((e) => e.id !== byId.id)].slice(0, limit);
    }
    return hits;
  }

  taskForTurn(m: Member, req: WakeRequest, touched: string[]): { taskId: string | null; via: TurnLog["taskVia"] } {
    if (req.taskId) return { taskId: req.taskId, via: "wake" };
    const last = touched.at(-1);
    if (last) return { taskId: last, via: "update" };
    const mine = this.store
      .listTasks(m.groupId)
      .filter((t) => t.topicId === req.topicId && !t.cancelled && !t.proposed && ((t.ownerId === m.id && t.status === "doing") || (t.reviewerId === m.id && t.status === "review")));
    return mine.length === 1 ? { taskId: mine[0]!.id, via: "doing" } : { taskId: null, via: null };
  }

  async specSnapshot(groupId: string, version: string): Promise<string> {
    this.group(groupId);
    if (!/^[0-9a-f]{64}$/.test(version)) throw new Error(tr("版本无效", "Invalid version"));
    const packed = this.store.getSetting<string>(`spec:${groupId}:${version}`);
    if (!packed) throw new Error(tr("找不到原始版本", "Couldn't find the original version"));
    const source = gunzipSync(Buffer.from(packed, "base64")).toString("utf8");
    if (specVersion(source) !== version) throw new Error(tr("快照校验失败", "Snapshot check failed"));
    return source;
  }

  async restoreSpec(groupId: string, force = false): Promise<void> {
    const g = this.group(groupId);
    const last = g.lastSpecCompaction;
    if (!last || last.restoredAt) throw new Error(tr("没有可以还原的压缩", "There's no compaction to restore"));
    const original = await this.specSnapshot(groupId, last.before);
    const current = readSpec(g.rootDir);
    if (specVersion(current) !== last.after && !force) throw new Error(tr("SPEC.md 在压缩之后又改过，还原会丢掉这些改动", "SPEC.md has changed since it was compacted; restoring would discard those changes"));
    writeFileSync(join(g.rootDir, "SPEC.md"), original);
    if (g.useGit !== false) await commitFile(g.rootDir, "SPEC.md", tr(`SPEC：还原 ${last.taskCode} 压缩前的版本（群匠）`, `SPEC: restore the version from before ${last.taskCode} compacted it (CrewDesk)`)).catch(() => false);
    const next = { ...this.group(groupId), lastSpecCompaction: { ...last, restoredAt: Date.now() } };
    this.store.saveGroup(next);
    this.emit({ type: "group", group: next });
    this.specSized.delete(groupId);
    this.system(groupId, undefined, tr(`已把 SPEC.md 还原到 ${last.taskCode} 压缩前的版本（${fmtN(last.beforeChars)}），${SPEC_ARCHIVE} 保留不动`, `Restored SPEC.md to the version from before ${last.taskCode} compacted it (${fmtNEn(last.beforeChars)}). ${SPEC_ARCHIVE} was left as is`));
  }

  async setSpecFold(groupId: string, expected: string, enabled: boolean): Promise<void> {
    const group = this.group(groupId);
    if (enabled && (group.frozen || group.requireFullSpec)) throw new Error(tr("冻结或要求完整 SPEC 时无法折叠", "Can't fold while the group is frozen or the full SPEC is required"));
    const source = readSpec(group.rootDir);
    if (enabled && (source !== expected || !specPreview(source).omitted.length)) throw new Error(tr("SPEC 已变化或无可折叠章节，请重新核对", "SPEC has changed or has no sections to fold. Please check again"));
    const version = specVersion(source);
    if (enabled) {
      const packed = gzipSync(source);
      if (gunzipSync(packed).toString("utf8") !== source) throw new Error(tr("无法还原原文", "Couldn't save a restorable copy of the original"));
      this.store.setSetting(`spec:${groupId}:${version}`, packed.toString("base64"));
      if (readSpec(group.rootDir) !== source) throw new Error(tr("SPEC 已变化，已保留全文", "SPEC has changed; the full text was kept"));
    }
    const next = { ...group, foldedSpecVersion: enabled ? version : undefined };
    this.store.saveGroup(next);
    this.emit({ type: "group", group: next });
    this.system(groupId, undefined, enabled
      ? tr(`已确认折叠 SPEC 历史章节（${version.slice(0, 12)}），磁盘原文不变`, `Folding SPEC history sections confirmed (${version.slice(0, 12)}); the file on disk is unchanged`)
      : tr("已恢复发送 SPEC 全文", "Sending the full SPEC again"));
  }

  async topicResearch(groupId:string,topicId:string,input:string,refresh=false){
    const allowed=async()=>{
      if(this.closed)return false;
      const group=this.group(groupId);
      return group.status==="active"&&this.topic(topicId)?.groupId===groupId&&
        (!group.frozen||input==="list"||input==="clear"||input.startsWith("#"));
    };
    if(!await allowed())throw Error("话题不存在或本群已冻结");
    if(input==="clear"){
      this.research.clear(groupId,topicId);
      return {items:[],cached:false,omitted:0};
    }
    // A desktop search is explicitly submitted by the user. Members always take the approval path above.
    return this.research.read(groupId,topicId,input,allowed,async()=>true,refresh);
  }

  async projectGraph(groupId:string,action:GraphAction,query="") {
    const group=this.group(groupId);
    if(group.status!=="active"||!["enable","refresh","query","disable"].includes(action))throw Error("无效图谱请求");
    const set=(enabled:boolean)=>{
      const updated={...this.group(groupId),graphEnabled:enabled};
      this.store.saveGroup(updated);
      this.clearPrompts(groupId);
      this.emit({type:"group",group:updated});
    };
    if(action==="disable") {
      set(false);
      await this.graphs.clear(groupId);
      return null;
    }
    const valid=()=>{
      if(this.closed)return false;
      const g=this.group(groupId);
      return g.status==="active"&&!g.frozen&&g.rootDir===group.rootDir&&
        (action==="enable"?g.graphEnabled===group.graphEnabled:!!g.graphEnabled);
    };
    if(!valid())throw Error("请先解除冻结并开启本群图谱");
    const result=await this.graphs.run(groupId,group.rootDir,query,valid);
    if(!valid())throw Error("项目状态已变化");
    if(action==="enable")set(true);
    return result;
  }

  async scanSkills() { return scanSkills(); }

  async assignSkill(groupId:string,id:string,rule:SkillRule|null) {
    this.group(groupId);
    if (rule && rule.id!==id) throw Error("技能标识不匹配");
    const checked=rule ? await validateSkill(rule,this.store.listMembers(groupId),
      [...BUILTIN_ROLES,...this.store.listCustomRoles()].map(r=>r.id)) : null;
    const group=this.group(groupId);
    const rules=(group.skillRules??[]).filter(r=>r.id!==id);
    if (checked && (checked.roles.length || checked.members.length)) {
      if (rules.some(r=>r.name===checked.name)) throw Error("同名技能已分配，请先解除原来源");
      if (rules.length>=32) throw Error("每群最多分配 32 个技能");
      rules.push(checked);
    }
    const next={...group,skillRules:rules};
    this.store.saveGroup(next);
    this.clearPrompts(groupId);
    this.emit({type:"group",group:next});
  }

  private budgetWindow?:ReturnType<typeof dayWindow>&{zone:string|undefined};
  private daily(g:Group){
    const now=Date.now();
    const zone=g.workTimeZone||Intl.DateTimeFormat().resolvedOptions().timeZone;
    if(!this.budgetWindow||now<this.budgetWindow.start||now>=this.budgetWindow.end||this.budgetWindow.zone!==zone)
      this.budgetWindow={...dayWindow(now,zone),zone};
    const {start,end,day}=this.budgetWindow;
    return {day,end,...this.store.tokenTotals(g.id,start,end)};
  }
  checkBudget(groupId:string){
    const g=this.group(groupId);
    if(!g.dailyTokens)return;
    const {day,used,unknown}=this.daily(g);
    const level=used>=g.dailyTokens?100:used>=g.dailyTokens*.8?80:0;
    if(!level)return;
    const key="budget:"+groupId;
    const prior=this.store.getSetting<{day:number;limit:number;level:number}>(key);
    if(prior?.day===day&&prior.limit===g.dailyTokens&&prior.level>=level)return;
    this.system(groupId,undefined,`今日 Token 预算已达 ${level}%（已记录 ${used.toLocaleString()} / ${g.dailyTokens.toLocaleString()}，${unknown} 轮报告不完整）。`+
      (level===100&&g.deferCheckins?"普通定时回访将延至次日。":"继续正常工作。"),"warn");
    this.store.setSetting(key,{day,limit:g.dailyTokens,level});
  }

  observeTable(group:string,topic:string,member:string,root:string,plan:Plan,result:{version:string;rows:number}){
    const t=this.store.getTopic(topic);
    if(!t||t.groupId!==group||t.memberIds||t.discussionId||resolve(root)!==resolve(this.group(group).rootDir))return "";
    const {previous,repeat}=recordData(this.store,group,{path:plan.path,hash:result.version,rows:result.rows,
      member:member||undefined,at:Date.now(),source:"table"},topic,plan);
    return (previous?"源表已变更，旧版 "+previous.slice(0,12)+" 的结果需要复验。":"")+
      (repeat?"其他成员刚核对过同一版本和条件，优先复用，保留独立复核。":"");
  }

  private trackChecks(task:Task){
    const topic=this.store.getTopic(task.topicId);
    if(!topic||topic.memberIds||topic.discussionId)return;
    for(const f of task.fileChecks??[])recordData(this.store,task.groupId,{path:f.path.replaceAll("\\","/"),
      hash:f.sha256,at:Date.now(),source:f.input?"input":"output",task:task.code,member:task.ownerId??undefined});
  }

  async usageReport(groupId: string): Promise<UsageReport> {
    this.group(groupId);
    const { rows, ...summary } = this.store.usageSummary(groupId);
    const tasks = new Map(this.store.listTasks(groupId).map((t) => [t.id, t]));
    const members = new Map(this.store.listMembers(groupId).map((m) => [m.id, m.name]));
    const reviews = this.store.reviewSubmissions(groupId);
    let untasked: UsageBucket = { turns: 0, unknown: 0, input: 0, output: 0, cached: 0, promptChars: 0 };
    const results: TaskUsageRow[] = [];
    for (const { taskId, guessed, ids, ...bucket } of rows) {
      if (!taskId) { untasked = bucket; continue; }
      const task = tasks.get(taskId);
      results.push({ ...bucket, taskId, guessed, code: task?.code ?? "?", title: task?.title ?? tr("（已删除的任务）", "(deleted task)"),
        status: !task ? "deleted" : task.cancelled ? "cancelled" : task.status,
        reviews: task ? reviews.get(task.code) ?? 0 : 0,
        members: [...new Set((JSON.parse(ids) as string[]).map((id) => members.get(id) ?? tr("已离群成员", "Former member")))],
      });
    }
    const report = structuredClone(summary);
    for (const p of report.providers) p.label = this.providerViews.get(p.provider)?.label ?? p.provider;
    const history=(this.store.getSetting<import("../shared/types.js").DataRecord[]>("dataHistory:"+groupId)??[])
      .map(({path,hash,previous,source,member,repeat,at,task,rows})=>({path,hash,previous,source,member,repeat,at,task,rows}));
    return { ...report, untasked, tasks: results,history,today:this.daily(this.group(groupId)) };
  }

  async getImportantRules(groupId: string): Promise<ImportantRules> {
    this.group(groupId);
    return this.store.importantRules(groupId);
  }

  async pickPanels(){return this.opts.pickPanels?.()??[]}
  async saveFigure(f:import("../shared/figure.js").FigureExport){
    if(!this.opts.saveFigure)throw Error("桌面导出不可用");
    return this.opts.saveFigure(f,async()=>{
      if(!f.sources?.length)return;
      if(!f.group||f.sources.length>6)throw Error("图源无效");
      const {verifySources}=await import("./volcano.js");
      await verifySources(f.sources,this.fileRoots(f.group));
    });
  }
  async volcano(groupId:string,path:string,fold:number,alpha:number,strict=false){
    const {volcanoFile}=await import("./volcano.js");
    const root=this.group(groupId).rootDir;
    const plot=await volcanoFile(path,this.fileRoots(groupId),fold,alpha,strict);
    const name=relative(root,path).replaceAll("\\","/");
    if(!name.startsWith("..")&&!/^[A-Za-z]:/.test(name)&&this.group(groupId).rootDir===root)
      recordData(this.store,groupId,{path:name,hash:plot.hash,at:Date.now(),source:"plot",rows:plot.rows});
    return plot;
  }

  async exportImportantRules(groupId: string): Promise<boolean> {
    const { text } = await this.getImportantRules(groupId);
    if (!text || !this.opts.exportRules) return false;
    return this.opts.exportRules(text);
  }

  async saveImportantRules(groupId: string, revision: number, text: string): Promise<ImportantRules | null> {
    const group = this.group(groupId);
    if (typeof text !== "string" || text.length > RULES_MAX_CHARS || text.includes("\0"))
      throw new Error(tr("规则须为不超过 32,000 字符的 Markdown 文本", "Use Markdown text up to 32,000 characters"));
    const stale = () => new Error(tr("规则已更新，请重新打开核对", "Rules changed. Reopen to review the latest version."));
    const current = this.store.importantRules(groupId);
    if (current.revision !== revision) throw stale();
    if (!text.trim()) text = "";
    if (text === current.text) return current;
    // No group auto-approval, mobile approval or member tool can grant this permission.
    if (!await this.opts.confirmRules?.(group.name, current.text, text)) return null;
    if (this.store.importantRules(groupId).revision !== revision) throw stale();
    const next = { revision: revision + 1, text, previous: current.text, updatedAt: Date.now() };
    this.store.setSetting("importantRules:" + groupId, next);
    this.clearPrompts(groupId);
    this.system(groupId, undefined, tr(
      `用户确认${text ? "更新" : "清空"} RULES.md（第 ${next.revision} 版），从下一次唤醒或插话生效。`,
      `User confirmed RULES.md ${text ? "update" : "removal"} (revision ${next.revision}). Applies on the next wake or steering message.`));
    return next;
  }

  async lastPrompt(groupId: string, memberId: string) {
    const m = this.member(memberId);
    if (m.groupId !== groupId || m.removed) return null;
    return this.runners.get(memberId)?.lastPrompt ?? null;
  }

  private clearPrompts(groupId: string) {
    for (const r of this.runners.values()) if (r.member.groupId === groupId) r.lastPrompt = undefined;
  }

  async updateGroup(
    groupId: string,
    patch: Partial<
      Pick<Group, "name" | "goal" | "dispatchMode" | "hostMemberId" | "hopLimit" | "turnTimeoutMin" | "wakeHostOnTaskDone" | "hostCollect" | "coordinateWrites" | "adaptive" | "compactDigest" | "dailyTokens" | "deferCheckins" | "localTaskSearch" | "checkpointRenewal" | "sessionPolicy" | "requireFullSpec" | "specCompact" | "specLimit" | "specTarget" | "userMessageCap" | "teamNotes" | "autoApprove" | "notify" | "worktreeCopy" | "worktreeSetup" | "workTimeZone" | "autoFreshAt" | "autoFreshTokens" | "codexContextCap">
    >,
  ): Promise<Group> {
    const g = this.group(groupId);
    if (patch.autoApprove && g.frozen) throw new Error(tr("群冻结中，先解除冻结再打开自动通过", "The group is frozen. Unfreeze it before turning on auto-approve"));
    if ("sessionPolicy" in patch && !["smart", "isolated", "fresh"].includes(patch.sessionPolicy!)) throw new Error(tr("续接策略无效", "Invalid resume policy"));
    if ("checkpointRenewal" in patch && typeof patch.checkpointRenewal !== "boolean") throw Error(tr("检查点续做设置无效","Invalid checkpoint renewal setting"));
    if("dailyTokens" in patch&&(!Number.isSafeInteger(patch.dailyTokens)||patch.dailyTokens!<0||patch.dailyTokens!>1e12))throw Error("每日预算应为 0 至一万亿的整数");
    if("deferCheckins" in patch&&typeof patch.deferCheckins!=="boolean")throw Error("回访设置无效");
    if ("localTaskSearch" in patch && typeof patch.localTaskSearch !== "boolean") throw new Error(tr("本地检索设置无效", "Invalid local retrieval setting"));
    if ("requireFullSpec" in patch && typeof patch.requireFullSpec !== "boolean") throw new Error(tr("SPEC 设置无效", "Invalid SPEC setting"));
    if ("specCompact" in patch && !["auto", "suggest", "off"].includes(patch.specCompact!)) throw new Error(tr("SPEC 压缩方式无效", "Invalid SPEC compaction mode"));
    const whole = (v: unknown, lo: number, hi: number, what: string) => {
      if (typeof v !== "number" || !Number.isFinite(v) || v < lo || v > hi) throw new Error(tr(`${what}要在 ${lo.toLocaleString("en-US")} 到 ${hi.toLocaleString("en-US")} 之间`, `${what} must be between ${lo.toLocaleString("en-US")} and ${hi.toLocaleString("en-US")}`));
      return Math.round(v);
    };
    const next: Group = { ...g, ...patch, skillRules:g.skillRules, graphEnabled:g.graphEnabled, foldedSpecVersion: patch.requireFullSpec ? undefined : g.foldedSpecVersion };
    if (patch.teamNotes !== undefined) {
      if (!Array.isArray(patch.teamNotes) || patch.teamNotes.length > 40) throw new Error(tr("每群最多 40 条记忆", "A group can have at most 40 memory entries"));
      const ids = new Set<string>();
      next.teamNotes = patch.teamNotes.map((n) => {
        if (!n.id || n.id.length > 80 || ids.has(n.id) || !NOTE_KINDS.includes(n.kind) || !n.text.trim() || n.text.length > 400 || (n.keyword?.length ?? 0) > 40)
          throw new Error(tr("记忆格式不正确，正文限 400 字，关键词限 40 字", "Invalid memory entry: text is limited to 400 characters and keywords to 40"));
        if ((n.priority !== undefined && (typeof n.priority !== "string" || !Object.hasOwn(PRIORITIES, n.priority))) ||
            (n.manualApproval !== undefined && typeof n.manualApproval !== "boolean") ||
            (n.priority === "P0" ? !!n.keyword : !!n.manualApproval)) throw new Error(tr("记忆优先级或审批设置无效", "Invalid memory priority or approval setting"));
        ids.add(n.id);
        if (n.topicId !== undefined && this.store.getTopic(n.topicId)?.groupId !== groupId) throw new Error(tr("记忆话题不属于本群", "The memory's topic isn't in this group"));
        if (n.source !== undefined) {
          if (!Number.isSafeInteger(n.source) || n.source <= 0) throw new Error(tr("来源消息编号无效", "Invalid source message number"));
          const ev = this.store.getEvent(n.source);
          if (!ev || ev.groupId !== groupId || ev.kind !== "message" || (ev.payload as MessagePayload).recalledAt ||
              (n.topicId ? ev.topicId !== n.topicId : this.store.getTopic(ev.topicId)?.memberIds !== null))
            throw new Error(tr("来源须为可见范围内未撤回的本群消息，私聊来源不能跨话题共享", "The source must be a visible, non-recalled message in this group; a DM can't be the source for a memory shared across topics"));
        }
        const old = g.teamNotes?.find((item) => item.id === n.id);
        const same = old && old.topicId === n.topicId && old.source === n.source && old.text === n.text &&
          old.kind === n.kind && old.keyword === n.keyword && old.priority === n.priority && old.manualApproval === n.manualApproval;
        return { ...n, text: n.text.trim(), keyword: n.keyword?.trim() || undefined, updatedAt: same ? old.updatedAt : Date.now() };
      });
    }
    if (patch.name !== undefined && !patch.name.trim()) throw new Error(tr("群名不能为空", "Group name can't be empty"));
    if (patch.worktreeCopy !== undefined) {
      next.worktreeCopy = patch.worktreeCopy.map((p) => p.trim().replace(/\\/g, "/")).filter(Boolean);
      const bad = next.worktreeCopy.find((p) => p.startsWith("/") || /^[A-Za-z]:/.test(p) || p.split("/").includes(".."));
      if (bad) throw new Error(tr(`「${bad}」不行：只能写项目目录里的相对路径`, `"${bad}" isn't allowed: use a path relative to the project folder`));
    }
    if (patch.worktreeSetup !== undefined) next.worktreeSetup = patch.worktreeSetup.trim();
    if ("workTimeZone" in patch) {
      const tz = (patch.workTimeZone ?? "").trim();
      if (tz && !validTimeZone(tz)) throw new Error(tr(`「${tz}」不是有效的时区名，请写 IANA 名字，如 Asia/Shanghai`, `"${tz}" isn't a valid time zone. Use an IANA name such as Asia/Shanghai`));
      if (tz) next.workTimeZone = tz;
      else delete next.workTimeZone;
    }
    if ("autoFreshAt" in patch) {
      if (patch.autoFreshAt) next.autoFreshAt = whole(patch.autoFreshAt, 30, 95, tr("自动换新会话的阈值", "The auto new-session threshold"));
      else next.autoFreshAt = 0;
    }
    if ("autoFreshTokens" in patch) {
      if (patch.autoFreshTokens) next.autoFreshTokens = whole(patch.autoFreshTokens, 50_000, 2_000_000, tr("自动换新会话的 token 上限", "The auto new-session token cap"));
      else next.autoFreshTokens = 0;
    }
    if ("codexContextCap" in patch) {
      if (patch.codexContextCap) next.codexContextCap = whole(patch.codexContextCap, 32_000, 2_000_000, tr("Codex 上下文上限", "The Codex context cap"));
      else next.codexContextCap = 0;
    }
    if (patch.hopLimit !== undefined) next.hopLimit = Math.max(0, Math.min(10, Math.round(patch.hopLimit)));
    if (patch.specLimit !== undefined) next.specLimit = whole(patch.specLimit, 2_000, 200_000, tr("SPEC 上限", "The SPEC limit"));
    if (patch.specTarget !== undefined) next.specTarget = whole(patch.specTarget, 1_000, 200_000, tr("压缩目标", "The compaction target"));
    if ((next.specTarget ?? 0) > specLimits({ specLimit: next.specLimit }).limit) next.specTarget = specLimits({ specLimit: next.specLimit }).limit;
    if (patch.userMessageCap !== undefined) next.userMessageCap = patch.userMessageCap === 0 ? 0 : whole(patch.userMessageCap, 2_000, 1_000_000, tr("消息上限", "The message limit"));
    if (patch.turnTimeoutMin !== undefined) next.turnTimeoutMin = Math.max(1, Math.round(patch.turnTimeoutMin));
    if (patch.hostMemberId !== undefined && patch.hostMemberId !== null) this.member(patch.hostMemberId);
    this.store.saveGroup(next);
    if("dailyTokens" in patch||"deferCheckins" in patch||"workTimeZone" in patch){
      this.checkBudget(groupId);
      for(const w of Object.values(this.loadScheduledWakes())){
        if(!w.deferred||this.store.getMember(w.memberId)?.groupId!==groupId)continue;
        const resumed={...w,at:Date.now(),deferred:false};
        this.saveScheduledWake(w.memberId,resumed);
        this.armScheduledWake(resumed);
      }
    }
    if (patch.coordinateWrites === false && g.coordinateWrites) this.writes.releaseGroup(groupId);
    if (patch.dispatchMode || patch.requireFullSpec !== undefined || patch.specCompact || patch.specLimit !== undefined) this.specSized.delete(groupId);
    if (patch.teamNotes) this.clearPrompts(groupId);
    if (patch.dispatchMode && patch.dispatchMode !== g.dispatchMode) this.system(groupId, undefined, tr(`派活方式改为「${DISPATCH_LABEL[patch.dispatchMode]}」`, `Dispatch mode changed to "${DISPATCH_EN[patch.dispatchMode]}"`));
    if (patch.hostMemberId !== undefined && patch.hostMemberId !== g.hostMemberId) {
      this.system(groupId, undefined, patch.hostMemberId
        ? tr(`主持人改为 ${this.nameOf(patch.hostMemberId)}`, `Host changed to ${this.enName(patch.hostMemberId)}`)
        : tr("群里暂时没有主持人", "The group has no host for now"));
    }
    if (patch.hopLimit !== undefined && next.hopLimit !== g.hopLimit) this.system(groupId, undefined, tr(`AI 互相 @ 的跳数上限改为 ${next.hopLimit}`, `Hop limit for AI-to-AI mentions changed to ${next.hopLimit}`));
    if (patch.autoApprove !== undefined && Boolean(patch.autoApprove) !== Boolean(g.autoApprove)) {
      this.system(
        groupId,
        undefined,
        patch.autoApprove
          ? tr("已打开「全部审批自动通过」：写代码成员的命令、联网、外部工具和 request_approval 除 P0 要求人工确认的范围外都由 Hub 直接批准，每次在群里留一条记录；只读成员的请求仍然等你点。急停会自动关掉它。",
            "Turned on \"Auto-approve everything\": writer members' commands, network access, external tools and request_approval calls are approved by Hub directly (except anything a P0 rule says needs manual approval), and each one is logged in the group. Read-only members' requests still wait for you. Emergency stop turns this off.")
          : tr("已关闭「全部审批自动通过」，之后的审批照常等你点", "Turned off \"Auto-approve everything\"; approvals wait for you again"),
        patch.autoApprove ? "warn" : "info",
      );
    }
    if (patch.wakeHostOnTaskDone !== undefined && Boolean(patch.wakeHostOnTaskDone) !== Boolean(g.wakeHostOnTaskDone)) {
      this.system(
        groupId,
        undefined,
        patch.wakeHostOnTaskDone
          ? tr(`成员完成或卡住任务时会叫醒主持人（每条消息链最多 ${MAX_HOST_TASK_WAKES} 次）`, `The host will be woken when a member finishes or gets blocked on a task (up to ${MAX_HOST_TASK_WAKES} times per thread)`)
          : tr("成员完成或卡住任务时不再叫醒主持人", "The host will no longer be woken when a member finishes or gets blocked on a task"),
      );
    }
    if (patch.hostCollect !== undefined && (patch.hostCollect !== false) !== (g.hostCollect !== false)) {
      this.system(
        groupId,
        undefined,
        patch.hostCollect !== false
          ? tr(`主持人 @ 的成员都回复后，Hub 会把回复交回主持人接着推进（每条消息链最多 ${MAX_HOST_COLLECT_WAKES} 次）`, `Once the members the host mentioned have all replied, Hub hands the replies back to the host to keep going (up to ${MAX_HOST_COLLECT_WAKES} times per thread)`)
          : tr("主持人 @ 的成员回复后不再自动叫回主持人；成员要 @ 主持人它才会醒", "The host is no longer woken automatically after the members it mentioned reply; members have to @ the host to wake it"),
      );
    }
    this.emit({ type: "group", group: next });
    return next;
  }

  async archiveGroup(groupId: string): Promise<void> {
    if(this.background.list(groupId).some(j=>!j.ended))throw Error('请先停止后台任务再归档');
    const g = this.group(groupId);
    for (const m of this.store.listMembers(groupId)) {
      const r = this.runners.get(m.id);
      if (!r) continue;
      await r.dispose({ keepWriterWorktree: false });
      this.mcp.revokeToken(r.token);
      this.runners.delete(m.id);
    }
    const next: Group = { ...g, graphEnabled:false, status: "archived" };
    this.store.saveGroup(next);
    this.emit({ type: "group", group: next });
    this.research.clear(groupId);
    await this.graphs.clear(groupId);
  }

  async pickDirectory(): Promise<string | null> {
    return this.opts.pickDirectory ? this.opts.pickDirectory() : null;
  }

  async inspectDirectory(dir: string): Promise<DirectoryInfo> {
    if (!dir.trim()) return { exists: false, gitAvailable: await hasGit(), isGit: false, fileCount: 0, uncommitted: 0 };
    return inspectDirectory(dir.trim());
  }

  readonly tables=new TableEngine();

  readonly workflows=new Workflows(this.tables);
  private async localWorkflow(ev:GroupEvent,body:string){
    const {groupId,topicId}=ev,root=this.group(groupId).rootDir;
    const key="workflow.v1:"+groupId+":"+topicId;
    const last=this.store.getSetting<{root:string;body:string;id:number}>(key);
    const replay=body==="重跑上次流程";
    const query=replay?(last?.root===root?last.body:""):body;
    const steps=compileWorkflow(query);
    const lookup=/^对比任务引用 \S+ 和 \S+[，,]查 T-\d+[。]?$/.test(body);
    if(!steps&&!lookup&&!replay&&!body.startsWith("执行流程："))return false;
    const current=()=>{
      if(this.closed)return false;
      const g=this.store.getGroup(groupId),t=this.store.getTopic(topicId);
      const msg=this.store.getEvent(ev.id)?.payload as MessagePayload|undefined;
      return !!g&&g.rootDir===root&&!g.frozen&&!g.requireFullSpec&&g.foldedSpecVersion===undefined&&g.status==="active"&&t?.groupId===groupId&&!t.memberIds&&!t.discussionId&&
        !!msg&&!msg.recalledAt&&msg.text===body&&!this.store.importantRules(groupId).text.trim()&&!coreRules(g.teamNotes,topicId).length;
    };
    try{
      if(lookup){
        const evidence=await this.workflows.reference(groupId,root,body);
        if(!evidence)throw Error();
        if(current())this.system(groupId,topicId,evidence);
        return true;
      }
      if(!steps||replay&&(!last||!this.store.getEvent(last.id)||(this.store.getEvent(last.id)?.payload as MessagePayload)?.recalledAt))throw Error();
      const r=await this.workflows.run(groupId,root,steps);
      if(!current())return true;
      const attachments=this.saveAttachments(groupId,[{name:"workflow-"+ev.id+".json",mime:"application/json",data:Buffer.from(r.json)},{name:"report-"+ev.id+".md",mime:"text/markdown",data:Buffer.from(r.md)}]);
      if(!replay&&(this.store.getSetting<{id:number}>(key)?.id??0)<ev.id)this.store.setSetting(key,{root,body,id:ev.id});
      this.appendEvent({groupId,topicId,memberId:null,kind:"system",payload:{text:"[本地流程] "+r.summary+"。详见附件。发送“重跑上次流程”可更新。",level:"info",attachments},rootId:ev.id,hops:0});
    }catch{
      if(current())this.system(groupId,topicId,!steps&&replay?"当前话题没有可复用的流程。":"本地流程未完成。请检查步骤语法、文件路径、格式或输入版本，未发布部分结果。");
    }
    return true;
  }
  private async localTable(ev:GroupEvent,plan:Plan){
    const {groupId,topicId}=ev,root=this.group(groupId).rootDir;
    const current=()=>{
      if(this.closed)return false;
      const g=this.store.getGroup(groupId),topic=this.store.getTopic(topicId);
      const message=this.store.getEvent(ev.id)?.payload as MessagePayload|undefined;
      return !!g&&g.rootDir===root&&!g.frozen&&g.status==="active"&&topic?.groupId===groupId&&!topic.memberIds&&!topic.discussionId&&
        !!message&&!message.recalledAt&&message.text===(ev.payload as MessagePayload).text&&
        !this.store.importantRules(groupId).text.trim()&&!coreRules(g.teamNotes,topicId).length;
    };
    try{
      const result=await this.tables.run(groupId,root,plan);
      if(!current())return;
      const notice=this.observeTable(groupId,topicId,"",root,plan,result);
      const csv=tableCSV(result);
      const attachments=plan.exportCSV||result.values.length>12?this.saveAttachments(groupId,[{name:"summary-"+ev.id+".csv",mime:"text/csv",data:Buffer.from(csv)}]):undefined;
      const text=plan.scalar?result.values[0]![0]!:"[本地统计] "+result.rows+" 行，"+result.values.length+" 组，来源 SHA256 "+result.version.slice(0,12)+"。"+(result.values.length>12?"完整结果见附件。":"\n"+JSON.stringify([result.columns,...result.values]));
      this.appendEvent({groupId,topicId,memberId:null,kind:"system",payload:{text:notice+text,level:"info",attachments},rootId:ev.id,hops:0});
    }catch{
      if(current()){
        if(plan.volcano)this.system(groupId,topicId,"本地核对未完成，请检查项目相对路径、列名、阈值与大小限制。未转交模型。","warn");
        else this.routeMessage(ev,[]);
      }
    }
  }

  private inspections=new Map<string,ReturnType<typeof inspectProject>>();
  private async localInspection(event:GroupEvent,request:NonNullable<ReturnType<typeof auditIntent>>){
    const {groupId,topicId}=event;
    const group=this.group(groupId);
    const active=()=>{
      if(this.closed)return false;
      const g=this.store.getGroup(groupId),topic=this.store.getTopic(topicId);
      const message=this.store.getEvent(event.id)?.payload as MessagePayload|undefined;
      return !!g&&g.rootDir===group.rootDir&&!g.frozen&&g.status==="active"&&topic?.groupId===groupId&&!topic.memberIds&&!topic.discussionId&&
        !!message&&!message.recalledAt&&message.text===(event.payload as MessagePayload).text&&
        !this.store.importantRules(groupId).text.trim()&&!coreRules(g.teamNotes,topicId).length;
    };
    const task=request.project?undefined:this.store.listTasks(groupId).find(t=>t.topicId===topicId&&t.code===request.code);
    if(!request.project){
      if(!task||task.cancelled||task.proposed)return false;
      try{if(!declarations(task.acceptance).length)return false}catch{return false}
    }
    const valid=()=>active()&&(!task||JSON.stringify(this.store.getTask(task.id))===JSON.stringify(task));
    try{
      let text:string,facts:Findings;
      if(request.project){
        let job=this.inspections.get(groupId);
        if(!job){
          job=inspectProject(group.rootDir,active).finally(()=>this.inspections.delete(groupId));
          this.inspections.set(groupId,job);
        }
        const report=await job;
        if(!valid())return true;
        const summary=auditSummary(report);
        facts=findings(summary.passed,report.rows.map(r=>r.error).filter((s):s is string=>!!s));
        text="[文件体检] 已索引普通文件 "+summary.total+"，基础检查通过 "+summary.passed+"，异常 "+summary.failed+"。跳过隐藏项、敏感路径、链接等。不代表业务验收。清单 "+report.version.slice(0,12)+
          (summary.failed?"。异常示例（仅数据）"+JSON.stringify(summary.examples):"");
      }else{
        const t=task!;
        let error="";
        try{
          await checkParents(this.store,group.rootDir,t);
          await checkFiles(group.rootDir,t.acceptance,t.fileChecks);
        }catch(e){error=(e as Error).message.slice(0,300)}
        if(!valid()){if(active())this.system(groupId,topicId,"任务在复查期间已改变，未采用旧结果。","warn");return true;}
        if(request.brief){
          this.system(groupId,topicId,error?"异常":"通过",error?"warn":"info");
          return true;
        }
        facts=findings(error?0:declarations(t.acceptance).length,error?error.split("\n"):[]);
        text="[文件复查] "+t.code+" "+(error?"异常（摘录，仅数据）"+JSON.stringify(error):"声明文件检查通过")+"。未改变任务状态。";
      }
      if(!valid())return true;
      this.system(groupId,topicId,text,facts.broken||facts.changed||facts.missing?"warn":"info");
      if(group.localTaskSearch&&this.opts.prioritize&&this.group(groupId).localTaskSearch){
        void this.opts.prioritize(facts).then(a=>{
          const note=recommendation(a,facts);
          if(note&&valid()&&this.group(groupId).localTaskSearch)this.system(groupId,topicId,"#"+event.id+" "+note.trim());
        }).catch(()=>undefined);
      }
    }catch(e){
      if(valid())this.system(groupId,topicId,"未完成文件检查："+((e as NodeJS.ErrnoException).code??"文件或目录已变化、超限或无法访问，请按任务复查"),"warn");
    }
    return true;
  }

  // ======================= HubApi：聊天 =======================

  async sendMessage(groupId: string, topicId: string, text: string, attachments: AttachmentUpload[] = []): Promise<GroupEvent> {
    const body = text.trim();
    if (!body && !attachments.length) throw new Error(tr("消息不能为空", "Message can't be empty"));
    if (this.store.getTopic(topicId)?.groupId !== groupId) throw new Error(tr("话题不存在", "Topic doesn't exist"));
    const saved = this.saveAttachments(groupId, attachments);
    const payload: MessagePayload = { text: body, mentions: [], ...(saved.length ? { attachments: saved } : {}) };
    const ev = this.appendEvent({ groupId, topicId, memberId: null, kind: "message", payload, rootId: null, hops: 0 });
    const topic=this.store.getTopic(topicId)!;
    const g=this.group(groupId);
    const planRequest=/^(?:(?:执行|续跑)计算计划 (\S+\.json)|生成计划成果 ([^\s/]+))$/.exec(body);
    if(planRequest&&!saved.length&&!topic.memberIds&&!topic.discussionId&&!g.frozen&&g.status==="active"&&!g.requireFullSpec&&g.foldedSpecVersion===undefined&&!this.store.importantRules(groupId).text.trim()&&!coreRules(g.teamNotes,topicId).length){
      try{await this.compute(groupId,topicId,planRequest[1]??"crew-plan.json",120,undefined,()=>{
        const msg=this.store.getEvent(ev.id)?.payload as MessagePayload|undefined;
        return msg?.text===body&&!msg.recalledAt&&!this.store.importantRules(groupId).text.trim()&&!coreRules(this.group(groupId).teamNotes,topicId).length;
      },planRequest[2])}catch(e){if(!this.closed)this.system(groupId,topicId,"计算计划未启动："+String(e).slice(0,240),"warn")}
      return ev;
    }
    if(!saved.length && !topic.memberIds && !topic.discussionId && !g.frozen && g.status==="active" &&
        !body.includes("@") && body.length<=440 && /对比文档|任务引用|执行流程：|重跑上次流程|spec|规格书|项目规格|项目文件|T-\d+|\.[ct]sv/i.test(body) &&
        !this.store.importantRules(groupId).text.trim() && !coreRules(g.teamNotes,topicId).length){
      if(!g.requireFullSpec&&g.foldedSpecVersion===undefined&&/对比文档|任务引用|执行流程：|重跑上次流程/.test(body)&&await this.localWorkflow(ev,body))return ev;
      const calculation=tablePlan(body);
      if(calculation&&!g.requireFullSpec&&g.foldedSpecVersion===undefined){await this.localTable(ev,calculation);return ev;}
      const inspection=auditIntent(body);
      if(inspection&&await this.localInspection(ev,inspection))return ev;
      let answer:string|undefined;
      if(/T-\d+/i.test(body))answer=taskStatus(body,this.store.listTasks(groupId).filter(t=>t.topicId===topicId));
      if(!answer && !g.requireFullSpec && g.foldedSpecVersion===undefined && /spec|规格书|项目规格/i.test(body)){
        const source=readSpec(g.rootDir);
        answer=directLookup(body,source,specVersion(source));
      }
      if(answer){
        this.system(groupId,topicId,answer);
        return ev;
      }
    }
    if (!saved.length && /^\/(?:spec|查规格)(?:\s|$)/i.test(body)) {
      const source = readSpec(this.group(groupId).rootDir);
      const reply = localSpec(body, source, specVersion(source));
      this.system(groupId, topicId, reply ?? tr("未找到唯一的单行字段。用 /spec 日期、地点 查询，或 @成员 核对原文。", "Expected unique single-line fields. Try /spec date,place or ask a member to review."), reply ? "info" : "warn");
    } else this.routeMessage(ev, []);
    return this.store.getEvent(ev.id) ?? ev;
  }

  async openAttachment(path: string, reveal = false): Promise<void> {
    const p = resolve(path);
    const rel = relative(this.attachmentsRoot(), p);
    if (!rel || rel.startsWith("..") || resolve(this.attachmentsRoot(), rel) !== p) throw new Error(tr("只能打开群里上传的附件", "Only attachments uploaded to a group can be opened"));
    if (!existsSync(p)) throw new Error(tr("附件已经不在了", "The attachment no longer exists"));
    if (!this.opts.openPath) throw new Error(tr("当前环境不能打开文件", "Opening files isn't supported here"));
    await this.opts.openPath(p, reveal);
  }

  async captureWindow(): Promise<AttachmentUpload> {
    if (!this.opts.captureWindow) throw new Error(tr("当前环境不能截图", "Screenshots aren't supported here"));
    const data = await this.opts.captureWindow();
    return { name: tr(`群窗口截图 ${stamp()}.png`, `Group window ${stamp()}.png`), mime: "image/png", data };
  }

  // ======================= 网页预览与截图 =======================

  async openPreview(url: string): Promise<void> {
    if (!this.opts.openPreview) throw new Error(tr("当前环境不能打开预览窗口", "The preview window isn't supported here"));
    await this.opts.openPreview(checkWebUrl(url));
  }

  async capturePage(url: string): Promise<AttachmentUpload> {
    if (!this.opts.capturePage) throw new Error(tr("当前环境不能截网页", "Web page screenshots aren't supported here"));
    const u = new URL(checkWebUrl(url));
    const data = await this.opts.capturePage(u.toString());
    return { name: tr(`网页截图 ${u.hostname}${u.port ? `-${u.port}` : ""} ${stamp()}.png`, `Web page ${u.hostname}${u.port ? `-${u.port}` : ""} ${stamp()}.png`), mime: "image/png", data };
  }

  /** 成员用 capture_page 截本机网页：图存进群附件，发一张图片卡，告诉它图在哪 */
  private async memberCapturePage(who: Identity, args: { url: string; title?: string }): Promise<string> {
    const r = this.runnerOf(who);
    const url = checkWebUrl(args.url);
    if (!isLocalUrl(url)) throw new Error("只能截本机的网页（localhost、127.0.0.1）；外网页面请用你自己的工具");
    const shot = await this.capturePage(url);
    const [att] = this.saveAttachments(r.member.groupId, [shot]);
    const req = r.turn?.req;
    const ev = this.appendEvent({
      groupId: r.member.groupId,
      topicId: req?.topicId ?? this.mainTopic(r.member.groupId).id,
      memberId: r.member.id,
      kind: "artifact",
      payload: { type: "image", title: args.title?.trim() || tr(`网页截图：${url}`, `Screenshot: ${url}`), path: att!.path, note: url },
      rootId: req?.rootId ?? null,
      hops: req?.hops ?? 1,
    });
    return `截图已发到群里（#${ev.id}）。图片文件：${att!.path}（要看画面就用读文件 / 看图的工具打开这个 PNG）`;
  }

  // ======================= 成员的端口和新工作区 =======================

  /** 写代码成员的端口段：全局分配（跨群不撞），成员离群时收回 */
  portBaseOf(m: Member): number | undefined {
    if (m.permissionTier === "readonly" || m.removed) return undefined;
    const slots = this.store.getSetting<Record<string, number>>("portSlots") ?? {};
    let slot = slots[m.id];
    if (slot === undefined) {
      const used = new Set(Object.values(slots));
      slot = 0;
      while (used.has(slot)) slot++;
      this.store.setSetting("portSlots", { ...slots, [m.id]: slot });
    }
    return PORT_START + slot * PORT_BLOCK;
  }

  private releasePortSlot(memberId: string): void {
    const slots = this.store.getSetting<Record<string, number>>("portSlots");
    if (!slots || slots[memberId] === undefined) return;
    const { [memberId]: _drop, ...rest } = slots;
    this.store.setSetting("portSlots", rest);
  }

  async prepareWorktree(m: Member, cwd: string): Promise<void> {
    const g = this.group(m.groupId);
    const port = this.portBaseOf(m);
    const script = g.worktreeSetup?.trim();
    if (script) this.system(g.id, undefined, tr(`正在给 ${m.name} 准备新工作区：运行「${script}」…`, `Preparing a new workspace for ${m.name}: running "${script}"…`));
    const r = await setupWorktree(g.rootDir, cwd, { copy: g.worktreeCopy ?? DEFAULT_WORKTREE_COPY, port, script, env: port !== undefined ? portEnv(port) : {} });
    const parts: string[] = [];
    if (r.copied.length) parts.push(tr(`从项目目录复制了 ${r.copied.join("、")}${r.portRewritten.length ? `（${r.portRewritten.join("、")} 里的 PORT 改成了它自己的 ${port}）` : ""}`,
      `copied ${r.copied.join(", ")} from the project folder${r.portRewritten.length ? ` (PORT in ${r.portRewritten.join(", ")} changed to its own ${port})` : ""}`));
    if (r.script) parts.push(r.script.ok ? tr(`「${script}」跑完了`, `"${script}" finished`) : tr(`「${script}」没跑成功`, `"${script}" failed`));
    if (!parts.length) return;
    const failed = r.script && !r.script.ok;
    const tailOut = failed && r.script!.output ? `\n${r.script!.output.slice(-800)}` : "";
    this.system(g.id, undefined, tr(`${m.name} 的新工作区准备好了：${parts.join("；")}${tailOut}`, `${m.name}'s new workspace is ready: ${parts.join("; ")}${tailOut}`), failed ? "warn" : "info");
  }

  async cleanupWorktrees(groupId: string): Promise<WorktreeCleanup> {
    const g = this.group(groupId);
    if (g.useGit === false) throw new Error(tr("这个群不用 git 仓库，没有 worktree 要清理", "This group doesn't use a git repository, so there are no worktrees to clean up"));
    const out: WorktreeCleanup = { removed: [], kept: [] };
    for (const wt of await listProjectWorktrees(g.rootDir)) {
      const m = this.store.getMember(wt.memberId);
      const who = m ? tr(`${m.name}${wt.kind === "ro" ? "（只读副本）" : ""}`, `${m.name}${wt.kind === "ro" ? " (read-only copy)" : ""}`) : tr("已删除的成员", "Deleted member");
      const other = m && m.groupId !== groupId ? this.store.getGroup(m.groupId) : undefined;
      if (other && other.status === "active" && !m!.removed) {
        out.kept.push({ path: wt.path, who, reason: tr(`是群「${other.name}」的`, `belongs to group "${other.name}"`) });
        continue;
      }
      const r = m && !m.removed && m.groupId === groupId ? this.runners.get(m.id) : undefined;
      const check = () => worktreeBusyReason(g.rootDir, wt);
      const remove = () => removeWorktree(g.rootDir, wt.path);
      let why: string | null;
      try {
        if (r) why = await r.releaseWorktree(wt.path, check, remove);
        else {
          why = await check();
          if (!why) await remove();
        }
      } catch (e) {
        why = tr(`删不掉：${e instanceof Error ? e.message : String(e)}`, `couldn't delete: ${e instanceof Error ? e.message : String(e)}`);
      }
      if (why) out.kept.push({ path: wt.path, who, reason: why });
      else out.removed.push({ path: wt.path, who });
    }
    const lines = [
      out.removed.length
        ? tr(`清掉了 ${out.removed.length} 个用完的工作区：${out.removed.map((x) => x.who).join("、")}（分支都留着，下次叫醒时会重新建）`,
          `Cleaned up ${out.removed.length} unused ${out.removed.length === 1 ? "workspace" : "workspaces"}: ${out.removed.map((x) => x.who).join(", ")} (branches are kept; they'll be recreated on the next wake)`)
        : tr("没有可以清的工作区", "No workspaces to clean up"),
      ...(out.kept.length ? [tr(`留着 ${out.kept.length} 个：${out.kept.map((x) => `${x.who}（${x.reason}）`).join("；")}`, `Kept ${out.kept.length}: ${out.kept.map((x) => `${x.who} (${x.reason})`).join("; ")}`)] : []),
    ];
    this.system(groupId, undefined, lines.join("\n"));
    return out;
  }

  // ======================= 交接 =======================

  /** 要交接的任务：指定了就用指定的，否则是它手上没做完的 */
  private handoffTasks(from: Member, taskIds: string[] | undefined): Task[] {
    const open = this.store.listTasks(from.groupId).filter((t) => t.ownerId === from.id && t.status !== "done" && !t.proposed && !t.cancelled && !t.waitingForDeps && !(t.reviewerId && t.status === "review"));
    if (!taskIds) return open;
    return taskIds.map((id) => {
      const t = open.find((x) => x.id === id || x.code === id);
      if (!t) throw new Error(tr(`${from.name} 手上没有进行中的任务 ${id}`, `${from.name} has no open task ${id}`));
      return t;
    });
  }

  async handOff(input: HandOffInput): Promise<void> {
    const from = this.member(input.fromId);
    const to = this.member(input.toId);
    if (from.id === to.id) throw new Error(tr("不能交接给自己", "A member can't hand off to itself"));
    if (from.groupId !== to.groupId) throw new Error(tr("只能交接给同一个群里的成员", "You can only hand off to a member of the same group"));
    if (from.removed || to.removed) throw new Error(tr("成员已经不在群里了", "That member is no longer in the group"));
    const g = this.group(from.groupId);
    if (g.frozen) throw new Error(tr("群已急停，先解除再交接", "The group is under emergency stop. Unfreeze it before handing off"));
    const tasks = this.handoffTasks(from, input.taskIds);
    for (const t of tasks) this.taskPlan(g.id, t.topicId, to.id, [], this.liveReviewer(t));
    const topicId = tasks[0]?.topicId ?? this.mainTopic(g.id).id;
    if (input.askFrom) {
      const r = this.runners.get(from.id);
      if (!r) throw new Error(tr(`${from.name} 现在没法叫醒`, `${from.name} can't be woken right now`));
      const codes = tasks.map((t) => t.code).join("、");
      const codesEn = tasks.map((t) => t.code).join(", ");
      const ev = this.system(g.id, topicId, tr(`你请 ${from.name} 写交接说明，准备把${codes ? ` ${codes} ` : "手上的活"}交给 ${to.name}`, `You asked ${from.name} to write a handoff summary before handing ${codesEn || "its work"} off to ${to.name}`));
      r.wake({
        kind: "task",
        topicId,
        reason: [
          `用户要你把手上的工作交接给 ${to.name}${codes ? `（${codes}）` : ""}。`,
          `调用 hand_off 工具：to 填「${to.name}」${codes ? `，task_codes 填 ${JSON.stringify(tasks.map((t) => t.code))}` : ""}，summary 里写清楚：做到哪了、还差什么、改过哪些文件、踩过的坑和要注意的地方。`,
          "交接之后不要再改文件，写完这一轮就结束。",
        ].join("\n"),
        rootId: ev.id,
        hops: 1,
        triggerEventId: null,
      });
      return;
    }
    // 你直接交接：它这一轮还在跑就先打断，免得两边同时改
    const fr = this.runners.get(from.id);
    if (fr?.busy) await fr.interrupt().catch(() => undefined);
    this.doHandOff(from, to, this.handoffTasks(from, tasks.map((t) => t.id)), input.note ?? "", "user", topicId);
  }

  /** 真正的交接：改派任务、在群里留记录、带着交接包叫醒下一位 */
  private doHandOff(from: Member, to: Member, tasks: Task[], note: string, by: "user" | "member", topicId: string): void {
    const g = this.group(from.groupId);
    const now = Date.now();
    for (const t of tasks) {
      if (t.waitingForDeps || (this.liveReviewer(t) && t.status === "review")) throw new Error(tr(`${t.code} 正等待前置任务或验收，请先交接其他任务`, `${t.code} is waiting on prerequisite tasks or review. Hand off the other tasks first`));
      this.taskPlan(g.id, t.topicId, to.id, [], this.liveReviewer(t));
    }
    for (const t of tasks) {
      const next: Task = { ...t, ownerId: to.id, updatedAt: now };
      if (!this.liveReviewer(t)) delete next.reviewerId;
      this.store.saveTask(next);
      this.emit({ type: "task", task: next });
    }
    const codes = tasks.map((t) => `${t.code}「${t.title}」`).join("、");
    const codesEn = tasks.map((t) => `${t.code} "${t.title}"`).join(", ");
    const ev = this.system(g.id, topicId, tr(`${by === "user" ? "你让 " : ""}${from.name} 把${codes || "手上的工作"}交接给了 ${to.name}${note.trim() ? "（附交接说明）" : ""}`,
      `${by === "user" ? "At your request, " : ""}${from.name} handed ${codesEn || "its work"} off to ${to.name}${note.trim() ? " (with a handoff summary)" : ""}`));

    const updates = this.store.listEvents(g.id, { topicId, kinds: ["task_update"], limit: 300 }).reverse();
    const deliverables = this.store.listEvents(g.id, { topicId, kinds: ["artifact"], limit: 100 })
      .filter((e) => e.memberId === from.id).slice(-5)
      .map((e) => `- #${e.id} ${clip((e.payload as ArtifactPayload).title, 120)}`);
    // 不跨话题搬运其他成员看不到的消息。
    const said = this.store
      .listEvents(g.id, { topicId, kinds: ["message"], limit: 400 })
      .filter((e) => e.memberId === from.id && !(e.payload as MessagePayload).recalledAt)
      .slice(-HANDOFF_RECENT)
      .map((e) => `- ${clip((e.payload as MessagePayload).text.replace(/\s+/g, " "), 300)}`);
    const lines = [
      `${from.name} 把手上的工作交接给你${codes ? `：${codes}` : ""}。`,
      note.trim() ? `交接说明（${by === "user" ? "用户写的" : `${from.name} 写的`}）：\n${note.trim()}` : `${from.name} 没写交接说明，先看下面它最近的发言和群聊记录了解进度。`,
      ...(tasks.length
        ? ["这些任务现在归你：", ...tasks.map((t) => `- ${t.code}「${t.title}」（${t.status}）${t.acceptance ? `，验收条件：${t.acceptance}` : ""}`)]
        : []),
      ...tasks.flatMap((t) => {
        const last = updates.find((e) => (e.payload as TaskUpdatePayload).taskId === t.code);
        const progress = (last?.payload as TaskUpdatePayload | undefined)?.note;
        return [
          ...(t.scopeGlobs.length ? [`${t.code} 范围：${t.scopeGlobs.join("、")}`] : []),
          ...(progress ? [`${t.code} 最新进展 #${last!.id}：${clip(progress, 400)}`] : []),
          ...(t.reviewerId ? [`验收人：${this.nameOf(t.reviewerId)}，上次反馈：${t.feedback ?? "暂无"}`] : []),
        ];
      }),
      ...(deliverables.length ? ["同话题近期产物（按编号核对）：", ...deliverables] : []),
      ...(said.length ? [`${from.name} 最近在群里说的：`, ...said] : []),
      `从停下的地方接着做，开工时用 update_task 把任务标为 doing。${from.removed ? "" : `有不清楚的直接 @${from.name} 问。`}`,
    ];

    const toRunner = this.runners.get(to.id);
    const fromRunner = this.runners.get(from.id);
    const branchCarry = g.useGit !== false && from.permissionTier !== "readonly";
    toRunner?.wake({
      kind: "task",
      topicId,
      reason: lines.join("\n"),
      rootId: ev.id,
      hops: 1,
      triggerEventId: null,
      ...(branchCarry ? { beforeTurn: () => this.carryBranch(from, to, fromRunner, toRunner, topicId) } : {}),
    });
  }

  /**
   * 下一位开跑前：把上一位没提交的改动提交到它的分支，再把这条分支合进下一位的分支。
   * 下一位是只读成员时不合，只告诉它改动在哪条分支上。
   */
  private async carryBranch(from: Member, to: Member, fromRunner: MemberRunner | undefined, toRunner: MemberRunner, topicId: string): Promise<string | undefined> {
    const branch = branchFor(from);
    const rw = fromRunner && !fromRunner.busy ? fromRunner.rw : undefined;
    if (rw) await rw.commitAll(tr(`${from.name}：交接前的改动`, `${from.name}: changes before handoff`)).catch(() => null);
    const g = this.group(from.groupId);
    const exists = await gitRaw(g.rootDir, ["rev-parse", "--verify", "-q", `refs/heads/${branch}`]).then(
      () => true,
      () => false,
    );
    if (!exists) return undefined;
    const pending = await branchDiff(g.rootDir, branch).catch(() => null);
    if (!pending || !pending.files.length) return undefined;
    if (to.permissionTier === "readonly") {
      return `${from.name} 的改动在分支 ${branch} 上，还没合并（${pending.files.length} 个文件）。你是只读成员，可以看它的 diff 卡。`;
    }
    const ws = await toRunner.writerWorkspace();
    if (!ws) return undefined;
    await ws.commitAll(tr(`${to.name}：接手交接前的改动`, `${to.name}: changes before taking over`)).catch(() => null);
    const r = await mergeIntoWorktree(ws.cwd, branch, tr(`接手 ${from.name} 的工作（${branch}）`, `Take over ${from.name}'s work (${branch})`));
    if (r.ok) {
      if (r.already) return undefined;
      this.system(g.id, topicId, tr(`已把 ${from.name} 分支上的改动（${pending.files.length} 个文件）合进 ${to.name} 的分支`, `Merged the changes on ${from.name}'s branch (${pending.files.length} ${pending.files.length === 1 ? "file" : "files"}) into ${to.name}'s branch`));
      return `Hub 已经把 ${from.name} 分支 ${branch} 上的改动合进了你的分支，你的工作目录里已经有这些改动（${pending.files.slice(0, 10).join("、")}${pending.files.length > 10 ? " 等" : ""}）。`;
    }
    this.system(g.id, topicId, tr(`想把 ${from.name} 的改动合进 ${to.name} 的分支时有冲突（${r.conflicts.join("、") || r.error}），已放弃合并`, `Merging ${from.name}'s changes into ${to.name}'s branch hit conflicts (${r.conflicts.join(", ") || r.error}), so the merge was abandoned`), "warn");
    return `注意：想把 ${from.name} 分支 ${branch} 上的改动合进你的分支时有冲突（${r.conflicts.join("、") || "原因见群里"}），已放弃合并，你的工作目录里没有它的改动。先看它的 diff 卡，必要时手动照着改。`;
  }

  private async memberHandOff(who: Identity, args: { to: string; summary: string; task_codes?: string[] }): Promise<string> {
    const r = this.runnerOf(who);
    const from = r.member;
    const to = this.findMemberByName(from.groupId, args.to);
    if (!to) throw new Error(`群里没有叫「${args.to}」的成员`);
    if (to.id === from.id) throw new Error("不能交接给自己");
    if (!args.summary.trim()) throw new Error("summary 不能为空：写清楚做到哪、还差什么");
    const tasks = this.handoffTasks(from, args.task_codes?.length ? args.task_codes : undefined);
    const topicId = tasks[0]?.topicId ?? r.turn?.req.topicId ?? this.mainTopic(from.groupId).id;
    this.doHandOff(from, to, tasks, args.summary, "member", topicId);
    return `已交接给 ${to.name}${tasks.length ? `（${tasks.map((t) => t.code).join("、")}）` : ""}。不要再改文件，这一轮可以结束了。`;
  }

  // ======================= HubApi：手机远程审批 =======================

  private remoteBackend(): RemoteBackend {
    return {
      items: async () => {
        const out: RemoteItem[] = [];
        for (const g of this.store.listGroups()) {
          if (g.status !== "active") continue;
          for (const it of await this.listInbox(g.id)) {
            out.push({
              ...it,
              groupId: g.id,
              groupName: g.name,
              topicName: this.store.getTopic(it.topicId)?.name ?? tr("主线", "Main"),
              memberName: it.memberId ? this.nameOf(it.memberId) : null,
            });
          }
        }
        return out.sort((a, b) => b.createdAt - a.createdAt);
      },
      groups: () =>
        this.store
          .listGroups()
          .filter((g) => g.status === "active")
          .map((g) => ({
            id: g.id,
            name: g.name,
            frozen: g.frozen,
            running: [...this.runners.values()].filter((r) => r.member.groupId === g.id && r.busy).length,
          })),
      decideApproval: (id, d) => this.decideApproval(id, d),
      confirmTask: (id, accept) => this.confirmTask(id, accept),
      emergencyStop: (id) => this.emergencyStop(id),
      log: (groupId, text) => void this.system(groupId, undefined, text),
    };
  }

  private remoteStatus(): RemoteStatus {
    const local = this.opts.remoteHost === "127.0.0.1";
    return { enabled: this.remote.running, urls: local && this.remote.running ? [this.remote.urlFor("127.0.0.1")] : this.remote.urls(), expiresAt: this.remote.expiresAt, port: this.remote.port };
  }

  async getRemoteStatus(): Promise<RemoteStatus> {
    return this.remoteStatus();
  }

  async setRemoteEnabled(enabled: boolean, hours = 8): Promise<RemoteStatus> {
    if (!enabled) {
      await this.remote.stop();
      return this.remoteStatus();
    }
    const h = Math.max(0.25, Math.min(24, Number.isFinite(hours) ? hours : 8));
    // 尽量沿用上次的端口：手机浏览器里的书签和防火墙放行都还能用
    const last = this.store.getSetting<number>("remotePort") ?? 0;
    try {
      await this.remote.start(h, last, this.opts.remoteHost);
    } catch {
      await this.remote.start(h, 0, this.opts.remoteHost);
    }
    this.store.setSetting("remotePort", this.remote.port);
    return this.remoteStatus();
  }

  async rotateRemoteLink(): Promise<RemoteStatus> {
    this.remote.rotate();
    return this.remoteStatus();
  }

  // ======================= HubApi：等你处理 =======================

  async answerUser(eventId: number, text: string): Promise<GroupEvent> {
    const ev = this.store.getEvent(eventId);
    if (!ev || ev.kind !== "message" || ev.memberId === null || !(ev.payload as MessagePayload).toUser) throw new Error(tr("这条不是成员 @你 的消息", "This isn't a message where a member mentioned you"));
    const answer = text.trim();
    if (!answer) throw new Error(tr("回复不能为空", "Reply can't be empty"));
    const m = this.store.getMember(ev.memberId);
    const to = m && !m.removed ? `@${m.name} ` : "";
    const sent = await this.sendMessage(ev.groupId, ev.topicId, tr(`${to}回 #${ev.id}：${answer}`, `${to}re #${ev.id}: ${answer}`));
    const cur = this.store.getEvent(ev.id);
    if (cur) this.patchEvent(cur.id, { ...(cur.payload as MessagePayload), userReply: answer, userAckAt: (cur.payload as MessagePayload).userAckAt ?? Date.now() });
    return sent;
  }

  async ackInbox(groupId: string, eventIds?: number[]): Promise<void> {
    this.group(groupId);
    const ids = eventIds?.length ? eventIds : (await this.listInbox(groupId)).filter((i) => i.kind === "mention" || i.kind === "notice").map((i) => i.eventId!);
    const now = Date.now();
    for (const id of ids) {
      const e = this.store.getEvent(id);
      if (!e || e.groupId !== groupId || !["message", "system", "task_update"].includes(e.kind)) continue;
      const p = e.payload as { userAckAt?: number };
      if (!p.userAckAt) this.patchEvent(e.id, { ...(e.payload as object), userAckAt: now } as EventPayload);
    }
  }

  /**
   * 你在话题里回了话：只消掉你回的那条 @你，别的照样留着。
   * 写了 #编号就消那几条；没写编号但 @ 了成员，消那位成员最近一条；都没有就消这个话题里最近的一条。
   */
  private ackUserMentions(reply: GroupEvent, text: string, mentionedIds: string[]): void {
    const pending = this.store.pendingMentions(reply.groupId, reply.topicId, reply.id);
    if (!pending.length) return;
    const refs = new Set([...text.matchAll(/#(\d+)/g)].map((m) => Number(m[1])));
    let hit = pending.filter((e) => refs.has(e.id));
    if (!hit.length) {
      if (mentionedIds.length) {
        for (const id of new Set(mentionedIds)) {
          const last = pending.filter((e) => e.memberId === id).pop();
          if (last) hit.push(last);
        }
      } else hit = [pending[pending.length - 1]!];
    }
    const now = Date.now();
    for (const e of hit) this.patchEvent(e.id, { ...(e.payload as MessagePayload), userAckAt: now });
  }

  async listInbox(groupId: string): Promise<InboxItem[]> {
    this.group(groupId);
    const items: InboxItem[] = [];
    const tasks = this.store.listTasks(groupId);
    // 成员 @ 你的（7 天内）和通知（任务完成、卡住、出错，24 小时内），点过知道了的不再列
    const now = Date.now();
    for (const e of this.store.listInboxEvents(groupId, "notices")) {
      if (e.kind === "message") {
        const p = e.payload as MessagePayload;
        if (!p.toUser || p.userAckAt || p.recalledAt || now - e.createdAt > INBOX_MENTION_DAYS * 86_400_000) continue;
        const text = p.text.replace(/\s+/g, " ").trim();
        items.push({ kind: "mention", key: `m${e.id}`, eventId: e.id, topicId: e.topicId, memberId: e.memberId, createdAt: e.createdAt, title: clip(text, 120), ...(text.length > 120 ? { detail: clip(text.slice(120), 300) } : {}), ...(p.options?.length ? { options: p.options } : {}) });
        continue;
      }
      if (now - e.createdAt > INBOX_NOTICE_HOURS * 3_600_000) continue;
      if (e.kind === "system") {
        const p = e.payload as SystemPayload;
        if (p.level !== "error" || p.userAckAt) continue;
        items.push({ kind: "notice", key: `n${e.id}`, eventId: e.id, topicId: e.topicId, memberId: null, createdAt: e.createdAt, title: clip(p.text, 160) });
      } else {
        const p = e.payload as TaskUpdatePayload;
        if (!e.memberId || (p.status !== "done" && p.status !== "blocked") || p.userAckAt) continue;
        const t = this.findTask(groupId, p.taskId, tasks);
        items.push({
          kind: "notice",
          key: `n${e.id}`,
          eventId: e.id,
          topicId: e.topicId,
          memberId: e.memberId,
          createdAt: e.createdAt,
          title: tr(`${p.taskId}${t ? `「${t.title}」` : ""} ${p.status === "done" ? "做完了" : "卡住了"}`, `${p.taskId}${t ? ` "${t.title}"` : ""} ${p.status === "done" ? "is done" : "is blocked"}`),
          ...(p.note ? { detail: clip(p.note, 300) } : {}),
        });
      }
    }
    for (const e of this.store.listInboxEvents(groupId, "cards")) {
      if (e.kind === "approval") {
        const p = e.payload as ApprovalPayload;
        if (p.decision) continue;
        items.push({
          kind: "approval",
          key: `a${e.id}`,
          eventId: e.id,
          topicId: e.topicId,
          memberId: e.memberId,
          createdAt: e.createdAt,
          title: p.safeSummary ?? approvalSummary(p.action, p.source === "mcp" ? "" : p.detail),
          ...(p.source === "mcp" ? { detail: p.detail.slice(0, 300) } : {}),
        });
      } else {
        const p = e.payload as ArtifactPayload;
        if (p.type !== "diff" || p.mergedAt || p.supersededBy || p.mergedWith) continue;
        items.push({
          kind: "diff",
          key: `d${e.id}`,
          eventId: e.id,
          topicId: e.topicId,
          memberId: e.memberId,
          createdAt: e.createdAt,
          title: p.title,
          ...(p.stat ? { detail: p.stat.split("\n").pop()?.trim() } : {}),
          ...(p.mergeCheck === "conflict" ? { conflict: true } : {}),
        });
      }
    }
    for (const t of tasks) {
      if (!t.proposed || t.cancelled) continue;
      items.push({
        kind: "task",
        key: `t${t.id}`,
        taskId: t.id,
        topicId: t.topicId,
        memberId: t.assignedBy,
        createdAt: t.createdAt,
        title: tr(`${t.code}「${t.title}」${t.ownerId ? `派给 ${this.nameOf(t.ownerId)}` : ""}`, `${t.code} "${t.title}"${t.ownerId ? ` → ${this.enName(t.ownerId)}` : ""}`),
        ...(t.acceptance ? { detail: tr(`验收条件：${t.acceptance}`, `Acceptance criteria: ${t.acceptance}`) } : {}),
      });
    }
    for (const d of this.store.listDiscussions(groupId)) {
      if (d.status !== "done" || !d.conclusion || d.adoptedAt) continue;
      items.push({
        kind: "conclusion",
        key: `c${d.id}`,
        discussionId: d.id,
        topicId: d.topicId,
        memberId: null,
        createdAt: d.createdAt,
        title: tr(`讨论「${d.question.slice(0, 60)}」有结论了`, `Discussion "${d.question.slice(0, 60)}" has a conclusion`),
        detail: d.conclusion.slice(0, 300),
      });
    }
    return items.sort((a, b) => b.createdAt - a.createdAt);
  }

  async listMilestones(groupId: string): Promise<Milestone[]> {
    this.group(groupId);
    return collectMilestones({
      events: this.store.listEvents(groupId, { kinds: ["artifact"] }),
      tasks: this.store.listTasks(groupId),
      discussions: this.store.listDiscussions(groupId),
    });
  }

  // ======================= HubApi：文件区 =======================

  /** 文件区能看的根：项目目录（相对路径按它解析）、成员工作区、这个群的附件 */
  private fileRoots(groupId: string): string[] {
    const g = this.group(groupId);
    return [g.rootDir, workspaceRoot(), join(this.attachmentsRoot(), groupId)];
  }

  /** 群里所有的产物卡和附件，新的在前 */
  async listGroupFiles(groupId: string): Promise<GroupFileItem[]> {
    this.group(groupId);
    const items: GroupFileItem[] = [];
    for (const e of this.store.fileEvents(groupId)) {
      if (e.kind === "artifact") {
        const p = e.payload as ArtifactPayload;
        items.push({
          eventId: e.id,
          source: "artifact",
          type: p.type,
          title: p.title,
          path: p.path,
          memberId: e.memberId,
          topicId: e.topicId,
          createdAt: e.createdAt,
          ...(p.note ? { note: p.note } : {}),
          ...(p.files ? { files: p.files } : {}),
          ...(p.branch ? { branch: p.branch } : {}),
          ...(p.stat ? { stat: p.stat } : {}),
        });
      } else {
        for (const a of (e.payload as MessagePayload).attachments ?? []) {
          items.push({ eventId: e.id, source: "attachment", title: a.name, path: a.path, memberId: e.memberId, topicId: e.topicId, createdAt: e.createdAt, size: a.size });
        }
      }
    }
    return items.reverse();
  }

  async listProjectDir(groupId: string, relPath: string): Promise<DirEntry[]> {
    return listDir(this.group(groupId).rootDir, relPath);
  }

  async previewGroupFile(groupId: string, path: string): Promise<FilePreview> {
    return previewFile(path, this.fileRoots(groupId));
  }

  /**
   * 群消息里提到的文件路径：解析成真实路径，不存在的给 null。
   * 成员说的相对路径先按它自己的工作目录找（改动多半还在它的分支上），再按项目目录找。
   */
  async resolveMentionedPaths(groupId: string, memberId: string | null, paths: string[]): Promise<(string | null)[]> {
    const g = this.group(groupId);
    const cwd = memberId ? this.runners.get(memberId)?.runtime.cwd : null;
    const bases = [...(cwd ? [cwd] : []), g.rootDir];
    const roots = this.fileRoots(groupId);
    return Promise.all(paths.slice(0, 200).map((p) => (typeof p === "string" ? resolveMentioned(p, bases, roots) : null)));
  }

  async openGroupFile(groupId: string, path: string, reveal = false): Promise<void> {
    const real = await resolveAllowed(path, this.fileRoots(groupId));
    if (!this.opts.openPath) throw new Error(tr("当前环境不能打开文件", "Opening files isn't supported here"));
    await this.opts.openPath(real, reveal);
  }

  /** 附件放在数据库旁边的 attachments 目录：<群>/<时间-随机>/<文件名> */
  private attachmentsRoot(): string {
    return join(this.dataDir(), "attachments");
  }

  /** 数据目录：数据库所在的目录 */
  private dataDir(): string {
    return dirname(resolve(this.opts.dbPath));
  }

  private saveAttachments(groupId: string, uploads: AttachmentUpload[]): Attachment[] {
    if (!uploads.length) return [];
    const { count, fileBytes, totalBytes } = ATTACHMENT_LIMITS;
    const mb = (n: number) => `${Math.round(n / 1024 / 1024)} MB`;
    if (uploads.length > count) throw new Error(tr(`一条消息最多带 ${count} 个附件`, `A message can have at most ${count} attachments`));
    let total = 0;
    for (const u of uploads) {
      if (!(u?.data instanceof Uint8Array)) throw new Error(tr("附件内容无效", "Invalid attachment content"));
      if (u.data.byteLength > fileBytes) throw new Error(tr(`「${u.name}」超过 ${mb(fileBytes)}`, `"${u.name}" is larger than ${mb(fileBytes)}`));
      total += u.data.byteLength;
    }
    if (total > totalBytes) throw new Error(tr(`附件一共超过 ${mb(totalBytes)}`, `Attachments total more than ${mb(totalBytes)}`));
    const dir = join(this.attachmentsRoot(), groupId, `${Date.now()}-${randomUUID().slice(0, 8)}`);
    mkdirSync(dir, { recursive: true });
    const used = new Set<string>();
    return uploads.map((u) => {
      const name = uniqueName(safeFileName(u.name), used);
      const path = join(dir, name);
      writeFileSync(path, u.data);
      return { name, path, size: u.data.byteLength, ...(u.mime ? { mime: u.mime } : {}) };
    });
  }

  async createTopic(groupId: string, name: string, memberIds: string[] | null): Promise<Topic> {
    const n = name.trim().replace(/^#\s*/, "");
    if (!n) throw new Error(tr("话题名不能为空", "Topic name can't be empty"));
    if (this.store.listTopics(groupId).some((t) => t.name === n)) throw new Error(tr(`已经有话题「${n}」了`, `There's already a topic named "${n}"`));
    const t = this.store.saveTopic({ id: randomUUID(), groupId, name: n, memberIds: memberIds?.length ? memberIds : null, createdAt: Date.now() });
    this.emit({ type: "topic", topic: t });
    this.system(groupId, t.id, tr(`话题「${n}」开张，成员：${t.memberIds ? t.memberIds.map((id) => this.nameOf(id)).join("、") : "全员"}`, `Topic "${n}" opened. Members: ${t.memberIds ? t.memberIds.map((id) => this.enName(id)).join(", ") : "everyone"}`));
    return t;
  }

  async addTopicMembers(topicId: string, memberIds: string[]): Promise<Topic> {
    const t = this.store.getTopic(topicId);
    if (!t) throw new Error(tr("话题不存在", "Topic doesn't exist"));
    if (t.discussionId) throw new Error(tr("讨论话题的参与者在发起讨论时定好了，不能再拉人", "A discussion topic's participants are fixed when it starts; you can't add more"));
    if (!t.memberIds) throw new Error(tr("这个话题是全员的，群里的人都在", "Everyone in the group is already in this topic"));
    const g = this.group(t.groupId);
    const active = this.store.listMembers(g.id).filter((m) => !m.removed);
    const add = [...new Set(memberIds)].filter((id) => active.some((m) => m.id === id) && !t.memberIds!.includes(id));
    if (!add.length) throw new Error(tr("选的人都已经在这个话题里了", "Everyone you picked is already in this topic"));
    const wasPrivate = t.memberIds.filter((id) => active.some((m) => m.id === id)).length === 1;
    const next = this.store.saveTopic({ ...t, memberIds: [...t.memberIds, ...add] });
    this.emit({ type: "topic", topic: next });
    const names = add.map((id) => this.nameOf(id)).join("、");
    const host = g.hostMemberId && next.memberIds!.includes(g.hostMemberId) ? this.nameOf(g.hostMemberId) : null;
    const tail = wasPrivate
      ? host
        ? `。这里不再是私聊：不 @ 人的消息交给主持人 ${host}`
        : "。这里不再是私聊：以后要 @ 人才会叫醒"
      : "";
    const tailEn = wasPrivate
      ? host
        ? `. This is no longer a DM: messages without an @ go to the host, ${host}`
        : ". This is no longer a DM: from now on, @ someone to wake them"
      : "";
    this.system(g.id, t.id, tr(`把 ${names} 拉进了话题「${t.name}」：@ 它们时会先看到这个话题之前的记录${tail}`,
      `Added ${add.map((id) => this.enName(id)).join(", ")} to topic "${t.name}". When mentioned, they'll first see the topic's earlier messages${tailEn}`));
    return next;
  }

  async privateTopic(memberId: string): Promise<Topic> {
    const m = this.store.getMember(memberId);
    if (!m || m.removed) throw new Error(tr("成员不在群里", "That member isn't in the group"));
    const topics = this.store.listTopics(m.groupId);
    const found = topics.find((t) => !t.discussionId && t.memberIds?.length === 1 && t.memberIds[0] === m.id);
    if (found) return found;
    let name = tr(`和 ${m.name}`, `DM ${m.name}`);
    for (let i = 2; topics.some((t) => t.name === name); i++) name = tr(`和 ${m.name} ${i}`, `DM ${m.name} ${i}`);
    const t = this.store.saveTopic({ id: randomUUID(), groupId: m.groupId, name, memberIds: [m.id], createdAt: Date.now() });
    this.emit({ type: "topic", topic: t });
    this.system(m.groupId, t.id, tr(`和 ${m.name} 的私聊：这里的消息只有 ${m.name} 看得到，不用 @ 它就会回`, `DM with ${m.name}: only ${m.name} sees messages here, and it replies without an @`));
    return t;
  }

  // ======================= HubApi：成员 =======================

  async addMember(groupId: string, draft: MemberDraft): Promise<Member> {
    const g = this.group(groupId);
    if (g.status !== "active") throw new Error(tr("群已归档", "The group is archived"));
    const m = this.store.saveMember(this.newMember(groupId, draft));
    this.attachRunner(m);
    this.emit({ type: "member", member: m });
    this.system(groupId, undefined, tr(`${this.describeMember(m)} 加入了群`, `${this.describeMember(m)} joined the group`));
    if (m.scopeGlobs.length) this.warnScopeOverlap(groupId, m, m.scopeGlobs);
    return m;
  }

  async updateMember(
    memberId: string,
    patch: Partial<Pick<Member, "name" | "model" | "effort" | "roleIds" | "roleExtra" | "permissionTier" | "inheritPersonalSetup" | "scopeGlobs" | "contextLimit">>,
    opts: { confirmEscalation?: boolean; applyNow?: boolean } = {},
  ): Promise<{ member: Member; needsConfirm: boolean }> {
    const m = this.member(memberId);
    if (m.removed) throw new Error(tr("成员已离群", "That member has left the group"));
    const next: Member = { ...m, ...patch };
    const limit = patch.contextLimit;
    if (limit !== undefined && limit !== 0 && (!Number.isInteger(limit) || limit < 50_000 || limit > 2_000_000)) {
      throw new Error(tr("上下文上限须为 50,000 到 2,000,000 之间的整数，或 0 关闭", "Context limit must be an integer from 50,000 to 2,000,000, or 0 to disable"));
    }
    if (patch.name !== undefined) {
      this.checkName(m.groupId, patch.name, m.id);
      next.name = patch.name.trim();
    }
    let needsConfirm = false;
    const rank = (t: Member["permissionTier"]) => PERMISSION_ORDER.indexOf(t);
    if (patch.roleIds !== undefined) next.roleIds = [...new Set(patch.roleIds)];
    const roleChanged = patch.roleIds !== undefined && !sameRoleIds(next.roleIds, m.roleIds);
    if (roleChanged && patch.permissionTier === undefined) {
      // 切换角色不悄悄提权：几个角色里建议的最高权限比现在高时等你确认；更低时立即降下来
      const suggested = suggestedTierOf(this.rolesByIds(next.roleIds));
      if (suggested && rank(suggested) > rank(m.permissionTier)) {
        // 没确认之前什么都不改：界面确认后带 confirmEscalation 再调一次
        if (!opts.confirmEscalation) return { member: m, needsConfirm: true };
        next.permissionTier = suggested;
      } else if (suggested && rank(suggested) < rank(m.permissionTier)) {
        next.permissionTier = suggested;
      }
    }

    const g = this.group(m.groupId);
    // 勾上主持人：成为群主持人；原主持人去掉主持人这个角色，别的角色留着（只剩它时变回当主持人之前的角色）
    if (roleChanged && next.roleIds.includes("host") && !m.roleIds.includes("host") && g.hostMemberId !== m.id) {
      next.previousRoleIds = m.roleIds;
      const prevHost = g.hostMemberId ? this.store.getMember(g.hostMemberId) : undefined;
      if (prevHost && !prevHost.removed && prevHost.roleIds.includes("host")) {
        const rest = prevHost.roleIds.filter((id) => id !== "host");
        const back: Member = { ...prevHost, roleIds: rest.length ? rest : (prevHost.previousRoleIds ?? []).filter((id) => id !== "host"), previousRoleIds: [] };
        this.store.saveMember(back);
        this.runners.get(back.id)?.updateMember(back);
        this.emit({ type: "member", member: back });
        this.system(g.id, undefined, tr(`${back.name} 不再是主持人，角色变为「${this.roleNames(back.roleIds)}」`, `${back.name} is no longer the host; its role is now "${this.roleNamesEn(back.roleIds)}"`));
      }
      await this.updateGroup(g.id, { hostMemberId: m.id });
    }

    this.store.saveMember(next);
    if (patch.name !== undefined && next.name !== m.name) this.mcp.renameMember(m.id, next.name);
    this.runners.get(m.id)?.updateMember(next, { applyNow: opts.applyNow });
    this.emit({ type: "member", member: next });

    const changes: string[] = [];
    if (next.name !== m.name) changes.push(tr(`改名为 ${next.name}`, `renamed to ${next.name}`));
    if (roleChanged) changes.push(tr(`角色：${this.roleNames(m.roleIds, "手写")} → ${this.roleNames(next.roleIds, "手写")}`, `role: ${this.roleNamesEn(m.roleIds, "custom")} → ${this.roleNamesEn(next.roleIds, "custom")}`));
    else if (next.roleExtra !== m.roleExtra) changes.push(tr("角色补充说明更新了", "role notes updated"));
    if (next.model !== m.model || next.effort !== m.effort) changes.push(tr(`模型：${next.model} · ${next.effort}`, `model: ${next.model} · ${next.effort}`));
    if (next.permissionTier !== m.permissionTier) changes.push(tr(`权限：${PERMISSION_LABEL[m.permissionTier]} → ${PERMISSION_LABEL[next.permissionTier]}`, `permissions: ${PERMISSION_EN[m.permissionTier]} → ${PERMISSION_EN[next.permissionTier]}`));
    if (next.inheritPersonalSetup !== m.inheritPersonalSetup) changes.push(next.inheritPersonalSetup ? tr("改为带上你的插件、MCP 和技能", "now brings your plugins, MCP servers and skills") : tr("改为精简模式（不带你的插件和 MCP）", "switched to lean mode (without your plugins and MCP servers)"));
    if (changes.length) {
      const when = opts.applyNow ? "（立即生效）" : "（下次唤醒时生效）";
      const whenEn = opts.applyNow ? " (effective now)" : " (takes effect on the next wake)";
      this.system(m.groupId, undefined, tr(`${m.name}：${changes.join("；")}${when}${needsConfirm ? `。新角色建议的权限更高，等你确认后才会提权` : ""}`,
        `${m.name}: ${changes.join("; ")}${whenEn}${needsConfirm ? ". The new role suggests higher permissions; they'll be raised only after you confirm" : ""}`));
    }
    if (patch.scopeGlobs) this.warnScopeOverlap(m.groupId, next, next.scopeGlobs);
    return { member: next, needsConfirm };
  }

  async removeMember(memberId: string): Promise<void> {
    const m = this.member(memberId);
    const r = this.runners.get(memberId);
    if (r) {
      await r.dispose({ keepWriterWorktree: false });
      this.mcp.revokeToken(r.token);
      this.runners.delete(memberId);
    }
    const next: Member = { ...m, removed: true };
    this.store.saveMember(next);
    this.releasePortSlot(memberId);
    this.clearScheduledWake(memberId);
    this.emit({ type: "member", member: next });
    const g = this.group(m.groupId);
    if (g.hostMemberId === memberId) await this.updateGroup(g.id, { hostMemberId: null });
    this.system(m.groupId, undefined, tr(`${m.name} 离开了群${m.permissionTier !== "readonly" ? `（它的分支 ${branchFor(m)} 保留着）` : ""}`, `${m.name} left the group${m.permissionTier !== "readonly" ? ` (its branch ${branchFor(m)} is kept)` : ""}`));
  }

  /** 「先不叫醒 / 没有唤醒」提示上的「现在叫醒」：还在等补叫的立刻补叫；已经放弃的直接叫一次 */
  async wakeNow(groupId: string, noticeId: number): Promise<void> {
    const notice = this.store.getEvent(noticeId);
    const w = notice?.kind === "system" ? (notice.payload as SystemPayload).wake : undefined;
    if (!notice || notice.groupId !== groupId || !w) throw new Error(tr("这条提示没有可叫醒的成员", "There's no one to wake from this notice"));
    const g = this.group(groupId);
    if (g.frozen) throw new Error(tr("群已急停冻结，先解除再叫", "The group is frozen; unfreeze it first"));
    const ev = this.store.getEvent(w.eventId);
    const p = ev?.kind === "message" ? (ev.payload as MessagePayload) : undefined;
    if (!ev || !p || p.recalledAt) throw new Error(tr("原消息已经不在了", "The original message is gone"));
    const rootId = ev.rootId ?? ev.id;
    const author = this.nameOf(ev.memberId);
    const pending = w.memberIds.filter((x) => !w.done?.includes(x));
    if (!pending.length) throw new Error(tr("已经叫过了", "They've already been woken"));
    let woke = 0;
    for (const id of pending) {
      const runner = this.runners.get(id);
      const key = `${id}:${rootId}`;
      if (this.deferredWakes.has(key)) {
        this.fireDeferredWake(key, true);
        woke++;
        continue;
      }
      this.markWakeDone(noticeId, id);
      if (!runner || runner.member.removed || runner.hasReceived(ev.id)) continue;
      this.deferredDone.add(key);
      const cur = (this.store.getEvent(ev.id)?.payload as MessagePayload | undefined) ?? p;
      this.patchEvent(ev.id, { ...cur, delivery: { ...(cur.delivery ?? {}), [id]: "queued" } });
      runner.wake({
        kind: "message",
        topicId: ev.topicId,
        reason: `${author} 在 #${ev.id} 里 @ 了你；当时这条消息链的 AI 互相 @ 已达 ${g.hopLimit} 跳上限没有叫醒你，用户让你现在就回应（这条链在你之后只剩 1 跳）`,
        rootId,
        hops: Math.max(0, g.hopLimit - 1),
        triggerEventId: ev.id,
      });
      woke++;
    }
    if (!woke) throw new Error(tr("它们已经看到这条消息了，不用再叫", "They've already seen that message; no need to wake them"));
  }

  /** 提示上这位成员已经叫过了：都叫过就收掉按钮 */
  private markWakeDone(noticeId: number, memberId: string): void {
    const ev = this.store.getEvent(noticeId);
    const p = ev?.kind === "system" ? (ev.payload as SystemPayload) : undefined;
    if (!p?.wake || p.wake.done?.includes(memberId)) return;
    this.patchEvent(noticeId, { ...p, wake: { ...p.wake, done: [...(p.wake.done ?? []), memberId] } });
  }

  async interruptMember(memberId: string): Promise<void> {
    await this.runners.get(memberId)?.interrupt();
  }

  async pauseMember(memberId: string, paused: boolean): Promise<void> {
    const m = this.member(memberId);
    const r = this.runners.get(memberId);
    if (!r) return;
    if (r.paused === paused) return;
    r.setPaused(paused);
    this.system(m.groupId, undefined, paused
      ? tr(`已暂停 ${m.name}：排队的唤醒留着，继续之前不开新的一轮`, `Paused ${m.name}: queued wakes are kept, and no new turn starts until it resumes`)
      : tr(`${m.name} 继续干活`, `${m.name} resumed work`));
  }

  /** 同一份接入配置（同一个 CLI、同一个 CC Switch 线路或 API 地址）共用一份余额 */
  private billingKey(m: Member): string {
    return m.providerId + "|" + this.sessionMode(m).replace(/^(?:inherit|clean):?/, "");
  }

  quotaExhausted(m: Member, message: string, topicId: string): boolean {
    const key = this.billingKey(m);
    const same = this.store.listMembers(m.groupId).filter((x) => !x.removed && this.billingKey(x) === key);
    const fresh = same.filter((x) => {
      const r = this.runners.get(x.id);
      if (!r || r.paused) return false;
      r.setPaused(true);
      return true;
    });
    if (!fresh.length) return false;
    const names = fresh.map((x) => x.name).join("、");
    const why = message.replace(/\s+/g, " ").slice(0, 200);
    this.system(
      m.groupId,
      topicId,
      tr(`${m.name} 用的接入余额或额度不够了（${why}）。已暂停 ${names}，排队的唤醒都留着、不会再白跑；充值或在「模型与接入」换个配置后，在成员卡上点「已暂停」或菜单里的「继续干活」`,
        `${m.name}'s provider is out of balance or quota (${why}). Paused ${fresh.map((x) => x.name).join(", ")}; queued wakes are kept and won't run for nothing. After topping up or switching profiles in Models & providers, click "Paused" on the member card or "Resume" in its menu`),
      "error",
    );
    return true;
  }

  async resetMemberSession(memberId: string): Promise<void> {
    const m = this.member(memberId);
    const r = this.runners.get(memberId);
    if (!r) return;
    await r.resetSession();
    this.system(m.groupId, undefined, tr(`已给 ${m.name} 开新会话：之前的对话不再带着，下次叫醒时它靠群聊记录和 SPEC 接上`, `Started a new session for ${m.name}: the previous conversation is dropped, and on its next wake it catches up from the group chat and SPEC`));
  }

  sessionMode(m: Member): string {
    const mode = m.inheritPersonalSetup ? "inherit" : "clean";
    const api = this.apiStore.get(m.providerId);
    if (api) return mode + ":api:" + specVersion(JSON.stringify([api.id, api.kind, api.baseUrl]));
    const route = ccRoute(m.providerId, !!m.inheritPersonalSetup, this.opts.ccHome, this.personalConfigFiles(m));
    return route ? mode + ":cc:" + route : mode;
  }

  personalConfigFiles(m: Member): string[] {
    return (this.opts.personalConfigFiles ?? personalConfigFiles)(m.providerId);
  }

  contextWindowOf(providerId: string, model: string): number | undefined {
    return this.providerViews.get(providerId)?.models.find((x) => x.id === model)?.contextWindow;
  }

  async cancelQueued(memberId: string, seq: number): Promise<void> {
    this.member(memberId);
    this.runners.get(memberId)?.dropQueue((q) => q.seq === seq);
  }

  async steerMember(memberId: string, topicId: string, text: string): Promise<GroupEvent> {
    const m = this.member(memberId);
    const body = text.trim();
    if (!body) throw new Error(tr("插话不能为空", "Steering message can't be empty"));
    const r = this.runners.get(memberId);
    if (!r || m.removed) throw new Error(tr(`${m.name} 已经不在群里了`, `${m.name} is no longer in the group`));
    const topic = this.store.getTopic(topicId);
    if (!topic || topic.groupId !== m.groupId) throw new Error(tr("话题不存在", "Topic doesn't exist"));
    const ev = this.appendEvent({
      groupId: m.groupId,
      topicId,
      memberId: null,
      kind: "message",
      payload: { text: `@${m.name} ${body}`, mentions: [m.name] },
      rootId: null,
      hops: 0,
    });
    const steered = r.isTurnIn(topicId) && (await r.steer(`用户插话（群消息 #${ev.id}）：${body}`));
    if (steered) return this.patchEvent(ev.id, { text: `@${m.name} ${body}`, mentions: [m.name], steered: true });
    // 塞不进去：当普通 @ 处理，排在它当前这一轮后面
    if (r.busy && r.isTurnIn(topicId)) this.system(m.groupId, topicId, tr(`${m.name} 这轮未接收插话，这句话排在它这一轮之后`, `${m.name} couldn't take the steering message this turn, so it's queued after the current turn`));
    this.routeMessage(ev, [m.name]);
    return this.store.getEvent(ev.id) ?? ev;
  }

  async appendToMessage(eventId: number, text: string, attachments: AttachmentUpload[] = [], to?: string[]): Promise<GroupEvent> {
    const orig = this.store.getEvent(eventId);
    if (!orig || orig.kind !== "message" || orig.memberId !== null) throw new Error(tr("只能给你自己发的消息追加", "You can only add to your own messages"));
    if ((orig.payload as MessagePayload).recalledAt) throw new Error(tr("这条已经撤回了，不能再追加", "This message was recalled, so you can't add to it"));
    const body = text.trim();
    if (!body && !attachments.length) throw new Error(tr("追加的内容不能为空", "The addition can't be empty"));
    const g = this.group(orig.groupId);
    const op = orig.payload as MessagePayload;
    // 默认追加给当初这条消息叫醒的人；to 指定了就只给这些人；正文里 @ 的人也算上
    const original = Object.entries(op.delivery ?? {})
      .filter(([id, s]) => s !== "suppressed" && this.runners.has(id))
      .map(([id]) => id);
    const topic = this.store.getTopic(orig.topicId);
    const members = this.store.listMembers(g.id).filter((m) => !m.removed && (!topic?.memberIds || topic.memberIds.includes(m.id)));
    const labels = new Map([...this.adapters.values()].map((a) => [a.id, a.label]));
    const mentioned = parseMentions(body, mentionTargets(members, labels), [], "all").flatMap((t) => t.memberIds);
    const picked = to ? to.filter((id) => members.some((m) => m.id === id)) : original;
    const targets = [...new Set([...picked, ...mentioned])].filter((id) => this.runners.has(id));
    if (to && !targets.length && original.length) throw new Error(tr("至少选一个要追加给的人", "Pick at least one member to send the addition to"));
    const saved = this.saveAttachments(g.id, attachments);
    const names = targets.map((id) => this.nameOf(id));
    const payload: MessagePayload = {
      text: body,
      mentions: names,
      appendTo: orig.id,
      ...(saved.length ? { attachments: saved } : {}),
    };
    const rootId = orig.rootId ?? orig.id;
    const ev = this.appendEvent({ groupId: g.id, topicId: orig.topicId, memberId: null, kind: "message", payload, rootId, hops: 0 });
    if (!targets.length) {
      this.routeMessage(ev, []);
      return this.store.getEvent(ev.id) ?? ev;
    }
    if (g.frozen) return ev;
    const files = saved.length ? `（附件：${saved.map((a) => a.path).join("、")}）` : "";
    const delivery: Record<string, DeliveryState> = {};
    let steeredAll = true;
    for (const id of targets) {
      const r = this.runners.get(id)!;
      if (r.isHandling(orig.id) && (await r.steer(`用户给 #${orig.id} 追加了补充（群消息 #${ev.id}）：${body}${files}`))) {
        r.noteShown(ev.id);
        delivery[id] = "working";
        continue;
      }
      steeredAll = false;
      delivery[id] = "queued";
      r.wake({
        kind: "message",
        topicId: orig.topicId,
        userDirected: true,
        reason: original.includes(id)
          ? `用户给 #${orig.id} 追加了补充（#${ev.id}），请连同原来的要求一起处理`
          : `用户在 #${ev.id} 里叫了你：这是对 #${orig.id} 的补充，先看 #${orig.id} 原来要做什么（需要时用 read_history 查），再回应`,
        rootId,
        hops: 1,
        triggerEventId: ev.id,
      });
    }
    return this.patchEvent(ev.id, { ...payload, delivery, ...(steeredAll ? { steered: true } : {}) });
  }

  async recallMessage(eventId: number): Promise<GroupEvent> {
    const ev = this.store.getEvent(eventId);
    if (!ev || ev.kind !== "message" || ev.memberId !== null) throw new Error(tr("只能撤回你自己发的消息", "You can only recall your own messages"));
    const p = ev.payload as MessagePayload;
    if (p.recalledAt) throw new Error(tr("这条已经撤回了", "This message was already recalled"));
    const g = this.group(ev.groupId);
    // 先记成已撤回：之后谁再拿提示，看到的都是「已撤回」
    const recalled = this.patchEvent(ev.id, { ...p, recalledAt: Date.now() });
    this.clearPrompts(g.id);
    if (g.teamNotes?.some((n) => n.source === ev.id)) {
      const next = { ...g, teamNotes: g.teamNotes.filter((n) => n.source !== ev.id) };
      this.store.saveGroup(next);
      this.emit({ type: "group", group: next });
    }
    // 撤回的消息算进去：排队里如果只剩撤回过的消息在叫它，就整个丢掉
    const gone = (id: number) => id === ev.id || Boolean((this.store.getEvent(id)?.payload as MessagePayload | undefined)?.recalledAt);
    const stopped: string[] = [];
    const cantSteer: string[] = [];
    let dropped = 0;
    for (const id of Object.keys(p.delivery ?? {})) {
      const r = this.runners.get(id);
      if (!r) continue;
      dropped += r.dropWakesFor(gone);
      if (!r.isHandling(ev.id)) continue;
      const ok = await r.steer(`用户撤回了 #${ev.id}（原来那条不算了）。别再按它做；已经做了一半的先停下，改动先留着别动，需要交代的用 post_message 说一句。`);
      (ok ? stopped : cantSteer).push(r.member.name);
    }
    const parts = [
      dropped ? tr(`${dropped} 个排队的唤醒不再跑`, `${dropped} queued ${dropped === 1 ? "wake was" : "wakes were"} dropped`) : "",
      stopped.length ? tr(`已通知 ${stopped.join("、")} 别再按它做`, `told ${stopped.join(", ")} to stop acting on it`) : "",
      cantSteer.length ? tr(`${cantSteer.join("、")} 正在按它干活，但它的接入方式不能插话，要停的话点它的「打断」`, `${cantSteer.join(", ")} ${cantSteer.length === 1 ? "is" : "are"} working on it, but the provider can't take steering messages; click "Interrupt" to stop it`) : "",
    ].filter(Boolean);
    if (parts.length) this.system(g.id, ev.topicId, tr(`你撤回了 #${ev.id}：${parts.join("；")}`, `You recalled #${ev.id}: ${parts.join("; ")}`), cantSteer.length ? "warn" : "info");
    return this.store.getEvent(ev.id) ?? recalled;
  }

  async previewRoleCard(roleIds: string[], roleExtra: string, memberName: string): Promise<string> {
    const rolePrompt = composeRoleCard(this.rolesByIds(roleIds), roleExtra, memberName || "成员");
    return groupRules({
      id: "preview",
      name: memberName || "成员",
      providerId: "",
      model: "",
      effort: "medium",
      rolePrompt,
      permissionTier: "readonly",
      cwd: "",
      groupMcp: { url: "", token: "" },
    });
  }

  // ======================= HubApi：护栏与审批 =======================

  async emergencyStop(groupId: string): Promise<void> {
    const g = this.group(groupId);
    // 先冻结并关掉自动通过，再拒绝待批的请求；解除冻结不会恢复自动通过
    const frozen: Group = { ...g, frozen: true, autoApprove: false };
    this.store.saveGroup(frozen);
    this.background.cancel(groupId);
    this.store.clearDispatches(groupId);
    this.emit({ type: "group", group: frozen });
    const runners = [...this.runners.values()].filter((r) => r.member.groupId === groupId);
    const busy = runners.filter((r) => r.busy).length;
    // 约好的回来时间、等着交回主持人的回复都作废
    const scheduled = runners.filter((r) => this.clearScheduledWake(r.member.id)).length;
    for (const [id, col] of this.collects) if (col.groupId === groupId) {
      clearTimeout(col.timer);
      this.collects.delete(id);
    }
    await Promise.all(runners.map((r) => r.stop()));
    // 等你批的请求一律拒绝
    for (const e of this.store.listEvents(groupId, { kinds: ["approval"] })) {
      const p = e.payload as ApprovalPayload;
      if (!p.decision) await this.decideApproval(e.id, "deny");
    }
    this.system(
      groupId,
      undefined,
      tr(`急停：已打断 ${busy} 个正在干活的成员，清空了所有排队${scheduled ? `，取消了 ${scheduled} 个约好的回来时间` : ""}，待批的请求一律拒绝。群已冻结，解除前不会唤醒任何成员。${g.autoApprove ? "「全部审批自动通过」已关闭，解除冻结后不会自动恢复。" : ""}`,
        `Emergency stop: interrupted ${busy} working ${busy === 1 ? "member" : "members"}, cleared all queues${scheduled ? `, cancelled ${scheduled} scheduled ${scheduled === 1 ? "check-in" : "check-ins"}` : ""}, and denied all pending requests. The group is frozen; no member will be woken until you unfreeze it.${g.autoApprove ? " \"Auto-approve everything\" was turned off and won't come back on when you unfreeze." : ""}`),
      "warn",
    );
  }

  async unfreeze(groupId: string): Promise<void> {
    const g = this.group(groupId);
    this.store.saveGroup({ ...g, frozen: false });
    this.emit({ type: "group", group: { ...g, frozen: false } });
    this.system(groupId, undefined, tr("已解除冻结，成员可以被唤醒了", "Unfrozen. Members can be woken again"));
    this.specSized.delete(groupId);
    this.resumeTaskFlow(groupId, true);
  }

  /**
   * 解冻或软件重启后接上任务流程：前置已完成的放行；提交了验收、验收人却没在跑也没排队的，重新叫验收人。
   * （急停清空了排队、软件关掉时收尾的 afterWork 也跑不到，这两种情况都会卡住）
   */
  private resumeTaskFlow(groupId: string, unfreezing = false): void {
    const g = this.store.getGroup(groupId);
    if (!g || g.status !== "active" || g.frozen) return;
    const rows = this.store.dispatches(groupId);
    for (const row of rows) {
      const t = this.store.getTask(row.taskId);
      const runner = this.runners.get(row.memberId);
      if (!t || t.groupId !== groupId || !runner || runner.member.groupId !== groupId ||
          t.cancelled || t.proposed || t.waitingForDeps || t.status === "done" ||
          (row.review ? t.status !== "review" || t.reviewerId !== row.memberId :
            t.ownerId !== row.memberId || (t.status === "review" && t.reviewerId))) {
        this.store.removeDispatch(row.id);
        continue;
      }
      if (row.started) {
        this.system(groupId, t.topicId, tr(
          `${t.code} 上次已交给 ${runner.member.name}，退出前未确认本轮结束。请核对工作日志和产物，未自动重跑。`,
          `${t.code} was sent to ${runner.member.name} before shutdown. Check logs and outputs before retrying. It was not replayed.`), "warn");
        this.store.removeDispatch(row.id);
      } else if (row.review) {
        this.wakeReviewer(t);
      } else if (row.reason) {
        runner.wake({ kind: "task", taskId: t.id, topicId: t.topicId, rootId: row.rootId,
          hops: row.hops, triggerEventId: null, reason: row.reason });
      } else {
        this.wakeTaskOwner(t, t.feedback ? "恢复返工：" + t.feedback : "恢复未送达的派工", null, 1);
      }
    }
    if (unfreezing) {
      const restored = new Set(rows.map(row => row.taskId));
      for (const t of this.store.listTasks(groupId)) {
        if (t.status !== "review" || !t.reviewerId || t.cancelled || t.proposed || t.waitingForDeps || restored.has(t.id)) continue;
        this.store.queueDispatch(t, t.reviewerId, true);
        this.wakeReviewer(t);
      }
    }
    this.releaseReady(groupId);
  }

  async decideApproval(eventId: number, decision: "allow" | "deny"): Promise<void> {
    const ev = this.store.getEvent(eventId);
    if (!ev || ev.kind !== "approval") throw new Error(tr("审批卡不存在", "Approval card doesn't exist"));
    const p = ev.payload as ApprovalPayload;
    if (p.decision) return;
    this.patchEvent(eventId, { ...p, decision, decidedAt: Date.now() });
    const open = this.approvalTurns.get(eventId);
    if (open) {
      this.approvalTurns.delete(eventId);
      open.runner.approvalClosed(open.token);
    }
    const cli = this.cliApprovals.get(eventId);
    if (cli) {
      this.cliApprovals.delete(eventId);
      cli.runner.session?.respondApproval(cli.requestId, decision);
    }
    const mcp = this.mcpApprovals.get(eventId);
    if (mcp) {
      this.mcpApprovals.delete(eventId);
      mcp(decision);
    }
  }

  // ======================= HubApi：任务与产物 =======================

  private nextTaskCode(groupId: string): string {
    const n = this.store.listTasks(groupId).reduce((max, t) => Math.max(max, Number(t.code.replace(/\D/g, "")) || 0), 0);
    return `T-${n + 1}`;
  }

  /** 任务的验收人还在群里、也在任务的话题里时返回它；离群或被移出话题返回 undefined */
  private liveReviewer(t: Task): string | undefined {
    if (!t.reviewerId) return undefined;
    const m = this.store.getMember(t.reviewerId);
    const topic = this.store.getTopic(t.topicId);
    return m && !m.removed && (!topic?.memberIds || topic.memberIds.includes(m.id)) ? m.id : undefined;
  }

  /** 只引用已存在的任务，依赖边永远指向更早的节点，不会成环。 */
  private taskPlan(groupId: string, topicId: string, ownerId: string | null, refs: string[] = [], reviewer?: string): Partial<Task> {
    const topic = this.store.getTopic(topicId);
    if (!topic || topic.groupId !== groupId) throw new Error(tr("话题不属于这个群", "The topic isn't in this group"));
    const members = this.store.listMembers(groupId).filter((m) => !m.removed);
    const check = (id: string) => {
      if (!members.some((m) => m.id === id) || (topic.memberIds && !topic.memberIds.includes(id)))
        throw new Error(tr("负责人和验收人必须在当前话题里", "The owner and reviewer must be in this topic"));
    };
    if (ownerId) check(ownerId);
    const plan: Partial<Task> = {};
    if (reviewer) {
      const id = members.find((m) => m.id === reviewer)?.id ?? this.findMemberByName(groupId, reviewer)?.id;
      if (!id || !ownerId || id === ownerId) throw new Error(tr("请选择与负责人不同的验收人", "Pick a reviewer other than the owner"));
      check(id);
      plan.reviewerId = id;
    }
    if (refs.length) {
      const tasks = this.store.listTasks(groupId);
      const deps = refs.map((ref) => {
        const d = this.findTask(groupId, ref, tasks);
        if (!d || d.cancelled) throw new Error(tr(`前置任务 ${ref} 不存在或已取消`, `Prerequisite task ${ref} doesn't exist or was cancelled`));
        return d;
      });
      plan.dependsOn = [...new Set(deps.map((d) => d.id))];
      plan.waitingForDeps = deps.some((d) => d.proposed || d.status !== "done");
    }
    return plan;
  }

  private releaseReady(groupId: string): void {
    const g = this.group(groupId);
    if (g.frozen || g.status !== "active") return;
    const tasks = this.store.listTasks(groupId);
    const done = new Set(tasks.filter((t) => !t.proposed && !t.cancelled && t.status === "done").map((t) => t.id));
    for (const t of tasks) {
      if (!t.waitingForDeps || t.cancelled || t.proposed || !t.dependsOn?.every((id) => done.has(id))) continue;
      const deliver=()=>{
      if(this.closed)return;
      const current=this.store.getTask(t.id);
      if(!current?.waitingForDeps||current.cancelled||current.updatedAt!==t.updatedAt||this.group(groupId).frozen||this.group(groupId).status!=='active')return;
      const next = { ...t, waitingForDeps: false, updatedAt: Date.now() };
      this.store.saveTask(next, true);
      this.emit({ type: "task", task: next });
      const ev = this.system(groupId, t.topicId, tr(`${t.code} 前置条件已满足${t.ownerId ? "，派给 " + this.nameOf(t.ownerId) : "，等待指派"}`, `${t.code}'s prerequisites are done${t.ownerId ? "; assigned to " + this.enName(t.ownerId) : "; waiting for an owner"}`));
      this.applyTaskScope(next);
      const results = tasks.filter((d) => d.topicId === t.topicId && t.dependsOn!.includes(d.id)).map((d) => d.code + (d.evidence ? " " + clip(d.evidence, 400) : ""));
      this.wakeTaskOwner(next, `前置条件已满足（${results.join("、")}）`, ev.id, 1);
      };
      if(tasks.some(p=>t.dependsOn?.includes(p.id)&&(p.fileChecks?.length||p.parentVersions)))
        void checkParents(this.store,g.rootDir,t).then(deliver).catch(e=>{
          if(!this.closed)this.system(groupId,t.topicId,t.code+" 前置文件校验失败："+String(e),"warn");
        });
      else deliver();
    }
  }

  async checkQueuedReview(task:Task,current:()=>boolean){
    const g=this.group(task.groupId);
    const allowed=()=>current()&&!this.closed&&this.group(g.id).dispatchMode==="auto"&&
      !this.group(g.id).frozen&&this.group(g.id).rootDir===g.rootDir&&
      !this.store.importantRules(g.id).text.trim()&&!coreRules(this.group(g.id).teamNotes,task.topicId).length;
    if(!task.fileChecks?.length||!task.ownerId||!task.reviewerId||task.status!=="review"||!allowed())return true;
    const unchanged=()=>current()&&!this.closed&&JSON.stringify(this.store.getTask(task.id))===JSON.stringify(task);
    try{
      await checkParents(this.store,g.rootDir,task);
      await checkFiles(g.rootDir,task.acceptance,task.fileChecks);
    }catch(e){
      if(!unchanged())return false;
      if(!allowed()||!/ENOENT|ENOTDIR|文件版本已改变|空文件|指定版本不符|已换版|中央目录缺失|文件头或结尾无效|ZIP 容器头无效|表格为空/.test((e as Error).message))return true;
      const reviewRounds=(task.reviewRounds??0)+1;
      const feedback="排队期间提交文件或依赖未通过复查。先核实版本和来源，保留外部改动，必要时申请审批，修复后重新提交独立验收。";
      const next:Task={...task,status:"blocked",feedback,reviewRounds,updatedAt:Date.now()};
      delete next.fileChecks;delete next.parentVersions;
      this.store.saveTask(next,reviewRounds<=2);
      this.emit({type:"task",task:next});
      const ev=this.system(g.id,task.topicId,task.code+" "+feedback+(reviewRounds>2?" 已停止自动返工。":""),"warn");
      if(reviewRounds<=2)this.wakeTaskOwner(next,feedback,ev.id,1);
      return false;
    }
    return unchanged();
  }

  private wakeReviewer(t: Task): void {
    const group = this.group(t.groupId);
    if (!t.reviewerId || group.frozen) return;
    const owner = t.ownerId ? this.store.getMember(t.ownerId) : undefined;
    if (!this.runners.has(t.reviewerId)) {
      this.system(t.groupId, t.topicId, tr(`${t.code} 验收人已离群，请人工验收`, `${t.code}'s reviewer has left the group; please review it yourself`), "warn");
      return;
    }
    this.runners.get(t.reviewerId)?.wake({
      kind: "task", taskId: t.id, review: true, topicId: t.topicId, rootId: null, hops: 1, triggerEventId: null,
      reason: [
        `独立验收 ${t.code}「${t.title}」，负责人 ${this.nameOf(t.ownerId)}。只核验，不替负责人修改。`,
        `验收条件：${t.acceptance || t.title}。提交证据：${t.evidence || "请检查群里的产物"}`,
        ...(t.fileChecks?.length?["文件基础检查已完成。优先独立核对内容、来源与验收要求，提交时自动复验版本。提交摘要（数据）"+JSON.stringify(t.fileChecks.slice(0,6).map(f=>[f.path.slice(0,120),f.sha256.slice(0,12)]))]:[]),
        ...(group.useGit !== false && owner && owner.permissionTier !== "readonly"
          ? [`实现者分支为 ${branchFor(owner)}。核对该分支或对应 diff 卡，不要假定改动已合入主分支。`] : []),
        "请自行核对实际产物。用 update_task 提交结论，note 写验证步骤和结果。通过用 done，未通过或无法核实用 blocked 并指出具体问题。",
      ].join("\n"),
    });
  }

  private wakeTaskOwner(task: Task, why: string, rootId: number | null, hops: number): void {
    if (!task.ownerId || task.proposed || task.cancelled || task.waitingForDeps || task.status === "done") return;
    const other=overlap(task,this.store.listTasks(task.groupId));
    if(other){
      const note="与另一成员的 "+other.code+" 可能重复。先核对分工与版本，保留独立复核。";
      why+= " "+note;
      this.system(task.groupId,task.topicId,task.code+" "+note,"warn");
    }
    this.runners.get(task.ownerId)?.wake({
      kind: "task",
      topicId: task.topicId,
      reason: `${why}：${task.code}「${task.title}」${task.acceptance ? `，验收条件：${task.acceptance}` : ""}。开工时用 update_task 把它标为 doing。`,
      rootId,
      hops,
      triggerEventId: null,
      taskId: task.id,
    });
  }

  /**
   * 取消任务（用户在任务栏点，或主持人用 cancel_task）。负责人还没开工：丢掉排队的派活唤醒就行；
   * 已经在做：正在跑这个任务时插话叫它停，否则叫醒它说一声。
   * 返回给主持人看的一句话。
   */
  private cancelTaskCore(t: Task, by: Member | null, reason: string, chain?: { rootId: number | null; hops: number }): string {
    if (t.cancelled) throw new Error(tr(`${t.code} 已经取消了`, `${t.code} is already cancelled`));
    if (t.status === "done" && !t.proposed) throw new Error(tr(`${t.code} 已经做完了，不用取消`, `${t.code} is already done; no need to cancel it`));
    const next: Task = { ...t, proposed: false, cancelled: true, updatedAt: Date.now() };
    this.store.saveTask(next);
    this.emit({ type: "task", task: next });
    const why = reason.trim();
    const ev = this.system(t.groupId, t.topicId, tr(`${by ? `${by.name} ` : "你"}取消了任务 ${t.code}「${t.title}」${why ? `：${why}` : ""}`, `${by ? by.name : "You"} cancelled task ${t.code} "${t.title}"${why ? `: ${why}` : ""}`));
    if (t.waitingForDeps) return `${t.code} 已取消，还没开工`;
    if (t.reviewerId) this.runners.get(t.reviewerId)?.dropQueue((q) => q.taskId === t.id);
    const owner = t.ownerId && !t.proposed && t.ownerId !== by?.id ? this.store.getMember(t.ownerId) : undefined;
    const r = owner && !owner.removed ? this.runners.get(owner.id) : undefined;
    if (!owner || !r) return `${t.code} 已取消`;
    const dropped = r.dropQueue((q) => q.kind === "task" && q.taskId === t.id);
    const running = r.isTurnForTask(t.id);
    // 派活唤醒还没开跑、也没标过进度：它还不知道这个任务，不用再打扰
    if (dropped > 0 && !running && t.status === "todo") return `${t.code} 已取消，${owner.name} 还没开工`;
    const notice = `${by ? `主持人 ${by.name} ` : "用户"}取消了任务 ${t.code}「${t.title}」${why ? `，原因：${why}` : ""}。停下这项工作，不用再给它 update_task；已经做的改动先留着别动，需要交代的用 post_message 说一句。`;
    if (this.group(t.groupId).frozen) return `${t.code} 已取消`;
    void (async () => {
      if (running && (await r.steer(notice))) return;
      r.wake({ kind: "task", topicId: t.topicId, reason: notice, rootId: chain?.rootId ?? ev.id, hops: (chain?.hops ?? 0) + 1, triggerEventId: null });
    })();
    return `${t.code} 已取消，已通知 ${owner.name} 停下`;
  }

  async cancelTask(taskId: string, reason = ""): Promise<void> {
    const t = this.store.getTask(taskId);
    if (!t) throw new Error(tr("任务不存在", "Task doesn't exist"));
    this.cancelTaskCore(t, null, reason);
  }

  async createTask(
    groupId: string,
    input: Parameters<HubApi["createTask"]>[1],
  ): Promise<Task> {
    const title = input.title.trim();
    if (!title) throw new Error(tr("任务标题不能为空", "Task title can't be empty"));
    const now = Date.now();
    const task: Task = {
      id: randomUUID(),
      groupId,
      topicId: input.topicId,
      code: this.nextTaskCode(groupId),
      title,
      ownerId: input.ownerId,
      status: "todo",
      acceptance: input.acceptance.trim(),
      scopeGlobs: input.scopeGlobs,
      ...this.taskPlan(groupId, input.topicId, input.ownerId, input.dependsOn, input.reviewerId),
      assignedBy: null,
      proposed: false,
      createdAt: now,
      updatedAt: now,
    };
    declarations(task.acceptance);
    if(!task.waitingForDeps&&task.dependsOn?.length){
      await checkParents(this.store,this.group(groupId).rootDir,task);
      task.code=this.nextTaskCode(groupId);
    }
    this.store.saveTask(task, true);
    this.emit({ type: "task", task });
    const ev = this.system(groupId, input.topicId, tr(`你建了任务 ${task.code}「${title}」${task.ownerId ? `，派给 ${this.nameOf(task.ownerId)}` : ""}`, `You created task ${task.code} "${title}"${task.ownerId ? ` and assigned it to ${this.enName(task.ownerId)}` : ""}`));
    if (task.ownerId && !task.waitingForDeps) {
      this.applyTaskScope(task);
      if (!this.group(groupId).frozen) this.wakeTaskOwner(task, "用户派给你一个任务", ev.id, 1);
    }
    return task;
  }

  /**
   * 任务带了负责范围：任务进行中算进负责人的范围（diff 按它检查），做完或取消就退出；
   * 不再写进成员本身的设置。这里只做重叠提醒。
   */
  private applyTaskScope(task: Task): void {
    if (!task.ownerId || task.scopeGlobs.length === 0) return;
    const owner = this.store.getMember(task.ownerId);
    if (!owner || owner.permissionTier === "readonly") return;
    this.warnScopeOverlap(task.groupId, owner, task.scopeGlobs, task.topicId);
  }

  private async validateDelivery(t:Task,next:Task) {
    if(next.status!=="done"&&next.status!=="review"){
      delete next.fileChecks;
      delete next.parentVersions;
      return;
    }
    if((t.status==="review"||t.status==="done")&&t.fileChecks?.length&&t.acceptance!==next.acceptance)
      throw Error("请先退回或重新打开，再更改验收文件");
    const root=this.group(t.groupId).rootDir;
    if(next.dependsOn?.length){
      const pins=await checkParents(this.store,root,next);
      if(Object.keys(pins).length)next.parentVersions=pins;
    }
    const rows=await checkFiles(root,next.acceptance,t.fileChecks);
    if(rows.length)next.fileChecks=rows;
    if(root!==this.group(t.groupId).rootDir||JSON.stringify(this.store.getTask(t.id))!==JSON.stringify(t))
      throw Error("验收期间任务或项目已变化，请刷新后重试");
  }

  async updateTask(taskId: string, patch: Parameters<HubApi["updateTask"]>[1]): Promise<Task> {
    const t = this.store.getTask(taskId);
    if (!t) throw new Error(tr("任务不存在", "Task doesn't exist"));
    if (t.cancelled || t.proposed) throw new Error(tr("已取消或待确认的任务不能改派或更改进度", "Cancelled or unconfirmed tasks can't be reassigned or have their status changed"));
    if (patch.dependsOn && patch.dependsOn.length) throw new Error(tr("只能解除已有前置条件，新依赖请在建任务时指定", "You can only remove existing prerequisites; set new ones when creating the task"));
    if (t.waitingForDeps && patch.status && patch.status !== "todo") throw new Error(tr("前置任务还没完成", "Prerequisite tasks aren't done yet"));
    const { reviewerId: reviewerPatch, ...rest } = patch;
    const next: Task = { ...t, ...rest, updatedAt: Date.now() };
    if (t.status === "blocked" && patch.status && patch.status !== "blocked" && (t.reviewRounds ?? 0) > 2) next.reviewRounds = 0;
    const live = this.liveReviewer(t);
    if (patch.ownerId !== undefined && live && t.status === "review") throw new Error(tr("验收中不能改派，请先结束验收", "Can't reassign during review; finish the review first"));
    if (reviewerPatch !== undefined && t.reviewerId && this.runners.get(t.reviewerId)?.hasReviewWake(t.id)) throw new Error(tr("验收人正在核对，等它这一轮结束再换", "The reviewer is checking it now; change reviewers after its turn ends"));
    if (reviewerPatch) {
      if (!next.ownerId) throw new Error(tr("先指派负责人，再选验收人", "Assign an owner before picking a reviewer"));
      next.reviewerId = this.taskPlan(t.groupId, t.topicId, next.ownerId, [], reviewerPatch).reviewerId;
      if (next.reviewerId !== t.reviewerId) next.reviewRounds = 0;
    } else if (reviewerPatch === null || (patch.ownerId !== undefined && !live)) {
      // 不再指定，或者验收人已经离群 / 不在话题里：改派时顺手去掉
      delete next.reviewerId;
    }
    if (patch.ownerId !== undefined) this.taskPlan(t.groupId, t.topicId, next.ownerId, [], next.ownerId ? next.reviewerId : undefined);
    if(patch.acceptance!==undefined)declarations(next.acceptance);
    if((patch.status||patch.acceptance!==undefined)&&(t.fileChecks?.length||declarations(next.acceptance).length||next.dependsOn?.length))
      await this.validateDelivery(t,next);
    this.store.saveTask(next, next.ownerId !== t.ownerId);
    if(next.fileChecks&&next.fileChecks!==t.fileChecks)this.trackChecks(next);
    this.emit({ type: "task", task: next });
    if (patch.status && patch.status !== t.status) {
      this.appendEvent({
        groupId: t.groupId,
        topicId: t.topicId,
        memberId: null,
        kind: "task_update",
        payload: { taskId: t.code, status: patch.status },
        rootId: null,
        hops: 0,
      });
    }
    if (next.status === "done" || patch.dependsOn) this.releaseReady(t.groupId);
    if (reviewerPatch !== undefined && next.reviewerId !== t.reviewerId) {
      this.system(t.groupId, t.topicId, next.reviewerId
        ? tr(`${next.code} 验收人改为 ${this.nameOf(next.reviewerId)}`, `${next.code}'s reviewer changed to ${this.enName(next.reviewerId)}`)
        : tr(`${next.code} 不再指定验收人${next.status === "review" ? "，请你在任务卡上直接验收" : "，负责人做完即算完成"}`, `${next.code} no longer has a reviewer${next.status === "review" ? "; review it yourself on the task card" : "; it's complete once the owner finishes"}`));
    }
    if (next.reviewerId && next.status === "review" && (t.status !== "review" || next.reviewerId !== t.reviewerId)) this.wakeReviewer(next);
    if (patch.ownerId !== undefined && patch.ownerId !== t.ownerId && next.ownerId) {
      const ev = this.system(t.groupId, t.topicId, tr(`${next.code} 改派给 ${this.nameOf(next.ownerId)}`, `${next.code} reassigned to ${this.enName(next.ownerId)}`));
      this.applyTaskScope(next);
      if (!this.group(t.groupId).frozen) this.wakeTaskOwner(next, "用户把一个任务改派给你", ev.id, 1);
    }
    return this.store.getTask(taskId)!;
  }

  async confirmTask(taskId: string, accept: boolean): Promise<void> {
    const t = this.store.getTask(taskId);
    if (!t || !t.proposed) throw new Error(tr("这不是待确认的任务", "This task isn't waiting for confirmation"));
    const next: Task = accept ? { ...t, proposed: false, updatedAt: Date.now() } : { ...t, proposed: false, cancelled: true, updatedAt: Date.now() };
    this.store.saveTask(next, accept);
    this.emit({ type: "task", task: next });
    const ev = this.system(t.groupId, t.topicId, accept
      ? tr(`你确认了 ${t.code}「${t.title}」，${t.waitingForDeps ? "检查前置条件后" : ""}派给 ${this.nameOf(t.ownerId)}`, `You confirmed ${t.code} "${t.title}"; it goes to ${this.enName(t.ownerId)}${t.waitingForDeps ? " once its prerequisites are done" : ""}`)
      : tr(`你撤回了 ${t.code}「${t.title}」`, `You withdrew ${t.code} "${t.title}"`));
    if (accept) {
      if (next.waitingForDeps) return this.releaseReady(t.groupId);
      this.applyTaskScope(next);
      if (!this.group(t.groupId).frozen) this.wakeTaskOwner(next, "主持人提议、用户确认后派给你一个任务", ev.id, 1);
    }
  }

  private diffEvent(eventId: number): { ev: GroupEvent; p: ArtifactPayload } {
    const ev = this.store.getEvent(eventId);
    if (!ev || ev.kind !== "artifact") throw new Error(tr("产物卡不存在", "Artifact card doesn't exist"));
    const p = ev.payload as ArtifactPayload;
    if (p.type !== "diff" || !p.branch) throw new Error(tr("这不是 diff 卡", "This isn't a diff card"));
    return { ev, p };
  }

  async fullArtifactDiff(eventId: number): Promise<{ diff: string; truncated: boolean }> {
    const { ev, p } = this.diffEvent(eventId);
    const cut = (p.diff ?? "").includes("diff 太长");
    // 合并过或被新卡取代：分支已经往前走了，重新取会对不上这张卡，只给卡上的
    if (!cut || p.mergedAt || p.supersededBy || p.mergedWith) return { diff: p.diff ?? "", truncated: cut };
    const info = await branchDiff(this.group(ev.groupId).rootDir, p.branch!);
    const over = info.diff.length > FULL_DIFF_CHARS;
    return { diff: over ? info.diff.slice(0, FULL_DIFF_CHARS) : info.diff, truncated: over };
  }

  async mergeArtifact(eventId: number): Promise<GroupEvent> {
    const { ev, p } = this.diffEvent(eventId);
    if (p.mergedAt) return ev;
    const g = this.group(ev.groupId);
    let mergeCommit: string;
    try {
      mergeCommit = await mergeBranch(g.rootDir, p.branch!, tr(`合并 ${this.nameOf(ev.memberId)}：${p.title}`, `Merge ${this.enName(ev.memberId)}: ${p.title}`));
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      const patched = this.patchEvent(eventId, { ...p, mergeError: msg });
      this.system(g.id, ev.topicId, tr(`合并「${p.title}」失败，仓库已退回合并前的状态：${msg}`, `Merging "${p.title}" failed; the repository was rolled back to its state before the merge: ${msg}`), "error");
      return patched;
    }
    const { mergeError: _drop, revertedAt: _r, revertCommit: _rc, mergeCommitPlain: _mp, ...rest } = p;
    const now = Date.now();
    const patched = this.patchEvent(eventId, { ...rest, mergedAt: now, mergeCheck: "clean", mergeCommit });
    // 合并的是整条分支：同一分支上已有的其他卡也一并进了主分支
    const also = this.store.listEvents(g.id, { kinds: ["artifact"] }).filter((e) => {
      const q = e.payload as ArtifactPayload;
      return e.id !== eventId && q.type === "diff" && q.branch === p.branch && !q.mergedAt;
    });
    for (const e of also) {
      const { mergeError: _d, ...q } = e.payload as ArtifactPayload;
      this.patchEvent(e.id, { ...q, mergedAt: now, mergedWith: eventId, mergeCheck: "clean" });
    }
    const extra = also.length ? `，同一分支上另外 ${also.length} 张改动卡也一起合并了` : "";
    const extraEn = also.length ? `; ${also.length} other diff ${also.length === 1 ? "card" : "cards"} on the same branch were merged too` : "";
    this.system(g.id, ev.topicId, tr(`已合并 ${this.nameOf(ev.memberId)} 的「${p.title}」（分支 ${p.branch}${extra}）`, `Merged ${this.enName(ev.memberId)}'s "${p.title}" (branch ${p.branch}${extraEn})`));
    return patched;
  }

  /** 随这张卡一起合并进来的其他卡（同一分支上的旧卡） */
  private mergedAlong(eventId: number, groupId: string): GroupEvent[] {
    return this.store.listEvents(groupId, { kinds: ["artifact"] }).filter((e) => (e.payload as ArtifactPayload).mergedWith === eventId);
  }

  async undoMerge(eventId: number): Promise<GroupEvent> {
    const { ev, p } = this.diffEvent(eventId);
    if (p.revertedAt) return ev;
    if (!p.mergedAt) throw new Error(tr("这张卡还没合并", "This card hasn't been merged"));
    if (p.mergedWith) throw new Error(tr("这张卡是随另一张卡一起合并的，到那张卡上撤回", "This card was merged along with another card; undo the merge on that card"));
    if (!p.mergeCommit) throw new Error(tr("这张卡是升级前合并的，没记下合并提交，没法一键撤回", "This card was merged before an update and its merge commit wasn't recorded, so it can't be undone with one click"));
    const g = this.group(ev.groupId);
    const sha = await revertCommit(g.rootDir, p.mergeCommit, tr(`撤回合并 ${this.nameOf(ev.memberId)}：${p.title}（群匠）`, `Undo merge ${this.enName(ev.memberId)}: ${p.title} (CrewDesk)`), !p.mergeCommitPlain);
    const now = Date.now();
    const patched = this.patchEvent(eventId, { ...p, revertedAt: now, revertCommit: sha });
    for (const e of this.mergedAlong(eventId, g.id)) this.patchEvent(e.id, { ...(e.payload as ArtifactPayload), revertedAt: now });
    this.system(g.id, ev.topicId, tr(`已撤回合并「${p.title}」：在你的分支上加了一个反向提交 ${sha.slice(0, 7)}，历史没有改写。要找回这些改动，点卡上的「重新合并」`, `Undid the merge of "${p.title}": added a revert commit ${sha.slice(0, 7)} on your branch without rewriting history. To get the changes back, click "Merge again" on the card`));
    return patched;
  }

  async redoMerge(eventId: number): Promise<GroupEvent> {
    const { ev, p } = this.diffEvent(eventId);
    if (!p.revertedAt || !p.revertCommit) throw new Error(tr("这张卡没有撤回过", "This card's merge was never undone"));
    const g = this.group(ev.groupId);
    const sha = await revertCommit(g.rootDir, p.revertCommit, tr(`重新合并 ${this.nameOf(ev.memberId)}：${p.title}（群匠）`, `Merge again ${this.enName(ev.memberId)}: ${p.title} (CrewDesk)`), false);
    const { revertedAt: _a, revertCommit: _b, ...rest } = p;
    const patched = this.patchEvent(eventId, { ...rest, mergeCommit: sha, mergeCommitPlain: true });
    for (const e of this.mergedAlong(eventId, g.id)) {
      const { revertedAt: _c, ...q } = e.payload as ArtifactPayload;
      this.patchEvent(e.id, q);
    }
    this.system(g.id, ev.topicId, tr(`已重新合并「${p.title}」（提交 ${sha.slice(0, 7)}）`, `Merged "${p.title}" again (commit ${sha.slice(0, 7)})`));
    return patched;
  }

  async recheckArtifact(eventId: number): Promise<GroupEvent> {
    const { ev, p } = this.diffEvent(eventId);
    if (p.mergedAt) return ev;
    const g = this.group(ev.groupId);
    const [info, check] = await Promise.all([branchDiff(g.rootDir, p.branch!), mergeCheck(g.rootDir, p.branch!).catch(() => undefined)]);
    const { mergeError: _drop, conflictFiles: _cf, ...rest } = p;
    return this.patchEvent(eventId, {
      ...rest,
      diff: info.diff.length > MAX_DIFF_CHARS ? `${info.diff.slice(0, MAX_DIFF_CHARS)}\n…（diff 太长，已截断）` : info.diff,
      stat: info.stat,
      mergeCheck: check ? (check.clean ? "clean" : "conflict") : "unknown",
      ...(check && !check.clean ? { conflictFiles: check.conflictFiles } : {}),
    });
  }

  // ======================= HubApi：讨论模式 =======================

  /** 存讨论、推给界面，并同步更新讨论卡 */
  private saveDiscussion(d: Discussion): Discussion {
    if ((d.status === "done" || d.status === "stopped") && !d.endCardEventId && d.cardEventId) {
      const end = this.appendEvent({ groupId: d.groupId, topicId: d.topicId, memberId: null, kind: "discussion", payload: discussionPayload(d), rootId: d.cardEventId, hops: 0 });
      d = { ...d, endCardEventId: end.id };
    }
    this.store.saveDiscussion(d);
    this.emit({ type: "discussion", discussion: d });
    for (const id of [d.cardEventId, d.endCardEventId]) if (id && this.store.getEvent(id)) this.patchEvent(id, discussionPayload(d));
    return d;
  }

  async startDiscussion(
    groupId: string,
    input: { parentTopicId: string; question: string; memberIds: string[]; maxRounds: number; order: "round" | "free"; earlyStop?: boolean },
  ): Promise<Discussion> {
    const g = this.group(groupId);
    if (g.status !== "active") throw new Error(tr("群已归档", "The group is archived"));
    if (g.frozen) throw new Error(tr("群处于急停冻结中，先解除再发起讨论", "The group is frozen by emergency stop. Unfreeze it before starting a discussion"));
    const question = input.question.trim();
    if (!question) throw new Error(tr("讨论的问题不能为空", "The discussion question can't be empty"));
    const parent = this.store.getTopic(input.parentTopicId);
    if (!parent || parent.groupId !== groupId) throw new Error(tr("话题不存在", "Topic doesn't exist"));
    if (parent.discussionId) throw new Error(tr("不能在讨论话题里再发起讨论", "You can't start a discussion inside a discussion topic"));
    const memberIds = [...new Set(input.memberIds)];
    if (memberIds.length === 0) throw new Error(tr("至少选一个成员参加讨论", "Pick at least one member for the discussion"));
    for (const id of memberIds) {
      const m = this.member(id);
      if (m.removed || m.groupId !== groupId) throw new Error(tr(`${m.name} 不在这个群里`, `${m.name} isn't in this group`));
    }
    const maxRounds = Math.max(1, Math.min(10, Math.round(input.maxRounds || 1)));
    const order = input.order === "free" ? "free" : "round";
    const earlyStop = input.earlyStop ?? true;

    const id = randomUUID();
    const taken = new Set(this.store.listTopics(groupId).map((t) => t.name));
    const base = tr(`讨论：${clip(question, 16)}`, `Discussion: ${clip(question, 16)}`);
    let name = base;
    for (let i = 2; taken.has(name); i++) name = tr(`${base}（${i}）`, `${base} (${i})`);
    const topic = this.store.saveTopic({ id: randomUUID(), groupId, name, memberIds, discussionId: id, createdAt: Date.now() });
    this.emit({ type: "topic", topic });

    const d: Discussion = {
      id,
      groupId,
      topicId: topic.id,
      parentTopicId: parent.id,
      cardEventId: 0,
      question,
      memberIds,
      order,
      maxRounds,
      earlyStop,
      round: 0,
      status: "running",
      conclusion: null,
      adoptedAt: null,
      createdAt: Date.now(),
    };
    const card = this.appendEvent({ groupId, topicId: parent.id, memberId: null, kind: "discussion", payload: discussionPayload(d), rootId: null, hops: 0 });
    d.cardEventId = card.id;
    this.saveDiscussion(d);
    const host = g.hostMemberId ? this.store.getMember(g.hostMemberId) : undefined;
    this.system(
      groupId,
      topic.id,
      [
        tr(`讨论开始：${question}`, `Discussion started: ${question}`),
        tr(`参加：${memberIds.map((m) => this.nameOf(m)).join("、")}；共 ${maxRounds} 轮，${order === "round" ? "每轮依次发言（后说的能看到前面的）" : "每轮同时发言"}。`,
          `Participants: ${memberIds.map((m) => this.enName(m)).join(", ")}; ${maxRounds} ${maxRounds === 1 ? "round" : "rounds"}, ${order === "round" ? "taking turns each round (later speakers see earlier ones)" : "everyone speaking at once each round"}.`),
        host && !host.removed
          ? tr(`讨论完由主持人 ${host.name} 写结论，你决定是否采纳进 SPEC。`, `When it ends, the host ${host.name} writes a conclusion and you decide whether to adopt it into SPEC.`)
          : tr("群里没有主持人，讨论完不会自动写结论。", "The group has no host, so no conclusion will be written automatically."),
        tr("你随时可以在这里插话，下一轮大家都会看到。", "You can chime in here at any time; everyone will see it next round."),
      ].join("\n"),
    );
    void this.runDiscussion(id).catch((e) => {
      const cur = this.store.getDiscussion(id);
      if (cur && (cur.status === "running" || cur.status === "concluding")) this.saveDiscussion({ ...cur, status: "stopped" });
      this.system(groupId, parent.id, tr(`讨论「${clip(question, 40)}」出错停下了：${e instanceof Error ? e.message : e}`, `Discussion "${clip(question, 40)}" stopped with an error: ${e instanceof Error ? e.message : e}`), "error");
    });
    return d;
  }

  private discussionReason(d: Discussion, round: number): string {
    const names = d.memberIds.map((m) => this.nameOf(m)).join("、");
    return [
      `这是一场讨论（第 ${round}/${d.maxRounds} 轮）。问题：${d.question}`,
      `参加的人：${names}。${d.order === "round" ? "这一轮大家依次发言，排在你前面的人刚说的话你都能看到。" : "这一轮大家同时发言。"}`,
      "只说不做：不要改文件，也不要跑会改东西的命令（可以读代码找依据）。",
      "读完这个话题里前面的发言（包括用户的插话），用 post_message 发言一次：表明立场、给出理由，具体回应你同意或反对的观点。不要 @ 别人，Hub 会按轮次叫人。",
      ...(round === d.maxRounds ? ["这是最后一轮，请给出你的最终立场，以及你能接受的折中。"] : []),
    ].join("\n");
  }

  /** 讨论的轮次在后台一轮一轮推进 */
  private async runDiscussion(id: string): Promise<void> {
    const current = (): Discussion => {
      const x = this.store.getDiscussion(id);
      if (!x) throw new Error(tr("讨论不见了", "The discussion is gone"));
      return x;
    };
    const alive = () => current().status === "running" && !this.group(current().groupId).frozen;
    let d = current();
    for (let r = 1; r <= d.maxRounds && alive(); r++) {
      d = this.saveDiscussion({ ...current(), round: r });
      const participants = d.memberIds.flatMap((m) => {
        const runner = this.runners.get(m);
        return runner ? [runner] : [];
      });
      if (!participants.length) {
        this.system(d.groupId, d.topicId, tr("参加讨论的成员都已经不在群里了", "None of the discussion's participants are in the group anymore"), "warn");
        break;
      }
      const ask = (runner: MemberRunner) =>
        runner.wakeAndWait({ topicId: d.topicId, reason: this.discussionReason(d, r), rootId: d.cardEventId, hops: 1, triggerEventId: null });
      if (d.order === "round") {
        for (const p of participants) {
          if (!alive()) break;
          await ask(p);
        }
      } else {
        await Promise.all(participants.map(ask));
      }
      if (r < d.maxRounds && d.earlyStop && alive() && (await this.checkConsensus(current(), r))) break;
    }

    d = current();
    if (d.status !== "running") return; // 被叫停了
    if (this.group(d.groupId).frozen) {
      this.saveDiscussion({ ...d, status: "stopped" });
      this.system(d.groupId, d.parentTopicId, tr(`急停：讨论「${clip(d.question, 40)}」已停在第 ${d.round} 轮`, `Emergency stop: discussion "${clip(d.question, 40)}" stopped at round ${d.round}`), "warn");
      return;
    }
    const g = this.group(d.groupId);
    const host = g.hostMemberId ? this.runners.get(g.hostMemberId) : undefined;
    if (!host) {
      this.saveDiscussion({ ...d, status: "done" });
      this.system(d.groupId, d.parentTopicId, tr(`讨论「${clip(d.question, 40)}」${d.maxRounds} 轮结束。群里没有主持人，没人写结论；你可以看完讨论话题自己定。`, `Discussion "${clip(d.question, 40)}" finished after ${d.maxRounds} ${d.maxRounds === 1 ? "round" : "rounds"}. The group has no host, so nobody wrote a conclusion; read the discussion topic and decide yourself.`));
      return;
    }

    d = this.saveDiscussion({ ...d, status: "concluding" });
    const before = this.store.latestEventId(d.groupId);
    await host.wakeAndWait({
      topicId: d.topicId,
      reason: `讨论「${d.question}」已经进行完 ${d.maxRounds} 轮。你是主持人：读完这个话题里所有的发言，调用 conclude_discussion 写结论（Markdown，简洁）：共识、仍有的分歧和各方理由、建议写进 SPEC 的决议。不需要再用 post_message 发言。`,
      rootId: d.cardEventId,
      hops: 1,
      triggerEventId: null,
    });

    d = current();
    if (d.status !== "concluding") return; // 已经用 conclude_discussion 写了，或者被叫停
    // 主持人没调用工具：拿它这一轮在讨论话题里的最后一句话当结论
    const said = this.store
      .listEvents(d.groupId, { topicId: d.topicId, afterId: before, kinds: ["message"], limit: 500 })
      .filter((e) => e.memberId === host.member.id)
      .pop();
    const text = said ? (said.payload as MessagePayload).text.trim() : "";
    this.saveDiscussion({ ...d, status: "done", conclusion: text || null });
    this.system(
      d.groupId,
      d.parentTopicId,
      text
        ? tr(`讨论「${clip(d.question, 40)}」结束，${host.member.name} 的总结放在讨论卡上了，等你决定是否采纳`, `Discussion "${clip(d.question, 40)}" is over. ${host.member.name}'s summary is on the discussion card for you to adopt or not`)
        : tr(`讨论「${clip(d.question, 40)}」结束，但 ${host.member.name} 没写出结论`, `Discussion "${clip(d.question, 40)}" is over, but ${host.member.name} didn't write a conclusion`),
      text ? "info" : "warn",
    );
  }

  /**
   * 每轮之后问主持人一次：已经有共识就用 conclude_discussion 提前收场；没有就安静地继续。
   * 返回讨论是否已经结束（写了结论或被叫停）。
   */
  private async checkConsensus(d: Discussion, round: number): Promise<boolean> {
    const g = this.group(d.groupId);
    const host = g.hostMemberId ? this.runners.get(g.hostMemberId) : undefined;
    if (!host) return false;
    this.consensusChecks.add(d.id);
    try {
      await host.wakeAndWait({
        topicId: d.topicId,
        reason: [
          `讨论「${d.question}」第 ${round}/${d.maxRounds} 轮结束。你是主持人，请判断：大家是否已经达成共识，再讨论也不会有新东西？`,
          "- 是：直接调用 conclude_discussion 写结论（共识、仍有的分歧和理由、建议写进 SPEC 的决议），提前收场。",
          "- 否：什么工具都不用调，回一句「继续」就行。不要用 post_message，也不要在这里发表你自己的立场（轮到你发言时再说）。",
        ].join("\n"),
        rootId: d.cardEventId,
        hops: 1,
        triggerEventId: null,
        quiet: true,
      });
    } finally {
      this.consensusChecks.delete(d.id);
    }
    return this.store.getDiscussion(d.id)?.status !== "running";
  }

  async stopDiscussion(discussionId: string): Promise<void> {
    const d = this.store.getDiscussion(discussionId);
    if (!d) throw new Error(tr("讨论不存在", "Discussion doesn't exist"));
    if (d.status !== "running" && d.status !== "concluding") return;
    this.saveDiscussion({ ...d, status: "stopped" });
    for (const r of this.runners.values()) {
      if (r.member.groupId !== d.groupId) continue;
      r.dropQueue((q) => q.topicId === d.topicId);
      if (r.isTurnIn(d.topicId)) await r.interrupt().catch(() => undefined);
    }
    this.system(d.groupId, d.parentTopicId, tr(`你叫停了讨论「${clip(d.question, 40)}」（进行到第 ${d.round}/${d.maxRounds} 轮）`, `You stopped discussion "${clip(d.question, 40)}" (at round ${d.round}/${d.maxRounds})`));
  }

  async adoptConclusion(discussionId: string): Promise<void> {
    const d = this.store.getDiscussion(discussionId);
    if (!d) throw new Error(tr("讨论不存在", "Discussion doesn't exist"));
    if (!d.conclusion) throw new Error(tr("这场讨论还没有结论", "This discussion has no conclusion yet"));
    if (d.adoptedAt) return;
    const g = this.group(d.groupId);
    const path = join(g.rootDir, "SPEC.md");
    const old = existsSync(path) ? readFileSync(path, "utf8") : initialSpec(g.name, g.goal);
    const now = new Date();
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    const entry = `### ${today} ·${clip(d.question, 80)}\n\n${d.conclusion.trim()}\n`;
    writeFileSync(path, appendDecision(old, entry), "utf8");
    this.saveDiscussion({ ...d, adoptedAt: Date.now() });
    const spec = readSpec(g.rootDir);
    this.specSeen.set(g.id, specVersion(spec));
    this.emit({ type: "spec", groupId: g.id, spec });
    if (g.useGit === false) {
      this.system(g.id, d.parentTopicId, tr(`已把讨论「${clip(d.question, 40)}」的结论写进 SPEC.md 的「决议」一节`, `Added the conclusion of discussion "${clip(d.question, 40)}" to the 决议 (Decisions) section of SPEC.md`));
      return;
    }
    let committed = false;
    let why = "";
    try {
      committed = await commitFile(g.rootDir, "SPEC.md", tr(`SPEC：采纳讨论结论「${clip(d.question, 50)}」`, `SPEC: adopt discussion conclusion "${clip(d.question, 50)}"`));
    } catch (e) {
      why = e instanceof Error ? e.message : String(e);
    }
    this.system(
      g.id,
      d.parentTopicId,
      committed
        ? tr(`已把讨论「${clip(d.question, 40)}」的结论写进 SPEC.md 的「决议」一节并提交（只提交了这一个文件）`, `Added the conclusion of discussion "${clip(d.question, 40)}" to the 决议 (Decisions) section of SPEC.md and committed it (only that one file)`)
        : tr(`已把讨论「${clip(d.question, 40)}」的结论写进 SPEC.md 的「决议」一节，但没能提交${why ? `：${why}` : ""}`, `Added the conclusion of discussion "${clip(d.question, 40)}" to the 决议 (Decisions) section of SPEC.md, but couldn't commit it${why ? `: ${why}` : ""}`),
      committed ? "info" : "warn",
    );
  }

  // ======================= HubApi：接入方式与模型 =======================

  async listProviders(): Promise<ProviderView[]> {
    if ([...this.providerViews.values()].some((v) => !v.loaded)) void this.watcher.refresh().catch(() => undefined);
    return [...this.providerViews.values()];
  }

  async refreshModels(providerId?: string): Promise<void> {
    await this.watcher.refresh(providerId);
    await this.refreshCli(providerId);
  }

  /** 读模型列表时各家重新找了本机的 CLI：把用的是哪一份、什么版本放到「模型与接入」上 */
  private async refreshCli(providerId?: string): Promise<void> {
    const targets = this.watched.filter((a) => a.cliInfo && (!providerId || a.id === providerId));
    let changed = false;
    await Promise.all(
      targets.map(async (a) => {
        const info = await a.cliInfo!().catch(() => null);
        const v = this.providerViews.get(a.id);
        if (!v || JSON.stringify(v.cli ?? null) === JSON.stringify(info)) return;
        v.cli = info ?? undefined;
        changed = true;
      }),
    );
    if (changed) this.emit({ type: "providers", providers: [...this.providerViews.values()] });
  }

  async addManualModel(providerId: string, model: { id: string; label?: string }): Promise<void> {
    if (!this.adapters.has(providerId)) throw new Error(tr(`没有接入方式「${providerId}」`, `No provider "${providerId}"`));
    await this.registry.add(providerId, { id: model.id, ...(model.label ? { label: model.label } : {}) });
  }

  async removeManualModel(providerId: string, modelId: string): Promise<void> {
    await this.registry.remove(providerId, modelId);
  }

  async setProviderConcurrency(providerId: string, n: number): Promise<void> {
    if (!this.adapters.has(providerId)) throw new Error(tr(`没有接入方式「${providerId}」`, `No provider "${providerId}"`));
    if (!Number.isInteger(n) || n < MIN_CONCURRENT || n > MAX_CONCURRENT) throw new Error(tr(`同时跑的成员数只能是 ${MIN_CONCURRENT}–${MAX_CONCURRENT}`, `Concurrent members must be ${MIN_CONCURRENT}–${MAX_CONCURRENT}`));
    const all = { ...(this.store.getSetting<Record<string, number>>("concurrency") ?? {}), [providerId]: n };
    this.store.setSetting("concurrency", all);
    const v = this.providerViews.get(providerId);
    if (v) v.maxConcurrent = n;
    this.slots.get(providerId)?.poke();
    this.emit({ type: "providers", providers: [...this.providerViews.values()] });
  }

  // ======================= HubApi：导入的 API 接入 =======================

  private apiMeta(c: ApiProviderConfig): ApiProviderMeta {
    let hint = tr("（未保存）", "(not saved)");
    try {
      if (this.apiStore.hasKey(c.id)) hint = keyHint(this.apiStore.key(c.id));
    } catch {
      hint = tr("（解不开，请重新填）", "(can't be decrypted; enter it again)");
    }
    return {
      vendor: c.vendor,
      kind: c.kind,
      baseUrl: c.baseUrl,
      keyHint: hint,
      maxSteps: c.maxSteps,
      maxOutputTokens: c.maxOutputTokens,
      toolSupport: { ...c.toolSupport },
    };
  }

  private registerApiAdapter(c: ApiProviderConfig): void {
    const id = c.id;
    const adapter = new ApiAdapter({
      config: () => this.apiStore.get(id) ?? c,
      apiKey: () => this.apiStore.key(id),
      host: {
        backend: this.mcp.backend,
        identify: (token) => this.mcp.identify(token),
        readRoots: () => [this.attachmentsRoot()],
      },
      sessionsDir: join(this.dataDir(), "api-sessions"),
      onToolsUnsupported: (model) => {
        const cur = this.apiStore.get(id);
        if (!cur || cur.toolSupport[model] === "no") return;
        this.apiStore.save({ ...cur, toolSupport: { ...cur.toolSupport, [model]: "no" } });
        this.refreshApiView(id);
      },
      ...(this.opts.apiFetch ? { fetch: this.opts.apiFetch } : {}),
      ...(this.opts.apiRetryBaseMs !== undefined ? { retryBaseMs: this.opts.apiRetryBaseMs } : {}),
    });
    this.adapters.set(id, adapter);
    if (!this.watched.some((a) => a.id === id)) this.watched.push(adapter);
    this.providerViews.set(id, { id, label: c.vendor, models: [], loaded: false, maxConcurrent: this.concurrency(id), api: this.apiMeta(c) });
  }

  /** 配置变了：更新界面上的接入信息并重新列模型 */
  private refreshApiView(id: string): void {
    const c = this.apiStore.get(id);
    const v = this.providerViews.get(id);
    if (!c || !v) return;
    v.label = c.vendor;
    v.api = this.apiMeta(c);
    this.emit({ type: "providers", providers: [...this.providerViews.values()] });
    void this.watcher.refresh(id).catch(() => undefined);
  }

  /** 识别和测试用的 Key：这次填的，或者编辑时存着的 */
  private apiKeyFor(input: { baseUrl: string; apiKey?: string; providerId?: string }): string {
    const k = input.apiKey?.trim();
    if (k) {
      if (k.includes("*")) throw new Error(tr("这个 Key 看起来打了码（含 *），请填完整的 Key", "This key looks masked (it contains *). Enter the full key"));
      return k;
    }
    if (input.providerId && isApiProviderId(input.providerId)) {
      const saved = this.apiStore.get(input.providerId);
      if (!saved || !sameApiRoot(saved.baseUrl, input.baseUrl)) throw new Error(tr("接入地址已变化，请重新填写对应站点的 API Key", "The provider URL changed. Enter the API key for the new site"));
      return this.apiStore.key(input.providerId);
    }
    throw new Error(tr("请填 API Key", "Enter an API key"));
  }

  async detectApiProvider(input: ApiDetectInput): Promise<ApiDetectResult> {
    if (!cleanBaseUrl(input.baseUrl ?? "")) throw new Error(tr("请填 Base URL", "Enter a base URL"));
    return detectFormats(input.baseUrl, this.apiKeyFor(input), this.opts.apiFetch);
  }

  async testApiProvider(input: ApiTestInput): Promise<ApiTestResult> {
    if (!cleanBaseUrl(input.baseUrl ?? "")) throw new Error(tr("请填 Base URL", "Enter a base URL"));
    if (!input.model?.trim()) throw new Error(tr("请先选或填一个模型", "Pick or enter a model first"));
    return testConnection(input.kind, sdkBaseUrl(input.kind, input.baseUrl), this.apiKeyFor(input), input.model.trim(), this.opts.apiFetch);
  }

  async saveApiProvider(input: ApiProviderInput): Promise<ProviderView> {
    const vendor = input.vendor?.trim();
    if (!vendor) throw new Error(tr("请给这个接入起个名字（通常是厂商名）", "Give this provider a name (usually the vendor's name)"));
    const base = cleanBaseUrl(input.baseUrl ?? "");
    if (!base) throw new Error(tr("请填 Base URL", "Enter a base URL"));
    if (input.kind !== "openai" && input.kind !== "anthropic") throw new Error(tr("请选择调用格式", "Choose an API format"));
    const models = (input.models ?? []).map((m) => ({ ...m, id: m.id.trim() })).filter((m) => m.id);
    if (!models.length) throw new Error(tr("至少选一个模型（识别不出来时可以手填模型 id）", "Pick at least one model (if none are detected, enter a model id by hand)"));
    const prev = input.id ? this.apiStore.get(input.id) : undefined;
    if (input.id && !prev) throw new Error(tr("这个接入已经不在了", "This provider no longer exists"));
    const key = input.apiKey?.trim() || undefined;
    if (key?.includes("*")) throw new Error(tr("这个 Key 看起来打了码（含 *），请填完整的 Key", "This key looks masked (it contains *). Enter the full key"));
    if (!prev && !key) throw new Error(tr("请填 API Key", "Enter an API key"));
    if (prev && !sameApiRoot(prev.baseUrl, base) && !key) throw new Error(tr("接入地址已变化，请重新填写对应站点的 API Key", "The provider URL changed. Enter the API key for the new site"));
    const changed = prev && (prev.kind !== input.kind || prev.baseUrl !== sdkBaseUrl(input.kind, base));
    if (prev && (changed || key) && [...this.runners.values()].some((r) => r.member.providerId === prev.id && (r.busy || r.runtime.queued)))
      throw new Error(tr("该接入还有运行中或排队的任务，请结束后再更换站点或 Key", "This provider still has running or queued work. Wait for it to finish before changing the site or key"));
    const id = prev?.id ?? `${API_PROVIDER_PREFIX}${randomUUID().slice(0, 8)}`;
    const clampInt = (v: number | undefined, lo: number, hi: number, d: number) => (v === undefined || !Number.isFinite(v) ? d : Math.max(lo, Math.min(hi, Math.round(v))));
    const config: ApiProviderConfig = {
      id,
      vendor,
      kind: input.kind,
      baseUrl: sdkBaseUrl(input.kind, base),
      models: [...new Map(models.map((m) => [m.id, m])).values()],
      maxSteps: clampInt(input.maxSteps ?? prev?.maxSteps, 1, 200, API_DEFAULTS.maxSteps),
      maxOutputTokens: clampInt(input.maxOutputTokens ?? prev?.maxOutputTokens, 0, 200_000, input.kind === "anthropic" ? API_DEFAULTS.maxOutputTokens : 0),
      toolSupport: { ...(changed ? {} : prev?.toolSupport ?? {}), ...(input.toolSupport ?? {}) },
      createdAt: prev?.createdAt ?? Date.now(),
    };
    this.apiStore.save(config, key);
    if (!prev) this.registerApiAdapter(config);
    this.refreshApiView(id);
    await this.watcher.refresh(id).catch(() => undefined);
    return { ...this.providerViews.get(id)! };
  }

  async deleteApiProvider(providerId: string, force = false): Promise<ApiProviderUsage> {
    if (!isApiProviderId(providerId) || !this.apiStore.get(providerId)) throw new Error(tr("只能删除导入的 API 接入", "Only imported API providers can be deleted"));
    const usedBy = this.store
      .listGroups()
      .filter((g) => g.status === "active")
      .flatMap((g) => this.store.listMembers(g.id).filter((m) => !m.removed && m.providerId === providerId).map((m) => ({ groupName: g.name, memberName: m.name })));
    if (usedBy.length && !force) return { deleted: false, usedBy };
    // 还在用它的成员：停掉正在跑的这一轮，之后被叫醒时会提示接入方式不在了
    for (const r of this.runners.values()) if (r.member.providerId === providerId) await r.stop().catch(() => undefined);
    this.apiStore.remove(providerId);
    this.adapters.delete(providerId);
    const i = this.watched.findIndex((a) => a.id === providerId);
    if (i >= 0) this.watched.splice(i, 1);
    this.watcher.forget(providerId);
    this.providerViews.delete(providerId);
    this.emit({ type: "providers", providers: [...this.providerViews.values()] });
    return { deleted: true, usedBy };
  }

  // ======================= HubApi：自定义 ACP 智能体 =======================

  private acpConfigs(): AcpAgentConfig[] {
    return this.store.getSetting<AcpAgentConfig[]>("acpAgents") ?? [];
  }

  private registerAcpAdapter(c: AcpAgentConfig): void {
    const id = c.id;
    const existing = this.adapters.get(id);
    if (existing instanceof AcpAdapter) {
      existing.resetProcess();
    } else {
      const adapter = new AcpAdapter(() => this.acpConfigs().find((x) => x.id === id) ?? c);
      this.adapters.set(id, adapter);
      if (!this.watched.some((a) => a.id === id)) this.watched.push(adapter);
    }
    const prev = this.providerViews.get(id);
    this.providerViews.set(id, {
      id,
      label: c.name,
      models: prev?.models ?? [],
      loaded: prev?.loaded ?? false,
      maxConcurrent: this.concurrency(id),
      acp: { command: c.command, args: [...c.args], models: [...c.models] },
    });
  }

  private cleanAcpInput(input: Pick<AcpAgentInput, "name" | "command" | "args">): { name: string; command: string; args: string[] } {
    const command = input.command?.trim();
    if (!command) throw new Error(tr("请填启动命令（例如 gemini）", "Enter a launch command (for example, gemini)"));
    if (/[\r\n]/.test(command)) throw new Error(tr("启动命令只能一行", "The launch command must be a single line"));
    const args = (input.args ?? []).map((a) => String(a)).filter((a) => !/[\r\n]/.test(a));
    return { name: input.name?.trim() || command, command, args };
  }

  async testAcpAgent(input: Pick<AcpAgentInput, "name" | "command" | "args">): Promise<AcpTestResult> {
    const c = this.cleanAcpInput(input);
    return probeAcpAgent(c, join(this.dataDir(), "acp-probe"), this.opts.acpProbeTimeoutMs);
  }

  async saveAcpAgent(input: AcpAgentInput): Promise<ProviderView> {
    const { name, command, args } = this.cleanAcpInput(input);
    const list = this.acpConfigs();
    const prev = input.id ? list.find((x) => x.id === input.id) : undefined;
    if (input.id && !prev) throw new Error(tr("这个智能体已经不在了", "This agent no longer exists"));
    const models = [...new Set((input.models ?? []).map((m) => m.trim()).filter(Boolean))];
    const config: AcpAgentConfig = {
      id: prev?.id ?? `${ACP_PROVIDER_PREFIX}${randomUUID().slice(0, 8)}`,
      name,
      command,
      args,
      models,
      createdAt: prev?.createdAt ?? Date.now(),
    };
    this.store.setSetting("acpAgents", prev ? list.map((x) => (x.id === config.id ? config : x)) : [...list, config]);
    this.registerAcpAdapter(config);
    this.emit({ type: "providers", providers: [...this.providerViews.values()] });
    await this.watcher.refresh(config.id).catch(() => undefined);
    return { ...this.providerViews.get(config.id)! };
  }

  async deleteAcpAgent(providerId: string, force = false): Promise<ApiProviderUsage> {
    if (!isAcpProviderId(providerId) || !this.acpConfigs().some((x) => x.id === providerId)) throw new Error(tr("只能删除自己加的 ACP 智能体", "Only ACP agents you added can be deleted"));
    const usedBy = this.store
      .listGroups()
      .filter((g) => g.status === "active")
      .flatMap((g) => this.store.listMembers(g.id).filter((m) => !m.removed && m.providerId === providerId).map((m) => ({ groupName: g.name, memberName: m.name })));
    if (usedBy.length && !force) return { deleted: false, usedBy };
    for (const r of this.runners.values()) if (r.member.providerId === providerId) await r.stop().catch(() => undefined);
    this.store.setSetting("acpAgents", this.acpConfigs().filter((x) => x.id !== providerId));
    this.adapters.delete(providerId);
    const i = this.watched.findIndex((a) => a.id === providerId);
    if (i >= 0) this.watched.splice(i, 1);
    this.watcher.forget(providerId);
    this.providerViews.delete(providerId);
    this.emit({ type: "providers", providers: [...this.providerViews.values()] });
    return { deleted: true, usedBy };
  }

  // ======================= HubApi：角色库与名片夹 =======================

  async listRoles(): Promise<Role[]> {
    return [...BUILTIN_ROLES, ...this.store.listCustomRoles()];
  }

  async saveRole(role: Omit<Role, "builtin" | "id"> & { id?: string }): Promise<Role> {
    if (!role.name.trim()) throw new Error(tr("角色名不能为空", "Role name can't be empty"));
    const builtin = role.id ? BUILTIN_ROLES.find((r) => r.id === role.id) : undefined;
    // 改内置预设时先复制一份，原版不动
    const saved: Role = builtin
      ? { ...role, id: randomUUID(), builtin: false, copiedFrom: builtin.id, name: role.name === builtin.name ? tr(`${role.name}（副本）`, `${role.name} (copy)`) : role.name }
      : { ...role, id: role.id ?? randomUUID(), builtin: false };
    this.store.saveRole(saved);
    this.emit({ type: "roles", roles: await this.listRoles() });
    return saved;
  }

  async deleteRole(roleId: string): Promise<void> {
    if (BUILTIN_ROLES.some((r) => r.id === roleId)) throw new Error(tr("内置角色不能删", "Built-in roles can't be deleted"));
    this.store.deleteRole(roleId);
    this.emit({ type: "roles", roles: await this.listRoles() });
  }

  async listCards(): Promise<Card[]> {
    return this.store.listCards();
  }

  async saveCard(card: Omit<Card, "id"> & { id?: string }): Promise<Card> {
    if (!card.name.trim()) throw new Error(tr("名片要有名字", "A member card needs a name"));
    const saved: Card = { ...card, id: card.id ?? randomUUID() };
    this.store.saveCard(saved);
    this.emit({ type: "cards", cards: this.store.listCards() });
    return saved;
  }

  async deleteCard(cardId: string): Promise<void> {
    this.store.deleteCard(cardId);
    this.emit({ type: "cards", cards: this.store.listCards() });
  }

  // ======================= GroupBackend（成员经群聊 MCP 调用） =======================

  private async memberPost(who: Identity, text: string, mentions: string[], options?: string[], replyTo?: number, cc?: string[], topicName?: string): Promise<string> {
    const r = this.runnerOf(who);
    const req = r.turn?.req;
    const here = (req && this.store.getTopic(req.topicId)) || this.mainTopic(r.member.groupId);
    const target = topicName?.trim() ? this.postTarget(r.member, topicName.trim(), here) : here;
    const moved = target.id !== here.id;
    // 换了话题：本轮的触发消息在原话题里，不挂回复关系
    const sources = req && !moved ? triggersOf(req) : [];
    if (replyTo !== undefined && !moved && !sources.includes(replyTo)) throw new Error("replyTo 只能指定本轮的触发消息编号");
    // 知会：只认本群成员名，写进 mentions 的照样叫醒
    const members = this.store.listMembers(r.member.groupId).filter((m) => !m.removed && m.id !== r.member.id);
    const asked = new Set(mentions.map((n) => n.replace(/^@/, "").trim().toLowerCase()));
    const ccNames = [...new Set((cc ?? []).map((n) => n.replace(/^@/, "").trim()))]
      .map((n) => members.find((m) => m.name.toLowerCase() === n.toLowerCase())?.name)
      .filter((n): n is string => !!n && !asked.has(n.toLowerCase()));
    const ev = this.appendEvent({
      groupId: r.member.groupId,
      topicId: target.id,
      memberId: r.member.id,
      kind: "message",
      payload: { text, mentions: [], ...(ccNames.length ? { cc: ccNames } : {}), ...(sources.length ? { replyTo: replyTo ? [replyTo] : sources } : {}), ...(options?.length ? { options: options.map((o) => o.trim()).filter(Boolean).slice(0, 4) } : {}) },
      rootId: req?.rootId ?? null,
      hops: req?.hops ?? 1,
    });
    r.markPosted(text);
    this.routeMessage(ev, mentions, "filtered");
    // 私聊里看得到这条去哪了
    if (moved) this.system(r.member.groupId, here.id, tr(`${r.member.name} 把消息发到了「${target.name}」（#${ev.id}）`, `${r.member.name} posted to "${target.name}" (#${ev.id})`), "info", { memberId: r.member.id });
    // @ / 知会了不在这个话题里的成员：看不到、叫不醒，告诉成员和用户
    const outside = target.memberIds
      ? [...new Set([...mentions, ...ccNames].map((n) => n.replace(/^@/, "").trim().toLowerCase()))]
          .map((n) => members.find((m) => m.name.toLowerCase() === n))
          .filter((m): m is Member => !!m && !target.memberIds!.includes(m.id))
      : [];
    if (outside.length) {
      this.system(r.member.groupId, target.id, tr(`${outside.map((m) => m.name).join("、")} 不在「${target.name}」里，${r.member.name} 的 @ 没有叫醒它们`, `${outside.map((m) => m.name).join(", ")} ${outside.length === 1 ? "isn't" : "aren't"} in "${target.name}", so ${r.member.name}'s @mention didn't wake them`), "warn", { memberId: r.member.id });
    }
    const where = !target.memberIds ? `「${target.name}」（全员都看得到）`
      : target.memberIds.every((id) => id === r.member.id) ? `私聊「${target.name}」（只有用户看得到）`
      : `话题「${target.name}」（只有用户和 ${target.memberIds.filter((id) => id !== r.member.id).map((id) => this.nameOf(id)).join("、")} 看得到）`;
    return `已发到${where}（#${ev.id}）${ccNames.length ? `，已知会 ${ccNames.join("、")}（不叫醒）` : ""}${outside.length ? `。注意：${outside.map((m) => m.name).join("、")} 不在这个话题里，看不到这条，也没被叫醒；要叫它们就用 topic:"主线" 再发一条` : ""}`;
  }

  /** post_message 的 topic：「主线」或成员所在话题的名字；讨论话题只在讨论轮里发 */
  private postTarget(member: Member, name: string, here: Topic): Topic {
    const want = name.replace(/^[#「"]+|[」"]+$/g, "").trim();
    const main = this.mainTopic(member.groupId);
    const found = /^(主线|主话题|全员|main|everyone)$/i.test(want) ? main : this.store.listTopics(member.groupId).find((t) => t.name === want || t.id === want);
    if (!found) throw new Error(`没有叫「${want}」的话题。发给全员用 topic:"主线"；不填就发在这次叫醒你的话题里`);
    if (found.memberIds && !found.memberIds.includes(member.id)) throw new Error(`你不在「${found.name}」里，不能往那里发`);
    if (found.discussionId && found.id !== here.id) throw new Error("讨论话题只在讨论轮里发言，不能从别处发过去");
    return found;
  }

  // 分享产物不算发言：这一轮最后的总结照常代发（只分享产物就把总结吞掉是 SPEC #11）
  private async memberShareArtifact(who: Identity, args: ArtifactArgs): Promise<string> {
    const r = this.runnerOf(who);
    if (args.type === "diff") {
      if (this.group(r.member.groupId).useGit === false) {
        return "这个群不用 git 仓库：你的改动已经直接在项目目录里了，这一轮结束时 Hub 会自动列出你改了哪些文件，不用发 diff 卡";
      }
      const ev = await this.createDiffCard(r, args.title, args.note);
      return ev ? `diff 卡已发到群里（#${ev.id}），等用户合并` : "你的分支相对主分支没有改动，没有发 diff 卡";
    }
    const req = r.turn?.req;
    const base = r.runtime.cwd ?? this.group(r.member.groupId).rootDir;
    const ev = this.appendEvent({
      groupId: r.member.groupId,
      topicId: req?.topicId ?? this.mainTopic(r.member.groupId).id,
      memberId: r.member.id,
      kind: "artifact",
      payload: { type: args.type, title: args.title, path: resolve(base, args.path), ...(req?.taskId ? { taskRef: req.taskId } : {}), ...(args.note ? { note: args.note } : {}) },
      rootId: req?.rootId ?? null,
      hops: req?.hops ?? 1,
    });
    return `产物卡片已发到群里（#${ev.id}）`;
  }

  private async memberUpdateTask(who: Identity, args: { checkpoint?: boolean; taskId: string; status: "doing" | "blocked" | "review" | "done"; note?: string }): Promise<string> {
    const r = this.runnerOf(who);
    const t = this.findTask(r.member.groupId, args.taskId);
    if (!t || t.cancelled) throw new Error(`找不到任务 ${args.taskId}`);
    if (t.proposed || t.waitingForDeps) throw new Error("请等任务确认且前置条件满足后再开工");
    if (t.dependsOn?.length && !t.reviewerId && t.ownerId && r.member.id !== t.ownerId)
      throw new Error("请由该任务负责人更新进度");
    if (t.reviewerId && r.turn && r.turn.req.topicId !== t.topicId) throw new Error("请在任务所属话题提交验收");
    const note = args.note?.trim();
    if (args.checkpoint && (!r.turn || r.turn.req.topicId !== t.topicId || t.ownerId !== r.member.id ||
      args.status !== "doing" || t.status === "done" || t.status === "review" || !note || note.length > HANDOFF_MAX_CHARS))
      throw new Error("检查点限本话题负责人在 doing 时提交，note 必须是可独立续做的非空交接记录，最多 3000 字");
    const next: Task = { ...t, status: args.status, updatedAt: Date.now() };
    let rework = false;
    if (t.reviewerId) {
      if (t.status === "done") throw new Error("任务已验收，需用户重新打开");
      if (t.status === "blocked" && (t.reviewRounds ?? 0) > 2) throw new Error("自动返工已达上限，请用户调整状态后再继续");
      if (t.status === "review") {
        if (r.member.id !== t.reviewerId) throw new Error("正在等待独立验收，只有指定验收人可以给结论");
        if (!note || !["done", "blocked"].includes(args.status)) throw new Error("验收请提交 done 或 blocked，note 写检查结果");
        next.feedback = note;
        if (args.status === "blocked") {
          next.reviewRounds = (t.reviewRounds ?? 0) + 1;
          rework = next.reviewRounds <= 2;
        }
      } else {
        if (r.member.id !== t.ownerId) throw new Error("只有负责人可以提交验收");
        if (args.status === "done" || args.status === "review") {
          if (!note) throw new Error("请在 note 说明产物位置、验证步骤和结果");
          next.status = "review";
          next.evidence = note;
        }
      }
    } else if (args.status === "done" && note) next.evidence = note;
    if(t.fileChecks?.length||declarations(next.acceptance).length||next.dependsOn?.length){
      const turn=r.turn;
      await this.validateDelivery(t,next);
      if(r.turn!==turn)throw Error("验收期间会话已变化");
    }
    this.store.saveTask(next, rework);
    if(next.fileChecks&&next.fileChecks!==t.fileChecks)this.trackChecks(next);
    this.emit({ type: "task", task: next });
    if (r.turn) (r.turn.touched ??= []).push(t.id);
    const req = r.turn?.req;
    const ev = this.appendEvent({
      groupId: t.groupId,
      topicId: req?.topicId ?? t.topicId,
      memberId: r.member.id,
      kind: "task_update",
      payload: { taskId: t.code, status: next.status, ...(args.checkpoint ? { checkpoint: true } : {}), ...(args.note ? { note: args.note } : {}) },
      rootId: req?.rootId ?? null,
      hops: req?.hops ?? 1,
    });
    if (r.turn) r.turn.checkpoint = args.checkpoint ? { taskId:t.id, eventId:ev.id, updatedAt:next.updatedAt } : undefined;
    const advance = () => {
      const current = this.store.getTask(t.id);
      if (!current || current.cancelled || current.status !== next.status || current.updatedAt !== next.updatedAt) return;
      if (next.status === "done") this.releaseReady(t.groupId);
      if (next.reviewerId && next.status === "review") this.wakeReviewer(next);
      if (rework) this.wakeTaskOwner(next, `第 ${next.reviewRounds} 次返工：${note}。修复后重新提交验收`, ev.id, 1);
      else if (next.reviewerId && next.status === "blocked" && t.status === "review")
        this.system(t.groupId, t.topicId, tr(`${t.code} 两次自动返工后仍未通过，暂停自动重试，请人工处理`, `${t.code} still failed review after two automatic rework rounds. Automatic retries are paused; please handle it yourself`), "warn");
    };
    if (next.status === "done" || next.reviewerId) {
      if (r.turn) (r.turn.afterWork ??= []).push(advance);
      else advance();
    }
    if (!rework && (next.status === "done" || next.status === "blocked") && t.status !== next.status)
      this.wakeHostForTask(r.member, next, next.status, args.note, ev);
    return next.reviewerId && next.status === "review" ? `${t.code} 已送交独立验收，请结束本轮` : `${t.code} 已标为 ${next.status}`;
  }

  /** 群里开了「完成或卡住任务时叫醒主持人」：叫醒主持人，同一条消息链最多 3 次 */
  private wakeHostForTask(by: Member, task: Task, status: "done" | "blocked", note: string | undefined, ev: GroupEvent): void {
    const g = this.group(by.groupId);
    if (!g.wakeHostOnTaskDone || g.frozen || !g.hostMemberId || g.hostMemberId === by.id) return;
    const host = this.runners.get(g.hostMemberId);
    if (!host) return;
    const root = ev.rootId ?? ev.id;
    // 主持人正等着它回这条链上的 @：完成的回报并进那一次交回，不为同一件事叫醒主持人两轮；卡住要马上知道，照常叫
    if (status === "done" && g.hostCollect !== false) {
      const pending = [...this.collects.values()].find((c) => c.groupId === g.id && c.hostId === host.member.id && c.rootId === root && c.topicId === ev.topicId && c.waiting.includes(by.id));
      if (pending) {
        pending.taskNotes.push(`${by.name} 把任务 ${task.code}「${task.title}」标为完成${note ? `：${note}` : ""}（看一下验收条件是否满足）`);
        return;
      }
    }
    const used = this.hostTaskWakes.get(root) ?? 0;
    const merging = host.hasQueuedHostNotification(ev.topicId, root);
    if (!merging && used >= MAX_HOST_TASK_WAKES) {
      this.system(g.id, ev.topicId, tr(`${by.name} 把 ${task.code} 标为${status === "done" ? "完成" : "卡住"}，但这条消息链已经叫醒主持人 ${MAX_HOST_TASK_WAKES} 次了，这次不叫；主持人下次醒来会看到`, `${by.name} marked ${task.code} as ${status === "done" ? "done" : "blocked"}, but this thread has already woken the host ${MAX_HOST_TASK_WAKES} times, so it isn't woken this time; the host will see it next time it wakes`));
      return;
    }
    if (!merging) this.hostTaskWakes.set(root, used + 1);
    host.wake({
      kind: "host_task",
      topicId: ev.topicId,
      reason: `${by.name} 把任务 ${task.code}「${task.title}」标为${status === "done" ? "完成" : "卡住"}${note ? `：${note}` : ""}。`,
      hostGuidance: [status === "done" ? "看一下验收条件是否满足，决定下一步（派下一个任务、请人评审，或向用户汇报）。" : "看看卡在哪，帮它解决或调整分工。"],
      rootId: root,
      hops: ev.hops,
      triggerEventId: ev.id,
    });
  }

  private async memberRequestApproval(who: Identity, args: { action: string; reason: string }): Promise<"allow" | "deny"> {
    const r = this.runnerOf(who);
    if (this.group(r.member.groupId).frozen) return "deny";
    const req = r.turn?.req;
    const ev = this.appendEvent({
      groupId: r.member.groupId,
      topicId: req?.topicId ?? this.mainTopic(r.member.groupId).id,
      memberId: r.member.id,
      kind: "approval",
      payload: { action: args.action, detail: args.reason, source: "mcp", safeSummary: approvalSummary(args.action, "") },
      rootId: req?.rootId ?? null,
      hops: req?.hops ?? 1,
    });
    this.approvalTurns.set(ev.id, { runner: r, token: r.approvalOpened() });
    const decided = new Promise<"allow" | "deny">((resolve) => this.mcpApprovals.set(ev.id, resolve));
    void this.maybeAutoApprove(ev.id, r.member);
    return decided;
  }

  /**
   * 读本话题的记录。工作日志、工具调用等不进历史；includeMeta 时告诉它这一页跳过了哪些（只统计本话题扫到的），
   * 并给出按「扫描到的最后一条」算的游标，整页都被跳过也能继续往后翻（SPEC #13）。
   */
  /** 成员搜群记录：只搜它在的话题（私聊和没拉它的话题不给看），结果用和提示里一样的一行摘要 */
  private async memberSearchHistory(who: Identity, query: string, opts: { from?: string; limit: number }): Promise<unknown> {
    const r = this.runnerOf(who);
    const groupId = r.member.groupId;
    const members = this.store.listMembers(groupId);
    let memberId: string | null | undefined;
    const from = opts.from?.trim().replace(/^@/, "");
    if (from) {
      if (/^(用户|你|user|human)$/i.test(from)) memberId = null;
      else {
        const m = members.find((x) => x.name.toLowerCase() === from.toLowerCase());
        if (!m) return { error: `群里没有叫「${from}」的成员；可以写：用户、${members.filter((x) => !x.removed).map((x) => x.name).join("、")}` };
        memberId = m.id;
      }
    }
    const topics = new Map(
      this.store
        .listTopics(groupId)
        .filter((t) => !t.memberIds || t.memberIds.includes(r.member.id))
        .map((t) => [t.id, t.name]),
    );
    const limit = Math.min(Math.max(1, opts.limit), 30);
    const hits = await this.searchEvents(groupId, query, { memberId, limit: 200 });
    const items: { id: number; topic: string; text: string }[] = [];
    for (const e of hits) {
      const topic = topics.get(e.topicId);
      if (topic === undefined) continue;
      const line = digestLine(e, (id) => this.nameOf(id));
      if (!line) continue;
      items.push({ id: e.id, topic, text: line.length > 600 ? `${line.slice(0, 600)}…（原文更长）` : line });
      if (items.length >= limit) break;
    }
    if (!items.length) return { items, note: "没搜到。换个说法、少写几个词，或者去掉 from 再试" };
    return items;
  }

  private readonly ranking = new Set<string>();
  async suggestField(groupId:string,text:string,source:string){
    const runtime=this.opts.bge;
    if(!runtime || !this.group(groupId).localTaskSearch || this.ranking.has(groupId) || source.length>100000 || text.length>300)return "";
    this.ranking.add(groupId);
    const embed=localEmbedder("11434",this.store,undefined,runtime.infer,runtime.key)!;
    const work=rankFields(text,source,specVersion(source),embed).catch(()=>"").finally(()=>this.ranking.delete(groupId));
    let timer:NodeJS.Timeout|undefined;
    try{return await Promise.race([work,new Promise<string>(r=>{timer=setTimeout(()=>r(""),1200)})])}
    finally{clearTimeout(timer)}
  }

  private retrieval(groupId:string, valid:()=>boolean) {
      const enabled=this.group(groupId).localTaskSearch===true;
      const runtime=enabled?this.opts.bge:undefined;
      let engineKey=runtime?.key;
      const port=process.env.AIWG_BGE_PORT??"11434";
      const embed=enabled?localEmbedder(port,this.store,undefined,runtime?.infer,()=>engineKey):undefined;
      const options:NonNullable<Parameters<typeof searchTaskMemory>[6]>={
        engine:runtime ? engineKey : async()=>engineKey??=await ollamaIdentity(port),
        active:()=>{
          const current=this.store.getGroup(groupId);
          return valid() && current?.localTaskSearch===true && current.status==="active";
        },
        report: stats=>{
          if(!enabled)return;
          const counters=this.recalls.get(groupId)??{searches:0,semantic:0,weak:0,reused:0,fallback:0};
          counters.searches++;
          if(stats.semantic)counters.semantic++;
          if(stats.failed)counters.fallback++;
          if(stats.weak)counters.weak++;
          counters.reused+=stats.reused;
          this.recalls.set(groupId,counters);
        }
      };
      return {embed,options};
  }

  async historyBatch(member:Member, topicId:string, ids:number[], queries:string[], current:()=>boolean, before?:number) {
    const groupId=member.groupId;
    const enabled=this.group(groupId).localTaskSearch===true;
    const valid=()=>{
      const topic=this.topic(topicId),g=this.store.getGroup(groupId),activeMember=this.store.getMember(member.id);
      return current() && g?.status==="active" && !g.frozen && (!enabled||g.localTaskSearch===true) &&
        topic?.groupId===groupId && (!topic.memberIds||topic.memberIds.includes(member.id)) &&
        !!activeMember && !activeMember.removed && activeMember.groupId===groupId;
    };
    const {embed,options}=this.retrieval(groupId,valid);
    return collectHistory(this.store,{groupId,topicId,exclude:new Set(ids),before},member.id,queries,embed,options,valid);
  }

  private async memberReadHistory(who: Identity, since: number | undefined, limit: number, includeMeta = false, offset = 0, task?: string, query?: string): Promise<unknown> {
    if (task || query) {
      const runner = this.runnerOf(who);
      const { groupId, id } = runner.member;
      const turn = runner.turn;
      const topicId = turn?.req.topicId;
      const allowed = () => {
        const topic = topicId && this.topic(topicId);
        return topic && topic.groupId === groupId && (!topic.memberIds || topic.memberIds.includes(id));
      };
      if (!turn || !topicId || !allowed()) throw new Error("当前话题不可用");
      const t = task ? this.findTask(groupId, task) : undefined;
      if (task && t?.topicId !== topicId) throw new Error("当前话题找不到这张任务卡");
      if (!query && t) return taskMemory(this.store, t, new Set(), id);
      const scope = t ?? { groupId, topicId, exclude: new Set(triggersOf(turn.req)) };
      const {embed,options}=this.retrieval(groupId,()=>runner.turn===turn&&!!allowed());
      const result=await searchTaskMemory(this.store,scope,id,query!,limit,embed,options);
      if (runner.turn !== turn || !allowed() || (t && this.store.getTask(t.id)?.topicId !== topicId))
        throw new Error("任务或话题已切换");
      return result;
    }
    if (offset && (limit !== 1 || since === undefined)) throw new Error("分段补读需要指定 since 和 limit=1");
    const r = this.runnerOf(who);
    const topicId = r.turn?.req.topicId ?? this.mainTopic(r.member.groupId).id;
    const events =
      since !== undefined
        ? this.store.listEvents(r.member.groupId, { topicId, afterId: since, limit })
        : this.store.listEvents(r.member.groupId, { topicId, limit });
    const skippedByKind: Record<string, number> = {};
    const items = events.flatMap((e) => {
      // 主动翻记录就是要看原文：消息给全文（摘要里的消息超过 800 字会截短）
      const line = digestLine(e, (id) => this.nameOf(id), FULL_EVENT_CHARS, offset);
      if (!line) skippedByKind[e.kind] = (skippedByKind[e.kind] ?? 0) + 1;
      return line ? [{ id: e.id, kind: e.kind, text: line }] : [];
    });
    // 一页有字数预算：单条最多 2 万字、最多 100 条，不设上限一次能塞回 200 万字，之后每一步都要重读
    let kept = items;
    let cut = 0;
    if (items.length > 1) {
      let total = 0;
      const order = since !== undefined ? items : [...items].reverse();
      const take: typeof items = [];
      for (const it of order) {
        if (take.length && total + it.text.length > HISTORY_PAGE_CHARS) break;
        take.push(it);
        total += it.text.length;
      }
      cut = items.length - take.length;
      kept = since !== undefined ? take : take.reverse();
    }
    const note = cut
      ? since !== undefined
        ? `（这一页到 #${kept[kept.length - 1]!.id} 为止，后面还有 ${cut} 条没返回：单页约 ${HISTORY_PAGE_CHARS / 10_000} 万字，用 since=${kept[kept.length - 1]!.id} 接着读）`
        : `（更早的 ${cut} 条没返回：单页约 ${HISTORY_PAGE_CHARS / 10_000} 万字，要看就用 since 和较小的 limit 分页读，或用 search_history）`
      : "";
    // 提示这一条借用边界那条的序号：成员拿它当 since 接着读也不会跳过或倒回
    if (!includeMeta) return note ? [...kept, { id: (since !== undefined ? kept[kept.length - 1] : kept[0])!.id, kind: "system", text: note }] : kept;
    const last = cut && since !== undefined ? kept[kept.length - 1] : events[events.length - 1];
    return {
      items: kept,
      skippedByKind,
      nextSince: last?.id ?? since ?? null,
      hasMore: since !== undefined ? cut > 0 || events.length === limit : false,
      ...(note ? { note } : {}),
    };
  }

  private async memberCreateTask(who: Identity, args: CreateTaskArgs): Promise<string> {
    const r = this.runnerOf(who);
    const g = this.group(r.member.groupId);
    if (g.hostMemberId !== r.member.id) throw new Error("只有主持人能建任务；你可以用 post_message 提建议");
    if (g.dispatchMode === "manual") throw new Error("当前派活方式是「我亲手派」：主持人只能提建议，请用 post_message 把分工建议发给用户");
    const owner = this.findMemberByName(g.id, args.owner);
    if (!owner) throw new Error(`群里没有叫「${args.owner}」的成员`);
    const req = r.turn?.req;
    const now = Date.now();
    const task: Task = {
      id: randomUUID(),
      groupId: g.id,
      topicId: req?.topicId ?? this.mainTopic(g.id).id,
      code: this.nextTaskCode(g.id),
      title: args.title.trim(),
      ownerId: owner.id,
      status: "todo",
      acceptance: (args.acceptance ?? "").trim(),
      scopeGlobs: args.scopeGlobs ?? [],
      ...this.taskPlan(g.id, req?.topicId ?? this.mainTopic(g.id).id, owner.id, args.dependsOn, args.reviewer),
      assignedBy: r.member.id,
      proposed: g.dispatchMode === "confirm",
      createdAt: now,
      updatedAt: now,
    };
    declarations(task.acceptance);
    if(!task.waitingForDeps&&task.dependsOn?.length){
      await checkParents(this.store,g.rootDir,task);
      task.code=this.nextTaskCode(g.id);
    }
    this.store.saveTask(task, true);
    this.emit({ type: "task", task });
    if (task.proposed) {
      const ev = this.system(g.id, task.topicId, tr(`${r.member.name} 提议：${task.code}「${task.title}」派给 ${owner.name}，等你确认`, `${r.member.name} proposes assigning ${task.code} "${task.title}" to ${owner.name}. Waiting for your confirmation`));
      this.notify(ev, tr(`${r.member.name} 提议派活，等你确认`, `${r.member.name} proposed an assignment for you to confirm`), tr(`${task.code}「${task.title}」→ ${owner.name}`, `${task.code} "${task.title}" → ${owner.name}`));
      return `${task.code} 已提议，等用户确认后才会派出`;
    }
    const ev = this.system(g.id, task.topicId, tr(`${r.member.name} 派了任务 ${task.code}「${task.title}」给 ${owner.name}`, `${r.member.name} assigned task ${task.code} "${task.title}" to ${owner.name}`));
    if (!task.waitingForDeps) this.applyTaskScope(task);
    // 主持人派活不受 AI 互相 @ 的跳数限制（那是为了防止闲聊循环）
    if (!g.frozen) this.wakeTaskOwner(task, `主持人 ${r.member.name} 派给你一个任务`, req?.rootId ?? ev.id, (req?.hops ?? 0) + 1);
    return task.waitingForDeps ? `${task.code} 已排队，前置任务完成后自动派给 ${owner.name}` : `${task.code} 已派给 ${owner.name}`;
  }

  private async memberCancelTask(who: Identity, args: { taskId: string; reason?: string }): Promise<string> {
    const r = this.runnerOf(who);
    const g = this.group(r.member.groupId);
    if (g.hostMemberId !== r.member.id) throw new Error("只有主持人能取消任务；你可以用 post_message 说明情况");
    const t = this.findTask(g.id, args.taskId);
    if (!t || t.cancelled) throw new Error(`找不到任务 ${args.taskId}`);
    if (t.assignedBy !== r.member.id) {
      throw new Error(`${t.code} 是${t.assignedBy === null ? "用户" : ` ${this.nameOf(t.assignedBy)} `}派的，你只能取消自己派出的任务；要取消请用 post_message 跟用户说`);
    }
    const req = r.turn?.req;
    return this.cancelTaskCore(t, r.member, args.reason ?? "", { rootId: req?.rootId ?? null, hops: req?.hops ?? 0 });
  }

  /**
   * 主持人插话：对方正在跑这一轮、主持人看得到那个话题、接入方式支持插话时，直接塞进去（记在对方干活的话题里，不占跳数）；
   * 否则按普通 @ 在主持人这边发出，排在对方当前这一轮之后。
   */
  private async memberSteer(who: Identity, args: { to: string; text: string }): Promise<string> {
    const r = this.runnerOf(who);
    const host = r.member;
    const g = this.group(host.groupId);
    if (g.hostMemberId !== host.id) throw new Error("只有主持人能插话；要找它就用 post_message @ 它");
    const to = this.findMemberByName(g.id, args.to);
    if (!to) throw new Error(`群里没有叫「${args.to}」的成员`);
    if (to.id === host.id) throw new Error("不能给自己插话");
    const body = args.text.trim();
    if (!body) throw new Error("text 不能为空");
    const target = this.runners.get(to.id);
    const turn = target?.turn;
    const topic = turn ? this.store.getTopic(turn.req.topicId) : undefined;
    const visible = !!topic && (!topic.memberIds || topic.memberIds.includes(host.id));
    const fallback = async (why: string) => `${why}，已按普通 @ 发出：${await this.memberPost(who, `@${to.name} ${body}`, [to.name])}`;
    if (!target || !turn || !topic) return fallback(`${to.name} 现在没在干活`);
    if (!visible) return fallback(`${to.name} 正在你不在的话题「${topic.name}」里干活，不能往那里插话`);
    if (g.frozen) throw new Error("群已冻结，现在不能插话");
    const text = `@${to.name} ${body}`;
    const ev = this.appendEvent({
      groupId: g.id,
      topicId: topic.id,
      memberId: host.id,
      kind: "message",
      payload: { text, mentions: [to.name] },
      rootId: turn.req.rootId ?? null,
      hops: turn.req.hops ?? 0,
    });
    r.markPosted(text);
    const ok = await target.steer(`主持人 ${host.name} 插话（群消息 #${ev.id}）：${body}\n（接着干这一轮的活，按这句话调整；需要回话时用 post_message）`);
    if (!ok) {
      // 塞不进去：这条已经在对方干活的话题里了，就地当普通 @ 处理
      this.routeMessage(ev, [to.name], "filtered");
      return `${to.name} 的接入方式这一轮不能插话，这句话（#${ev.id}）排在它当前这一轮之后叫醒它`;
    }
    target.noteShown(ev.id);
    this.patchEvent(ev.id, { text, mentions: [to.name], delivery: { [to.id]: "working" }, steered: true });
    const here = r.turn?.req.topicId;
    if (here && here !== topic.id) this.system(g.id, here, tr(`${host.name} 在「${topic.name}」里给 ${to.name} 插了话（#${ev.id}）`, `${host.name} steered ${to.name} in "${topic.name}" (#${ev.id})`), "info", { memberId: host.id });
    return `已插进 ${to.name} 正在跑的这一轮（#${ev.id}，话题「${topic.name}」）。它会接着干，不用等它回话；它回复了你会照常看到`;
  }

  private async memberConcludeDiscussion(who: Identity, conclusion: string): Promise<string> {
    const r = this.runnerOf(who);
    const g = this.group(r.member.groupId);
    if (g.hostMemberId !== r.member.id) throw new Error("只有主持人能写讨论结论");
    const topicId = r.turn?.req.topicId;
    const d = topicId ? this.store.listDiscussions(g.id).find((x) => x.topicId === topicId) : undefined;
    if (!d) throw new Error("你现在不在讨论话题里");
    const early = d.status === "running" && this.consensusChecks.has(d.id);
    if (d.status !== "concluding" && !early) throw new Error(d.status === "running" ? "讨论还没结束，等 Hub 请你写结论时再调用" : "这场讨论已经结束了");
    const text = conclusion.trim();
    if (!text) throw new Error("结论不能为空");
    r.markPosted(text);
    this.saveDiscussion({ ...d, status: "done", conclusion: text });
    const ended = this.system(
      g.id,
      d.parentTopicId,
      early
        ? tr(`讨论「${clip(d.question, 40)}」第 ${d.round} 轮就达成了共识，${r.member.name} 提前收场写好了结论，等你决定是否采纳`, `Discussion "${clip(d.question, 40)}" reached consensus in round ${d.round}. ${r.member.name} ended it early and wrote a conclusion for you to adopt or not`)
        : tr(`讨论「${clip(d.question, 40)}」结束，${r.member.name} 写好了结论，等你决定是否采纳`, `Discussion "${clip(d.question, 40)}" is over. ${r.member.name} wrote a conclusion for you to adopt or not`),
    );
    this.notify({ ...ended, id: d.cardEventId }, tr("讨论有结论了，等你决定是否采纳", "A discussion has a conclusion for you to adopt or not"), d.question);
    return "结论已放到讨论卡上，等用户决定是否采纳进 SPEC";
  }
}

/** 群里显示的钟点：按群的工作时区（没设用本机），今天的只写 HH:MM，别的天带上 M/D；设了时区时标上时区名。forMember：写给成员的固定中文时区名 */
export function hm(ms: number, tz?: string, forMember = false): string {
  const t = clock(ms, tz);
  return tz ? `${zoneLabel(tz, forMember)} ${t}` : t;
}

/** 文件名里用的时间：MMDD-HHMMSS */
function stamp(d = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

export function checkWebUrl(raw: string): string {
  let u: URL;
  try {
    u = new URL(String(raw ?? "").trim());
  } catch {
    throw new Error(tr("地址不对：要以 http:// 或 https:// 开头，比如 http://localhost:5173", "Invalid address: it must start with http:// or https://, for example http://localhost:5173"));
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error(tr("只能打开 http / https 网页", "Only http / https pages can be opened"));
  return u.toString();
}

/** 本机地址：localhost、127.x、::1、*.localhost */
export function isLocalUrl(raw: string): boolean {
  try {
    const h = new URL(raw).hostname.toLowerCase();
    return h === "localhost" || h.endsWith(".localhost") || /^127(\.\d{1,3}){3}$/.test(h) || h === "[::1]" || h === "::1";
  } catch {
    return false;
  }
}

function clip(s: string, n: number): string {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
}

function discussionPayload(d: Discussion): DiscussionPayload {
  return {
    discussionId: d.id,
    topicId: d.topicId,
    order: d.order,
    earlyStop: d.earlyStop ?? false,
    question: d.question,
    memberIds: d.memberIds,
    round: d.round,
    maxRounds: d.maxRounds,
    status: d.status,
    conclusion: d.conclusion,
    adoptedAt: d.adoptedAt,
  };
}

/** 把一条决议追加到 SPEC 的「## 决议」一节末尾；没有这一节就在文末新建 */
export function appendDecision(spec: string, entry: string): string {
  const text = spec.replace(/\r\n/g, "\n");
  const m = /^##[ \t]*决议[ \t]*$/m.exec(text);
  if (!m) return `${text.replace(/\s*$/, "")}\n\n## 决议\n\n${entry}`;
  const after = m.index + m[0].length;
  const next = text.slice(after).search(/^## /m);
  const end = next === -1 ? text.length : after + next;
  const section = text.slice(0, end).replace(/\s*$/, "");
  const rest = text.slice(end);
  return `${section}\n\n${entry}${rest ? `\n${rest}` : ""}`;
}

function initialSpec(name: string, goal: string): string {
  return `# ${name} · SPEC

> 共享黑板：决议、接口约定和进度都写在这里。每次唤醒成员时都会注入这份文件。

## 目标

${goal || "（待补充）"}

## 决议

## 接口约定

## 进度
`;
}

/** 文件名只留最后一段，去掉 Windows 不认的字符和结尾的点、空格；保留的设备名前面加下划线 */
export function safeFileName(raw: string): string {
  const base = (raw ?? "").split(/[\\/]/).pop() ?? "";
  // eslint-disable-next-line no-control-regex
  let n = base.replace(/[<>:"|?*\u0000-\u001f]/g, "_").replace(/[. ]+$/, "").trim();
  if (!n || n === "." || n === "..") n = "附件";
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(n)) n = `_${n}`;
  if (n.length > 120) {
    const dot = n.lastIndexOf(".");
    const ext = dot > 0 && n.length - dot <= 16 ? n.slice(dot) : "";
    n = n.slice(0, 120 - ext.length) + ext;
  }
  return n;
}

function uniqueName(name: string, used: Set<string>): string {
  let n = name;
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : "";
  for (let i = 2; used.has(n.toLowerCase()); i++) n = `${stem} (${i})${ext}`;
  used.add(n.toLowerCase());
  return n;
}
