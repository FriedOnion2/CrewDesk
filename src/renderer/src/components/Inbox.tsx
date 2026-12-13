// 「等你处理」：把散在各个话题里、需要你拍板的事收在一处——成员 @你、审批、派活提议、待合并的 diff 卡、待采纳的讨论结论，
// 还有任务完成、卡住、出错这些通知。
import { useEffect, useMemo, useRef, useState } from "react";
import { topicLabel } from "../util.js";
import type { GroupSnapshot, InboxItem } from "../../../shared/types.js";
import { plural, tr } from "../../../shared/i18n.js";
import { hub, jumpToEvent } from "../actions";
import { dispatch } from "../store";
import { cx, fmtTime, memberName } from "../util";
import { AskReply } from "./AskReply";
import { IAlert, IAt, IDiff, IDiscuss, IShield, ITask } from "./icons";

const KIND_LABEL: Record<InboxItem["kind"], string> = {
  approval: tr("审批", "Approval"),
  task: tr("派活", "Assignment"),
  diff: tr("合并", "Merge"),
  conclusion: tr("结论", "Conclusion"),
  mention: tr("@你", "@you"),
  notice: tr("通知", "Notice"),
};

/** 需要你拍板或回话的排前面，通知排后面 */
const isNotice = (it: InboxItem) => it.kind === "notice";

/** 快照里任何会影响「等你处理」的变化：重新拉一次 */
function useInboxKey(snap: GroupSnapshot): string {
  return useMemo(() => {
    let last = 0;
    for (const e of snap.events) if (e.kind !== "tool_call" && e.kind !== "worklog") last = Math.max(last, e.id);
    // 审批、合并是改原事件（event_patch），所以把这些事件的决定状态也算进来
    const decided = snap.events
      .filter((e) => e.kind === "approval" || e.kind === "artifact" || e.kind === "message" || e.kind === "system" || e.kind === "task_update")
      .map((e) => {
        const p = e.payload as { decision?: string; mergedAt?: number; supersededBy?: number; mergeCheck?: string; toUser?: boolean; userAckAt?: number; recalledAt?: number };
        return `${e.id}:${p.decision ?? ""}${p.mergedAt ?? ""}${p.supersededBy ?? ""}${p.mergeCheck ?? ""}${p.toUser ? "u" : ""}${p.userAckAt ?? ""}${p.recalledAt ?? ""}`;
      })
      .join(",");
    const tasks = snap.tasks.map((t) => `${t.id}:${t.proposed}:${t.cancelled}`).join(",");
    const disc = snap.discussions.map((d) => `${d.id}:${d.status}:${d.adoptedAt ?? ""}`).join(",");
    return `${last}|${decided}|${tasks}|${disc}`;
  }, [snap.events, snap.tasks, snap.discussions]);
}

