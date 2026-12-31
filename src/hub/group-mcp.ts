import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { randomBytes } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { guideSections, memberGuide, type GuideSection } from "./member-guide.js";

/** 群里的一条记录：成员通过群聊 MCP 发出的东西（内存后端用）。 */
export interface GroupPost {
  seq: number;
  ts: number;
  memberId: string;
  memberName: string;
  kind: "message" | "artifact" | "task_update" | "approval_request" | "task_create" | "task_cancel" | "schedule_wake" | "conclusion" | "handoff";
  body: Record<string, unknown>;
}

export interface Identity {
  memberId: string;
  memberName: string;
}

export interface ArtifactArgs {
  type: "file" | "diff" | "image";
  path: string;
  title: string;
  note?: string;
}

export interface CreateTaskArgs {
  title: string;
  owner: string;
  acceptance?: string;
  scopeGlobs?: string[];
  dependsOn?: string[];
  reviewer?: string;
}

/**
 * 群聊 MCP 工具背后的实现。Hub 用数据库实现它；M0 和单测用内存实现。
 * 方法返回给成员看的一句话结果；抛错时成员会看到错误信息。
 */
export interface GroupBackend {
  research?(who:Identity,input:string):Promise<string>;
  graph?(who:Identity,query:string):Promise<string>;
  readSkill?(who:Identity,name:string,page:number):Promise<string>;
  table?(who:Identity,query:string):Promise<unknown>;
  assets?(who:Identity,paths:string[]):Promise<unknown>;
  historyBatch?(who:Identity,queries:string[]):Promise<unknown>;
  readScope?(who:Identity):{turn:object;revision:number}|undefined;
  onFeature?(who:Identity,name:string,ok:boolean):void;
  postMessage(who: Identity, text: string, mentions: string[], options?: string[], replyTo?: number, cc?: string[], topic?: string): Promise<string>;
  shareArtifact(who: Identity, args: ArtifactArgs): Promise<string>;
  updateTask(who: Identity, args: { taskId: string; status: "doing" | "blocked" | "review" | "done"; checkpoint?: boolean; note?: string }): Promise<string>;
  /** 阻塞直到用户批复 */
  requestApproval(who: Identity, args: { action: string; reason: string }): Promise<"allow" | "deny">;
  readSpec?(who: Identity, offset: number, version?: string, query?: string, checkOnly?: boolean, fields?: string[]): Promise<unknown>;
  /** 负责「压缩 SPEC.md」的成员交压缩稿：Hub 检查后写入 */
  compactSpec?(who: Identity, args: { version: string; spec: string; archive: string; reason?: string }): Promise<string>;
  readHistory(who: Identity, since: number | undefined, limit: number, includeMeta?: boolean, offset?: number, task?: string, query?: string): Promise<unknown>;
  /** 按关键词或 #序号搜群记录（只搜它所在的话题），from 是成员名或「用户」 */
  searchHistory(who: Identity, query: string, opts: { from?: string; limit: number }): Promise<unknown>;
  createTask(who: Identity, args: CreateTaskArgs): Promise<string>;
  /** 主持人取消自己派出的任务 */
  cancelTask(who: Identity, args: { taskId: string; reason?: string }): Promise<string>;
  /** 截本机网页发到群里，返回图片文件路径 */
  capturePage(who: Identity, args: { url: string; title?: string }): Promise<string>;
  /** 约个时间让 Hub 再叫醒自己（minutes 为 0 时取消） */
  scheduleWake(who: Identity, args: { plan?:string; minutes: number; note?: string; untilFile?: string; waitFor?: string[]; failFile?:string }): Promise<string>;
  /** 主持人给讨论写结论 */
  concludeDiscussion(who: Identity, conclusion: string): Promise<string>;
  /** 把手上的工作交接给另一个成员 */
  handOff(who: Identity, args: { to: string; summary: string; task_codes?: string[] }): Promise<string>;
  /** 主持人往别的成员正在跑的这一轮里插话；它没在干活时按普通 @ 发出 */
  steerMember(who: Identity, args: { to: string; text: string }): Promise<string>;
}

