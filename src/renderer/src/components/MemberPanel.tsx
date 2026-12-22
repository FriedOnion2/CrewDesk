import { ContextLimit, reportsContext } from "./ContextLimit";
import { useState } from "react";
import { topicLabel } from "../util.js";
import type { GroupSnapshot, Member, MemberRuntime, PermissionTier } from "../../../shared/types.js";
import { PERMISSION_LABEL } from "../../../shared/types.js";
import { clock, zoneLabel } from "../../../shared/time.js";
import { plural, tr } from "../../../shared/i18n.js";
import { confirmDialog, fire, hub, toast } from "../actions";
import { dispatch, useApp } from "../store";
import { cx, fmtTokens, initials, memberColor, providerLabel, roleName } from "../util";
import { Avatar, Menu, StateDot, VendorTag } from "./common";
import { IBranch, ICard, IClock, IEdit, IHandoff, IInterrupt, ILock, IPause, IPlay, IPlus, IRefresh, IStar, IX } from "./icons";
import { HandoffDialog } from "./HandoffDialog";

/** 上下文占用条：不知道窗口时只显示用了多少 */
function ContextMeter({ used, window }: { used: number; window?: number }) {
  if (!window) return <span className="num">{tr(`约 ${fmtTokens(used)}（不知道窗口大小）`, `~${fmtTokens(used)} (window size unknown)`)}</span>;
  const ratio = Math.min(1, used / window);
  const pct = Math.round(ratio * 100);
  const tone = ratio >= 0.85 ? "bad" : ratio >= 0.6 ? "warn" : "ok";
  return (
    <span
      className="ctx-meter"
      title={tr(
        `上一轮结束时上下文约 ${used.toLocaleString()} / ${window.toLocaleString()} token`,
        `Context at the end of the last turn: ~${used.toLocaleString("en-US")} / ${window.toLocaleString("en-US")} tokens`,
      )}
    >
      <span className={cx("ctx-bar", `t-${tone}`)} role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={tr("上下文占用", "Context usage")}>
        <span style={{ width: `${Math.max(2, pct)}%` }} />
      </span>
      <span className="num">
        {pct}% · {fmtTokens(used)} / {fmtTokens(window)}
      </span>
    </span>
  );
}
/** 本机今天的日期（和 Hub 记用量用的一样） */
function todayKey(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** 今天的用量：Hub 记的是最近一天，不是今天就算 0 */
function todayOf(rt: MemberRuntime | undefined): { input: number; output: number; cached: number; turns: number } {
  const t = rt?.today;
  if (!t || t.day !== todayKey()) return { input: 0, output: 0, cached: 0, turns: 0 };
  return { input: t.usage.inputTokens ?? 0, output: t.usage.outputTokens ?? 0, cached: t.usage.cachedInputTokens ?? 0, turns: t.turns };
}

import { MemberEditor } from "./MemberEditor";
import { MilestonePanel, useMilestones } from "./MilestonePanel";
import { TaskPanel } from "./TaskPanel";
import { FilesPanel } from "./FilesPanel";

const TIER_SHORT: Record<PermissionTier, string> = {
  readonly: tr("只读", "Read-only"),
  workspace: tr("写工作区", "Workspace write"),
  exec: tr("写 + 命令审批", "Write + approved commands"),
};

function MemberCard({ m, rt, snap, onEdit }: { m: Member; rt: MemberRuntime | undefined; snap: GroupSnapshot; onEdit: () => void }) {
  const providers = useApp((s) => s.providers);
  const roles = useApp((s) => s.roles);
  const isHost = snap.group.hostMemberId === m.id;
  const state = rt?.state ?? "stopped";
  const color = memberColor(m, snap.members);
  const busy = state === "running" || state === "queued" || state === "starting";
  const [showQueue, setShowQueue] = useState(false);
  const [handoff, setHandoff] = useState(false);
  const queue = rt?.queue ?? [];
  // 用的模型不在这家报告的模型列表里（下架、改名，或者 Codex 的模型表指错了文件）：标出来（SPEC #18）
  const pv = providers.find((p) => p.id === m.providerId);
  const modelMissing = !!pv?.loaded && pv.models.length > 0 && !pv.models.some((x) => x.id === m.model);
  const topicName = (id: string) => topicLabel(snap.topics.find((t) => t.id === id)?.name);
  const today = todayOf(rt);
  const where = [
    rt?.cwd && tr(`工作目录：${rt.cwd}`, `Working directory: ${rt.cwd}`),
    m.scopeGlobs.length > 0 && tr(`负责范围：${m.scopeGlobs.join("、")}`, `Scope: ${m.scopeGlobs.join(", ")}`),
  ].filter(Boolean).join("\n");

  const newSession = async () => {
    const ok = await confirmDialog({
      title: tr(`给 ${m.name} 开新会话？`, `Start a new session for ${m.name}?`),
      message: tr(
        `清空当前会话和已记住的各站点会话关联。下次叫醒时它靠群聊记录、任务和 SPEC 接上，但之前对话里没写进群的细节会忘掉。${busy ? "它正在干活，这一轮会先被打断。" : ""}`,
        `Clears the current session and the remembered per-site sessions. On the next wake it picks up from the group chat, tasks and SPEC, but details from earlier conversation that never made it into the group are lost.${busy ? " It's busy now, so the current turn will be interrupted first." : ""}`,
      ),
      okText: tr("开新会话", "New session"),
    });
    if (ok) fire("resetMemberSession", m.id);
  };

  const saveCard = async () => {
    try {
      await hub("saveCard", {
        name: m.name,
        providerId: m.providerId,
        model: m.model,
        effort: m.effort,
        roleIds: m.roleIds,
        roleExtra: m.roleExtra,
        permissionTier: m.permissionTier,
        inheritPersonalSetup: m.inheritPersonalSetup,
      });
      toast(tr(`已把 ${m.name} 存为名片`, `Saved ${m.name} as a member card`), "info");
    } catch {
      /* 已弹 toast */
    }
  };
  const chat = async () => {
    try {
      const t = await hub("privateTopic", m.id);
      dispatch({ type: "hub", u: { type: "topic", topic: t } });
      dispatch({ type: "select_topic", topicId: t.id });
    } catch {
      /* 已弹 toast */
    }
  };
  const remove = async () => {
    const ok = await confirmDialog({
      title: tr(`移出 ${m.name}？`, `Remove ${m.name}?`),
      message: tr(`${m.name} 的进程会被停掉，不再被唤醒；聊天记录和产物会保留。`, `${m.name}'s process will be stopped and it won't be woken again. Chat history and artifacts are kept.`),
      okText: tr("移出", "Remove"),
      danger: true,
    });
    if (ok) fire("removeMember", m.id);
  };

  return (
    <div className={cx("mem", `is-${state}`)}>
      <div className="mem-top">
        <Avatar text={initials(m.name)} color={color} size={32} providerId={m.providerId} />
        <div className="mem-id">
          <div className="mem-name">
            <b>{m.name}</b>
            {isHost && (
              <span className="host-tag" title={tr("主持人", "Host")}>
                <IStar size={11} />
                {tr("主持人", "Host")}
              </span>
            )}
          </div>
          <div className="mem-model">
            <VendorTag providerId={m.providerId} label={providerLabel(providers, m.providerId)} />
            <span className="mem-model-id">
              <span className="mono">{m.model}</span>
              <span className="effort">{m.effort}</span>
            </span>
            {modelMissing && (
              <span
                className="mem-model-missing"
                title={tr(
                  `${pv!.label} 现在报告的模型列表里没有 ${m.model}：可能已下架或改了名${m.providerId === "codex" ? "，也可能是 ~/.codex/config.toml 的 model_catalog_json 指向了旧的模型表" : ""}。在「模型与接入」里刷新一下；还是没有的话，编辑成员换一个模型或手动添加这个 id。`,
                  `${m.model} isn't in the model list ${pv!.label} currently reports. It may have been retired or renamed${m.providerId === "codex" ? ", or model_catalog_json in ~/.codex/config.toml may point to an old model table" : ""}. Refresh in “Models & providers”; if it's still missing, edit the member to pick another model or add this id manually.`,
                )}
              >
                {tr("不在模型列表里", "Not in model list")}
              </span>
            )}
          </div>
        </div>
        <Menu
          items={[
            { label: tr("编辑配置", "Edit settings"), onClick: onEdit, icon: <IEdit size={14} /> },
            !isHost && { label: tr("设为主持人", "Make host"), onClick: () => fire("updateGroup", snap.group.id, { hostMemberId: m.id }), icon: <IStar size={14} /> },
            isHost && { label: tr("取消主持人", "Remove as host"), onClick: () => fire("updateGroup", snap.group.id, { hostMemberId: null }), icon: <IStar size={14} /> },
            rt?.paused
              ? { label: tr("继续干活", "Resume work"), onClick: () => fire("pauseMember", m.id, false), icon: <IPlay size={14} /> }
              : { label: tr("暂停（排队的留着）", "Pause (keep queue)"), onClick: () => fire("pauseMember", m.id, true), icon: <IPause size={14} /> },
            snap.members.some((x) => !x.removed && x.id !== m.id) && { label: tr("交接给…", "Hand off to…"), onClick: () => setHandoff(true), icon: <IHandoff size={14} /> },
            { label: tr("开新会话（清空上下文）", "New session (clear context)"), onClick: () => void newSession(), icon: <IRefresh size={14} /> },
            { label: tr("存为名片", "Save as member card"), onClick: () => void saveCard(), icon: <ICard size={14} /> },
            { label: tr("移出群", "Remove from group"), onClick: () => void remove(), danger: true, icon: <IX size={14} /> },
          ]}
        />
      </div>
      <div className="mem-state">
        <StateDot state={state} label />
        {rt?.paused && (
          <button className="queue paused" onClick={() => fire("pauseMember", m.id, false)} title={tr("已暂停：点一下继续", "Paused: click to resume")}>
            {tr("已暂停", "Paused")}
          </button>
        )}
        {rt && rt.queued > 0 && (
          <button className={cx("queue", showQueue && "on")} onClick={() => setShowQueue((x) => !x)} aria-expanded={showQueue} title={tr("看排队的唤醒，可以逐条取消", "View queued wakes; cancel them one by one")}>
            {tr(`排队 ${rt.queued}`, `${rt.queued} queued`)}
          </button>
        )}
        <span className="grow" />
        <button
          className="btn xs"
          onClick={() => void chat()}
          title={tr(
            `和 ${m.name} 单独说话：开一个只有它的话题，不用 @ 它就会回，别的成员看不到`,
            `Talk to ${m.name} alone: opens a topic with just it. It replies without an @mention, and other members can't see it`,
          )}
        >
          {tr("私聊", "DM")}
        </button>
        {busy && (
          <button className="btn xs" onClick={() => fire("interruptMember", m.id)} title={tr("打断这一轮（会话保留）", "Interrupt this turn (session is kept)")}>
            <IInterrupt size={12} />
            {tr("打断", "Interrupt")}
          </button>
        )}
      </div>
      {handoff && <HandoffDialog from={m} snap={snap} onClose={() => setHandoff(false)} />}
      {showQueue && queue.length > 0 && (
        <ol className="mem-queue" aria-label={tr(`${m.name} 的排队`, `${m.name}'s queue`)}>
          {queue.map((q) => (
            <li key={q.seq}>
              <span className="mq-text" title={q.reason}>
                <span className="mq-topic">#{topicName(q.topicId)}</span>
                {q.reason}
                {q.triggers > 1 && <span className="mq-merged">{tr(` · 合并了 ${q.triggers} 条`, ` · ${q.triggers} merged`)}</span>}
              </span>
              <button className="icon-btn xs" title={tr("取消这一条", "Cancel this one")} aria-label={tr("取消这一条", "Cancel this one")} onClick={() => fire("cancelQueued", m.id, q.seq)}>
                <IX size={12} />
              </button>
            </li>
          ))}
        </ol>
      )}
      <dl className="mem-kv" title={where || undefined}>
        <dt>{tr("角色", "Role")}</dt>
        <dd title={m.roleExtra || undefined}>
          {roleName(roles, m.roleIds, m.roleExtra)}
          {m.roleIds.length > 0 && m.roleExtra.trim() && <span className="muted">{tr(" + 补充", " + extra")}</span>}
        </dd>
        <dt>{tr("权限", "Permissions")}</dt>
        <dd className={cx("tier", `tier-${m.permissionTier}`)}>
          <ILock size={12} />
          {TIER_SHORT[m.permissionTier] ?? PERMISSION_LABEL[m.permissionTier]}
        </dd>
        {rt?.branch && (
          <>
            <dt>{tr("分支", "Branch")}</dt>
            <dd className="mono ellipsis" title={rt.branch}>
              <IBranch size={12} />
              {rt.branch}
            </dd>
          </>
        )}
        <dt>{tr("今天", "Today")}</dt>
        <dd className="num" title={tr("本机今天这位成员用掉的 token（入 = 发给模型的，含缓存命中；出 = 模型写的）", "Tokens this member used today on this computer (in = sent to the model, including cache hits; out = written by the model)")}>
          {today.turns ? (
            <>
              {tr(`入 ${fmtTokens(today.input)} · 出 ${fmtTokens(today.output)}`, `In ${fmtTokens(today.input)} · Out ${fmtTokens(today.output)}`)}
              {today.cached ? <span className="muted">{tr(` · 缓存 ${fmtTokens(today.cached)}`, ` · Cache ${fmtTokens(today.cached)}`)}</span> : null}
              <span className="muted">{tr(` · ${today.turns} 轮`, ` · ${plural(today.turns, "turn")}`)}</span>
            </>
          ) : (
            <span className="muted">{tr("还没干活", "No work yet")}</span>
          )}
        </dd>
        <dt>{tr("累计", "Total")}</dt>
        <dd className="num" title={tr("进群以来这位成员的总用量", "This member's total usage since joining the group")}>
          {tr(`入 ${fmtTokens(rt?.usage.inputTokens)} · 出 ${fmtTokens(rt?.usage.outputTokens)}`, `In ${fmtTokens(rt?.usage.inputTokens)} · Out ${fmtTokens(rt?.usage.outputTokens)}`)}
          {rt?.usage.cachedInputTokens ? <span className="muted">{tr(` · 缓存 ${fmtTokens(rt.usage.cachedInputTokens)}`, ` · Cache ${fmtTokens(rt.usage.cachedInputTokens)}`)}</span> : null}
          {rt ? <span className="muted">{tr(` · ${rt.turns} 轮`, ` · ${plural(rt.turns, "turn")}`)}</span> : null}
        </dd>
        {rt?.context && (
          <>
            <dt>{tr("上下文", "Context")}</dt>
            <dd>
              <ContextMeter used={rt.context.used} window={rt.context.window} />
            </dd>
          </>
        )}
        {(reportsContext(m) || rt?.context) && (
          <>
            <dt>{tr("上限", "Limit")}</dt>
            <dd><ContextLimit member={m} group={snap.group} /></dd>
          </>
        )}
      </dl>
      {rt?.wakeAt ? (
        <div className="mem-wake" role="status">
          <span title={rt.wakeNote}>
            <IClock size={12} />
            {tr(
              `${wakeTime(rt.wakeAt, snap.group.workTimeZone)} 回来${rt.wakeNote ? `：${rt.wakeNote}` : ""}`,
              `Back at ${wakeTime(rt.wakeAt, snap.group.workTimeZone)}${rt.wakeNote ? `: ${rt.wakeNote}` : ""}`,
            )}
          </span>
          <button className="btn xs ghost" title={tr("取消这次约好的回来", "Cancel this scheduled check-in")} onClick={() => fire("cancelScheduledWake", m.id)}>
            <IX size={12} />
          </button>
        </div>
      ) : null}
      {rt?.ccRoute && (
        <div
          className="hint"
          title={tr(
            "最近启动会话时的配置指纹。下次唤醒重新检查，不代表代理实际转发的上游。",
            "Config fingerprint from the last session start. Rechecked on the next wake; it doesn't show which upstream the proxy actually forwards to.",
          )}
        >
          CC Switch · {rt.ccRoute}
        </div>
      )}
      {rt?.configStale?.length ? (
        <div className="mem-stale" role="status">
          <span title={rt.configStale.join("\n")}>
            {tr(`本机配置改过（${rt.configStale.join("、")}），开新会话才生效`, `Local config changed (${rt.configStale.join(", ")}); takes effect in a new session`)}
          </span>
          <button className="btn xs" onClick={() => void newSession()}>
            <IRefresh size={12} />
            {tr("开新会话", "New session")}
          </button>
        </div>
      ) : null}
      {rt?.lastError && <div className="mem-err">{rt.lastError}</div>}
    </div>
  );
}

/** 本群今天一共用了多少；鼠标放上去看每位成员（谁最费一眼看出来） */
function GroupUsage({ snap, members }: { snap: GroupSnapshot; members: Member[] }) {
  const rows = members
    .map((m) => ({ m, t: todayOf(snap.runtimes.find((r) => r.memberId === m.id)) }))
    .filter((x) => x.t.turns > 0)
    .sort((a, b) => b.t.input + b.t.output - (a.t.input + a.t.output));
  if (!rows.length) return null;
  const total = rows.reduce((n, x) => n + x.t.input + x.t.output, 0);
  const turns = rows.reduce((n, x) => n + x.t.turns, 0);
  const detail = rows
    .map((x) =>
      tr(
        `${x.m.name}：入 ${fmtTokens(x.t.input)} · 出 ${fmtTokens(x.t.output)} · ${x.t.turns} 轮`,
        `${x.m.name}: in ${fmtTokens(x.t.input)} · out ${fmtTokens(x.t.output)} · ${plural(x.t.turns, "turn")}`,
      ),
    )
    .join("\n");
  return (
    <span className="rail-usage num" title={tr(`本群今天（按 token 从多到少）\n${detail}`, `This group today (most tokens first)\n${detail}`)}>
      {" "}
      {tr(`· 今天 ${fmtTokens(total)} · ${turns} 轮`, `· Today ${fmtTokens(total)} · ${plural(turns, "turn")}`)}
    </span>
  );
}

export function MemberPanel({ snap }: { snap: GroupSnapshot }) {
  const [editing, setEditing] = useState<Member | "new" | null>(null);
  const [tab, setTab] = useState<"members" | "tasks" | "milestones" | "files">("members");
  const milestones = useMilestones(snap);
  const members = snap.members.filter((m) => !m.removed).sort((a, b) => a.createdAt - b.createdAt);
  const editingMember = editing && editing !== "new" ? (snap.members.find((m) => m.id === editing.id) ?? editing) : null;
  const openTasks = snap.tasks.filter((t) => !t.cancelled && (t.status !== "done" || t.proposed)).length;
  const proposed = snap.tasks.filter((t) => !t.cancelled && t.proposed).length;
  return (
    <aside className="rail" aria-label={tr("成员、任务、成果与文件", "Members, tasks, deliverables and files")}>
      <div className="rail-tabs" role="tablist">
        <button role="tab" aria-selected={tab === "members"} className={cx(tab === "members" && "on")} onClick={() => setTab("members")}>
          {tr("成员", "Members")} <span className="count">{members.length}</span>
        </button>
        <button role="tab" aria-selected={tab === "tasks"} className={cx(tab === "tasks" && "on")} onClick={() => setTab("tasks")}>
          {tr("任务", "Tasks")} <span className="count">{openTasks}</span>
          {proposed > 0 && <i className="rail-dot" title={tr(`${proposed} 个提议等你确认`, `${plural(proposed, "proposal")} awaiting your confirmation`)} />}
        </button>
        <button role="tab" aria-selected={tab === "milestones"} className={cx(tab === "milestones" && "on")} onClick={() => setTab("milestones")} title={tr("阶段性成果：做完的任务、合并的改动、采纳的结论", "Milestones: finished tasks, merged changes, adopted conclusions")}>
          {tr("成果", "Results")} {milestones?.length ? <span className="count">{milestones.length}</span> : null}
        </button>
        <button role="tab" aria-selected={tab === "files"} className={cx(tab === "files" && "on")} onClick={() => setTab("files")} title={tr("成员分享的产物、你上传的附件、项目目录", "Artifacts shared by members, attachments you uploaded, and the project folder")}>
          {tr("文件", "Files")}
        </button>
      </div>
      {tab === "members" ? (
        <div className="rail-body">
          <div className="rail-head">
            <span>
              {tr(
                `${members.filter((m) => snap.runtimes.find((r) => r.memberId === m.id)?.state === "running").length} 位在干活`,
                `${members.filter((m) => snap.runtimes.find((r) => r.memberId === m.id)?.state === "running").length} working`,
              )}
              <GroupUsage snap={snap} members={members} />
            </span>
            <button className="btn xs" onClick={() => setEditing("new")}>
              <IPlus size={12} />
              {tr("拉人", "Add member")}
            </button>
          </div>
          {members.length === 0 && (
            <div className="rail-empty">
              <p>{tr("还没有成员。", "No members yet.")}</p>
              <button className="btn sm primary" onClick={() => setEditing("new")}>
                {tr("拉第一个人进群", "Add the first member")}
              </button>
            </div>
          )}
          {members.map((m) => (
            <MemberCard key={m.id} m={m} rt={snap.runtimes.find((r) => r.memberId === m.id)} snap={snap} onEdit={() => setEditing(m)} />
          ))}
        </div>
      ) : tab === "tasks" ? (
        <TaskPanel snap={snap} />
      ) : tab === "milestones" ? (
        <MilestonePanel snap={snap} items={milestones} />
      ) : (
        <FilesPanel key={snap.group.id} snap={snap} />
      )}
      {editing && <MemberEditor key={editing === "new" ? "new" : editing.id} snap={snap} member={editingMember} onClose={() => setEditing(null)} />}
    </aside>
  );
}

/** 约好回来的钟点：今天的只写 HH:MM */
/** 约好的回来时间：按群的工作时区显示，和群里的 ⏰ 通知一致 */
function wakeTime(ms: number, tz?: string): string {
  return tz ? `${zoneLabel(tz)} ${clock(ms, tz)}` : clock(ms);
}
