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

/** 任务卡上的验收人：没做完时能换人或不再指定；验收人离群会标出来 */
function ReviewerPick({ t, snap }: { t: Task; snap: GroupSnapshot }) {
  const topic = snap.topics.find((x) => x.id === t.topicId);
  const inTopic = (id: string) => !topic?.memberIds || topic.memberIds.includes(id);
  const current = snap.members.find((m) => m.id === t.reviewerId);
  const gone = !current || current.removed || !inTopic(current.id);
  const name = memberName(snap.members, t.reviewerId!) + (gone ? "（已不在话题里）" : "");
  if (t.proposed || t.cancelled || t.status === "done" || !t.ownerId) return <>验收人：{name}</>;
  const candidates = snap.members.filter((m) => !m.removed && m.id !== t.ownerId && inTopic(m.id));
  const change = async (v: string) => {
    if (!v && !(await confirmDialog({
      title: `${t.code} 不再指定验收人？`,
      message: t.status === "review" ? "这个任务正等验收，之后由你在任务卡上直接改状态。" : "负责人做完就算完成，不再经过独立验收。",
      okText: "不再指定",
    }))) return;
    fire("updateTask", t.id, { reviewerId: v || null });
  };
  return (
    <label className={cx("task-reviewer", gone && "gone")}>
      验收人：
      <select aria-label="验收人" value={t.reviewerId} onChange={(e) => void change(e.target.value)}>
        {gone && <option value={t.reviewerId}>{name}</option>}
        {candidates.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
        <option value="">不再指定</option>
      </select>
    </label>
  );
}

function TaskRow({ t, snap, activeTopicId }: { t: Task; snap: GroupSnapshot; activeTopicId: string | null }) {
  const topic = snap.topics.find((x) => x.id === t.topicId);
  const owner = t.ownerId ? snap.members.find((m) => m.id === t.ownerId) : undefined;
  const deps = snap.tasks.filter((d) => t.dependsOn?.includes(d.id));
  const waiting = deps.filter((d) => d.cancelled || d.proposed || d.status !== "done");
  const by = t.assignedBy === null ? "你" : memberName(snap.members, t.assignedBy);
  const tip = [t.acceptance && `验收：${t.acceptance}`, t.scopeGlobs.length > 0 && `范围：${t.scopeGlobs.join("、")}`, `派活：${by}`].filter(Boolean).join("\n");
  return (
    <div className={cx("task", t.proposed && "proposed", `ts-${t.status}`)} title={tip}>
      <div className="task-top">
        <label className="task-status" title={`状态：${TASK_STATUS_LABEL[t.status]}（点击修改）`}>
          <TaskStatusIcon status={t.status} />
          {!t.proposed && (
            <select aria-label="任务状态" disabled={t.waitingForDeps} value={t.status} onChange={async (e) => {
              const status = e.target.value as TaskStatus;
              if (status === "done" && t.reviewerId && !(await confirmDialog({
                title: "由你直接验收？", message: "将跳过成员验收，放行依赖此任务的后续任务。", okText: "确认完成",
              }))) return;
              fire("updateTask", t.id, { status });
            }}>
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
          {deps.length > 0 && <div className="task-acc">
            {t.waitingForDeps ? "等待" : "前置"}：{(t.waitingForDeps && waiting.length ? waiting : deps).map((d) => d.code + (d.cancelled ? "（已取消）" : "")).join("、")}
            {t.waitingForDeps && !t.proposed && <button className="link-btn" onClick={async () => {
              if (await confirmDialog({ title: "解除所有前置条件？", message: "任务将不再等待上游，未冻结时立即派出。", okText: "解除并派出" })) fire("updateTask", t.id, { dependsOn: [] });
            }}>解除依赖</button>}
          </div>}
          {t.status === "review" && !t.reviewerId && !t.proposed && <div className="task-acc">未指定独立验收人</div>}
          {t.reviewerId && <div className="task-acc"><ReviewerPick t={t} snap={snap} />
            {t.reviewRounds ? ` · 已退回 ${t.reviewRounds} 次` : ""}
            {t.evidence && <details><summary>提交证据</summary>{t.evidence}</details>}
            {t.feedback && <details open={t.status === "blocked"}><summary>验收反馈</summary>{t.feedback}</details>}
          </div>}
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
  const [dependsOn, setDeps] = useState<string[]>([]);
  const [reviewer, setReviewer] = useState("");
  const [scope, setScope] = useState("");
  const [busy, setBusy] = useState(false);
  const topic = snap.topics.find((t) => t.id === topicId);
  const members = snap.members.filter((m) => !m.removed && (!topic?.memberIds || topic.memberIds.includes(m.id)));
  const candidates = snap.tasks.filter((t) => !t.cancelled && t.status !== "done");
  const submit = async () => {
    if (!title.trim()) return;
    setBusy(true);
    try {
      const t = await hub("createTask", snap.group.id, { topicId, title: title.trim(), ownerId: ownerId || null, acceptance: acceptance.trim(), scopeGlobs: splitGlobs(scope), dependsOn, reviewerId: reviewer || undefined });
      dispatch({ type: "hub", u: { type: "task", task: t } });
      onDone();
    } catch {
      setBusy(false);
    }
  };
  return (
    <div className="task-form" onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), onDone())}>
      <input placeholder="任务标题" value={title} onChange={(e) => setTitle(e.target.value)} autoFocus onKeyDown={(e) => e.key === "Enter" && void submit()} />
      <select value={ownerId} onChange={(e) => { setOwnerId(e.target.value); if (!e.target.value || reviewer === e.target.value) setReviewer(""); }} aria-label="负责人">
        <option value="">负责人：未指派</option>
        {members.map((m) => (
          <option key={m.id} value={m.id}>
            负责人：{m.name}
          </option>
        ))}
      </select>
      <textarea rows={2} placeholder="验收条件" value={acceptance} onChange={(e) => setAcceptance(e.target.value)} />
      <input className="mono" placeholder="负责范围 glob，逗号分隔" value={scope} onChange={(e) => setScope(e.target.value)} />
      <select aria-label="独立验收人" value={reviewer} disabled={!ownerId} onChange={(e) => setReviewer(e.target.value)}>
        <option value="">{ownerId ? "独立验收：不指定" : "先选负责人，再选验收人"}</option>
        {members.filter((m) => m.id !== ownerId).map((m) => <option key={m.id} value={m.id}>验收人：{m.name}</option>)}
      </select>
      {reviewer && <span className="hint">提交证据后由验收人核对，未通过最多自动返工两次。</span>}
      {candidates.length > 0 && <details>
        <summary>前置任务（已选 {dependsOn.length}）</summary>
        <div className="task-deps">
          {candidates.map((t) => <label className="check" key={t.id}>
            <input type="checkbox" checked={dependsOn.includes(t.id)} onChange={(e) => setDeps(e.target.checked ? [...dependsOn, t.id] : dependsOn.filter((id) => id !== t.id))} />
            <span>{t.code} · {t.title}</span>
          </label>)}
        </div>
      </details>}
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

const progressLabels = { proposed: "待确认", waiting: "等前置", ...TASK_STATUS_LABEL };
type Stage = keyof typeof progressLabels;
function stage(t: Task): Stage {
  return t.proposed ? "proposed" : t.waitingForDeps ? "waiting" : t.status;
}

export function TaskPanel({ snap }: { snap: GroupSnapshot }) {
  const activeTopicId = useApp((s) => s.activeTopicId);
  const [creating, setCreating] = useState(false);
  const [showDone, setShowDone] = useState(false);
  const [filter, setFilter] = useState<Stage | null>(null);
  const tasks = snap.tasks
    .filter((t) => !t.cancelled)
    .sort((a, b) => Number(b.proposed) - Number(a.proposed) || ORDER[a.status] - ORDER[b.status] || a.createdAt - b.createdAt);
  const done = tasks.filter((t) => t.status === "done" && !t.proposed);
  const counts = new Map<Stage, number>();
  for (const t of tasks) counts.set(stage(t), (counts.get(stage(t)) ?? 0) + 1);
  const selected = filter && counts.has(filter) ? filter : null;
  const visible = tasks.filter((t) => selected ? stage(t) === selected : showDone || stage(t) !== "done");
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
      {tasks.length > 0 && <div className="task-progress" aria-label="全群任务进度">
        <span>全群已完成 {done.length} / {tasks.length} · {Math.round(done.length * 100 / tasks.length)}%（按任务数）</span>
        <details>
          <summary>成员进度 · {snap.runtimes.filter((r) => r.state === "running").length} 人执行中</summary>
          {snap.members.filter((m) => !m.removed).map((m) => {
            const rt = snap.runtimes.find((x) => x.memberId === m.id);
            const mine = tasks.filter((t) => (stage(t) === "doing" && t.ownerId === m.id) || (stage(t) === "review" && t.reviewerId === m.id));
            return <p className="hint" key={m.id}>{m.name} · {rt?.paused ? "暂停" : rt?.state === "running" ? "执行中" : rt?.state === "starting" ? "启动中" : rt?.lastError ? "异常" : "空闲"}
              {!!rt?.queued && ` · 排队 ${rt.queued}`} {mine.map((t) => `${t.code} ${t.title}`).join("、")}</p>;
          })}
        </details>
        <progress aria-label="完成任务数" value={done.length} max={tasks.length} />
        <div className="team-row">
          {[...counts].map(([key, count]) => <button key={key} className="btn xs" aria-pressed={selected === key}
            onClick={() => setFilter(selected === key ? null : key)}>{progressLabels[key]} {count}</button>)}
          {selected && <button className="link-btn" onClick={() => setFilter(null)}>清除筛选</button>}
        </div>
      </div>}
      {creating && activeTopicId && <NewTaskForm snap={snap} topicId={activeTopicId} onDone={() => setCreating(false)} />}
      {tasks.length === 0 && !creating && (
        <div className="rail-empty">
          <p>还没有任务。主持人拆的任务和你建的任务都会出现在这里。</p>
        </div>
      )}
      {visible.map((t) => (
        <TaskRow key={t.id} t={t} snap={snap} activeTopicId={activeTopicId} />
      ))}
      {!selected && done.length > 0 && (
        <button className="link-btn rail-more" onClick={() => setShowDone((v) => !v)}>
          {showDone ? "收起已完成" : `显示已完成（${done.length}）`}
        </button>
      )}
    </div>
  );
}
