import { useState } from "react";
import type { HubApi, PermissionTier, Role } from "../../../../shared/types.js";
import { PERMISSION_LABEL, PERMISSION_ORDER } from "../../../../shared/types.js";
import { confirmDialog, hub, toast } from "../../actions";
import { useApp } from "../../store";
import { cx } from "../../util";
import { Badge, Modal } from "../common";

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
      setForm({ name: `${r.name}（副本）`, prompt: r.prompt, speakRule: r.speakRule, suggestedTier: r.suggestedTier, copiedFrom: r.id });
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
      toast(`已保存角色「${saved.name}」`, "info");
    } catch {
      /* 已弹 toast */
    } finally {
      setBusy(false);
    }
  };
  const remove = async (r: Role) => {
    const ok = await confirmDialog({ title: `删除角色「${r.name}」？`, message: "已经在用这个角色的成员会保留现在的角色卡内容。", okText: "删除", danger: true });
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
          {r.name}
          <small>{PERMISSION_LABEL[r.suggestedTier]}</small>
        </button>
      ))}
    </>
  );

  return (
    <Modal wide noAutoFocus title="角色库" subtitle="角色决定成员负责什么、什么时候说话，以及建议的权限。" onClose={onClose}>
      <div className="split">
        <div className="split-list">
          {list(
            "内置",
            roles.filter((r) => r.builtin),
          )}
          {list(
            "自定义",
            roles.filter((r) => !r.builtin),
          )}
          <button
            className="btn sm new-role"
            onClick={() => {
              setSelId(null);
              setForm({ ...EMPTY });
            }}
          >
            新角色
          </button>
        </div>
        <div className="split-main">
          {form ? (
            <div className="role-form">
              {form.copiedFrom && <p className="hint">内置预设不能直接改，保存后会成为一个新的自定义角色（复制自「{roles.find((r) => r.id === form.copiedFrom)?.name ?? form.copiedFrom}」）。</p>}
              <label className="field">
                <span>角色名</span>
                <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
              </label>
              <label className="field">
                <span>角色定位：负责什么、怎么做</span>
                <textarea rows={5} value={form.prompt} onChange={(e) => setForm({ ...form, prompt: e.target.value })} />
              </label>
              <label className="field">
                <span>什么时候说话</span>
                <input value={form.speakRule} onChange={(e) => setForm({ ...form, speakRule: e.target.value })} />
              </label>
              <label className="field">
                <span>建议权限</span>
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
                  保存
                </button>
                <button className="btn" onClick={() => setForm(null)}>
                  取消
                </button>
              </div>
            </div>
          ) : sel ? (
            <div className="role-view">
              <div className="row-gap">
                <h3>{sel.name}</h3>
                {sel.builtin ? <Badge tone="info">内置</Badge> : <Badge tone="warn">自定义</Badge>}
                {sel.copiedFrom && <Badge tone="mute">复制自 {roles.find((r) => r.id === sel.copiedFrom)?.name ?? sel.copiedFrom}</Badge>}
              </div>
              <dl>
                <dt>角色定位</dt>
                <dd className="pre-line">{sel.prompt}</dd>
                <dt>什么时候说话</dt>
                <dd>{sel.speakRule || "—"}</dd>
                <dt>建议权限</dt>
                <dd>{PERMISSION_LABEL[sel.suggestedTier]}</dd>
              </dl>
              <div className="row-gap">
                <button className="btn" onClick={() => startEdit(sel)}>
                  {sel.builtin ? "复制一份来改" : "编辑"}
                </button>
                {!sel.builtin && (
                  <button className="btn danger-text" onClick={() => void remove(sel)}>
                    删除
                  </button>
                )}
              </div>
            </div>
          ) : (
            <p className="mute">选一个角色查看，或新建一个。</p>
          )}
        </div>
      </div>
    </Modal>
  );
}
