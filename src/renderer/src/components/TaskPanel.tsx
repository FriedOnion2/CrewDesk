import { useState } from "react";
import type { GroupSnapshot, Task, TaskStatus } from "../../../shared/types.js";
import { confirmDialog, fire, hub } from "../actions";
import { dispatch, useApp } from "../store";
import { cx, initials, memberColor, memberName, splitGlobs, TASK_STATUS_LABEL, TASK_STATUSES } from "../util";
import { Avatar } from "./common";
import { TaskStatusIcon } from "./events/shared";
import { ICheck, IHash, IPlus, IX } from "./icons";

async function cancel(t: Task, ownerName: string | undefined): Promise<void> {
  const busy = ownerName && t.status !== "todo";
  const ok = await confirmDialog({
    title: `取消任务 ${t.code}？`,
    message: `「${t.title}」会从任务栏里拿掉。${ownerName ? (busy ? `${ownerName} 已经在做，会收到通知停下；它已经做的改动会留着。` : `${ownerName} 还没开工的话就不会再叫它。`) : ""}`,
    okText: "取消任务",
    cancelText: "不取消",
    danger: true,
  });
  if (ok) fire("cancelTask", t.id);
}

function TaskRow({ t, snap, activeTopicId }: { t: Task; snap: GroupSnapshot; activeTopicId: string | null }) {
  const topic = snap.topics.find((x) => x.id === t.topicId);
  const owner = t.ownerId ? snap.members.find((m) => m.id === t.ownerId) : undefined;
  const by = t.assignedBy === null ? "你" : memberName(snap.members, t.assignedBy);
  const tip = [t.acceptance && `验收：${t.acceptance}`, t.scopeGlobs.length > 0 && `范围：${t.scopeGlobs.join("、")}`, `派活：${by}`].filter(Boolean).join("\n");
  return (
    <div className={cx("task", t.proposed && "proposed", `ts-${t.status}`)} title={tip}>
      <div className="task-top">
        <label className="task-status" title={`状态：${TASK_STATUS_LABEL[t.status]}（点击修改）`}>
          <TaskStatusIcon status={t.status} />
          {!t.proposed && (
            <select aria-label="任务状态" value={t.status} onChange={(e) => fire("updateTask", t.id, { status: e.target.value as TaskStatus })}>
              {TASK_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {TASK_STATUS_LABEL[s]}
                </option>
              ))}
            </select>
          )}
        </label>
        <div className="task-main">
          <div className="task-title">
            <span className="task-code">{t.code}</span>
            {t.title}
          </div>
          <div className="task-meta">
            {owner ? (
              <span className="task-owner">
                <Avatar text={initials(owner.name)} color={memberColor(owner, snap.members)} size={16} />
                {owner.name}
              </span>
            ) : (
              <span className="muted">未指派</span>
            )}
            <span className={cx("tstatus", `ts-${t.status}`)}>{TASK_STATUS_LABEL[t.status]}</span>
            {topic && topic.id !== activeTopicId && (
              <button className="task-topic" onClick={() => dispatch({ type: "select_topic", topicId: topic.id })}>
                <IHash size={11} />
                {topic.name}
              </button>
            )}
          </div>
          {t.acceptance && <div className="task-acc">验收：{t.acceptance}</div>}
        </div>
        {!t.proposed && t.status !== "done" && (
          <button className="icon-btn xs task-cancel" title="取消这个任务" aria-label={`取消任务 ${t.code}`} onClick={() => void cancel(t, owner?.name)}>
            <IX size={12} />
          </button>
        )}
      </div>
      {t.proposed && (
        <div className="task-propose">
          <span>{by} 提议</span>
          <span className="grow" />
          <button className="btn xs" onClick={() => fire("confirmTask", t.id, false)}>
            <IX size={12} />
            撤回
          </button>
          <button className="btn xs primary" onClick={() => fire("confirmTask", t.id, true)}>
            <ICheck size={12} />
            确认派出
          </button>
        </div>
      )}
    </div>
  );
}

function NewTaskForm({ snap, topicId, onDone }: { snap: GroupSnapshot; topicId: string; onDone: () => void }) {
  const [title, setTitle] = useState("");
  const [ownerId, setOwnerId] = useState("");
  const [acceptance, setAcceptance] = useState("");
  const [scope, setScope] = useState("");
  const [busy, setBusy] = useState(false);
  const members = snap.members.filter((m) => !m.removed);
  const submit = async () => {
    if (!title.trim()) return;
    setBusy(true);
    try {
      const t = await hub("createTask", snap.group.id, { topicId, title: title.trim(), ownerId: ownerId || null, acceptance: acceptance.trim(), scopeGlobs: splitGlobs(scope) });
      dispatch({ type: "hub", u: { type: "task", task: t } });
      onDone();
    } catch {
      setBusy(false);
    }
  };
  return (
    <div className="task-form" onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), onDone())}>
      <input placeholder="任务标题" value={title} onChange={(e) => setTitle(e.target.value)} autoFocus onKeyDown={(e) => e.key === "Enter" && void submit()} />
      <select value={ownerId} onChange={(e) => setOwnerId(e.target.value)} aria-label="负责人">
        <option value="">负责人：未指派</option>
        {members.map((m) => (
          <option key={m.id} value={m.id}>
            负责人：{m.name}
          </option>
        ))}
      </select>
      <textarea rows={2} placeholder="验收条件" value={acceptance} onChange={(e) => setAcceptance(e.target.value)} />
      <input className="mono" placeholder="负责范围 glob，逗号分隔" value={scope} onChange={(e) => setScope(e.target.value)} />
      <div className="task-form-foot">
        <button className="btn xs" onClick={onDone}>
          取消
        </button>
        <button className="btn xs primary" disabled={busy || !title.trim()} onClick={() => void submit()}>
          创建任务
        </button>
      </div>
    </div>
  );
}

const ORDER: Record<TaskStatus, number> = { doing: 0, review: 1, blocked: 2, todo: 3, done: 4 };

export function TaskPanel({ snap }: { snap: GroupSnapshot }) {
  const activeTopicId = useApp((s) => s.activeTopicId);
  const [creating, setCreating] = useState(false);
  const [showDone, setShowDone] = useState(false);
  const tasks = snap.tasks
    .filter((t) => !t.cancelled)
    .sort((a, b) => Number(b.proposed) - Number(a.proposed) || ORDER[a.status] - ORDER[b.status] || a.createdAt - b.createdAt);
  const done = tasks.filter((t) => t.status === "done" && !t.proposed);
  const visible = showDone ? tasks : tasks.filter((t) => t.status !== "done" || t.proposed);
  return (
    <div className="rail-body tasks">
      <div className="rail-head">
        <span>{tasks.length - done.length} 个未完成</span>
        {activeTopicId && !creating && (
          <button className="btn xs" onClick={() => setCreating(true)}>
            <IPlus size={12} />
            新任务
          </button>
        )}
      </div>
      {creating && activeTopicId && <NewTaskForm snap={snap} topicId={activeTopicId} onDone={() => setCreating(false)} />}
      {tasks.length === 0 && !creating && (
        <div className="rail-empty">
          <p>还没有任务。主持人拆的任务和你建的任务都会出现在这里。</p>
        </div>
      )}
      {visible.map((t) => (
        <TaskRow key={t.id} t={t} snap={snap} activeTopicId={activeTopicId} />
      ))}
      {done.length > 0 && (
        <button className="link-btn rail-more" onClick={() => setShowDone((v) => !v)}>
          {showDone ? "收起已完成" : `显示已完成（${done.length}）`}
        </button>
      )}
    </div>
  );
}
