import {BackgroundPanel} from "./BackgroundPanel.js";
import { useState } from "react";
import { topicLabel } from "../util.js";
import type { GroupSnapshot, Task, TaskStatus } from "../../../shared/types.js";
import { tr } from "../../../shared/i18n.js";
import { confirmDialog, fire, hub } from "../actions";
import { dispatch, useApp } from "../store";
import { cx, initials, memberColor, memberName, splitGlobs, TASK_STATUS_LABEL, TASK_STATUSES } from "../util";
import { Avatar } from "./common";
import { TaskStatusIcon } from "./events/shared";
import { ICheck, IHash, IPlus, IX } from "./icons";

async function cancel(t: Task, ownerName: string | undefined): Promise<void> {
  const busy = ownerName && t.status !== "todo";
  const ok = await confirmDialog({
    title: tr(`取消任务 ${t.code}？`, `Cancel task ${t.code}?`),
    message: tr(
      `「${t.title}」会从任务栏里拿掉。${ownerName ? (busy ? `${ownerName} 已经在做，会收到通知停下；它已经做的改动会留着。` : `${ownerName} 还没开工的话就不会再叫它。`) : ""}`,
      `“${t.title}” will be removed from the task list.${ownerName ? (busy ? ` ${ownerName} is already on it and will be told to stop; changes it has made are kept.` : ` If ${ownerName} hasn't started, it won't be woken for it.`) : ""}`,
    ),
    okText: tr("取消任务", "Cancel task"),
    cancelText: tr("不取消", "Keep task"),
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
  const name = memberName(snap.members, t.reviewerId!) + (gone ? tr("（已不在话题里）", " (no longer in topic)") : "");
  if (t.proposed || t.cancelled || t.status === "done" || !t.ownerId) return <>{tr("验收人：", "Reviewer: ")}{name}</>;
  const candidates = snap.members.filter((m) => !m.removed && m.id !== t.ownerId && inTopic(m.id));
  const change = async (v: string) => {
    if (!v && !(await confirmDialog({
      title: tr(`${t.code} 不再指定验收人？`, `Remove the reviewer from ${t.code}?`),
      message: t.status === "review"
        ? tr("这个任务正等验收，之后由你在任务卡上直接改状态。", "This task is awaiting review. You'll then set its status directly on the task card.")
        : tr("负责人做完就算完成，不再经过独立验收。", "The task counts as done once the owner finishes, with no independent review."),
      okText: tr("不再指定", "Remove reviewer"),
    }))) return;
    fire("updateTask", t.id, { reviewerId: v || null });
  };
  return (
    <label className={cx("task-reviewer", gone && "gone")}>
      {tr("验收人：", "Reviewer: ")}
      <select aria-label={tr("验收人", "Reviewer")} value={t.reviewerId} onChange={(e) => void change(e.target.value)}>
        {gone && <option value={t.reviewerId}>{name}</option>}
        {candidates.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
        <option value="">{tr("不再指定", "None")}</option>
      </select>
    </label>
  );
}

function TaskRow({ t, snap, activeTopicId }: { t: Task; snap: GroupSnapshot; activeTopicId: string | null }) {
  const topic = snap.topics.find((x) => x.id === t.topicId);
  const owner = t.ownerId ? snap.members.find((m) => m.id === t.ownerId) : undefined;
  const deps = snap.tasks.filter((d) => t.dependsOn?.includes(d.id));
  const waiting = deps.filter((d) => d.cancelled || d.proposed || d.status !== "done");
  const by = t.assignedBy === null ? tr("你", "You") : memberName(snap.members, t.assignedBy);
  const tip = [
    t.acceptance && tr(`验收：${t.acceptance}`, `Acceptance: ${t.acceptance}`),
    t.scopeGlobs.length > 0 && tr(`范围：${t.scopeGlobs.join("、")}`, `Scope: ${t.scopeGlobs.join(", ")}`),
    tr(`派活：${by}`, `Assigned by: ${by}`),
  ].filter(Boolean).join("\n");
  return (
    <div className={cx("task", t.proposed && "proposed", `ts-${t.status}`)} title={tip}>
      <div className="task-top">
        <label className="task-status" title={tr(`状态：${TASK_STATUS_LABEL[t.status]}（点击修改）`, `Status: ${TASK_STATUS_LABEL[t.status]} (click to change)`)}>
          <TaskStatusIcon status={t.status} />
          {!t.proposed && (
            <select aria-label={tr("任务状态", "Task status")} disabled={t.waitingForDeps} value={t.status} onChange={async (e) => {
              const status = e.target.value as TaskStatus;
              if (status === "done" && t.reviewerId && !(await confirmDialog({
                title: tr("由你直接验收？", "Review it yourself?"),
                message: tr("将跳过成员验收，放行依赖此任务的后续任务。", "This skips the member's review and releases tasks that depend on this one."),
                okText: tr("确认完成", "Mark done"),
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
              <span className="muted">{tr("未指派", "Unassigned")}</span>
            )}
            <span className={cx("tstatus", `ts-${t.status}`)}>{TASK_STATUS_LABEL[t.status]}</span>
            {topic && topic.id !== activeTopicId && (
              <button className="task-topic" onClick={() => dispatch({ type: "select_topic", topicId: topic.id })}>
                <IHash size={11} />
                {topicLabel(topic.name)}
              </button>
            )}
          </div>
          {deps.length > 0 && <div className="task-acc">
            {t.waitingForDeps ? tr("等待", "Waiting on") : tr("前置", "Depends on")}{tr("：", ": ")}
            {(t.waitingForDeps && waiting.length ? waiting : deps).map((d) => d.code + (d.cancelled ? tr("（已取消）", " (cancelled)") : "")).join(tr("、", ", "))}
            {t.waitingForDeps && !t.proposed && <button className="link-btn" onClick={async () => {
              if (await confirmDialog({
                title: tr("解除所有前置条件？", "Remove all dependencies?"),
                message: tr("任务将不再等待上游，未冻结时立即派出。", "The task stops waiting on upstream tasks and is assigned right away unless the group is frozen."),
                okText: tr("解除并派出", "Remove and assign"),
              })) fire("updateTask", t.id, { dependsOn: [] });
            }}>{tr("解除依赖", "Remove dependencies")}</button>}
          </div>}
          {t.status === "review" && !t.reviewerId && !t.proposed && <div className="task-acc">{tr("未指定独立验收人", "No independent reviewer set")}</div>}
          {t.reviewerId && <div className="task-acc"><ReviewerPick t={t} snap={snap} />
            {t.reviewRounds ? tr(` · 已退回 ${t.reviewRounds} 次`, ` · Sent back ${t.reviewRounds === 1 ? "once" : `${t.reviewRounds} times`}`) : ""}
            {t.evidence && <details><summary>{tr("提交证据", "Submitted evidence")}</summary>{t.evidence}</details>}
            {t.feedback && <details open={t.status === "blocked"}><summary>{tr("验收反馈", "Review feedback")}</summary>{t.feedback}</details>}
          </div>}
          {t.fileChecks?.map((f,i)=><div className="task-acc mono" key={i} title={f.sha256}>{f.input?tr("输入","Input"):tr("成果","Output")} · {f.path} · SHA256 {f.sha256.slice(0,12)}</div>)}
          {t.acceptance && <div className="task-acc">{tr("验收：", "Acceptance: ")}{t.acceptance}</div>}
        </div>
        {!t.proposed && t.status !== "done" && (
          <button className="icon-btn xs task-cancel" title={tr("取消这个任务", "Cancel this task")} aria-label={tr(`取消任务 ${t.code}`, `Cancel task ${t.code}`)} onClick={() => void cancel(t, owner?.name)}>
            <IX size={12} />
          </button>
        )}
      </div>
      {t.proposed && (
        <div className="task-propose">
          <span>{tr(`${by} 提议`, `Proposed by ${by}`)}</span>
          <span className="grow" />
          <button className="btn xs" onClick={() => fire("confirmTask", t.id, false)}>
            <IX size={12} />
            {tr("撤回", "Withdraw")}
          </button>
          <button className="btn xs primary" onClick={() => fire("confirmTask", t.id, true)}>
            <ICheck size={12} />
            {tr("确认派出", "Confirm and assign")}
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
      <input placeholder={tr("任务标题", "Task title")} value={title} onChange={(e) => setTitle(e.target.value)} autoFocus onKeyDown={(e) => e.key === "Enter" && void submit()} />
      <select value={ownerId} onChange={(e) => { setOwnerId(e.target.value); if (!e.target.value || reviewer === e.target.value) setReviewer(""); }} aria-label={tr("负责人", "Owner")}>
        <option value="">{tr("负责人：未指派", "Owner: unassigned")}</option>
        {members.map((m) => (
          <option key={m.id} value={m.id}>
            {tr("负责人：", "Owner: ")}{m.name}
          </option>
        ))}
      </select>
      <textarea rows={2} placeholder={tr("验收条件，文件逐行写 @output 相对路径 或 @input 相对路径", "Acceptance criteria, one @output path or @input path per line")} value={acceptance} onChange={(e) => setAcceptance(e.target.value)} />
      <input className="mono" placeholder={tr("负责范围 glob，逗号分隔", "Scope globs, comma-separated")} value={scope} onChange={(e) => setScope(e.target.value)} />
      <select aria-label={tr("独立验收人", "Independent reviewer")} value={reviewer} disabled={!ownerId} onChange={(e) => setReviewer(e.target.value)}>
        <option value="">{ownerId ? tr("独立验收：不指定", "Independent review: none") : tr("先选负责人，再选验收人", "Pick an owner first, then a reviewer")}</option>
        {members.filter((m) => m.id !== ownerId).map((m) => <option key={m.id} value={m.id}>{tr("验收人：", "Reviewer: ")}{m.name}</option>)}
      </select>
      {reviewer && <span className="hint">{tr("提交证据后由验收人核对，未通过最多自动返工两次。", "The reviewer checks the submitted evidence. If it fails, the task is sent back automatically up to twice.")}</span>}
      {candidates.length > 0 && <details>
        <summary>{tr(`前置任务（已选 ${dependsOn.length}）`, `Dependencies (${dependsOn.length} selected)`)}</summary>
        <div className="task-deps">
          {candidates.map((t) => <label className="check" key={t.id}>
            <input type="checkbox" checked={dependsOn.includes(t.id)} onChange={(e) => setDeps(e.target.checked ? [...dependsOn, t.id] : dependsOn.filter((id) => id !== t.id))} />
            <span>{t.code} · {t.title}</span>
          </label>)}
        </div>
      </details>}
      <div className="task-form-foot">
        <button className="btn xs" onClick={onDone}>
          {tr("取消", "Cancel")}
        </button>
        <button className="btn xs primary" disabled={busy || !title.trim()} onClick={() => void submit()}>
          {tr("创建任务", "Create task")}
        </button>
      </div>
    </div>
  );
}

const ORDER: Record<TaskStatus, number> = { doing: 0, review: 1, blocked: 2, todo: 3, done: 4 };

const progressLabels = { proposed: tr("待确认", "To confirm"), waiting: tr("等前置", "Waiting"), ...TASK_STATUS_LABEL };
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
        <span>{tr(`${tasks.length - done.length} 个未完成`, `${tasks.length - done.length} open`)}</span>
        {activeTopicId && !creating && (
          <button className="btn xs" onClick={() => setCreating(true)}>
            <IPlus size={12} />
            {tr("新任务", "New task")}
          </button>
        )}
      </div>
      {activeTopicId && <BackgroundPanel key={snap.group.id+activeTopicId} snap={snap} topicId={activeTopicId} />}
      {tasks.length > 0 && <div className="task-progress" aria-label={tr("全群任务进度", "Group task progress")}>
        <span>{tr(
          `全群已完成 ${done.length} / ${tasks.length} · ${Math.round(done.length * 100 / tasks.length)}%（按任务数）`,
          `Group done: ${done.length} / ${tasks.length} · ${Math.round(done.length * 100 / tasks.length)}% (by task count)`,
        )}</span>
        <details>
          <summary>{tr(
            `成员进度 · ${snap.runtimes.filter((r) => r.state === "running").length} 人执行中`,
            `Member progress · ${snap.runtimes.filter((r) => r.state === "running").length} running`,
          )}</summary>
          {snap.members.filter((m) => !m.removed).map((m) => {
            const rt = snap.runtimes.find((x) => x.memberId === m.id);
            const mine = tasks.filter((t) => (stage(t) === "doing" && t.ownerId === m.id) || (stage(t) === "review" && t.reviewerId === m.id));
            return <p className="hint" key={m.id}>{m.name} · {rt?.paused ? tr("暂停", "Paused") : rt?.state === "running" ? tr("执行中", "Running") : rt?.state === "starting" ? tr("启动中", "Starting") : rt?.lastError ? tr("异常", "Error") : tr("空闲", "Idle")}
              {!!rt?.queued && tr(` · 排队 ${rt.queued}`, ` · ${rt.queued} queued`)} {mine.map((t) => `${t.code} ${t.title}`).join(tr("、", ", "))}</p>;
          })}
        </details>
        <progress aria-label={tr("完成任务数", "Tasks done")} value={done.length} max={tasks.length} />
        <div className="team-row">
          {[...counts].map(([key, count]) => <button key={key} className="btn xs" aria-pressed={selected === key}
            onClick={() => setFilter(selected === key ? null : key)}>{progressLabels[key]} {count}</button>)}
          {selected && <button className="link-btn" onClick={() => setFilter(null)}>{tr("清除筛选", "Clear filter")}</button>}
        </div>
      </div>}
      {creating && activeTopicId && <NewTaskForm snap={snap} topicId={activeTopicId} onDone={() => setCreating(false)} />}
      {tasks.length === 0 && !creating && (
        <div className="rail-empty">
          <p>{tr("还没有任务。主持人拆的任务和你建的任务都会出现在这里。", "No tasks yet. Tasks the host breaks out and tasks you create will show up here.")}</p>
        </div>
      )}
      {visible.map((t) => (
        <TaskRow key={t.id} t={t} snap={snap} activeTopicId={activeTopicId} />
      ))}
      {!selected && done.length > 0 && (
        <button className="link-btn rail-more" onClick={() => setShowDone((v) => !v)}>
          {showDone ? tr("收起已完成", "Hide done") : tr(`显示已完成（${done.length}）`, `Show done (${done.length})`)}
        </button>
      )}
    </div>
  );
}