/** 内存后端：M0 和单测用，行为和最初的版本一致 */
export class MemoryGroupBackend implements GroupBackend {
  readonly posts: GroupPost[] = [];
  private listeners = new Set<(p: GroupPost) => void>();
  readonly approvalResolvers = new Map<number, (d: "allow" | "deny") => void>();

  onPost(l: (p: GroupPost) => void): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }

  private record(who: Identity, kind: GroupPost["kind"], body: Record<string, unknown>): GroupPost {
    const post: GroupPost = { seq: this.posts.length + 1, ts: Date.now(), ...who, kind, body };
    this.posts.push(post);
    for (const l of this.listeners) l(post);
    return post;
  }

  async postMessage(who: Identity, text: string, mentions: string[], options?: string[]): Promise<string> {
    return `已发到群里（#${this.record(who, "message", { text, mentions, ...(options?.length ? { options } : {}) }).seq}）`;
  }
  async shareArtifact(who: Identity, args: ArtifactArgs): Promise<string> {
    return `产物卡片已发到群里（#${this.record(who, "artifact", { ...args }).seq}）`;
  }
  async updateTask(who: Identity, args: { taskId: string; status: string; note?: string }): Promise<string> {
    return `任务状态已更新（#${this.record(who, "task_update", { ...args }).seq}）`;
  }
  requestApproval(who: Identity, args: { action: string; reason: string }): Promise<"allow" | "deny"> {
    const p = this.record(who, "approval_request", { ...args });
    return new Promise((resolve) => this.approvalResolvers.set(p.seq, resolve));
  }
  async readHistory(_who: Identity, since: number | undefined, limit: number): Promise<unknown> {
    const items = since !== undefined ? this.posts.filter((p) => p.seq > since).slice(0, limit) : this.posts.slice(-limit);
    return items.map((p) => ({ seq: p.seq, from: p.memberName, kind: p.kind, ...p.body }));
  }
  async searchHistory(_who: Identity, query: string, opts: { from?: string; limit: number }): Promise<unknown> {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    return this.posts
      .filter((p) => (!opts.from || p.memberName === opts.from) && words.every((w) => JSON.stringify(p.body).toLowerCase().includes(w)))
      .slice(-opts.limit)
      .reverse()
      .map((p) => ({ seq: p.seq, from: p.memberName, kind: p.kind, ...p.body }));
  }
  async createTask(who: Identity, args: CreateTaskArgs): Promise<string> {
    return `任务已创建（#${this.record(who, "task_create", { ...args }).seq}）`;
  }
  async cancelTask(who: Identity, args: { taskId: string; reason?: string }): Promise<string> {
    return `任务已取消（#${this.record(who, "task_cancel", { ...args }).seq}）`;
  }
  async capturePage(who: Identity, args: { url: string; title?: string }): Promise<string> {
    return `截图卡片已发到群里（#${this.record(who, "artifact", { type: "image", path: args.url, title: args.title ?? args.url }).seq}）`;
  }
  async scheduleWake(who: Identity, args: { plan?:string; minutes: number; note?: string; untilFile?: string; waitFor?: string[]; failFile?:string }): Promise<string> {
    return `已约好 ${args.minutes} 分钟后回来（#${this.record(who, "schedule_wake", { ...args }).seq}）`;
  }
  async concludeDiscussion(who: Identity, conclusion: string): Promise<string> {
    return `结论已记下（#${this.record(who, "conclusion", { conclusion }).seq}）`;
  }

  async handOff(who: Identity, args: { to: string; summary: string; task_codes?: string[] }): Promise<string> {
    return `已交接给 ${args.to}（#${this.record(who, "handoff", args).seq}）`;
  }

  async steerMember(who: Identity, args: { to: string; text: string }): Promise<string> {
    return `已插话给 ${args.to}（#${this.record(who, "message", { text: `@${args.to} ${args.text}`, mentions: [args.to], steered: true }).seq}）`;
  }
}

/**
 * 本机群聊 MCP 服务（Streamable HTTP，无状态）。
 * 每个成员拿一个 Bearer 令牌，服务端据此知道是谁在发言；工具的实际效果交给 GroupBackend。
 */
