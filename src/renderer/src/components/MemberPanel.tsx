import { useState } from "react";
import type { GroupSnapshot, Member, MemberRuntime, PermissionTier } from "../../../shared/types.js";
import { PERMISSION_LABEL } from "../../../shared/types.js";
import { confirmDialog, fire, hub, toast } from "../actions";
import { dispatch, useApp } from "../store";
import { cx, fmtTokens, initials, memberColor, providerLabel, roleName } from "../util";
import { Avatar, Menu, StateDot, VendorTag } from "./common";
import { IBranch, ICard, IClock, IEdit, IHandoff, IInterrupt, ILock, IPause, IPlay, IPlus, IRefresh, IStar, IX } from "./icons";
import { HandoffDialog } from "./HandoffDialog";

/** 上下文占用条：不知道窗口时只显示用了多少 */
function ContextMeter({ used, window }: { used: number; window?: number }) {
  if (!window) return <span className="num">约 {fmtTokens(used)}（不知道窗口大小）</span>;
  const ratio = Math.min(1, used / window);
  const pct = Math.round(ratio * 100);
  const tone = ratio >= 0.85 ? "bad" : ratio >= 0.6 ? "warn" : "ok";
  return (
    <span className="ctx-meter" title={`上一轮结束时上下文约 ${used.toLocaleString()} / ${window.toLocaleString()} token`}>
      <span className={cx("ctx-bar", `t-${tone}`)} role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label="上下文占用">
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

const TIER_SHORT: Record<PermissionTier, string> = { readonly: "只读", workspace: "写工作区", exec: "写 + 命令审批" };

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
  const topicName = (id: string) => snap.topics.find((t) => t.id === id)?.name ?? "主线";
  const today = todayOf(rt);
  const where = [rt?.cwd && `工作目录：${rt.cwd}`, m.scopeGlobs.length > 0 && `负责范围：${m.scopeGlobs.join("、")}`].filter(Boolean).join("\n");

  const newSession = async () => {
    const ok = await confirmDialog({
      title: `给 ${m.name} 开新会话？`,
      message: `清空当前会话和已记住的 CC Switch 会话关联。下次叫醒时它靠群聊记录、任务和 SPEC 接上，但之前对话里没写进群的细节会忘掉。${busy ? "它正在干活，这一轮会先被打断。" : ""}`,
      okText: "开新会话",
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
      toast(`已把 ${m.name} 存为名片`, "info");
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
      title: `移出 ${m.name}？`,
      message: `${m.name} 的进程会被停掉，不再被唤醒；聊天记录和产物会保留。`,
      okText: "移出",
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
              <span className="host-tag" title="主持人">
                <IStar size={11} />
                主持人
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
                title={`${pv!.label} 现在报告的模型列表里没有 ${m.model}：可能已下架或改了名${m.providerId === "codex" ? "，也可能是 ~/.codex/config.toml 的 model_catalog_json 指向了旧的模型表" : ""}。在「模型与接入」里刷新一下；还是没有的话，编辑成员换一个模型或手动添加这个 id。`}
              >
                不在模型列表里
              </span>
            )}
          </div>
        </div>
        <Menu
          items={[
            { label: "编辑配置", onClick: onEdit, icon: <IEdit size={14} /> },
            !isHost && { label: "设为主持人", onClick: () => fire("updateGroup", snap.group.id, { hostMemberId: m.id }), icon: <IStar size={14} /> },
            isHost && { label: "取消主持人", onClick: () => fire("updateGroup", snap.group.id, { hostMemberId: null }), icon: <IStar size={14} /> },
            rt?.paused
              ? { label: "继续干活", onClick: () => fire("pauseMember", m.id, false), icon: <IPlay size={14} /> }
              : { label: "暂停（排队的留着）", onClick: () => fire("pauseMember", m.id, true), icon: <IPause size={14} /> },
            snap.members.some((x) => !x.removed && x.id !== m.id) && { label: "交接给…", onClick: () => setHandoff(true), icon: <IHandoff size={14} /> },
            { label: "开新会话（清空上下文）", onClick: () => void newSession(), icon: <IRefresh size={14} /> },
            { label: "存为名片", onClick: () => void saveCard(), icon: <ICard size={14} /> },
            { label: "移出群", onClick: () => void remove(), danger: true, icon: <IX size={14} /> },
          ]}
        />
      </div>
      <div className="mem-state">
        <StateDot state={state} label />
        {rt?.paused && (
          <button className="queue paused" onClick={() => fire("pauseMember", m.id, false)} title="已暂停：点一下继续">
            已暂停
          </button>
        )}
        {rt && rt.queued > 0 && (
          <button className={cx("queue", showQueue && "on")} onClick={() => setShowQueue((x) => !x)} aria-expanded={showQueue} title="看排队的唤醒，可以逐条取消">
            排队 {rt.queued}
          </button>
        )}
        <span className="grow" />
        <button className="btn xs" onClick={() => void chat()} title={`和 ${m.name} 单独说话：开一个只有它的话题，不用 @ 它就会回，别的成员看不到`}>
          私聊
        </button>
        {busy && (
          <button className="btn xs" onClick={() => fire("interruptMember", m.id)} title="打断这一轮（会话保留）">
            <IInterrupt size={12} />
            打断
          </button>
        )}
      </div>
      {handoff && <HandoffDialog from={m} snap={snap} onClose={() => setHandoff(false)} />}
      {showQueue && queue.length > 0 && (
        <ol className="mem-queue" aria-label={`${m.name} 的排队`}>
          {queue.map((q) => (
            <li key={q.seq}>
              <span className="mq-text" title={q.reason}>
                <span className="mq-topic">#{topicName(q.topicId)}</span>
                {q.reason}
                {q.triggers > 1 && <span className="mq-merged"> · 合并了 {q.triggers} 条</span>}
              </span>
              <button className="icon-btn xs" title="取消这一条" aria-label="取消这一条" onClick={() => fire("cancelQueued", m.id, q.seq)}>
                <IX size={12} />
              </button>
            </li>
          ))}
        </ol>
      )}
      <dl className="mem-kv" title={where || undefined}>
        <dt>角色</dt>
        <dd title={m.roleExtra || undefined}>
          {roleName(roles, m.roleIds, m.roleExtra)}
          {m.roleIds.length > 0 && m.roleExtra.trim() && <span className="muted"> + 补充</span>}
        </dd>
        <dt>权限</dt>
        <dd className={cx("tier", `tier-${m.permissionTier}`)}>
          <ILock size={12} />
          {TIER_SHORT[m.permissionTier] ?? PERMISSION_LABEL[m.permissionTier]}
        </dd>
        {rt?.branch && (
          <>
            <dt>分支</dt>
            <dd className="mono ellipsis" title={rt.branch}>
              <IBranch size={12} />
              {rt.branch}
            </dd>
          </>
        )}
        <dt>今天</dt>
        <dd className="num" title="本机今天这位成员用掉的 token（入 = 发给模型的，含缓存命中；出 = 模型写的）">
          {today.turns ? (
            <>
              入 {fmtTokens(today.input)} · 出 {fmtTokens(today.output)}
              {today.cached ? <span className="muted"> · 缓存 {fmtTokens(today.cached)}</span> : null}
              <span className="muted"> · {today.turns} 轮</span>
            </>
          ) : (
            <span className="muted">还没干活</span>
          )}
        </dd>
        <dt>累计</dt>
        <dd className="num" title="进群以来这位成员的总用量">
          入 {fmtTokens(rt?.usage.inputTokens)} · 出 {fmtTokens(rt?.usage.outputTokens)}
          {rt?.usage.cachedInputTokens ? <span className="muted"> · 缓存 {fmtTokens(rt.usage.cachedInputTokens)}</span> : null}
          {rt ? <span className="muted"> · {rt.turns} 轮</span> : null}
        </dd>
        {rt?.context && (
          <>
            <dt>上下文</dt>
            <dd>
              <ContextMeter used={rt.context.used} window={rt.context.window} />
            </dd>
          </>
        )}
      </dl>
      {rt?.wakeAt ? (
        <div className="mem-wake" role="status">
          <span title={rt.wakeNote}>
            <IClock size={12} />
            {wakeTime(rt.wakeAt)} 回来{rt.wakeNote ? `：${rt.wakeNote}` : ""}
          </span>
          <button className="btn xs ghost" title="取消这次约好的回来" onClick={() => fire("cancelScheduledWake", m.id)}>
            <IX size={12} />
          </button>
        </div>
      ) : null}
      {rt?.ccRoute && <div className="hint" title="最近启动会话时的配置指纹。下次唤醒重新检查，不代表代理实际转发的上游。">CC Switch · {rt.ccRoute}</div>}
      {rt?.configStale?.length ? (
        <div className="mem-stale" role="status">
          <span title={rt.configStale.join("\n")}>本机配置改过（{rt.configStale.join("、")}），开新会话才生效</span>
          <button className="btn xs" onClick={() => void newSession()}>
            <IRefresh size={12} />
            开新会话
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
  const detail = rows.map((x) => `${x.m.name}：入 ${fmtTokens(x.t.input)} · 出 ${fmtTokens(x.t.output)} · ${x.t.turns} 轮`).join("\n");
  return (
    <span className="rail-usage num" title={`本群今天（按 token 从多到少）\n${detail}`}>
      {" "}
      · 今天 {fmtTokens(total)} · {turns} 轮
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
    <aside className="rail" aria-label="成员、任务、成果与文件">
      <div className="rail-tabs" role="tablist">
        <button role="tab" aria-selected={tab === "members"} className={cx(tab === "members" && "on")} onClick={() => setTab("members")}>
          成员 <span className="count">{members.length}</span>
        </button>
        <button role="tab" aria-selected={tab === "tasks"} className={cx(tab === "tasks" && "on")} onClick={() => setTab("tasks")}>
          任务 <span className="count">{openTasks}</span>
          {proposed > 0 && <i className="rail-dot" title={`${proposed} 个提议等你确认`} />}
        </button>
        <button role="tab" aria-selected={tab === "milestones"} className={cx(tab === "milestones" && "on")} onClick={() => setTab("milestones")} title="阶段性成果：做完的任务、合并的改动、采纳的结论">
          成果 {milestones?.length ? <span className="count">{milestones.length}</span> : null}
        </button>
        <button role="tab" aria-selected={tab === "files"} className={cx(tab === "files" && "on")} onClick={() => setTab("files")} title="成员分享的产物、你上传的附件、项目目录">
          文件
        </button>
      </div>
      {tab === "members" ? (
        <div className="rail-body">
          <div className="rail-head">
            <span>
              {members.filter((m) => snap.runtimes.find((r) => r.memberId === m.id)?.state === "running").length} 位在干活
              <GroupUsage snap={snap} members={members} />
            </span>
            <button className="btn xs" onClick={() => setEditing("new")}>
              <IPlus size={12} />
              拉人
            </button>
          </div>
          {members.length === 0 && (
            <div className="rail-empty">
              <p>还没有成员。</p>
              <button className="btn sm primary" onClick={() => setEditing("new")}>
                拉第一个人进群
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
function wakeTime(ms: number): string {
  const d = new Date(ms);
  const t = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
  return d.toDateString() === new Date().toDateString() ? t : `${d.getMonth() + 1}/${d.getDate()} ${t}`;
}
