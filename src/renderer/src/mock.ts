import type { AcpTestResult } from "../../shared/acp-agents.js";
import { tr } from "../../shared/i18n.js";
// 内存里的假 Hub：在普通浏览器里预览界面用。实现 HubApi 的全部方法，并模拟实时推送（打字、工作日志、回复）。
import {
  API_DEFAULTS,
  API_KIND_LABEL,
  cleanBaseUrl,
  keyHint,
  type ApiDetectInput,
  type ApiDetectResult,
  type ApiKind,
  type ApiModel,
  type ApiProviderInput,
  type ApiProviderUsage,
  type ApiTestInput,
  type ApiTestResult,
} from "../../shared/api-providers.js";
import type {
  ThemeMode,
  UsageReport,
  RemoteStatus,
  HandOffInput,
  InboxItem,
  Milestone,
  DirEntry,
  FilePreview,
  GroupFileItem,
  Attachment,
  AttachmentUpload,
  AiwgBridge,
  ApprovalPayload,
  ArtifactPayload,
  Card,
  Discussion,
  DiscussionPayload,
  CreateGroupInput,
  DirectoryInfo,
  EventKind,
  EventPayload,
  Group,
  GroupEvent,
  GroupSnapshot,
  HubApi,
  HubMethod,
  HubUpdate,
  Member,
  MemberDraft,
  MemberRuntime,
  MessagePayload,
  DeliveryState,
  ProviderView,
  Role,
  SystemPayload,
  Task,
  ToolCallPayload,
  Topic,
  WorktreeCleanup,
} from "../../shared/types.js";
import { PERMISSION_LABEL, PERMISSION_ORDER } from "../../shared/types.js";
import { BUILTIN_ROLES, composeRoleCard, sameRoleIds, suggestedTierOf } from "../../shared/roles.js";
import { EARLIER_PAGE, SNAPSHOT_LIMIT } from "./store";
import { matchesTerms, searchIdOf, searchTerms } from "../../shared/search.js";
import { collectMilestones } from "../../shared/milestones.js";
/** 本机今天的日期 */
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };


const clone = <T>(v: T): T => (v === undefined ? v : structuredClone(v));
const sleep = (ms: number) => new Promise<void>((r) => window.setTimeout(r, ms));

const SAMPLE_DIFF = `diff --git a/src/pages/Login.tsx b/src/pages/Login.tsx
index 3b1c2d0..8f9e4a1 100644
--- a/src/pages/Login.tsx
+++ b/src/pages/Login.tsx
@@ -12,14 +12,22 @@ export function Login() {
   const [email, setEmail] = useState("");
-  const [pwd, setPwd] = useState("");
+  const [password, setPassword] = useState("");
+  const [error, setError] = useState<string | null>(null);

   async function submit(e: FormEvent) {
     e.preventDefault();
-    await api.login(email, pwd);
+    try {
+      await api.login(email, password);
+    } catch (err) {
+      clearToken();
+      setError("邮箱或密码不对");
+    }
   }

   return (
     <form onSubmit={submit}>
-      <input type="password" value={pwd} onChange={(e) => setPwd(e.target.value)} />
+      <input type="password" autoComplete="current-password" value={password}
+        onChange={(e) => setPassword(e.target.value)} />
+      {error && <p role="alert">{error}</p>}
     </form>
   );
 }
`;

const CONFLICT_DIFF = `diff --git a/src/store/index.ts b/src/store/index.ts
--- a/src/store/index.ts
+++ b/src/store/index.ts
@@ -1,6 +1,5 @@
-import { auth } from "./auth";
-import { sync } from "./sync";
+import { createAuth } from "../auth";
+import { createSync } from "../sync";

-export const store = { auth, sync };
+export const store = { auth: createAuth(), sync: createSync() };
`;

const SPEC = `# SPEC.md · 待办 App 重构

## 目标
把登录与同步从 store/index.ts 里拆出来，补上登录页，保证离线可用。

## 决议
1. auth 与 sync 拆成独立模块，经 store 组合。
2. 同步先用轮询（30 秒），推送放到下个里程碑。
3. 登录失败必须清除本地 token。

## 里程碑
- [x] 模块地图
- [ ] 登录与同步（进行中）
`;

/**
 * 假的目录检查，按路径里的字样决定：
 * new/missing → 不存在；empty/demo- → 空目录；old → 42 个文件没 git；big → 1000+ 个文件没 git；
 * dirty → git 有 3 个没提交的改动；其他 → 干净的 git 仓库
 */
function fakeDirInfo(dir: string): DirectoryInfo {
  const p = dir.toLowerCase();
  // 路径里带 nogit：假装这台电脑没装 git
  const gitAvailable = !p.includes("nogit");
  if (/new|missing/.test(p)) return { exists: false, gitAvailable, isGit: false, fileCount: 0, uncommitted: 0 };
  if (/empty|demo-/.test(p)) return { exists: true, gitAvailable, isGit: false, fileCount: 0, uncommitted: 0 };
  if (/old|nogit/.test(p)) return { exists: true, gitAvailable, isGit: false, fileCount: 42, uncommitted: 0 };
  if (p.includes("big")) return { exists: true, gitAvailable, isGit: false, fileCount: 1000, uncommitted: 0 };
  if (p.includes("dirty")) return { exists: true, gitAvailable, isGit: true, fileCount: 120, uncommitted: 3 };
  return { exists: true, gitAvailable, isGit: true, fileCount: 80, uncommitted: 0 };
}

/** 地址带 ?nocli 时模拟没装三家 CLI、只导入了 API 模型的电脑 */
const NO_CLI: Record<string, string> = {
  claude: "Claude Code 没登录：在终端里运行 claude 登录后再刷新",
  codex: "找不到 codex：PATH 上既没有 codex.exe，也没有 npm 安装的 @openai/codex。可设置 AIWG_CODEX_BIN。",
  agy: "spawn agy.exe ENOENT",
};

function defaultProviders(): ProviderView[] {
  const list = allProviders();
  if (!new URLSearchParams(window.location.search).has("nocli")) return list;
  return list.map((p) => (NO_CLI[p.id] ? { ...p, loaded: true, models: [], discoveryError: NO_CLI[p.id] } : p));
}

function allProviders(): ProviderView[] {
  return [
    {
      id: "claude",
      label: "Claude Code",
      maxConcurrent: 1,
      loaded: true,
      models: [
        { id: "claude-opus-5-5", label: "Opus 5.5", efforts: ["low", "medium", "high", "xhigh", "max"], defaultEffort: "high", source: "discovered" },
        { id: "claude-sonnet-5", label: "Sonnet 5", efforts: ["low", "medium", "high"], defaultEffort: "medium", source: "discovered" },
        { id: "claude-haiku-5", label: "Haiku 5", efforts: [], source: "discovered" },
      ],
    },
    {
      id: "codex",
      label: "Codex",
      maxConcurrent: 2,
      loaded: true,
      cli: {
        path: "C:\\Program Files\\WindowsApps\\OpenAI.Codex_26.1209.2770.0_x64__2p2nqsd0c76g0\\app\\resources\\codex.exe",
        version: "0.177.1",
        how: "Codex 桌面版",
        others: [{ path: "D:\\DSH-Standalone-App\\runtime\\node\\node_modules\\@openai\\codex\\bin\\codex.js", version: "0.172.0", how: "PATH：D:\\DSH-Standalone-App\\runtime\\node（npm）" }],
      },
      models: [
        { id: "gpt-6.2-astra", label: "GPT-6.2 Astra", efforts: ["low", "medium", "high", "xhigh"], defaultEffort: "medium", source: "discovered" },
        { id: "gpt-6.2-sol", label: "GPT-6.2 Sol", efforts: ["medium", "high", "xhigh"], defaultEffort: "high", source: "discovered" },
        { id: "gpt-6.3-preview", label: "gpt-6.3-preview", efforts: [], source: "manual" },
      ],
    },
    {
      id: "agy",
      label: "Antigravity",
      maxConcurrent: 1,
      loaded: false,
      discoveryError: "agy acp 启动超时（5 秒），先用上次缓存的模型列表",
      models: [
        { id: "gemini-4-neon", label: "Gemini 4 Neon", efforts: ["low", "medium", "high"], defaultEffort: "medium", source: "discovered" },
        { id: "gemini-4-carbon", label: "Gemini 4 Carbon", efforts: ["low", "medium"], defaultEffort: "low", source: "discovered" },
      ],
    },
    {
      id: "api-5e1f0c2a",
      label: "DeepSeek",
      maxConcurrent: 2,
      loaded: true,
      api: { vendor: "DeepSeek", kind: "openai", baseUrl: "https://api.deepseek.com/v1", keyHint: "…9f3k", maxSteps: 40, maxOutputTokens: 0, toolSupport: { "deepseek-chat": "yes" } },
      models: [
        { id: "deepseek-chat", label: "deepseek-chat", efforts: ["medium"], defaultEffort: "medium", contextWindow: 128000, source: "discovered" },
        { id: "deepseek-reasoner", label: "deepseek-reasoner", efforts: ["medium"], defaultEffort: "medium", contextWindow: 128000, source: "discovered" },
      ],
    },
  ];
}

/** 假识别：网址里带 anthropic 只认 Anthropic；带 none 认不出；带 both、mugua、gateway 两种都认；其余认成 OpenAI */
function mockDetect(baseUrl: string): ApiDetectResult {
  const u = cleanBaseUrl(baseUrl);
  const root = u.replace(/\/v1$/i, "");
  const v1 = /\/v1$/i.test(u) ? u : `${u}/v1`;
  const models = (prefix: string): ApiModel[] =>
    [`${prefix}-pro`, `${prefix}-flash`, `${prefix}-lite`, `${prefix}-coder`, `${prefix}-vision`].map((id, i) => ({ id, ...(i < 3 ? { contextWindow: [200000, 128000, 32000][i] } : {}) }));
  const oa = !/anthropic|none/i.test(u);
  const an = /anthropic|both|mugua|gateway/i.test(u) && !/none/i.test(u);
  const vendor = (new URL(/^https?:/i.test(u) ? u : `https://${u}`).hostname.split(".").at(-2) ?? "model").toLowerCase();
  return {
    formats: [...(oa ? [{ kind: "openai" as ApiKind, baseUrl: v1, models: models(vendor) }] : []), ...(an ? [{ kind: "anthropic" as ApiKind, baseUrl: root, models: models(`${vendor}-claude`) }] : [])],
    attempts: [
      { kind: "openai", url: `${u}/models`, status: oa ? 200 : 404, note: oa ? "识别为 OpenAI 格式，5 个模型" : "HTTP 404" },
      { kind: "anthropic", url: `${root}/v1/models`, status: an ? 200 : 404, note: an ? "识别为 Anthropic 格式，5 个模型" : "HTTP 404" },
    ],
  };
}

class MockHub implements HubApi {
  private listeners = new Set<(u: HubUpdate) => void>();
  private groups: Group[] = [];
  private topics: Topic[] = [];
  private members: Member[] = [];
  private runtimes = new Map<string, MemberRuntime>();
  private tasks: Task[] = [];
  private discussions: Discussion[] = [];
  private events: GroupEvent[] = [];
  private specs = new Map<string, string>();
  private providers: ProviderView[] = defaultProviders();
  private roles: Role[] = [
    ...clone(BUILTIN_ROLES),
    {
      id: "custom-hard",
      name: "难题攻坚",
      prompt: "你专门啃硬骨头：别人卡住的 bug、性能问题和诡异的并发问题。先复现，再定位，最后给最小改动。",
      speakRule: "被 @ 时，或任务状态变成受阻时",
      suggestedTier: "exec",
      builtin: false,
    },
  ];
  private cards: Card[] = [
    {
      id: "card-1",
      name: "Sol",
      providerId: "codex",
      model: "gpt-6.2-sol",
      effort: "high",
      roleIds: ["custom-hard"],
      roleExtra: "",
      permissionTier: "exec",
      inheritPersonalSetup: false,
    },
    {
      id: "card-2",
      name: "Carbon",
      providerId: "agy",
      model: "gemini-4-carbon",
      effort: "low",
      roleIds: ["researcher"],
      roleExtra: "只查官方文档和 GitHub",
      permissionTier: "readonly",
      inheritPersonalSetup: true,
    },
  ];
  private seq = 100;
  private nextEventId = 1;
  /** 每个成员当前这一轮的令牌，打断或急停时作废 */
  private turnToken = new Map<string, number>();