export class GroupMcpServer {
  private http: Server | undefined;
  private tokens = new Map<string, Identity>();
  readonly backend: GroupBackend;
  port = 0;

  constructor(backend?: GroupBackend) {
    this.backend = backend ?? new MemoryGroupBackend();
  }

  private get memory(): MemoryGroupBackend {
    if (!(this.backend instanceof MemoryGroupBackend)) throw new Error("只有内存后端支持这个方法");
    return this.backend;
  }

  /** 给成员签发令牌 */
  issueToken(memberId: string, memberName: string): string {
    const token = randomBytes(24).toString("hex");
    this.tokens.set(token, { memberId, memberName });
    return token;
  }

  revokeToken(token: string): void {
    this.tokens.delete(token);
  }

  /** 成员改名后更新令牌上的名字 */
  renameMember(memberId: string, memberName: string): void {
    for (const id of this.tokens.values()) if (id.memberId === memberId) id.memberName = memberName;
  }

  get url(): string {
    return `http://127.0.0.1:${this.port}/mcp`;
  }

  /** 内存后端：群记录 */
  history(): readonly GroupPost[] {
    return this.memory.posts;
  }

  /** 内存后端：订阅发言 */
  onPost(l: (p: GroupPost) => void): () => void {
    return this.memory.onPost(l);
  }

  /** 内存后端：用户在群里批复某条审批请求 */
  resolveApproval(seq: number, decision: "allow" | "deny"): boolean {
    const r = this.memory.approvalResolvers.get(seq);
    if (!r) return false;
    this.memory.approvalResolvers.delete(seq);
    r(decision);
    return true;
  }

  async listen(port = 0): Promise<void> {
    this.http = createServer((req, res) => {
      this.handle(req, res).catch((e: unknown) => {
        if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: String(e) }));
      });
    });
    await new Promise<void>((resolve, reject) => {
      this.http!.once("error", reject);
      this.http!.listen(port, "127.0.0.1", () => resolve());
    });
    const addr = this.http.address();
    if (addr && typeof addr === "object") this.port = addr.port;
  }

  async close(): Promise<void> {
    if (this.backend instanceof MemoryGroupBackend) {
      for (const r of this.backend.approvalResolvers.values()) r("deny");
      this.backend.approvalResolvers.clear();
    }
    await new Promise<void>((resolve) => (this.http ? this.http.close(() => resolve()) : resolve()));
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const path = (req.url ?? "").split("?")[0];
    if (path !== "/mcp") {
      res.writeHead(404).end();
      return;
    }
    const auth = req.headers.authorization ?? "";
    const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
    const who = this.tokens.get(token);
    if (!who) {
      res.writeHead(401, { "content-type": "application/json" }).end(JSON.stringify({ error: "unknown member token" }));
      return;
    }
    if (req.method !== "POST") {
      // 无状态模式不提供 SSE 订阅流
      res.writeHead(405, { allow: "POST" }).end();
      return;
    }
    const body = await readJson(req);
    const server = this.buildServer(who);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, body);
  }

  private buildServer(who: Identity): McpServer {
    const server = new McpServer({ name: "group-chat", version: "0.1.0" });
    const ok = (text: string) => ({ content: [{ type: "text" as const, text }] });
    const fail = (e: unknown) => ({ content: [{ type: "text" as const, text: e instanceof Error ? e.message : String(e) }], isError: true });
    const b = this.backend;
    for (const t of GROUP_TOOLS) {
      server.registerTool(t.name, { description: t.description, inputSchema: t.shape }, async (args: Record<string, unknown>) =>
        invokeGroupTool(t,b,who,args).then(ok,fail),
      );
    }
    return server;
  }

  /** API 成员不走 MCP：按令牌认出是谁，直接调后端 */
  identify(token: string): Identity | undefined {
    const id = this.tokens.get(token);
    return id ? { ...id } : undefined;
  }
}

/** 群聊工具的定义：MCP 服务和 API 成员的工具循环共用同一份 */
export interface GroupToolDef {
  name: string;
  description: string;
  shape: z.ZodRawShape;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  run(b: GroupBackend, who: Identity, args: any): Promise<string>;
}

