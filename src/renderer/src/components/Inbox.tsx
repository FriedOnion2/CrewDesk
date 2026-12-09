// 「等你处理」：把散在各个话题里、需要你拍板的事收在一处——审批、派活提议、待合并的 diff 卡、待采纳的讨论结论。
import { useEffect, useMemo, useRef, useState } from "react";
import type { GroupSnapshot, InboxItem } from "../../../shared/types.js";
import { hub } from "../actions";
import { dispatch } from "../store";
import { cx, fmtTime, memberName } from "../util";
import { IDiff, IDiscuss, IShield, ITask } from "./icons";

const KIND_LABEL: Record<InboxItem["kind"], string> = {
  approval: "审批",
  task: "派活",
  diff: "合并",
  conclusion: "结论",
};

/** 快照里任何会影响「等你处理」的变化：重新拉一次 */
function useInboxKey(snap: GroupSnapshot): string {
  return useMemo(() => {
    let last = 0;
    for (const e of snap.events) if (e.kind === "approval" || e.kind === "artifact") last = Math.max(last, e.id);
    // 审批、合并是改原事件（event_patch），所以把这些事件的决定状态也算进来
    const decided = snap.events
      .filter((e) => e.kind === "approval" || e.kind === "artifact")
      .map((e) => {
        const p = e.payload as { decision?: string; mergedAt?: number; supersededBy?: number; mergeCheck?: string };
        return `${e.id}:${p.decision ?? ""}${p.mergedAt ?? ""}${p.supersededBy ?? ""}${p.mergeCheck ?? ""}`;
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
    dispatch({ type: "select_topic", topicId: it.topicId });
    setOpen(false);
  };
  const topicName = (id: string) => snap.topics.find((t) => t.id === id)?.name ?? "主线";

  return (
    <div className="pop-anchor" ref={box}>
      <button
        className={cx("btn sm inbox-btn", open && "on", items.length > 0 && "has")}
        onClick={() => setOpen((o) => !o)}
        title="等你处理的事：审批、派活提议、待合并的改动、待采纳的讨论结论"
        aria-expanded={open}
      >
        <IShield size={14} />
        <span className="btn-label">等你处理</span>
        {items.length > 0 && <span className="inbox-count">{items.length}</span>}
      </button>
      {open && (
        <div className="popover inbox-pop" role="dialog" aria-label="等你处理">
          <div className="popover-title">等你处理{items.length ? ` · ${items.length}` : ""}</div>
          {items.length === 0 ? (
            <p className="inbox-empty">没有等你拍板的事。成员的审批、主持人的派活提议、待合并的 diff 卡和讨论结论都会出现在这里。</p>
          ) : (
            <ul className="inbox-list">
              {items.map((it) => (
                <li key={it.key} className={cx("inbox-item", `k-${it.kind}`)}>
                  <div className="inbox-head">
                    <span className="inbox-kind">
                      {it.kind === "approval" ? <IShield size={12} /> : it.kind === "task" ? <ITask size={12} /> : it.kind === "diff" ? <IDiff size={12} /> : <IDiscuss size={12} />}
                      {KIND_LABEL[it.kind]}
                    </span>
                    <span className="inbox-meta">
                      {it.memberId ? `${memberName(snap.members, it.memberId)} · ` : ""}#{topicName(it.topicId)} · {fmtTime(it.createdAt)}
                    </span>
                  </div>
                  <div className="inbox-title">{it.title}</div>
                  {it.detail && <div className="inbox-detail">{it.detail}</div>}
                  {it.conflict && <div className="inbox-detail bad">试合并有冲突，先让成员解决</div>}
                  <div className="inbox-acts">
                    <button className="btn xs ghost" onClick={() => goto(it)}>
                      去话题里看
                    </button>
                    <span className="grow" />
                    {it.kind === "approval" && (
                      <>
                        <button className="btn xs" disabled={busy === it.key} onClick={() => void act(it, () => hub("decideApproval", it.eventId!, "deny"))}>
                          拒绝
                        </button>
                        <button className="btn xs primary" disabled={busy === it.key} onClick={() => void act(it, () => hub("decideApproval", it.eventId!, "allow"))}>
                          批准
                        </button>
                      </>
                    )}
                    {it.kind === "task" && (
                      <>
                        <button className="btn xs" disabled={busy === it.key} onClick={() => void act(it, () => hub("confirmTask", it.taskId!, false))}>
                          不派
                        </button>
                        <button className="btn xs primary" disabled={busy === it.key} onClick={() => void act(it, () => hub("confirmTask", it.taskId!, true))}>
                          派出去
                        </button>
                      </>
                    )}
                    {it.kind === "diff" && !it.conflict && (
                      <button className="btn xs primary" disabled={busy === it.key} onClick={() => void act(it, () => hub("mergeArtifact", it.eventId!))} title="合并前建议先去话题里看一眼 diff">
                        合并
                      </button>
                    )}
                    {it.kind === "conclusion" && (
                      <button className="btn xs primary" disabled={busy === it.key} onClick={() => void act(it, () => hub("adoptConclusion", it.discussionId!))}>
                        采纳进 SPEC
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
