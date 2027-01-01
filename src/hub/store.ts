import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync, type StatementSync, type SQLInputValue } from "node:sqlite";
import type { Usage } from "../core/types.js";
import type { Card, Discussion, EventKind, EventPayload, Group, GroupEvent, Member, Role, Task, Topic, TurnLog } from "../shared/types.js";
import { withRoleIds } from "../shared/roles.js";

/** 成员的会话状态：CLI 会话 ID、已读到的事件、累计用量 */
export interface MemberState {
  memberId: string;
  cliSessionId: string | null;
  /** 会话是在哪种模式下建的（干净/继承），切换后旧会话不能续接 */
  sessionMode: string | null;
  sessionPolicy?: Group["sessionPolicy"];
  /** 除当前接入外，每个 CC Switch 配置只留一个续接指针，不复制会话内容。 */
  parkedSessions?: Record<string, { id: string; config?: MemberState["config"] }>;
  /** 旧版的全群已读位置；新版按话题记在 lastSeenByTopic 里 */
  lastSeenEventId: number;
  /** 每个话题已经读到哪条事件 */
  lastSeenByTopic?: Record<string, number>;
  /** 最近成功一轮真正送入摘要的编号。游标只标记扫描进度。 */
  lastShownByTopic?: Record<string, number[]>;
  breakdown?: import("../shared/types.js").UsageBreakdown;
  usage: Usage;
  turns: number;
  /** 最近一天（本机日期）的用量 */
  daily?: { day: string; usage: Usage; turns: number };
  /** 开这个会话时继承的本机配置文件的内容指纹；warnedFor：已经为哪一版变化提醒过 */
  config?: { stamp: import("./personal-config.js").ConfigStamp; warnedFor?: string };
  /** 上一轮结束时的上下文占用；warned：已经提醒过快满了 */
  context?: { used: number; estimated?: boolean; window?: number; warned?: boolean };
  /**
   * 上下文过了阈值、Hub 已经换掉旧会话：下次唤醒按交接处理（补最近的话题消息、带上交接摘要），
   * 那一轮正常跑完再清掉。note 是成员在旧会话里写的交接摘要，没写成就是空串
   */
  handoff?: { checkpoint?: { taskId:string; eventId:number; updatedAt:number }; topicId?: string; early?: boolean; note: string; at: number; ratio: number };
}

const SCHEMA_VERSION = 9;

export interface TaskDispatch {
  id: number;
  taskId: string;
  memberId: string;
  review: number;
  queuedAt: number;
  started: number;
  reason: string | null;
  rootId: number | null;
  hops: number;
}

// 部分索引与查询共用条件。这里只粗筛，过期时间、展示等仍由 Hub 判断。
const notices = "kind IN ('message','system','task_update')";
const cards = "kind IN ('approval','artifact')";
const fileCandidate = "(kind = 'artifact' OR (kind = 'message' AND json_array_length(payload,'$.attachments') > 0))";
const pendingNotice = `(
  (kind = 'message' AND json_extract(payload,'$.toUser') = 1 AND NOT coalesce(json_extract(payload,'$.recalledAt'),0))
  OR (kind = 'system' AND json_extract(payload,'$.level') = 'error')
  OR (kind = 'task_update' AND member_id IS NOT NULL AND json_extract(payload,'$.status') IN ('done','blocked'))
) AND NOT coalesce(json_extract(payload,'$.userAckAt'),0)`;
const pendingCard = `(
  (kind = 'approval' AND coalesce(json_extract(payload,'$.decision'),'') = '')
  OR (kind = 'artifact' AND json_extract(payload,'$.type') = 'diff'
    AND NOT coalesce(json_extract(payload,'$.mergedAt'),0)
    AND NOT coalesce(json_extract(payload,'$.supersededBy'),0)
    AND NOT coalesce(json_extract(payload,'$.mergedWith'),0))
)`;

/**
 * Hub 的持久化：node:sqlite（Electron 45 自带，不用原生模块）。
 * 事件表是唯一的事实来源；其他实体用 JSON 列存，字段演进不用每次迁移。
 */
