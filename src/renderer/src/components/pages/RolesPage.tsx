import { useState } from "react";
import type { HubApi, PermissionTier, Role } from "../../../../shared/types.js";
import { PERMISSION_LABEL, PERMISSION_ORDER } from "../../../../shared/types.js";
import { confirmDialog, hub, toast } from "../../actions";
import { useApp } from "../../store";
import { cx, roleLabel } from "../../util";
import { Badge, Modal } from "../common";
import { tr } from "../../../../shared/i18n.js";

// 契约里 saveRole 的参数类型 Omit<Role, "builtin"> & { id?: string } 实际上让 id 变成了必填；新建时不带 id，调用处做一次类型断言
type RoleForm = Omit<Role, "builtin" | "id"> & { id?: string };
type SaveRoleArg = Parameters<HubApi["saveRole"]>[0];

const EMPTY: RoleForm = { name: "", prompt: "", speakRule: "", suggestedTier: "readonly" };

export function RolesPage({ onClose }: { onClose: () => void }) {
  const roles = useApp((s) => s.roles);
  const [selId, setSelId] = useState<string | null>(roles[0]?.id ?? null);
  /** 正在编辑的表单；null 表示只读查看 */
  const [form, setForm] = useState<RoleForm | null>(null);
  const [busy, setBusy] = useState(false);
  const sel = roles.find((r) => r.id === selId) ?? null;

  const startEdit = (r: Role) => {
    if (r.builtin) {
      // 内置预设不能直接改：存成一份副本
      setForm({ name: tr(`${r.name}（副本）`, `${roleLabel(r)} (copy)`), prompt: r.prompt, speakRule: r.speakRule, suggestedTier: r.suggestedTier, copiedFrom: r.id });
    } else {
      const { builtin: _b, ...rest } = r;
      setForm(rest);
    }
  };
  const save = async () => {
    if (!form || !form.name.trim()) return;
    setBusy(true);
    try {
      const saved = await hub("saveRole", { ...form, name: form.name.trim() } as SaveRoleArg);
      setSelId(saved.id);
      setForm(null);
      toast(tr(`已保存角色「${saved.name}」`, `Saved role "${saved.name}"`), "info");
    } catch {
      /* 已弹 toast */
    } finally {
      setBusy(false);
    }
  };
  const remove = async (r: Role) => {
    const ok = await confirmDialog({
      title: tr(`删除角色「${r.name}」？`, `Delete role "${roleLabel(r)}"?`),
      message: tr("已经在用这个角色的成员会保留现在的角色卡内容。", "Members already using this role keep their current role card."),
      okText: tr("删除", "Delete"),
      danger: true,
    });
    if (!ok) return;
    try {
      await hub("deleteRole", r.id);
      setSelId(null);
    } catch {
      /* 已弹 toast */
    }
  };

  const list = (title: string, items: Role[]) => (
    <>
      <div className="list-title">{title}</div>
      {items.map((r) => (
        <button
          key={r.id}
          className={cx("list-item", r.id === selId && "on")}
          onClick={() => {
            setSelId(r.id);
            setForm(null);
          }}
        >
          {roleLabel(r)}
          <small>{PERMISSION_LABEL[r.suggestedTier]}</small>
        </button>
      ))}
    </>
  );

  return (
    <Modal
      wide
      noAutoFocus
      title={tr("角色库", "Roles")}
      subtitle={tr("角色决定成员负责什么、什么时候说话，以及建议的权限。", "A role sets what a member is responsible for, when it speaks, and its suggested permission.")}
      onClose={onClose}
    >
      <div className="split">
        <div className="split-list">
          {list(
            tr("内置", "Built-in"),
            roles.filter((r) => r.builtin),
          )}
          {list(
            tr("自定义", "Custom"),
            roles.filter((r) => !r.builtin),
          )}
          <button
            className="btn sm new-role"
            onClick={() => {
              setSelId(null);
              setForm({ ...EMPTY });
            }}
          >
            {tr("新角色", "New role")}
          </button>
        </div>
        <div className="split-main">
          {form ? (
            <div className="role-form">
              {form.copiedFrom && (
                <p className="hint">
                  {(() => {
                    const src = roles.find((r) => r.id === form.copiedFrom);
                    return tr(
                      `内置预设不能直接改，保存后会成为一个新的自定义角色（复制自「${src?.name ?? form.copiedFrom}」）。`,
                      `Built-in presets can't be edited directly; saving creates a new custom role (copied from "${src ? roleLabel(src) : form.copiedFrom}").`,
                    );
                  })()}
                </p>
              )}
              <label className="field">
                <span>{tr("角色名", "Role name")}</span>
                <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
              </label>
              <label className="field">
                <span>{tr("角色定位：负责什么、怎么做", "Role brief: what it's responsible for and how")}</span>
                <textarea rows={5} value={form.prompt} onChange={(e) => setForm({ ...form, prompt: e.target.value })} />
              </label>
              <label className="field">
                <span>{tr("什么时候说话", "When to speak")}</span>
                <input value={form.speakRule} onChange={(e) => setForm({ ...form, speakRule: e.target.value })} />
              </label>
              <label className="field">
                <span>{tr("建议权限", "Suggested permission")}</span>
                <select value={form.suggestedTier} onChange={(e) => setForm({ ...form, suggestedTier: e.target.value as PermissionTier })}>
                  {PERMISSION_ORDER.map((t) => (
                    <option key={t} value={t}>
                      {PERMISSION_LABEL[t]}
                    </option>
                  ))}
                </select>
              </label>
              <div className="row-gap">
                <button className="btn primary" disabled={busy || !form.name.trim() || !form.prompt.trim()} onClick={() => void save()}>
                  {tr("保存", "Save")}
                </button>
                <button className="btn" onClick={() => setForm(null)}>
                  {tr("取消", "Cancel")}
                </button>
              </div>
            </div>
          ) : sel ? (
            <div className="role-view">
              <div className="row-gap">
                <h3>{roleLabel(sel)}</h3>
                {sel.builtin ? <Badge tone="info">{tr("内置", "Built-in")}</Badge> : <Badge tone="warn">{tr("自定义", "Custom")}</Badge>}
                {sel.copiedFrom && (
                  <Badge tone="mute">
                    {(() => {
                      const src = roles.find((r) => r.id === sel.copiedFrom);
                      return tr(`复制自 ${src?.name ?? sel.copiedFrom}`, `Copied from ${src ? roleLabel(src) : sel.copiedFrom}`);
                    })()}
                  </Badge>
                )}
              </div>
              <dl>
                <dt>{tr("角色定位", "Role brief")}</dt>
                <dd className="pre-line">{sel.prompt}</dd>
                <dt>{tr("什么时候说话", "When to speak")}</dt>
                <dd>{sel.speakRule || "—"}</dd>
                <dt>{tr("建议权限", "Suggested permission")}</dt>
                <dd>{PERMISSION_LABEL[sel.suggestedTier]}</dd>
              </dl>
              <div className="row-gap">
                <button className="btn" onClick={() => startEdit(sel)}>
                  {sel.builtin ? tr("复制一份来改", "Duplicate to edit") : tr("编辑", "Edit")}
                </button>
                {!sel.builtin && (
                  <button className="btn danger-text" onClick={() => void remove(sel)}>
                    {tr("删除", "Delete")}
                  </button>
                )}
              </div>
            </div>
          ) : (
            <p className="mute">{tr("选一个角色查看，或新建一个。", "Select a role to view it, or create a new one.")}</p>
          )}
        </div>
      </div>
    </Modal>
  );
}