export function InboxButton({ snap }: { snap: GroupSnapshot }) {
  const [items, setItems] = useState<InboxItem[]>([]);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const key = useInboxKey(snap);
  const groupId = snap.group.id;

  useEffect(() => {
    let alive = true;
    hub("listInbox", groupId)
      .then((l) => alive && setItems(l))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [groupId, key]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [open]);

  const act = async (it: InboxItem, run: () => Promise<unknown>) => {
    setBusy(it.key);
    try {
      await run();
      setItems((l) => l.filter((x) => x.key !== it.key));
    } catch {
      /* 已弹 toast */
    } finally {
      setBusy(null);
    }
  };
  const goto = (it: InboxItem) => {
    if (it.eventId !== undefined && (it.kind === "mention" || it.kind === "notice")) void jumpToEvent({ id: it.eventId, topicId: it.topicId, groupId });
    else dispatch({ type: "select_topic", topicId: it.topicId });
    setOpen(false);
  };
  const todo = [...items.filter((it) => it.kind === "mention"), ...items.filter((it) => it.kind !== "mention" && !isNotice(it))];
  const notices = items.filter(isNotice);
  const ackAll = async () => {
    try {
      await hub("ackInbox", groupId);
      setItems((l) => l.filter((x) => x.kind !== "mention" && x.kind !== "notice"));
    } catch {
      /* 已弹 toast */
    }
  };
  const topicName = (id: string) => topicLabel(snap.topics.find((t) => t.id === id)?.name);

  return (
    <div className="pop-anchor" ref={box}>
      <button
        className={cx("btn sm inbox-btn", open && "on", items.length > 0 && "has")}
        onClick={() => setOpen((o) => !o)}
        title={tr(
          "等你处理的事：成员 @你、审批、派活提议、待合并的改动、待采纳的讨论结论，以及任务完成、卡住、出错的通知",
          "Things that need you: member @mentions, approvals, proposed assignments, changes to merge, discussion conclusions to adopt, plus notices when tasks finish, get blocked or fail",
        )}
        aria-expanded={open}
      >
        <IShield size={14} />
        <span className="btn-label">{tr("等你处理", "Needs you")}</span>
        {todo.length > 0 ? <span className="inbox-count">{todo.length}</span> : notices.length > 0 && <span className="inbox-count soft">{notices.length}</span>}
      </button>
      {open && (
        <div className="popover inbox-pop" role="dialog" aria-label={tr("等你处理", "Needs you")}>
          <div className="popover-title inbox-title-row">
            <span>{tr("等你处理", "Needs you")}{todo.length ? ` · ${todo.length}` : ""}{notices.length ? tr(`（另有 ${notices.length} 条通知）`, ` (plus ${plural(notices.length, "notice")})`) : ""}</span>
            {items.some((x) => x.kind === "mention" || x.kind === "notice") && (
              <button className="btn xs ghost" onClick={() => void ackAll()} title={tr("把 @你 和通知都标成看过了（审批、合并这些还在）", "Mark all @mentions and notices as seen (approvals and merges stay)")}>
                {tr("全部知道了", "Mark all seen")}
              </button>
            )}
          </div>
          {items.length === 0 ? (
            <p className="inbox-empty">{tr("没有等你处理的事。成员 @你、审批、派活提议、待合并的 diff 卡、讨论结论，以及任务完成、卡住、出错的通知都会出现在这里。", "Nothing needs you. Member @mentions, approvals, proposed assignments, diff cards to merge, discussion conclusions, and notices when tasks finish, get blocked or fail all show up here.")}</p>
          ) : (
            <ul className="inbox-list">
              {[...todo, ...notices].map((it) => (
                <li key={it.key} className={cx("inbox-item", `k-${it.kind}`)}>
                  <div className="inbox-head">
                    <span className="inbox-kind">
                      {it.kind === "approval" ? <IShield size={12} /> : it.kind === "task" ? <ITask size={12} /> : it.kind === "diff" ? <IDiff size={12} /> : it.kind === "mention" ? <IAt size={12} /> : it.kind === "notice" ? <IAlert size={12} /> : <IDiscuss size={12} />}
                      {KIND_LABEL[it.kind]}
                    </span>
                    <span className="inbox-meta">
                      {it.memberId ? `${memberName(snap.members, it.memberId)} · ` : ""}#{topicName(it.topicId)} · {fmtTime(it.createdAt)}
                    </span>
                  </div>
                  <div className="inbox-title">{it.title}</div>
                  {it.detail && <div className="inbox-detail">{it.detail}</div>}
                  {it.conflict && <div className="inbox-detail bad">{tr("试合并有冲突，先让成员解决", "Trial merge has conflicts; have the member resolve them first")}</div>}
                  {it.kind === "mention" && it.eventId !== undefined && (
                    <AskReply eventId={it.eventId} options={it.options} withInput onDone={() => setItems((l) => l.filter((x) => x.key !== it.key))} />
                  )}
                  <div className="inbox-acts">
                    <button className="btn xs ghost" onClick={() => goto(it)}>
                      {it.kind === "mention" ? tr("去回复", "Reply") : tr("去话题里看", "View in topic")}
                    </button>
                    <span className="grow" />
                    {it.kind === "approval" && (
                      <>
                        <button className="btn xs" disabled={busy === it.key} onClick={() => void act(it, () => hub("decideApproval", it.eventId!, "deny"))}>
                          {tr("拒绝", "Deny")}
                        </button>
                        <button className="btn xs primary" disabled={busy === it.key} onClick={() => void act(it, () => hub("decideApproval", it.eventId!, "allow"))}>
                          {tr("批准", "Approve")}
                        </button>
                      </>
                    )}
                    {it.kind === "task" && (
                      <>
                        <button className="btn xs" disabled={busy === it.key} onClick={() => void act(it, () => hub("confirmTask", it.taskId!, false))}>
                          {tr("不派", "Don't assign")}
                        </button>
                        <button className="btn xs primary" disabled={busy === it.key} onClick={() => void act(it, () => hub("confirmTask", it.taskId!, true))}>
                          {tr("派出去", "Assign")}
                        </button>
                      </>
                    )}
                    {it.kind === "diff" && !it.conflict && (
                      <button className="btn xs primary" disabled={busy === it.key} onClick={() => void act(it, () => hub("mergeArtifact", it.eventId!))} title={tr("合并前建议先去话题里看一眼 diff", "Worth a look at the diff in the topic before merging")}>
                        {tr("合并", "Merge")}
                      </button>
                    )}
                    {(it.kind === "mention" || it.kind === "notice") && (
                      <button className="btn xs" disabled={busy === it.key} onClick={() => void act(it, () => hub("ackInbox", groupId, [it.eventId!]))} title={tr("标成看过了；在那个话题里回话也会自动标掉", "Mark as seen; replying in that topic also clears it")}>
                        {tr("知道了", "Got it")}
                      </button>
                    )}
                    {it.kind === "conclusion" && (
                      <button className="btn xs primary" disabled={busy === it.key} onClick={() => void act(it, () => hub("adoptConclusion", it.discussionId!))}>
                        {tr("采纳进 SPEC", "Adopt into SPEC")}
                      </button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