  /** 演示用：正在进行中的那一轮的根消息 */
  private demoRoot = 0;

  constructor(seed = true) {
    if (!seed) return;
    this.seed();
    window.setTimeout(() => void this.ambient(), 1200);
  }

  /** 打开示例时 Astra 正在干活：工具调用进行中、边想边打字 */
  private async ambient() {
    const astra = this.members.find((m) => m.groupId === "g-todo" && m.name === "Astra");
    if (!astra) return;
    const token = (this.turnToken.get(astra.id) ?? 0) + 1;
    this.turnToken.set(astra.id, token);
    const alive = () => this.turnToken.get(astra.id) === token && !this.getGroup(astra.groupId).frozen && !astra.removed;
    const r = { rootId: this.demoRoot, hops: 2 };
    this.addEvent(astra.groupId, "t-main", astra.id, "worklog", { text: "按 Opus 的评审意见改 Login.tsx 的失败分支" }, r);
    await sleep(600);
    const call = this.addEvent(astra.groupId, "t-main", astra.id, "tool_call", { name: "shell", input: { command: "npm test -- src/pages/Login.test.tsx" }, callId: this.id("call") } satisfies ToolCallPayload, r);
    const full = [
      "测试在跑，先说下改法：",
      "",
      "- 失败分支里调用 `clearToken()`，和 logout 走同一条路径",
      '- 密码框补上 `autocomplete="current-password"`',
      "- 新增 **2 个用例** 覆盖登录失败和网络超时",
      "",
      "跑完我更新 diff 卡，@Opus 到时候再看一眼。",
    ].join("\n");
    for (let i = 2; i <= full.length; i += 1) {
      if (!alive()) break;
      this.emit({ type: "stream", groupId: astra.groupId, topicId: "t-main", memberId: astra.id, view: { text: full.slice(0, i), mode: "reply" } });
      await sleep(260);
    }
    this.emit({ type: "stream", groupId: astra.groupId, topicId: "t-main", memberId: astra.id, view: null });
    if (!alive()) return;
    Object.assign(call.payload, { ok: true, summary: "16/16 通过" });
    this.patchEvent(call);
    this.addEvent(astra.groupId, "t-main", astra.id, "message", { text: full, mentions: ["Opus"] }, r);
    this.setRuntime(astra.id, { state: "idle", queued: 0 });
  }

