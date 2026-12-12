// 本地只读回放。只输出汇总，不启动 Hub、模型、MCP 或项目工作区。
import { DatabaseSync } from "node:sqlite";
import { Store } from "../src/hub/store.js";
import { digestWithIds } from "../src/hub/context.js";
import { planRoute } from "../src/shared/team.js";
import type { ApprovalPayload, MessagePayload } from "../src/shared/types.js";

const [path, root] = process.argv.slice(2);
if (!path || !root) throw new Error("请提供 hub.db 和项目根目录");
const live = new DatabaseSync(path, { readOnly: true, timeout: 3000 });
const s = new Store(":memory:");
try {
  live.exec("PRAGMA query_only=ON; BEGIN");
  const row = live.prepare("SELECT id FROM groups WHERE json_extract(json, '$.rootDir')=? AND json_extract(json,'$.status')='active'").get(root);
  if (!row) throw new Error("找不到进行中的项目");
  for (const table of ["groups", "topics", "members", "events", "tasks"]) {
    const rows = live.prepare(`SELECT * FROM ${table} WHERE ${table === "groups" ? "id" : "group_id"}=?`).all(row.id!);
    if (!rows.length) continue;
    const ins = s.db.prepare(`INSERT INTO ${table} VALUES (${Object.keys(rows[0]!).map(() => "?").join(",")})`);
    for (const item of rows) ins.run(...Object.values(item));
  }
  live.exec("ROLLBACK");
} finally {
  live.close();
}
const group = s.listGroups()[0]!;
const members = s.listMembers(group.id);
const topics = s.listTopics(group.id);
const name = (id: string | null) => members.find((m) => m.id === id)?.name ?? "用户";
const result = { latest: s.latestEventId(group.id), topics: topics.length, members: members.length,
  events: 0, messages: 0, user: 0, suggested: 0, direct: 0, host: 0, samples: 0, reduced: 0, before: 0, after: 0 };
for (const topic of topics) {
  const all = s.listEvents(group.id, { topicId: topic.id, limit: -1 });
  result.events += all.length;
  const seen = new Map<string, number>();
  const history: typeof all = [];
  for (const e of all) {
    if (e.kind === "worklog" || e.kind === "tool_call") continue;
    history.push(e);
    if (e.kind !== "message") continue;
    result.messages++;
    const p = e.payload as MessagePayload;
    if (p.recalledAt) continue;
    if (e.memberId === null) {
      result.user++;
      if (!p.appendTo && !p.attachments?.length && !p.mentions.length) {
        const plan = planRoute({ ...group, adaptive: true }, topic, members, p.text, new Set());
        if (plan) {
          if (plan.suggestedId) result.suggested++;
          else if (plan.memberId === group.hostMemberId) result.host++;
          else if (members.find((m) => m.id === plan.memberId)?.permissionTier === "readonly") result.direct++;
          else throw new Error("自动改派给了可写成员");
          if (topic.memberIds || topic.discussionId) throw new Error("错误改派受限话题");
        }
      }
    }
    for (const [id, state] of Object.entries(p.delivery ?? {})) {
      if (state === "suppressed" || state === "cancelled") continue;
      const since = seen.get(id) ?? 0;
      const events = history.filter((x) => x.id > since && x.memberId !== id).slice(-300);
      const normal = digestWithIds(events, id, name, [e]);
      const compact = digestWithIds(events, id, name, [e], true);
      if (!compact.ids.has(e.id) || compact.text.length > normal.text.length) throw new Error("触发消息或长度校验失败");
      for (const x of events) {
        if (!normal.ids.has(x.id) || compact.ids.has(x.id)) continue;
        const approval = x.payload as ApprovalPayload;
        if (x.kind !== "approval" || !approval.auto || approval.decision !== "allow") throw new Error("误删摘要");
      }
      result.samples++;
      result.before += normal.text.length;
      result.after += compact.text.length;
      if (normal.text.length > compact.text.length) result.reduced++;
      seen.set(id, e.id);
    }
  }
}
s.close();
console.log(JSON.stringify(result));