// Coalesce only identical in-flight history reads. Never cache completed calls,
 // filesystem data, approvals or mutations. A turn object belongs to one member.
const inFlight=new WeakMap<object,Map<string,Promise<string>>>();
function runGroupTool(tool:GroupToolDef,b:GroupBackend,who:Identity,args:Record<string,unknown>){
  const eligible=tool.name==="read_history"||tool.name==="search_history"||
    (tool.name==="read_context"&&args.queries&&!args.assets&&!args.spec&&!args.table&&!args.graph&&!args.research);
  const scope=eligible?b.readScope?.(who):undefined;
  if(!scope)return tool.run(b,who,args);
  const key=JSON.stringify([who.memberId,scope.revision,tool.name,Object.entries(args).sort(([a],[b])=>a.localeCompare(b))]);
  let calls=inFlight.get(scope.turn);
  if(!calls){calls=new Map();inFlight.set(scope.turn,calls)}
  const pending=calls.get(key);
  if(pending)return pending;
  const result=tool.run(b,who,args).finally(()=>calls.delete(key));
  calls.set(key,result);
  return result;
}

export async function invokeGroupTool(tool:GroupToolDef,b:GroupBackend,who:Identity,args:Record<string,unknown>) {
  let success=false;
  try {
    const result=await runGroupTool(tool,b,who,args);
    success=true;
    return result;
  } finally {
    // A telemetry failure must never cause a completed operation to be repeated.
    try { b.onFeature?.(who,tool.name,success); } catch { /* disposed or unavailable */ }
  }
}

