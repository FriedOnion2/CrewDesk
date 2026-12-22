import { useState } from "react";
import type { MemberDraft } from "../../../../shared/types.js";
import { TEAM_PRESETS, type TeamPreset } from "../../../../shared/team-presets.js";
import { DraftFields, newDraft } from "../DraftFields";
import { Modal } from "../common";
import { getState, useApp } from "../../store";
import { loadCustomTeamPresets, saveCustomTeamPresets } from "../../teamPresets";
import { tr } from "../../../../shared/i18n.js";
import { IPlus } from "../icons";

const copy = (p: TeamPreset): TeamPreset => structuredClone(p);

export function TeamPresetsPage({ onClose }: { onClose: () => void }) {
  const providers = useApp((s) => s.providers);
  const [custom, setCustom] = useState(loadCustomTeamPresets);
  const [selected, setSelected] = useState<TeamPreset | null>(null);
  const [form, setForm] = useState<TeamPreset | null>(null);
  const [origin, setOrigin] = useState<string | null>(null);
  const all = [...TEAM_PRESETS, ...custom];

  const begin = (preset: TeamPreset) => {
    const editable = copy(preset);
    setSelected(preset);
    const builtin = TEAM_PRESETS.some((p) => p.id === preset.id);
    setForm(builtin ? { ...editable, id: `custom-${crypto.randomUUID()}`, name: `${editable.name}${tr("（副本）", " (copy)")}` } : editable);
    setOrigin(builtin ? preset.id : null);
  };
  const save = () => {
    if (!form?.name.trim()) return;
    const id = form.id;
    const next = { ...form, id, name: form.name.trim(), members: form.members.map((m) => ({ ...m, roleIds: [...m.roleIds], scopeGlobs: [...(m.scopeGlobs ?? [])] })) };
    const saved = custom.some((p) => p.id === id) ? custom.map((p) => p.id === id ? next : p) : [...custom, next];
    setCustom(saved);
    saveCustomTeamPresets(saved);
    setSelected(next);
    setForm(null);
  };
  const create = () => {
    const id = `custom-${crypto.randomUUID()}`;
    const first = providers.find((p) => p.models.length > 0);
    const members = first ? [newDraft(first, getState().roles, [])] : [];
    const p: TeamPreset = { id, name: tr("新团队预设", "New team preset"), description: "", members };
    setSelected(p); setForm(p); setOrigin(null);
  };
  const updateMember = (i: number, member: MemberDraft) => setForm((p) => p ? { ...p, members: p.members.map((m, n) => n === i ? member : m) } : p);

  return <Modal wide noAutoFocus title={tr("团队预设", "Team presets")} subtitle={tr("保存整套成员配置，建群时可直接套用。编辑内置预设会另存一份，原预设保持不变。", "Save a full team setup for new groups. Editing a built-in preset creates a separate copy and keeps the original unchanged.")} onClose={onClose}>
    <div className="split">
      <div className="split-list">
        <div className="list-title">{tr("内置", "Built-in")}</div>
        {TEAM_PRESETS.map((p) => <button key={p.id} className={`list-item ${selected?.id === p.id ? "on" : ""}`} onClick={() => begin(p)}>{p.name}<small>{p.members.length} {tr("位成员", "members")}</small></button>)}
        <div className="list-title">{tr("我的预设", "My presets")}</div>
        {custom.map((p) => <button key={p.id} className={`list-item ${selected?.id === p.id ? "on" : ""}`} onClick={() => begin(p)}>{p.name}<small>{p.members.length} {tr("位成员", "members")}</small></button>)}
        <button className="btn sm new-role" onClick={create}><IPlus size={14}/>{tr("新建预设", "New preset")}</button>
      </div>
      <div className="split-main">
        {form ? <div className="role-form">
          {origin && <p className="hint">{tr("这是内置预设的副本，保存后会新增到「我的预设」，原预设不会变。", "This is a copy of a built-in preset. Saving adds it to My presets and leaves the original unchanged.")}</p>}
          <label className="field"><span>{tr("预设名称", "Preset name")}</span><input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })}/></label>
          <label className="field"><span>{tr("说明", "Description")}</span><textarea rows={3} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })}/></label>
          <label className="field"><span>{tr("自动换新会话 token 上限（可留空）", "Auto-reset token cap (optional)")}</span><input type="number" min="0" value={form.autoFreshTokens ?? ""} onChange={(e) => setForm({ ...form, autoFreshTokens: e.target.value ? Number(e.target.value) : undefined })}/></label>
          <h3>{tr(`成员（${form.members.length}）`, `Members (${form.members.length})`)}</h3>
          <div className="draft-list">{form.members.map((m, i) => <div className="draft-card open" key={`${m.name}-${i}`}><div className="draft-head"><b>{m.name}</b><span className="grow"/><button className="btn xs danger-ghost" onClick={() => setForm({ ...form, members: form.members.filter((_, n) => n !== i) })}>{tr("移除", "Remove")}</button></div><DraftFields draft={m} onChange={(d) => updateMember(i, d)} takenNames={form.members.filter((_, n) => n !== i).map((x) => x.name)} showScope/></div>)}</div>
          <div className="row-gap"><button className="btn" onClick={() => { const p = providers.find((x) => x.models.length > 0); if (p) setForm({ ...form, members: [...form.members, newDraft(p, getState().roles, form.members.map((m) => m.name))] }); }}>{tr("添加成员", "Add member")}</button><button className="btn primary" disabled={!form.name.trim()} onClick={save}>{tr("保存预设", "Save preset")}</button><button className="btn" onClick={() => setForm(null)}>{tr("取消", "Cancel")}</button></div>
        </div> : selected ? <div className="role-view"><h3>{selected.name}</h3><p>{selected.description}</p><p className="mute">{selected.members.length} {tr("位成员", "members")}</p><div className="row-gap"><button className="btn" onClick={() => begin(selected)}>{tr("编辑", "Edit")}</button>{origin === null && custom.some((p) => p.id === selected.id) && <button className="btn danger-text" onClick={() => { const next = custom.filter((p) => p.id !== selected.id); setCustom(next); saveCustomTeamPresets(next); setSelected(null); }}>{tr("删除", "Delete")}</button>}</div></div> : <p className="mute">{tr("选择一个预设查看或编辑。", "Select a preset to view or edit it.")}</p>}
      </div>
    </div>
  </Modal>;
}
