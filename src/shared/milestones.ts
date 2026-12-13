// 「成果」栏：把群里已经落地的东西按时间收在一处——做完的任务、合并进主分支的改动、
// 不建仓库时直接改好的文件、采纳了的讨论结论。只读现有记录，不另存。Hub 和界面的示例数据共用。
import { tr } from "./i18n.js";
import type { ArtifactPayload, Discussion, GroupEvent, Milestone, Task } from "./types.js";

export function collectMilestones(input: { events: GroupEvent[]; tasks: Task[]; discussions: Discussion[] }): Milestone[] {
  const out: Milestone[] = [];
  for (const e of input.events) {
    if (e.kind !== "artifact") continue;
    const p = e.payload as ArtifactPayload;
    if (p.type === "diff" && p.mergedAt && !p.mergedWith && !p.revertedAt) {
      out.push({
        kind: "merge",
        key: `m${e.id}`,
        eventId: e.id,
        topicId: e.topicId,
        memberId: e.memberId,
        at: p.mergedAt,
        title: p.title,
        ...(p.stat ? { detail: p.stat.split("\n").pop()?.trim() } : {}),
      });
    } else if (p.type === "changes" && p.files?.length) {
      const n = p.files.length;
      out.push({
        kind: "changes",
        key: `f${e.id}`,
        eventId: e.id,
        topicId: e.topicId,
        memberId: e.memberId,
        at: e.createdAt,
        title: p.title,
        detail: n === 1 ? p.files[0]!.path : tr(`${p.files[0]!.path} 等 ${n} 个文件`, `${p.files[0]!.path} and ${n - 1} more`),
      });
    }
  }
  for (const t of input.tasks) {
    if (t.status !== "done" || t.cancelled || t.proposed) continue;
    out.push({
      kind: "task",
      key: `t${t.id}`,
      taskId: t.id,
      topicId: t.topicId,
      memberId: t.ownerId,
      at: t.updatedAt,
      title: `${t.code}「${t.title}」`,
      ...(t.acceptance ? { detail: tr(`验收条件：${t.acceptance}`, `Acceptance: ${t.acceptance}`) } : {}),
    });
  }
  for (const d of input.discussions) {
    if (!d.adoptedAt || !d.conclusion) continue;
    out.push({
      kind: "conclusion",
      key: `c${d.id}`,
      discussionId: d.id,
      topicId: d.topicId,
      memberId: null,
      at: d.adoptedAt,
      title: tr(`讨论「${d.question.slice(0, 60)}」`, `Discussion: “${d.question.slice(0, 60)}”`),
      detail: d.conclusion.slice(0, 300),
    });
  }
  return out.sort((a, b) => b.at - a.at);
}
