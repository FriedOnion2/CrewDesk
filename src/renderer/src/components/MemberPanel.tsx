import { useState } from "react";
import type { GroupSnapshot, Member, MemberRuntime, PermissionTier } from "../../../shared/types.js";
import { PERMISSION_LABEL } from "../../../shared/types.js";
import { confirmDialog, fire, hub, toast } from "../actions";
import { useApp } from "../store";
import { cx, fmtTokens, initials, memberColor, providerLabel, roleName } from "../util";
import { Avatar, Menu, StateDot, VendorTag } from "./common";
import { IBranch, ICard, IEdit, IInterrupt, ILock, IPlus, IStar, IX } from "./icons";
import { MemberEditor } from "./MemberEditor";
import { TaskPanel } from "./TaskPanel";

const TIER_SHORT: Record<PermissionTier, string> = { readonly: "只读", workspace: "写工作区", exec: "写 + 命令审批" };

function MemberCard({ m, rt, snap, onEdit }: { m: Member; rt: MemberRuntime | undefined; snap: GroupSnapshot; onEdit: () => void }) {
  const providers = useApp((s) => s.providers);
  const roles = useApp((s) => s.roles);
  const isHost = snap.group.hostMemberId === m.id;
  const state = rt?.state ?? "stopped";
  const color = memberColor(m, snap.members);
  const busy = state === "running" || state === "queued" || state === "starting";
  const where = [rt?.cwd && `工作目录：${rt.cwd}`, m.scopeGlobs.length > 0 && `负责范围：${m.scopeGlobs.join("、")}`].filter(Boolean).join("\n");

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
          </div>
        </div>
        <Menu
          items={[
            { label: "编辑配置", onClick: onEdit, icon: <IEdit size={14} /> },
            !isHost && { label: "设为主持人", onClick: () => fire("updateGroup", snap.group.id, { hostMemberId: m.id }), icon: <IStar size={14} /> },
            isHost && { label: "取消主持人", onClick: () => fire("updateGroup", snap.group.id, { hostMemberId: null }), icon: <IStar size={14} /> },
            { label: "存为名片", onClick: () => void saveCard(), icon: <ICard size={14} /> },
            { label: "移出群", onClick: () => void remove(), danger: true, icon: <IX size={14} /> },
          ]}
        />
      </div>
      <div className="mem-state">
        <StateDot state={state} label />
        {rt && rt.queued > 0 && <span className="queue">排队 {rt.queued}</span>}
        <span className="grow" />
        {busy && (
          <button className="btn xs" onClick={() => fire("interruptMember", m.id)} title="打断这一轮（会话保留）">
            <IInterrupt size={12} />
            打断
          </button>
        )}
      </div>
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
        <dt>用量</dt>
        <dd className="num">
          入 {fmtTokens(rt?.usage.inputTokens)} · 出 {fmtTokens(rt?.usage.outputTokens)}
          {rt?.usage.cachedInputTokens ? <span className="muted"> · 缓存 {fmtTokens(rt.usage.cachedInputTokens)}</span> : null}
          {rt ? <span className="muted"> · {rt.turns} 轮</span> : null}
        </dd>
      </dl>
      {rt?.lastError && <div className="mem-err">{rt.lastError}</div>}
    </div>
  );
}

export function MemberPanel({ snap }: { snap: GroupSnapshot }) {
  const [editing, setEditing] = useState<Member | "new" | null>(null);
  const [tab, setTab] = useState<"members" | "tasks">("members");
  const members = snap.members.filter((m) => !m.removed).sort((a, b) => a.createdAt - b.createdAt);
  const editingMember = editing && editing !== "new" ? (snap.members.find((m) => m.id === editing.id) ?? editing) : null;
  const openTasks = snap.tasks.filter((t) => !t.cancelled && (t.status !== "done" || t.proposed)).length;
  const proposed = snap.tasks.filter((t) => !t.cancelled && t.proposed).length;
  return (
    <aside className="rail" aria-label="成员与任务">
      <div className="rail-tabs" role="tablist">
        <button role="tab" aria-selected={tab === "members"} className={cx(tab === "members" && "on")} onClick={() => setTab("members")}>
          成员 <span className="count">{members.length}</span>
        </button>
        <button role="tab" aria-selected={tab === "tasks"} className={cx(tab === "tasks" && "on")} onClick={() => setTab("tasks")}>
          任务 <span className="count">{openTasks}</span>
          {proposed > 0 && <i className="rail-dot" title={`${proposed} 个提议等你确认`} />}
        </button>
      </div>
      {tab === "members" ? (
        <div className="rail-body">
          <div className="rail-head">
            <span>{members.filter((m) => snap.runtimes.find((r) => r.memberId === m.id)?.state === "running").length} 位在干活</span>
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
      ) : (
        <TaskPanel snap={snap} />
      )}
      {editing && <MemberEditor key={editing === "new" ? "new" : editing.id} snap={snap} member={editingMember} onClose={() => setEditing(null)} />}
    </aside>
  );
}
