// 唤醒成员时喂给它什么：角色卡 + SPEC + 增量摘要 + 任务 + 这次为什么叫你。
import type {
  ApprovalPayload,
  ArtifactPayload,
  DiscussionPayload,
  GroupEvent,
  Member,
  MessagePayload,
  SystemPayload,
  Task,
  TaskUpdatePayload,
} from "../shared/types.js";

const MAX_DIGEST_EVENTS = 40;
const MAX_DIGEST_CHARS = 12_000;
const MAX_EVENT_CHARS = 800;
const MAX_SPEC_CHARS = 8_000;

export function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function clip(s: string, n: number): string {
  return s.length <= n ? s : `${s.slice(0, n)}…（截断，共 ${s.length} 字）`;
}

/** 一条事件在增量摘要里的一行；不适合放进摘要的返回 null */
export function digestLine(e: GroupEvent, nameOf: (memberId: string | null) => string): string | null {
  const who = e.memberId === null ? (e.kind === "system" ? "系统" : "用户") : nameOf(e.memberId);
  switch (e.kind) {
    case "message": {
      const p = e.payload as MessagePayload;
      const files = (p.attachments ?? []).map((a) => `\n  附件：${a.name}（${fmtBytes(a.size)}）${a.path}`).join("");
      return `#${e.id} ${who}：${p.text ? clip(p.text, MAX_EVENT_CHARS) : "（只发了附件）"}${files}${files ? "\n  （附件是只读副本，按路径直接读；图片也可以直接看）" : ""}`;
    }
    case "artifact": {
      const p = e.payload as ArtifactPayload;
      const extra =
        p.type === "diff"
          ? `（diff，分支 ${p.branch ?? "?"}，${p.stat ?? ""}${p.mergedAt ? "，已合并" : ""}）`
          : p.type === "changes"
            ? `（已直接写进项目目录：${(p.files ?? []).slice(0, 12).map((f) => `${f.path}${f.change === "added" ? "（新建）" : f.change === "deleted" ? "（删除）" : ""}`).join("、")}${(p.files?.length ?? 0) > 12 ? " 等" : ""}）`
            : `（${p.type}：${p.path}）`;
      return `#${e.id} ${who} 发了产物卡「${p.title}」${extra}`;
    }
    case "task_update": {
      const p = e.payload as TaskUpdatePayload;
      return `#${e.id} ${who} 把任务 ${p.taskId} 标为 ${p.status}${p.note ? `：${clip(p.note, 300)}` : ""}`;
    }
    case "approval": {
      const p = e.payload as ApprovalPayload;
      const d = p.decision === "allow" ? "已批准" : p.decision === "deny" ? "已拒绝" : "待批";
      return `#${e.id} ${who} 请求批准：${clip(p.action, 200)}（${d}）`;
    }
    case "system": {
      const p = e.payload as SystemPayload;
      return `#${e.id} 系统：${clip(p.text, 400)}`;
    }
    case "discussion": {
      const p = e.payload as DiscussionPayload;
      const state = { running: `进行中，第 ${p.round}/${p.maxRounds} 轮`, concluding: "主持人在写结论", done: p.adoptedAt ? "已采纳进 SPEC" : "已结束", stopped: "已叫停" }[p.status];
      return `#${e.id} 讨论「${clip(p.question, 200)}」（${state}）${p.conclusion ? `结论：${clip(p.conclusion, 600)}` : ""}`;
    }
    default:
      return null;
  }
}

/** 增量摘要：自己发的不算，只留最近的一段，超出部分提示用 read_history 查 */
export function buildDigest(events: GroupEvent[], selfId: string, nameOf: (memberId: string | null) => string): string {
  const lines = events
    .filter((e) => e.memberId !== selfId)
    .map((e) => digestLine(e, nameOf))
    .filter((l): l is string => l !== null);
  let kept = lines.slice(-MAX_DIGEST_EVENTS);
  while (kept.length > 1 && kept.join("\n").length > MAX_DIGEST_CHARS) kept = kept.slice(1);
  const omitted = lines.length - kept.length;
  if (kept.length === 0) return "（你上次发言后群里没有新消息）";
  return [...(omitted > 0 ? [`（更早还有 ${omitted} 条，需要时用 read_history 按序号查原文）`] : []), ...kept].join("\n");
}

export interface WakeContext {
  member: Member;
  roleCard: string;
  spec: string;
  digest: string;
  tasks: Task[];
  reason: string;
  topicName: string;
  /** 工作目录说明：只读的一次性 worktree，或自己的写作 worktree */
  workspaceNote: string;
}

export function buildWakePrompt(c: WakeContext): string {
  const parts = [
    `[角色卡]\n${c.roleCard}`,
    `[SPEC.md]\n${c.spec.trim() ? clip(c.spec.trim(), MAX_SPEC_CHARS) : "（还没有 SPEC）"}`,
    `[增量] 话题「${c.topicName}」里你上次发言后的消息（#序号 发言人：内容）\n${c.digest}`,
  ];
  if (c.tasks.length) {
    parts.push(
      `[任务] 你负责的任务\n${c.tasks
        .map(
          (t) =>
            `${t.code}（id ${t.id}）${t.title} · 状态 ${t.status}${t.acceptance ? `\n  验收条件：${t.acceptance}` : ""}${
              t.scopeGlobs.length ? `\n  负责范围：${t.scopeGlobs.join(", ")}` : ""
            }`,
        )
        .join("\n")}`,
    );
  }
  parts.push(`[工作目录] ${c.workspaceNote}`);
  parts.push(`[这次叫你] ${c.reason}`);
  parts.push(
    `[规则] 干活途中用 post_message 汇报关键进展；产物用 share_artifact；${
      c.member.permissionTier === "readonly" ? "你是只读成员，不要修改文件" : "在自己的工作目录里改文件、跑本地命令不用申请，联网或写工作目录以外的地方才用 request_approval"
    }；任务状态变了用 update_task。只在确实需要时 @ 别的成员。`,
  );
  return parts.join("\n\n");
}
