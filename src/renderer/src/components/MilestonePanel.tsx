// 「成果」栏：这个群已经落地的东西——做完的任务、合并的改动、直接改好的文件、采纳的讨论结论，按天排，点一下回到原处。
import { useEffect, useMemo, useState } from "react";
import { topicLabel } from "../util.js";
import type { GroupEvent, GroupSnapshot, Milestone } from "../../../shared/types.js";
import { plural, tr } from "../../../shared/i18n.js";
import { hub, jumpToEvent } from "../actions";
import { dispatch } from "../store";
import { cx, fmtDay, fmtFull, fmtHM, memberName } from "../util";
import { ICheck, IDiscuss, IEdit, IMerge } from "./icons";

const KIND_LABEL: Record<Milestone["kind"], string> = {
  task: tr("完成任务", "Task done"),
  merge: tr("合并改动", "Changes merged"),
  changes: tr("改好文件", "Files changed"),
  conclusion: tr("采纳结论", "Conclusion adopted"),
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
  const topicName = (id: string) => topicLabel(snap.topics.find((t) => t.id === id)?.name);

  const open = (m: Milestone) => {
    if (m.eventId !== undefined) {
      void jumpToEvent({ id: m.eventId, groupId: snap.group.id, topicId: m.topicId } as GroupEvent);
    } else {
      dispatch({ type: "select_topic", topicId: m.topicId });
    }
  };

  if (items === null) return <div className="rail-body" aria-busy="true" />;

  const summary = [
    count("task") && tr(`${count("task")} 个任务`, plural(count("task"), "task")),
    count("merge") && tr(`${count("merge")} 次合并`, plural(count("merge"), "merge")),
    count("changes") && tr(`${count("changes")} 次改文件`, plural(count("changes"), "file change")),
    count("conclusion") && tr(`${count("conclusion")} 个结论`, plural(count("conclusion"), "conclusion")),
  ].filter(Boolean);

  return (
    <div className="rail-body milestones">
      <div className="rail-head">
        <span>{summary.length ? tr(`已完成 ${summary.join(" · ")}`, `Done: ${summary.join(" · ")}`) : tr("还没有成果", "No deliverables yet")}</span>
      </div>
      {items.length === 0 && (
        <div className="rail-empty">
          <p>{tr("做完的任务、合并进主分支的改动、采纳的讨论结论会按时间收在这里，点一下回到群里的原处。", "Finished tasks, changes merged into the main branch and adopted discussion conclusions are collected here by time. Click one to jump back to it in the group.")}</p>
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
                  <button className={cx("ms-item", `k-${m.kind}`)} onClick={() => open(m)} title={tr(`${fmtFull(m.at)} · 点一下回到 #${topicName(m.topicId)} 里的原处`, `${fmtFull(m.at)} · Click to jump back to it in #${topicName(m.topicId)}`)}>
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