  // ---------- 推送 ----------
  subscribe(l: (u: HubUpdate) => void): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }
  private emit(u: HubUpdate) {
    const c = clone(u);
    window.setTimeout(() => this.listeners.forEach((l) => l(c)), 0);
  }
  private id(prefix: string) {
    return `${prefix}-${++this.seq}`;
  }

  private addEvent(
    groupId: string,
    topicId: string,
    memberId: string | null,
    kind: EventKind,
    payload: EventPayload,
    opts: { createdAt?: number; rootId?: number | null; hops?: number; silent?: boolean } = {},
  ): GroupEvent {
    const ev: GroupEvent = {
      id: this.nextEventId++,
      groupId,
      topicId,
      memberId,
      kind,
      payload,
      rootId: opts.rootId ?? null,
      hops: opts.hops ?? 0,
      createdAt: opts.createdAt ?? Date.now(),
    };
    this.events.push(ev);
    if (!opts.silent) this.emit({ type: "event", event: ev });
    return ev;
  }
  private patchEvent(ev: GroupEvent) {
    this.emit({ type: "event_patch", event: ev });
  }
  private setRuntime(memberId: string, patch: Partial<MemberRuntime>) {
    const rt = this.runtimes.get(memberId);
    const m = this.members.find((x) => x.id === memberId);
    if (!rt || !m) return;
    Object.assign(rt, patch);
    this.emit({ type: "runtime", groupId: m.groupId, runtime: rt });
  }
  private system(groupId: string, topicId: string, text: string, level: "info" | "warn" | "error" = "info") {
    return this.addEvent(groupId, topicId, null, "system", { text, level });
  }
  private mainTopic(groupId: string): Topic {
    const t = this.topics.find((x) => x.groupId === groupId);
    if (!t) throw new Error("群里没有话题");
    return t;
  }
  private getGroup(groupId: string): Group {
    const g = this.groups.find((x) => x.id === groupId);
    if (!g) throw new Error(`找不到群 ${groupId}`);
    return g;
  }
  private getMember(memberId: string): Member {
    const m = this.members.find((x) => x.id === memberId);
    if (!m) throw new Error(`找不到成员 ${memberId}`);
    return m;
  }
  private makeMember(groupId: string, d: MemberDraft, createdAt = Date.now()): Member {
    const name = d.name.trim();
    if (!name) throw new Error("成员名字不能为空");
    if (this.members.some((m) => m.groupId === groupId && !m.removed && m.name === name)) {
      throw new Error(`群里已经有叫「${name}」的成员了`);
    }
    const m: Member = {
      id: this.id("m"),
      groupId,
      providerId: d.providerId,
      name,
      model: d.model,
      effort: d.effort,
      roleIds: [...new Set(d.roleIds)],
      roleExtra: d.roleExtra,
      permissionTier: d.permissionTier,
      inheritPersonalSetup: d.inheritPersonalSetup ?? true,
      contextLimit: d.contextLimit,
      scopeGlobs: d.scopeGlobs ?? [],
      removed: false,
      createdAt,
    };
    this.members.push(m);
    this.runtimes.set(m.id, {
      memberId: m.id,
      state: "idle",
      queued: 0,
      cwd: d.permissionTier === "readonly" ? `.aiwg/wt/ro-${name.toLowerCase()}` : `.aiwg/wt/${name.toLowerCase()}`,
      branch: d.permissionTier === "readonly" ? null : `aiwg/${name.toLowerCase()}`,
      usage: { inputTokens: 0, outputTokens: 0 },
      turns: 0,
      lastError: null,
    });
    return m;
  }

  // ---------- 示例数据 ----------
  private seed() {
    const t0 = Date.now() - 3 * 3600_000;
    let t = t0;
    const tick = (min = 1) => (t += min * 60_000);

    const g: Group = {
      id: "g-todo",
      name: "待办 App 重构",
      rootDir: "D:\\work\\todo-app",
      goal: "把登录与同步从 store 里拆出来，补上登录页，保证离线可用。",
      hostMemberId: null,
      dispatchMode: "auto",
      hopLimit: 2,
      turnTimeoutMin: 20,
      frozen: false,
      status: "active",
      createdAt: t0,
    };
    this.groups.push(g);
    const main: Topic = { id: "t-main", groupId: g.id, name: "主线", memberIds: null, createdAt: t0 };
    this.topics.push(main);

    const opus = this.makeMember(g.id, { providerId: "claude", name: "Opus", model: "claude-opus-5-5", effort: "high", roleIds: ["host", "reviewer"], roleExtra: "", permissionTier: "readonly" }, t0);
    const astra = this.makeMember(g.id, { providerId: "codex", name: "Astra", model: "gpt-6.2-astra", effort: "medium", roleIds: ["implementer"], roleExtra: "", permissionTier: "exec", scopeGlobs: ["src/pages/**", "src/auth/**"] }, t0 + 1);
    const neon = this.makeMember(g.id, { providerId: "agy", name: "Neon", model: "gemini-4-neon", effort: "medium", roleIds: ["architect", "ui-qa"], roleExtra: "", permissionTier: "readonly" }, t0 + 2);
    g.hostMemberId = opus.id;
    const ui: Topic = { id: "t-ui", groupId: g.id, name: "UI", memberIds: [neon.id, astra.id], createdAt: t0 + 5 };
    this.topics.push(ui);

    // 早先的历史，用来测「往上翻加载更早」
    const lines = [
      [null, "先把仓库结构过一遍，看看哪些地方最乱。"],
      [neon.id, "store/index.ts 有 900 多行，auth、sync、ui 状态全在里面。"],
      [opus.id, "收到，我先把讨论要点记进 SPEC。"],
      [astra.id, "测试现在 9 个失败，都和 mock 的时钟有关。"],
      [null, "测试先不管，等拆完再修。"],
      [neon.id, "依赖图画好了：auth → sync → store，存在环。"],
    ] as const;
    for (let i = 0; i < 230; i++) {
      const [who, text] = lines[i % lines.length]!;
      this.addEvent(g.id, main.id, who, "message", { text: `${text}（历史 #${i + 1}）`, mentions: [] }, { createdAt: tick(0.2), silent: true });
    }

    this.addEvent(g.id, main.id, null, "system", { text: "群已创建，Opus 被设为主持人", level: "info" }, { createdAt: tick(), silent: true });
    const root = this.addEvent(
      g.id,
      main.id,
      null,
      "message",
      { text: "@Neon 先通读仓库，把模块地图写进 SPEC。@Astra 等地图出来后做登录页。@Opus 负责评审。", mentions: ["Neon", "Astra", "Opus"], delivery: { [neon.id]: "replied", [astra.id]: "working", [opus.id]: "queued" } },
      { createdAt: tick(), silent: true },
    );
    const r = { rootId: root.id, silent: true as const };
    this.demoRoot = root.id;
    this.addEvent(g.id, main.id, neon.id, "worklog", { text: "先看 package.json 和目录结构" }, { ...r, hops: 1, createdAt: tick() });
    this.addEvent(g.id, main.id, neon.id, "tool_call", { name: "read_file", input: { path: "src/store/index.ts" }, callId: "c1", ok: true, summary: "读取 912 行" }, { ...r, hops: 1, createdAt: t + 5000 });
    this.addEvent(g.id, main.id, neon.id, "tool_call", { name: "grep", input: { pattern: "import .* from \"./auth\"" }, callId: "c2", ok: true, summary: "14 处引用" }, { ...r, hops: 1, createdAt: t + 9000 });
    this.addEvent(g.id, main.id, neon.id, "tool_call", { name: "read_file", input: { path: "src/legacy/old-sync.js" }, callId: "c3", ok: false, summary: "文件不存在" }, { ...r, hops: 1, createdAt: t + 12000 });
    this.addEvent(g.id, main.id, neon.id, "worklog", { text: "auth 和 sync 在 store/index.ts 里互相引用，形成环" }, { ...r, hops: 1, createdAt: tick() });
    this.addEvent(
      g.id,
      main.id,
      neon.id,
      "message",
      { text: "模块地图写好了：auth 和 sync 耦合在 `store/index.ts`，建议先拆开再做登录页。@Astra 可以开工了。", mentions: ["Astra"] },
      { ...r, hops: 1, createdAt: tick() },
    );
    this.addEvent(g.id, main.id, neon.id, "artifact", { type: "file", title: "SPEC.md", path: "SPEC.md", note: "§2 模块地图 · §5 拆分建议" } satisfies ArtifactPayload, { ...r, hops: 1, createdAt: tick() });
    // 「成果」栏的示例：一张早先已经合并的 diff 卡
    const setupAt = tick();
    this.addEvent(g.id, main.id, astra.id, "artifact", { type: "diff", title: "接入 Vitest，补上 store 的单测", path: "vitest.config.ts", diff: SAMPLE_DIFF, branch: "aiwg/astra-test", stat: "3 个文件 +58 −2", mergeCheck: "clean", mergedAt: setupAt + 60_000 } satisfies ArtifactPayload, { ...r, hops: 1, createdAt: setupAt });

    const t1: Task = { id: "task-1", groupId: g.id, topicId: main.id, code: "T-1", title: "画模块地图", ownerId: neon.id, status: "done", acceptance: "SPEC.md 里有模块地图", scopeGlobs: [], assignedBy: null, proposed: false, createdAt: t0, updatedAt: t };
    const t3: Task = { id: "task-3", groupId: g.id, topicId: main.id, code: "T-3", title: "实现登录表单", ownerId: astra.id, status: "doing", acceptance: "失败时清 token；测试全过", scopeGlobs: ["src/pages/Login.tsx", "src/auth/**"], assignedBy: opus.id, proposed: false, createdAt: t, updatedAt: t };
    const t4: Task = { id: "task-4", groupId: g.id, topicId: main.id, code: "T-4", title: "同步模块改成 30 秒轮询", ownerId: astra.id, status: "todo", acceptance: "断网 5 分钟后恢复能自动补齐", scopeGlobs: ["src/sync/**"], assignedBy: opus.id, proposed: true, createdAt: t, updatedAt: t };
    const t2: Task = { id: "task-2", groupId: g.id, topicId: main.id, code: "T-2", title: "拆分 store/index.ts", ownerId: astra.id, status: "review", acceptance: "auth、sync 各自独立文件，无循环依赖", scopeGlobs: ["src/store/**"], assignedBy: null, proposed: false, createdAt: t, updatedAt: t };
    this.tasks.push(t1, t2, t3, t4);

    this.addEvent(g.id, main.id, opus.id, "task_update", { taskId: t3.id, status: "doing", note: "派给 Astra" }, { ...r, hops: 1, createdAt: tick() });
    // Neon 这一轮收得晚：最后的回答只是把发过的话复述一遍，挂在她那条发言下面（SPEC P1-4b）
    this.addEvent(g.id, main.id, neon.id, "worklog", { text: "已在群里发了模块地图并 @Astra，SPEC.md 也更新了。", tail: true }, { ...r, hops: 1, createdAt: tick() });
    this.addEvent(g.id, main.id, astra.id, "worklog", { text: "按 T-3 改 Login.tsx，跑测试" }, { ...r, hops: 2, createdAt: tick(3) });
    this.addEvent(g.id, main.id, astra.id, "tool_call", { name: "shell", input: { cmd: "npm test" }, callId: "c4", ok: true, summary: "14/14 通过" }, { ...r, hops: 2, createdAt: tick() });
    this.addEvent(
      g.id,
      main.id,
      astra.id,
      "artifact",
      { type: "diff", title: "src/pages/Login.tsx", path: "src/pages/Login.tsx", note: "测试 14/14 通过", diff: SAMPLE_DIFF, branch: "aiwg/astra", stat: "1 个文件 +13 −4", mergeCheck: "clean" } satisfies ArtifactPayload,
      { ...r, hops: 2, createdAt: tick() },
    );
    this.addEvent(
      g.id,
      main.id,
      astra.id,
      "artifact",
      { type: "diff", title: "拆分 store/index.ts", path: "src/store/index.ts", note: "auth 拆到 src/auth/session.ts\n注意：改动超出了 Astra 声明的负责范围：src/store/index.ts", diff: CONFLICT_DIFF, branch: "aiwg/astra-store", stat: "1 个文件 +2 −3", mergeCheck: "conflict", conflictFiles: ["src/store/index.ts"] } satisfies ArtifactPayload,
      { ...r, hops: 2, createdAt: tick() },
    );
    this.addEvent(g.id, main.id, astra.id, "approval", { action: "执行命令", detail: "npm test -- store", source: "cli", decision: "allow", auto: true, decidedAt: t + 20_000 } satisfies ApprovalPayload, { ...r, hops: 2, createdAt: tick() });
    // 自动通过的审计记录：群里不单独占一行（权限卡上已经写了「自动通过」）
    this.addEvent(g.id, main.id, null, "system", { text: "自动通过：Astra 的「执行命令：npm test -- store」", level: "info", fold: "auto-approve", memberId: astra.id } satisfies SystemPayload, { ...r, hops: 0, createdAt: tick() });
    this.addEvent(g.id, main.id, astra.id, "approval", { action: "写文件", detail: "src/auth/session.ts", source: "cli", decision: "allow", auto: true, decidedAt: t + 21_000 } satisfies ApprovalPayload, { ...r, hops: 2, createdAt: tick() });
    this.addEvent(g.id, main.id, astra.id, "approval", { action: "执行命令", detail: "npm install zod\n（需要联网）", source: "cli" } satisfies ApprovalPayload, { ...r, hops: 2, createdAt: tick() });
    this.addEvent(g.id, main.id, astra.id, "approval", { action: "删除目录", detail: "rm -rf src/legacy", source: "mcp", decision: "deny", decidedAt: t + 30_000 } satisfies ApprovalPayload, { ...r, hops: 2, createdAt: tick() });
    this.addEvent(g.id, main.id, null, "system", { text: "⏰ Astra 约了 30 分钟后（15:40）回来：看 CI 跑完没有", level: "info", fold: "schedule", memberId: astra.id } satisfies SystemPayload, { ...r, hops: 0, createdAt: tick() });
    tick(2);
    const o = { ...r, hops: 2 };
    this.addEvent(g.id, main.id, opus.id, "worklog", { text: "对照 T-3 的验收条件看 diff，再让子代理查一遍边界情况" }, { ...o, createdAt: t });
    this.addEvent(g.id, main.id, opus.id, "tool_call", { name: "Task", input: { description: "检查登录流程的失败分支" }, callId: "c10", ok: true, summary: "子代理完成" }, { ...o, createdAt: t + 2000 });
    this.addEvent(g.id, main.id, opus.id, "tool_call", { name: "子代理·Read", input: { file_path: "src/pages/Login.tsx" }, callId: "c11", ok: true, summary: "读取 86 行" }, { ...o, createdAt: t + 4000 });
    this.addEvent(g.id, main.id, opus.id, "tool_call", { name: "子代理·Grep", input: { pattern: "clearToken" }, callId: "c12", ok: true, summary: "2 处" }, { ...o, createdAt: t + 6000 });
    this.addEvent(g.id, main.id, opus.id, "worklog", { text: "子代理：clearToken 只在 logout 里调用，登录失败的路径没有清理 token。" }, { ...o, createdAt: t + 8000 });
    this.addEvent(g.id, main.id, opus.id, "tool_call", { name: "Bash", input: { command: "git diff main...aiwg/astra --stat" }, callId: "c13", ok: true, summary: "1 file changed" }, { ...o, createdAt: t + 10000 });
    this.addEvent(
      g.id,
      main.id,
      opus.id,
      "message",
      {
        text: [
          "评审 **T-3**：整体可以，有两处要改。",
          "",
          '1. 密码框缺 `autocomplete="current-password"`，浏览器不会提示保存密码',
          "2. 失败时 *token 没有清除*，下次进来还是半登录状态",
          "",
          "建议这样改：",
          "",
          "```tsx",
          "} catch (e) {",
          "  clearToken(); // 和 logout 走同一条路径",
          '  setError("账号或密码不对");',
          "}",
          "```",
          "",
          "@Astra 改完我再看一遍。",
        ].join("\n"),
        mentions: ["Astra"],
      },
      { ...o, createdAt: t + 60_000 },
    );
    this.addEvent(
      g.id,
      main.id,
      astra.id,
      "message",
      { text: "两处都改好了，diff 已更新，测试全过。", mentions: [], fallback: true },
      { ...r, hops: 3, createdAt: tick(4) },
    );
    this.addEvent(g.id, main.id, astra.id, "message", { text: "@用户 登录页要不要保留「记住我」？两种做法：", mentions: [], toUser: true, options: ["保留，token 存 7 天：用户少登录，但丢设备风险大一些（推荐）", "去掉，每次打开都要登录：最安全，体验差"] }, { ...r, hops: 3, createdAt: tick() });
    const askNeon = this.addEvent(g.id, main.id, astra.id, "message", { text: "@Neon 登录页的样式你再过一眼", mentions: [], delivery: { [neon.id]: "deferred" } }, { ...r, hops: 3, createdAt: tick() });
    this.addEvent(g.id, main.id, null, "system", { text: tr("Astra @ 了 Neon，这条消息链的 AI 互相 @ 已达 2 跳上限，先不叫醒；链上安静 90 秒后补叫一次", "Astra mentioned Neon, but AI-to-AI mentions in this thread have hit the hop limit (2), so they weren't woken. They'll be re-woken once after the thread is quiet for 90 seconds"), level: "info", wake: { eventId: askNeon.id, memberIds: [neon.id] } }, { ...r, createdAt: tick() });
    this.addEvent(g.id, main.id, null, "system", { text: "Neon 的 worktree 有误写文件，已清理：src/tmp.txt", level: "error" }, { createdAt: tick(), silent: true });

    // UI 话题
    this.addEvent(g.id, ui.id, null, "message", { text: "@Neon 看一下登录页的截图，挑挑视觉问题。", mentions: ["Neon"], delivery: { [neon.id]: "replied" } }, { createdAt: tick(), silent: true });
    this.addEvent(g.id, ui.id, neon.id, "message", { text: "三处问题：按钮对比度不够、错误提示没有图标、移动端输入框太矮。@Astra 第一处最急。", mentions: ["Astra"] }, { createdAt: tick(), silent: true, hops: 1 });

    // 一场已经结束、有结论但还没采纳的讨论
    const dTopic: Topic = { id: "t-disc-1", groupId: g.id, name: "讨论：同步用轮询还是推送？", memberIds: [neon.id, astra.id], discussionId: "disc-1", createdAt: tick() };
    this.topics.push(dTopic);
    const d1: Discussion = {
      id: "disc-1",
      groupId: g.id,
      topicId: dTopic.id,
      parentTopicId: main.id,
      cardEventId: 0,
      question: "同步用轮询还是推送？",
      memberIds: [neon.id, astra.id],
      order: "round",
      maxRounds: 2,
      round: 2,
      status: "done",
      conclusion:
        "共识：第一版用 30 秒轮询，离线恢复后立即补拉一次。\n分歧：Astra 认为推送能省流量，Neon 认为服务端还没准备好。\n建议决议：本里程碑做轮询，接口按「增量游标」设计，下个里程碑换推送时客户端不用改。",
      adoptedAt: null,
      createdAt: t,
    };
    this.discussions.push(d1);
    const dl = [
      [neon.id, "第 1 轮：我倾向轮询。服务端没有长连接基础设施，推送要额外搭网关。"],
      [astra.id, "第 1 轮：推送体验更好，但同意先轮询；接口最好按增量游标设计，以后好换。"],
      [neon.id, "第 2 轮：同意游标。轮询间隔 30 秒，离线恢复时立即补拉一次。"],
      [astra.id, "第 2 轮：没有分歧了，我可以按这个改 T-4。"],
    ] as const;
    for (const [who, text] of dl) this.addEvent(g.id, dTopic.id, who, "message", { text, mentions: [] }, { createdAt: tick(), silent: true });
    this.addEvent(g.id, dTopic.id, opus.id, "message", { text: `结论：\n${d1.conclusion}`, mentions: [] }, { createdAt: tick(), silent: true });
    d1.cardEventId = this.addEvent(g.id, main.id, null, "discussion", this.discPayload(d1), { createdAt: t, silent: true }).id;

    this.specs.set(g.id, SPEC);
    Object.assign(this.runtimes.get(opus.id)!, { wakeAt: Date.now() + 38 * 60_000, wakeNote: "看服务器上 GSE241405 下载和 QC 跑完没有", usage: { inputTokens: 182_400, outputTokens: 12_900 }, turns: 6, today: { day: today(), usage: { inputTokens: 64_200, outputTokens: 4_100 }, turns: 2 }, context: { used: 412_000, window: 1_000_000 } });
    Object.assign(this.runtimes.get(astra.id)!, { state: "running", queued: 1, queue: [{ seq: 1, topicId: ui.id, reason: "Neon 在 #24 里 @ 了你，请回应（这是 AI 之间的第 2 跳，最多 3 跳）", kind: "message", triggers: 2 }], usage: { inputTokens: 341_000, outputTokens: 48_200 }, turns: 9, today: { day: today(), usage: { inputTokens: 128_000, outputTokens: 15_600, cachedInputTokens: 92_000 }, turns: 4 }, configStale: ["~/.codex/AGENTS.md"], context: { used: 236_000, window: 272_000 } });
    Object.assign(this.runtimes.get(neon.id)!, { state: "error", lastError: "agy acp 进程意外退出（code 1），下次唤醒时会重启", usage: { inputTokens: 96_000, outputTokens: 7_400 }, turns: 3, context: { used: 38_500 } });

    // 第二个群
    const g2: Group = {
      id: "g-paper",
      name: "论文图表",
      rootDir: "D:\\papers\\figs",
      goal: "把第 3 章的图换成统一风格。",
      hostMemberId: null,
      dispatchMode: "manual",
      hopLimit: 2,
      turnTimeoutMin: 20,
      useGit: false,
      frozen: true,
      status: "active",
      createdAt: t0 - 86_400_000,
    };
    this.groups.push(g2);
    this.topics.push({ id: "t-paper", groupId: g2.id, name: "主线", memberIds: null, createdAt: g2.createdAt });
    const neon2 = this.makeMember(g2.id, { providerId: "agy", name: "Neon", model: "gemini-4-neon", effort: "low", roleIds: ["writer"], roleExtra: "", permissionTier: "workspace" }, g2.createdAt);
    this.makeMember(g2.id, { providerId: "agy", name: "Carbon", model: "gemini-4-carbon", effort: "low", roleIds: ["ui-qa"], roleExtra: "", permissionTier: "readonly" }, g2.createdAt + 1);
    this.addEvent(g2.id, "t-paper", null, "message", { text: "@Neon 把图 3 换成统一配色。", mentions: ["Neon"] }, { createdAt: g2.createdAt + 60_000, silent: true });
    this.addEvent(g2.id, "t-paper", neon2.id, "message", { text: "图 3 的三张子图都换成了 viridis 配色，字号统一成 9pt，旧的 png 删掉了。", mentions: [] }, { createdAt: g2.createdAt + 90_000, silent: true });
    this.addEvent(
      g2.id,
      "t-paper",
      neon2.id,
      "artifact",
      {
        type: "changes",
        title: "这一轮期间项目目录有 4 个文件变化",
        attribution: "workspace-window",
        path: g2.rootDir,
        note: "图 3 换成统一配色，重新导出 svg。",
        files: [
          { path: "ch3/fig3.py", change: "modified" },
          { path: "ch3/fig3a.svg", change: "added" },
          { path: "ch3/fig3b.svg", change: "added" },
          { path: "ch3/fig3_old.png", change: "deleted" },
        ],
      },
      { createdAt: g2.createdAt + 91_000, silent: true },
    );
    this.addEvent(g2.id, "t-paper", null, "system", { text: "你按了急停：所有成员已打断，群已冻结", level: "warn" }, { createdAt: g2.createdAt + 120_000, silent: true });
    this.specs.set(g2.id, "");

    this.groups.push({
      id: "g-game",
      name: "节奏游戏原型",
      rootDir: "D:\\work\\rhythm",
      goal: "",
      hostMemberId: null,
      dispatchMode: "manual",
      hopLimit: 2,
      turnTimeoutMin: 20,
      frozen: false,
      status: "archived",
      createdAt: t0 - 7 * 86_400_000,
    });
    this.topics.push({ id: "t-game", groupId: "g-game", name: "主线", memberIds: null, createdAt: t0 });
    this.specs.set("g-game", "");
  }

  // ---------- 模拟一轮回复 ----------
  private async simulateTurn(member: Member, topicId: string, rootId: number, hops: number) {
    const token = (this.turnToken.get(member.id) ?? 0) + 1;
    this.turnToken.set(member.id, token);
    const alive = () => this.turnToken.get(member.id) === token && !this.getGroup(member.groupId).frozen && !member.removed;
    const g = member.groupId;

    this.setRuntime(member.id, { state: "starting" });
    await sleep(400);
    if (!alive()) return;
    this.setRuntime(member.id, { state: "running" });
    // 先想一会儿：气泡里滚动显示思考内容
    const thought = "用户想让我看看这件事。先确认 SPEC 里接口是怎么约定的，再看最近大家讨论到哪了，别重复别人已经说过的。";
    for (let i = 4; i < thought.length; i += 4) {
      if (!alive()) return;
      this.emit({ type: "stream", groupId: g, topicId, memberId: member.id, view: { text: "", mode: "reply", thinking: thought.slice(0, i) } });
      await sleep(70);
    }
    this.addEvent(g, topicId, member.id, "worklog", { text: thought }, { rootId, hops });
    const narration = "我先看一下 SPEC。";
    this.emit({ type: "stream", groupId: g, topicId, memberId: member.id, view: { text: narration, mode: "reply" } });
    await sleep(500);
    if (!alive()) return;
    const call = this.addEvent(g, topicId, member.id, "tool_call", { name: "read_file", input: { path: "SPEC.md" }, callId: this.id("call") } satisfies ToolCallPayload, { rootId, hops });
    await sleep(700);
    if (!alive()) return;
    Object.assign(call.payload, { ok: true, summary: "读取 38 行" });
    this.patchEvent(call);

    const full = `收到。我是${member.name}，按我的角色先给个结论：这件事可以分两步做，先把接口约定写进 SPEC，再动手改代码。需要的话 @${this.members.find((m) => m.groupId === g && m.id !== member.id && !m.removed)?.name ?? member.name} 一起看。`;
    for (let i = 6; i < full.length; i += 6) {
      if (!alive()) break;
      // 用 post_message 发：气泡里是正在写的群消息，前面那句「我先看一下」算过程话
      this.emit({ type: "stream", groupId: g, topicId, memberId: member.id, view: { text: full.slice(0, i), mode: "post", process: narration } });
      await sleep(120);
    }
    this.emit({ type: "stream", groupId: g, topicId, memberId: member.id, view: null });
    if (!alive()) return;
    this.addEvent(g, topicId, member.id, "message", { text: full, mentions: [] }, { rootId, hops });
    const rt = this.runtimes.get(member.id)!;
    const t0 = rt.today?.day === today() ? rt.today : { day: today(), usage: {}, turns: 0 };
    this.setRuntime(member.id, {
      state: "idle",
      turns: rt.turns + 1,
      usage: { inputTokens: (rt.usage.inputTokens ?? 0) + 8200, outputTokens: (rt.usage.outputTokens ?? 0) + 640 },
      today: { day: t0.day, turns: t0.turns + 1, usage: { inputTokens: (t0.usage.inputTokens ?? 0) + 8200, outputTokens: (t0.usage.outputTokens ?? 0) + 640 } },
    });
  }

  // ---------- HubApi ----------
  async listGroups() {
    return clone(this.groups);
  }
  async createGroup(input: CreateGroupInput) {
    if (!input.name.trim()) throw new Error("群名不能为空");
    if (!input.rootDir.trim()) throw new Error("请选择项目目录");
    if (this.groups.some((g) => g.status === "active" && g.rootDir === input.rootDir)) {
      throw new Error("这个目录已经属于一个进行中的群");
    }
    const now = Date.now();
    const g: Group = {
      id: this.id("g"),
      name: input.name.trim(),
      rootDir: input.rootDir.trim(),
      goal: input.goal,
      hostMemberId: null,
      dispatchMode: input.dispatchMode,
      hopLimit: 3,
      turnTimeoutMin: 20,
      frozen: false,
      status: "active",
      createdAt: now,
    };
    const topic: Topic = { id: this.id("t"), groupId: g.id, name: "主线", memberIds: null, createdAt: now };
    const names = new Set<string>();
    for (const d of input.members) {
      if (names.has(d.name.trim())) throw new Error(`成员名重复：${d.name}`);
      names.add(d.name.trim());
    }
    this.groups.push(g);
    this.topics.push(topic);
    const ms = input.members.map((d, i) => this.makeMember(g.id, d, now + i));
    if (input.hostIndex !== undefined) g.hostMemberId = ms[input.hostIndex]?.id ?? null;
    this.specs.set(g.id, input.goal ? `# SPEC.md · ${g.name}\n\n## 目标\n${input.goal}\n` : "");
    this.emit({ type: "group", group: g });
    const dir = fakeDirInfo(g.rootDir);
    if (input.useGit === false) {
      g.useGit = false;
      this.system(g.id, topic.id, "这个群不用 git 仓库：成员直接在项目目录里改文件，没有分支和合并这一步，改动无法一键撤回；每轮结束会列出改了哪些文件。");
    } else if (!dir.exists) this.system(g.id, topic.id, "目录不存在，已新建并初始化成 git 仓库");
    else if (!dir.isGit && dir.fileCount === 0) this.system(g.id, topic.id, "空目录，已初始化成 git 仓库");
    else if (!dir.isGit && input.commitExisting) this.system(g.id, topic.id, `已初始化 git 仓库，并把现有的 ${dir.fileCount} 个文件做成初始提交`);
    else if (!dir.isGit) this.system(g.id, topic.id, "已初始化 git 仓库；现有文件没有提交，只读成员看到的是空目录", "warn");
    this.system(g.id, topic.id, `群已创建，拉进 ${ms.length} 位成员`);
    return clone(g);
  }
  async getImportantRules() { return { revision: 0, text: "", updatedAt: 0 }; }
  async saveImportantRules(): Promise<null> { throw new Error("请在群匠桌面端确认规则"); }
  async pickPanels(){return []}
  async saveFigure(){return false}
  async volcano():Promise<never>{throw Error("Desktop only")}
  async exportImportantRules() { return false; }
  async lastPrompt() { return null; }
  async setSpecFold() { throw new Error("请在桌面版使用 SPEC 折叠"); }
  async specSnapshot() { return ""; }
  async restoreSpec() { throw new Error("请在桌面版还原 SPEC"); }
  async scanSkills() { return []; }
  async topicResearch():Promise<never> { throw Error("请使用桌面版"); }
  async projectGraph():Promise<null> { throw Error("请使用桌面版"); }
  async assignSkill() { throw Error("请使用桌面版"); }
  async usageReport(): Promise<UsageReport> {
    const empty = { turns: 0, unknown: 0, input: 0, output: 0, cached: 0, promptChars: 0 };
    return { since: null, total: empty, untasked: { ...empty }, days: [], tasks: [] };
  }
  async getSnapshot(groupId: string): Promise<GroupSnapshot> {
    const group = this.getGroup(groupId);
    const topics = this.topics.filter((t) => t.groupId === groupId);
    const members = this.members.filter((m) => m.groupId === groupId);
    const events: GroupEvent[] = [];
    for (const t of topics) events.push(...this.events.filter((e) => e.topicId === t.id).slice(-SNAPSHOT_LIMIT));
    events.sort((a, b) => a.id - b.id);
    return clone({
      group,
      topics,
      members,
      runtimes: members.map((m) => this.runtimes.get(m.id)!).filter(Boolean),
      tasks: this.tasks.filter((t) => t.groupId === groupId),
      discussions: this.discussions.filter((d) => d.groupId === groupId),
      events,
      spec: this.specs.get(groupId) ?? "",
    });
  }
  async searchEvents(groupId: string, query: string, opts: { memberId?: string | null; limit?: number } = {}) {
    await sleep(120);
    const terms = searchTerms(query);
    const id = searchIdOf(query);
    const ok = (e: GroupEvent) => e.groupId === groupId && (opts.memberId === undefined || e.memberId === opts.memberId);
    const hits = this.events.filter((e) => ok(e) && (e.id === id || matchesTerms(e, terms))).sort((a, b) => (a.id === id ? -1 : b.id === id ? 1 : b.id - a.id));
    return clone(hits.slice(0, opts.limit ?? 50));
  }
  async loadEarlier(groupId: string, topicId: string, beforeId: number, limit = EARLIER_PAGE) {
    await sleep(300);
    const list = this.events.filter((e) => e.groupId === groupId && e.topicId === topicId && e.id < beforeId);
    return clone(list.slice(-limit));
  }
  async updateGroup(groupId: string, patch: Parameters<HubApi["updateGroup"]>[1]) {
    const g = this.getGroup(groupId);
    Object.assign(g, patch);
    this.emit({ type: "group", group: g });
    if (patch.hostMemberId !== undefined) {
      const name = this.members.find((m) => m.id === patch.hostMemberId)?.name;
      this.system(g.id, this.mainTopic(g.id).id, name ? `${name} 被设为主持人` : "已取消主持人");
    }
    return clone(g);
  }
  async archiveGroup(groupId: string) {
    const g = this.getGroup(groupId);
    g.status = "archived";
    this.emit({ type: "group", group: g });
  }
  async pickDirectory() {
    await sleep(200);
    return `D:\\work\\demo-${Math.floor(Math.random() * 900 + 100)}`;
  }
  async inspectDirectory(dir: string) {
    await sleep(150);
    return fakeDirInfo(dir);
  }
  async listInbox(groupId: string): Promise<InboxItem[]> {
    const items: InboxItem[] = [];
    for (const e of this.events) {
      if (e.groupId !== groupId) continue;
      if (e.kind === "approval") {
        const p = e.payload as ApprovalPayload;
        if (!p.decision) items.push({ kind: "approval", key: "a" + e.id, eventId: e.id, topicId: e.topicId, memberId: e.memberId, createdAt: e.createdAt, title: p.safeSummary ?? p.action + "：" + p.detail.split(String.fromCharCode(10))[0] });
      } else if (e.kind === "artifact") {
        const p = e.payload as ArtifactPayload;
        if (p.type === "diff" && !p.mergedAt && !p.supersededBy && !p.mergedWith) {
          items.push({ kind: "diff", key: "d" + e.id, eventId: e.id, topicId: e.topicId, memberId: e.memberId, createdAt: e.createdAt, title: p.title, detail: p.stat, conflict: p.mergeCheck === "conflict" || undefined });
        }
      }
    }
    for (const e of this.events) {
      if (e.groupId !== groupId || e.kind !== "message") continue;
      const p = e.payload as MessagePayload;
      if (p.toUser && !p.userAckAt && !p.recalledAt) items.push({ kind: "mention", key: "m" + e.id, eventId: e.id, topicId: e.topicId, memberId: e.memberId, createdAt: e.createdAt, title: p.text.slice(0, 120), options: p.options });
    }
    for (const t of this.tasks) {
      if (t.groupId === groupId && t.proposed && !t.cancelled) items.push({ kind: "task", key: "t" + t.id, taskId: t.id, topicId: t.topicId, memberId: t.assignedBy, createdAt: t.createdAt, title: t.code + "「" + t.title + "」", detail: t.acceptance ? "验收条件：" + t.acceptance : undefined });
    }
    for (const d of this.discussions) {
      if (d.groupId === groupId && d.status === "done" && d.conclusion && !d.adoptedAt) items.push({ kind: "conclusion", key: "c" + d.id, discussionId: d.id, topicId: d.topicId, memberId: null, createdAt: d.createdAt, title: "讨论「" + d.question.slice(0, 60) + "」有结论了", detail: d.conclusion.slice(0, 300) });
    }
    return items.sort((a, b) => b.createdAt - a.createdAt);
  }

  async listMilestones(groupId: string): Promise<Milestone[]> {
    return collectMilestones({
      events: this.events.filter((e) => e.groupId === groupId),
      tasks: this.tasks.filter((t) => t.groupId === groupId),
      discussions: this.discussions.filter((d) => d.groupId === groupId),
    });
  }

  async captureWindow(): Promise<AttachmentUpload> {
    const c = document.createElement("canvas");
    c.width = 480;
    c.height = 300;
    const g = c.getContext("2d")!;
    g.fillStyle = "#f4f4f6";
    g.fillRect(0, 0, 480, 300);
    g.fillStyle = "#5b6cff";
    g.fillRect(0, 0, 120, 300);
    g.fillStyle = "#222";
    g.font = "20px sans-serif";
    g.fillText("群匠（示例截图）", 140, 50);
    const blob = await new Promise<Blob>((r) => c.toBlob((b) => r(b!), "image/png"));
    return { name: "群窗口截图.png", mime: "image/png", data: new Uint8Array(await blob.arrayBuffer()) };
  }

  async openPreview(url: string): Promise<void> {
    if (!/^https?:\/\//i.test(url.trim())) throw new Error("地址不对：要以 http:// 或 https:// 开头");
    window.open(url, "_blank", "noopener");
  }

  async capturePage(url: string): Promise<AttachmentUpload> {
    if (!/^https?:\/\//i.test(url.trim())) throw new Error("地址不对：要以 http:// 或 https:// 开头");
    const c = document.createElement("canvas");
    c.width = 640;
    c.height = 400;
    const g = c.getContext("2d")!;
    g.fillStyle = "#ffffff";
    g.fillRect(0, 0, 640, 400);
    g.fillStyle = "#e9ecf5";
    g.fillRect(0, 0, 640, 48);
    g.fillStyle = "#222";
    g.font = "18px sans-serif";
    g.fillText(`网页截图（示例）：${url}`, 20, 30);
    const blob = await new Promise<Blob>((r) => c.toBlob((b) => r(b!), "image/png"));
    return { name: "网页截图.png", mime: "image/png", data: new Uint8Array(await blob.arrayBuffer()) };
  }

  async cleanupWorktrees(groupId: string): Promise<WorktreeCleanup> {
    await sleep(500);
    const g = this.getGroup(groupId);
    if (g.useGit === false) throw new Error("这个群不用 git 仓库，没有 worktree 要清理");
    const ms = this.members.filter((m) => m.groupId === groupId && !m.removed);
    const out: WorktreeCleanup = {
      removed: ms.filter((m) => m.permissionTier === "readonly").map((m) => ({ path: `…/ro-${m.id}`, who: `${m.name}（只读副本）` })),
      kept: ms.filter((m) => m.permissionTier !== "readonly").map((m) => ({ path: `…/rw-${m.id}`, who: m.name, reason: "分支上还有 1 个没合并的提交" })),
    };
    this.system(
      groupId,
      this.mainTopic(groupId).id,
      [
        out.removed.length ? `清掉了 ${out.removed.length} 个用完的工作区：${out.removed.map((x) => x.who).join("、")}（分支都留着，下次叫醒时会重新建）` : "没有可以清的工作区",
        ...(out.kept.length ? [`留着 ${out.kept.length} 个：${out.kept.map((x) => `${x.who}（${x.reason}）`).join("；")}`] : []),
      ].join("\n"),
    );
    return out;
  }

  async openAttachment(_path: string, _reveal?: boolean): Promise<void> {
    throw new Error("示例数据里的附件只是演示，打不开");
  }

  async listGroupFiles(groupId: string): Promise<GroupFileItem[]> {
    const items: GroupFileItem[] = [];
    for (const e of this.events) {
      if (e.groupId !== groupId) continue;
      if (e.kind === "artifact") {
        const p = e.payload as ArtifactPayload;
        items.push({ eventId: e.id, source: "artifact", type: p.type, title: p.title, path: p.path, memberId: e.memberId, topicId: e.topicId, createdAt: e.createdAt, note: p.note, files: p.files, branch: p.branch, stat: p.stat });
      } else if (e.kind === "message") {
        for (const at of (e.payload as MessagePayload).attachments ?? []) items.push({ eventId: e.id, source: "attachment", title: at.name, path: at.path, memberId: e.memberId, topicId: e.topicId, createdAt: e.createdAt, size: at.size });
      }
    }
    return items.reverse();
  }

  async listProjectDir(_groupId: string, relPath: string): Promise<DirEntry[]> {
    const t = Date.now() - 3_600_000;
    const d = (name: string, extra: Partial<DirEntry> = {}): DirEntry => ({ name, path: relPath ? relPath + "/" + name : name, dir: true, size: 0, mtime: t, ...extra });
    const f = (name: string, size: number): DirEntry => ({ name, path: relPath ? relPath + "/" + name : name, dir: false, size, mtime: t });
    const tree: Record<string, DirEntry[]> = {
      "": [d(".git", { dimmed: true }), d("node_modules", { dimmed: true }), d("src"), f("package.json", 812), f("README.md", 1630), f("SPEC.md", 4210)],
      src: [d("pages"), d("store"), f("main.tsx", 420)],
      "src/pages": [f("Login.tsx", 2860), f("logo.png", 5120)],
      "src/store": [f("index.ts", 3300)],
    };
    return tree[relPath] ?? [];
  }

  async previewGroupFile(_groupId: string, path: string): Promise<FilePreview> {
    const abs = /^[A-Z]:\\/.test(path) ? path : "D:\\work\\todo-app\\" + path.replace(/\//g, "\\");
    if (/\.png$/i.test(path)) {
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="120"><rect width="240" height="120" rx="16" fill="#5b6cff"/><text x="120" y="70" font-size="28" text-anchor="middle" fill="white" font-family="sans-serif">todo-app</text></svg>`;
      return { path: abs, size: 5120, mtime: Date.now(), kind: "image", dataUrl: "data:image/svg+xml;base64," + btoa(svg) };
    }
    if (/\.md$/i.test(path)) {
      const text = ["# SPEC", "", "## 1 目标", "", "登录页改成表单校验 + 记住我。", "", "## 2 模块地图", "", "| 模块 | 负责人 |", "| --- | --- |", "| src/pages | Astra |", "| src/store | Neon |", "", "- [x] 拆 store", "- [ ] 补测试", ""].join("\n");
      return { path: abs, size: 4210, mtime: Date.now(), kind: "text", text };
    }
    if (/node_modules|\.git/.test(path)) return { path: abs, size: 0, kind: "binary" };
    const code = SAMPLE_DIFF.split("\n")
      .filter((l) => !/^(@@|---|\+\+\+|diff)/.test(l))
      .map((l) => l.replace(/^[+ -]/, ""))
      .join("\n");
    return { path: abs, size: 2860, mtime: Date.now(), kind: "text", text: code };
  }

  async openGroupFile(_groupId: string, path: string, reveal?: boolean): Promise<void> {
    throw new Error(`示例数据里的文件只是演示，打不开（真的应用里会${reveal ? "在文件夹中显示" : "用默认程序打开"} ${path}）`);
  }

  async resolveMentionedPaths(_groupId: string, _memberId: string | null, paths: string[]): Promise<(string | null)[]> {
    const files = new Set(["package.json", "README.md", "SPEC.md", "src", "src/main.tsx", "src/pages", "src/pages/Login.tsx", "src/pages/logo.png", "src/store", "src/store/index.ts", "src/auth/session.ts"]);
    const root = "D:\\work\\todo-app\\";
    return paths.map((p) => {
      const rel = p.replace(/(?::\d+(?::\d+)?|#L\d+(?:-L?\d+)?)$/, "").replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/$/, "");
      const inRoot = rel.toLowerCase().startsWith("d:/work/todo-app/") ? rel.slice("d:/work/todo-app/".length) : rel;
      return files.has(inRoot) ? root + inRoot.replace(/\//g, "\\") : null;
    });
  }

  async sendMessage(groupId: string, topicId: string, text: string, uploads: AttachmentUpload[] = []) {
    const g = this.getGroup(groupId);
    const topic = this.topics.find((t) => t.id === topicId);
    if (!topic) throw new Error("话题不存在");
    if (!text.trim() && !uploads.length) throw new Error("消息不能为空");
    const attachments: Attachment[] = uploads.map((u) => ({ name: u.name, path: "C:\\Users\\me\\.ai-workgroup\\attachments\\" + u.name, size: u.data.byteLength, mime: u.mime }));
    const inTopic = this.members.filter((m) => m.groupId === groupId && !m.removed && (topic.memberIds === null || topic.memberIds.includes(m.id)));
    const mentioned = inTopic.filter((m) => text.includes(`@${m.name}`));
    const ev = this.addEvent(groupId, topicId, null, "message", { text: text.trim(), mentions: mentioned.map((m) => m.name), ...(attachments.length ? { attachments } : {}) } satisfies MessagePayload);
    if (g.frozen) {
      this.system(groupId, topicId, "群已冻结，这条消息不会唤醒任何成员", "warn");
    } else {
      const host = inTopic.find((m) => m.id === g.hostMemberId);
      const targets = mentioned.length ? mentioned : host ? [host] : [];
      for (const m of targets) void this.simulateTurn(m, topicId, ev.id, 1);
    }
    return clone(ev);
  }
  async createTopic(groupId: string, name: string, memberIds: string[] | null) {
    if (!name.trim()) throw new Error("话题名不能为空");
    const t: Topic = { id: this.id("t"), groupId, name: name.trim(), memberIds, createdAt: Date.now() };
    this.topics.push(t);
    this.emit({ type: "topic", topic: t });
    return clone(t);
  }
  async addTopicMembers(topicId: string, memberIds: string[]) {
    const t = this.topics.find((x) => x.id === topicId);
    if (!t) throw new Error("话题不存在");
    if (t.discussionId) throw new Error("讨论话题的参与者在发起讨论时定好了，不能再拉人");
    if (!t.memberIds) throw new Error("这个话题是全员的，群里的人都在");
    const add = [...new Set(memberIds)].filter((id) => this.members.some((m) => m.id === id && !m.removed) && !t.memberIds!.includes(id));
    if (!add.length) throw new Error("选的人都已经在这个话题里了");
    t.memberIds = [...t.memberIds, ...add];
    this.emit({ type: "topic", topic: clone(t) });
    const names = add.map((id) => this.members.find((m) => m.id === id)!.name).join("、");
    this.system(t.groupId, t.id, `把 ${names} 拉进了话题「${t.name}」：@ 它们时会先看到这个话题之前的记录`);
    return clone(t);
  }
  async privateTopic(memberId: string) {
    const m = this.members.find((x) => x.id === memberId && !x.removed);
    if (!m) throw new Error("成员不在群里");
    const found = this.topics.find((t) => t.groupId === m.groupId && !t.discussionId && t.memberIds?.length === 1 && t.memberIds[0] === m.id);
    if (found) return clone(found);
    let name = `和 ${m.name}`;
    for (let i = 2; this.topics.some((t) => t.groupId === m.groupId && t.name === name); i++) name = `和 ${m.name} ${i}`;
    const t = await this.createTopic(m.groupId, name, [m.id]);
    this.system(m.groupId, t.id, `和 ${m.name} 的私聊：这里的消息只有 ${m.name} 看得到，不用 @ 它就会回`);
    return t;
  }
  async addMember(groupId: string, draft: MemberDraft) {
    const m = this.makeMember(groupId, draft);
    this.emit({ type: "member", member: m });
    this.emit({ type: "runtime", groupId, runtime: this.runtimes.get(m.id)! });
    this.system(groupId, this.mainTopic(groupId).id, `${m.name} 加入了群`);
    return clone(m);
  }
  async updateMember(memberId: string, patch: Parameters<HubApi["updateMember"]>[1], opts: Parameters<HubApi["updateMember"]>[2] = {}) {
    const m = this.getMember(memberId);
    if (patch.name !== undefined && patch.name !== m.name) {
      const name = patch.name.trim();
      if (!name) throw new Error("成员名字不能为空");
      if (this.members.some((x) => x.groupId === m.groupId && !x.removed && x.id !== m.id && x.name === name)) {
        throw new Error(`群里已经有叫「${name}」的成员了`);
      }
    }
    const { permissionTier, ...rest } = patch;
    let target = permissionTier ?? m.permissionTier;
    if (permissionTier === undefined && patch.roleIds !== undefined && !sameRoleIds(patch.roleIds, m.roleIds)) {
      const t = suggestedTierOf(this.roles.filter((r) => patch.roleIds!.includes(r.id)));
      if (t) target = t;
    }
    const escalate = PERMISSION_ORDER.indexOf(target) > PERMISSION_ORDER.indexOf(m.permissionTier);
    // 需要提权但没确认：什么都不改
    if (escalate && !opts.confirmEscalation) return { member: clone(m), needsConfirm: true };
    Object.assign(m, rest);
    m.permissionTier = target;
    this.emit({ type: "member", member: m });
    this.system(m.groupId, this.mainTopic(m.groupId).id, `${m.name} 的配置已更新（权限：${PERMISSION_LABEL[m.permissionTier]}）${opts.applyNow ? "，立即生效" : "，下一轮生效"}`);
    return { member: clone(m), needsConfirm: false };
  }
  async removeMember(memberId: string) {
    const m = this.getMember(memberId);
    m.removed = true;
    this.turnToken.set(m.id, -1);
    this.emit({ type: "member", member: m });
    this.setRuntime(m.id, { state: "stopped", queued: 0 });
    this.system(m.groupId, this.mainTopic(m.groupId).id, `${m.name} 已移出群`);
  }
  async pauseMember(memberId: string, paused: boolean) {
    const m = this.getMember(memberId);
    this.setRuntime(m.id, { paused: paused || undefined });
    this.system(m.groupId, this.mainTopic(m.groupId).id, paused ? `已暂停 ${m.name}：排队的唤醒留着，继续之前不开新的一轮` : `${m.name} 继续干活`);
  }

  async resetMemberSession(memberId: string) {
    const m = this.getMember(memberId);
    this.setRuntime(m.id, { context: undefined, configStale: undefined });
    this.system(m.groupId, this.mainTopic(m.groupId).id, `已给 ${m.name} 开新会话：之前的对话不再带着，下次叫醒时它靠群聊记录和 SPEC 接上`);
  }

  async handOff(input: HandOffInput) {
    const from = this.getMember(input.fromId);
    const to = this.getMember(input.toId);
    const topicId = this.mainTopic(from.groupId).id;
    if (input.askFrom) {
      this.system(from.groupId, topicId, `你请 ${from.name} 写交接说明，准备把手上的活交给 ${to.name}`);
      return;
    }
    const moved = this.tasks.filter((t) => t.ownerId === from.id && t.status !== "done" && (!input.taskIds || input.taskIds.includes(t.id)));
    for (const t of moved) {
      t.ownerId = to.id;
      t.updatedAt = Date.now();
      this.emit({ type: "task", task: clone(t) });
    }
    this.system(from.groupId, topicId, `你让 ${from.name} 把${moved.map((t) => `${t.code}「${t.title}」`).join("、") || "手上的工作"}交接给了 ${to.name}`);
  }

  private remote: RemoteStatus = { enabled: false, urls: [], expiresAt: 0, port: 0 };
  private remoteToken(): string {
    return Math.random().toString(36).slice(2, 14) + Math.random().toString(36).slice(2, 14);
  }
  async getRemoteStatus(): Promise<RemoteStatus> {
    return clone(this.remote);
  }
  async setRemoteEnabled(enabled: boolean, hours = 8): Promise<RemoteStatus> {
    this.remote = enabled
      ? { enabled: true, port: 51823, expiresAt: Date.now() + hours * 3600_000, urls: [`http://192.168.1.23:51823/m/${this.remoteToken()}`, `http://10.0.0.8:51823/m/${this.remoteToken()}`] }
      : { enabled: false, urls: [], expiresAt: 0, port: 0 };
    return clone(this.remote);
  }
  async rotateRemoteLink(): Promise<RemoteStatus> {
    if (this.remote.enabled) this.remote.urls = this.remote.urls.map((u) => u.replace(/[^/]+$/, this.remoteToken()));
    return clone(this.remote);
  }

  async cancelQueued(memberId: string, seq: number) {
    const rt = this.runtimes.get(memberId);
    if (!rt) return;
    const queue = (rt.queue ?? []).filter((q) => q.seq !== seq);
    this.setRuntime(memberId, { queue, queued: queue.length });
  }

  async wakeNow(groupId: string, noticeId: number) {
    const ev = this.events.find((e) => e.id === noticeId && e.groupId === groupId);
    const p = ev?.payload as SystemPayload | undefined;
    if (!ev || !p?.wake) throw new Error(tr("这条提示没有可叫醒的成员", "There's no one to wake from this notice"));
    ev.payload = { ...p, wake: { ...p.wake, done: [...p.wake.memberIds] } };
    this.patchEvent(ev);
  }

  async interruptMember(memberId: string) {
    const m = this.getMember(memberId);
    this.turnToken.set(m.id, -1);
    for (const t of this.topics.filter((x) => x.groupId === m.groupId)) {
      this.emit({ type: "stream", groupId: m.groupId, topicId: t.id, memberId: m.id, view: null });
    }
    this.setRuntime(m.id, { state: "idle", queued: 0 });
    this.system(m.groupId, this.mainTopic(m.groupId).id, `已打断 ${m.name}`);
  }
  async steerMember(memberId: string, topicId: string, text: string) {
    const m = this.getMember(memberId);
    const ev = await this.sendMessage(m.groupId, topicId, `@${m.name} ${text.trim()}`);
    return ev;
  }
  async previewRoleCard(roleIds: string[], roleExtra: string, memberName: string) {
    const roles = roleIds.map((id) => this.roles.find((r) => r.id === id)).filter((r): r is Role => !!r);
    return composeRoleCard(roles, roleExtra, memberName || "成员");
  }
  async emergencyStop(groupId: string) {
    const g = this.getGroup(groupId);
    g.frozen = true;
    g.autoApprove = false;
    for (const m of this.members.filter((x) => x.groupId === groupId && !x.removed)) {
      this.turnToken.set(m.id, -1);
      for (const t of this.topics.filter((x) => x.groupId === groupId)) {
        this.emit({ type: "stream", groupId, topicId: t.id, memberId: m.id, view: null });
      }
      this.setRuntime(m.id, { state: "stopped", queued: 0 });
    }
    this.emit({ type: "group", group: g });
    this.system(groupId, this.mainTopic(groupId).id, "你按了急停：所有成员已打断，群已冻结", "warn");
  }
  async unfreeze(groupId: string) {
    const g = this.getGroup(groupId);
    g.frozen = false;
    for (const m of this.members.filter((x) => x.groupId === groupId && !x.removed)) this.setRuntime(m.id, { state: "idle" });
    this.emit({ type: "group", group: g });
    this.system(groupId, this.mainTopic(groupId).id, "群已解除冻结");
  }
  async decideApproval(eventId: number, decision: "allow" | "deny") {
    const ev = this.events.find((e) => e.id === eventId && e.kind === "approval");
    if (!ev) throw new Error("审批不存在");
    const p = ev.payload as ApprovalPayload;
    if (p.decision) throw new Error("这条审批已经处理过了");
    p.decision = decision;
    p.decidedAt = Date.now();
    this.patchEvent(ev);
  }
  async createTask(groupId: string, input: Parameters<HubApi["createTask"]>[1]) {
    if (!input.title.trim()) throw new Error("任务标题不能为空");
    const now = Date.now();
    const n = this.tasks.filter((t) => t.groupId === groupId).length + 1;
    const task: Task = { id: this.id("task"), groupId, code: `T-${n}`, status: "todo", assignedBy: null, proposed: false, createdAt: now, updatedAt: now, ...input, title: input.title.trim() };
    this.tasks.push(task);
    this.emit({ type: "task", task });
    this.addEvent(groupId, input.topicId, null, "task_update", { taskId: task.id, status: "todo", note: "新建任务" });
    return clone(task);
  }
  async updateTask(taskId: string, patch: Parameters<HubApi["updateTask"]>[1]) {
    const t = this.tasks.find((x) => x.id === taskId);
    if (!t) throw new Error("任务不存在");
    const statusChanged = patch.status !== undefined && patch.status !== t.status;
    Object.assign(t, patch, { updatedAt: Date.now() });
    if (patch.reviewerId === null) delete t.reviewerId;
    this.emit({ type: "task", task: t });
    if (statusChanged) this.addEvent(t.groupId, t.topicId, null, "task_update", { taskId: t.id, status: t.status });
    return clone(t);
  }
  async confirmTask(taskId: string, accept: boolean) {
    const t = this.tasks.find((x) => x.id === taskId);
    if (!t) throw new Error("任务不存在");
    if (accept) {
      t.proposed = false;
      t.updatedAt = Date.now();
      this.emit({ type: "task", task: t });
      this.addEvent(t.groupId, t.topicId, null, "task_update", { taskId: t.id, status: t.status, note: "你确认了主持人的提议" });
    } else {
      t.cancelled = true;
      t.updatedAt = Date.now();
      this.emit({ type: "task", task: t });
      this.system(t.groupId, t.topicId, `你撤回了提议的任务 ${t.code}「${t.title}」`);
    }
  }
  async cancelTask(taskId: string, reason = "") {
    const t = this.tasks.find((x) => x.id === taskId);
    if (!t) throw new Error("任务不存在");
    if (t.cancelled) throw new Error(`${t.code} 已经取消了`);
    if (t.status === "done" && !t.proposed) throw new Error(`${t.code} 已经做完了，不用取消`);
    t.cancelled = true;
    t.proposed = false;
    t.updatedAt = Date.now();
    this.emit({ type: "task", task: t });
    this.system(t.groupId, t.topicId, `你取消了任务 ${t.code}「${t.title}」${reason ? `：${reason}` : ""}`);
  }
  async appendToMessage(eventId: number, text: string, _att: unknown[] = [], to?: string[]) {
    const orig = this.events.find((e) => e.id === eventId);
    if (!orig || orig.kind !== "message" || orig.memberId !== null) throw new Error("只能给你自己发的消息追加");
    const op = orig.payload as MessagePayload;
    const targets = to ?? Object.keys(op.delivery ?? {});
    const delivery: Record<string, DeliveryState> = {};
    for (const id of targets) delivery[id] = this.runtimes.get(id)?.state === "running" ? "working" : "queued";
    const ev = this.addEvent(orig.groupId, orig.topicId, null, "message", {
      text: text.trim(),
      mentions: targets.map((id) => this.members.find((m) => m.id === id)?.name ?? id),
      appendTo: eventId,
      delivery,
      ...(targets.length && Object.values(delivery).every((s) => s === "working") ? { steered: true } : {}),
    } satisfies MessagePayload);
    return ev;
  }
  async answerUser(eventId: number, text: string) {
    const ev = this.events.find((e) => e.id === eventId);
    if (!ev || ev.kind !== "message" || ev.memberId === null) throw new Error("这条不是成员 @你 的消息");
    const name = this.members.find((m) => m.id === ev.memberId)?.name;
    const sent = await this.sendMessage(ev.groupId, ev.topicId, (name ? "@" + name + " " : "") + "回 #" + ev.id + "：" + text);
    ev.payload = { ...(ev.payload as MessagePayload), userReply: text, userAckAt: Date.now() };
    this.patchEvent(ev);
    return sent;
  }

  async ackInbox(groupId: string, eventIds?: number[]) {
    for (const e of this.events) {
      if (e.groupId !== groupId || (eventIds?.length && !eventIds.includes(e.id))) continue;
      const p = e.payload as MessagePayload;
      if (e.kind === "message" && p.toUser && !p.userAckAt) {
        e.payload = { ...p, userAckAt: Date.now() };
        this.patchEvent(e);
      }
    }
  }

  async recallMessage(eventId: number) {
    const ev = this.events.find((e) => e.id === eventId);
    if (!ev || ev.kind !== "message" || ev.memberId !== null) throw new Error("只能撤回你自己发的消息");
    const p = ev.payload as MessagePayload;
    if (p.recalledAt) throw new Error("这条已经撤回了");
    const delivery = Object.fromEntries(Object.entries(p.delivery ?? {}).map(([k, v]) => [k, v === "queued" ? "cancelled" : v])) as Record<string, DeliveryState>;
    ev.payload = { ...p, recalledAt: Date.now(), delivery } satisfies MessagePayload;
    this.emit({ type: "event_patch", event: ev });
    return ev;
  }
  async startBackground(){return "demo"}
  async backgroundJobs(){return []}
  async backgroundLog(){return ""}
  async stopBackground(){}
  async cancelScheduledWake(memberId: string) {
    const rt = this.runtimes.get(memberId);
    const m = this.members.find((x) => x.id === memberId);
    if (!rt || !m || !rt.wakeAt) return;
    rt.wakeAt = undefined;
    rt.wakeNote = undefined;
    this.emit({ type: "runtime", groupId: m.groupId, runtime: { ...rt } });
    this.system(m.groupId, this.topics.find((t) => t.groupId === m.groupId)?.id ?? "", `你取消了 ${m.name} 约好的回来`);
  }
  // ---------- 讨论模式 ----------
  private discPayload(d: Discussion): DiscussionPayload {
    return {
      discussionId: d.id,
      topicId: d.topicId,
      order: d.order,
      earlyStop: d.earlyStop,
      question: d.question,
      memberIds: d.memberIds,
      round: d.round,
      maxRounds: d.maxRounds,
      status: d.status,
      conclusion: d.conclusion,
      adoptedAt: d.adoptedAt,
    };
  }
  /** 讨论有变化：讨论卡 event_patch + discussion 更新 */
  private syncDisc(d: Discussion) {
    const ev = this.events.find((e) => e.id === d.cardEventId);
    if (ev) {
      ev.payload = this.discPayload(d);
      this.patchEvent(ev);
    }
    this.emit({ type: "discussion", discussion: d });
  }
  private async streamSay(m: Member, topicId: string, full: string, alive: () => boolean): Promise<boolean> {
    this.setRuntime(m.id, { state: "running" });
    for (let i = 4; i < full.length; i += 5) {
      if (!alive()) break;
      this.emit({ type: "stream", groupId: m.groupId, topicId, memberId: m.id, view: { text: full.slice(0, i), mode: "reply" } });
      await sleep(90);
    }
    this.emit({ type: "stream", groupId: m.groupId, topicId, memberId: m.id, view: null });
    this.setRuntime(m.id, { state: "idle" });
    if (!alive()) return false;
    this.addEvent(m.groupId, topicId, m.id, "message", { text: full, mentions: [] });
    return true;
  }
  private async runDiscussion(d: Discussion) {
    const alive = () => d.status === "running" || d.status === "concluding";
    const LINES = [
      "我先抛个观点：先做最简单能跑通的版本，把接口设计得可替换。",
      "同意大方向，但要先确认边界情况：断网、重复提交、并发写。",
      "补充一点：测试要能在本地复现，不然后面改起来很痛苦。",
      "看了前面的发言，我觉得分歧不大，主要是先后顺序。",
      "我收回刚才的顾虑，按增量的方式做就行。",
      "最后一点：文档里要写清楚这个取舍，方便以后回看。",
    ];
    const speakers = d.memberIds.map((id) => this.members.find((m) => m.id === id)).filter((m): m is Member => !!m && !m.removed);
    const g = this.getGroup(d.groupId);
    const host = this.members.find((m) => m.id === g.hostMemberId && !m.removed);
    await sleep(500);
    for (let r = 1; r <= d.maxRounds; r++) {
      if (!alive()) return;
      d.round = r;
      this.syncDisc(d);
      const say = (m: Member, i: number) => this.streamSay(m, d.topicId, `第 ${r} 轮：${LINES[(r * 2 + i) % LINES.length]}`, alive);
      if (d.order === "round") {
        for (const [i, m] of speakers.entries()) if (!(await say(m, i))) return;
      } else {
        await Promise.all(speakers.map((m, i) => say(m, i)));
      }
      // 假 Hub 里主持人总是第 1 轮就判断有共识
      if (d.earlyStop && host && r < d.maxRounds) {
        await sleep(400);
        if (!alive()) return;
        this.system(d.groupId, d.topicId, `主持人 ${host.name} 判断第 ${r} 轮已达成共识，提前收场`);
        break;
      }
    }
    if (!alive()) return;
    if (!host) {
      d.status = "done";
      d.conclusion = null;
      this.syncDisc(d);
      this.system(d.groupId, d.topicId, "讨论结束：没有主持人，未生成结论");
      return;
    }
    d.status = "concluding";
    this.syncDisc(d);
    const conclusion = `共识：先做最简单能跑通的版本，接口设计成可替换。\n分歧：是否现在就处理并发写（${speakers.map((m) => m.name).join("、")} 意见不一）。\n建议决议：本里程碑不处理并发写，在 SPEC 里记为已知限制。`;
    if (!(await this.streamSay(host, d.topicId, `结论：\n${conclusion}`, alive))) return;
    d.conclusion = conclusion;
    d.status = "done";
    this.syncDisc(d);
  }
  async startDiscussion(groupId: string, input: Parameters<HubApi["startDiscussion"]>[1]) {
    const g = this.getGroup(groupId);
    const q = input.question.trim();
    if (!q) throw new Error("讨论问题不能为空");
    if (input.memberIds.length === 0) throw new Error("至少要一位参与者");
    if (input.maxRounds < 1 || input.maxRounds > 10) throw new Error("轮数是 1–10");
    if (!this.topics.some((t) => t.id === input.parentTopicId && t.groupId === groupId)) throw new Error("上级话题不存在");
    const now = Date.now();
    const topic: Topic = {
      id: this.id("t"),
      groupId,
      name: `讨论：${q.length > 16 ? `${q.slice(0, 16)}…` : q}`,
      memberIds: input.memberIds,
      discussionId: this.id("disc"),
      createdAt: now,
    };
    this.topics.push(topic);
    this.emit({ type: "topic", topic });
    const d: Discussion = {
      id: topic.discussionId!,
      groupId,
      topicId: topic.id,
      parentTopicId: input.parentTopicId,
      cardEventId: 0,
      question: q,
      memberIds: input.memberIds,
      order: input.order,
      earlyStop: input.earlyStop ?? false,
      maxRounds: input.maxRounds,
      round: 0,
      status: "running",
      conclusion: null,
      adoptedAt: null,
      createdAt: now,
    };
    this.discussions.push(d);
    d.cardEventId = this.addEvent(groupId, input.parentTopicId, null, "discussion", this.discPayload(d)).id;
    this.emit({ type: "discussion", discussion: d });
    if (g.frozen) {
      d.status = "stopped";
      this.syncDisc(d);
      this.system(groupId, topic.id, "群已冻结，讨论没有开始", "warn");
    } else {
      void this.runDiscussion(d);
    }
    return clone(d);
  }
  async stopDiscussion(discussionId: string) {
    const d = this.discussions.find((x) => x.id === discussionId);
    if (!d) throw new Error("讨论不存在");
    if (d.status !== "running" && d.status !== "concluding") throw new Error("讨论已经结束了");
    d.status = "stopped";
    for (const id of d.memberIds) {
      this.emit({ type: "stream", groupId: d.groupId, topicId: d.topicId, memberId: id, view: null });
      this.setRuntime(id, { state: "idle" });
    }
    const host = this.getGroup(d.groupId).hostMemberId;
    if (host) this.emit({ type: "stream", groupId: d.groupId, topicId: d.topicId, memberId: host, view: null });
    this.syncDisc(d);
    this.system(d.groupId, d.topicId, `你叫停了讨论（进行到第 ${d.round} 轮）`, "warn");
  }
  async adoptConclusion(discussionId: string) {
    const d = this.discussions.find((x) => x.id === discussionId);
    if (!d) throw new Error("讨论不存在");
    if (d.conclusion === null) throw new Error("这场讨论没有结论");
    if (d.adoptedAt !== null) throw new Error("已经采纳过了");
    d.adoptedAt = Date.now();
    const spec = this.specs.get(d.groupId) ?? "";
    this.specs.set(d.groupId, `${spec.trimEnd()}\n\n### 讨论结论：${d.question}\n${d.conclusion}\n`);
    this.emit({ type: "spec", groupId: d.groupId, spec: this.specs.get(d.groupId)! });
    this.syncDisc(d);
    this.system(d.groupId, d.parentTopicId, `已把讨论「${d.question}」的结论写进 SPEC.md`);
  }

  async mergeArtifact(eventId: number) {
    await sleep(500);
    const ev = this.events.find((e) => e.id === eventId && e.kind === "artifact");
    if (!ev) throw new Error("产物不存在");
    const p = ev.payload as ArtifactPayload;
    if (p.mergedAt) throw new Error("已经合并过了");
    if (p.mergeCheck === "conflict") {
      p.mergeError = `合并失败：${(p.conflictFiles ?? []).join("、") || "有冲突"}`;
    } else {
      delete p.mergeError;
      p.mergedAt = Date.now();
      p.mergeCommit = "9f8e7d6c5b4a";
      this.system(ev.groupId, ev.topicId, `已把 ${p.branch ?? p.title} 合并到主分支`);
    }
    this.patchEvent(ev);
    return clone(ev);
  }
  async undoMerge(eventId: number) {
    await sleep(400);
    const ev = this.events.find((e) => e.id === eventId && e.kind === "artifact");
    if (!ev) throw new Error("产物不存在");
    const p = ev.payload as ArtifactPayload;
    if (!p.mergedAt) throw new Error("这张卡还没合并");
    p.revertedAt = Date.now();
    p.revertCommit = "a1b2c3d4e5f6";
    this.patchEvent(ev);
    this.system(ev.groupId, ev.topicId, `已撤回合并「${p.title}」：在你的分支上加了一个反向提交 a1b2c3d，历史没有改写。要找回这些改动，点卡上的「重新合并」`);
    return clone(ev);
  }
  async redoMerge(eventId: number) {
    await sleep(400);
    const ev = this.events.find((e) => e.id === eventId && e.kind === "artifact");
    if (!ev) throw new Error("产物不存在");
    const p = ev.payload as ArtifactPayload;
    if (!p.revertedAt) throw new Error("这张卡没有撤回过");
    delete p.revertedAt;
    delete p.revertCommit;
    p.mergeCommitPlain = true;
    this.patchEvent(ev);
    this.system(ev.groupId, ev.topicId, `已重新合并「${p.title}」（提交 f6e5d4c）`);
    return clone(ev);
  }
  async fullArtifactDiff(eventId: number) {
    const ev = this.events.find((e) => e.id === eventId);
    const p = ev?.payload as ArtifactPayload | undefined;
    return { diff: p?.diff ?? "", truncated: false };
  }
  async recheckArtifact(eventId: number) {
    await sleep(600);
    const ev = this.events.find((e) => e.id === eventId && e.kind === "artifact");
    if (!ev) throw new Error("产物不存在");
    const p = ev.payload as ArtifactPayload;
    p.mergeCheck = "clean";
    p.conflictFiles = [];
    delete p.mergeError;
    this.patchEvent(ev);
    return clone(ev);
  }
  async listProviders() {
    return clone(this.providers);
  }
  async refreshModels(providerId?: string) {
    await sleep(800);
    for (const p of this.providers) {
      if (providerId && p.id !== providerId) continue;
      p.loaded = true;
      delete p.discoveryError;
    }
    this.emit({ type: "providers", providers: this.providers });
  }
  async addManualModel(providerId: string, model: { id: string; label?: string }) {
    const p = this.providers.find((x) => x.id === providerId);
    if (!p) throw new Error("接入方式不存在");
    const id = model.id.trim();
    if (!id) throw new Error("模型 id 不能为空");
    if (p.models.some((m) => m.id === id)) throw new Error(`模型 ${id} 已存在`);
    p.models.push({ id, label: model.label?.trim() || id, efforts: [], source: "manual" });
    this.emit({ type: "providers", providers: this.providers });
  }
  async removeManualModel(providerId: string, modelId: string) {
    const p = this.providers.find((x) => x.id === providerId);
    if (!p) throw new Error("接入方式不存在");
    p.models = p.models.filter((m) => !(m.id === modelId && m.source === "manual"));
    this.emit({ type: "providers", providers: this.providers });
  }
  async setProviderConcurrency(providerId: string, n: number) {
    const p = this.providers.find((x) => x.id === providerId);
    if (!p) throw new Error("接入方式不存在");
    if (!Number.isInteger(n) || n < 1 || n > 3) throw new Error("同时最多跑的成员数是 1–3");
    p.maxConcurrent = n;
    this.emit({ type: "providers", providers: this.providers });
  }
  private apiKeys = new Map<string, string>([["api-5e1f0c2a", "sk-mock-0000009f3k"]]);
  async detectApiProvider(input: ApiDetectInput) {
    await sleep(700);
    if (!cleanBaseUrl(input.baseUrl)) throw new Error("请填 Base URL");
    if (!input.apiKey && !input.providerId) throw new Error("请填 API Key");
    if (input.apiKey?.includes("*")) throw new Error("这个 Key 看起来打了码（含 *），请填完整的 Key");
    return mockDetect(input.baseUrl);
  }
  async testApiProvider(input: ApiTestInput): Promise<ApiTestResult> {
    await sleep(900);
    if (input.apiKey?.includes("bad")) return { ok: false, latencyMs: 412, message: "Key 无效或没有权限：Incorrect API key provided: sk-***" };
    const no = /lite|vision/.test(input.model);
    return {
      ok: true,
      toolSupport: no ? "no" : "yes",
      latencyMs: 640,
      message: no ? "连接正常，不支持工具调用，只能当「只聊天」成员" : "连接正常，支持工具调用",
      reply: no ? "ok" : "",
    };
  }
  async saveApiProvider(input: ApiProviderInput) {
    await sleep(300);
    if (!input.vendor.trim()) throw new Error("请给这个接入起个名字");
    if (!input.models.length) throw new Error("至少选一个模型");
    const prev = input.id ? this.providers.find((p) => p.id === input.id) : undefined;
    if (!prev && !input.apiKey) throw new Error("请填 API Key");
    const id = prev?.id ?? `api-${Math.random().toString(16).slice(2, 10)}`;
    if (input.apiKey) this.apiKeys.set(id, input.apiKey);
    const toolSupport = { ...(prev?.api?.toolSupport ?? {}), ...(input.toolSupport ?? {}) };
    const view: ProviderView = {
      id,
      label: input.vendor.trim(),
      maxConcurrent: prev?.maxConcurrent ?? 1,
      loaded: true,
      api: {
        vendor: input.vendor.trim(),
        kind: input.kind,
        baseUrl: cleanBaseUrl(input.baseUrl),
        keyHint: keyHint(this.apiKeys.get(id) ?? ""),
        maxSteps: input.maxSteps ?? API_DEFAULTS.maxSteps,
        maxOutputTokens: input.maxOutputTokens ?? 0,
        toolSupport,
      },
      models: input.models.map((m) => ({
        id: m.id,
        label: `${m.label ?? m.id}${toolSupport[m.id] === "no" ? "（只聊天）" : ""}`,
        efforts: ["medium"],
        defaultEffort: "medium",
        ...(m.contextWindow ? { contextWindow: m.contextWindow } : {}),
        inputs: [API_KIND_LABEL[input.kind]],
        source: "discovered",
      })),
    };
    if (prev) Object.assign(prev, view);
    else this.providers.push(view);
    this.emit({ type: "providers", providers: this.providers });
    return clone(view);
  }
  async deleteApiProvider(providerId: string, force = false): Promise<ApiProviderUsage> {
    const usedBy = this.members
      .filter((m) => !m.removed && m.providerId === providerId)
      .map((m) => ({ groupName: this.groups.find((g) => g.id === m.groupId)?.name ?? "？", memberName: m.name }));
    if (usedBy.length && !force) return { deleted: false, usedBy };
    this.providers = this.providers.filter((p) => p.id !== providerId);
    this.apiKeys.delete(providerId);
    this.emit({ type: "providers", providers: this.providers });
    return { deleted: true, usedBy };
  }
  async testAcpAgent(input: { name: string; command: string; args: string[] }): Promise<AcpTestResult> {
    await new Promise((r) => setTimeout(r, 700));
    const cmd = input.command.trim().toLowerCase();
    if (cmd.includes("missing")) return { ok: false, ms: 700, httpMcp: false, resume: false, systemPrompt: false, models: [], modes: [], error: `无法启动 ${input.command}: spawn ENOENT` };
    if (cmd.includes("goose")) return { ok: true, ms: 1300, agentName: "goose", agentVersion: "1.9.0", protocolVersion: 1, httpMcp: false, resume: true, systemPrompt: false, models: [], modes: [] };
    return { ok: true, ms: 1800, agentName: "Gemini CLI", agentVersion: "0.21.0", protocolVersion: 1, httpMcp: true, resume: true, systemPrompt: false, models: ["gemini-3-pro", "gemini-3-flash"], modes: ["default", "autoEdit", "yolo"] };
  }
  async saveAcpAgent(input: { id?: string; name: string; command: string; args: string[]; models: string[] }): Promise<ProviderView> {
    if (!input.command.trim()) throw new Error("请填启动命令（例如 gemini）");
    const id = input.id ?? "acp-" + Math.random().toString(16).slice(2, 10);
    const view: ProviderView = {
      id,
      label: input.name.trim() || input.command.trim(),
      models: [{ id: "default", label: "它自己的默认模型", efforts: [] }, ...input.models.map((m) => ({ id: m, label: m, efforts: [] }))],
      loaded: true,
      maxConcurrent: 1,
      acp: { command: input.command.trim(), args: input.args, models: input.models },
    };
    const i = this.providers.findIndex((p) => p.id === id);
    if (i >= 0) this.providers[i] = view;
    else this.providers.push(view);
    this.emit({ type: "providers", providers: this.providers });
    return clone(view);
  }
  async deleteAcpAgent(providerId: string, force = false): Promise<ApiProviderUsage> {
    return this.deleteApiProvider(providerId, force);
  }
  async listRoles() {
    return clone(this.roles);
  }
  async saveRole(role: Omit<Role, "builtin"> & { id?: string }) {
    if (!role.name.trim()) throw new Error("角色名不能为空");
    const existing = role.id ? this.roles.find((r) => r.id === role.id) : undefined;
    if (existing?.builtin) throw new Error("内置角色不能直接改，请先复制");
    let saved: Role;
    if (existing) {
      Object.assign(existing, role);
      saved = existing;
    } else {
      saved = { ...role, id: this.id("role"), builtin: false };
      this.roles.push(saved);
    }
    this.emit({ type: "roles", roles: this.roles });
    return clone(saved);
  }
  async deleteRole(roleId: string) {
    const r = this.roles.find((x) => x.id === roleId);
    if (!r) throw new Error("角色不存在");
    if (r.builtin) throw new Error("内置角色不能删除");
    this.roles = this.roles.filter((x) => x.id !== roleId);
    this.emit({ type: "roles", roles: this.roles });
  }
  async listCards() {
    return clone(this.cards);
  }
  async saveCard(card: Omit<Card, "id"> & { id?: string }) {
    const existing = card.id ? this.cards.find((c) => c.id === card.id) : undefined;
    let saved: Card;
    if (existing) {
      Object.assign(existing, card);
      saved = existing;
    } else {
      saved = { ...card, id: this.id("card") };
      this.cards.push(saved);
    }
    this.emit({ type: "cards", cards: this.cards });
    return clone(saved);
  }
  async deleteCard(cardId: string) {
    this.cards = this.cards.filter((c) => c.id !== cardId);
    this.emit({ type: "cards", cards: this.cards });
  }
}

/** 把 MockHub 包成和 preload 一样的 AiwgBridge：参数和结果都深拷贝，模拟 IPC 的结构化克隆和延迟 */
export function createMockBridge(): AiwgBridge {
  // 地址带 ?empty 时从零开始（看首次使用的样子）
  const hub = new MockHub(!new URLSearchParams(window.location.search).has("empty"));
  return {
    call<M extends HubMethod>(method: M, ...args: Parameters<HubApi[M]>): ReturnType<HubApi[M]> {
      const fn = hub[method] as unknown as (...a: unknown[]) => Promise<unknown>;
      const p = sleep(60)
        .then(() => fn.apply(hub, clone(args) as unknown[]))
        .then((r) => clone(r));
      return p as unknown as ReturnType<HubApi[M]>;
    },
    onUpdate(listener) {
      return hub.subscribe(listener);
    },
    // 浏览器里没有 nativeTheme：只记住选择，外观仍跟随系统
    getTheme: async () => (localStorage.getItem("aiwg-theme") as ThemeMode | null) ?? "system",
    setTheme: async (mode) => localStorage.setItem("aiwg-theme", mode),
    getLang: async () => (localStorage.getItem("aiwg-lang") === "en" ? "en" : "zh"),
    setLang: async (lang) => localStorage.setItem("aiwg-lang", lang),
    modelPack:async()=>({busy:false,percent:0,message:"",engine:"ollama",reuse:false,online:false,chunks:0,searches:0,semantic:0,weak:0,reused:0,fallback:0}),
    installUpdate: async () => undefined,
    cancelUpdate: async () => undefined,
    getInstallState: async () => ({ phase: "idle" }),
    onInstallState: () => () => {},
    appVersion: async () => "0.0.0",
    checkRelease: async () => ({ status: "current", latest: "0.0.0", url: "https://github.com/FriedOnion2/CrewDesk/releases" }),
    checkUpdates: async () =>
      new URLSearchParams(location.search).has("updates")
        ? [
            { id: "app-0.2.0", text: "群匠有新版本 v0.2.0（你现在用的是 v0.1.10）", action: { label: "去下载", url: "https://github.com/FriedOnion2/CrewDesk/releases" } },
            { id: "claude-old", text: "你的 Claude Code 是 2.1.311，比较旧（群匠要 2.1.326 起），先用兼容方式连它。建议在终端运行下面的命令更新：", command: "claude update" },
          ]
        : [],
    openReleasePage: async (url) => void window.open(url, "_blank"),
    // 浏览器里没有系统通知：在控制台里用 __aiwgOpen({groupId, topicId, eventId}) 模拟点通知
    onOpen(listener) {
      (window as unknown as { __aiwgOpen?: typeof listener }).__aiwgOpen = listener;
      return () => delete (window as unknown as { __aiwgOpen?: typeof listener }).__aiwgOpen;
    },
  };
}