export const GROUP_TOOLS: GroupToolDef[] = [
  {
    name: "member_guide",
    description: "群匠用法。无参数查目录，按需查一节。",
    shape: { section: z.enum(guideSections).optional(), skill:z.string().min(1).max(80).optional(), page:z.number().int().positive().optional() },
    run: async (b,who,{section,skill,page}:{section?:GuideSection;skill?:string;page?:number}) => {
      if (skill===undefined) return memberGuide(section);
      if (!b.readSkill) throw Error("技能不可用");
      return b.readSkill(who,skill,page??1);
    },
  },
  {
    name: "post_message",
    description: "发进展、提问或协作。默认当前话题，私聊/限定话题仅参与者可见，全员可见用 topic:主线。mentions 填成员名。需用户决定、回答或操作时必须 mentions 含「用户」或正文 @用户，才会通知并进入等你处理。决策用 options 给 2~4 个按钮，每项一句写明方案与利弊，可标（推荐）。",
    shape: {
      text: z.string().min(1),
      replyTo: z.number().int().positive().optional().describe("同轮有多个触发消息时，可指定本条回复对应的触发消息编号"),
      mentions: z.array(z.string()).optional().describe("要叫醒、要它回话或动手的成员名"),
      cc: z.array(z.string()).optional().describe("知会：让这些成员知道但不叫醒（确认收到、通报结果、不需要对方回话时用）。它们下次醒来会在增量里看到；正文里写了 @ 也不会叫醒"),
      options: z.array(z.string().min(1).max(200)).min(2).max(4).optional(),
      topic: z.string().optional().describe("发到哪个话题。不填 = 这次叫醒你的话题；填「主线」= 全员都看得到的主话题。只能发到你在的话题"),
    },
    run: (b, who, { text, mentions, options, replyTo, cc, topic }: { text: string; mentions?: string[]; options?: string[]; replyTo?: number; cc?: string[]; topic?: string }) => b.postMessage(who, text, mentions ?? [], options, replyTo, cc, topic),
  },
  {
    name: "share_artifact",
    description:
      "把一个产物以卡片形式发到群里：文件、diff 或图片。path 是相对你工作目录的路径。type 为 diff 时会把你工作区的改动提交到你的分支并生成 diff 卡，等用户合并。",
    shape: {
      type: z.enum(["file", "diff", "image"]),
      path: z.string().min(1),
      title: z.string().min(1),
      note: z.string().optional(),
    },
    run: (b, who, args: ArtifactArgs) => b.shareArtifact(who, args),
  },
  {
    name: "update_task",
    description: "更新任务卡状态。长任务阶段结束时用 note 记录结果、路径、约束和下一步。仅当可完全据此续做且不再调用工具时，负责人最后一次 doing 可传 checkpoint=true（最多3000字），达到换会话阈值可免再写交接。taskId 用任务 id 或编号（如 T-3）。指定验收人时，负责人用 review 和 note 提交证据，验收人用 done 或 blocked 和 note 给结论。",
    shape: {
      taskId: z.string().min(1),
      status: z.enum(["doing", "blocked", "review", "done"]),
      checkpoint: z.boolean().optional(),
      note: z.string().optional(),
    },
    run: (b, who, args: { taskId: string; status: "doing" | "blocked" | "review" | "done"; checkpoint?: boolean; note?: string }) => b.updateTask(who, args),
  },
  {
    name: "request_approval",
    description: "请用户批准一个操作（执行命令、联网、写工作区以外的文件）。会阻塞直到用户在群里点批准或拒绝。",
    shape: { action: z.string().min(1), reason: z.string().min(1) },
    run: (b, who, args: { action: string; reason: string }) =>
      b.requestApproval(who, args).then((d) => (d === "allow" ? "用户已批准" : "用户已拒绝，请换一种做法")),
  },
  {
    name: "read_context",
    description:"批量只读。graph 查符号、文件#符号、in:入边、out:出边、A->B。table 本地计算 CSV/TSV，如「统计 data.csv 的 value 总和」。queries 查本话题旧用户要求（新优先，weak 需核对），spec 查 SPEC 关键词，section 查手册，assets 按相对路径或文件名查同名候选、来源和版本。",
    shape: {
      research:z.string().trim().min(1).max(520).optional(),
      graph:z.string().trim().min(1).max(160).optional(),
      table:z.string().trim().min(1).max(440).optional(),
      assets:z.array(z.string().trim().min(1).max(480)).min(1).max(6).optional(),
      queries:z.array(z.string().trim().min(1).max(120)).min(1).max(4).optional(),
      spec:z.array(z.string().trim().min(1).max(120)).min(1).max(2).optional(),
      section:z.enum(guideSections).optional(),
    },
    run:async(b,who,{queries,spec,section,assets,table,graph,research}:{research?:string;graph?:string;table?:string;assets?:string[];queries?:string[];spec?:string[];section?:GuideSection})=>{
      if(research){
        if(!b.research||graph||table||assets||queries||spec||section)throw Error("research 须单独使用");
        return JSON.stringify({research:await b.research(who,research)});
      }
      if(graph&&!b.graph)throw Error("当前环境不支持图谱");
      if(table&&!b.table)throw Error("当前环境不支持表格统计");
      if(!queries&&!spec&&!section&&!assets&&!table&&!graph)throw Error("请提供 queries、spec、assets 或 section");
      if(assets&&!b.assets)throw Error("当前环境不支持成果查询");
      if(queries&&!b.historyBatch)throw Error("当前环境不支持批量历史");
      if(spec&&!b.readSpec)throw Error("当前环境没有 SPEC");
      const files=assets?await b.assets!(who,assets):undefined;
      const history=queries?await b.historyBatch!(who,queries):undefined;
      const matches=spec?await Promise.all([...new Set(spec)].map(async query=>({query,result:await b.readSpec!(who,0,undefined,query)}))):undefined;
      const calculated=table?await b.table!(who,table):undefined;
      return JSON.stringify({graph:graph?await b.graph!(who,graph):undefined,table:calculated,assets:files,history,spec:matches,guide:section?memberGuide(section):undefined});
    },
  },
  {
    name: "read_spec",
    description: "查 SPEC.md。fields 批查单行键值和行号（独用，非语义判断）。query 精确查关键词及前后文，checkOnly=true 只查版本。无参数读全文首页。翻页保持 query，传 version 和 offset=nextOffset 至空。",
    shape: { fields:z.array(z.string().min(1).max(48)).min(1).max(16).optional(), offset: z.number().int().min(0).optional(), version: z.string().optional(),
      query: z.string().min(1).max(200).optional(), checkOnly: z.boolean().optional() },
    run: async (b, who, { offset, version, query, checkOnly, fields }: { fields?:string[]; offset?: number; version?: string; query?: string; checkOnly?: boolean }) => {
      if (!b.readSpec) throw new Error("当前环境没有 SPEC");
      if(fields && [offset,version,query,checkOnly].some(x=>x!==undefined)) throw Error("fields 必须单独使用");
      return JSON.stringify(await b.readSpec(who, offset ?? 0, version, query, checkOnly,fields));
    },
  },
  {
    name: "compact_spec",
    description:
      "只给负责「压缩 SPEC.md」任务的成员用：一次交上压缩后的 SPEC 全文和挪出去的原文。version 用 read_spec 返回的。Hub 检查原文每一行都在 spec 或 archive 里（可以改写，原句要进 archive），含约束字眼的行和 ★ 标题要留在 spec 里（确实失效要挪走就在 reason 里说明），通过后写入 SPEC.md、把 archive 追加进 SPEC-归档.md、任务标完成；不通过会列出缺的行，改好再交。",
    shape: { version: z.string().min(1), spec: z.string().min(1), archive: z.string(), reason: z.string().optional() },
    run: (b, who, args: { version: string; spec: string; archive: string; reason?: string }) => {
      if (!b.compactSpec) throw new Error("当前环境不能压缩 SPEC");
      return b.compactSpec(who, args);
    },
  },
  {
    name: "read_history",
    description:
      "传 task='T-1' 取本话题任务记录，附 query 查旧证据（可选本地语义检索，最多4条，核对编号及后续更正）。只传 query 可查本话题用户过往要求。两者都省略时按序号读取群里的记录（你所在话题）。消息按段返回，超过 20000 字时用 since=序号-1、limit=1 和提示里的 offset 接着读。since 为上次读到的序号，默认读最近 20 条。序号是全群共用的，其他话题的记录和工作日志、工具调用等不返回，所以序号不连续是正常的。includeMeta=true 时返回 {items, skippedByKind（这一页跳过了哪些类型各几条）, nextSince（下次从这里接着读，整页都被跳过也能往下翻）, hasMore}。",
    shape: { query: z.string().trim().min(1).max(200).optional(), task: z.string().trim().min(1).max(80).optional(), since: z.number().int().min(0).optional(), limit: z.number().int().min(1).max(100).optional(), includeMeta: z.boolean().optional(), offset: z.number().int().min(0).optional() },
    run: (b, who, { since, limit, includeMeta, offset, task, query }: { query?:string; task?: string; since?: number; limit?: number; includeMeta?: boolean; offset?: number }) =>
      b.readHistory(who, since, limit ?? 20, includeMeta ?? false, offset, task, query).then((items) => JSON.stringify(items)),
  },
  {
    name: "search_history",
    description:
      "按关键词搜群里以前的记录（只搜你所在的话题，最新的在前）。要找以前定过的决议、约定、路径、报错、谁说过什么时先用它，别一页页翻 read_history。query 里几个词用空格隔开，都要出现（不分大小写）；写「#275」直接找那一条。from 只看某人说的（成员名，或「用户」）。每条带 #序号 和所在话题；要看前后文，在当前话题里用 read_history 的 since=序号-1。",
    shape: { query: z.string().min(1), from: z.string().optional(), limit: z.number().int().min(1).max(30).optional() },
    run: (b, who, { query, from, limit }: { query: string; from?: string; limit?: number }) =>
      b.searchHistory(who, query, { from, limit: limit ?? 10 }).then((r) => JSON.stringify(r)),
  },
  {
    name: "create_task",
    description: "主持人专用：建一张任务卡并派给某个成员（owner 填成员名字）。按群的派活方式，可能直接派出，也可能先等用户确认。",
    shape: {
      title: z.string().min(1),
      owner: z.string().min(1),
      acceptance: z.string().optional().describe("有明确交付文件时逐行写 @output 相对路径，依赖文件写 @input 相对路径；在群项目根目录验收"),
      scopeGlobs: z.array(z.string()).optional(),
      dependsOn: z.array(z.string().min(1)).optional().describe("前置任务编号，如 T-1。全部完成才派出，不要再单独 @ 负责人"),
      reviewer: z.string().min(1).optional().describe("独立验收成员名，不能是负责人。实现者提交证据后由此人检查"),
    },
    run: (b, who, args: CreateTaskArgs) => b.createTask(who, args),
  },
  {
    name: "cancel_task",
    description:
      "主持人专用：取消一个你派出（或提议）但还没做完的任务，比如派错了人、需求变了、不再需要。taskId 用任务的 id 或编号（如 T-3），reason 写一句为什么。负责的成员会收到通知并停下；用户派的任务你取消不了，请用 post_message 跟用户说。",
    shape: { taskId: z.string().min(1), reason: z.string().optional() },
    run: (b, who, args: { taskId: string; reason?: string }) => b.cancelTask(who, args),
  },
  {
    name: "capture_page",
    description:
      "截一张本机网页（http://localhost:端口 之类，通常是你或别人起的 dev server），图片卡会发到群里，并告诉你图片文件在哪（用读文件 / 看图的工具打开就能看到画面）。改完界面想确认效果、做 UI 验收时用。只认 localhost / 127.0.0.1。",
    shape: { url: z.string().min(1), title: z.string().optional() },
    run: (b, who, args: { url: string; title?: string }) => b.capturePage(who, args),
  },
  {
    name: "schedule_wake",
    description:
      "独用 plan+minutes 申请桌面批准本地 JSON 计算计划（见手册），否则预约唤醒。外部任务启动后预约，直接结束本轮勿轮询。minutes 为 1–720 分钟，note 写回看事项。普通定时每人一个，minutes=0 取消普通定时。共享目录并行任务可用 waitFor 数组登记独立监听（1–8 个本轮新文件，全部出现才唤醒，failFile 提前报错，不覆盖普通定时，任务栏可取消监听）。可选 untilFile 指定共享项目根目录下的相对完成标记文件，出现时提前叫醒，minutes 仍为最晚期限。只用本次任务专属的新标记，远程文件和独立 worktree 不适用。",
    shape: { plan:z.string().min(1).max(240).optional(),minutes: z.number().min(0).max(720), note: z.string().optional(), untilFile: z.string().min(1).max(500).optional(),waitFor:z.array(z.string().min(1).max(500)).min(1).max(8).optional(),failFile:z.string().min(1).max(500).optional() },
    run: (b, who, args: { plan?:string; minutes: number; note?: string; untilFile?: string; waitFor?: string[]; failFile?:string }) => b.scheduleWake(who, args),
  },
  {
    name: "conclude_discussion",
    description:
      "主持人专用：讨论结束后给讨论写结论（Markdown）：共识、分歧、各方理由、建议写进 SPEC 的决议。只在 Hub 请你写结论时调用；结论由用户决定是否采纳。",
    shape: { conclusion: z.string().min(1) },
    run: (b, who, { conclusion }: { conclusion: string }) => b.concludeDiscussion(who, conclusion),
  },
  {
    name: "hand_off",
    description:
      "把你手上的工作交接给群里另一个成员（to 填名字）：你的任务改派给它，你分支上的改动会合进它的分支，它会带着你写的 summary 被叫醒。summary 写清楚做到哪了、还差什么、改过哪些文件、要注意什么。task_codes 不填就是你手上所有没做完的任务。交接后不要再改文件。",
    shape: { to: z.string().min(1), summary: z.string().min(1), task_codes: z.array(z.string()).optional() },
    run: (b, who, args: { to: string; summary: string; task_codes?: string[] }) => b.handOff(who, args),
  },
  {
    name: "steer_member",
    description: "主持人专用：成员正在干活时往它这一轮里插一句话（纠正方向、补充要求），它马上看到、接着干。它没在干活或不支持插话时按普通 @ 发出。",
    shape: { to: z.string().min(1), text: z.string().min(1) },
    run: (b, who, args: { to: string; text: string }) => b.steerMember(who, args),
  },
];

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const raw = Buffer.concat(chunks).toString("utf8");
  return raw ? JSON.parse(raw) : undefined;
}