export class Store {
  readonly db: DatabaseSync;
  private insertEvent?: StatementSync;
  private patchPayload?: StatementSync;
  private inboxQueries: Partial<Record<"notices" | "cards", StatementSync>> = {};

  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
    this.migrate();
    // Rebuildable local file index. Older releases can safely ignore this table.
    this.db.exec(`CREATE TABLE IF NOT EXISTS project_files(
      group_id TEXT NOT NULL, path TEXT NOT NULL, basename TEXT NOT NULL,
      bytes INTEGER NOT NULL, mtime REAL NOT NULL, PRIMARY KEY(group_id,path));
      CREATE INDEX IF NOT EXISTS project_basename ON project_files(group_id,basename);
      CREATE TABLE IF NOT EXISTS project_versions(
        id INTEGER PRIMARY KEY, group_id TEXT NOT NULL, topic_id TEXT NOT NULL,
        task_id TEXT NOT NULL, path TEXT NOT NULL, digest TEXT NOT NULL,
        recorded INTEGER NOT NULL, inputs TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS file_versions ON project_versions(group_id,topic_id,path,id);`);
    // Derived data only. Existing databases need no history rewrite.
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS memory_vectors(
        group_id TEXT NOT NULL, event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
        engine TEXT NOT NULL, chunk TEXT NOT NULL, vector BLOB NOT NULL,
        PRIMARY KEY(event_id,engine,chunk)
      ) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS memory_vectors_group ON memory_vectors(group_id);
      CREATE TRIGGER IF NOT EXISTS memory_invalidate AFTER UPDATE OF payload ON events
        WHEN NEW.kind IN ('message','task_update','artifact') AND OLD.payload != NEW.payload
        BEGIN DELETE FROM memory_vectors WHERE event_id=NEW.id; END;
    `);
  }

  close(): void {
    this.db.close();
  }

  private migrate(): void {
    const version = (this.db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
    if (version >= SCHEMA_VERSION) return;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS groups (id TEXT PRIMARY KEY, json TEXT NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS topics (id TEXT PRIMARY KEY, group_id TEXT NOT NULL, json TEXT NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS members (id TEXT PRIMARY KEY, group_id TEXT NOT NULL, json TEXT NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS tasks (id TEXT PRIMARY KEY, group_id TEXT NOT NULL, json TEXT NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS task_dispatch (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        taskId TEXT UNIQUE NOT NULL, groupId TEXT NOT NULL, memberId TEXT NOT NULL,
        review INTEGER NOT NULL, queuedAt INTEGER NOT NULL, started INTEGER NOT NULL DEFAULT 0,
        reason TEXT, rootId INTEGER, hops INTEGER NOT NULL DEFAULT 1
      );
      CREATE INDEX IF NOT EXISTS dispatch_group ON task_dispatch(groupId,id);
      -- Older versions resumed open reviews, but todo alone never implied an unsent assignment.
      INSERT OR IGNORE INTO task_dispatch(taskId,groupId,memberId,review,queuedAt)
        SELECT id, group_id, json_extract(json,'$.reviewerId'), 1, created_at FROM tasks
        WHERE json_extract(json,'$.status')='review' AND json_extract(json,'$.reviewerId') IS NOT NULL
        ORDER BY created_at;
      CREATE TABLE IF NOT EXISTS roles (id TEXT PRIMARY KEY, json TEXT NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS cards (id TEXT PRIMARY KEY, json TEXT NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS member_state (member_id TEXT PRIMARY KEY, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS discussions (id TEXT PRIMARY KEY, group_id TEXT NOT NULL, json TEXT NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        group_id TEXT NOT NULL,
        topic_id TEXT NOT NULL,
        member_id TEXT,
        kind TEXT NOT NULL,
        payload TEXT NOT NULL,
        root_id INTEGER,
        hops INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS events_by_topic ON events (group_id, topic_id, id);
      CREATE INDEX IF NOT EXISTS topics_by_group ON topics (group_id);
      CREATE INDEX IF NOT EXISTS members_by_group ON members (group_id);
      CREATE INDEX IF NOT EXISTS tasks_by_group ON tasks (group_id);
      CREATE INDEX IF NOT EXISTS inbox_notices ON events (group_id, id, kind) WHERE ${notices};
      CREATE INDEX IF NOT EXISTS inbox_cards ON events (group_id, id, kind) WHERE ${cards};
      CREATE INDEX IF NOT EXISTS pending_notices ON events (group_id, id) WHERE ${pendingNotice};
      CREATE INDEX IF NOT EXISTS pending_cards ON events (group_id, id) WHERE ${pendingCard};
      CREATE INDEX IF NOT EXISTS events_by_group ON events (group_id, id, kind);
      CREATE INDEX IF NOT EXISTS messages_by_topic ON events (group_id, topic_id, id) WHERE kind = 'message';
      CREATE INDEX IF NOT EXISTS group_files ON events (group_id, id) WHERE ${fileCandidate};
      CREATE TABLE IF NOT EXISTS turn_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        group_id TEXT NOT NULL,
        member_id TEXT NOT NULL,
        task_id TEXT,
        task_via TEXT,
        reason TEXT NOT NULL,
        started_at INTEGER NOT NULL,
        ended_at INTEGER NOT NULL,
        outcome TEXT NOT NULL,
        input INTEGER NOT NULL,
        output INTEGER NOT NULL,
        cached INTEGER NOT NULL,
        reported INTEGER NOT NULL,
        prompt_chars INTEGER NOT NULL,
        tools INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS turn_log_by_group ON turn_log (group_id, started_at);
    `);
    const existing = new Set(this.db.prepare("PRAGMA table_info(turn_log)").all().map((row) => row.name));
    for (const [name, type] of [["provider_id", "TEXT"], ["approval_ms", "INTEGER"], ["queue_ms", "INTEGER"], ["context_tokens", "INTEGER"]] as const) {
      if (!existing.has(name)) this.db.exec(`ALTER TABLE turn_log ADD COLUMN ${name} ${type}`);
    }
    this.db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
  }

  // ---------- 通用 JSON 表 ----------

  private put(table: string, row: { id: string; createdAt?: number }, groupId?: string): void {
    const json = JSON.stringify(row);
    const created = row.createdAt ?? Date.now();
    if (groupId !== undefined) {
      this.db
        .prepare(`INSERT INTO ${table} (id, group_id, json, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET json = excluded.json`)
        .run(row.id, groupId, json, created);
    } else {
      this.db
        .prepare(`INSERT INTO ${table} (id, json, created_at) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET json = excluded.json`)
        .run(row.id, json, created);
    }
  }

  private one<T>(table: string, id: string): T | undefined {
    const r = this.db.prepare(`SELECT json FROM ${table} WHERE id = ?`).get(id) as { json: string } | undefined;
    return r ? (JSON.parse(r.json) as T) : undefined;
  }

  private all<T>(table: string, where = "", ...params: SQLInputValue[]): T[] {
    const rows = this.db.prepare(`SELECT json FROM ${table} ${where} ORDER BY created_at, rowid`).all(...params) as { json: string }[];
    return rows.map((r) => JSON.parse(r.json) as T);
  }

  private remove(table: string, id: string): void {
    this.db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(id);
  }

  // ---------- 群、话题、成员、任务 ----------

  saveGroup(g: Group): Group {
    this.put("groups", g);
    if (!g.localTaskSearch || g.status !== "active") this.db.prepare("DELETE FROM memory_vectors WHERE group_id=?").run(g.id);
    return g;
  }
  getGroup(id: string): Group | undefined {
    return this.one<Group>("groups", id);
  }
  listGroups(): Group[] {
    return this.all<Group>("groups");
  }

  saveTopic(t: Topic): Topic {
    this.put("topics", t, t.groupId);
    return t;
  }
  getTopic(id: string): Topic | undefined {
    return this.one<Topic>("topics", id);
  }
  listTopics(groupId: string): Topic[] {
    return this.all<Topic>("topics", "WHERE group_id = ?", groupId);
  }

  saveMember(m: Member): Member {
    this.put("members", m, m.groupId);
    return m;
  }
  getMember(id: string): Member | undefined {
    const m = this.one<Member>("members", id);
    return m && withRoleIds(m);
  }
  listMembers(groupId: string): Member[] {
    return this.all<Member>("members", "WHERE group_id = ?", groupId).map(withRoleIds);
  }

  /** Commit a task transition and its delivery intent together. A new id fences stale runners. */
  saveTask(t: Task, dispatchOwner = false): Task {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const previous = this.getTask(t.id);
      this.put("tasks", t, t.groupId);
      if(t.fileChecks?.length && t.status==="done" && previous?.status!=="done" && !t.cancelled){
        const record=this.db.prepare("INSERT INTO project_versions(group_id,topic_id,task_id,path,digest,recorded,inputs) VALUES (?,?,?,?,?,?,?)");
        const inputs=JSON.stringify({files:t.fileChecks.filter(f=>f.input),dependencies:t.dependsOn??[]});
        for(const f of t.fileChecks)if(!f.input)record.run(t.groupId,t.topicId,t.id,f.path,f.sha256,t.updatedAt,inputs);
      }
      const review = t.status === "review" && !!t.reviewerId;
      const member = review ? t.reviewerId : t.ownerId;
      if (!member || t.cancelled || t.proposed || t.waitingForDeps || t.status === "done") {
        this.db.prepare("DELETE FROM task_dispatch WHERE taskId=?").run(t.id);
      } else {
        this.db.prepare("DELETE FROM task_dispatch WHERE taskId=? AND (memberId<>? OR review<>?)")
          .run(t.id, member, Number(review));
        if (review ? previous?.status !== "review" || previous.reviewerId !== member : dispatchOwner) {
          this.queueDispatch(t, member, review);
        } else if (!review && previous?.status !== t.status && (t.status === "blocked" || t.status === "doing")) {
          this.db.prepare("DELETE FROM task_dispatch WHERE taskId=? AND started=0").run(t.id);
        }
      }
      this.db.exec("COMMIT");
      return t;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  queueDispatch(t: Task, member: string, review: boolean): void {
    this.db.prepare("INSERT OR REPLACE INTO task_dispatch(taskId,groupId,memberId,review,queuedAt) VALUES (?,?,?,?,?)")
      .run(t.id, t.groupId, member, Number(review), Date.now());
  }

  dispatches(groupId: string): TaskDispatch[] {
    return this.db.prepare("SELECT * FROM task_dispatch WHERE groupId=? ORDER BY id").all(groupId) as unknown as TaskDispatch[];
  }

  prepareDispatch(taskId: string, member: string, review: boolean, reason: string, rootId: number | null, hops: number): TaskDispatch | undefined {
    return this.db.prepare(`UPDATE task_dispatch SET reason=?,rootId=?,hops=?
      WHERE taskId=? AND memberId=? AND review=? AND started=0 RETURNING *`)
      .get(reason, rootId, hops, taskId, member, Number(review)) as unknown as TaskDispatch | undefined;
  }

  claimDispatch(id: number, retry: boolean): boolean {
    return this.db.prepare("UPDATE task_dispatch SET started=1 WHERE id=? AND started=?")
      .run(id, Number(retry)).changes === 1;
  }

  removeDispatch(id: number): void {
    this.db.prepare("DELETE FROM task_dispatch WHERE id=?").run(id);
  }

  clearDispatches(groupId: string): void {
    this.db.prepare("DELETE FROM task_dispatch WHERE groupId=?").run(groupId);
  }

  getTask(id: string): Task | undefined {
    return this.one<Task>("tasks", id);
  }
  listTasks(groupId: string): Task[] {
    return this.all<Task>("tasks", "WHERE group_id = ?", groupId);
  }

  saveDiscussion(d: Discussion): Discussion {
    this.put("discussions", d, d.groupId);
    return d;
  }
  getDiscussion(id: string): Discussion | undefined {
    return this.one<Discussion>("discussions", id);
  }
  listDiscussions(groupId: string): Discussion[] {
    return this.all<Discussion>("discussions", "WHERE group_id = ?", groupId);
  }

  // ---------- 角色库、名片夹（内置角色不入库） ----------

  saveRole(r: Role): Role {
    this.put("roles", r);
    return r;
  }
  listCustomRoles(): Role[] {
    return this.all<Role>("roles");
  }
  deleteRole(id: string): void {
    this.remove("roles", id);
  }

  saveCard(c: Card): Card {
    this.put("cards", c);
    return c;
  }
  listCards(): Card[] {
    return this.all<Card>("cards").map(withRoleIds);
  }
  deleteCard(id: string): void {
    this.remove("cards", id);
  }

  // ---------- 成员会话状态 ----------

  // ---------- 全局设置（键值） ----------

  importantRules(groupId: string): import("../shared/types.js").ImportantRules {
    return this.getSetting<import("../shared/types.js").ImportantRules>("importantRules:" + groupId)
      ?? { revision: 0, text: "", updatedAt: 0 };
  }

  getSetting<T>(key: string): T | undefined {
    const r = this.db.prepare("SELECT json FROM settings WHERE key = ?").get(key) as { json: string } | undefined;
    return r ? (JSON.parse(r.json) as T) : undefined;
  }
  setSetting(key: string, value: unknown): void {
    this.db.prepare("INSERT INTO settings (key, json) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET json = excluded.json").run(key, JSON.stringify(value));
  }

  getMemberState(memberId: string): MemberState {
    const r = this.db.prepare("SELECT json FROM member_state WHERE member_id = ?").get(memberId) as { json: string } | undefined;
    return r
      ? (JSON.parse(r.json) as MemberState)
      : { memberId, cliSessionId: null, sessionMode: null, lastSeenEventId: 0, lastSeenByTopic: {}, usage: {}, turns: 0 };
  }
  saveMemberState(s: MemberState): void {
    this.db
      .prepare("INSERT INTO member_state (member_id, json) VALUES (?, ?) ON CONFLICT(member_id) DO UPDATE SET json = excluded.json")
      .run(s.memberId, JSON.stringify(s));
  }

  // ---------- 每轮用量 ----------

  // 仅缓存最近一次打开的群。轮次只追加，新记录提交后立即失效。
  private recentSummary?: { groupId: string; value: ReturnType<Store["queryUsage"]> };

  addTurnLog(r: TurnLog): void {
    if (this.recentSummary?.groupId === r.groupId) this.recentSummary = undefined;
    this.db
      .prepare(
        "INSERT INTO turn_log (group_id, member_id, task_id, task_via, reason, started_at, ended_at, outcome, input, output, cached, reported, prompt_chars, tools, provider_id, approval_ms, queue_ms, context_tokens) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(r.groupId, r.memberId, r.taskId, r.taskVia, r.reason, r.startedAt, r.endedAt, r.outcome, r.input, r.output, r.cached, r.reported ? 1 : 0, r.promptChars, r.tools, r.providerId ?? null, r.approvalMs ?? null, r.queueMs ?? null, r.contextTokens ?? null);
  }

  tokenTotals(groupId:string,start:number,end:number){
    return this.db.prepare(`SELECT coalesce(sum(input+output),0) used, coalesce(sum(1-reported),0) unknown
      FROM turn_log WHERE group_id=? AND started_at>=? AND started_at<?`).get(groupId,start,end) as {used:number;unknown:number};
  }

  usageSummary(groupId: string) {
    if (this.recentSummary?.groupId !== groupId) this.recentSummary = { groupId, value: this.queryUsage(groupId) };
    return this.recentSummary.value;
  }

  private queryUsage(groupId: string) {
    const sums = `count(*) turns, coalesce(sum(1-reported),0) unknown, coalesce(sum(input),0) input,
      coalesce(sum(output),0) output, coalesce(sum(cached),0) cached, coalesce(sum(prompt_chars),0) promptChars`;
    const source = "FROM turn_log WHERE group_id=?";
    type Bucket = import("../shared/types.js").UsageBucket;
    type Outcomes = NonNullable<import("../shared/types.js").UsageReport["outcomes"]>;
    const { since, failed, timeout, retried, interrupted, tools, ...total } = this.db.prepare(`SELECT ${sums},
      min(started_at) since, count(*) FILTER (WHERE outcome='failed') failed,
      count(*) FILTER (WHERE outcome='timeout') timeout, count(*) FILTER (WHERE outcome='retried') retried,
      count(*) FILTER (WHERE outcome='interrupted') interrupted, coalesce(sum(tools),0) tools ${source}`).get(groupId) as unknown as Bucket & Outcomes & { since: number | null };
    const days = this.db.prepare(`SELECT date(ended_at/1000, 'unixepoch', 'localtime') day, ${sums} ${source}
      GROUP BY day ORDER BY day DESC LIMIT 30`).all(groupId) as unknown as (Bucket & { day: string })[];
    const rows = this.db.prepare(`SELECT task_id taskId, ${sums}, count(*) FILTER (WHERE task_via='doing') guessed,
      json_group_array(DISTINCT member_id) ids ${source} GROUP BY task_id`).all(groupId) as unknown as (Bucket & { taskId: string | null; guessed: number; ids: string })[];
    const providers = this.db.prepare(`SELECT provider_id provider, count(*) turns, sum(input) input, sum(output) output,
      count(*) FILTER (WHERE outcome IN ('failed','timeout')) errors,
      sum(approval_ms) approvalMs, sum(queue_ms) queueMs ${source} AND provider_id IS NOT NULL
      GROUP BY provider_id ORDER BY turns DESC`).all(groupId) as unknown as NonNullable<import("../shared/types.js").UsageReport["providers"]>;
    const recent = this.db.prepare(`SELECT ${sums}, sum(tools) tools,
      count(*) FILTER (WHERE outcome IN ('failed','timeout')) errors FROM (
        SELECT *, (row_number() OVER (ORDER BY id DESC)-1)/50 AS batch
        FROM (SELECT * ${source} ORDER BY id DESC LIMIT 100)
      ) GROUP BY batch ORDER BY batch`).all(groupId) as unknown as (Bucket & { tools: number; errors: number })[];
    const cliCosts = this.db.prepare(`SELECT provider_id provider, count(*) turns, round(avg(prompt_chars)) promptChars,
      round(avg(input)) input, round(avg(cached)) cached, round(avg(output)) output,
      count(context_tokens) contexts, round(avg(context_tokens)) contextTokens
      FROM (SELECT *,row_number() OVER(PARTITION BY provider_id ORDER BY id DESC) seq
        ${source} AND provider_id IN ('claude','codex','agy') AND reported=1 AND input>0 AND outcome='ok')
      WHERE seq<=50 GROUP BY provider_id ORDER BY provider_id`).all(groupId) as unknown as NonNullable<import("../shared/types.js").UsageReport["cliCosts"]>;
    return { cliCosts, recent, providers, since, outcomes: { failed, timeout, retried, interrupted, tools }, total, days, rows };
  }

  listTurnLogs(groupId: string, since = 0): TurnLog[] {
    const rows = this.db.prepare("SELECT * FROM turn_log WHERE group_id = ? AND started_at >= ? ORDER BY id").all(groupId, since) as Record<string, string | number | null>[];
    return rows.map((r) => ({
      groupId: String(r.group_id),
      memberId: String(r.member_id),
      taskId: r.task_id === null ? null : String(r.task_id),
      taskVia: (r.task_via ?? null) as TurnLog["taskVia"],
      reason: String(r.reason),
      startedAt: Number(r.started_at),
      endedAt: Number(r.ended_at),
      outcome: String(r.outcome) as TurnLog["outcome"],
      input: Number(r.input),
      output: Number(r.output),
      cached: Number(r.cached),
      reported: !!r.reported,
      ...(r.context_tokens != null ? {contextTokens:Number(r.context_tokens)} : {}),
      promptChars: Number(r.prompt_chars),
      tools: Number(r.tools),
      ...(r.provider_id != null ? { providerId: String(r.provider_id), approvalMs: Number(r.approval_ms), queueMs: Number(r.queue_ms) } : {}),
    }));
  }

  /** 每个任务编号被标为待验收的次数（提交验收几次） */
  reviewSubmissions(groupId: string): Map<string, number> {
    const rows = this.db
      .prepare(
        "SELECT json_extract(payload, '$.taskId') AS code, count(*) AS n FROM events WHERE group_id = ? AND kind = 'task_update' AND json_extract(payload, '$.status') = 'review' GROUP BY code",
      )
      .all(groupId) as { code: string | null; n: number }[];
    return new Map(rows.filter((r) => r.code).map((r) => [String(r.code), Number(r.n)]));
  }

  // ---------- 事件 ----------

  appendEvent(e: Omit<GroupEvent, "id" | "createdAt"> & { createdAt?: number }): GroupEvent {
    const createdAt = e.createdAt ?? Date.now();
    this.insertEvent ??= this.db.prepare(
      "INSERT INTO events (group_id, topic_id, member_id, kind, payload, root_id, hops, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    );
    const r = this.insertEvent.run(e.groupId, e.topicId, e.memberId, e.kind, JSON.stringify(e.payload), e.rootId, e.hops, createdAt);
    return { ...e, id: Number(r.lastInsertRowid), createdAt };
  }

  getEvent(id: number): GroupEvent | undefined {
    const r = this.db.prepare("SELECT * FROM events WHERE id = ?").get(id) as EventRow | undefined;
    return r ? toEvent(r) : undefined;
  }

  updateEventPayload(id: number, payload: EventPayload): GroupEvent {
    this.patchPayload ??= this.db.prepare("UPDATE events SET payload = ? WHERE id = ?");
    this.patchPayload.run(JSON.stringify(payload), id);
    const e = this.getEvent(id);
    if (!e) throw new Error(`事件 #${id} 不存在`);
    return e;
  }

  /** 先按原始事件范围确定窗口，再读取待办，避免旧通知因过滤而重新出现。 */
  listInboxEvents(groupId: string, category: "notices" | "cards"): GroupEvent[] {
    const [kinds, pending, limit] = category === "notices"
      ? [notices, pendingNotice, 2000] as const
      : [cards, pendingCard, 10_000] as const;
    const query = this.inboxQueries[category] ??= this.db.prepare(`
      SELECT * FROM events WHERE group_id = ? AND ${pending}
        AND id > coalesce((
          SELECT id FROM events WHERE group_id = ? AND ${kinds}
          ORDER BY id DESC LIMIT 1 OFFSET ?
        ), 0)
      ORDER BY id
    `);
    const rows = query.all(groupId, groupId, limit) as unknown as EventRow[];
    return rows.map(toEvent);
  }

  /** 回话只匹配同话题前 300 条消息中的未确认 @，窗口内普通消息也占名额。 */
  pendingMentions(groupId: string, topicId: string, beforeId: number): GroupEvent[] {
    const rows = this.db.prepare(`
      SELECT * FROM events INDEXED BY pending_notices
      WHERE group_id = ? AND topic_id = ? AND id < ?
        AND ${pendingNotice} AND kind = 'message'
        AND id > coalesce((
          SELECT id FROM events WHERE group_id = ? AND topic_id = ? AND id < ? AND kind = 'message'
          ORDER BY id DESC LIMIT 1 OFFSET 300
        ), 0)
      ORDER BY id
    `).all(groupId, topicId, beforeId, groupId, topicId, beforeId) as unknown as EventRow[];
    return rows.map(toEvent);
  }

  /** 保持原先最近一万条消息和产物的范围，只解析产物和有附件的消息。 */
  fileEvents(groupId: string): GroupEvent[] {
    const rows = this.db.prepare(`
      SELECT * FROM events WHERE group_id = ? AND ${fileCandidate}
        AND id > coalesce((
          SELECT id FROM events WHERE group_id = ? AND kind IN ('artifact','message')
          ORDER BY id DESC LIMIT 1 OFFSET 10000
        ), 0)
      ORDER BY id
    `).all(groupId, groupId) as unknown as EventRow[];
    return rows.map(toEvent);
  }

  /** 从最新记录向前取摘要候选，工具调用和工作日志不占窗口。 */
  wakeEvents(groupId: string, topicId: string, since: number, self: string): GroupEvent[] {
    const rows = this.db.prepare(`
      SELECT * FROM events WHERE group_id = ? AND topic_id = ? AND id > ?
        AND member_id IS NOT ? AND kind NOT IN ('tool_call','worklog')
      ORDER BY id DESC LIMIT 301
    `).all(groupId, topicId, since, self) as unknown as EventRow[];
    return rows.reverse().map(toEvent);
  }

  *userSources(groupId: string, topicId: string): Generator<GroupEvent> {
    const stmt = this.db.prepare("SELECT * FROM events WHERE group_id=? AND topic_id=? AND kind='message' AND member_id IS NULL ORDER BY id DESC");
    for (const row of stmt.iterate(groupId, topicId)) yield toEvent(row as unknown as EventRow);
  }

  *taskSources(t: Task): Generator<GroupEvent> {
    const stmt = this.db.prepare(`SELECT * FROM events WHERE group_id=? AND topic_id=? AND (
      (kind='task_update' AND json_extract(payload,'$.taskId') IN (?,?)) OR
      (kind='message' AND member_id IS NULL AND instr(upper(json_extract(payload,'$.text')),?)>0) OR
      (kind='artifact' AND (json_extract(payload,'$.taskRef')=? OR instr(upper(json_extract(payload,'$.title')),?)>0))
    ) ORDER BY id DESC`);
    for (const row of stmt.iterate(t.groupId, t.topicId, t.code, t.id, t.code, t.id, t.code))
      yield toEvent(row as unknown as EventRow);
  }

  /** 长时间离线也能取到最近的用户要求，不让几百条进度汇报把它挤掉。 */
  earlierInstructions(groupId: string, topicId: string, since: number, through: number): GroupEvent[] {
    const rows = this.db.prepare(`
      SELECT * FROM events WHERE group_id = ? AND topic_id = ? AND id > ? AND id <= ?
        AND member_id IS NULL AND kind = 'message' ORDER BY id DESC LIMIT 3
    `).all(groupId, topicId, since, through) as unknown as EventRow[];
    return rows.reverse().map(toEvent);
  }

  /** 按话题取事件。afterId/beforeId 互斥；带 beforeId 时取它之前最近的 limit 条，结果仍按 id 升序 */
  listEvents(
    groupId: string,
    opts: { topicId?: string; afterId?: number; beforeId?: number; limit?: number; kinds?: EventKind[] } = {},
  ): GroupEvent[] {
    const where = ["group_id = ?"];
    const params: SQLInputValue[] = [groupId];
    if (opts.topicId) {
      where.push("topic_id = ?");
      params.push(opts.topicId);
    }
    if (opts.afterId !== undefined) {
      where.push("id > ?");
      params.push(opts.afterId);
    }
    if (opts.beforeId !== undefined) {
      where.push("id < ?");
      params.push(opts.beforeId);
    }
    if (opts.kinds?.length) {
      where.push(`kind IN (${opts.kinds.map(() => "?").join(",")})`);
      params.push(...opts.kinds);
    }
    const limit = opts.limit ?? 10_000;
    // 有 afterId 时从前往后取；否则取最近的 limit 条
    const newestFirst = opts.afterId === undefined;
    const rows = this.db
      .prepare(`SELECT * FROM events WHERE ${where.join(" AND ")} ORDER BY id ${newestFirst ? "DESC" : "ASC"} LIMIT ?`)
      .all(...params, limit) as unknown as EventRow[];
    const events = rows.map(toEvent);
    return newestFirst ? events.reverse() : events;
  }

  /**
   * 搜群记录：每个词都要出现（payload 先用 LIKE 粗筛，再按能显示的文字细筛），新的在前。
   * memberId：只看某位成员；null 只看你和系统；undefined 不限。
   */
  searchEvents(groupId: string, terms: string[], opts: { memberId?: string | null; limit?: number; match: (e: GroupEvent) => boolean }): GroupEvent[] {
    const where = ["group_id = ?", "kind NOT IN ('discussion')"];
    const params: SQLInputValue[] = [groupId];
    if (opts.memberId === null) where.push("member_id IS NULL");
    else if (opts.memberId) {
      where.push("member_id = ?");
      params.push(opts.memberId);
    }
    // JSON 里引号和反斜杠被转义过，带这些字符的词只在细筛时比
    for (const t of terms.filter((w) => !/["\\]/.test(w))) {
      where.push("payload LIKE ? ESCAPE '\\'");
      params.push(`%${t.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
    }
    const limit = opts.limit ?? 50;
    const out: GroupEvent[] = [];
    // 保留一万条候选的上限，按需取行，凑齐结果后立即停止读取。
    const stmt = this.db.prepare(`SELECT * FROM events WHERE ${where.join(" AND ")} ORDER BY id DESC LIMIT 10000`);
    if (limit <= 0) return out;
    for (const row of stmt.iterate(...params)) {
      const e = toEvent(row as unknown as EventRow);
      if (opts.match(e)) out.push(e);
      if (out.length >= limit) break;
    }
    return out;
  }

  latestEventId(groupId: string): number {
    const r = this.db.prepare("SELECT MAX(id) AS id FROM events WHERE group_id = ?").get(groupId) as { id: number | null };
    return r.id ?? 0;
  }
}

interface EventRow {
  id: number;
  group_id: string;
  topic_id: string;
  member_id: string | null;
  kind: string;
  payload: string;
  root_id: number | null;
  hops: number;
  created_at: number;
}

function toEvent(r: EventRow): GroupEvent {
  return {
    id: Number(r.id),
    groupId: r.group_id,
    topicId: r.topic_id,
    memberId: r.member_id,
    kind: r.kind as EventKind,
    payload: JSON.parse(r.payload) as EventPayload,
    rootId: r.root_id === null ? null : Number(r.root_id),
    hops: Number(r.hops),
    createdAt: Number(r.created_at),
  };
}
