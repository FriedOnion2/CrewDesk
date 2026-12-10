// 「成果」栏：这个群已经落地的东西——做完的任务、合并的改动、直接改好的文件、采纳的讨论结论，按天排，点一下回到原处。
import { useEffect, useMemo, useState } from "react";
import type { GroupEvent, GroupSnapshot, Milestone } from "../../../shared/types.js";
import { hub, jumpToEvent } from "../actions";
import { dispatch } from "../store";
import { cx, fmtDay, fmtFull, fmtHM, memberName } from "../util";
import { ICheck, IDiscuss, IEdit, IMerge } from "./icons";

const KIND_LABEL: Record<Milestone["kind"], string> = {
  task: "完成任务",
  merge: "合并改动",
  changes: "改好文件",
  conclusion: "采纳结论",
};

const KIND_ICON: Record<Milestone["kind"], typeof ICheck> = {
  task: ICheck,
  merge: IMerge,
  changes: IEdit,
  conclusion: IDiscuss,
};

/** 快照里任何会产生新成果的变化：重新拉一次 */
function useMilestoneKey(snap: GroupSnapshot): string {
  return useMemo(() => {
    const arts = snap.events
      .filter((e) => e.kind === "artifact")
      .map((e) => `${e.id}:${(e.payload as { mergedAt?: number }).mergedAt ?? ""}`)
      .join(",");
    const tasks = snap.tasks.map((t) => `${t.id}:${t.status}:${t.proposed}:${t.cancelled ?? ""}`).join(",");
    const disc = snap.discussions.map((d) => `${d.id}:${d.adoptedAt ?? ""}`).join(",");
    return `${arts}|${tasks}|${disc}`;
  }, [snap.events, snap.tasks, snap.discussions]);
}

export function useMilestones(snap: GroupSnapshot): Milestone[] | null {
  const [items, setItems] = useState<Milestone[] | null>(null);
  const key = useMilestoneKey(snap);
  const groupId = snap.group.id;
  useEffect(() => {
    let alive = true;
    hub("listMilestones", groupId)
      .then((l) => alive && setItems(l))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [groupId, key]);
  return items;
}

export function MilestonePanel({ snap, items }: { snap: GroupSnapshot; items: Milestone[] | null }) {
  const days = useMemo(() => {
    const out: { day: string; items: Milestone[] }[] = [];
    for (const m of items ?? []) {
      const day = fmtDay(m.at);
      const last = out[out.length - 1];
      if (last?.day === day) last.items.push(m);
      else out.push({ day, items: [m] });
    }
    return out;
  }, [items]);
  const count = (k: Milestone["kind"]) => (items ?? []).filter((m) => m.kind === k).length;
  const topicName = (id: string) => snap.topics.find((t) => t.id === id)?.name ?? "主线";

  const open = (m: Milestone) => {
    if (m.eventId !== undefined) {
      void jumpToEvent({ id: m.eventId, groupId: snap.group.id, topicId: m.topicId } as GroupEvent);
    } else {
      dispatch({ type: "select_topic", topicId: m.topicId });
    }
  };

  if (items === null) return <div className="rail-body" aria-busy="true" />;

  const summary = [
    count("task") && `${count("task")} 个任务`,
    count("merge") && `${count("merge")} 次合并`,
    count("changes") && `${count("changes")} 次改文件`,
    count("conclusion") && `${count("conclusion")} 个结论`,
  ].filter(Boolean);

  return (
    <div className="rail-body milestones">
      <div className="rail-head">
        <span>{summary.length ? `已完成 ${summary.join(" · ")}` : "还没有成果"}</span>
      </div>
      {items.length === 0 && (
        <div className="rail-empty">
          <p>做完的任务、合并进主分支的改动、采纳的讨论结论会按时间收在这里，点一下回到群里的原处。</p>
        </div>
      )}
      {days.map((d) => (
        <section key={d.day} className="ms-day">
          <h4 className="ms-day-title">{d.day}</h4>
          <ol className="ms-list">
            {d.items.map((m) => {
              const Icon = KIND_ICON[m.kind];
              return (
                <li key={m.key}>
                  <button className={cx("ms-item", `k-${m.kind}`)} onClick={() => open(m)} title={`${fmtFull(m.at)} · 点一下回到 #${topicName(m.topicId)} 里的原处`}>
                    <span className="ms-ico">
                      <Icon size={12} />
                    </span>
                    <span className="ms-main">
                      <span className="ms-meta">
                        {KIND_LABEL[m.kind]}
                        {m.memberId ? ` · ${memberName(snap.members, m.memberId)}` : ""} · {fmtHM(m.at)}
                      </span>
                      <span className="ms-title">{m.title}</span>
                      {m.detail && <span className="ms-detail">{m.detail}</span>}
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
        </section>
      ))}
    </div>
  );
}
